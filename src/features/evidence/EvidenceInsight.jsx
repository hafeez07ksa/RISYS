import { useEffect, useState } from 'react'
import {
  RefreshCw, CheckCircle2, AlertTriangle, FileText, ChevronDown, ChevronRight, CircleDot, Circle,
  XCircle, MinusCircle, ThumbsUp, ThumbsDown, Quote, ListChecks, Compass, Link2, X,
} from 'lucide-react'
import { StatusBadge } from '@/components/ui/StatusBadge'
import { Spinner } from '@/components/ui/Spinner'
import { Section, ErrorText, personName } from '@/features/audits/parts'
import { AskMark, relTime } from '@/features/ask/askParts'
import { useEvidenceIntelligence } from '@/hooks/useEvidenceAnalysis'
import { useEvidenceItemJobs, queueEvidenceAi, LIVE } from '@/hooks/useEvidenceAiJobs'
import { FRAMEWORK_SHORT, STATUS_CONFIG } from '@/hooks/useCompliance'
import { InlineConfirm } from '@/components/ui/InlineConfirm'
import { tx, language } from '@/lib/i18n'
import { VerdictChip, ConditionCount, MappedByRisys, NeedsPersonChip } from './verdicts'

/* ── Evidence insight (Evidence Intelligence) ────────────────────────────────
 *
 * Shown on an evidence item when AI is compiled in and switched on for the
 * workspace. Every uploaded file is processed in the background (no clicks):
 *   1. Read — what the file is, a summary, what needs attention, key facts
 *      (each with the exact words it relied on, behind "Show proof").
 *   2. Where it fits — the requirements the file is evidence for. Strong
 *      matches (with words found in the file) are mapped by RISYS and marked
 *      "Mapped by RISYS"; possible matches wait for a person to link.
 *   3. Check — against each requirement the item is linked to: a verdict, each
 *      condition met / partly / not met / not shown with its proof, what is
 *      missing, and agree / disagree for reviewers.
 *
 * The item still needs its four-eyes review before it counts: the reviewer
 * sees what RISYS mapped and removes anything that does not fit. RISYS never
 * accepts evidence and never changes a compliance status.
 * -------------------------------------------------------------------------- */

export const DOC_TYPE_LABELS = {
  policy: 'Policy', procedure: 'Procedure', standard: 'Standard', plan: 'Plan', report: 'Report',
  register: 'Register', export: 'System export', screenshot: 'Screenshot', record: 'Record',
  contract: 'Contract', certificate: 'Certificate', training: 'Training record', minutes: 'Meeting minutes', other: 'Other',
}

const FACT_LABELS = [
  ['version', 'Version'], ['document_date', 'Document date'], ['approval_date', 'Approval date'],
  ['approved_by', 'Approved by'], ['owner', 'Owner'], ['next_review_date', 'Next review'],
  ['period_covered', 'Period covered'], ['organisation', 'Organisation'], ['system', 'System'],
  ['classification', 'Classification'], ['signature', 'Signature'],
]

const FLAG_LABELS = {
  draft: 'Marked as a draft', unsigned: 'No signature or sign-off', no_date: 'No date',
  no_approval: 'No approver named', review_overdue: 'Review date has passed',
  other_organisation: 'Names another organisation', incomplete: 'Parts missing or cut off',
  not_evidence: 'Does not look like evidence', low_quality_image: 'Hard to read', cropped: 'Cropped',
  unreadable_parts: 'Some parts could not be read',
}

const UNREADABLE = {
  scanned_pdf: ['This PDF is a scan: its pages are pictures with no text layer.', 'Upload the pages as images (PNG or JPEG) and RISYS can read them.'],
  unsupported_type: ['RISYS cannot read this file type yet.', 'PDF, Word (.docx), Excel (.xlsx), CSV, text and images (PNG, JPEG, WebP) are supported.'],
  password_protected: ['The file is password-protected.', 'Upload a copy without a password.'],
  too_large: ['The file is larger than 15 MB.', 'Upload a smaller copy or split it.'],
  image_too_large: ['The image is larger than 4 MB.', 'Crop it or save it at a lower resolution.'],
  empty: ['The file has no readable text.', 'Check that it is the right file.'],
  corrupt: ['The file could not be opened.', 'It may be damaged. Try saving it again and uploading the new copy.'],
}

const METHOD_LABELS = { pdf_text: 'PDF', docx: 'Word document', xlsx: 'Excel workbook', text: 'Text file', vision: 'Image', ocr: 'Scanned PDF (OCR)' }
const SIGNED_LABELS = { yes: 'Signed', no: 'Not signed', unclear: 'Signature unclear' }

const CONDITION = {
  met:       { label: 'Met', icon: CheckCircle2, color: 'var(--low)' },
  partly:    { label: 'Partly met', icon: CircleDot, color: 'var(--medium)' },
  not_met:   { label: 'Not met', icon: XCircle, color: 'var(--critical)' },
  not_shown: { label: 'Not in this file', icon: MinusCircle, color: 'var(--text-3)' },
}

const SOURCE_LABELS = { nca: 'NCA expected deliverable', risys: 'RISYS evidence guide', control: 'Control text' }

