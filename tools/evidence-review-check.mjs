// Evidence review check — run with `npm run test:evidence-review`.
//
// Builds the review context for real ECC controls from the shipped checklists
// and confirms the AI is asked what a person filling in the checklist would be.
// lib/evidenceReview.js is free of React and Supabase, so this runs under plain Node.
import { buildReviewContext, conditionsFromDef, tallyFindings } from '../src/lib/evidenceReview.js'
import { evidenceRequirementFor } from '../src/data/eccEvidenceRequirements.js'
import { readFileSync } from 'node:fs'

let pass = 0, fail = 0
function check(label, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected)
  ok ? pass++ : fail++
  console.log(`${ok ? '  PASS' : '  FAIL'}  ${label}`)
  if (!ok) console.log(`        expected ${JSON.stringify(expected)}  got ${JSON.stringify(actual)}`)
}

const guide = JSON.parse(readFileSync(new URL('../src/data/eccImplementationGuide.json', import.meta.url), 'utf8'))

// 1-1-1: approved strategy, content checklist, delegation only when a delegate signed.
const def111 = evidenceRequirementFor('1-1-1').def
const c111 = conditionsFromDef(def111)
const ids = c111.map(c => c.id)
check('1-1-1 asks for the approved document', ids.includes('document'), true)
check('1-1-1 asks each content item separately', ids.filter(i => i.startsWith('content.')), ['content.i0', 'content.i1', 'content.i2', 'content.i3'])
check('1-1-1 skips the yes/no branch question', ids.includes('delegate_signed'), false)
check('1-1-1 skips the next review date (recorded at approval)', ids.includes('next_review'), false)
check('1-1-1 delegation letter applies only when a delegate signed',
  c111.find(c => c.id === 'delegation_letter')?.applies_only_if,
  'the answer to "Was it signed by a delegate rather than the head of entity?" is yes')
check('1-1-1 unconditional items carry no applies_only_if', c111.find(c => c.id === 'document')?.applies_only_if, undefined)
check('condition ids are unique', new Set(ids).size, ids.length)

const ctx = buildReviewContext({
  controlText: 'A cybersecurity strategy must be defined, documented and approved.',
  guideEntry: guide.controls['1-1-1'],
  def: def111,
})
check('requirement carries the control text and guide', ctx.requirement.startsWith('A cybersecurity strategy') && ctx.requirement.includes('How it is met:'), true)
check('expected evidence carries only the generic guide (tenant lists are added server-side)',
  ctx.expected_evidence.startsWith('Evidence to keep:') && !ctx.expected_evidence.includes('expects to hold'), true)
check('the browser context accepts no organisation data', Object.keys(ctx).sort(), ['conditions', 'expected_evidence', 'requirement'])

// Nothing tenant-specific may ship in the app bundle.
const bundled = JSON.stringify(guide)
check('bundled reference data names no customer', /ejada/i.test(bundled), false)

// Every manual and semi-automated ECC control with a checklist yields a usable condition list.
let checked = 0, empty = []
for (const id of Object.keys(guide.controls)) {
  const ev = evidenceRequirementFor(id)
  if (!ev || ev.mode === 'attestation') continue
  checked++
  const cs = conditionsFromDef(ev.def)
  if (cs.length === 0 || cs.length > 40 || cs.some(c => !c.text || c.id.length > 40)) empty.push(id)
}
check(`all ${checked} checklist controls give 1-40 well-formed conditions`, empty, [])

check('tally counts effective verdicts', tallyFindings([{ effective: 'met' }, { effective: 'met' }, { effective: 'unverified' }]),
  { met: 2, not_met: 0, insufficient: 0, not_applicable: 0, unverified: 1 })

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
