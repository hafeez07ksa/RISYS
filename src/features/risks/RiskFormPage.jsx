import { useState, useEffect } from 'react'
import { LeaveGuardRegion } from '@/components/layout/LeaveGuard'
import { useNavigate, useParams } from 'react-router-dom'
import { ArrowLeft, Info, Check, AlertTriangle, Lightbulb } from 'lucide-react'
import { supabase } from '@/lib/supabase'
import { RequirementsField } from './RiskRequirements'
import { saveRiskRequirements } from '@/hooks/useRiskRequirements'
import { useRisks } from '@/hooks/useRisks'
import { useAuth } from '@/hooks/useAuth'
import { usePeople } from '@/hooks/usePeople'
import { useRiskMatrix, useRiskTolerances } from '@/hooks/useRiskGate'
import { logAudit, AUDIT } from '@/lib/audit'
import {
  RISK_CATEGORIES, RISK_SUBCATEGORIES, RISK_TYPES,
  RISK_DIRECTIONS, REVIEW_FREQUENCIES, RISK_SOURCES,
} from '@/lib/risks'
import { levelFor, DEFAULT_MATRIX } from '@/lib/matrix'
import { Spinner } from '@/components/ui/Spinner'
import { SelectField } from '@/components/ui/Combobox'
import { DateField } from '@/components/ui/DateField'
import { tx } from '@/lib/i18n'

// ============================================================
// NEW / EDIT RISK — a page, not a dialog
//
// Raising a risk is a considered act with a dozen fields, four
// accountable roles and a scoring judgement behind it. Putting that in a
// modal with tabs forces the author to hold half the record in their
// head while the rest is hidden, and a modal cannot be linked to,
// returned to, or reviewed alongside anything else.
//
// Note what is NOT asked for here: treatment. You cannot sensibly choose
// between reduce, transfer, avoid and accept before the risk has been
// scored and put through the tolerance gate — that decision belongs on
// the detail page, after the gate has spoken.
// ============================================================

