import { useState, useMemo, useEffect } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  Plus, Search, ShieldAlert, RefreshCw, LayoutGrid, List, Filter,
  Download, Trash2, ChevronUp, ChevronDown, AlertTriangle, User, SlidersHorizontal, Sparkles, Megaphone,
} from 'lucide-react'
import { Topbar } from '@/components/layout/Topbar'
import { useAuth } from '@/hooks/useAuth'
import { usePeople } from '@/hooks/usePeople'
import { usePermissions } from '@/hooks/usePermissions'
import { useRisks, runExceptionExpiry } from '@/hooks/useRisks'
import { RiskMatrix } from './RiskMatrix'
import { ToleranceChip } from './GatePanel'
import { PostureOverview, LifecyclePipeline, ScoreTransition, OwnerCell, currentBand } from './RegisterOverview'
import { useRiskMatrix } from '@/hooks/useRiskGate'
import { daysInBreach, treatmentSLA } from '@/lib/gate'
import {
  getRiskLevel, getRiskStatus, getWorkflowState, isReviewOverdue, normalizeWorkflowState,
  risksToCSV, downloadCSV,
  RISK_CATEGORIES, RISK_STATUSES, WORKFLOW_STATES, RISK_TREATMENTS,
} from '@/lib/risks'
import { Spinner } from '@/components/ui/Spinner'
import { InlineConfirm } from '@/components/ui/InlineConfirm'
import { SelectField } from '@/components/ui/Combobox'
import { tx, appLocale } from '@/lib/i18n'
import { usePendingSuggestionCount } from '@/hooks/useRiskSuggestions'
import { activeFrameworksFor } from '@/hooks/useCompliance'
import { groupRefs, fwShort, fwOrder } from '@/lib/frameworkRefs'

const listFrameworks = (ids) => ids.length < 2 ? (ids[0] || 'NCA ECC') : `${ids.slice(0, -1).join(', ')} ${tx('and')} ${ids[ids.length - 1]}`

function RiskBadge({ score }) {
  const l = getRiskLevel(score)
  return (
    <span className="text-xs px-2 py-0.5 rounded-full font-medium border w-fit"
      style={{ color: l.color, background: l.bg, borderColor: l.border }}>
      {l.label} · {score}
    </span>
  )
}

function Segment({ label, value, color, barColor, sub, onClick, active, last }) {
  return (
    <button onClick={onClick} disabled={!onClick}
      className='relative text-start px-4 pt-3.5 pb-4 transition-colors'
      style={{
        background: active ? '#F6EBE8' : 'transparent',
        border: 'none',
        borderInlineEnd: last ? 'none' : '1px solid var(--border)',
        cursor: onClick ? 'pointer' : 'default',
      }}
      onMouseEnter={e => { if (onClick && !active) e.currentTarget.style.background = '#FAF3F1' }}
      onMouseLeave={e => { e.currentTarget.style.background = active ? '#F6EBE8' : 'transparent' }}>
      {active && <span style={{ position: 'absolute', top: 0, insetInlineStart: 0, insetInlineEnd: 0, height: 3, background: '#5D0F0F' }} />}
      <p className="eyebrow mb-1.5">{label}</p>
      <p className="text-3xl font-light" style={{ color: color || 'var(--text)' }}>{value}</p>
      <div className="flex items-center gap-1.5 mt-1.5">
        <span style={{ width: 18, height: 3, borderRadius: 2, background: barColor || 'var(--taupe)', flexShrink: 0 }} />
        <p className="text-[11px]" style={{ color: 'var(--text-3)' }}>{sub || '\u00A0'}</p>
      </div>
    </button>
  )
}