/* ── Section ──────────────────────────────────────────────────────────────── */
export function EvidenceInsight({ item, members, requirements = [], canAnalyse, canReview, canLink, canApproveStatus, me, onLink, onLinksChanged }) {
  const files = (item?.files || []).filter((f) => f?.path)
  const ei = useEvidenceIntelligence(item?.id)
  const refresh = () => { ei.refetch(); onLinksChanged?.() }
  const jobs = useEvidenceItemJobs(item?.id, { onTick: refresh, onSettled: refresh })
  const [error, setError] = useState('')
  const [queueing, setQueueing] = useState(false)
  const reqLinks = (item?.links || []).filter((l) => l.requirement_id)

  const run = (fn) => async (...args) => { setError(''); try { await fn(...args) } catch (e) { setError(e.message) } }

  // Link a suggested requirement, record it, then check the file against it.
  const linkOne = async (filePath, sug, it) => {
    await onLink(it.framework, it.requirement_id)
    await ei.decideSuggestion(sug.id, it.framework, it.requirement_id, 'linked')
    await ei.check(filePath, it.framework, it.requirement_id, { alreadyRead: true })
  }

  // Put files (all, or the ones given) back in the background queue.
  const queue = async (paths = null) => {
    setQueueing(true); setError('')
    try {
      const lang = language() === 'ar' ? 'ar' : 'en'
      if (paths) for (const p of paths) await queueEvidenceAi(item.id, p, lang)
      else await queueEvidenceAi(item.id, null, lang)
      await jobs.refetch()
    } catch (e) { setError(e.message) } finally { setQueueing(false) }
  }

  if (!files.length) return null

  return (
    <Section
      title={<span className="flex items-center" style={{ gap: 8 }}><span className="ask-avatar" style={{ width: 22, height: 22 }}><AskMark size={13} /></span>{tx('Evidence insight')}</span>}
      actions={<span style={{ fontSize: 'var(--t-meta)', color: 'var(--text-3)' }}>{tx('AI advice · a person decides')}</span>}
    >
      <ErrorText>{error}</ErrorText>
      <ProcessingBanner files={files} jobs={jobs} ei={ei} canAnalyse={canAnalyse} queueing={queueing} onQueue={queue} />
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        {files.map((f) => (
          <FileCard key={f.path} file={f} ei={ei} job={jobs.latest[f.path]} members={members} requirements={requirements} reqLinks={reqLinks}
            canAnalyse={canAnalyse} canReview={canReview} canLink={canLink} canApproveStatus={canApproveStatus} me={me}
            onApproveStatus={ei.approveStatus}
            onRead={run(async () => { await ei.analyse(f.path); refresh(); jobs.refetch() })}
            onSuggest={run(async () => { await ei.suggest(f.path); refresh(); jobs.refetch() })}
            onLinkSuggestion={run(async (sug, it) => linkOne(f.path, sug, it))}
            onLinkAll={run(async (sug, its) => { for (const it of its) await linkOne(f.path, sug, it) })}
            onDecideSuggestion={run(ei.decideSuggestion)}
            onCheck={run((fw, req) => ei.check(f.path, fw, req))}
            onDecide={run(ei.decide)} />
        ))}
      </div>
      <p style={{ margin: '14px 0 0', fontSize: 'var(--t-meta)', color: 'var(--text-3)' }}>
        {tx('RISYS shows a fact, a strong match or a met condition only when its exact words were found in the file. It never accepts evidence. A compliance status changes only when a second person approves a check of accepted evidence.')}
      </p>
    </Section>
  )
}

/* ── One file ─────────────────────────────────────────────────────────────── */
function fileState(a) {
  if (!a) return { label: 'Not read yet', tone: 'neutral' }
  if (a.status === 'unreadable') return { label: 'Can’t read', tone: 'neutral' }
  const n = (a.quality_flags || []).length
  return n ? { label: 'Needs attention', tone: 'medium', count: n } : { label: 'Looks good', tone: 'low' }
}

