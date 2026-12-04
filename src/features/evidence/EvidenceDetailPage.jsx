import { useEffect, useMemo, useState } from 'react'
import { useNavigate, useParams, Link } from 'react-router-dom'
import { Upload, X, CheckCircle2, Undo2, Plus, Trash2, Hourglass, Check, CircleDot, RotateCcw, Archive } from 'lucide-react'
import { RecordPage, PageLoading, PageNotFound } from '@/components/ui/FormPage'
import { Combobox } from '@/components/ui/Combobox'
import { supabase } from '@/lib/supabase'
import { useAuth } from '@/hooks/useAuth'
import { usePeople } from '@/hooks/usePeople'
import { usePermissions } from '@/hooks/usePermissions'
import { useEvidenceItem, canDeleteEvidence, deleteEvidence } from '@/hooks/useEvidenceLibrary'
import { InlineConfirm } from '@/components/ui/InlineConfirm'
import { useFrameworkRequirements } from '@/hooks/usePolicies'
import { linkableRequirements, FRAMEWORK_SHORT } from '@/hooks/useCompliance'
import { EVIDENCE_KINDS, labelOf, daysUntil } from '@/lib/policies'
import { fmtDate, fmtDateTime } from '@/lib/reports/models'
import { Section, Field, SubmitButton, ErrorText, Empty, personName } from '@/features/audits/parts'
import { EvidenceReviewBadge, FileChip, shortHash } from '@/features/policies/parts'
import { tx } from '@/lib/i18n'
import { ASK_RISYS_ENABLED } from '@/lib/env'
import { useAiSettings } from '@/hooks/useAskRisys'
import { EvidenceInsight } from './EvidenceInsight'
import { MappedByRisys } from './verdicts'
import { ExportMenu } from './ExportMenu'
import './evidence.css'

// Who may ask RISYS to read any evidence file (others: only items they added).
// Mirrors ANALYSE_ROLES in supabase/functions/ai-gateway/evidence.ts.
const ANALYSE_ROLES = ['owner', 'admin', 'risk_manager', 'compliance_officer', 'auditor']

/* /app/evidence/:id — one evidence item: its files, where it is used, its
 * review (by someone other than the person who added it) and, once accepted,
 * replacement by a newer item. */
