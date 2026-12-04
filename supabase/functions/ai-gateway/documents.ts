// ── ai-gateway: documents ───────────────────────────────────────────────────────────────
// The bridge between the app and the private risys-ai service. risys-ai has no
// database access; everything it sees is read here.
//
//   ingest  After an evidence upload: the file becomes a new version of its
//           document, chunked and embedded. The previous version is superseded,
//           never overwritten, so approved reviews stay provable.
//   ask     The document assistant. risys-ai decides each step (search, list
//           versions, compare versions, or answer); this function runs every tool
//           with the asking user's own session, so RLS decides what is visible.
//           Answers carry only quotes that appear in what the tools returned.
//
// Secrets: RISYS_AI_URL, RISYS_AI_SECRET (see _shared/risysAi.ts).

import { createClient, type SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { encodeBase64 } from 'jsr:@std/encoding@1.0.10/base64'
import { json, errorResponse, adminClient, requireOrgRole, HttpError, isUuid } from '../_shared/auth.ts'
import { callRisysAi } from '../_shared/risysAi.ts'
import { diffVersions } from './diff.ts'
// Same AI policy and ai_requests log as Ask RISYS and Evidence Intelligence.
import { enforceAiPolicy, logFailure, logOk, newRun, type Run } from './evidence.ts'

const BUCKET = 'compliance-evidence'
const MAX_STEPS = 7 // risys-ai forces an answer after 6 tool calls; one spare
const SEARCH_CANDIDATES = 30
const SEARCH_RESULTS = 8
const WRITER_ROLES = ['admin', 'owner', 'risk_manager', 'compliance_officer']
const ALL_ROLES = [...WRITER_ROLES, 'member', 'auditor', 'viewer']

const text = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '')

async function sha256(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>)
  return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('')
}

/** A client that acts as the caller: every read through it is filtered by RLS. */
function userClient(req: Request): SupabaseClient {
  return createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!, {
    global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } },
    auth: { persistSession: false, autoRefreshToken: false },
  })
}

async function audit(admin: SupabaseClient, orgId: string, userId: string, action: string, entityId: string | null,
                     title: string, meta: Record<string, unknown>) {
  // Written as the service role, so the actor is recorded explicitly.
  const { data: p } = await admin.from('profiles').select('full_name, email').eq('id', userId).maybeSingle()
  const { error } = await admin.from('audit_log').insert({
    org_id: orgId, actor_id: userId, actor_name: p?.full_name || p?.email || userId, action, entity_type: 'document', entity_id: entityId,
    entity_title: title, meta,
  })
  if (error) console.error('[ai-gateway] audit insert failed:', error.message)
}

// ── ingest ───────────────────────────────────────────────────────────────────

async function ingest(req: Request, body: Record<string, unknown>, run: Run) {
  const admin = run.admin
  const orgId = run.orgId
  const userId = run.userId!
  const db = userClient(req)

  const path = text(body.path, 500)
  if (!path.startsWith(`${orgId}/`) || path.includes('..')) throw new HttpError(400, 'The file does not belong to this organisation')
  const fileName = text(body.name, 300) || path.split('/').pop()!
  const title = text(body.title, 300) || fileName.replace(/\.[^.]+$/, '')
  const documentId = isUuid(body.document_id) ? body.document_id : null
  const framework = text(body.framework, 40) || null
  const controlId = text(body.control_id, 40) || null

  const { data: blob, error: dlError } = await db.storage.from(BUCKET).download(path)
  if (dlError || !blob) throw new HttpError(404, 'The uploaded file could not be read')
  const bytes = new Uint8Array(await blob.arrayBuffer())
  const sha = await sha256(bytes)

  // The same bytes as the current version: nothing to do, and no AI call.
  let current = db.from('document_versions').select('id, version_no, sha256, documents!inner(id, title)')
    .eq('org_id', orgId).is('superseded_at', null)
  // A document is its title within one framework and control: the same file name uploaded
  // for another control is a different document, not a new version of this one.
  if (documentId) current = current.eq('document_id', documentId)
  else {
    current = current.eq('documents.title', title)
    current = framework ? current.eq('documents.framework', framework) : current.is('documents.framework', null)
    current = controlId ? current.eq('documents.control_id', controlId) : current.is('documents.control_id', null)
  }
  const { data: cur } = await current.maybeSingle()
  if (cur?.sha256 === sha) return json({ version: cur, unchanged: true })

  const requestId = crypto.randomUUID()
  run.log.model_calls = 1
  const { chunks, model } = await callRisysAi('/v1/chunks', {
    request_id: requestId,
    document: { name: fileName, mime_type: text(body.type, 120) || 'application/octet-stream', content_base64: encodeBase64(bytes) },
  }, requestId)

  const { data: version, error } = await admin.rpc('add_document_version', {
    p_org: orgId, p_document_id: documentId, p_title: title,
    p_framework: framework, p_control_id: controlId,
    p_storage_path: path, p_file_name: fileName, p_sha256: sha, p_uploaded_by: userId,
    p_embedding_model: model, p_chunks: chunks,
  })
  if (error?.message.includes('Document not found')) throw new HttpError(404, 'That document does not exist in this organisation')
  if (error) throw new Error(`Could not save the document version: ${error.message}`)

  run.log.model = model || run.log.model
  await audit(admin, orgId, userId, 'document.version_added', version.document_id, title,
    { version_no: version.version_no, file: fileName, chunks: chunks.length, request_id: requestId })
  return json({ version, unchanged: false })
}

// ── ask ──────────────────────────────────────────────────────────────────────

type Item = Record<string, unknown> & { id: string; text: string }

