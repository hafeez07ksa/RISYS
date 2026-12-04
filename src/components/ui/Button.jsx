import clsx from 'clsx'
import { Spinner } from '@/components/ui/Spinner'

/* One button system: this component and raw <button className="btn-*"> render
 * the same classes from global.css, so the two can never drift apart. */
const SIZES = { sm: 'btn-sm', md: null, lg: 'btn-lg' }

export function Button({ children, variant = 'primary', size = 'md', className, disabled, loading, type = 'button', ...props }) {
  return (
    <button type={type} className={clsx(`btn-${variant}`, SIZES[size], className)} disabled={disabled || loading} {...props}>
      {loading && <Spinner size="sm" />}
      {children}
    </button>
  )
}
