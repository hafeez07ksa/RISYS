// worker.ts — Evidence Intelligence in the background.
//
//   pg_cron (every minute) ─▶ dispatch_evidence_ai() ─▶ pg_net
//      ─▶ ai-gateway { feature: 'evidence_worker' }   (x-risys-internal: Vault scheduler secret)
//          └─ claim_evidence_ai_jobs(1) … for each file, one step at a time:
//               read     → evidence_analyses        (analyseFile)
//               suggest  → evidence_suggestions     (suggestFor)
//               map      → evidence_links, mapped_by_ai = true   (strong + quote found in the file only)
//               check    → evidence_checks for every requirement the item is linked to
//
// Every step is saved before the next one starts, so a job that runs out of
// time (or hits the provider's per-minute limit) is requeued and carries on
// where it stopped. The same AI policy applies as for a person: AI on for the
// workspace, region allowed, daily limit. Nothing here changes a compliance
// status or reviews the evidence: a person still accepts the item (four eyes)
// and can remove any mapping RISYS made.

import type { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { json, HttpError, isInternalCall } from '../_shared/auth.ts'
import { analyseFile, newRun, logFailure, type Run } from './evidence.ts'
import { suggestFor, activeFrameworks } from './suggest.ts'
import { checkFile } from './check.ts'

// Edge functions get ~150 s of wall time; stop starting new model calls well before.
const BUDGET_MS = Number(Deno.env.get('EVIDENCE_WORKER_BUDGET_MS') ?? 95_000)
const MAX_ATTEMPTS = 6
const MAX_AUTO_MAPS = 8

type Job = {
  id: string; org_id: string; evidence_id: string; file_path: string; file_name: string | null
  status: string; step: 'read' | 'suggest' | 'map' | 'check' | 'done'; attempts: number
  lang: 'en' | 'ar'; result: Record<string, unknown>; requested_by: string | null
}

class OutOfTime extends Error {}

export async function handleEvidenceWorker(req: Request, admin: SupabaseClient): Promise<Response> {
  if (!(await isInternalCall(req, admin))) return json({ error: 'Not allowed' }, 401)
  const started = Date.now()
  const done: { job: string; status: string; step: string }[] = []
  while (Date.now() - started < BUDGET_MS - 30_000) {
    const { data: jobs, error } = await admin.rpc('claim_evidence_ai_jobs', { p_limit: 1 })
    if (error) { console.error('[ai-gateway:worker] claim failed', error.message); break }
    const job = (jobs ?? [])[0] as Job | undefined
    if (!job) break
    const outcome = await runJob(admin, job, started)
    done.push({ job: job.id, ...outcome })
  }
  return json({ processed: done })
}

// Run one job from its saved step. Always leaves the job in a settled state.
export async function runJob(admin: SupabaseClient, job: Job, started: number): Promise<{ status: string; step: string }> {
  const result: Record<string, unknown> = { ...(job.result ?? {}) }
  let step = job.step
  const save = (patch: Record<string, unknown>) =>
    admin.from('evidence_ai_jobs').update({ step, result, ...patch }).eq('id', job.id)
  const timeLeft = () => BUDGET_MS - (Date.now() - started)
  const needTime = () => { if (timeLeft() < 25_000) throw new OutOfTime() }

  // The item must still exist, be live and still hold the file.
  const { data: item } = await admin.from('evidence_items')
    .select('id, org_id, files, superseded_by').eq('id', job.evidence_id).eq('org_id', job.org_id).maybeSingle()
  const hasFile = item && (Array.isArray(item.files) ? item.files : []).some((f: Record<string, unknown>) => f?.path === job.file_path)
  if (!item || !hasFile || item.superseded_by) {
    await save({ status: 'skipped', last_error: 'The file is no longer part of this evidence item.', finished_at: new Date().toISOString() })
    return { status: 'skipped', step }
  }
  const { data: org } = await admin.from('organizations').select('status').eq('id', job.org_id).maybeSingle()
  if (org?.status !== 'active') {
    await save({ status: 'skipped', last_error: 'The workspace is not active.', finished_at: new Date().toISOString() })
    return { status: 'skipped', step }
  }

  // Background runs act for the person who uploaded (logged as them), through the
  // service client, pinned to this job's workspace and item.
  const mkRun = (): Run => newRun({ admin, db: admin, orgId: job.org_id, userId: job.requested_by, role: null, lang: job.lang })
  let run: Run | null = null
  let feature = 'evidence_analyse'

  try {
    if (step === 'read') {
      needTime()
      feature = 'evidence_analyse'; run = mkRun()
      const analysis = (await analyseFile(run, job.evidence_id, job.file_path)) as unknown as { id?: string; status?: string } | null
      result.analysis_id = analysis?.id ?? null
      result.analysis_status = analysis?.status ?? null
      if (analysis?.status !== 'done') {
        step = 'done'
        await save({ status: 'done', last_error: null, finished_at: new Date().toISOString() })
        return { status: 'done', step }
      }
      step = 'suggest'; await save({})
    }

    if (step === 'suggest') {
      needTime()
      feature = 'evidence_suggest'; run = mkRun()
      const suggestion = await suggestFor(run, job.evidence_id, job.file_path)
      result.suggestion_id = suggestion?.id ?? null
      step = 'map'; await save({})
    }

    if (step === 'map') {
      result.mapped = await mapStrongMatches(admin, job, String(result.suggestion_id ?? ''))
      step = 'check'; await save({})
    }

    if (step === 'check') {
      const checked = new Set<string>(Array.isArray(result.checked) ? result.checked as string[] : [])
      for (const target of await linksToCheck(admin, job, String(result.analysis_id ?? ''))) {
        const key = `${target.framework}|${target.requirement_id}`
        if (checked.has(key)) continue
        needTime()
        feature = 'evidence_check'; run = mkRun()
        try {
          await checkFile(run, job.evidence_id, job.file_path, target.framework, target.requirement_id)
        } catch (err) {
          // A requirement RISYS has no conditions for (422) is passed over, not retried.
          if (!(err instanceof HttpError && (err.status === 422 || err.status === 400 || err.status === 404))) throw err
          await logFailure(run, feature, err)
        }
        checked.add(key)
        result.checked = [...checked]
        await save({})
      }
      step = 'done'
      await save({ status: 'done', last_error: null, finished_at: new Date().toISOString() })
      return { status: 'done', step }
    }
    return { status: job.status, step }
  } catch (err) {
    if (err instanceof OutOfTime) {
      // Carry on in the next run; this is not a failed attempt.
      await save({ status: 'queued', attempts: Math.max(0, job.attempts - 1), not_before: new Date().toISOString() })
      return { status: 'queued', step }
    }
    if (run) await logFailure(run, feature, err)
    const log = run?.log
    const message = err instanceof Error ? err.message : String(err)

    // AI switched off or region not allowed: stop quietly.
    if (log?.status === 'refused') {
      await save({ status: 'skipped', last_error: message, finished_at: new Date().toISOString() })
      return { status: 'skipped', step }
    }
    // Daily limit: try again after midnight Riyadh (21:00 UTC).
    if (log?.status === 'limited') {
      await save({ status: 'queued', attempts: Math.max(0, job.attempts - 1), last_error: message, not_before: nextRiyadhMidnight() })
      return { status: 'queued', step }
    }
    // Provider's per-minute limit: wait and retry.
    if (err instanceof HttpError && err.status === 429 && job.attempts < MAX_ATTEMPTS + 2) {
      await save({ status: 'queued', last_error: message, not_before: inSeconds(90) })
      return { status: 'queued', step }
    }
    // The file can no longer be opened, or another input problem: no point retrying.
    if (err instanceof HttpError && err.status >= 400 && err.status < 500 && err.status !== 429) {
      await save({ status: 'failed', last_error: message, finished_at: new Date().toISOString() })
      return { status: 'failed', step }
    }
    if (job.attempts < 3) {
      console.warn('[ai-gateway:worker] retrying job', job.id, message)
      await save({ status: 'queued', last_error: message.slice(0, 300), not_before: inSeconds(120 * job.attempts) })
      return { status: 'queued', step }
    }
    console.error('[ai-gateway:worker] job failed', job.id, message)
    await save({ status: 'failed', last_error: message.slice(0, 300), finished_at: new Date().toISOString() })
    return { status: 'failed', step }
  }
}

// Link the strong matches (quote found in the file) that nobody has linked or
// dismissed yet, when the whole suggestion is high confidence. Possible matches
// stay suggestions for a person.
export async function mapStrongMatches(admin: SupabaseClient, job: Job, suggestionId: string): Promise<string[]> {
  if (!suggestionId) return []
  const { data: sug } = await admin.from('evidence_suggestions').select('id, suggestions, confidence')
    .eq('id', suggestionId).eq('evidence_id', job.evidence_id).eq('org_id', job.org_id).maybeSingle()
  // Low confidence (a suggestion without a verified quote) goes to a person, never mapped (TODO AI-2).
  if (!sug || sug.confidence !== 'high') return []
  const { data: decided } = await admin.from('evidence_suggestion_decisions').select('framework, requirement_id, decision')
    .eq('suggestion_id', sug.id)
  // A requirement someone removed or dismissed for this item before is never mapped again.
  const { data: earlier } = await admin.from('evidence_suggestion_decisions')
    .select('framework, requirement_id, evidence_suggestions!inner(evidence_id)')
    .eq('decision', 'dismissed').eq('evidence_suggestions.evidence_id', job.evidence_id)
  const blocked = new Set([...(decided ?? []), ...(earlier ?? [])]
    .filter((d) => (d as { decision?: string }).decision !== 'linked')
    .map((d) => `${d.framework}|${d.requirement_id}`))
  const { data: links } = await admin.from('evidence_links').select('framework, requirement_id').eq('evidence_id', job.evidence_id)
  const linked = new Set((links ?? []).map((l) => `${l.framework}|${l.requirement_id}`))

  const picks = pickAutoMaps(Array.isArray(sug.suggestions) ? sug.suggestions : [], blocked, linked)
  const mapped: string[] = []
  for (const p of picks) {
    const { error } = await admin.from('evidence_links').insert({
      org_id: job.org_id, evidence_id: job.evidence_id, framework: p.framework, requirement_id: p.requirement_id,
      linked_by: null, mapped_by_ai: true, ai_suggestion_id: sug.id,
    })
    if (!error) mapped.push(`${p.framework}|${p.requirement_id}`)
    else if (!/duplicate|unique/i.test(error.message)) console.warn('[ai-gateway:worker] map failed', error.message)
  }
  return mapped
}

// After a person runs "Find matches" on a read file: map the strong matches
// (exactly as in the background) and queue the checks for the background
// worker. Returns the requirements mapped.
export async function mapAfterManualSuggest(run: Run, evidenceId: string, filePath: string, suggestion: Record<string, unknown>): Promise<string[]> {
  const job = { org_id: run.orgId, evidence_id: evidenceId, file_path: filePath } as Job
  const mapped = await mapStrongMatches(run.admin, job, String(suggestion?.id ?? ''))
  const { data: analysis } = await run.admin.from('evidence_analyses').select('id')
    .eq('evidence_id', evidenceId).eq('file_path', filePath).eq('status', 'done').order('created_at', { ascending: false }).limit(1).maybeSingle()
  if (analysis && (await linksToCheck(run.admin, job, analysis.id)).length) {
    const { data: item } = await run.admin.from('evidence_items').select('files').eq('id', evidenceId).maybeSingle()
    const file = (Array.isArray(item?.files) ? item.files : []).find((f: Record<string, unknown>) => f?.path === filePath)
    await run.admin.from('evidence_ai_jobs').insert({
      org_id: run.orgId, evidence_id: evidenceId, file_path: filePath, file_name: file?.name ?? null,
      step: 'check', lang: run.lang, requested_by: run.userId,
      result: { analysis_id: analysis.id, suggestion_id: suggestion?.id ?? null, mapped, started_by: 'person' },
    }).then(() => {}, () => {}) // a live job for this file already exists: it will check them
  }
  return mapped
}

// Pure: which suggestions RISYS may map by itself.
export function pickAutoMaps(suggestions: unknown[], blocked: Set<string>, linked: Set<string>) {
  const out: { framework: string; requirement_id: string }[] = []
  for (const x of suggestions as Record<string, unknown>[]) {
    if (x?.strength !== 'strong' || x?.verified !== true || !x?.quote) continue
    const key = `${x.framework}|${x.requirement_id}`
    if (blocked.has(key) || linked.has(key) || out.some((o) => `${o.framework}|${o.requirement_id}` === key)) continue
    out.push({ framework: String(x.framework), requirement_id: String(x.requirement_id) })
    if (out.length >= MAX_AUTO_MAPS) break
  }
  return out
}

// The requirements this file should be checked against: the ones RISYS mapped
// from THIS file, and the ones a person linked to the item (a person's link
// covers the whole item, so every file is checked to find the one that shows it).
// A requirement RISYS mapped from another file of the item is that file's business.
async function linksToCheck(admin: SupabaseClient, job: Job, analysisId: string) {
  const { data: links } = await admin.from('evidence_links').select('framework, requirement_id, mapped_by_ai, ai_suggestion_id')
    .eq('evidence_id', job.evidence_id).eq('org_id', job.org_id).not('requirement_id', 'is', null)
  if (!links?.length) return []
  const sugIds = [...new Set(links.filter((l) => l.mapped_by_ai && l.ai_suggestion_id).map((l) => l.ai_suggestion_id as string))]
  const { data: sugs } = sugIds.length
    ? await admin.from('evidence_suggestions').select('id, file_path').in('id', sugIds)
    : { data: [] }
  const fileOf = new Map((sugs ?? []).map((x) => [x.id, x.file_path]))
  const { data: org } = await admin.from('organizations').select('ccc_role, ccc_level, pdpl_profile, sama_in_scope').eq('id', job.org_id).maybeSingle()
  const active = new Set(activeFrameworks(org))
  const { data: checks } = analysisId
    ? await admin.from('evidence_checks').select('framework, requirement_id').eq('analysis_id', analysisId)
    : { data: [] }
  const have = new Set((checks ?? []).map((c) => `${c.framework}|${c.requirement_id}`))
  return (links as { framework: string; requirement_id: string; mapped_by_ai: boolean; ai_suggestion_id: string | null }[])
    .filter((l) => active.has(l.framework))
    .filter((l) => appliesToFile(l, fileOf, job.file_path))
    .filter((l) => !have.has(`${l.framework}|${l.requirement_id}`))
}

// Pure: is this link this file's to check?
export function appliesToFile(l: { mapped_by_ai?: boolean; ai_suggestion_id?: string | null }, fileOf: Map<string, string>, filePath: string) {
  if (!l.mapped_by_ai || !l.ai_suggestion_id) return true
  const from = fileOf.get(l.ai_suggestion_id)
  return from === undefined || from === filePath
}

const inSeconds = (n: number) => new Date(Date.now() + n * 1000).toISOString()
export function nextRiyadhMidnight(now = new Date()): string {
  const t = new Date(now)
  t.setUTCHours(21, 1, 0, 0)
  if (t <= now) t.setUTCDate(t.getUTCDate() + 1)
  return t.toISOString()
}

export const _test = { pickAutoMaps, nextRiyadhMidnight, appliesToFile }