export function EvidenceDetailPage() {
  const { id } = useParams()
  const navigate = useNavigate()
  const { organization, user } = useAuth()
  const perms = usePermissions()
  const { members } = usePeople()
  const ev = useEvidenceItem(id)
  const i = ev.item
  const reqs = useFrameworkRequirements()
  const { enabled: aiOn } = useAiSettings(ASK_RISYS_ENABLED ? organization?.id : null)
  const [note, setNote] = useState('')
  const [addReq, setAddReq] = useState(null)
  const [newer, setNewer] = useState(null)
  const [others, setOthers] = useState([])
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const run = (key, fn) => async () => { setBusy(key); setError(''); try { await fn() } catch (e) { setError(e.message) } finally { setBusy('') } }

  useEffect(() => {
    if (!organization?.id || !i || i.review_status !== 'accepted' || i.superseded_by) return
    supabase.from('evidence_items').select('id, ref, title, review_status').eq('org_id', organization.id).neq('id', i.id).is('superseded_by', null)
      .order('created_at', { ascending: false }).limit(200).then(({ data }) => setOthers(data || []))
  }, [organization?.id, i?.id, i?.review_status, i?.superseded_by]) // eslint-disable-line react-hooks/exhaustive-deps

  const linkable = useMemo(() => linkableRequirements(reqs, organization), [reqs, organization])
  const reqText = useMemo(() => Object.fromEntries((reqs || []).map((r) => [`${r.framework}|${r.requirement_id}`, r.requirement_text])), [reqs])
  const reqOptions = useMemo(() => linkable.map((r) => ({
    value: `${r.framework}|${r.requirement_id}`, label: `${FRAMEWORK_SHORT[r.framework] || r.framework} ${r.requirement_id}`, description: r.requirement_text?.slice(0, 120),
  })), [linkable])

  const back = { label: tx('Evidence library'), onClick: () => navigate('/app/evidence') }
  if (ev.loading) return <PageLoading />
  if (!i) return <PageNotFound title={tx('Evidence not found')} back={back} />

  const mine = i.added_by === user?.id
  const canReview = perms.isComplianceWriter && !mine && i.review_status === 'pending' && !i.superseded_by
  const canLink = perms.isComplianceWriter || mine
  const canFix = (mine || perms.isComplianceWriter) && i.review_status === 'returned'
  const fromPolicy = i.source_type === 'policy_version'
  const aiMapped = (i.links || []).filter((l) => l.mapped_by_ai).length
  const mayDelete = canDeleteEvidence(i, { userId: user?.id, isComplianceWriter: perms.isComplianceWriter, isReadOnly: perms.isReadOnly })
  const doExport = async (format) => {
    const { exportItem } = await import('./evidenceExport')
    await exportItem({ item: i, members, organization, user, controls: ev.controls, format, aiEnabled: ASK_RISYS_ENABLED && !!aiOn })
  }

  return (
    <RecordPage
      title={`${i.ref} — ${i.title}`}
      description={labelOf(EVIDENCE_KINDS, i.kind)}
      meta={<><EvidenceReviewBadge v={i.review_status} />{i.superseded_by && <span style={{ fontSize: 'var(--t-meta)', color: 'var(--text-3)' }}>{tx('Superseded')}</span>}</>}
      back={back}
      actions={
        <div className="flex items-center" style={{ gap: 8, flexWrap: 'wrap' }}>
          <ExportMenu onExport={doExport} />
          {mayDelete && (
            <InlineConfirm triggerClassName="btn-secondary" tone="danger" message={tx('Delete this evidence item and its files?')}
              confirmLabel={tx('Delete')} onConfirm={async () => { await deleteEvidence(i.id); navigate('/app/evidence') }}>
              <Trash2 size={13} /> {tx('Delete')}
            </InlineConfirm>
          )}
        </div>
      }
      aside={<RecordCard i={i} members={members} me={user?.id} mine={mine} canReview={canReview} aiMapped={aiMapped} fromPolicy={fromPolicy} controls={ev.controls.length} />}
    >
      <ErrorText>{error}</ErrorText>
      {i.description && <Section title={tx('Description')}><p style={{ margin: 0, whiteSpace: 'pre-wrap' }}>{i.description}</p></Section>}

      <Section title={`${tx('Files')} · ${(i.files || []).length}`}>
        {(i.files || []).length === 0 ? <p style={{ margin: 0, color: 'var(--text-3)' }}>{fromPolicy ? tx('The policy text itself is the evidence.') : tx('No files.')}</p> : (
          <div className="ev-files">
            {i.files.map((f) => (
              <div key={f.path} className="ev-file">
                <FileChip file={f} onError={setError} />
                {f.sha256 && <code title={`SHA-256 ${f.sha256}`}>SHA-256 {shortHash(f.sha256)}</code>}
              </div>
            ))}
          </div>
        )}
        {canFix && (
          <label className="btn-secondary" style={{ cursor: 'pointer', marginTop: 10 }}><Upload size={13} /> {tx('Add files and send back for review')}
            <input type="file" multiple hidden onChange={(e) => { const add = [...(e.target.files || [])]; e.target.value = ''; if (add.length) run('files', () => ev.addFiles(add))() }} /></label>
        )}
      </Section>

      {ASK_RISYS_ENABLED && aiOn && (i.files || []).length > 0 && (
        <EvidenceInsight item={i} members={members} requirements={reqs} canAnalyse={ANALYSE_ROLES.includes(perms.role) || mine}
          canReview={perms.isComplianceWriter || perms.isAuditor}
          canApproveStatus={perms.isComplianceWriter && !mine && i.review_status === 'accepted' && !i.superseded_by && !fromPolicy}
          me={user?.id}
          canLink={canLink && !fromPolicy}
          onLink={(framework, requirement_id) => ev.addLink({ framework, requirement_id })}
          onLinksChanged={ev.refetch} />
      )}

      <Section title={`${tx('Used for')} · ${(i.links || []).length}`} pad={false}>
        {(i.links || []).length === 0 ? <Empty title={tx('Not linked yet')}>{tx('Link it to the requirements and controls it supports.')}</Empty> : (
          <table style={{ width: '100%', borderCollapse: 'collapse', tableLayout: 'fixed' }}><tbody>
            {i.links.map((l) => {
              const ctl = ev.controls.find((c) => c.id === l.control_id)
              return (
                <tr key={l.id} className="ev-link-row">
                  <td>
                    <div className="ev-link">
                      {l.requirement_id ? (
                        <Link to={`/app/compliance/${encodeURIComponent(l.framework)}/${encodeURIComponent(l.requirement_id)}`} className="ev-chip ev-chip-link">
                          {FRAMEWORK_SHORT[l.framework] || l.framework} {l.requirement_id}
                        </Link>
                      ) : l.control_id ? <Link to={`/app/controls/${l.control_id}`} className="ev-chip ev-chip-link">{tx('Control')} {ctl?.control_id || ''}</Link>
                        : <Link to="/app/audits" className="ev-chip ev-chip-link">{tx('Audit test')}</Link>}
                      <span className="ev-link-text" dir="auto">
                        {l.requirement_id ? (reqText[`${l.framework}|${l.requirement_id}`] || '') : ctl?.name || ''}
                      </span>
                      {l.mapped_by_ai && <MappedByRisys />}
                    </div>
                  </td>
                  <td style={{ textAlign: 'end', width: 44 }}>
                    {perms.isComplianceWriter && !fromPolicy && <button className="btn-ghost" title={tx('Remove')} disabled={!!busy} onClick={run(`rm-${l.id}`, () => ev.removeLink(l.id))}><X size={12} /></button>}
                  </td>
                </tr>
              )
            })}
          </tbody></table>
        )}
        {canLink && !fromPolicy && (
          <div className="flex items-center" style={{ gap: 8, padding: 12, borderTop: '1px solid var(--border)' }}>
            <div style={{ flex: 1 }}><Combobox value={addReq} onChange={setAddReq} options={reqOptions} placeholder={tx('Link a requirement')} /></div>
            <button className="btn-secondary" disabled={!addReq || !!busy} onClick={run('link', async () => {
              const [framework, requirement_id] = addReq.split('|'); await ev.addLink({ framework, requirement_id }); setAddReq(null)
            })}><Plus size={13} /> {tx('Link')}</button>
          </div>
        )}
      </Section>

      {canReview && (
        <Section title={tx('Review')}>
          {aiMapped > 0 && (
            <p style={{ margin: '0 0 10px', fontSize: 'var(--t-sm)', color: 'var(--text-2)' }}>
              {aiMapped === 1 ? tx('1 requirement was mapped by RISYS.') : `${aiMapped} ${tx('requirements were mapped by RISYS.')}`}{' '}
              {tx('Check them under “Used for” before you accept, and remove any that do not fit.')}
            </p>
          )}
          <Field label={tx('Note')} help={tx('Required when returning it: say what is missing.')}>
            <textarea className="risys-input" rows={2} value={note} onChange={(e) => setNote(e.target.value)} />
          </Field>
          <div className="flex" style={{ gap: 8, marginTop: 10 }}>
            <SubmitButton busy={busy === 'acc'} onClick={run('acc', () => ev.review(true, note.trim()))}><CheckCircle2 size={13} /> {tx('Accept')}</SubmitButton>
            <button className="btn-secondary" disabled={!!busy} onClick={run('ret', () => ev.review(false, note.trim()))}><Undo2 size={13} /> {tx('Return')}</button>
          </div>
        </Section>
      )}
      {i.review_status === 'pending' && mine && <p style={{ fontSize: 'var(--t-sm)', color: 'var(--text-3)' }}>{tx('Waiting for review by a compliance writer other than you.')}</p>}

      {i.review_status === 'accepted' && !i.superseded_by && canLink && !fromPolicy && (
        <Section title={tx('Replace with newer evidence')}>
          <p style={{ margin: '0 0 8px', fontSize: 'var(--t-sm)', color: 'var(--text-2)' }}>{tx('An accepted item never changes. Add the new evidence first, then pick it here: its links are carried over and this one is marked superseded.')}</p>
          <div className="flex items-center" style={{ gap: 8 }}>
            <div style={{ flex: 1 }}><Combobox value={newer} onChange={setNewer} placeholder={tx('Choose the newer item')}
              options={others.map((o) => ({ value: o.id, label: `${o.ref} ${o.title}` }))} /></div>
            <button className="btn-secondary" disabled={!newer || !!busy} onClick={run('sup', () => ev.supersede(newer))}>{tx('Supersede')}</button>
          </div>
        </Section>
      )}
    </RecordPage>
  )
}