function FileCard({ file, ei, job, members, requirements, reqLinks, canAnalyse, canReview, canLink, canApproveStatus, me, onApproveStatus, onRead, onSuggest, onLinkSuggestion, onLinkAll, onDecideSuggestion, onCheck, onDecide }) {
  const a = ei.latestAnalysis[file.path]
  const bg = job && LIVE.includes(job.status) ? job : null
  const reading = ei.busy === `read:${file.path}` || (bg && bg.step === 'read')
  const suggesting = ei.busy === `suggest:${file.path}` || (bg && (bg.step === 'suggest' || bg.step === 'map'))
  const state = bg && !a ? { label: bg.status === 'queued' ? 'Waiting to be read' : 'Reading…', tone: 'brand' } : fileState(a)
  const blocked = !!ei.busy || !!bg
  const [proof, setProof] = useState(false)
  return (
    <div style={{ border: '1px solid var(--border)', borderRadius: 10, overflow: 'hidden', background: 'var(--bg-2)' }}>
      <div className="flex items-center" style={{ gap: 10, padding: '10px 14px', borderBottom: '1px solid var(--border)', flexWrap: 'wrap' }}>
        <FileText size={15} style={{ flexShrink: 0, color: 'var(--text-3)' }} />
        <span style={{ fontSize: 'var(--t-body)', fontWeight: 600, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: '1 1 160px' }} dir="auto">{file.name}</span>
        {a?.status === 'done' && <StatusBadge tone="brand" dot={false} label={tx(DOC_TYPE_LABELS[a.doc_type] || 'Other')} />}
        <StatusBadge tone={state.tone} label={state.count ? `${tx(state.label)} · ${state.count}` : tx(state.label)} />
        {bg && a && <BackgroundChip job={bg} />}
        {canAnalyse && !bg && (
          <button className={a ? 'btn-ghost' : 'btn-secondary'} disabled={blocked} onClick={onRead} style={{ padding: '4px 10px' }}>
            {reading ? <Spinner size="sm" /> : a ? <RefreshCw size={12} /> : <AskMark size={12} tone="dark" />}
            {a ? tx('Read again') : tx('Read with RISYS')}
          </button>
        )}
      </div>

      <div style={{ padding: '14px 14px 4px' }}>
        {reading ? (bg ? <BackgroundWorking text={bg.status === 'queued' ? tx('Waiting in line. RISYS reads files one at a time.') : tx('RISYS is reading the file…')} /> : <Working text={tx('RISYS is reading the file…')} />)
          : !a ? <Muted>{canAnalyse ? tx('Not read yet.') : tx('Not read yet. A compliance officer, or the person who added it, can ask RISYS to read it.')}</Muted>
          : a.status === 'unreadable' ? <Unreadable reason={a.error} />
          : <ReadResult a={a} members={members} proof={proof} setProof={setProof} />}
        {job?.status === 'failed' && <JobFailed job={job} />}
      </div>

      {a?.status === 'done' && (
        <SuggestionsBlock file={file} sug={ei.latestSuggestion[file.path]} decisions={ei.suggestionDecisions}
          reqLinks={reqLinks} busy={suggesting} background={!!bg} disabled={blocked} canAnalyse={canAnalyse} canLink={canLink}
          members={members} proof={proof} onSuggest={onSuggest} onLink={onLinkSuggestion} onLinkAll={onLinkAll} onDecide={onDecideSuggestion} />
      )}

      {a?.status !== 'unreadable' && (
        <ChecksBlock file={file} a={a} ei={ei} job={bg} members={members} requirements={requirements} reqLinks={reqLinks}
          canAnalyse={canAnalyse} canReview={canReview} canApproveStatus={canApproveStatus} me={me} onApproveStatus={onApproveStatus}
          proof={proof} onCheck={onCheck} onDecide={onDecide} />
      )}
    </div>
  )
}

const Muted = ({ children }) => <p style={{ margin: '0 0 10px', fontSize: 'var(--t-sm)', color: 'var(--text-3)' }}>{children}</p>

function Working({ text }) {
  const [slow, setSlow] = useState(false)
  useEffect(() => { const t = setTimeout(() => setSlow(true), 9000); return () => clearTimeout(t) }, [])
  return (
    <div className="flex items-center" style={{ gap: 10, fontSize: 'var(--t-sm)', color: 'var(--text-3)', marginBottom: 10 }}>
      <span className="ask-dots"><span /><span /><span /></span>
      {slow ? tx('Still working — waiting for the AI provider’s per-minute limit…') : text}
    </div>
  )
}

function Unreadable({ reason }) {
  const [what, fix] = UNREADABLE[reason] || UNREADABLE.corrupt
  return (
    <div className="flex" style={{ gap: 8, alignItems: 'flex-start', marginBottom: 10 }}>
      <AlertTriangle size={14} style={{ color: 'var(--medium)', flexShrink: 0, marginTop: 2 }} />
      <div style={{ fontSize: 'var(--t-sm)' }}>
        <div style={{ color: 'var(--text)' }}>{tx(what)}</div>
        <div style={{ color: 'var(--text-3)' }}>{tx(fix)}</div>
      </div>
    </div>
  )
}

