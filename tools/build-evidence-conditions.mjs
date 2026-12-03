#!/usr/bin/env node
/* ── Evidence Intelligence: control conditions for the ai-gateway ────────────
 *
 * Phase 2 checks an evidence file against what a control expects. Those
 * expectations already ship with the app (NCA "expected deliverables" and the
 * RISYS evidence guide), in src/data. The edge function cannot import from
 * src/, and the browser must not be the one to supply the conditions, so this
 * script copies them into supabase/functions/ai-gateway/conditions.json.
 *
 *   node tools/build-evidence-conditions.mjs        (run after changing src/data)
 *
 * Output, per framework and requirement id:
 *   { "d": [deliverable, …], "e": "RISYS evidence-to-keep text" | undefined }
 * Main controls and subcontrols are both keyed; the gateway decides which to
 * use (the requirement itself, else its subcontrols, else its parent).
 * -------------------------------------------------------------------------- */
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const read = (p) => JSON.parse(readFileSync(join(ROOT, p), 'utf8'))
const clean = (s) => String(s ?? '').replace(/\s+/g, ' ').trim()

const out = { 'NCA ECC': {}, 'NCA CCC': {}, 'SDAIA PDPL': {} }
const put = (fw, id, deliverables, evidence) => {
  const d = [...new Set((deliverables || []).map(clean).filter(Boolean))]
  const e = clean(evidence) || undefined
  if (!d.length && !e) return
  const cur = out[fw][id] || { d: [] }
  cur.d = [...new Set([...cur.d, ...d])]
  if (e && !cur.e) cur.e = e
  out[fw][id] = cur
}
const section = (arr, key) => (Array.isArray(arr) ? arr.find((s) => s.key === key)?.items?.map((i) => i.text) : null) || []

// NCA ECC — guidance (official deliverables + RISYS evidence) and the implementation guide.
const eccG = read('src/data/eccGuidance.json').controls
const eccI = read('src/data/eccImplementationGuide.json').controls
for (const [id, v] of Object.entries(eccG)) put('NCA ECC', id, section(v.nca_official, 'deliverables'), section(v.risys, 'evidence').join(' '))
for (const [id, v] of Object.entries(eccI)) put('NCA ECC', id, [], v.evidence)

// NCA CCC — per-subcontrol deliverables from the implementation guides.
const { CCC_EVIDENCE_DATA } = await import(join(ROOT, 'src/data/cccEvidenceData.js'))
for (const [id, v] of Object.entries(CCC_EVIDENCE_DATA)) {
  put('NCA CCC', id, v.deliverables, null)
  for (const s of v.subs || []) put('NCA CCC', s.code, s.deliverables, null)
}
const cccG = read('src/data/cccGuidance.json').controls
for (const [id, v] of Object.entries(cccG)) put('NCA CCC', id, section(v.nca_official, 'deliverables'), null)

// SDAIA PDPL — per-article deliverables written for RISYS from the Law and Implementing Regulations.
const { PDPL_EVIDENCE_DATA } = await import(join(ROOT, 'src/data/pdplEvidenceData.js'))
for (const [id, v] of Object.entries(PDPL_EVIDENCE_DATA)) {
  for (const s of v.subs || []) put('SDAIA PDPL', s.code, s.deliverables, null)
  if (!(v.subs || []).some((s) => s.code === id)) put('SDAIA PDPL', id, (v.subs || []).flatMap((s) => s.deliverables || []), null)
}

const file = join(ROOT, 'supabase/functions/ai-gateway/conditions.json')
writeFileSync(file, JSON.stringify({ generated: 'tools/build-evidence-conditions.mjs — do not edit by hand', frameworks: out }) + '\n')
for (const [fw, m] of Object.entries(out)) {
  const n = Object.keys(m).length
  const withD = Object.values(m).filter((x) => x.d.length).length
  console.log(`${fw}: ${n} requirements (${withD} with NCA/RISYS deliverables)`)
}
console.log(`Wrote ${file}`)
