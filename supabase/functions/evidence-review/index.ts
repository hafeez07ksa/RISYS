// ── evidence-review ──────────────────────────────────────────────────────────
// AI review of an uploaded document against one control's conditions.
//
//   browser uploads the file (compliance-evidence bucket) → calls this function
//   → text is extracted with a location on every line ("p.3 L.12", "¶41", "Sheet!7")
//   → the Dify workflow "RISYS Evidence Review" returns a verdict per condition
//     with a verbatim quote and its location
//   → every quote is checked against the document; a verdict whose quote is not
//     there counts for nothing
//   → the proposed status is derived in code (review.ts) and the result is saved
//     to evidence_reviews as a DRAFT, with an audit entry
//
// This function never touches compliance_statuses. Only a person, through
// decide_evidence_review(), turns a draft into a status change — the audit-trail
// rule auditors will ask about.
//
// The file is re-read from storage here, and its path must sit under the
// caller's organisation, so the browser cannot have a document from another
// tenant reviewed. The conditions do come from the browser (the checklists live
// in src/data), so they are stored with the review and shown to whoever approves it.
// The organisation's own expected evidence is read here from org_expected_evidence.
//
// Secrets: DIFY_API_URL (e.g. https://dify.example.com), DIFY_EVIDENCE_REVIEW_KEY
// (the workflow app's API key). Optional: EVIDENCE_REVIEW_MAX_CHARS (default 60000).

import { json, errorResponse, adminClient, serveWithCors, requireOrgRole, HttpError } from '../_shared/auth.ts'
import { callRisysAi, risysAiConfigured } from '../_shared/risysAi.ts'
import { encodeBase64 } from 'jsr:@std/encoding@1.0.10/base64'
import { extractLines } from './extract.ts'
import {
  PROMPT_VERSION, buildFindings, parseReviewOutput, proposeStatus, renderDocument, sanitiseConditions,
} from './review.ts'

const BUCKET = 'compliance-evidence'
const MAX_BYTES = 25 * 1024 * 1024
const DIFY_API_URL = (Deno.env.get('DIFY_API_URL') ?? '').replace(/\/+$/, '')
const DIFY_KEY = Deno.env.get('DIFY_EVIDENCE_REVIEW_KEY') ?? ''
const MAX_CHARS = Number(Deno.env.get('EVIDENCE_REVIEW_MAX_CHARS') ?? 60000)
// The compliance writer tier — the same roles that may set statuses and upload evidence.
const REVIEWER_ROLES = ['admin', 'owner', 'risk_manager', 'compliance_officer']

const text = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '')

async function sha256(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('')
}

// The Python risys-ai service (ai-service/), used instead of Dify when RISYS_AI_URL is set.
// It returns verified verdicts; they are mapped onto the evidence_reviews findings shape.
async function runRisysAi(payload: Record<string, unknown>) {
  const requestId = crypto.randomUUID()
  const body = await callRisysAi('/v1/evidence-review', { request_id: requestId, provider: 'groq', language: 'en', ...payload }, requestId)
  const findings = (body.verdicts as { condition: string; result: string; evidence: string; page: number | null }[]).map(v => {
    const verdict = v.result === 'unclear' ? 'insufficient' : v.result
    return {
      id: v.condition, verdict, quote: v.result === 'met' ? v.evidence : '', location: v.page ? `p.${v.page}` : '',
      reason: v.result === 'met' ? '' : v.evidence, quote_verified: v.result === 'met', effective: verdict,
    }
  })
  const proposed = body.proposal === 'compliant' || body.proposal === 'partial' ? body.proposal : 'not_compliant'
  return { findings, proposed, summary: String(body.summary ?? ''), runId: requestId, model: String(body.model ?? '') }
}

async function runWorkflow(inputs: Record<string, string>, userId: string) {
  if (!DIFY_API_URL || !DIFY_KEY) throw new HttpError(503, 'AI evidence review is not configured on this server.')
  const res = await fetch(`${DIFY_API_URL}/v1/workflows/run`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${DIFY_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ inputs, response_mode: 'blocking', user: userId }),
  })
  const body = await res.json().catch(() => ({}))
  if (!res.ok) throw new HttpError(502, `The AI reviewer is unavailable (${res.status}). Try again in a minute.`)
  const run = body?.data ?? {}
  if (run.status !== 'succeeded') {
    const rateLimited = /rate limit|429/i.test(String(run.error ?? ''))
    throw new HttpError(rateLimited ? 429 : 502, rateLimited
      ? 'The AI provider is rate-limiting requests. Try again in a minute.'
      : 'The AI reviewer could not finish this review. Try again, or review the document manually.')
  }
  return { output: String(run.outputs?.result ?? ''), runId: String(body.workflow_run_id ?? run.id ?? '') }
}