/* ── Phase 1 result ───────────────────────────────────────────────────────── */
function ReadResult({ a, members, proof, setProof }) {
  const facts = FACT_LABELS.filter(([k]) => a.details?.[k]?.value)
  const flags = Array.isArray(a.quality_flags) ? a.quality_flags : []
  const dropped = a.details?._meta?.dropped_unverified || 0
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12, marginBottom: 10 }}>
      {(a.title || a.signed || a.is_draft) && (
        <div className="flex items-center" style={{ gap: 6, flexWrap: 'wrap' }}>
          {a.title && <span style={{ fontSize: 'var(--t-body)', fontWeight: 600, color: 'var(--text)' }}><bdi>{a.title}</bdi></span>}
          {a.signed && <StatusBadge tone={a.signed === 'yes' ? 'low' : a.signed === 'no' ? 'critical' : 'neutral'} label={tx(SIGNED_LABELS[a.signed])} />}
          {a.is_draft && <StatusBadge tone="medium" label={tx('Draft')} />}
        </div>
      )}

      {a.summary && <p style={{ margin: 0, fontSize: 'var(--t-body)', lineHeight: 1.6, color: 'var(--text-2)' }} dir="auto">{a.summary}</p>}

      {flags.length > 0 && (
        <div style={{ background: 'var(--medium-bg)', border: '1px solid var(--medium-bd)', borderRadius: 8, padding: '9px 12px', display: 'flex', flexDirection: 'column', gap: 5 }}>
          <div style={{ fontSize: 'var(--t-meta)', fontWeight: 600, color: 'var(--medium)' }}>{tx('Needs attention')}</div>
          {flags.map((fl) => (
            <div key={fl.code} className="flex" style={{ gap: 7, alignItems: 'flex-start', fontSize: 'var(--t-sm)' }}>
              <AlertTriangle size={13} style={{ color: 'var(--medium)', flexShrink: 0, marginTop: 2 }} />
              <span><span style={{ color: 'var(--text)' }}>{tx(FLAG_LABELS[fl.code] || fl.code)}</span>
                {fl.note ? <span style={{ color: 'var(--text-3)' }}> — <bdi>{fl.note}</bdi></span> : null}</span>
            </div>
          ))}
        </div>
      )}

      {facts.length > 0 ? (
        <div>
          <div className="flex items-center justify-between" style={{ marginBottom: 6 }}>
            <span style={{ fontSize: 'var(--t-meta)', fontWeight: 600, color: 'var(--text-2)' }}>{tx('Key facts')}</span>
            <ProofToggle on={proof} set={setProof} />
          </div>
          <dl style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(200px, 1fr))', gap: '10px 18px', margin: 0 }}>
            {facts.map(([k, label]) => {
              const f = a.details[k]
              return (
                <div key={k} style={{ minWidth: 0 }}>
                  <dt style={{ fontSize: 'var(--t-meta)', color: 'var(--text-3)' }}>{tx(label)}</dt>
                  <dd style={{ margin: 0, fontSize: 'var(--t-body)', color: 'var(--text)' }}><bdi>{k === 'signature' ? tx('Yes') : f.value}</bdi></dd>
                  {proof && f.quote && <ProofLine quote={f.quote} />}
                </div>
              )
            })}
          </dl>
        </div>
      ) : <Muted>{tx('No key facts (version, dates, approver, owner) were found in the file.')}</Muted>}

      {a.topics?.length > 0 && (
        <div className="flex items-center" style={{ gap: 5, flexWrap: 'wrap' }}>
          {a.topics.map((t) => <span key={t} className="badge badge-neutral" style={{ fontSize: 'var(--t-meta)' }}>{t}</span>)}
        </div>
      )}

      <Footer parts={[
        `${tx('Read')} ${relTime(a.created_at)} · ${personName(members, a.requested_by)}`,
        `${tx(METHOD_LABELS[a.extraction_method] || a.extraction_method)}${a.pages ? ` · ${a.pages} ${tx('pages')}` : ''}`,
        a.read_partially ? tx('Long document: the start and end were read.') : null,
        dropped === 1 ? tx('1 fact left out because its words were not found in the file') : null,
        dropped > 1 ? `${dropped} ${tx('facts left out because their words were not found in the file')}` : null,
      ]} />
    </div>
  )
}

function ProofToggle({ on, set }) {
  return (
    <button type="button" className="btn-ghost" onClick={() => set(!on)} style={{ padding: '2px 8px', fontSize: 'var(--t-meta)' }}>
      <Quote size={11} /> {on ? tx('Hide proof') : tx('Show proof')}
    </button>
  )
}

function ProofLine({ quote }) {
  return (
    <div className="flex" style={{ gap: 5, alignItems: 'flex-start', fontSize: 'var(--t-meta)', color: 'var(--text-3)', marginTop: 3 }}
      title={tx('These exact words were found in the file.')}>
      <CheckCircle2 size={11} style={{ color: 'var(--low)', flexShrink: 0, marginTop: 2 }} />
      <q dir="auto" style={{ fontStyle: 'italic' }}>{quote}</q>
    </div>
  )
}

function Footer({ parts }) {
  return (
    <div style={{ fontSize: 'var(--t-meta)', color: 'var(--text-3)', display: 'flex', flexWrap: 'wrap', gap: '2px 12px' }}>
      {parts.filter(Boolean).map((p, i) => <span key={i}>{p}</span>)}
    </div>
  )
}

/* ── Phase 3: where this file fits ────────────────────────────────────────── */
const STRENGTH = {
  strong:   { label: 'Strong match', tone: 'low' },
  possible: { label: 'Possible match', tone: 'neutral' },
}

