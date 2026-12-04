import { useEffect, useMemo, useState } from 'react'
import { Bot, MapPin } from 'lucide-react'
import { supabase } from '@/lib/supabase'
import { callEdgeFunction } from '@/lib/functions'
import { useAuth } from '@/hooks/useAuth'
import { DataTable } from '@/components/ui/DataTable'
import { EmptyState } from '@/components/ui/EmptyState'
import { StatusBadge } from '@/components/ui/StatusBadge'
import { fmtDateTime } from '@/lib/reports/models'
import { tx } from '@/lib/i18n'

/* ── Settings → AI (TODO AI-1, AI-4) ──────────────────────────────────────────
 *
 * The proof behind "AI is off by default", "AI runs in the Kingdom" and "a
 * person decides": whether AI is on, where the model processes requests, and
 * every AI request on this workspace's data from ai_requests (ai_activity()),
 * with what a person did with the result. RISYS staff change the setting in
 * the console; the client can only read it.
 * -------------------------------------------------------------------------- */

export const FEATURE_LABEL = {
  ask_risys: 'Ask RISYS',
  evidence_analyse: 'Evidence: read a file',
  evidence_check: 'Evidence: check against a requirement',
  evidence_suggest: 'Evidence: suggest requirements',
  evidence_worker: 'Evidence: background run',
  document_ingest: 'Document: new version',
  document_ask: 'Document assistant',
  policy_draft: 'Policy drafting',
  policy_translate: 'Policy translation',
  risk_analysis: 'Risk analysis',
}

export const regionLabel = (r) =>
  r === 'ksa' ? tx('Saudi Arabia') : r ? tx('Outside Saudi Arabia') : '—'

const STATUS = {
  ok: { tone: 'low', label: 'Answered' },
  error: { tone: 'critical', label: 'Failed' },
  refused: { tone: 'neutral', label: 'Refused' },
  limited: { tone: 'medium', label: 'Daily limit' },
}

function decisionText(d) {
  if (!d) return '—'
  if ('draft' in d) {
    const s = { proposed: tx('Waiting for a person'), accepted: tx('Accepted'), rejected: tx('Rejected') }[d.draft] || d.draft
    return d.confidence === 'low' && d.draft === 'proposed' ? `${s} · ${tx('low confidence')}` : s
  }
  const parts = []
  if (d.agree) parts.push(`${d.agree} ${tx('agreed')}`)
  if (d.disagree) parts.push(`${d.disagree} ${tx('disagreed')}`)
  if (d.linked) parts.push(`${d.linked} ${tx('linked')}`)
  if (d.dismissed) parts.push(`${d.dismissed} ${tx('dismissed')}`)
  if (d.auto_mapped) parts.push(`${d.auto_mapped} ${tx('mapped automatically')}`)
  return parts.length ? parts.join(', ') : tx('Not decided yet')
}

const card = { background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 'var(--r-md)', padding: '16px 18px' }

