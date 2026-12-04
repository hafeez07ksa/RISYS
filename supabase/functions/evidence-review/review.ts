// Pure logic for the evidence review: no I/O, so it can be unit-tested.
//
// The AI reviewer only judges individual conditions. Everything that decides
// what a person is asked to approve happens here, in code an auditor can read:
// each quote is checked against the document, and the proposed status is
// derived from the verified verdicts alone.

export const PROMPT_VERSION = 'evidence-review/v2' // keep in step with tools/dify/evidence-review.workflow.yml

export type Verdict = 'met' | 'not_met' | 'insufficient' | 'not_applicable'
export type Effective = Verdict | 'unverified'

export interface Condition { id: string; text: string; applies_only_if?: string }
export interface Line { marker: string; text: string }
export interface Finding {
  id: string
  verdict: Verdict
  quote: string
  location: string
  reason: string
  quote_verified: boolean
  effective: Effective // what the proposal counts: a verdict whose quote is not in the document counts for nothing
}

const VERDICTS: Verdict[] = ['met', 'not_met', 'insufficient', 'not_applicable']

/** One line per location, e.g. "[p.3 L.12] text", the format the reviewer is told to cite. */
export function renderDocument(lines: Line[]): string {
  return lines.map(l => `[${l.marker}] ${l.text}`).join('\n')
}

/** The reviewer's reply may carry reasoning or fences around the JSON; take the outermost object. */
export function parseReviewOutput(raw: string): { conditions: unknown[]; summary: string } {
  const text = String(raw ?? '').replace(/<think>[\s\S]*?<\/think>/g, '')
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end <= start) throw new Error('The AI reviewer did not return a JSON result')
  const parsed = JSON.parse(text.slice(start, end + 1))
  if (!Array.isArray(parsed?.conditions)) throw new Error('The AI reviewer result has no conditions list')
  return { conditions: parsed.conditions, summary: typeof parsed.summary === 'string' ? parsed.summary : '' }
}

// Quotes are compared ignoring case, spacing and typographic variants, never content.
export function normalise(s: string): string {
  return String(s ?? '')
    .normalize('NFKC')
    .replace(/[‘’‛′]/g, "'")
    .replace(/[“”″]/g, '"')
    .replace(/[‐-―−]/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
}

export function stripMarker(location: string): string {
  return String(location ?? '').trim().replace(/^\[/, '').replace(/\]$/, '').trim()
}

/** True only when the quote appears on the line the reviewer said it came from. */
export function quoteIsOnLine(quote: string, location: string, lines: Line[]): boolean {
  const q = normalise(quote)
  if (!q) return false
  const marker = normalise(stripMarker(location))
  const line = lines.find(l => normalise(l.marker) === marker)
  return !!line && normalise(line.text).includes(q)
}

/** Aligns the reviewer's verdicts to the conditions that were asked, verifying every quote. */
export function buildFindings(conditions: Condition[], reviewed: unknown[], lines: Line[]): Finding[] {
  const byId = new Map<string, Record<string, unknown>>()
  for (const r of reviewed) {
    if (r && typeof r === 'object' && typeof (r as { id?: unknown }).id === 'string') {
      byId.set((r as { id: string }).id, r as Record<string, unknown>)
    }
  }
  return conditions.map(c => {
    const r = byId.get(c.id) ?? {}
    let verdict = VERDICTS.includes(r.verdict as Verdict) ? (r.verdict as Verdict) : 'insufficient'
    // not_applicable is only allowed where the condition itself is conditional.
    if (verdict === 'not_applicable' && !c.applies_only_if) verdict = 'insufficient'
    const quote = typeof r.quote === 'string' ? r.quote.trim() : ''
    const location = stripMarker(typeof r.location === 'string' ? r.location : '')
    const quote_verified = verdict !== 'insufficient' && quoteIsOnLine(quote, location, lines)
    const effective: Effective = verdict === 'insufficient' || quote_verified ? verdict : 'unverified'
    return {
      id: c.id,
      verdict,
      quote,
      location,
      reason: typeof r.reason === 'string' ? r.reason.trim() : '',
      quote_verified,
      effective,
    }
  })
}

/**
 * Compliant only when every condition is met (or verifiably not applicable) on a
 * verified quote, and at least one is met. Anything less is for a person to judge.
 */
export function proposeStatus(findings: Finding[]): 'compliant' | 'partial' | 'not_compliant' {
  const met = findings.filter(f => f.effective === 'met').length
  const settled = findings.every(f => f.effective === 'met' || f.effective === 'not_applicable')
  if (met > 0 && settled) return 'compliant'
  return met > 0 ? 'partial' : 'not_compliant'
}

/** The conditions arrive from the browser; keep them small and well-formed before they reach the model. */
export function sanitiseConditions(input: unknown): Condition[] {
  if (!Array.isArray(input) || input.length === 0) throw new Error('At least one condition is required')
  if (input.length > 40) throw new Error('A review can check at most 40 conditions')
  const seen = new Set<string>()
  return input.map((raw, i) => {
    const c = (raw ?? {}) as Record<string, unknown>
    const id = typeof c.id === 'string' && c.id.trim() ? c.id.trim().slice(0, 40) : `c${i + 1}`
    const text = typeof c.text === 'string' ? c.text.trim().slice(0, 600) : ''
    if (!text) throw new Error(`Condition ${id} has no text`)
    if (seen.has(id)) throw new Error(`Condition id ${id} is used twice`)
    seen.add(id)
    const only = typeof c.applies_only_if === 'string' ? c.applies_only_if.trim().slice(0, 300) : ''
    return only ? { id, text, applies_only_if: only } : { id, text }
  })
}