function SuggestionsBlock({ file, sug, decisions, reqLinks, busy, background, disabled, canAnalyse, canLink, members, proof, onSuggest, onLink, onLinkAll, onDecide }) {
  const items = sug?.suggestions || []
  const dec = (sug && decisions[sug.id]) || {}
  const linkFor = (it) => reqLinks.find((l) => l.framework === it.framework && l.requirement_id === it.requirement_id)
  const isLinked = (it) => !!linkFor(it)
  const open = items.filter((it) => !isLinked(it) && !dec[`${it.framework}|${it.requirement_id}`])
  const strongOpen = open.filter((it) => it.strength === 'strong')
  return (
    <div style={{ borderTop: '1px solid var(--border)', padding: '10px 14px 12px' }}>
      <div className="flex items-center" style={{ gap: 6, marginBottom: 8, flexWrap: 'wrap' }}>
        <Compass size={13} style={{ color: 'var(--text-3)' }} />
        <span style={{ fontSize: 'var(--t-meta)', fontWeight: 600, color: 'var(--text-2)', flex: 1 }}>{tx('Where this file fits')}</span>
        {canLink && strongOpen.length > 1 && !busy && (
          <button className="btn-secondary" disabled={disabled} onClick={() => onLinkAll(sug, strongOpen)} style={{ padding: '3px 10px' }}>
            <Link2 size={12} /> {tx('Link all strong matches')} ({strongOpen.length})
          </button>
        )}
        {canAnalyse && !busy && (
          <button className="btn-ghost" disabled={disabled} onClick={onSuggest} style={{ padding: '3px 9px' }}>
            {sug ? <RefreshCw size={12} /> : <AskMark size={12} tone="dark" />} {sug ? tx('Find again') : tx('Find matching requirements')}
          </button>
        )}
      </div>

      {busy ? (background ? <BackgroundWorking text={tx('Finding the requirements this file is evidence for…')} /> : <Working text={tx('Finding the requirements this file is evidence for…')} />)
        : !sug ? <Muted>{tx('RISYS can suggest which requirements this file is evidence for.')}</Muted>
        : !items.length ? <Muted>{tx('RISYS found no requirement this file is clear evidence for.')}</Muted>
        : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {items.map((it) => {
              const k = `${it.framework}|${it.requirement_id}`
              const d = dec[k]
              const linked = isLinked(it) || d?.decision === 'linked'
              const dismissed = !linked && d?.decision === 'dismissed'
              const st = STRENGTH[it.strength] || STRENGTH.possible
              return (
                <div key={k} style={{ border: '1px solid var(--border)', borderRadius: 8, padding: '8px 10px', background: 'var(--bg)', opacity: dismissed ? 0.6 : 1 }}>
                  <div className="flex items-center" style={{ gap: 8, flexWrap: 'wrap' }}>
                    <span className="mono" style={{ fontSize: 'var(--t-meta)', fontWeight: 600, color: 'var(--crimson)', whiteSpace: 'nowrap' }}>
                      {FRAMEWORK_SHORT[it.framework] || it.framework} {it.requirement_id}
                    </span>
                    <span dir="auto" title={it.text} style={{ flex: '1 1 180px', minWidth: 0, fontSize: 'var(--t-sm)', color: 'var(--text-2)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', textAlign: 'start' }}>
                      {it.subdomain ? `${it.subdomain} — ` : ''}{it.text}
                    </span>
                    <StatusBadge tone={st.tone} label={tx(st.label)} />
                    {linked ? (
                      linkFor(it)?.mapped_by_ai ? <MappedByRisys />
                        : <span className="flex items-center" style={{ gap: 4, fontSize: 'var(--t-meta)', color: 'var(--low)' }}><CheckCircle2 size={12} /> {tx('Linked')}</span>
                    ) : dismissed ? (
                      <span className="flex items-center" style={{ gap: 6, fontSize: 'var(--t-meta)', color: 'var(--text-3)' }}>
                        {tx('Not relevant')}
                        {canLink && <button type="button" className="btn-ghost" style={{ padding: '0 6px', fontSize: 'var(--t-meta)' }} disabled={disabled} onClick={() => onDecide(sug.id, it.framework, it.requirement_id, null)}>{tx('Undo')}</button>}
                      </span>
                    ) : canLink ? (
                      <span className="flex items-center" style={{ gap: 2 }}>
                        <button className="btn-secondary" disabled={disabled} onClick={() => onLink(sug, it)} style={{ padding: '3px 10px' }}><Link2 size={12} /> {tx('Link')}</button>
                        <button type="button" className="btn-ghost" title={tx('Not relevant')} disabled={disabled} onClick={() => onDecide(sug.id, it.framework, it.requirement_id, 'dismissed')} style={{ padding: '3px 6px' }}><X size={13} /></button>
                      </span>
                    ) : null}
                  </div>
                  {it.reason && !dismissed && <div dir="auto" style={{ fontSize: 'var(--t-sm)', color: 'var(--text-3)', marginTop: 3 }}>{it.reason}</div>}
                  {proof && it.quote && !dismissed && <ProofLine quote={it.quote} />}
                </div>
              )
            })}
          </div>
        )}
      {sug && !busy && (
        <div style={{ marginTop: 8 }}>
          {sug.confidence === 'low' && <div style={{ marginBottom: 6 }}><NeedsPersonChip confidence="low"
            reason={tx('A suggested requirement has no quote from the file, so RISYS mapped none of these by itself.')} /></div>}
          <Footer parts={[
            `${tx('Suggested')} ${relTime(sug.created_at)} · ${personName(members, sug.requested_by)}`,
            tx('Only requirements in your workspace’s frameworks are suggested. RISYS maps strong matches itself; possible matches wait for someone to link them. The reviewer checks every mapping before accepting the evidence.'),
          ]} />
        </div>
      )}
    </div>
  )
}

