import { useMemo, useState } from 'react'
import { useNavigate, Link } from 'react-router-dom'
import { Plus, Search, Trash2, X, UploadCloud } from 'lucide-react'
import { Topbar } from '@/components/layout/Topbar'
import { Spinner } from '@/components/ui/Spinner'
import { MetricStrip } from '@/components/ui/Metric'
import { SelectField } from '@/components/ui/Combobox'
import { InlineConfirm } from '@/components/ui/InlineConfirm'
import { useAuth } from '@/hooks/useAuth'
import { usePermissions } from '@/hooks/usePermissions'
import { usePeople } from '@/hooks/usePeople'
import { useEvidenceLibrary, canDeleteEvidence } from '@/hooks/useEvidenceLibrary'
import { FRAMEWORK_SHORT } from '@/hooks/useCompliance'
import { EVIDENCE_KINDS, EVIDENCE_REVIEW, labelOf, daysUntil } from '@/lib/policies'
import { fmtDate } from '@/lib/reports/models'
import { Th, Td, Empty, personName } from '@/features/audits/parts'
import { EvidenceReviewBadge } from '@/features/policies/parts'
import { tx } from '@/lib/i18n'
import { ASK_RISYS_ENABLED } from '@/lib/env'
import { useAiSettings } from '@/hooks/useAskRisys'
import { useLibraryJobs } from '@/hooks/useEvidenceAiJobs'
import { ExportMenu } from './ExportMenu'
import mark from '@/assets/risys-mark.png'
import './evidence.css'

/* ── Evidence library ─────────────────────────────────────────────────────────
 * Evidence collected once and used for many requirements, controls and audit
 * tests, with its validity and its four-eyes review. Search, filter, export
 * (PDF register or Excel with every field) and delete what is not accepted.
 * -------------------------------------------------------------------------- */
