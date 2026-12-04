import { useState } from 'react'
import { Languages, Sparkles, X } from 'lucide-react'
import { useAuth } from '@/hooks/useAuth'
import { useAiOn, requestDraft, decideDraft } from '@/hooks/useAiDrafts'
import { FRAMEWORK_SHORT } from '@/hooks/useCompliance'
import { NeedsPersonChip } from '@/features/evidence/verdicts'
import { ErrorText } from '@/features/audits/parts'
import { PolicyText } from './parts'
import { tx } from '@/lib/i18n'

/* ── AI in the policy draft editor (TODO AI-5, AI-6) ──────────────────────────
 *
 * Draft with AI: one section per mapped requirement the owner picks, built
 * from that requirement's conditions. Translate: English ↔ Arabic, section by
 * section, keeping every clause reference. Either way RISYS only proposes: the
 * owner reads it, puts it into the draft (or not), edits, and the normal
 * approval flow publishes it.
 * -------------------------------------------------------------------------- */

const box = { border: '1px solid var(--border)', borderRadius: 'var(--r-md)', padding: 12, background: 'var(--bg-2)' }

export function AiPolicyTools({ pol, v, d, setD }) {
  const { organization } = useAuth()
  const aiOn = useAiOn()
  const [mode, setMode] = useState(null) // 'draft' | 'translate'
  const [picked, setPicked] = useState(() => new Set(pol.mapping.map((m) => `${m.framework}|${m.requirement_id}`)))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [proposal, setProposal] = useState(null)

  if (!aiOn) return null
  const from = d.body_md.trim() ? 'en' : 'ar'
  const canTranslate = !!(d.body_md.trim() || d.body_md_ar.trim())

  const run = async (feature, body) => {
    setBusy(true); setError(''); setProposal(null)
    try { setProposal(await requestDraft(organization.id, feature, { version_id: v.id, ...body })) } catch (e) { setError(e.message) } finally { setBusy(false) }
  }
  const decide = async (decision) => {
    setError('')
    try {
      await decideDraft(proposal.id, decision)
      if (decision === 'accepted') {
        const c = proposal.content
        if (proposal.feature === 'policy_draft') setD((x) => ({ ...x, [c.lang === 'ar' ? 'body_md_ar' : 'body_md']: c.markdown }))
        else setD((x) => ({ ...x, [c.to === 'ar' ? 'body_md_ar' : 'body_md']: c.text }))
      }
      setProposal(null); setMode(null)
    } catch (e) { setError(e.message) }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div className="flex items-center" style={{ gap: 8, flexWrap: 'wrap' }}>
        <button type="button" className="btn-secondary" disabled={busy || !pol.mapping.length} onClick={() => { setMode('draft'); setProposal(null) }}
          title={pol.mapping.length ? undefined : tx('Map the policy to a requirement first.')}>
          <Sparkles size={13} /> {tx('Draft with AI')}</button>
        <button type="button" className="btn-secondary" disabled={busy || !canTranslate}
          onClick={() => { setMode('translate'); run('policy_translate', { from, text: from === 'en' ? d.body_md : d.body_md_ar }) }}>
          <Languages size={13} /> {from === 'en' ? tx('Translate to Arabic') : tx('Translate to English')}</button>
        {busy && <span style={{ fontSize: 'var(--t-meta)', color: 'var(--text-3)' }}>{tx('RISYS is writing…')}</span>}
      </div>

      {mode === 'draft' && !proposal && (
        <div style={box}>
          <p style={{ margin: '0 0 8px', fontSize: 'var(--t-sm)', color: 'var(--text-2)' }}>{tx('Which requirements must the draft cover? One section each, written from the requirement’s conditions.')}</p>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4, maxHeight: 180, overflowY: 'auto' }}>
            {pol.mapping.map((m) => {
              const k = `${m.framework}|${m.requirement_id}`
              return (
                <label key={k} className="flex items-center" style={{ gap: 8, fontSize: 'var(--t-sm)' }}>
                  <input type="checkbox" checked={picked.has(k)} onChange={(e) => setPicked((s) => { const n = new Set(s); e.target.checked ? n.add(k) : n.delete(k); return n })} />
                  <span className="mono">{FRAMEWORK_SHORT[m.framework] || m.framework} {m.requirement_id}</span>
                </label>
              )
            })}
          </div>
          <div className="flex items-center" style={{ gap: 8, marginTop: 10 }}>
            <button type="button" className="btn-primary" disabled={busy || !picked.size || picked.size > 8}
              onClick={() => run('policy_draft', { requirements: [...picked].map((k) => { const [framework, requirement_id] = k.split('|'); return { framework, requirement_id } }) })}>
              {tx('Write the draft')}</button>
            <button type="button" className="btn-ghost" onClick={() => setMode(null)}>{tx('Cancel')}</button>
            {picked.size > 8 && <span style={{ fontSize: 'var(--t-meta)', color: 'var(--critical)' }}>{tx('Pick at most 8 at a time.')}</span>}
          </div>
        </div>
      )}

      {proposal && (
        <div style={box}>
          <div className="flex items-center" style={{ gap: 8, marginBottom: 8, flexWrap: 'wrap' }}>
            <strong style={{ fontSize: 'var(--t-sm)' }}>{proposal.feature === 'policy_draft' ? tx('Proposed draft') : tx('Proposed translation')}</strong>
            <NeedsPersonChip confidence={proposal.confidence} reason={proposal.confidence_reason} />
            <button type="button" className="btn-ghost" style={{ marginInlineStart: 'auto', padding: '2px 6px' }} onClick={() => setProposal(null)} aria-label={tx('Close')}><X size={13} /></button>
          </div>
          {proposal.confidence === 'low' && (
            <div style={{ fontSize: 'var(--t-sm)', color: 'var(--text-2)', marginBottom: 8 }}>
              {proposal.feature === 'policy_draft'
                ? <>{tx('Not covered yet — add these before submitting:')}<ul style={{ margin: '4px 0 0', paddingInlineStart: 18 }}>{(proposal.content.missing || []).slice(0, 12).map((m, i) => <li key={i}>{m}</li>)}</ul></>
                : <>{tx('These references are missing from the translation:')} <span className="mono">{(proposal.content.missing_refs || []).join(', ')}</span></>}
            </div>
          )}
          <div style={{ maxHeight: 360, overflowY: 'auto', background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 'var(--r)', padding: 10 }}>
            <PolicyText text={proposal.feature === 'policy_draft' ? proposal.content.markdown : proposal.content.text}
              rtl={(proposal.feature === 'policy_draft' ? proposal.content.lang : proposal.content.to) === 'ar'} />
          </div>
          <div className="flex items-center" style={{ gap: 8, marginTop: 10, flexWrap: 'wrap' }}>
            <button type="button" className="btn-primary" onClick={() => decide('accepted')}>
              {proposal.feature === 'policy_draft' ? tx('Put it in the draft') : tx('Put it in the other language')}</button>
            <button type="button" className="btn-secondary" onClick={() => decide('rejected')}>{tx('Reject')}</button>
            <span style={{ fontSize: 'var(--t-meta)', color: 'var(--text-3)' }}>{tx('It replaces that text field. Read and edit it, then save the draft; the normal approval applies.')}</span>
          </div>
        </div>
      )}
      <ErrorText>{error}</ErrorText>
    </div>
  )
}
