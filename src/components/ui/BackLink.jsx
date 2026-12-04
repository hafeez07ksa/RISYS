import { ArrowLeft } from 'lucide-react'
import { tx } from '@/lib/i18n'

/* One back affordance (§44). Three pages had hand-rolled versions at 12px,
 * 12.5px and 13px with different gaps and hover behaviour, so stepping out of
 * the compliance hierarchy meant the control moved slightly at every level.
 *
 * This goes *up the tree*, not back through history. That distinction matters
 * here: arriving at a subcontrol from global search or a shared link and then
 * pressing back should land on its parent control, not return to the search.
 * Chaining it always walks the same path — subcontrol, control, framework,
 * Compliance — which is what makes the hierarchy learnable.
 */
export function BackLink({ to, label, children, style }) {
  return (
    <button type="button" onClick={to} className="btn-link is-muted" style={{ padding: '2px 0', ...style }}>
      <ArrowLeft size={13} style={{ flexShrink: 0 }} className='rtl-flip' />
      {children ?? <>{tx('Back to')} {label}</>}
    </button>
  )
}
