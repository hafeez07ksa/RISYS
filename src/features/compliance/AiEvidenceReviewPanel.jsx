import { useState } from 'react'
import {
  FileSearch, Upload, Loader2, CheckCircle2, XCircle, HelpCircle, MinusCircle, AlertTriangle, FileText, Info, ShieldCheck,
} from 'lucide-react'
import { useAuth } from '@/hooks/useAuth'
import { usePeople } from '@/hooks/usePeople'
import { useComplianceEvidence, useEvidenceReviews, STATUS_CONFIG } from '@/hooks/useCompliance'
import { tallyFindings } from '@/lib/evidenceReview'
import { DateField } from '@/components/ui/DateField'
import { tx, appLocale } from '@/lib/i18n'

/* ── AI evidence review ──────────────────────────────────────────────────────
 *
 * Upload an existing document; the AI checks it against each of the control's
 * conditions and drafts a verdict with the page or line it relied on. Every
 * quote is verified against the document before it can count.
 *
 * The AI never changes a status. A draft only becomes a status change when a
 * compliance writer (compliance officer, risk manager, admin, owner) approves
 * it — decide_evidence_review() then updates the
 * status, links the document as evidence and writes the audit log together.
 * -------------------------------------------------------------------------- */

const MAX_BYTES = 25 * 1024 * 1024
const ACCEPT = '.pdf,.docx,.xlsx,.xls,.csv,.txt,.md'

const VERDICT = {
  met:            { label: tx('Met'),            Icon: CheckCircle2, color: 'var(--low)' },
  not_met:        { label: tx('Not met'),        Icon: XCircle,      color: 'var(--critical)' },
  insufficient:   { label: tx('Not shown'),      Icon: HelpCircle,   color: 'var(--medium)' },
  not_applicable: { label: tx('Not applicable'), Icon: MinusCircle,  color: 'var(--text-3)' },
  unverified:     { label: tx('Quote not found'), Icon: AlertTriangle, color: 'var(--critical)' },
}

const REVIEW_STATE = {
  draft:    { title: tx('Draft — awaiting a decision'), tone: 'info' },
  approved: { title: tx('Approved'),                   tone: 'low' },
  rejected: { title: tx('Rejected'),                   tone: 'medium' },
}

const TONES = {
  low:      { color: 'var(--low)',      bg: 'var(--low-bg)',      border: 'var(--low-bd)' },
  medium:   { color: 'var(--medium)',   bg: 'var(--medium-bg)',   border: 'var(--medium-bd)' },
  critical: { color: 'var(--critical)', bg: 'var(--critical-bg)', border: 'var(--critical-bd)' },
  info:     { color: 'var(--info)',     bg: 'var(--info-bg)',     border: 'var(--info-bd)' },
}

const when = (iso) => (iso ? new Date(iso).toLocaleString(appLocale(), { dateStyle: 'medium', timeStyle: 'short' }) : '')

function Notice({ tone, Icon, title, children }) {
  const t = TONES[tone]
  return (
    <div style={{
      display: 'flex', gap: 10, padding: '10px 12px', borderRadius: 'var(--r)', marginBottom: 14,
      background: t.bg, border: `1px solid ${t.border}`,
    }}>
      <Icon size={15} style={{ color: t.color, flexShrink: 0, marginTop: 1 }} />
      <div style={{ minWidth: 0 }}>
        {title && <p style={{ fontSize: 'var(--t-sm)', fontWeight: 600, color: t.color, margin: 0 }}>{title}</p>}
        <div style={{ fontSize: 'var(--t-meta)', color: 'var(--text-2)', margin: title ? '2px 0 0' : 0, lineHeight: 1.55 }}>{children}</div>
      </div>
    </div>
  )
}

