import { useState, useEffect, useCallback, useMemo, useRef } from 'react'
import { supabase } from '@/lib/supabase'
import { useAuth } from './useAuth'

/* ── Background processing of evidence (Evidence Intelligence) ─────────────
 *
 * When a file is attached to an evidence item in a workspace with AI on, the
 * database queues it (evidence_ai_jobs). A worker then reads it, finds where it
 * fits, maps the strong matches and checks it against every linked
 * requirement. These hooks only read the queue (members can read it; nobody in
 * the browser can write to it) and poll while something is still running.
 * -------------------------------------------------------------------------- */

const JOB_COLUMNS = 'id, evidence_id, file_path, file_name, status, step, attempts, not_before, last_error, result, created_at, finished_at'
export const LIVE = ['queued', 'running']
const POLL_MS = 5000

/** Newest job per file path. */
export function latestJobs(jobs) {
  const m = {}
  for (const j of jobs) if (!m[j.file_path]) m[j.file_path] = j
  return m
}

/** Counts for a set of newest-per-file jobs. */
export function jobProgress(latest) {
  const list = Object.values(latest)
  return {
    total: list.length,
    live: list.filter((j) => LIVE.includes(j.status)).length,
    done: list.filter((j) => j.status === 'done').length,
    failed: list.filter((j) => j.status === 'failed').length,
  }
}

/** Jobs of one evidence item. onSettled runs when the last live job finishes. */
export function useEvidenceItemJobs(evidenceId, { enabled = true, onTick, onSettled } = {}) {
  const { organization } = useAuth()
  const [jobs, setJobs] = useState([])
  const [loading, setLoading] = useState(true)
  const wasLive = useRef(false)
  const cb = useRef({ onTick, onSettled })
  cb.current = { onTick, onSettled }

  const fetchJobs = useCallback(async () => {
    if (!enabled || !organization?.id || !evidenceId) { setLoading(false); return [] }
    const { data } = await supabase.from('evidence_ai_jobs').select(JOB_COLUMNS)
      .eq('org_id', organization.id).eq('evidence_id', evidenceId).order('created_at', { ascending: false }).limit(100)
    setJobs(data || [])
    setLoading(false)
    return data || []
  }, [enabled, organization?.id, evidenceId])

  useEffect(() => { fetchJobs() }, [fetchJobs])

  const latest = useMemo(() => latestJobs(jobs), [jobs])
  const progress = useMemo(() => jobProgress(latest), [latest])
  const live = progress.live > 0

  useEffect(() => {
    if (!live) {
      if (wasLive.current) { wasLive.current = false; cb.current.onSettled?.() }
      return
    }
    wasLive.current = true
    const t = setInterval(async () => { await fetchJobs(); cb.current.onTick?.() }, POLL_MS)
    return () => clearInterval(t)
  }, [live, fetchJobs])

  return { jobs, latest, progress, live, loading, refetch: fetchJobs }
}

/** Live jobs across the library, per evidence item (library list). */
export function useLibraryJobs({ enabled = true, onSettled } = {}) {
  const { organization } = useAuth()
  const [byItem, setByItem] = useState({})
  const wasLive = useRef(false)
  const settled = useRef(onSettled)
  settled.current = onSettled

  const fetchJobs = useCallback(async () => {
    if (!enabled || !organization?.id) return
    // Everything still live, plus what finished in the last hour (to show a result).
    const since = new Date(Date.now() - 3600_000).toISOString()
    const { data } = await supabase.from('evidence_ai_jobs').select(JOB_COLUMNS)
      .eq('org_id', organization.id).or(`status.in.(queued,running),created_at.gte.${since}`)
      .order('created_at', { ascending: false }).limit(500)
    const groups = {}
    for (const j of data || []) (groups[j.evidence_id] ||= []).push(j)
    const out = {}
    for (const [id, list] of Object.entries(groups)) out[id] = jobProgress(latestJobs(list))
    setByItem(out)
  }, [enabled, organization?.id])

  useEffect(() => { fetchJobs() }, [fetchJobs])

  const totals = useMemo(() => {
    const t = { total: 0, live: 0, done: 0, failed: 0 }
    for (const p of Object.values(byItem)) if (p.live) { t.total += p.total; t.live += p.live; t.done += p.done; t.failed += p.failed }
    return t
  }, [byItem])

  useEffect(() => {
    if (!totals.live) {
      if (wasLive.current) { wasLive.current = false; settled.current?.() }
      return
    }
    wasLive.current = true
    const t = setInterval(fetchJobs, POLL_MS * 2)
    return () => clearInterval(t)
  }, [totals.live, fetchJobs])

  return { byItem, totals, refetch: fetchJobs }
}

/** Ask RISYS to process an item's files (or one file) again. Returns how many were queued. */
export async function queueEvidenceAi(evidenceId, filePath = null, lang = 'en') {
  const { data, error } = await supabase.rpc('queue_evidence_ai', { p_evidence: evidenceId, p_file: filePath, p_lang: lang })
  if (error) throw new Error(error.message)
  return data || 0
}

/** Progress of a bulk upload: for each item, its background job, what RISYS
 *  read (type, issues, readable or not) and how many requirements it mapped.
 *  Polls while anything is still queued or running. */
export function useBulkProgress(itemIds, { enabled = true } = {}) {
  const { organization } = useAuth()
  const [state, setState] = useState({ jobs: [], analyses: [], links: [] })
  const key = itemIds.join(',')

  const fetchAll = useCallback(async () => {
    if (!enabled || !organization?.id || !itemIds.length) return
    const [j, a, l] = await Promise.all([
      supabase.from('evidence_ai_jobs').select('evidence_id, file_path, status, step, last_error, created_at')
        .eq('org_id', organization.id).in('evidence_id', itemIds).order('created_at', { ascending: false }),
      supabase.from('evidence_analyses').select('evidence_id, file_path, status, doc_type, title, quality_flags, created_at')
        .eq('org_id', organization.id).in('evidence_id', itemIds).order('created_at', { ascending: false }),
      supabase.from('evidence_links').select('evidence_id, framework, requirement_id, mapped_by_ai')
        .eq('org_id', organization.id).in('evidence_id', itemIds),
    ])
    setState({ jobs: j.data || [], analyses: a.data || [], links: l.data || [] })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, organization?.id, key])

  useEffect(() => { fetchAll() }, [fetchAll])

  const perItem = useMemo(() => {
    const out = {}
    for (const id of itemIds) {
      const job = state.jobs.find((x) => x.evidence_id === id) || null
      const analysis = state.analyses.find((x) => x.evidence_id === id) || null
      const links = state.links.filter((x) => x.evidence_id === id)
      out[id] = {
        job, analysis,
        mapped: links.filter((x) => x.mapped_by_ai && x.requirement_id).map((x) => x),
        issues: Array.isArray(analysis?.quality_flags) ? analysis.quality_flags.length : 0,
        live: !!job && LIVE.includes(job.status),
      }
    }
    return out
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state, key])

  // An item whose job has not appeared yet still counts as working, for the
  // first two minutes (the queue trigger normally creates it at once).
  const [startedAt] = useState(() => Date.now())
  const live = Object.values(perItem).some((x) => x.live || (!x.job && Date.now() - startedAt < 120000))
  useEffect(() => {
    if (!live) return
    const t = setInterval(fetchAll, POLL_MS)
    return () => clearInterval(t)
  }, [live, fetchAll])

  return { perItem, live, refetch: fetchAll }
}
