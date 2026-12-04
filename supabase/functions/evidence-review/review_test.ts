import { assertEquals, assertThrows } from 'jsr:@std/assert@1'
import { buildFindings, parseReviewOutput, proposeStatus, quoteIsOnLine, sanitiseConditions } from './review.ts'
import { numberLines, splitLong } from './extract.ts'

const lines = [
  { marker: 'p.1 L.2', text: 'Document version: v2.1' },
  { marker: 'p.4 L.2', text: 'Approved by: Khalid Al-Harbi, Chief Executive Officer' },
  { marker: 'p.4 L.3', text: 'Approval date: 14 January 2025' },
]
const conditions = [
  { id: 'c1', text: 'Document version is stated' },
  { id: 'c2', text: 'Approved by the head of entity' },
  { id: 'c3', text: 'Delegation letter', applies_only_if: 'signed by a delegate' },
]

Deno.test('a quote counts only when it is on the line it cites', () => {
  assertEquals(quoteIsOnLine('Document  version: V2.1', '[p.1 L.2]', lines), true)
  assertEquals(quoteIsOnLine('Document version: v2.1', 'p.4 L.2', lines), false)
  assertEquals(quoteIsOnLine('Signed by the board', 'p.4 L.2', lines), false)
  assertEquals(quoteIsOnLine('', 'p.1 L.2', lines), false)
})

Deno.test('all verified met or not-applicable verdicts propose compliant', () => {
  const findings = buildFindings(conditions, [
    { id: 'c1', verdict: 'met', quote: 'Document version: v2.1', location: 'p.1 L.2', reason: '' },
    { id: 'c2', verdict: 'met', quote: 'Chief Executive Officer', location: 'p.4 L.2', reason: '' },
    { id: 'c3', verdict: 'not_applicable', quote: 'Approved by: Khalid Al-Harbi', location: 'p.4 L.2', reason: '' },
  ], lines)
  assertEquals(findings.map(f => f.effective), ['met', 'met', 'not_applicable'])
  assertEquals(proposeStatus(findings), 'compliant')
})

Deno.test('an invented quote is unverified and blocks compliant', () => {
  const findings = buildFindings(conditions.slice(0, 2), [
    { id: 'c1', verdict: 'met', quote: 'Document version: v2.1', location: 'p.1 L.2' },
    { id: 'c2', verdict: 'met', quote: 'Signed by the CEO on 1 March', location: 'p.4 L.2' },
  ], lines)
  assertEquals(findings[1].quote_verified, false)
  assertEquals(findings[1].effective, 'unverified')
  assertEquals(proposeStatus(findings), 'partial')
})

Deno.test('not_applicable is refused on an unconditional condition, and missing verdicts are insufficient', () => {
  const findings = buildFindings(conditions, [
    { id: 'c1', verdict: 'not_applicable', quote: 'Document version: v2.1', location: 'p.1 L.2' },
  ], lines)
  assertEquals(findings.map(f => f.effective), ['insufficient', 'insufficient', 'insufficient'])
  assertEquals(proposeStatus(findings), 'not_compliant')
})

Deno.test('reviewer output is read through reasoning and fences', () => {
  const raw = '<think>check each</think>```json\n{"conditions":[{"id":"c1","verdict":"met"}],"summary":"ok"}\n```'
  assertEquals(parseReviewOutput(raw).summary, 'ok')
  assertThrows(() => parseReviewOutput('no json here'))
})

Deno.test('conditions from the browser are bounded and must be distinct', () => {
  assertEquals(sanitiseConditions([{ text: ' Version stated ' }]), [{ id: 'c1', text: 'Version stated' }])
  assertThrows(() => sanitiseConditions([]))
  assertThrows(() => sanitiseConditions([{ id: 'a', text: 'x' }, { id: 'a', text: 'y' }]))
  assertThrows(() => sanitiseConditions(Array.from({ length: 41 }, (_, i) => ({ text: `c${i}` }))))
})

Deno.test('long PDF runs are split at sentence ends into citable lines', () => {
  const long = Array.from({ length: 12 }, (_, i) => `Sentence number ${i} describes a policy requirement in some detail.`).join(' ')
  const parts = splitLong(long)
  assertEquals(parts.length > 1, true)
  assertEquals(parts.every(p => p.length <= 400), true)
  assertEquals(parts.join(' '), long)
  assertEquals(numberLines(['first', '', long], n => `p.1 L.${n}`)[0], { marker: 'p.1 L.1', text: 'first' })
})