/* ── Phase 2: checks against linked requirements ──────────────────────────── */
function ChecksBlock({ file, a, ei, job, members, requirements, reqLinks: allLinks, canAnalyse, canReview, canApproveStatus, me, onApproveStatus, proof, onCheck, onDecide }) {
  // RISYS mappings belong to the file they came from; a person's link covers every file of the item.
  const reqLinks = allLinks.filter((l) => {
    if (!l.mapped_by_ai || !l.ai_suggestion_id) return true
    const from = ei.suggestionFile[l.ai_suggestion_id]
    return from === undefined || from === file.path
  })
  return (
    <div style={{ borderTop: '1px solid var(--border)', background: 'var(--surface)', padding: '10px 14px 12px' }}>
      <div className="flex items-center" style={{ gap: 6, marginBottom: reqLinks.length ? 8 : 0 }}>
        <ListChecks size={13} style={{ color: 'var(--text-3)' }} />
        <span style={{ fontSize: 'var(--t-meta)', fontWeight: 600, color: 'var(--text-2)' }}>{tx('Does this file meet the requirement?')}</span>
      </div>
      {reqLinks.length > 0 && (
        <p style={{ margin: '0 0 8px', fontSize: 'var(--t-meta)', color: 'var(--text-3)' }}>
          {tx('For each requirement this file is linked to, RISYS takes what NCA expects as evidence and looks for it in the file. Open a row to see each condition, the words it found and what is missing.')}
        </p>
      )}
      {!reqLinks.length ? (
        <p style={{ margin: '4px 0 0', fontSize: 'var(--t-sm)', color: 'var(--text-3)' }}>{tx('Nothing is linked yet. Link a requirement above or under “Used for”, and RISYS checks the file against it.')}</p>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          {reqLinks.map((l) => {
            const key = ei.checkKey(file.path, l.framework, l.requirement_id)
            const req = requirements.find((r) => r.framework === l.framework && r.requirement_id === l.requirement_id)
            return (
              <CheckRow key={l.id} link={l} req={req} c={ei.latestCheck[key]} decisions={ei.decisionsByCheck}
                busy={ei.busy === `check:${key}` || (job?.step === 'check' && !ei.latestCheck[key])} disabled={!!ei.busy || !!job} canRun={canAnalyse && a?.status !== 'unreadable'}
                canReview={canReview} canApproveStatus={canApproveStatus} me={me} onApproveStatus={onApproveStatus} members={members} proof={proof}
                onCheck={() => onCheck(l.framework, l.requirement_id)} onDecide={onDecide} />
            )
          })}
        </div>
      )}
    </div>
  )
}

function CheckRow({ link, req, c, decisions, busy, disabled, canRun, canReview, canApproveStatus, me, onApproveStatus, members, proof, onCheck, onDecide }) {
  const [open, setOpen] = useState(false)
  // The database decides; this only hides the action where it would certainly be refused.
  const disputed = Object.values(decisions[c?.id] || {}).some((d) => d.decision === 'disagree')
  const canApprove = canApproveStatus && c && c.requested_by !== me && STATUS_FROM_VERDICT[c.verdict] && !disputed
  const short = FRAMEWORK_SHORT[link.framework] || link.framework
  return (
    <div style={{ border: '1px solid var(--border)', borderRadius: 8, background: 'var(--bg)' }}>
      <div className="flex items-center" style={{ gap: 8, padding: '8px 10px', flexWrap: 'wrap' }}>
        <button type="button" onClick={() => c && setOpen(!open)} disabled={!c}
          className="btn-link is-muted"
          aria-label={open ? tx('Hide') : tx('Show')}>
          {c ? (open ? <ChevronDown size={14} /> : <ChevronRight size={14} className="rtl-flip" />) : <Circle size={10} />}
        </button>
        <span className="mono" style={{ fontSize: 'var(--t-meta)', fontWeight: 600, color: 'var(--crimson)', whiteSpace: 'nowrap' }}>{short} {link.requirement_id}</span>
        {link.mapped_by_ai && <MappedByRisys compact />}
        <span dir="auto" style={{ flex: '1 1 180px', minWidth: 0, fontSize: 'var(--t-sm)', color: 'var(--text-2)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', textAlign: 'start' }} title={req?.requirement_text}>
          {req?.requirement_text || ''}
        </span>
        {busy ? <span className="flex items-center" style={{ gap: 6, fontSize: 'var(--t-meta)', color: 'var(--text-3)' }}><Spinner size="sm" /> {tx('Checking…')}</span>
          : c ? <>
            <VerdictChip verdict={c.verdict} />
            <ConditionCount conditions={c.conditions} />
            <NeedsPersonChip confidence={c.confidence} />
          </> : <span style={{ fontSize: 'var(--t-meta)', color: 'var(--text-3)' }}>{tx('Not checked yet')}</span>}
        {canRun && (
          <button className="btn-ghost" disabled={disabled} onClick={async () => { await onCheck(); setOpen(true) }} style={{ padding: '3px 9px' }}>
            {c ? <RefreshCw size={12} /> : <AskMark size={12} tone="dark" />} {c ? tx('Check again') : tx('Check')}
          </button>
        )}
      </div>
      {c && open && <CheckDetail c={c} decisions={decisions[c.id] || {}} canReview={canReview} members={members} proof={proof} onDecide={onDecide}
        onApprove={canApprove ? onApproveStatus : null} />}
    </div>
  )
}

