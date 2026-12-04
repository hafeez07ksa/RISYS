/* ── Framework references ─────────────────────────────────────────────────────
 * A risk (or a suggested risk, or a finding) relates to requirements in any of
 * the frameworks a workspace works against. These helpers turn lists of
 * { framework, requirement_id } into groups, labels and links, the same way
 * everywhere: anchor/primary framework first, then ECC, CCC, PDPL, others.
 * -------------------------------------------------------------------------- */

const SHORT = { 'NCA ECC': 'ECC', 'NCA CCC': 'CCC', 'SDAIA PDPL': 'PDPL', 'SAMA CSF': 'SAMA', 'NCA DCC': 'DCC' }
const ORDER = { 'NCA ECC': 1, 'NCA CCC': 2, 'SDAIA PDPL': 3, 'SAMA CSF': 4 }

export const fwShort = (fw) => SHORT[fw] || fw || 'ECC'
export const fwOrder = (fw) => ORDER[fw] || 9

/** Natural order for ids: 2-2-3-1 < 2-10-1, IR-2 < IR-17, 2-2-T-1-4 by its parts. */
export function compareIds(a, b) {
  const pa = String(a).split('-'), pb = String(b).split('-')
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    if (pa[i] === undefined) return -1
    if (pb[i] === undefined) return 1
    const na = Number(pa[i]), nb = Number(pb[i])
    const d = Number.isNaN(na) || Number.isNaN(nb) ? pa[i].localeCompare(pb[i]) : na - nb
    if (d) return d
  }
  return 0
}

/** [{ framework, ids: [...] }], `first` framework leading, then ECC, CCC, PDPL. */
export function groupRefs(refs, first) {
  const out = []
  for (const r of refs || []) {
    if (!r?.framework || !r?.requirement_id) continue
    let g = out.find(x => x.framework === r.framework)
    if (!g) out.push(g = { framework: r.framework, ids: [] })
    if (!g.ids.includes(r.requirement_id)) g.ids.push(r.requirement_id)
  }
  for (const g of out) g.ids.sort(compareIds)
  return out.sort((a, b) => (a.framework === first ? -1 : b.framework === first ? 1 : fwOrder(a.framework) - fwOrder(b.framework)))
}

/** "NCA ECC 2-2-3-1, 2-2-3-3 · SDAIA PDPL IR-20" */
export const refsText = (refs, first, sep = ' · ') =>
  groupRefs(refs, first).map(g => `${g.framework} ${g.ids.join(', ')}`).join(sep)

/** Link to a requirement's page in Compliance. */
export const requirementPath = (framework, id) =>
  `/app/compliance/${encodeURIComponent(framework)}/${encodeURIComponent(id)}`

export const refKey = (r) => `${r.framework}|${r.requirement_id}`

/**
 * Requirement ids in a free-text reference ("NCA ECC 2-2-3-1 · PDPL IR-20").
 * Mirrors parse_requirement_refs() in the database, without checking that the
 * ids exist — set_risk_requirements() does that.
 */
export function parseRefs(text) {
  const out = []
  let cur = null
  const re = /(NCA ECC|NCA CCC|SDAIA PDPL|PDPL|ECC|CCC)|((?:IR|TR|L)-\d+(?:-\d+)*|\d+(?:-(?:\d+|[TP]))+)/g
  let m
  while ((m = re.exec(String(text || '')))) {
    if (m[1]) cur = m[1] === 'ECC' ? 'NCA ECC' : m[1] === 'CCC' ? 'NCA CCC' : m[1] === 'PDPL' ? 'SDAIA PDPL' : m[1]
    else {
      const id = m[2]
      const fw = cur || (/^(IR|TR|L)-/.test(id) ? 'SDAIA PDPL' : /-[TP]-/.test(id) ? 'NCA CCC' : 'NCA ECC')
      if (!out.some(r => r.framework === fw && r.requirement_id === id)) out.push({ framework: fw, requirement_id: id })
    }
  }
  return out
}

/** Connector ids ("defender, entra") as names. */
const CONNECTORS = { m365: 'Microsoft 365', defender: 'Microsoft Defender', sharepoint: 'SharePoint', entra: 'Microsoft Entra ID', jira: 'Jira' }
export const connectorNames = (value) => String(value || '').split(/\s*,\s*/).filter(Boolean)
  .map(c => CONNECTORS[c] || c).join(', ')