export function AiSettings() {
  const { organization } = useAuth()
  const orgId = organization?.id
  const [settings, setSettings] = useState(null)
  const [gateway, setGateway] = useState(null)
  const [rows, setRows] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!orgId) return
    let live = true
    supabase.from('ai_settings').select('enabled, mode, daily_request_limit').eq('org_id', orgId).maybeSingle()
      .then(({ data }) => { if (live) setSettings(data || { enabled: false, mode: 'off', daily_request_limit: 0 }) })
    callEdgeFunction('ai-gateway', { feature: 'ai_status', org_id: orgId })
      .then((d) => { if (live) setGateway(d) }).catch(() => { if (live) setGateway({}) })
    supabase.rpc('ai_activity', { p_org: orgId, p_days: 90 })
      .then(({ data, error: e }) => {
        if (!live) return
        if (e) setError(e.message); else setRows(data || [])
        setLoading(false)
      })
    return () => { live = false }
  }, [orgId])

  const on = settings?.enabled && settings?.mode !== 'off'
  const inKingdom = gateway?.region === 'ksa'
  const usedToday = useMemo(() => {
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Riyadh' }).format(new Date())
    return rows.filter(r => ['ok', 'error'].includes(r.status) &&
      new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Riyadh' }).format(new Date(r.created_at)) === today).length
  }, [rows])

  const columns = useMemo(() => [
    { key: 'created_at', header: tx('When'), width: 160,
      render: r => <span className="tnum" style={{ color: 'var(--text-2)' }}>{fmtDateTime(r.created_at)}</span> },
    { key: 'user_name', header: tx('Who'), width: 160, render: r => r.user_name || '—' },
    { key: 'feature', header: tx('Feature'), render: r => tx(FEATURE_LABEL[r.feature] || r.feature) },
    { key: 'model', header: tx('Model'), width: 170, hideBelow: 1200,
      render: r => <span style={{ color: 'var(--text-2)' }}>{r.model}</span> },
    { key: 'processing_region', header: tx('Processed in'), width: 150, render: r => regionLabel(r.processing_region) },
    { key: 'tokens', header: tx('Tokens'), width: 90, hideBelow: 1100,
      render: r => <span className="tnum">{((r.prompt_tokens || 0) + (r.completion_tokens || 0)).toLocaleString()}</span> },
    { key: 'status', header: tx('Result'), width: 110,
      render: r => <span title={r.error || undefined}><StatusBadge tone={STATUS[r.status]?.tone} label={tx(STATUS[r.status]?.label || r.status)} /></span> },
    { key: 'decision', header: tx('What a person decided'), width: 220, render: r => decisionText(r.decision) },
  ], [])

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 22, width: '100%' }}>
      <section style={card}>
        <div style={{ display: 'flex', gap: 12, alignItems: 'flex-start' }}>
          <Bot size={16} style={{ color: 'var(--text-3)', marginTop: 2, flexShrink: 0 }} />
          <div style={{ flex: 1 }}>
            <div style={{ display: 'flex', gap: 10, alignItems: 'center', marginBottom: 6 }}>
              <span style={{ fontSize: 13.5, fontWeight: 600 }}>{tx('AI in this workspace')}</span>
              {settings && <StatusBadge tone={on ? 'low' : 'neutral'} label={on ? tx('On') : tx('Off')} />}
            </div>
            <p style={{ fontSize: 12.5, color: 'var(--text-3)', lineHeight: 1.6, margin: 0, maxWidth: 820 }}>{tx(
              'AI is off unless your RISYS contact turns it on. It only proposes: a person accepts or rejects every result, and every quote it gives is checked against its source. Every request is logged below.'
            )}</p>
            {on && (
              <dl style={{ display: 'grid', gridTemplateColumns: 'max-content 1fr', gap: '6px 16px', fontSize: 12.5, margin: '12px 0 0' }}>
                <dt style={{ color: 'var(--text-3)' }}>{tx('Processed in')}</dt>
                <dd style={{ margin: 0, display: 'flex', gap: 6, alignItems: 'center' }}>
                  <MapPin size={13} />
                  {gateway == null ? '…' : inKingdom ? tx('AI processed in Saudi Arabia')
                    : settings.mode === 'global' ? tx('Outside Saudi Arabia (allowed for this workspace)')
                    : tx('No in-Kingdom model is available yet, so AI requests are refused')}
                </dd>
                <dt style={{ color: 'var(--text-3)' }}>{tx('Requests today')}</dt>
                <dd className="tnum" style={{ margin: 0 }}>{usedToday} / {settings.daily_request_limit}</dd>
              </dl>
            )}
          </div>
        </div>
      </section>

      <section>
        <h3 style={{ fontSize: 13.5, fontWeight: 600, color: 'var(--text)', margin: '0 0 4px' }}>{tx('AI activity')}</h3>
        <p style={{ fontSize: 12.5, color: 'var(--text-3)', margin: '0 0 12px', lineHeight: 1.6 }}>{tx(
          'Every AI request on this workspace’s data in the last 90 days: who asked, which feature and model, where it was processed, and what a person decided. Questions and document text are not shown here.'
        )}</p>
        {error ? <p style={{ fontSize: 12.5, color: 'var(--critical)' }}>{error}</p> : (
          <DataTable
            columns={columns}
            rows={rows}
            rowKey={r => r.id}
            loading={loading}
            defaultDensity="compact"
            empty={<EmptyState icon={Bot} title={tx('No AI requests yet')} compact />}
          />
        )}
      </section>
    </div>
  )
}
