import { Link } from 'react-router-dom'
import { StatusBadge } from '@/components/ui/StatusBadge'
import { tx } from '@/lib/i18n'
import mark from '@/assets/risys-mark.png'

/* Evidence Intelligence verdicts, kept apart from EvidenceInsight so pages
 * that only show a verdict (the requirement page) pull in no AI code. */

export const VERDICT = {
  supports:         { label: 'Supports', tone: 'low' },
  partly:           { label: 'Partly supports', tone: 'medium' },
  does_not_support: { label: 'Does not support', tone: 'critical' },
  not_relevant:     { label: 'Not relevant', tone: 'neutral' },
}

export function VerdictChip({ verdict }) {
  const v = VERDICT[verdict]
  return v ? <StatusBadge tone={v.tone} label={tx(v.label)} /> : null
}

/** Low confidence (TODO AI-2): part of the result has no verified quote, so a person looks before anything is used. */
export function NeedsPersonChip({ confidence, reason }) {
  if (confidence !== 'low') return null
  return <span title={reason || tx('Part of this result has no quote RISYS could find in the source. RISYS does not act on it by itself.')}>
    <StatusBadge tone="medium" label={tx('Needs a person')} />
  </span>
}

export function conditionCounts(conditions = []) {
  const met = conditions.filter((c) => c.status === 'met').length
  const partly = conditions.filter((c) => c.status === 'partly').length
  return { met, partly, total: conditions.length }
}

/** "1 of 2 met · 1 partly" */
export function ConditionCount({ conditions }) {
  const n = conditionCounts(conditions)
  return (
    <span className="tnum" style={{ fontSize: 'var(--t-meta)', color: 'var(--text-3)', whiteSpace: 'nowrap' }}
      title={tx('Conditions of this requirement that the file meets in full, and in part.')}>
      {n.met}/{n.total} {tx('met')}{n.partly ? ` · ${n.partly} ${tx('partly')}` : ''}
    </span>
  )
}

/* ── Requirement page: library evidence linked here, with the AI verdict ───── */
export function LibraryEvidenceVerdicts({ rows, showVerdicts }) {
  if (!rows.length) return null
  return (
    <div style={{ display: 'flex', flexDirection: 'column' }}>
      {rows.map((r, i) => {
        return (
          <div key={r.id} className="flex items-center" style={{ gap: 8, padding: '8px 0', borderTop: i ? '1px solid var(--border)' : 'none', flexWrap: 'wrap' }}>
            <Link to={`/app/evidence/${r.id}`} className="mono" style={{ fontSize: 'var(--t-meta)', fontWeight: 600, color: 'var(--crimson)' }}>{r.ref}</Link>
            <span style={{ flex: '1 1 180px', minWidth: 0, fontSize: 'var(--t-sm)', color: 'var(--text)' }}><bdi>{r.title}</bdi></span>
            <StatusBadge tone={r.review_status === 'accepted' ? 'low' : r.review_status === 'returned' ? 'critical' : 'medium'}
              label={tx(r.review_status === 'accepted' ? 'Accepted' : r.review_status === 'returned' ? 'Returned' : 'Awaiting review')} />
            {showVerdicts && (r.check
              ? <span className="flex items-center" style={{ gap: 6 }}>
                  <VerdictChip verdict={r.check.verdict} />
                  <ConditionCount conditions={r.check.conditions} />
                </span>
              : <span style={{ fontSize: 'var(--t-meta)', color: 'var(--text-3)' }}>{tx('Not checked yet')}</span>)}
          </div>
        )
      })}
    </div>
  )
}

/** A requirement RISYS linked itself (strong match with words found in the file). */
export function MappedByRisys({ compact }) {
  return (
    <span className="flex items-center" title={tx('RISYS linked this requirement because the file clearly supports it. The reviewer checks it before accepting the evidence; remove it under “Used for” if it does not fit.')}
      style={{ gap: 4, fontSize: 'var(--t-meta)', color: 'var(--crimson)', whiteSpace: 'nowrap' }}>
      <img src={mark} alt="" width={11} height={11} style={{ display: 'block' }} /> {compact ? 'RISYS' : tx('Mapped by RISYS')}
    </span>
  )
}
