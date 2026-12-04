// What an AI evidence review checks a document against, for one control.
//
// The conditions are the control's own evidence checklist (src/data/ecc*Requirements.js),
// so the AI is asked exactly what a person filling in the checklist would be: one
// condition per required field or checklist item. Free of React and Supabase so it
// runs under `npm run test:evidence-review`.

// Recorded by the person, not shown by a document.
const SKIP_TYPES = new Set(['member', 'yesno'])
const SKIP_KEYS = new Set(['next_review'])

export const REVIEW_STATUS = {
  compliant: 'compliant',
  partial: 'partial',
  not_compliant: 'not_compliant',
}

/**
 * Conditions from a checklist definition. A field shown only in some situations
 * (`showIf`) becomes a condition that "applies only if" — tied to the yes/no question
 * before it, which is how the checklists express "only when signed by a delegate".
 */
export function conditionsFromDef(def) {
  const conditions = []
  let lastQuestion = null
  for (const f of def?.fields || []) {
    if (f.type === 'yesno') { lastQuestion = f.label; continue }
    if (f.optional || SKIP_TYPES.has(f.type) || SKIP_KEYS.has(f.key)) continue
    const only = f.showIf
      ? (lastQuestion ? `the answer to "${lastQuestion}" is yes` : 'the situation this item depends on applies')
      : null
    const add = (id, text) => conditions.push(only ? { id, text, applies_only_if: only } : { id, text })
    if (f.type === 'checklist') {
      for (const item of f.items) add(`${f.key}.${item.key}`, `${f.label}: ${item.label}`)
    } else if (f.type === 'select' || f.type === 'multiselect') {
      add(f.key, `${f.label} (one of: ${f.options.join(', ')})`)
    } else {
      add(f.key, f.help ? `${f.label} — ${f.help}` : f.label)
    }
  }
  return conditions
}

/**
 * Everything the reviewer is given besides the document itself — generic NCA content only.
 * The organisation's own expected evidence is tenant data: the edge function adds it
 * server-side from org_expected_evidence, so it never passes through the browser.
 */
export function buildReviewContext({ controlText, guideEntry, def }) {
  const requirement = [
    controlText ? String(controlText).trim() : null,
    guideEntry?.plain ? `What it means: ${guideEntry.plain}` : null,
    guideEntry?.how ? `How it is met: ${guideEntry.how}` : null,
  ].filter(Boolean).join('\n\n')
  const expected = guideEntry?.evidence ? `Evidence to keep: ${guideEntry.evidence}` : ''
  return { requirement, conditions: conditionsFromDef(def), expected_evidence: expected }
}

/** Counts for the summary line of a review. */
export function tallyFindings(findings = []) {
  const t = { met: 0, not_met: 0, insufficient: 0, not_applicable: 0, unverified: 0 }
  for (const f of findings) t[f.effective] = (t[f.effective] || 0) + 1
  return t
}