serveWithCors(async (req) => {
  try {
    const admin = adminClient()
    const body = await req.json().catch(() => ({}))
    const { user } = await requireOrgRole(req, admin, body.org_id, REVIEWER_ROLES)

    const orgId = body.org_id as string
    const framework = text(body.framework, 40)
    const requirementId = text(body.requirement_id, 40)
    const path = text(body.file?.path, 500)
    if (!framework || !requirementId) throw new HttpError(400, 'framework and requirement_id are required')
    if (!path.startsWith(`${orgId}/`) || path.includes('..')) throw new HttpError(400, 'The file does not belong to this organisation')

    const ctx = body.context ?? {}
    const requirement = text(ctx.requirement, 20000)
    if (!requirement) throw new HttpError(400, 'The control requirement is required')
    let conditions
    try { conditions = sanitiseConditions(ctx.conditions) } catch (e) { throw new HttpError(400, (e as Error).message) }

    // The bytes reviewed are the bytes in storage, not anything the browser sends.
    const { data: blob, error: dlError } = await admin.storage.from(BUCKET).download(path)
    if (dlError || !blob) throw new HttpError(404, 'The uploaded file could not be read')
    const bytes = new Uint8Array(await blob.arrayBuffer())
    if (bytes.byteLength > MAX_BYTES) throw new HttpError(413, 'The file is larger than 25 MB')
    const fileName = text(body.file?.name, 300) || path.split('/').pop()!

    let lines
    try { lines = await extractLines(bytes, fileName) } catch (e) { throw new HttpError(422, (e as Error).message) }
    const document = renderDocument(lines)
    if (document.replace(/\[[^\]]*\]/g, '').trim().length < 40) {
      throw new HttpError(422, 'No readable text was found. Scanned documents need OCR, which this review does not do yet.')
    }
    if (document.length > MAX_CHARS) {
      throw new HttpError(413, `This document is too long for one review (${document.length.toLocaleString()} characters, limit ${MAX_CHARS.toLocaleString()}). Upload the relevant section instead.`)
    }

    // The organisation's own expected evidence is tenant data: read here for the
    // caller's (already verified) organisation, never taken from the browser.
    const { data: held } = await admin.from('org_expected_evidence')
      .select('evidence').eq('org_id', orgId).eq('framework', framework).eq('requirement_id', requirementId)
      .maybeSingle()
    const expectedEvidence = [
      text(ctx.expected_evidence, 5000),
      held?.evidence ? `Evidence the organisation expects to hold:\n${text(held.evidence, 5000)}` : '',
    ].filter(Boolean).join('\n\n')

    let findings, proposed, summary, runId, promptVersion = PROMPT_VERSION
    if (risysAiConfigured()) {
      ;({ findings, proposed, summary, runId } = await runRisysAi({
        control: {
          framework, id: requirementId, title: requirement.slice(0, 300),
          conditions: conditions.map(c => ({ id: c.id, text: c.text })),
          expected_evidence: expectedEvidence ? [expectedEvidence.slice(0, 2000)] : [],
        },
        document: { name: fileName, mime_type: text(body.file?.type, 120) || 'application/octet-stream', content_base64: encodeBase64(bytes) },
      }))
      promptVersion = 'risys-ai/v1'
    } else {
      const run = await runWorkflow({
        control_id: requirementId,
        requirement,
        conditions: JSON.stringify(conditions),
        expected_evidence: expectedEvidence,
        document,
      }, user.id)
      let parsed
      try { parsed = parseReviewOutput(run.output) } catch (e) { throw new HttpError(502, (e as Error).message) }
      findings = buildFindings(conditions, parsed.conditions, lines)
      proposed = proposeStatus(findings)
      summary = parsed.summary
      runId = run.runId
    }

    const file = {
      path, name: fileName, size: bytes.byteLength,
      type: text(body.file?.type, 120) || null, uploaded_at: text(body.file?.uploaded_at, 40) || null,
    }
    const { data: review, error: insError } = await admin.from('evidence_reviews').insert({
      org_id: orgId,
      framework,
      requirement_id: requirementId,
      file,
      document_sha256: await sha256(bytes),
      document_chars: document.length,
      conditions,
      findings,
      summary: text(summary, 2000) || null,
      proposed_status: proposed,
      prompt_version: promptVersion,
      workflow_run_id: runId || null,
      created_by: user.id,
    }).select().single()
    if (insError) throw new Error(`Could not save the review: ${insError.message}`)

    // Written as the service role, so the actor is recorded explicitly.
    const { data: profile } = await admin.from('profiles').select('full_name, email').eq('id', user.id).maybeSingle()
    await admin.from('audit_log').insert({
      org_id: orgId,
      actor_id: user.id,
      actor_name: profile?.full_name || profile?.email || user.email || user.id,
      action: 'evidence_review.drafted',
      entity_type: 'evidence_review',
      entity_id: review.id,
      entity_title: `${framework} ${requirementId}`,
      meta: { proposed_status: proposed, document: fileName, prompt_version: promptVersion, workflow_run_id: runId || null },
    }).then(({ error }) => { if (error) console.error('[evidence-review] audit insert failed:', error.message) })

    return json({ review })
  } catch (err) {
    return errorResponse(err, 'evidence-review')
  }
})
