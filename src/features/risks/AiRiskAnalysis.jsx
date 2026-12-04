import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Sparkles, Check, CircleHelp } from 'lucide-react'
import { useAuth } from '@/hooks/useAuth'
import { useAiOn, useAiDrafts, requestDraft, decideDraft } from '@/hooks/useAiDrafts'
import { NeedsPersonChip } from '@/features/evidence/verdicts'
import { tx } from '@/lib/i18n'

/* ── Risk analysis with AI (TODO AI-9) ────────────────────────────────────────
 *
 * RISYS drafts the cause, event and consequence, and the likelihood and impact
 * before controls with a reason each, from the risk's source records (the
 * findings and measurements it was raised from, its controls, the incident).
 * Each part quotes its source; a part whose quote RISYS cannot find is marked.
 * "Use in the assessment" opens the normal assessment with the proposal filled
 * in: the risk owner edits it there, and the tolerance gate and acceptance
 * authority apply as they always do.
 * -------------------------------------------------------------------------- */

const PARTS = [['cause', 'Cause'], ['event', 'Event'], ['consequence', 'Consequence']]

function Quote({ part }) {
  if (!part?.quote) return null
  return (
    <span className="flex items-center" style={{ gap: 4, fontSize: 'var(--t-meta)', color: part.verified ? 'var(--text-3)' : 'var(--critical)', marginTop: 2 }}
      title={part.verified ? tx('Found in the source records') : tx('RISYS could not find this quote in the source records')}>
      {part.verified ? <Check size={11} /> : <CircleHelp size={11} />} “{part.quote}”
    </span>
  )
}

export function AiRiskAnalysis({ risk, canEdit }) {
  const { organization } = useAuth()
  const navigate = useNavigate()
  const aiOn = useAiOn()
  const { drafts, refetch } = useAiDrafts('risk', risk.id)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  if (!aiOn || !canEdit || risk.workflow_state === 'closed') return null

  const open = drafts.find((x) => x.feature === 'risk_analysis' && x.status === 'proposed')
  const c = open?.content

  const analyse = async () => {
    setBusy(true); setError('')
    try { await requestDraft(organization.id, 'risk_analysis', { risk_id: risk.id }); await refetch() } catch (e) { setError(e.message) } finally { setBusy(false) }
  }
  const reject = async () => {
    try { await decideDraft(open.id, 'rejected'); await refetch() } catch (e) { setError(e.message) }
  }

  return (
    <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 'var(--r-md)', padding: 16 }}>
      <div className="flex items-center" style={{ gap: 8, flexWrap: 'wrap' }}>
        <Sparkles size={14} style={{ color: 'var(--text-3)' }} />
        <span style={{ fontSize: 'var(--t-sm)', fontWeight: 600 }}>{tx('Risk analysis by RISYS')}</span>
        {open && <NeedsPersonChip confidence={open.confidence} reason={open.confidence_reason} />}
        <button className="btn-ghost" style={{ marginInlineStart: 'auto', fontSize: 12 }} disabled={busy} onClick={analyse}>
          {busy ? tx('Analysing…') : open ? tx('Analyse again') : tx('Analyse with AI')}</button>
      </div>
      {!open && !busy && (
        <p style={{ margin: '6px 0 0', fontSize: 'var(--t-sm)', color: 'var(--text-3)' }}>{tx(
          'Drafts the cause, event and consequence, and the likelihood and impact before controls, from this risk’s findings, measurements, controls and incident. You decide what to keep.'
        )}</p>
      )}
      {c && (
        <div style={{ marginTop: 12, display: 'flex', flexDirection: 'column', gap: 10 }}>
          {PARTS.map(([k, label]) => (
            <div key={k}>
              <div className="eyebrow">{tx(label)}</div>
              <div style={{ fontSize: 'var(--t-sm)', color: 'var(--text)' }}>{c[k]?.text || '—'}</div>
              <Quote part={c[k]} />
            </div>
          ))}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
            {[['likelihood', 'Likelihood'], ['impact', 'Impact']].map(([k, label]) => (
              <div key={k}>
                <div className="eyebrow">{tx(label)} {c[k]?.value ? <span className="tnum">· {c[k].value}/5</span> : null}
                  {c.current?.[k] && c.current[k] !== c[k]?.value ? <span className="tnum" style={{ color: 'var(--text-3)' }}> ({tx('now')} {c.current[k]})</span> : null}</div>
                <div style={{ fontSize: 'var(--t-sm)', color: 'var(--text-2)' }}>{c[k]?.reason || '—'}</div>
                <Quote part={c[k]} />
              </div>
            ))}
          </div>
          <div className="flex items-center" style={{ gap: 8, flexWrap: 'wrap' }}>
            <button className="btn-primary" style={{ fontSize: 12 }} onClick={() => navigate(`/app/risks/${risk.id}/assess?ai=${open.id}`)}>{tx('Use in the assessment')}</button>
            <button className="btn-secondary" style={{ fontSize: 12 }} onClick={reject}>{tx('Reject')}</button>
            <span style={{ fontSize: 'var(--t-meta)', color: 'var(--text-3)' }}>{open.model}</span>
          </div>
        </div>
      )}
      {error && <p className="field-error" style={{ margin: '8px 0 0' }}>{error}</p>}
    </div>
  )
}