function CheckDetail({ c, decisions, canReview, members, proof, onDecide, onApprove }) {
  const downgraded = (c.meta?.downgraded || []).length
  return (
    <div style={{ borderTop: '1px solid var(--border)', padding: '10px 12px 12px', display: 'flex', flexDirection: 'column', gap: 10 }}>
      {c.summary && <p style={{ margin: 0, fontSize: 'var(--t-sm)', lineHeight: 1.6, color: 'var(--text-2)' }} dir="auto">{c.summary}</p>}

      <div style={{ display: 'flex', flexDirection: 'column' }}>
        {(c.conditions || []).map((cond, i) => (
          <ConditionRow key={cond.id} cond={cond} first={i === 0} decision={decisions[cond.id]} canReview={canReview}
            members={members} proof={proof} onDecide={(d, note) => onDecide(c.id, cond.id, d, note)} />
        ))}
      </div>

      {c.missing?.length > 0 && (
        <div style={{ background: 'var(--surface)', borderRadius: 8, padding: '8px 12px' }}>
          <div style={{ fontSize: 'var(--t-meta)', fontWeight: 600, color: 'var(--text-2)', marginBottom: 4 }}>{tx('To fully meet this requirement, add')}</div>
          <ul style={{ margin: 0, paddingInlineStart: 18, listStyle: 'disc', fontSize: 'var(--t-sm)', color: 'var(--text)' }}>
            {c.missing.map((m, i) => <li key={i}><bdi>{m}</bdi></li>)}
          </ul>
        </div>
      )}

      {onApprove && <ApproveStatus c={c} onApprove={onApprove} />}

      <Footer parts={[
        `${tx('Checked')} ${relTime(c.created_at)} · ${personName(members, c.requested_by)}`,
        downgraded === 1 ? tx('1 condition set to “Not in this file” because its words were not found') : null,
        downgraded > 1 ? `${downgraded} ${tx('conditions set to “Not in this file” because their words were not found')}` : null,
      ]} />
    </div>
  )
}

/* ── A second person turns a check of accepted evidence into the compliance status ── */
const STATUS_FROM_VERDICT = { supports: 'compliant', partly: 'partial', does_not_support: 'not_compliant' }

function ApproveStatus({ c, onApprove }) {
  const [done, setDone] = useState(false)
  const label = STATUS_CONFIG[STATUS_FROM_VERDICT[c.verdict]]?.label
  if (done) {
    return (
      <p className="flex items-center" style={{ gap: 6, margin: 0, fontSize: 'var(--t-sm)', color: 'var(--text-2)' }}>
        <CheckCircle2 size={14} style={{ color: '#166534' }} /> {tx('Compliance status set to')} {label}.
      </p>
    )
  }
  return (
    <div className="flex items-center" style={{ gap: 10, flexWrap: 'wrap', background: 'var(--surface)', borderRadius: 8, padding: '8px 12px' }}>
      <span style={{ flex: '1 1 240px', fontSize: 'var(--t-sm)', color: 'var(--text-2)' }}>
        {tx('As the second reviewer, you can set this requirement’s compliance status from this check:')} <strong>{label}</strong>
      </span>
      <InlineConfirm tone="neutral" triggerClassName="btn-secondary" confirmLabel={tx('Approve')}
        message={`${tx('Set the compliance status to')} ${label}?`}
        onConfirm={async () => { await onApprove(c.id); setDone(true) }}>
        {tx('Approve status')}
      </InlineConfirm>
    </div>
  )
}

function ConditionRow({ cond, first, decision, canReview, members, proof, onDecide }) {
  const st = CONDITION[cond.status] || CONDITION.not_shown
  const Icon = st.icon
  const [noting, setNoting] = useState(false)
  const [note, setNote] = useState(decision?.note || '')
  const [busy, setBusy] = useState(false)
  const act = async (d, n) => { setBusy(true); try { await onDecide(d, n); setNoting(false) } finally { setBusy(false) } }
  return (
    <div style={{ display: 'flex', gap: 9, padding: '8px 0', borderTop: first ? 'none' : '1px solid var(--border)' }}>
      <Icon size={15} style={{ color: st.color, flexShrink: 0, marginTop: 2 }} />
      <div style={{ flex: 1, minWidth: 0 }}>
        <div className="flex items-center" style={{ gap: 6, flexWrap: 'wrap' }}>
          <span style={{ fontSize: 'var(--t-meta)', fontWeight: 600, color: st.color }}>{tx(st.label)}</span>
          <span style={{ fontSize: 'var(--t-meta)', color: 'var(--text-3)' }} title={tx(SOURCE_LABELS[cond.source] || '')}>· {cond.ref}</span>
        </div>
        <div style={{ fontSize: 'var(--t-sm)', color: 'var(--text)', marginTop: 1 }}>{cond.text}</div>
        {cond.reason && <div style={{ fontSize: 'var(--t-sm)', color: 'var(--text-3)', marginTop: 2 }} dir="auto">{cond.reason}</div>}
        {proof && cond.quote && <ProofLine quote={cond.quote} />}

        {decision && !noting && (
          <div className="flex items-center" style={{ gap: 6, marginTop: 5, fontSize: 'var(--t-meta)', color: decision.decision === 'agree' ? 'var(--low)' : 'var(--critical)' }}>
            {decision.decision === 'agree' ? <ThumbsUp size={11} /> : <ThumbsDown size={11} />}
            <span>{decision.decision === 'agree' ? tx('Agreed') : tx('Disagreed')} · {personName(members, decision.decided_by)}</span>
            {decision.note && <span style={{ color: 'var(--text-3)' }}>— <bdi>{decision.note}</bdi></span>}
            {canReview && <button type="button" className="btn-ghost" style={{ padding: '0 6px', fontSize: 'var(--t-meta)' }} disabled={busy} onClick={() => act(null, null)}>{tx('Undo')}</button>}
          </div>
        )}
        {noting && (
          <div style={{ display: 'flex', gap: 6, marginTop: 6, flexWrap: 'wrap' }}>
            <input className="risys-input" style={{ flex: '1 1 220px', fontSize: 'var(--t-sm)' }} value={note} maxLength={500} autoFocus
              placeholder={tx('What did RISYS get wrong? (optional)')} onChange={(e) => setNote(e.target.value)} />
            <button className="btn-secondary" disabled={busy} onClick={() => act('disagree', note.trim())}>{busy ? <Spinner size="sm" /> : null}{tx('Save')}</button>
            <button className="btn-ghost" disabled={busy} onClick={() => setNoting(false)}>{tx('Cancel')}</button>
          </div>
        )}
      </div>
      {canReview && !decision && !noting && (
        <div className="flex" style={{ gap: 2, flexShrink: 0, alignItems: 'flex-start' }}>
          <button type="button" className="btn-ghost" title={tx('Agree')} disabled={busy} onClick={() => act('agree', null)} style={{ padding: '3px 6px' }}><ThumbsUp size={13} /></button>
          <button type="button" className="btn-ghost" title={tx('Disagree')} disabled={busy} onClick={() => setNoting(true)} style={{ padding: '3px 6px' }}><ThumbsDown size={13} /></button>
        </div>
      )}
    </div>
  )
}