export function EvidenceLibraryPage() {
  const navigate = useNavigate()
  const { organization, user } = useAuth()
  const perms = usePermissions()
  const { members } = usePeople()
  const { items, loading, refetch, deleteItems } = useEvidenceLibrary()
  const { enabled: aiOn } = useAiSettings(ASK_RISYS_ENABLED ? organization?.id : null)
  const ai = useLibraryJobs({ enabled: ASK_RISYS_ENABLED && !!aiOn, onSettled: refetch })
  const [filter, setFilter] = useState('current')
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState(() => new Set())
  const [failures, setFailures] = useState([])

  const canDelete = (i) => canDeleteEvidence(i, { userId: user?.id, isComplianceWriter: perms.isComplianceWriter, isReadOnly: perms.isReadOnly })

  const stats = useMemo(() => {
    const current = items.filter((i) => !i.superseded_by)
    return {
      pending: current.filter((i) => i.review_status === 'pending').length,
      accepted: current.filter((i) => i.review_status === 'accepted').length,
      returned: current.filter((i) => i.review_status === 'returned').length,
      expiring: current.filter((i) => i.review_status === 'accepted' && i.valid_until && daysUntil(i.valid_until) <= 30).length,
    }
  }, [items])

  const filterOptions = [
    { value: 'current', label: tx('Current (not superseded)') },
    ...(perms.isComplianceWriter ? [{ value: 'to_review', label: tx('For me to review') }] : []),
    { value: 'mine', label: tx('Added or owned by me') },
    ...EVIDENCE_REVIEW,
    { value: 'all', label: tx('Everything') },
  ]

  const list = useMemo(() => {
    const q = query.trim().toLowerCase()
    return items.filter((i) => {
      const keep = filter === 'all' ? true
        : filter === 'current' ? !i.superseded_by
        : filter === 'mine' ? i.added_by === user?.id || i.owner_id === user?.id
        : filter === 'to_review' ? !i.superseded_by && i.review_status === 'pending' && i.added_by !== user?.id
        : !i.superseded_by && i.review_status === filter
      if (!keep) return false
      if (!q) return true
      const hay = [i.ref, i.title, i.description, personName(members, i.owner_id), ...(i.files || []).map((f) => f.name),
        ...(i.links || []).map((l) => `${FRAMEWORK_SHORT[l.framework] || l.framework} ${l.requirement_id || ''}`)].join(' ').toLowerCase()
      return hay.includes(q)
    })
  }, [items, filter, query, user?.id, members])

  const deletable = list.filter(canDelete)
  const picked = list.filter((i) => selected.has(i.id))
  const allPicked = deletable.length > 0 && deletable.every((i) => selected.has(i.id))
  const toggle = (id) => setSelected((s) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n })
  const toggleAll = () => setSelected(allPicked ? new Set() : new Set(deletable.map((i) => i.id)))

  const doExport = async (format, which = list) => {
    const { exportLibrary } = await import('./evidenceExport')
    await exportLibrary({ items: which, members, organization, user, format, aiEnabled: !!aiOn,
      filterLabel: `${labelOf(filterOptions, filter)}${query ? ` · “${query}”` : ''} · ${which.length} ${tx('items')}` })
  }
  const doDelete = async () => {
    const failed = await deleteItems(picked.map((i) => i.id))
    setFailures(failed.map((f) => ({ ...f, ref: items.find((i) => i.id === f.id)?.ref })))
    setSelected(new Set(failed.map((f) => f.id)))
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      <Topbar title={tx('Evidence library')} subtitle={organization?.name}
        actions={
          <div className="flex items-center" style={{ gap: 8 }}>
            <ExportMenu disabled={loading || list.length === 0} onExport={(f) => doExport(f)} />
            {!perms.isReadOnly && <button className="btn-secondary" onClick={() => navigate('/app/evidence/bulk')}><UploadCloud size={14} /> {tx('Upload many')}</button>}
            {!perms.isReadOnly && <button className="btn-primary" onClick={() => navigate('/app/evidence/new')}><Plus size={14} /> {tx('Add evidence')}</button>}
          </div>
        } />
      <div className="page-content" style={{ flex: 1, overflowY: 'auto' }}>
        <div style={{ marginBottom: 16 }}>
          <MetricStrip metrics={[
            { label: tx('Awaiting review'), value: stats.pending, tone: 'medium' },
            { label: tx('Accepted'), value: stats.accepted, tone: 'low' },
            { label: tx('Returned'), value: stats.returned, tone: 'critical' },
            { label: tx('Expiring within 30 days'), value: stats.expiring, tone: 'medium' },
          ]} />
        </div>
        {ai.totals.live > 0 && (
          <div className="flex items-center" style={{ gap: 10, padding: '10px 14px', marginBottom: 16, borderRadius: 10, border: '1px solid var(--border)', background: 'var(--bg-2)', fontSize: 'var(--t-sm)', color: 'var(--text-2)' }}>
            <Spinner size="sm" />
            <span><strong style={{ color: 'var(--text)' }}>{tx('RISYS is processing new evidence in the background:')}</strong>{' '}
              {ai.totals.total - ai.totals.live} {tx('of')} {ai.totals.total} {tx('files done.')} {tx('Mappings appear on each item as they finish.')}</span>
          </div>
        )}
        <section className="section">
          <div className="ev-toolbar">
            <div className="ev-search">
              <Search size={14} />
              <input className="risys-input" value={query} onChange={(e) => setQuery(e.target.value)}
                placeholder={tx('Search title, file, owner or requirement')} aria-label={tx('Search evidence')} />
            </div>
            <div style={{ width: 220 }}>
              <SelectField className="w-full" value={filter} onChange={(e) => setFilter(e?.target ? e.target.value : e)} options={filterOptions} />
            </div>
            <span className="ev-count">{list.length} {list.length === 1 ? tx('item') : tx('items')}</span>
          </div>

          {picked.length > 0 && (
            <div className="ev-bulk">
              <strong>{picked.length} {tx('selected')}</strong>
              <ExportMenu label={tx('Export selected')} className="btn-secondary" align="start" onExport={(f) => doExport(f, picked)} />
              <InlineConfirm triggerClassName="btn-danger" tone="danger"
                message={picked.length === 1 ? tx('Delete this evidence item and its files?') : `${tx('Delete')} ${picked.length} ${tx('evidence items and their files?')}`}
                confirmLabel={tx('Delete')} onConfirm={doDelete}>
                <Trash2 size={13} /> {tx('Delete')}
              </InlineConfirm>
              <button className="btn-ghost" onClick={() => setSelected(new Set())}><X size={13} /> {tx('Clear')}</button>
              <span className="ev-bulk-note">{tx('Deleting is recorded in the audit log. Accepted evidence cannot be deleted: replace it with newer evidence.')}</span>
            </div>
          )}
          {failures.length > 0 && (
            <div className="field-error" role="alert" style={{ padding: '8px 16px', borderBlockEnd: '1px solid var(--border)' }}>
              {failures.map((f) => <div key={f.id}>{f.ref}: {f.message}</div>)}
            </div>
          )}

          {loading ? <div style={{ padding: 60, display: 'flex', justifyContent: 'center' }}><Spinner /></div> : list.length === 0 ? (
            <Empty title={items.length ? tx('Nothing matches this filter') : tx('No evidence yet')}>
              {tx('Add a document, export or screenshot once and link it to every requirement, control and audit test it supports. Published policies appear here on their own.')}
            </Empty>
          ) : (
            <div style={{ overflowX: 'auto' }}>
              <table className="ev-table">
                <thead><tr>
                  <Th width={36}>{deletable.length > 0 && <input type="checkbox" className="ev-check" checked={allPicked} onChange={toggleAll} aria-label={tx('Select all')} />}</Th>
                  <Th width={96}>{tx('Ref')}</Th><Th>{tx('Evidence')}</Th><Th>{tx('Used for')}</Th><Th>{tx('Review')}</Th><Th>{tx('Owner')}</Th><Th>{tx('Valid until')}</Th>
                </tr></thead>
                <tbody>{list.map((i) => {
                  const reqLinks = (i.links || []).filter((l) => l.requirement_id)
                  const ctl = (i.links || []).filter((l) => l.control_id).length
                  const job = ai.byItem[i.id]
                  const may = canDelete(i)
                  return (
                    <tr key={i.id} className="row-hover" style={{ cursor: 'pointer', opacity: i.superseded_by ? 0.6 : 1, background: selected.has(i.id) ? 'var(--hover)' : undefined }}
                      onClick={() => navigate(`/app/evidence/${i.id}`)}>
                      <Td style={{ verticalAlign: 'middle' }}>
                        <span onClick={(e) => e.stopPropagation()}>
                          <input type="checkbox" className="ev-check" disabled={!may} checked={selected.has(i.id)} onChange={() => toggle(i.id)}
                            title={may ? tx('Select') : tx('Accepted, superseded or policy evidence cannot be deleted')} aria-label={`${tx('Select')} ${i.ref}`} />
                        </span>
                      </Td>
                      <Td style={{ fontWeight: 600, color: 'var(--text)', whiteSpace: 'nowrap' }}>{i.ref}</Td>
                      <Td>
                        <Link to={`/app/evidence/${i.id}`} onClick={(e) => e.stopPropagation()} className="ev-title"><bdi>{i.title}</bdi></Link>
                        <div className="ev-sub">
                          <span>{labelOf(EVIDENCE_KINDS, i.kind)}</span><span className="ev-dot" />
                          <span>{(i.files || []).length} {(i.files || []).length === 1 ? tx('file') : tx('files')}</span>
                          {i.superseded_by && <><span className="ev-dot" /><span>{tx('superseded')}</span></>}
                          {job?.live > 0 && <><span className="ev-dot" /><span style={{ color: 'var(--crimson)' }}>{tx('RISYS is processing…')} {job.total > 1 ? `${job.total - job.live}/${job.total}` : ''}</span></>}
                          {!job?.live && job?.failed > 0 && <><span className="ev-dot" /><span style={{ color: 'var(--critical)' }}>{tx('RISYS could not finish')}</span></>}
                        </div>
                      </Td>
                      <Td>
                        {reqLinks.length === 0 && !ctl ? <span style={{ color: 'var(--text-3)' }}>{tx('Not linked yet')}</span> : (
                          <div className="ev-chips">
                            {reqLinks.slice(0, 4).map((l) => (
                              <span key={l.id} className={`ev-chip${l.mapped_by_ai ? ' is-ai' : ''}`} title={l.mapped_by_ai ? tx('Mapped by RISYS') : undefined}>
                                {l.mapped_by_ai && <img src={mark} alt="" />}{FRAMEWORK_SHORT[l.framework] || l.framework} {l.requirement_id}
                              </span>
                            ))}
                            {reqLinks.length > 4 && <span className="ev-chip-more">+{reqLinks.length - 4}</span>}
                            {ctl > 0 && <span className="ev-chip-more">· {ctl} {ctl === 1 ? tx('control') : tx('controls')}</span>}
                          </div>
                        )}
                      </Td>
                      <Td><EvidenceReviewBadge v={i.review_status} /></Td>
                      <Td>{personName(members, i.owner_id) || '—'}</Td>
                      <Td><Validity item={i} /></Td>
                    </tr>
                  )
                })}</tbody>
              </table>
            </div>
          )}
        </section>
      </div>
    </div>
  )
}

function Validity({ item }) {
  if (!item.valid_until) return <span style={{ color: 'var(--text-3)' }}>—</span>
  const d = daysUntil(item.valid_until)
  const cls = item.superseded_by ? '' : d < 0 ? 'is-late' : d <= 30 ? 'is-soon' : ''
  return (
    <div className="ev-valid">
      <span>{fmtDate(item.valid_until)}</span>
      {!item.superseded_by && <small className={cls}>{d < 0 ? tx('Expired') : d === 0 ? tx('Expires today') : `${d} ${tx('days left')}`}</small>}
    </div>
  )
}
