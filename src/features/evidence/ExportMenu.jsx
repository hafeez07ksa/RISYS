import { useEffect, useRef, useState } from 'react'
import { Download, FileText, FileSpreadsheet, ChevronDown } from 'lucide-react'
import './evidence.css'
import { Spinner } from '@/components/ui/Spinner'
import { tx } from '@/lib/i18n'

/* "Export ▾" → PDF or Excel. onExport(format) does the work; errors show
 * under the button. Opens below the button, no dialog. */
export function ExportMenu({ onExport, disabled, label = tx('Export'), className = 'btn-secondary', align = 'end' }) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const ref = useRef(null)

  useEffect(() => {
    if (!open) return
    const close = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false) }
    const esc = (e) => { if (e.key === 'Escape') setOpen(false) }
    document.addEventListener('mousedown', close)
    document.addEventListener('keydown', esc)
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', esc) }
  }, [open])

  const go = async (format) => {
    setOpen(false); setBusy(format); setError('')
    try { await onExport(format) } catch (e) { setError(e.message || tx('The export did not work. Try again.')) } finally { setBusy('') }
  }

  return (
    <div ref={ref} style={{ position: 'relative', display: 'inline-flex', flexDirection: 'column' }} onClick={(e) => e.stopPropagation()}>
      <button type="button" className={className} disabled={disabled || !!busy} onClick={() => setOpen((o) => !o)} aria-haspopup="menu" aria-expanded={open}>
        {busy ? <Spinner size="sm" /> : <Download size={13} />} {busy ? tx('Preparing…') : label} <ChevronDown size={12} style={{ opacity: 0.7 }} />
      </button>
      {open && (
        <div role="menu" className="ev-menu" style={{ insetInlineEnd: align === 'end' ? 0 : 'auto', insetInlineStart: align === 'start' ? 0 : 'auto' }}>
          <button type="button" role="menuitem" className="ev-menu-item" onClick={() => go('pdf')}>
            <FileText size={14} /><span><strong>{tx('PDF')}</strong><small>{tx('A formatted report to share or print')}</small></span>
          </button>
          <button type="button" role="menuitem" className="ev-menu-item" onClick={() => go('xlsx')}>
            <FileSpreadsheet size={14} /><span><strong>{tx('Excel')}</strong><small>{tx('Every field, to sort and filter')}</small></span>
          </button>
        </div>
      )}
      {error && <span className="field-error" role="alert" style={{ marginTop: 4, maxWidth: 260 }}>{error}</span>}
    </div>
  )
}
