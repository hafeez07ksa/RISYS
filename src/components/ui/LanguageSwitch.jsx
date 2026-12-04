import { Languages } from 'lucide-react'
import { language, setLanguage, LANGUAGES } from '@/lib/i18n'

/* One control, two places: a row in the account menu, and a small floating
 * button on the sign-in pages (people choose a language before they have an
 * account). It always names the *other* language in that language — someone
 * who cannot read the current one can still find their way out. */
export function LanguageSwitch({ variant = 'menu' }) {
  const current = language()
  const next = current === 'ar' ? 'en' : 'ar'
  const label = LANGUAGES[next].nativeLabel

  if (variant === 'floating') {
    return (
      <button
        type="button"
        onClick={() => setLanguage(next)}
        lang={next}
        className="chip-btn"
        style={{ position: 'fixed', top: 16, insetInlineEnd: 16, zIndex: 10 }}
      >
        <Languages size={13} aria-hidden="true" /> {label}
      </button>
    )
  }

  return (
    <button
      type="button"
      onClick={() => setLanguage(next)}
      lang={next}
      className="menu-row"
    >
      <Languages size={13} aria-hidden="true" /> {label}
    </button>
  )
}