/* ── Record card ──────────────────────────────────────────────────────────────
 * Where the item stands and what happens next, at a glance: review state in
 * words, the steps so far, validity with time left, counts, and the people. */
const initials = (name) => (name || '?').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase()

function Person({ label, name, meta }) {
  if (!name) return null
  return (
    <div className="ev-person">
      <span className="ev-avatar" aria-hidden="true">{initials(name)}</span>
      <div style={{ minWidth: 0 }}><small>{label}</small><span>{name}</span>{meta && <small>{meta}</small>}</div>
    </div>
  )
}

function RecordCard({ i, members, mine, canReview, aiMapped, fromPolicy, controls }) {
  const added = personName(members, i.added_by)
  const reviewer = personName(members, i.reviewed_by)
  const reqs = (i.links || []).filter((l) => l.requirement_id).length
  const status = i.superseded_by ? 'superseded' : i.review_status

  const head = {
    pending: { icon: Hourglass, cls: 'is-pending', title: tx('Awaiting review'),
      text: mine ? tx('A compliance writer other than you reviews it before it counts as evidence.')
        : canReview ? tx('It counts as evidence once you or another compliance writer accepts it. Review it below.')
        : `${tx('It counts as evidence once it is accepted by a compliance writer other than')} ${added || tx('the person who added it')}.` },
    accepted: { icon: CheckCircle2, cls: 'is-accepted', title: tx('Accepted'),
      text: `${tx('Accepted by')} ${reviewer || '—'} · ${fmtDateTime(i.reviewed_at)}. ${tx('It counts as evidence for everything it is linked to.')}` },
    returned: { icon: RotateCcw, cls: 'is-returned', title: tx('Returned'),
      text: `${tx('Returned by')} ${reviewer || '—'} · ${fmtDateTime(i.reviewed_at)}. ${tx('Add what is missing and send it back for review.')}` },
    superseded: { icon: Archive, cls: '', title: tx('Superseded'), text: tx('Replaced by newer evidence. Kept as part of the record.') },
  }[status] || { icon: CircleDot, cls: '', title: status, text: '' }
  const Icon = head.icon

  const steps = [
    { key: 'added', label: tx('Added'), meta: `${added || '—'} · ${fmtDateTime(i.created_at)}`, state: 'done' },
    aiMapped > 0 ? { key: 'mapped', label: tx('Mapped by RISYS'), meta: aiMapped === 1 ? tx('1 requirement') : `${aiMapped} ${tx('requirements')}`, state: 'done' } : null,
    { key: 'review', label: status === 'returned' ? tx('Returned') : tx('Reviewed'),
      meta: i.reviewed_by ? `${reviewer || '—'} · ${fmtDateTime(i.reviewed_at)}${i.review_note ? ` — “${i.review_note}”` : ''}` : tx('Not yet'),
      state: status === 'returned' ? 'bad' : i.reviewed_by ? 'done' : 'now' },
  ].filter(Boolean)

  // Validity: how much of the period has passed, and what is left.
  let validity = null
  if (i.valid_until) {
    const left = daysUntil(i.valid_until)
    const from = i.valid_from ? new Date(i.valid_from) : new Date(i.created_at)
    const span = Math.max(1, (new Date(i.valid_until) - from) / 86400e3)
    const used = Math.min(100, Math.max(2, 100 * (1 - left / span)))
    const cls = left < 0 ? 'is-late' : left <= 30 ? 'is-soon' : ''
    validity = { left, used, cls }
  }

  return (
    <section className="section ev-record">
      <div className="ev-status">
        <div className="ev-status-head">
          <span className={`ev-status-icon ${head.cls}`}><Icon size={16} /></span>
          <span className="ev-status-title">{head.title}</span>
        </div>
        <p className="ev-status-text">{head.text}</p>
      </div>

      <ol className="ev-steps">
        {steps.map((s) => (
          <li key={s.key} className={`ev-step is-${s.state}`}>
            <span className="ev-step-dot">{s.state === 'done' ? <Check size={11} /> : s.state === 'bad' ? <X size={11} /> : <CircleDot size={10} />}</span>
            <span className="ev-step-label">{s.label}</span>
            <span className="ev-step-meta">{s.meta}</span>
          </li>
        ))}
      </ol>

      <div className="ev-validity">
        <div className="ev-validity-row"><span>{tx('Valid')}</span>
          <span style={{ color: 'var(--text)' }}>{i.valid_from || i.valid_until ? `${fmtDate(i.valid_from || i.created_at)} – ${i.valid_until ? fmtDate(i.valid_until) : '—'}` : tx('No end date')}</span></div>
        {validity && !i.superseded_by && (
          <>
            <div className={`ev-bar ${validity.cls}`}><span style={{ width: `${validity.used}%` }} /></div>
            <span style={{ fontSize: 'var(--t-meta)', color: validity.cls === 'is-late' ? 'var(--critical)' : validity.cls === 'is-soon' ? 'var(--medium)' : 'var(--text-3)', fontWeight: validity.cls ? 600 : 400 }}>
              {validity.left < 0 ? `${tx('Expired')} ${-validity.left} ${tx('days ago')}` : validity.left === 0 ? tx('Expires today') : `${validity.left} ${tx('days left')}`}
            </span>
          </>
        )}
      </div>

      <div className="ev-glance">
        <div><strong>{(i.files || []).length}</strong><span>{(i.files || []).length === 1 ? tx('file') : tx('files')}</span></div>
        <div><strong>{reqs}</strong><span>{reqs === 1 ? tx('requirement') : tx('requirements')}</span></div>
        <div><strong>{controls}</strong><span>{controls === 1 ? tx('control') : tx('controls')}</span></div>
      </div>

      <div className="ev-people">
        <Person label={tx('Owner')} name={personName(members, i.owner_id)} />
        <Person label={tx('Added by')} name={added} />
        {i.reviewed_by && <Person label={status === 'returned' ? tx('Returned by') : tx('Reviewed by')} name={reviewer} />}
        {fromPolicy && <Link to="/app/policies" style={{ fontSize: 'var(--t-sm)' }}>{tx('Published policy version')}</Link>}
      </div>
    </section>
  )
}