export function AiEvidenceReviewPanel({ frameworkId, requirementId, context, canManage, blocker = null, onDecided }) {
  const { user } = useAuth()
  const { members } = usePeople()
  const { uploadFile, signedUrl } = useComplianceEvidence(frameworkId, requirementId)
  const { reviews, stale, migrated, startReview, decide } = useEvidenceReviews(frameworkId, requirementId)
  const [stage, setStage] = useState(null) // 'uploading' | 'reviewing'
  const [deciding, setDeciding] = useState(null)
  const [comment, setComment] = useState('')
  const [nextReview, setNextReview] = useState('')
  const [error, setError] = useState('')

  const latest = reviews[0] || null
  const earlier = reviews.slice(1)
  const nameOf = uid => {
    const m = members.find(x => x.user_id === uid)
    return m?.full_name || m?.email || tx('a team member')
  }

  const run = async (fileList) => {
    const file = fileList?.[0]
    if (!file) return
    if (file.size > MAX_BYTES) { setError(`${file.name} is larger than 25 MB.`); return }
    setError('')
    try {
      setStage('uploading')
      const uploaded = await uploadFile(file)
      setStage('reviewing')
      await startReview(uploaded, context)
      setComment('')
      setNextReview('')
    } catch (e) {
      setError(e.message)
    } finally {
      setStage(null)
    }
  }

  const submitDecision = async (decision) => {
    if (decision === 'reject' && !comment.trim()) { setError(tx('Say why the review is rejected.')); return }
    setError('')
    setDeciding(decision)
    try {
      await decide(latest.id, decision, { comment, nextReview })
      setComment('')
      onDecided?.()
    } catch (e) {
      setError(e.message)
    } finally {
      setDeciding(null)
    }
  }

  // Open the tab synchronously so the popup blocker allows it, then point it at the signed link.
  const openDocument = async (path) => {
    const win = window.open('', '_blank')
    try {
      const url = await signedUrl(path)
      if (win) { win.opener = null; win.location.href = url }
    } catch (e) {
      win?.close()
      setError(e.message)
    }
  }

  const conditionText = (review, id) => (review.conditions || []).find(c => c.id === id)?.text || id
  const tally = latest ? tallyFindings(latest.findings) : null
  const proposed = latest ? STATUS_CONFIG[latest.proposed_status] : null
  const state = latest ? REVIEW_STATE[latest.status] : null
  const busy = !!stage
  // Same rule as the Comply flow: a failing measurement blocks Compliant, whoever proposes it.
  const measuredBlocked = latest?.proposed_status === 'compliant' && !!blocker
  // Four eyes, enforced by decide_evidence_review(): the requester cannot approve their own review.
  const ownReview = !!latest && !!user?.id && latest.created_by === user.id
  const approveBlocked = measuredBlocked || ownReview

  return (
    <section style={{ marginBottom: 30 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10 }}>
        <FileSearch size={14} style={{ color: 'var(--crimson)' }} />
        <h2 style={{ fontSize: 'var(--t-section)', fontWeight: 600, color: 'var(--text)', margin: 0 }}>{tx('AI evidence review')}</h2>
      </div>

      <div style={{ background: 'var(--bg-2)', border: '1px solid var(--border)', borderRadius: 'var(--r-md)', padding: '18px 20px' }}>
        <p style={{ fontSize: 'var(--t-sm)', color: 'var(--text-2)', lineHeight: 1.6, margin: '0 0 14px' }}>
          {tx('Upload an existing document. The AI checks it against each condition of this control and drafts a verdict with the page or line it relied on. Nothing changes until a compliance officer, risk manager or admin approves it.')}
        </p>

        {!migrated && (
          <Notice tone="medium" Icon={Info}>
            {tx('AI evidence review is not set up yet. Apply')}{' '}
            <span className="mono">{tx('supabase/migrations/20261025120000_evidence_reviews.sql')}</span>.
          </Notice>
        )}

        {canManage && migrated && (
          <label className="btn-secondary" style={{
            display: 'inline-flex', alignItems: 'center', gap: 6, width: 'fit-content', fontSize: 12,
            cursor: busy ? 'wait' : 'pointer', opacity: busy ? 0.7 : 1, marginBottom: 14,
          }}>
            {busy ? <Loader2 size={12} className="animate-spin" /> : <Upload size={12} />}
            {stage === 'uploading' ? tx('Uploading…') : stage === 'reviewing' ? tx('Reviewing the document…') : tx('Upload a document for review')}
            <input type="file" accept={ACCEPT} disabled={busy} style={{ display: 'none' }}
              onChange={e => { run(e.target.files); e.target.value = '' }} />
          </label>
        )}
        {!canManage && migrated && (
          <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-3)', margin: '0 0 12px' }}>
            {tx('Only compliance officers, risk managers and admins can request or decide an evidence review.')}
          </p>
        )}

        {latest && (
          <div style={{ borderTop: '1px solid var(--border-3)', paddingTop: 14 }}>
            <Notice tone={state.tone} Icon={latest.status === 'approved' ? ShieldCheck : latest.status === 'rejected' ? XCircle : FileSearch}
              title={state.title}>
              {latest.status === 'draft' && <>{tx('Reviewed')} {when(latest.created_at)} · {tx('requested by')} {nameOf(latest.created_by)}</>}
              {latest.status !== 'draft' && <>{when(latest.decided_at)} · {nameOf(latest.decided_by)}{latest.decision_comment ? ` — “${latest.decision_comment}”` : ''}</>}
            </Notice>

            {stale[latest.id] && (
              <Notice tone="medium" Icon={AlertTriangle} title={tx('A newer version of this document exists')}>
                {tx('This approval was for version')} {stale[latest.id].reviewed_version} {tx('of')} “{stale[latest.id].document_title}”.{' '}
                {tx('Version')} {stale[latest.id].current_version} {tx('was uploaded')} {when(stale[latest.id].current_uploaded_at)}.{' '}
                {tx('Upload it for review so the approval matches the current document.')}
              </Notice>
            )}

            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 10, marginBottom: 10 }}>
              <button type="button" onClick={() => openDocument(latest.file?.path)}
                style={{ display: 'inline-flex', alignItems: 'center', gap: 6, background: 'none', border: 'none', padding: 0,
                  cursor: 'pointer', fontSize: 'var(--t-sm)', color: 'var(--crimson)' }}>
                <FileText size={13} /> {latest.file?.name}
              </button>
              <span style={{ fontSize: 'var(--t-meta)', color: 'var(--text-3)' }}>{tx('AI proposes')}</span>
              {proposed && (
                <span style={{ fontSize: 12, fontWeight: 600, padding: '2px 9px', borderRadius: 'var(--r-full)',
                  color: proposed.color, background: proposed.bg, border: `1px solid ${proposed.border}` }}>{proposed.label}</span>
              )}
              <span className="tnum" style={{ fontSize: 'var(--t-meta)', color: 'var(--text-3)' }}>
                {tally.met} {tx('met')} · {tally.not_met} {tx('not met')} · {tally.insufficient} {tx('not shown')}
                {tally.not_applicable ? ` · ${tally.not_applicable} ${tx('n/a')}` : ''}
                {tally.unverified ? ` · ${tally.unverified} ${tx('quote not found')}` : ''}
              </span>
            </div>

            {latest.summary && (
              <p style={{ fontSize: 'var(--t-sm)', color: 'var(--text-2)', lineHeight: 1.55, margin: '0 0 12px' }}>{latest.summary}</p>
            )}

            <div style={{ display: 'flex', flexDirection: 'column', gap: 0 }}>
              {(latest.findings || []).map(f => {
                const v = VERDICT[f.effective] || VERDICT.insufficient
                return (
                  <div key={f.id} style={{ display: 'grid', gridTemplateColumns: '18px minmax(0, 1fr)', gap: 10, padding: '10px 0', borderTop: '1px solid var(--border-3)' }}>
                    <v.Icon size={14} style={{ color: v.color, marginTop: 2 }} />
                    <div style={{ minWidth: 0 }}>
                      <p style={{ fontSize: 'var(--t-sm)', fontWeight: 500, color: 'var(--text)', margin: 0 }}>
                        {conditionText(latest, f.id)}
                        <span style={{ fontWeight: 600, color: v.color, marginInlineStart: 8, fontSize: 12 }}>{v.label}</span>
                      </p>
                      {f.quote && (
                        <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-2)', margin: '5px 0 0', lineHeight: 1.5 }}>
                          <span className="mono" style={{ color: 'var(--text-3)', marginInlineEnd: 6 }}>{f.location || '—'}</span>
                          <q style={{ fontStyle: 'italic' }}>{f.quote}</q>
                          {!f.quote_verified && (
                            <span style={{ color: 'var(--critical)', marginInlineStart: 6 }}>{tx('— not found at that location in the document')}</span>
                          )}
                        </p>
                      )}
                      {f.reason && (
                        <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-3)', margin: '4px 0 0', lineHeight: 1.5 }}>{f.reason}</p>
                      )}
                    </div>
                  </div>
                )
              })}
            </div>

            {latest.status === 'draft' && canManage && (
              <div style={{ marginTop: 14, paddingTop: 14, borderTop: '1px solid var(--border-3)' }}>
                <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-3)', margin: '0 0 10px', lineHeight: 1.55 }}>
                  {tx('Approving sets this control to the proposed status, links the document as evidence and records your decision in the audit log. The AI has made no change.')}
                </p>
                {measuredBlocked && <Notice tone="critical" Icon={AlertTriangle}>{blocker}</Notice>}
                {ownReview && (
                  <Notice tone="info" Icon={Info}>
                    {tx('You requested this review, so another compliance officer, risk manager or admin must approve it. You can still reject it to withdraw it.')}
                  </Notice>
                )}
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'flex-end', marginBottom: 10 }}>
                  <div style={{ maxWidth: 220 }}>
                    <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-2)', margin: '0 0 4px' }}>{tx('Next review (optional)')}</p>
                    <DateField value={nextReview} onChange={e => setNextReview(e.target.value)} aria-label={tx('Next review date')} />
                  </div>
                  <div style={{ flex: 1, minWidth: 220 }}>
                    <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-2)', margin: '0 0 4px' }}>{tx('Comment (required to reject)')}</p>
                    <input className="risys-input" value={comment} onChange={e => setComment(e.target.value)} />
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
                  <button type="button" className="btn-secondary" disabled={!!deciding} onClick={() => submitDecision('reject')}
                    style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                    {deciding === 'reject' ? <Loader2 size={13} className="animate-spin" /> : <XCircle size={13} />}
                    {tx('Reject')}
                  </button>
                  <button type="button" className="btn-primary" disabled={!!deciding || approveBlocked} onClick={() => submitDecision('approve')}
                    style={{ display: 'inline-flex', alignItems: 'center', gap: 6, opacity: approveBlocked ? 0.55 : 1 }}>
                    {deciding === 'approve' ? <Loader2 size={13} className="animate-spin" /> : <ShieldCheck size={13} />}
                    {tx('Approve')} — {proposed?.label}
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {earlier.length > 0 && (
          <details style={{ marginTop: 14 }}>
            <summary style={{ fontSize: 'var(--t-meta)', color: 'var(--text-3)', cursor: 'pointer' }}>
              {tx('Earlier reviews')} ({earlier.length})
            </summary>
            {earlier.map(r => (
              <p key={r.id} style={{ fontSize: 'var(--t-meta)', color: 'var(--text-2)', margin: '6px 0 0' }}>
                {when(r.created_at)} · {r.file?.name} · {tx('proposed')} {STATUS_CONFIG[r.proposed_status]?.label} · {REVIEW_STATE[r.status]?.title}
              </p>
            ))}
          </details>
        )}

        {error && <p role="alert" style={{ fontSize: 'var(--t-sm)', color: 'var(--critical)', margin: '12px 0 0' }}>{error}</p>}
      </div>
    </section>
  )
}