/* ── Background processing ────────────────────────────────────────────────── */
const STEP_LABELS = {
  read: 'Reading…', suggest: 'Finding where it fits…', map: 'Mapping…', check: 'Checking…', done: 'Done',
}

function BackgroundChip({ job }) {
  return (
    <span className="flex items-center" style={{ gap: 6, fontSize: 'var(--t-meta)', color: 'var(--text-3)', whiteSpace: 'nowrap' }}>
      <Spinner size="sm" /> {job.status === 'queued' ? tx('Waiting in line') : tx(STEP_LABELS[job.step] || 'Working…')}
    </span>
  )
}

function BackgroundWorking({ text }) {
  return (
    <div className="flex items-center" style={{ gap: 10, fontSize: 'var(--t-sm)', color: 'var(--text-3)', marginBottom: 10 }}>
      <span className="ask-dots"><span /><span /><span /></span>{text}
    </div>
  )
}

function JobFailed({ job }) {
  return (
    <div className="flex" style={{ gap: 6, alignItems: 'flex-start', fontSize: 'var(--t-meta)', color: 'var(--critical)', margin: '0 0 10px' }}>
      <AlertTriangle size={12} style={{ flexShrink: 0, marginTop: 2 }} />
      <span>{tx('RISYS could not finish this file in the background.')}{job.last_error ? <span style={{ color: 'var(--text-3)' }}> <bdi>{job.last_error}</bdi></span> : null}</span>
    </div>
  )
}

function ProcessingBanner({ files, jobs, ei, canAnalyse, queueing, onQueue }) {
  if (jobs.loading || ei.loading) return null
  const p = jobs.progress
  const failed = Object.values(jobs.latest).filter((j) => j.status === 'failed').map((j) => j.file_path)
  const unprocessed = files.filter((f) => !jobs.latest[f.path] && !ei.latestAnalysis[f.path])
  const box = (tone, children) => (
    <div className="flex items-center" style={{
      gap: 10, flexWrap: 'wrap', padding: '10px 14px', marginBottom: 14, borderRadius: 10, fontSize: 'var(--t-sm)',
      border: '1px solid var(--border)', background: tone === 'warn' ? 'var(--surface)' : 'var(--bg-2)', color: 'var(--text-2)',
    }}>{children}</div>
  )

  if (jobs.live) {
    const finished = p.total - p.live
    return box('info', <>
      <span className="ask-dots"><span /><span /><span /></span>
      <span style={{ flex: 1, minWidth: 200 }}>
        <strong style={{ color: 'var(--text)' }}>{tx('RISYS is processing this evidence in the background.')}</strong>{' '}
        {p.total > 1 ? `${finished} ${tx('of')} ${p.total} ${tx('files done.')} ` : ''}
        {tx('It reads each file, maps the requirements it clearly supports and checks it against them. You can leave this page.')}
      </span>
    </>)
  }
  if (failed.length && canAnalyse) {
    return box('warn', <>
      <AlertTriangle size={14} style={{ color: 'var(--medium)', flexShrink: 0 }} />
      <span style={{ flex: 1, minWidth: 200 }}>{failed.length === 1 ? tx('RISYS could not finish 1 file.') : `${tx('RISYS could not finish')} ${failed.length} ${tx('files.')}`}</span>
      <button className="btn-secondary" disabled={queueing} onClick={() => onQueue(failed)} style={{ padding: '4px 10px' }}>
        {queueing ? <Spinner size="sm" /> : <RefreshCw size={12} />} {tx('Try again')}
      </button>
    </>)
  }
  if (unprocessed.length && canAnalyse) {
    return box('info', <>
      <AskMark size={14} tone="dark" />
      <span style={{ flex: 1, minWidth: 200 }}>{tx('RISYS can read these files, map the requirements they clearly support and check them, in the background.')}</span>
      <button className="btn-secondary" disabled={queueing || !!ei.busy} onClick={() => onQueue(unprocessed.map((f) => f.path))} style={{ padding: '4px 10px' }}>
        {queueing ? <Spinner size="sm" /> : <AskMark size={12} tone="dark" />} {tx('Process with RISYS')}
      </button>
    </>)
  }
  return null
}