const SORTS = {
  inherent:  (a, b) => (b.inherent_score || b.risk_score || 0) - (a.inherent_score || a.risk_score || 0),
  residual:  (a, b) => (b.residual_score || b.inherent_score || 0) - (a.residual_score || a.inherent_score || 0),
  title:     (a, b) => (a.title || '').localeCompare(b.title || ''),
  risk_id:   (a, b) => (a.risk_id || '').localeCompare(b.risk_id || ''),
  review:    (a, b) => new Date(a.review_date || '2999-01-01') - new Date(b.review_date || '2999-01-01'),
  created:   (a, b) => new Date(b.created_at) - new Date(a.created_at),
  // Longest in breach first: the register's most useful default when
  // something has been sitting outside tolerance for weeks.
  breach:    (a, b) => (daysInBreach(b) ?? -1) - (daysInBreach(a) ?? -1),
}

export function RiskRegisterPage() {
  const { organization, user } = useAuth()
  // The frameworks this workspace works against: "NCA ECC, NCA CCC and SDAIA PDPL".
  const activeIds = activeFrameworksFor(organization).map(f => f.id).sort((a, b) => fwOrder(a) - fwOrder(b))
  const frameworkList = listFrameworks(activeIds)
  const frameworkOptions = activeIds.map(id => ({ value: id, label: id }))
  const { members } = usePeople()
  // The heatmap must band cells the same way the gate does, or the grid
  // and the verdict disagree on screen.
  const { matrix } = useRiskMatrix()
  const navigate = useNavigate()
  const [search, setSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState('')
  const [categoryFilter, setCategoryFilter] = useState('')
  const [workflowFilter, setWorkflowFilter] = useState('')
  const [treatmentFilter, setTreatmentFilter] = useState('')
  // ?framework=NCA%20CCC (from the risk overview) opens the register filtered.
  const [frameworkFilter, setFrameworkFilter] = useState(() => new URLSearchParams(window.location.search).get('framework') || '')
  const [quickFilter, setQuickFilter] = useState('') // '' | 'mine' | 'overdue' | 'pending_review' | 'breached' | 'sla' | 'band:<band>'
  // Lifecycle filter is applied client-side so the pipeline can keep
  // showing counts for every state while one is selected.
  const [stateFilter, setStateFilter] = useState('')
  const perms = usePermissions()
  const { count: suggested } = usePendingSuggestionCount(perms.canTriageFindings || perms.isAuditor)
  const [view, setView] = useState('list')
  const [sortKey, setSortKey] = useState('inherent')
  const [sortAsc, setSortAsc] = useState(false)
  const [selected, setSelected] = useState(new Set())
  const [bulkBusy, setBulkBusy] = useState(false)

  const { risks, loading, deleteRisk, updateRisk, refetch } = useRisks({
    status:         statusFilter   || undefined,
    category:       categoryFilter || undefined,
    workflow_state: workflowFilter || undefined,
    search:         search         || undefined,
  })

  // Auto-expire approved exceptions whose validity has lapsed (reopens accepted risks)
  useEffect(() => {
    if (organization?.id) runExceptionExpiry(organization.id).then(() => {})
  }, [organization?.id])

  const memberName = (uid) => {
    if (!uid) return ''
    const m = members.find(m => m.user_id === uid)
    return m?.full_name || m?.email || m?.title || uid.slice(0, 8)
  }

  const filtered = useMemo(() => {
    let list = [...risks]
    if (treatmentFilter) list = list.filter(r => r.treatment === treatmentFilter)
    if (frameworkFilter === '__none') list = list.filter(r => !(r.risk_requirements || []).length)
    else if (frameworkFilter) list = list.filter(r => (r.risk_requirements || []).some(q => q.framework === frameworkFilter))
    if (quickFilter === 'mine')           list = list.filter(r => r.owner_id === user?.id || r.reviewer_id === user?.id || r.approver_id === user?.id)
    if (quickFilter === 'overdue')        list = list.filter(isReviewOverdue)
    if (quickFilter === 'pending_review') list = list.filter(r => r.workflow_state === 'draft')
    // The three gate filters are scoped the same way the gate panel counts
    // them — open risks only — so the rows listed match the number clicked.
    if (quickFilter === 'breached')       list = list.filter(r => r.workflow_state !== 'closed' && r.tolerance_status === 'breached')
    if (quickFilter === 'within')         list = list.filter(r => r.workflow_state !== 'closed' && r.tolerance_status === 'within')
    if (quickFilter === 'unjudged')       list = list.filter(r => r.workflow_state !== 'closed' && r.tolerance_status !== 'breached' && r.tolerance_status !== 'within')
    if (quickFilter === 'sla')            list = list.filter(r => treatmentSLA(r)?.overdue)
    if (quickFilter.startsWith('band:'))  list = list.filter(r => currentBand(r, matrix) === quickFilter.slice(5))
    if (stateFilter)                      list = list.filter(r => normalizeWorkflowState(r.workflow_state) === stateFilter)
    if (quickFilter === 'critical')       list = list.filter(r => (r.inherent_score || r.risk_score || 0) >= 20)
    if (quickFilter === 'high')           list = list.filter(r => { const s = r.inherent_score || r.risk_score || 0; return s >= 12 && s < 20 })
    const sorter = SORTS[sortKey] || SORTS.inherent
    list.sort(sorter)
    if (sortAsc) list.reverse()
    return list
  }, [risks, treatmentFilter, frameworkFilter, quickFilter, stateFilter, matrix, sortKey, sortAsc, user?.id])

  const counts = useMemo(() => ({
    total:    risks.length,
    critical: risks.filter(r => (r.inherent_score || r.risk_score) >= 20).length,
    high:     risks.filter(r => { const s = r.inherent_score || r.risk_score; return s >= 12 && s < 20 }).length,
    overdue:  risks.filter(isReviewOverdue).length,
    pending:  risks.filter(r => r.workflow_state === 'draft').length,
    breached: risks.filter(r => r.tolerance_status === 'breached').length,
    slaLate:  risks.filter(r => treatmentSLA(r)?.overdue).length,
    avgResidual: risks.length ? Math.round(risks.reduce((sum, r) => sum + (r.residual_score || r.inherent_score || r.risk_score || 0), 0) / risks.length) : 0,
  }), [risks])

  const handleSort = (key) => {
    if (sortKey === key) setSortAsc(a => !a)
    else { setSortKey(key); setSortAsc(false) }
  }

  const toggleSelect = (id, e) => {
    e.stopPropagation()
    setSelected(prev => {
      const next = new Set(prev)
      next.has(id) ? next.delete(id) : next.add(id)
      return next
    })
  }
  const toggleSelectAll = () => {
    setSelected(prev => prev.size === filtered.length ? new Set() : new Set(filtered.map(r => r.id)))
  }

  const bulkDelete = async () => {
    setBulkBusy(true)
    try {
      for (const id of selected) await deleteRisk(id)
      setSelected(new Set())
    } finally { setBulkBusy(false) }
  }

  const bulkSetStatus = async (status) => {
    if (!status) return
    setBulkBusy(true)
    try {
      for (const id of selected) await updateRisk(id, { status }, user?.id)
      setSelected(new Set())
    } finally { setBulkBusy(false) }
  }

  const exportCSV = () => {
    const csv = risksToCSV(filtered, memberName)
    downloadCSV(`risk-register-${new Date().toISOString().split('T')[0]}.csv`, csv)
  }

  const clearFilters = () => {
    setSearch(''); setStatusFilter(''); setCategoryFilter(''); setWorkflowFilter('')
    setTreatmentFilter(''); setQuickFilter(''); setStateFilter('')
  }
  const hasFilters = search || statusFilter || categoryFilter || workflowFilter || treatmentFilter || quickFilter || stateFilter

  const SortHeader = ({ k, children }) => (
    <button onClick={() => handleSort(k)}
      className='flex items-center gap-1 uppercase text-start'
      style={{ fontSize: 10.5, letterSpacing: '0.1em', color: sortKey === k ? '#5D0F0F' : '#895353', background: 'none', border: 'none', cursor: 'pointer', padding: 0, fontWeight: sortKey === k ? 700 : 500 }}>
      {children}
      {sortKey === k && (sortAsc ? <ChevronUp size={11} /> : <ChevronDown size={11} />)}
    </button>
  )

  const GRID = '26px 76px minmax(0,1.6fr) 124px 108px 88px 136px 132px 92px'

  return (
    <div className="h-full flex flex-col">
      <Topbar
        title={tx('Risk Register')}
        subtitle={organization?.name}
        actions={
          <div className="flex items-center gap-2">
            <div className="flex rounded-md border overflow-hidden" style={{ borderColor: '#e9dad7' }}>
              {[['list', List], ['matrix', LayoutGrid]].map(([v, Icon]) => (
                <button key={v} onClick={() => setView(v)}
                  className="px-2.5 py-1.5 transition-colors"
                  style={{ background: view === v ? '#5D0F0F' : '#fff', color: view === v ? '#fff' : '#97817d' }}>
                  <Icon size={13} />
                </button>
              ))}
            </div>
            <button onClick={exportCSV} title={tx('Export filtered register to CSV')}
              className="w-8 h-8 flex items-center justify-center rounded-md border transition-colors hover:bg-[#f6eeec]"
              style={{ borderColor: '#e9dad7', color: '#97817d' }}>
              <Download size={13} />
            </button>
            <button onClick={refetch} className="w-8 h-8 flex items-center justify-center rounded-md border transition-colors hover:bg-[#f6eeec]"
              style={{ borderColor: '#e9dad7', color: '#97817d' }}>
              <RefreshCw size={13} />
            </button>
            {perms.isManager && (
              <button onClick={() => navigate('/app/risks/tolerances')} title={tx('Set the tolerance rules the gate evaluates')}
                className="flex items-center gap-1.5 text-xs px-2.5 py-2 rounded-md border transition-colors hover:bg-[#f6eeec]"
                style={{ borderColor: '#e9dad7', color: 'var(--text-2)' }}>
                <SlidersHorizontal size={13} /> {tx('Tolerances')}</button>
            )}
            {!perms.isViewer && (
              <button onClick={() => navigate('/app/risks/intake/new')} title={tx('Raise a risk for a risk manager to triage')}
                className="flex items-center gap-1.5 text-xs px-2.5 py-2 rounded-md border transition-colors hover:bg-[#f6eeec]"
                style={{ borderColor: '#e9dad7', color: 'var(--text-2)' }}>
                <Megaphone size={13} /> {tx('Raise a risk')}</button>
            )}
            {perms.canCreateRisk && <button onClick={() => navigate('/app/risks/new')}
              className="flex items-center gap-1.5 text-xs px-3 py-2 rounded-md"
              style={{ background: '#5D0F0F', color: '#fff', border: 'none' }}>
              <Plus size={13} /> {tx('Add Risk')}</button>}
          </div>
        }
      />

      <div className="flex-1 overflow-y-auto page-content">
        {/* Risks RISYS raised itself from connector findings, waiting for a decision */}
        {suggested > 0 && (
          <button type="button" onClick={() => navigate('/app/risks/suggestions')} style={{
            display: 'flex', alignItems: 'center', gap: 12, width: '100%', textAlign: 'start', cursor: 'pointer',
            padding: '12px 16px', marginBottom: 16, borderRadius: 'var(--r-md)',
            background: '#1f1718', color: '#f6eeec', border: 'none',
          }}>
            <Sparkles size={16} style={{ color: '#f4c27a', flexShrink: 0 }} />
            <span style={{ flex: 1, minWidth: 0 }}>
              <span style={{ display: 'block', fontSize: 13.5, fontWeight: 600 }}>
                {suggested === 1 ? tx('RISYS found 1 new risk in your connected systems') : tx('RISYS found {{n}} new risks in your connected systems', { n: suggested })}
              </span>
              <span style={{ display: 'block', fontSize: 12, color: '#cdbdb9', marginTop: 2 }}>
                {tx('Already written, scored and mapped to {{frameworks}}. Review and approve them for the register.', { frameworks: frameworkList })}
              </span>
            </span>
            <span style={{ fontSize: 12.5, fontWeight: 600, whiteSpace: 'nowrap' }}>{tx('Review')} →</span>
          </button>
        )}

        {/* How much risk, is any of it outside the line, and what needs doing */}
        <PostureOverview risks={risks} matrix={matrix} quickFilter={quickFilter} onQuickFilter={setQuickFilter} />

        {/* Where every risk sits in the process — doubles as the lifecycle filter */}
        <LifecyclePipeline risks={risks} value={stateFilter} onChange={setStateFilter} />

        {view === 'matrix' && (
          <div className="mb-5">
            <RiskMatrix risks={filtered} matrix={matrix} onRiskClick={r => navigate(`/app/risks/${r.id}`)} />
          </div>
        )}

        {/* Filters */}
        <div className="flex items-center gap-2 mb-4 flex-wrap">
          <div className="relative flex-1 min-w-[180px] max-w-xs">
            <Search size={13} className='absolute start-3 top-1/2 -translate-y-1/2' style={{ color: '#97817d' }} />
            <input value={search} onChange={e => setSearch(e.target.value)}
              placeholder={tx('Search risks...')} className='w-full text-xs ps-8 pe-3 py-2 rounded-md border outline-none'
              style={{ borderColor: '#e9dad7' }} />
          </div>
          <button onClick={() => setQuickFilter(q => q === 'mine' ? '' : 'mine')}
            className="flex items-center gap-1.5 text-xs px-3 py-2 rounded-md border"
            style={{
              borderColor: quickFilter === 'mine' ? '#5D0F0F' : '#e9dad7',
              background: quickFilter === 'mine' ? '#f6ebe8' : '#fff',
              color: quickFilter === 'mine' ? '#5D0F0F' : '#97817d',
            }}>
            <User size={11} /> {tx('My Risks')}</button>
          {[
            { value: statusFilter, onChange: setStatusFilter, options: RISK_STATUSES, placeholder: tx('All statuses') },
            { value: categoryFilter, onChange: setCategoryFilter, options: RISK_CATEGORIES.map(c => ({ value: c, label: c })), placeholder: tx('All categories') },
            { value: treatmentFilter, onChange: setTreatmentFilter, options: RISK_TREATMENTS, placeholder: tx('All treatments') },
            { value: frameworkFilter, onChange: setFrameworkFilter, options: [...frameworkOptions, { value: '__none', label: tx('Not linked to a framework') }], placeholder: tx('All frameworks') },
          ].map((f, i) => (
            <div key={i} className="relative">
              <SelectField value={f.value} onChange={e => f.onChange(e.target.value)}
                className='text-xs ps-3 pe-7 py-2 rounded-md border appearance-none outline-none cursor-pointer'
                style={{ borderColor: '#e9dad7', color: f.value ? '#292021' : '#97817d', background: '#fff' }}>
                <option value="">{f.placeholder}</option>
                {f.options.map(o => <option key={o.value || o} value={o.value || o}>{o.label || o}</option>)}
              </SelectField>
              <span className='absolute end-2 top-1/2 -translate-y-1/2 pointer-events-none text-[10px]' style={{ color: '#97817d' }}>▾</span>
            </div>
          ))}
          {hasFilters && (
            <button onClick={clearFilters}
              className="flex items-center gap-1.5 text-xs px-3 py-2 rounded-md border transition-colors hover:bg-[#f6eeec]"
              style={{ borderColor: '#e9dad7', background: '#fff', color: '#97817d' }}>
              <Filter size={11} /> {tx('Clear filters')}</button>
          )}
          <span className='text-xs ms-auto' style={{ color: '#97817d' }}>{filtered.length} {tx('risk')}{filtered.length !== 1 ? 's' : ''}</span>
        </div>

        {/* Bulk action bar */}
        {selected.size > 0 && (
          <div className="flex items-center gap-3 mb-3 px-4 py-2.5 rounded-lg"
            style={{ background: '#f6ebe8', border: '1px solid #e6cfc9' }}>
            <span className="text-xs font-medium" style={{ color: '#5D0F0F' }}>{selected.size} {tx('selected')}</span>
            <SelectField onChange={e => { bulkSetStatus(e.target.value); e.target.value = '' }} defaultValue=""
              className="text-xs px-2 py-1.5 rounded-md border outline-none cursor-pointer"
              style={{ borderColor: '#e9dad7', background: '#fff', color: '#4d3e3e' }} disabled={bulkBusy}>
              <option value="" disabled>{tx('Set status…')}</option>
              {RISK_STATUSES.map(s => <option key={s.value} value={s.value}>{s.label}</option>)}
            </SelectField>
            {perms.canDeleteRisk && (
              <InlineConfirm disabled={bulkBusy} triggerClassName="btn-secondary"
                triggerStyle={{ color: '#8C1616', borderColor: '#F0CECE', padding: '5px 10px' }}
                message={`${tx('Delete')} ${selected.size} ${tx('risk(s)? This cannot be undone.')}`}
                confirmLabel={tx('Delete')} onConfirm={bulkDelete}>
                <Trash2 size={11} /> {tx('Delete')}
              </InlineConfirm>
            )}
            <button onClick={() => setSelected(new Set())} className='text-xs ms-auto' style={{ color: '#97817d', background: 'none', border: 'none', cursor: 'pointer' }}>{tx('Clear selection')}</button>
            {bulkBusy && <Spinner size="sm" />}
          </div>
        )}

        {/* Table */}
        {loading ? (
          <div className="flex justify-center py-16"><Spinner /></div>
        ) : filtered.length === 0 ? (
          <div className="rounded-xl py-16 text-center" style={{ background: '#fff', border: '1px dashed #e9dad7' }}>
            <ShieldAlert size={32} strokeWidth={1} className="mx-auto mb-4" style={{ color: '#d9c5c1' }} />
            <p className="text-sm font-medium mb-1" style={{ color: '#4d3e3e' }}>
              {quickFilter === 'breached' ? tx('Nothing is outside tolerance')
                : quickFilter === 'within' ? tx('Nothing is within tolerance yet')
                : quickFilter === 'unjudged' ? tx('Every open risk has been judged')
                : hasFilters ? tx('No risks match your filters') : tx('No risks yet')}
            </p>
            <p className="text-xs mb-4" style={{ color: '#97817d' }}>
              {quickFilter === 'breached' ? tx('Every scored risk is currently within the line set for its category')
                : quickFilter === 'within' ? tx(
                'No open risk has passed the gate — score a residual and set a tolerance for its category'
              )
                : quickFilter === 'unjudged' ? tx('The gate has returned a verdict on every open risk')
                : hasFilters ? tx('Try adjusting your filters') : tx('Start building your risk register')}
            </p>
            {!hasFilters && perms.canCreateRisk && (
              <button onClick={() => navigate('/app/risks/new')} className="text-xs px-4 py-2 rounded-md"
                style={{ background: '#5D0F0F', color: '#fff', border: 'none' }}>{tx('Add first risk')}</button>
            )}
          </div>
        ) : (
          <div className="rounded-xl overflow-hidden" style={{ border: '1px solid #e9dad7' }}>
            <div className="grid items-center px-4 py-2.5"
              style={{ gridTemplateColumns: GRID, background: 'var(--surface)', borderBottom: '1px solid var(--border)' }}>
              <input type="checkbox" checked={selected.size === filtered.length && filtered.length > 0} onChange={toggleSelectAll}
                style={{ cursor: 'pointer', accentColor: '#5D0F0F' }} />
              <SortHeader k="risk_id">{tx('ID')}</SortHeader>
              <SortHeader k="title">{tx('Risk')}</SortHeader>
              <SortHeader k="residual">{tx('Inherent → Residual')}</SortHeader>
              <SortHeader k="breach">{tx('Tolerance')}</SortHeader>
              <span className="uppercase" style={{ fontSize: 10.5, letterSpacing: '0.1em', fontWeight: 500, color: '#895353' }}>{tx('Status')}</span>
              <span className="uppercase" style={{ fontSize: 10.5, letterSpacing: '0.1em', fontWeight: 500, color: '#895353' }}>{tx('Lifecycle')}</span>
              <span className="uppercase" style={{ fontSize: 10.5, letterSpacing: '0.1em', fontWeight: 500, color: '#895353' }}>{tx('Owner')}</span>
              <SortHeader k="review">{tx('Next Review')}</SortHeader>
            </div>
            <div style={{ background: '#fff' }}>
              {filtered.map((risk, i) => {
                const s = getRiskStatus(risk.status)
                const w = getWorkflowState(risk.workflow_state)
                const inherentScore = risk.inherent_score || risk.risk_score || 0
                const residualScore = risk.residual_score || inherentScore
                const overdue = isReviewOverdue(risk)
                return (
                  <div key={risk.id} onClick={() => navigate(`/app/risks/${risk.id}`)}
                    className="grid items-center px-4 py-3 cursor-pointer hover:bg-[#faf3f1] transition-colors"
                    style={{ gridTemplateColumns: GRID, borderTop: i > 0 ? '1px solid #f6eeec' : 'none' }}>
                    <input type="checkbox" checked={selected.has(risk.id)} onChange={() => {}} onClick={e => toggleSelect(risk.id, e)}
                      style={{ cursor: 'pointer', accentColor: '#5D0F0F' }} />
                    <span className="text-[10px] font-mono" style={{ color: '#97817d' }}>{risk.risk_id || ''}</span>
                    <div className='pe-4 min-w-0'>
                      <p className="text-xs font-medium truncate" style={{ color: '#292021' }}>{risk.title}</p>
                      <p className="text-[11px] truncate" style={{ color: '#97817d' }}>
                        {risk.category}{risk.subcategory ? ` · ${risk.subcategory}` : ''}{risk.business_unit ? ` — ${risk.business_unit}` : ''}
                        {groupRefs(risk.risk_requirements).map(g => (
                          <span key={g.framework} title={`${g.framework} ${g.ids.join(', ')}`} style={{
                            marginInlineStart: 6, padding: '0 6px', borderRadius: 999, fontSize: 10, fontWeight: 600,
                            color: '#5D0F0F', background: '#f6ebe8', border: '1px solid #ecd9d5',
                          }}>{fwShort(g.framework)} {g.ids.length}</span>
                        ))}
                      </p>
                    </div>
                    <ScoreTransition risk={risk} matrix={matrix} />
                    <span className='flex min-w-0 overflow-hidden pe-3'><ToleranceChip risk={risk} /></span>
                    <span className="text-xs px-2 py-0.5 rounded-full border w-fit"
                      style={{ color: s.color, background: s.bg, borderColor: s.border }}>{s.label}</span>
                    <span className="text-xs px-2 py-0.5 rounded-full border w-fit"
                      style={{ color: w.color, background: w.bg, borderColor: w.border }}>{w.label}</span>
                    <span className='pe-2 min-w-0'><OwnerCell name={memberName(risk.owner_id)} /></span>
                    {risk.review_date ? (
                      <span className="flex items-center gap-1 text-xs" style={{ color: overdue ? '#8C1616' : '#97817d', fontWeight: overdue ? 600 : 400 }}>
                        {overdue && <AlertTriangle size={11} />}
                        {new Date(risk.review_date).toLocaleDateString(appLocale())}
                      </span>
                    ) : <span className="text-xs" style={{ color: '#d9c5c1' }}>—</span>}
                  </div>
                )
              })}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