function Section({ step, title, hint, tips, note, children }) {
  return (
    <section style={{
      background: 'var(--bg-2)', border: '1px solid var(--border)',
      borderRadius: 'var(--r-lg)', overflow: 'hidden',
    }}>
      <div style={{ padding: '13px 18px', borderBottom: '1px solid var(--border-3)', background: 'var(--surface)' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
          <span className="tnum" style={{
            width: 19, height: 19, borderRadius: '50%', flexShrink: 0,
            background: 'var(--crimson)', color: '#fff',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            fontSize: 'var(--t-micro)', fontWeight: 600,
          }}>{step}</span>
          <h2 style={{ fontSize: 'var(--t-section)', fontWeight: 600, color: 'var(--text)' }}>{title}</h2>
        </div>
        {hint && <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-3)', marginTop: 5, paddingInlineStart: 28, maxWidth: 620 }}>{hint}</p>}
      </div>
      <div style={{
        padding: '18px',
        display: 'grid', gap: 'var(--s-6)',
        gridTemplateColumns: tips ? 'minmax(0, 1fr) minmax(0, 320px)' : 'minmax(0, 1fr)',
      }} className={tips ? 'rf-body' : undefined}>
        {children}
        {tips && (
          <aside className="fp-tips">
            <p className="fp-tips-head"><Lightbulb size={12} aria-hidden="true" />{tx('How to do this well')}</p>
            <ul>{tips.map((x, i) => <li key={i}>{x}</li>)}</ul>
            {note && <p className="fp-tips-note">{note}</p>}
          </aside>
        )}
      </div>
    </section>
  )
}

function Field({ label, hint, required, error, children, span }) {
  return (
    <div style={{ gridColumn: span ? `span ${span}` : undefined, minWidth: 0 }}>
      <p className="field-label">
        {label}{required && <span className="field-req"> *</span>}
      </p>
      {hint && <p className="field-help" style={{ marginBottom: 5 }}>{hint}</p>}
      {children}
      {error && <p className="field-error">{error}</p>}
    </div>
  )
}

/** 1–5 rating. The scale point's label carries the meaning; the monetary and
 *  frequency bands behind it are set on the matrix, not restated per field. */
function Rating({ value, onChange, scale }) {
  return (
    <div style={{ display: 'flex', gap: 5 }}>
      {scale.map(s => {
        const active = Number(value) === Number(s.value)
        return (
          <button key={s.value} type="button" onClick={() => onChange(s.value)}
            style={{
              flex: 1, padding: '8px 3px', borderRadius: 'var(--r-md)', cursor: 'pointer',
              border: `1px solid ${active ? 'var(--crimson)' : 'var(--border-2)'}`,
              background: active ? 'var(--crimson)' : 'var(--bg-2)',
              color: active ? '#fff' : 'var(--text-2)',
              transition: 'all var(--dur-2) var(--ease)',
            }}>
            <span className="tnum" style={{ display: 'block', fontSize: 'var(--t-body)', fontWeight: active ? 600 : 500 }}>{s.value}</span>
            <span style={{ display: 'block', fontSize: 'var(--t-micro)', marginTop: 1, opacity: active ? 0.9 : 0.65 }}>{s.label}</span>
          </button>
        )
      })}
    </div>
  )
}

function UserSelect({ value, onChange, members, placeholder = 'Unassigned' }) {
  return (
    <SelectField value={value} onChange={e => onChange(e.target.value)}>
      <option value="">{placeholder}</option>
      {members.map(m => (
        <option key={m.user_id} value={m.user_id}>
          {m.full_name || m.email || m.user_id?.slice(0, 8)} ({m.role})
                  </option>
      ))}
    </SelectField>
  )
}

export function RiskFormPage() {
  const { id } = useParams()
  const isEdit = !!id
  const navigate = useNavigate()
  const { createRisk, updateRisk } = useRisks()
  const { user, organization } = useAuth()
  const { members } = usePeople()
  const { matrix } = useRiskMatrix()
  const { toleranceFor } = useRiskTolerances()

  const [loading, setLoading] = useState(isEdit)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [touched, setTouched] = useState(false)
  // Framework requirements: saved through set_risk_requirements() after the risk.
  const [refs, setRefs] = useState([])
  const [refsTouched, setRefsTouched] = useState(false)

  const [form, setForm] = useState({
    title: '', cause: '', event: '', impact_statement: '',
    description: '', risk_drivers: '',
    category: '', subcategory: '', risk_type: 'Operational', business_unit: '',
    source: '', identified_date: new Date().toISOString().split('T')[0],
    framework_ref: '', risk_direction: 'Stable',
    inherent_likelihood: 3, inherent_impact: 3,
    owner_id: user?.id || '', assigned_to: '', reviewer_id: '', approver_id: '',
    review_frequency: 'Quarterly', review_date: '',
  })

  useEffect(() => {
    if (!isEdit) return
    supabase.from('risk_requirements').select('framework, requirement_id').eq('risk_id', id)
      .then(({ data }) => setRefs(data || []))
  }, [id, isEdit])

  // Load the existing record when editing.
  useEffect(() => {
    if (!isEdit) return
    supabase.from('risks').select('*').eq('id', id).single().then(({ data, error: e }) => {
      if (e || !data) { setError(tx('Could not load this risk.')); setLoading(false); return }
      setForm(f => ({
        ...f,
        ...Object.fromEntries(Object.keys(f).map(k => [k, data[k] ?? f[k]])),
        identified_date: data.identified_date?.split('T')[0] || f.identified_date,
        review_date: data.review_date?.split('T')[0] || '',
        inherent_likelihood: data.inherent_likelihood || data.likelihood || 3,
        inherent_impact: data.inherent_impact || data.impact || 3,
      }))
      setLoading(false)
    })
  }, [id, isEdit])

  const set = k => e => setForm(f => ({ ...f, [k]: e.target.value }))
  const setVal = (k, v) => setForm(f => ({ ...f, [k]: v }))

  const lScale = matrix?.likelihood_scale || DEFAULT_MATRIX.likelihood_scale
  const iScale = matrix?.impact_scale || DEFAULT_MATRIX.impact_scale
  const level = levelFor(form.inherent_likelihood, form.inherent_impact, matrix)
  const tolerance = toleranceFor(form.category)
  const subcats = RISK_SUBCATEGORIES[form.category] || []

  const titleError = touched && !form.title.trim() ? 'A title is required' : ''
  const categoryError = touched && !form.category ? 'Pick a category — it decides which tolerance applies' : ''
  const valid = form.title.trim() && form.category

  const statementParts = [form.cause, form.event, form.impact_statement].filter(p => p?.trim()).length

  const save = async () => {
    setTouched(true)
    if (!valid) { setError(tx('Fill in the required fields above.')); return }
    setSaving(true); setError('')
    try {
      const payload = {
        ...form,
        risk_statement: statementParts === 3
          ? `There is a risk that ${form.event.trim()} because ${form.cause.trim()}, resulting in ${form.impact_statement.trim()}`
          : undefined,
        owner_id: form.owner_id || null,
        assigned_to: form.assigned_to || null,
        reviewer_id: form.reviewer_id || null,
        approver_id: form.approver_id || null,
        review_date: form.review_date || null,
        identified_date: form.identified_date || null,
        source: form.source || null,
        framework_ref: form.framework_ref?.trim() || null,
        likelihood: form.inherent_likelihood,
        impact: form.inherent_impact,
      }
      if (isEdit) {
        await updateRisk(id, payload, user?.id)
        if (refsTouched) await saveRiskRequirements(id, refs)
        await logAudit(organization?.id, AUDIT.RISK_UPDATED, 'risk', id, payload.title)
        navigate(`/app/risks/${id}`)
      } else {
        const risk = await createRisk({ ...payload, status: 'open', workflow_state: 'draft', created_by: user?.id })
        if (refs.length) await saveRiskRequirements(risk.id, refs)
        await logAudit(organization?.id, AUDIT.RISK_CREATED, 'risk', risk?.id ?? null, payload.title)
        navigate(`/app/risks/${risk.id}`)
      }
    } catch (e) {
      setError(e.message || tx('Could not save this risk'))
    } finally { setSaving(false) }
  }

  if (loading) {
    return <div style={{ display: 'flex', justifyContent: 'center', padding: '80px 0' }}><Spinner /></div>
  }

  return (
    <LeaveGuardRegion className="h-full flex flex-col" style={{ background: 'var(--bg)' }}>
      {/* Header */}
      <header data-guard-allow style={{
        padding: 'var(--s-4) var(--gutter)', borderBottom: '1px solid var(--border)',
        background: 'var(--bg-2)', flexShrink: 0,
      }}>
        <button onClick={() => navigate(isEdit ? `/app/risks/${id}` : '/app/risks')}
          style={{
            display: 'flex', alignItems: 'center', gap: 5, fontSize: 'var(--t-meta)',
            color: 'var(--text-3)', background: 'none', border: 'none', cursor: 'pointer', padding: 0, marginBottom: 7,
          }}>
          <ArrowLeft size={13} className='rtl-flip' /> {isEdit ? tx('Back to risk') : tx('Back to Risk Register')}
        </button>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 16 }}>
          <div>
            <h1 style={{ fontSize: 'var(--t-page)', fontWeight: 600, color: 'var(--text)' }}>
              {isEdit ? tx('Edit risk') : tx('Raise a new risk')}
            </h1>
            <p style={{ fontSize: 'var(--t-sm)', color: 'var(--text-3)', marginTop: 2 }}>
              {isEdit
                ? tx(
                'Changes are written to the audit trail. Scores are revised through the assessment, not here.'
              )
                : tx(
                'It enters the register as a draft. A reviewer admits it, then it is scored and put through the tolerance gate.'
              )}
            </p>
          </div>
        </div>
      </header>

      {/* Body */}
      <div className="flex-1 overflow-y-auto" style={{ padding: 'var(--s-5) var(--gutter) var(--s-10)' }}>
        <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 320px)', gap: 'var(--s-6)', alignItems: 'start', maxWidth: 1560 }}>

          {/* ── Form column ── */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>

            <Section step={1} title={tx('What is the risk?')}
              tips={[
                tx('Test your title: if it describes something already true, it is a finding, not a risk. A risk has not happened yet.'),
                tx('Cause is a fact about today. Event is what could happen. Impact is the damage, in money, downtime, data or licence to operate.'),
                tx('Write the impact so it can be sized. “Reputational damage” cannot be scored; “notifiable breach of 50,000 customer records” can.'),
                tx('One risk per record. If the cause could lead to two very different events, that is two risks.'),
              ]}
              note={tx('Ends up in the register as a draft. A reviewer admits it before it is scored and gated.')}
              hint={tx(
                'Write it as Cause → Event → Impact. “Weak passwords” is not a risk; it is a finding. A risk is testable: the cause is what you fix, the event is what you prevent, the impact is what you size.'
              )}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                <Field label={tx('Title')} required error={titleError}>
                  <input className="risys-input" style={{ width: '100%' }} value={form.title} onChange={set('title')}
                    autoFocus placeholder={tx('e.g. MFA not enforced on remote access')} aria-invalid={!!titleError} />
                </Field>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr', gap: 12 }}>
                  <Field label={tx('Cause')} hint={tx('What is wrong today — this is what the mitigation fixes')}>
                    <textarea className="risys-input" rows={2} style={{ width: '100%', resize: 'vertical' }}
                      value={form.cause} onChange={set('cause')}
                      placeholder={tx(
                        'e.g. the legacy VPN concentrator does not support MFA, and no proxy sits in front of it'
                      )} />
                  </Field>
                  <Field label={tx('Event')} hint={tx('What happens as a result — this is what the control prevents')}>
                    <textarea className="risys-input" rows={2} style={{ width: '100%', resize: 'vertical' }}
                      value={form.event} onChange={set('event')}
                      placeholder={tx(
                        'e.g. an attacker with stolen credentials authenticates as a privileged user'
                      )} />
                  </Field>
                  <Field label={tx('Impact')} hint={tx('What it costs — this is what you score')}>
                    <textarea className="risys-input" rows={2} style={{ width: '100%', resize: 'vertical' }}
                      value={form.impact_statement} onChange={set('impact_statement')}
                      placeholder={tx(
                        'e.g. lateral movement to customer PII, ECC non-compliance, PDPL breach notification'
                      )} />
                  </Field>
                </div>

                {statementParts === 3 && (
                  <div style={{ padding: '10px 12px', borderRadius: 'var(--r-md)', background: 'var(--surface)', border: '1px solid var(--border)' }}>
                    <p className="eyebrow" style={{ marginBottom: 4 }}>{tx('Reads as')}</p>
                    <p style={{ fontSize: 'var(--t-sm)', color: 'var(--text)', lineHeight: 1.55 }}>{tx('There is a risk that')} <strong>{form.event.trim()}</strong> {tx('because')} {form.cause.trim()}{tx(', resulting in')} {form.impact_statement.trim()}.
                                          </p>
                  </div>
                )}

                <Field label={tx('Additional context')} hint={tx('Optional — anything a reviewer needs that the statement does not carry')}>
                  <textarea className="risys-input" rows={2} style={{ width: '100%', resize: 'vertical' }}
                    value={form.description} onChange={set('description')} placeholder={tx('Background, affected systems, related incidents…')} />
                </Field>
              </div>
            </Section>

            <Section step={2} title={tx('Classification')}
              tips={[
                tx('Category drives the heat maps and the board pack; pick the one the board would expect, not the most precise one.'),
                tx('Business unit is what lets an owner filter to their own risks later — set it even when it feels obvious.'),
                tx('Source records where the risk came from: an incident, an audit finding, a workshop, a regulator. It is the first thing a reviewer checks.'),
                tx('Direction is your view of where this is heading, not where you want it to go.'),
              ]}
              hint={tx(
                'The category is not cosmetic — it selects which tolerance rules the gate will hold this risk to.'
              )}>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 14 }}>
                <Field label={tx('Category')} required error={categoryError}>
                  <SelectField value={form.category} onChange={e => { setVal('category', e.target.value); setVal('subcategory', '') }}
                    placeholder={tx('Select a category')}>
                    <option value="">{tx('Select a category…')}</option>
                    {RISK_CATEGORIES.map(c => <option key={c} value={c}>{c}</option>)}
                  </SelectField>
                </Field>
                <Field label={tx('Subcategory')}>
                  <SelectField value={form.subcategory} onChange={set('subcategory')} disabled={!subcats.length}>
                    <option value="">{subcats.length ? tx('Select…') : tx('Pick a category first')}</option>
                    {subcats.map(c => <option key={c} value={c}>{c}</option>)}
                  </SelectField>
                </Field>
                <Field label={tx('Risk type')}>
                  <SelectField value={form.risk_type} onChange={set('risk_type')}>
                    {RISK_TYPES.map(t => <option key={t} value={t}>{t}</option>)}
                  </SelectField>
                </Field>
                <Field label={tx('Business unit')}>
                  <input className="risys-input" style={{ width: '100%' }} value={form.business_unit}
                    onChange={set('business_unit')} placeholder={tx('e.g. Infrastructure, Finance')} />
                </Field>
                <Field label={tx('Source')} hint={tx('Where this came from')}>
                  <SelectField value={form.source} onChange={set('source')}>
                    <option value="">{tx('Select…')}</option>
                    {RISK_SOURCES.map(s => <option key={s} value={s}>{s}</option>)}
                  </SelectField>
                </Field>
                <Field label={tx('Identified on')}>
                  <DateField value={form.identified_date} onChange={set('identified_date')} aria-label={tx('Identified on')} />
                </Field>
                <Field label={tx('Other reference')} hint={tx('A standard RISYS has not loaded')}>
                  <input className="risys-input" style={{ width: '100%' }} value={form.framework_ref || ''}
                    onChange={set('framework_ref')} placeholder={tx('e.g. ISO 27001 A.5.15, internal policy IS-04')} />
                </Field>
                <Field label={tx('Direction')}>
                  <SelectField value={form.risk_direction} onChange={set('risk_direction')}>
                    {RISK_DIRECTIONS.map(d => <option key={d.value} value={d.value}>{d.label}</option>)}
                  </SelectField>
                </Field>
              </div>
              <div style={{ marginTop: 14 }}>
                <Field label={tx('Framework requirements')} hint={tx('Every framework this workspace works against')}>
                  <RequirementsField value={refs} onChange={(v) => { setRefs(v); setRefsTouched(true) }}
                    help={tx('The requirements this risk threatens. The risk then shows on each requirement\'s compliance page and in framework reports.')} />
                </Field>
              </div>
            </Section>

            <Section step={3} title={tx('Inherent assessment')}
              tips={[
                tx('Inherent means before controls — score it as if nothing were in place. Controls come later and produce the residual score.'),
                tx('Likelihood is how often this could happen in a year; impact is the damage if it does.'),
                tx('Score against the organisation’s scales, not your instinct. Everyone scoring their own risk a 3 makes the register useless.'),
                tx('When torn between two values, take the higher and write why in the context field.'),
              ]}
              hint={tx(
                'Rate as if no controls existed. The question is not “how bad is it today” but “how bad is this class of exposure by nature”. Controls are credited later, in the residual score.'
              )}>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 20 }}>
                <Field label={tx('Likelihood')}>
                  <Rating value={form.inherent_likelihood} onChange={v => setVal('inherent_likelihood', v)} scale={lScale} />
                </Field>
                <Field label={tx('Impact')} hint={tx(
                  'Rate financial, regulatory and operational separately, then take the highest'
                )}>
                  <Rating value={form.inherent_impact} onChange={v => setVal('inherent_impact', v)} scale={iScale} />
                </Field>
              </div>
            </Section>

            <Section step={4} title={tx('Accountability and cadence')}
              tips={[
                tx('The owner is accountable for the outcome and signs off scores — senior enough to direct the fix, close enough to know the detail.'),
                tx('Owner and assignee should usually be different people: one answers for it, the other does the work.'),
                tx('The reviewer is second line and cannot be the owner — that separation is what makes the register credible.'),
                tx('Review frequency should match the score: high risks monthly or quarterly, low risks annually.'),
              ]}
              hint={tx(
                'Four separate roles, deliberately. If the person fixing a risk is also the person confirming it is fixed, there is no independent accountability — and an auditor will say so.'
              )}>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 14 }}>
                <Field label={tx('Risk owner')} hint={tx('Accountable for the outcome; signs off scores')}>
                  <UserSelect value={form.owner_id} onChange={v => setVal('owner_id', v)} members={members} />
                </Field>
                <Field label={tx('Assigned to')} hint={tx('Delivers the treatment')}>
                  <UserSelect value={form.assigned_to} onChange={v => setVal('assigned_to', v)} members={members} />
                </Field>
                <Field label={tx('Reviewer (second line)')} hint={tx('Admits the risk to the register')}>
                  <UserSelect value={form.reviewer_id} onChange={v => setVal('reviewer_id', v)} members={members} />
                </Field>
                <Field label={tx('Approver')}>
                  <UserSelect value={form.approver_id} onChange={v => setVal('approver_id', v)} members={members} />
                </Field>
                <Field label={tx('Review frequency')}>
                  <SelectField value={form.review_frequency} onChange={set('review_frequency')}>
                    {REVIEW_FREQUENCIES.map(f => <option key={f} value={f}>{f}</option>)}
                  </SelectField>
                </Field>
                <Field label={tx('Next review date')}>
                  <DateField value={form.review_date} onChange={set('review_date')} aria-label={tx('Next review date')} />
                </Field>
              </div>

              {form.owner_id && form.owner_id === form.assigned_to && (
                <div style={{
                  display: 'flex', gap: 8, alignItems: 'flex-start', marginTop: 14, padding: '10px 12px',
                  borderRadius: 'var(--r-md)', background: 'var(--medium-bg)', border: '1px solid var(--medium-bd)',
                }}>
                  <AlertTriangle size={13} style={{ color: 'var(--medium)', flexShrink: 0, marginTop: 1 }} />
                  <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-2)' }}>{tx(
                    'The risk owner and the treatment owner are the same person. That is allowed, but it means nobody independent confirms the fix — expect a reviewer to challenge it.'
                  )}</p>
                </div>
              )}
            </Section>

            {error && (
              <p style={{ fontSize: 'var(--t-sm)', color: 'var(--critical)' }}>{error}</p>
            )}
          </div>

          {/* ── Live summary rail ── */}
          <aside style={{ position: 'sticky', top: 0, display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div style={{
              background: 'var(--bg-2)', border: '1px solid var(--border)',
              borderRadius: 'var(--r-lg)', overflow: 'hidden',
            }}>
              <div style={{ padding: '10px 14px', borderBottom: '1px solid var(--border-3)', background: 'var(--surface)' }}>
                <p className="eyebrow">{tx('Inherent score')}</p>
              </div>
              <div style={{ padding: '16px 14px', textAlign: 'center', background: level.bg }}>
                <p className="tnum" style={{ fontSize: 34, fontWeight: 300, color: level.color, lineHeight: 1 }}>
                  {level.score}
                </p>
                <p style={{ fontSize: 'var(--t-sm)', fontWeight: 600, color: level.color, marginTop: 4 }}>{level.label}</p>
                <p className="tnum" style={{ fontSize: 'var(--t-micro)', color: level.color, opacity: 0.75, marginTop: 3 }}>L{form.inherent_likelihood} × I{form.inherent_impact}
                </p>
              </div>
              <div style={{ padding: '11px 14px' }}>
                <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-3)', lineHeight: 1.5 }}>{tx(
                  'Residual risk is scored after controls are mapped. Until then the gate has nothing to judge.'
                )}</p>
              </div>
            </div>

            {/* Which tolerance will govern this risk */}
            <div style={{
              background: 'var(--bg-2)', border: '1px solid var(--border)',
              borderRadius: 'var(--r-lg)', padding: '13px 14px',
            }}>
              <p className="eyebrow" style={{ marginBottom: 7 }}>{tx('Tolerance that will apply')}</p>
              {!form.category ? (
                <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-3)' }}>{tx('Choose a category to see the rules this risk will be held to.')}</p>
              ) : tolerance ? (
                <>
                  {tolerance.appetite_statement && (
                    <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-2)', fontStyle: 'italic', marginBottom: 7 }}>
                      “{tolerance.appetite_statement}”
                    </p>
                  )}
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    {(tolerance.rules || []).map((r, i) => (
                      <div key={i} style={{ display: 'flex', gap: 6, alignItems: 'flex-start' }}>
                        <Check size={11} style={{ color: 'var(--low)', flexShrink: 0, marginTop: 3 }} />
                        <span style={{ fontSize: 'var(--t-meta)', color: 'var(--text-2)' }}>{r.label}</span>
                      </div>
                    ))}
                  </div>
                </>
              ) : (
                <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-3)' }}>{tx('No tolerance rules are set for')} {form.category}{tx('. The gate will abstain until one is defined.')}</p>
              )}
            </div>

            <div style={{
              display: 'flex', gap: 8, padding: '11px 13px', borderRadius: 'var(--r-md)',
              background: 'var(--surface)', border: '1px solid var(--border)',
            }}>
              <Info size={13} style={{ color: 'var(--rose)', flexShrink: 0, marginTop: 1 }} />
              <p style={{ fontSize: 'var(--t-micro)', color: 'var(--text-3)', lineHeight: 1.55 }}>{tx(
                'Treatment is not chosen here. Reduce, transfer, avoid or accept is decided after the gate has judged the residual score — choosing beforehand puts the answer before the question.'
              )}</p>
            </div>

            <div data-guard-allow style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
              <button className="btn-primary" style={{ width: '100%', justifyContent: 'center', fontSize: 'var(--t-sm)', padding: '9px' }}
                onClick={save} disabled={saving}>
                {saving ? <Spinner size="sm" /> : (isEdit ? tx('Save changes') : tx('Add to register'))}
              </button>
              <button className="btn-secondary" style={{ width: '100%', justifyContent: 'center', fontSize: 'var(--t-sm)' }}
                onClick={() => navigate(isEdit ? `/app/risks/${id}` : '/app/risks')} disabled={saving}>{tx('Cancel')}</button>
            </div>
          </aside>
        </div>
      </div>
    </LeaveGuardRegion>
  )
}
