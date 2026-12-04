import { tx } from '@/lib/i18n'

/* my_work() writes `detail` in English with numbers inside ("Version 3", "SDAIA due in 5 h",
 * "Critical · exception"), so tx() on the whole string never matched. The known shapes are
 * translated here; anything else (a person's name, a reference) is shown as it is. */
const BAND = (s) => s.charAt(0).toUpperCase() + s.slice(1).toLowerCase()
export function workDetail(detail) {
  if (!detail) return ''
  let m
  if ((m = /^Version (\d+)$/.exec(detail))) return tx('Version {{n}}', { n: m[1] })
  if ((m = /^SDAIA due in (-?\d+) h$/.exec(detail))) return tx('SDAIA due in {{n}} h', { n: m[1] })
  if ((m = /^(low|medium|high|critical) risk$/i.exec(detail))) return tx(`${BAND(m[1])} risk`)
  if ((m = /^(low|medium|high|critical)( · exception)?$/i.exec(detail))) return tx(BAND(m[1])) + (m[2] ? ` · ${tx('exception')}` : '')
  return tx(detail)
}