async function runTool(db: SupabaseClient, orgId: string, requestId: string, tool: string,
                       args: Record<string, unknown>): Promise<Item[]> {
  if (tool === 'search') {
    // Wide vector recall (e5), then a cross-encoder (bge-reranker-v2-m3) picks the best few.
    const query = text(args.query, 500)
    const { embeddings } = await callRisysAi('/v1/embed', { texts: [query], kind: 'query' }, requestId)
    const { data, error } = await db.rpc('match_document_chunks', {
      p_org: orgId, p_embedding: JSON.stringify(embeddings[0]), p_count: SEARCH_CANDIDATES,
      p_include_superseded: args.include_old_versions === true,
    })
    if (error) throw new Error(`Search failed: ${error.message}`)
    const rows = (data ?? []) as Record<string, unknown>[]
    if (!rows.length) return []
    const { scores } = await callRisysAi('/v1/rerank', { query, passages: rows.map(r => String(r.text)) }, requestId)
    return rows.map((r, i) => ({
      id: r.chunk_id, document_id: r.document_id, title: r.title, version_no: r.version_no,
      current: r.current, page: r.page, section: r.section, text: r.text, score: scores[i],
    })).sort((a, b) => b.score - a.score).slice(0, SEARCH_RESULTS) as Item[]
  }

  if (!isUuid(args.document_id)) return []
  const { data: versions } = await db.from('document_versions')
    .select('id, version_no, file_name, uploaded_at, superseded_at, documents(title)')
    .eq('org_id', orgId).eq('document_id', args.document_id).order('version_no')

  if (tool === 'get_versions') {
    return (versions ?? []).map(v => ({
      id: v.id, version_no: v.version_no, title: (v.documents as { title?: string })?.title,
      text: `Version ${v.version_no} (${v.file_name}), uploaded ${v.uploaded_at.slice(0, 10)}, ` +
        (v.superseded_at ? `replaced ${v.superseded_at.slice(0, 10)}` : 'current'),
    }))
  }

  if (tool === 'compare_versions') {
    const pick = (n: unknown) => (versions ?? []).find(v => v.version_no === n)
    const from = pick(args.from_version), to = pick(args.to_version)
    if (!from || !to) return []
    const chunksOf = async (versionId: string) =>
      (await db.from('document_chunks').select('id, page, section, text').eq('version_id', versionId).order('seq')).data ?? []
    return diffVersions(await chunksOf(from.id), from.version_no, await chunksOf(to.id), to.version_no)
  }
  return []
}

async function ask(req: Request, body: Record<string, unknown>, run: Run) {
  const admin = run.admin
  const orgId = run.orgId
  const userId = run.userId!
  const db = userClient(req)
  const question = text(body.question, 2000)
  if (!question) throw new HttpError(400, 'Ask a question')
  const language = body.language === 'ar' ? 'ar' : 'en'

  const requestId = crypto.randomUUID()
  const started = Date.now()
  const steps: { tool: string; args: Record<string, unknown>; result: Item[] }[] = []
  let tokensIn = 0, tokensOut = 0, model = ''

  for (let i = 0; i < MAX_STEPS; i++) {
    const out = await callRisysAi('/v1/agent/step',
      { request_id: requestId, provider: 'groq', language, question, steps }, requestId)
    tokensIn += out.tokens_in; tokensOut += out.tokens_out; model = out.model
    run.log.model_calls += 1; run.log.prompt_tokens = tokensIn; run.log.completion_tokens = tokensOut; run.log.model = model

    if (out.action === 'answer') {
      const items = new Map(steps.flatMap(s => s.result).map(it => [String(it.id), it]))
      const citations = (out.citations as { id: string; quote: string }[]).map(c => {
        const it: Partial<Item> = items.get(c.id) ?? {}
        return { quote: c.quote, document_id: it.document_id ?? null, title: it.title ?? null,
                 version_no: it.version_no ?? null, page: it.page ?? null, section: it.section ?? null }
      })
      await audit(admin, orgId, userId, 'ai.ask', null, 'Document assistant', {
        request_id: requestId, model, tokens_in: tokensIn, tokens_out: tokensOut, grounded: out.grounded,
        tools: steps.map(s => s.tool), ms: Date.now() - started,
      })
      return json({ answer: out.answer, grounded: out.grounded, citations, steps: steps.map(s => ({ tool: s.tool, args: s.args })) })
    }
    steps.push({ tool: out.tool, args: out.args, result: await runTool(db, orgId, requestId, out.tool, out.args) })
  }
  throw new HttpError(502, 'The assistant did not reach an answer.')
}

/** Document versions (`action: 'ingest'`) and the document assistant (`action: 'ask'`). Routed from index.ts. */
export async function handleDocuments(req: Request, body: Record<string, unknown>): Promise<Response> {
  const feature = body.action === 'ask' ? 'document_ask' : 'document_ingest'
  let run: Run | null = null
  try {
    if (body.action !== 'ingest' && body.action !== 'ask') throw new HttpError(400, 'Unknown action')
    const admin = adminClient()
    const { user, role } = await requireOrgRole(req, admin, body.org_id, body.action === 'ask' ? ALL_ROLES : WRITER_ROLES)
    // AI is off unless RISYS staff turned it on for this workspace: checked before any file is read.
    run = newRun({ admin, db: admin, orgId: body.org_id as string, userId: user.id, role, lang: body.language === 'ar' ? 'ar' : 'en' })
    await enforceAiPolicy(admin, run.orgId, run.log)
    run.aiAttempted = true
    const res = body.action === 'ingest' ? await ingest(req, body, run) : await ask(req, body, run)
    if (run.log.model_calls) await logOk(run, feature) // an unchanged file made no AI call
    return res
  } catch (err) {
    if (run) await logFailure(run, feature, err)
    return errorResponse(err, 'ai-gateway')
  }
}
