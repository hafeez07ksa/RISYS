/* ── Evidence exports: Excel and PDF ───────────────────────────────────────────
 *
 *   exportLibrary(...)  the evidence register — the items shown in the library
 *   exportItem(...)     one evidence item, with everything RISYS holds about it
 *
 * Built in the browser from what the person can already read (RLS), so an
 * export never holds more than the screen does. Excel is written by
 * lib/xlsx.js; PDFs use the report renderer and the RISYS report style.
 * Nothing is filed in the report archive: these are working exports.
 *
 * What RISYS read in the files (summaries, flags, checks) is only added when
 * AI is compiled in and on for the workspace — see evidenceExportAi.js.
 * -------------------------------------------------------------------------- */
import { supabase } from '@/lib/supabase'
import { buildXlsx, saveBlob } from '@/lib/xlsx'
import { EVIDENCE_KINDS, EVIDENCE_REVIEW, labelOf, daysUntil, fileSize } from '@/lib/policies'
import { FRAMEWORK_SHORT } from '@/hooks/useCompliance'
import { personName } from '@/features/audits/parts'
import { tx, isRtl } from '@/lib/i18n'
import { ASK_RISYS_ENABLED } from '@/lib/env'

const short = (fw) => FRAMEWORK_SHORT[fw] || fw
const day = (iso) => {
  if (!iso) return null
  const [y, m, d] = String(iso).slice(0, 10).split('-').map(Number)
  return y ? new Date(y, m - 1, d) : null
}
const when = (ts) => (ts ? new Date(ts) : null)
const stamp = () => new Date().toISOString().slice(0, 10)
const safe = (s) => String(s || '').replace(/[^\p{L}\p{N}._-]+/gu, '-').replace(/-+/g, '-').slice(0, 60)

export function linkLabel(l, controls = []) {
  if (l.requirement_id) return `${short(l.framework)} ${l.requirement_id}`
  if (l.control_id) {
    const c = controls.find((x) => x.id === l.control_id)
    return `${tx('Control')} ${c ? `${c.control_id || ''} ${c.name}`.trim() : ''}`.trim()
  }
  return tx('Audit test')
}

export function expiryText(i) {
  if (!i.valid_until) return null
  const d = daysUntil(i.valid_until)
  if (d < 0) return tx('Expired')
  if (d === 0) return tx('Expires today')
  return `${d} ${tx('days left')}`
}

async function requirementTexts(links) {
  const reqs = links.filter((l) => l.requirement_id)
  if (!reqs.length) return {}
  const { data } = await supabase.from('framework_requirements_v')
    .select('framework, requirement_id, requirement_text')
    .in('requirement_id', [...new Set(reqs.map((l) => l.requirement_id))])
    .in('framework', [...new Set(reqs.map((l) => l.framework))])
  const m = {}
  for (const r of data || []) m[`${r.framework}|${r.requirement_id}`] = r.requirement_text
  return m
}

async function aiFindings(itemIds, enabled) {
  if (!ASK_RISYS_ENABLED || !enabled) return null
  const mod = await import('./evidenceExportAi')
  return mod.loadAiFindings(itemIds)
}

/* ── The rows, shared by Excel and PDF ─────────────────────────────────────── */

function itemRow(i, members) {
  const links = i.links || []
  return {
    ref: i.ref, title: i.title, kind: labelOf(EVIDENCE_KINDS, i.kind),
    review: labelOf(EVIDENCE_REVIEW, i.review_status) + (i.superseded_by ? ` · ${tx('superseded')}` : ''),
    owner: personName(members, i.owner_id) || '', addedBy: personName(members, i.added_by) || '',
    addedAt: i.created_at, validFrom: i.valid_from, validUntil: i.valid_until, expiry: expiryText(i),
    files: (i.files || []).map((f) => f.name).join('\n'), fileCount: (i.files || []).length,
    usedFor: links.filter((l) => l.requirement_id).map((l) => linkLabel(l)).join(', '),
    byRisys: links.filter((l) => l.mapped_by_ai).map((l) => linkLabel(l)).join(', '),
    controls: links.filter((l) => l.control_id).length,
    reviewedBy: personName(members, i.reviewed_by) || '', reviewedAt: i.reviewed_at, reviewNote: i.review_note || '',
    source: i.source_type === 'policy_version' ? tx('Published policy version') : tx('Uploaded'),
  }
}

/* ── Excel ─────────────────────────────────────────────────────────────────────
 * One value per cell, one thing per row — the workbook reads like the screen:
 *   Register / Summary  one row per item (library) · the item's fields (item)
 *   Evidence map        one row per file × requirement: how that file stands
 *                       against that requirement (verdict, conditions, gaps)
 *   Files               one row per file, with what RISYS read as columns
 *   Conditions · Gaps · Issues · Suggestions    one row per entry
 * -------------------------------------------------------------------------- */

const FACT_COLS = [
  ['version', 'Version'], ['document_date', 'Document date'], ['approval_date', 'Approval date'], ['approved_by', 'Approved by'],
  ['owner', 'Owner'], ['next_review_date', 'Next review'], ['period_covered', 'Period covered'], ['organisation', 'Organisation'],
  ['system', 'System'], ['classification', 'Classification'],
]
const isoDay = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? day(v) : v || null)
const reqLabel = (l) => (l.requirement_id ? l.requirement_id : '')
const fwLabel = (l) => (l.requirement_id ? short(l.framework) : l.control_id ? tx('Control') : tx('Audit test'))

function registerSheet(items, members) {
  const rows = items.map((i) => itemRow(i, members))
  return {
    name: tx('Register'), rtl: isRtl(),
    columns: [
      { label: tx('Ref'), width: 11 }, { label: tx('Evidence'), width: 34 }, { label: tx('Type'), width: 14 }, { label: tx('Review'), width: 16 },
      { label: tx('Owner'), width: 18 }, { label: tx('Added by'), width: 18 }, { label: tx('Added'), width: 17 },
      { label: tx('Valid from'), width: 12 }, { label: tx('Valid until'), width: 12 }, { label: tx('Validity'), width: 14 },
      { label: tx('Files'), width: 8 }, { label: tx('Requirements'), width: 13 }, { label: tx('Mapped by RISYS'), width: 15 }, { label: tx('Controls'), width: 9 },
      { label: tx('Reviewed by'), width: 18 }, { label: tx('Reviewed'), width: 17 }, { label: tx('Review note'), width: 30 }, { label: tx('Source'), width: 16 },
    ],
    rows: rows.map((r, k) => {
      const links = items[k].links || []
      return [r.ref, r.title, r.kind, r.review, r.owner, r.addedBy, when(r.addedAt), day(r.validFrom), day(r.validUntil), r.expiry,
        r.fileCount, links.filter((l) => l.requirement_id).length, links.filter((l) => l.mapped_by_ai).length, r.controls,
        r.reviewedBy, when(r.reviewedAt), { v: r.reviewNote, wrap: true }, r.source]
    }),
  }
}

function summarySheet(item, members) {
  const r = itemRow(item, members)
  const links = item.links || []
  const pairs = [
    [tx('Ref'), r.ref], [tx('Evidence'), r.title], [tx('Type'), r.kind], [tx('Review'), r.review], [tx('Owner'), r.owner],
    [tx('Added by'), r.addedBy], [tx('Added'), when(r.addedAt)], [tx('Valid from'), day(r.validFrom)], [tx('Valid until'), day(r.validUntil)],
    [tx('Validity'), r.expiry], [tx('Files'), r.fileCount], [tx('Requirements'), links.filter((l) => l.requirement_id).length],
    [tx('Mapped by RISYS'), links.filter((l) => l.mapped_by_ai).length], [tx('Controls'), r.controls], [tx('Reviewed by'), r.reviewedBy],
    [tx('Reviewed'), when(r.reviewedAt)], [tx('Review note'), { v: r.reviewNote, wrap: true }], [tx('Source'), r.source],
    [tx('Description'), { v: item.description || '', wrap: true }],
  ]
  return { name: tx('Summary'), rtl: isRtl(), columns: [{ label: tx('Field'), width: 20 }, { label: tx('Value'), width: 70 }], rows: pairs }
}

// Which file each link belongs to: RISYS mappings come from one file's suggestion;
// a person's link covers the item, so it appears once per file that was checked
// against it (or once without a file when nothing was checked).
function evidenceMapRows(items, members, reqText, controls, ai) {
  const out = []
  for (const i of items) {
    const files = i.files || []
    const analysisOf = (path) => ai?.analyses.find((a) => a.evidence_id === i.id && a.file_path === path)
    const checksOf = (l) => (ai?.checks || []).filter((c) => c.evidence_id === i.id && c.framework === l.framework && c.requirement_id === l.requirement_id)
    for (const l of i.links || []) {
      const fromFile = l.mapped_by_ai && l.ai_suggestion_id ? ai?.suggestionFile?.[l.ai_suggestion_id] : null
      let paths = fromFile ? [fromFile] : [...new Set(checksOf(l).map((c) => c.file_path))]
      if (!paths.length) paths = [null]
      for (const path of paths) {
        const f = files.find((x) => x.path === path)
        const a = path ? analysisOf(path) : null
        const c = path ? checksOf(l).find((x) => x.file_path === path) : null
        const sug = path ? ai?.suggestionFor?.(i.id, path, l.framework, l.requirement_id) : null
        out.push([i.ref, i.title, f?.name || a?.file_name || '', a?.doc_type || '', a?.title || '', a?.signed || '', a?.is_draft ? tx('Yes') : '',
          a ? a.flags.length : null, fwLabel(l), reqLabel(l) || linkLabel(l, controls), { v: reqText[`${l.framework}|${l.requirement_id}`] || '', wrap: true },
          l.mapped_by_ai ? tx('RISYS') : personName(members, l.linked_by) || '', when(l.linked_at), sug?.strengthLabel || '',
          c?.verdictLabel || (path ? tx('Not checked yet') : ''), c ? c.met : null, c ? c.partly : null, c ? c.total : null,
          c ? (c.missing || []).length : null, { v: c?.summary || '', wrap: true }, c ? when(c.created_at) : null])
      }
    }
    // Files that are not linked to anything yet still get a row.
    for (const f of files) {
      if (out.some((r) => r[0] === i.ref && r[2] === f.name)) continue
      const a = analysisOf(f.path)
      out.push([i.ref, i.title, f.name, a?.doc_type || '', a?.title || '', a?.signed || '', a?.is_draft ? tx('Yes') : '', a ? a.flags.length : null,
        '', '', tx('Not linked to a requirement yet'), '', null, '', '', null, null, null, null, '', null])
    }
  }
  return out
}

function excelSheets(items, members, reqText, controls, ai, single) {
  const rtl = isRtl()
  const refOf = Object.fromEntries(items.map((i) => [i.id, i.ref]))
  const titleOf = Object.fromEntries(items.map((i) => [i.id, i.title]))
  const sheets = [single ? summarySheet(items[0], members) : registerSheet(items, members)]

  sheets.push({
    name: tx('Evidence map'), rtl,
    columns: [
      { label: tx('Ref'), width: 11 }, { label: tx('Evidence'), width: 24 }, { label: tx('File'), width: 36 }, { label: tx('Document type'), width: 13 },
      { label: tx('Document title'), width: 30 }, { label: tx('Signed'), width: 11 }, { label: tx('Draft'), width: 8 }, { label: tx('Issues'), width: 8 },
      { label: tx('Framework'), width: 10 }, { label: tx('Requirement'), width: 13 }, { label: tx('Requirement text'), width: 55 },
      { label: tx('Linked by'), width: 16 }, { label: tx('Linked'), width: 17 }, { label: tx('Match'), width: 12 }, { label: tx('Verdict'), width: 16 },
      { label: tx('Conditions met'), width: 10 }, { label: tx('Partly'), width: 8 }, { label: tx('Conditions'), width: 10 }, { label: tx('Gaps'), width: 7 },
      { label: tx('Summary'), width: 60 }, { label: tx('Checked'), width: 17 },
    ],
    rows: evidenceMapRows(items, members, reqText, controls, ai),
  })

  sheets.push({
    name: tx('Files'), rtl,
    columns: [
      { label: tx('Ref'), width: 11 }, { label: tx('Evidence'), width: 24 }, { label: tx('File'), width: 38 }, { label: tx('Size'), width: 9 },
      ...(ai ? [{ label: tx('Document type'), width: 13 }, { label: tx('Document title'), width: 30 }, { label: tx('Summary'), width: 60 },
        { label: tx('Signed'), width: 11 }, { label: tx('Draft'), width: 8 }, ...FACT_COLS.map(([, l]) => ({ label: tx(l), width: 18 })),
        { label: tx('Issues'), width: 8 }, { label: tx('Read'), width: 17 }] : []),
      { label: 'SHA-256', width: 68 },
    ],
    rows: items.flatMap((i) => (i.files || []).map((f) => {
      const a = ai?.analyses.find((x) => x.evidence_id === i.id && x.file_path === f.path)
      return [i.ref, i.title, f.name, fileSize(f.size),
        ...(ai ? [a?.doc_type || '', a?.title || '', { v: a?.summary || a?.error || (a ? '' : tx('Not read yet')), wrap: true }, a?.signed || '',
          a?.is_draft ? tx('Yes') : '', ...FACT_COLS.map(([k]) => isoDay(a?.factMap?.[k])), a ? a.flags.length : null, a ? when(a.created_at) : null] : []),
        f.sha256 || '']
    })),
  })

  if (ai) {
    sheets.push({
      name: tx('Conditions'), rtl,
      columns: [{ label: tx('Ref'), width: 11 }, { label: tx('File'), width: 32 }, { label: tx('Framework'), width: 10 }, { label: tx('Requirement'), width: 13 },
        { label: tx('Verdict'), width: 16 }, { label: tx('Condition'), width: 60 }, { label: tx('Result'), width: 15 }, { label: tx('Why'), width: 40 },
        { label: tx('Words found in the file'), width: 55 }],
      rows: ai.checks.flatMap((c) => (c.conditions || []).map((k) => [refOf[c.evidence_id], c.file_name, short(c.framework), c.requirement_id, c.verdictLabel,
        { v: k.text || '', wrap: true }, k.statusLabel, { v: k.reason || '', wrap: true }, { v: k.quote || '', wrap: true }])),
    })
    sheets.push({
      name: tx('Gaps'), rtl,
      columns: [{ label: tx('Ref'), width: 11 }, { label: tx('Evidence'), width: 24 }, { label: tx('File'), width: 32 }, { label: tx('Framework'), width: 10 },
        { label: tx('Requirement'), width: 13 }, { label: tx('Verdict'), width: 16 }, { label: tx('To fully meet it, add'), width: 70 }],
      rows: ai.checks.flatMap((c) => (c.missing || []).map((m) => [refOf[c.evidence_id], titleOf[c.evidence_id], c.file_name, short(c.framework),
        c.requirement_id, c.verdictLabel, { v: m, wrap: true }])),
    })
    sheets.push({
      name: tx('Issues'), rtl,
      columns: [{ label: tx('Ref'), width: 11 }, { label: tx('Evidence'), width: 24 }, { label: tx('File'), width: 36 }, { label: tx('Issue'), width: 32 }, { label: tx('Note'), width: 60 }],
      rows: ai.analyses.flatMap((a) => a.flagRows.map((f) => [refOf[a.evidence_id], titleOf[a.evidence_id], a.file_name, f.label, { v: f.note || '', wrap: true }])),
    })
    sheets.push({
      name: tx('Suggestions'), rtl,
      columns: [{ label: tx('Ref'), width: 11 }, { label: tx('File'), width: 34 }, { label: tx('Framework'), width: 10 }, { label: tx('Requirement'), width: 13 },
        { label: tx('Requirement text'), width: 50 }, { label: tx('Match'), width: 12 }, { label: tx('Status'), width: 16 }, { label: tx('Why'), width: 40 },
        { label: tx('Words found in the file'), width: 50 }],
      rows: ai.suggestions.map((s) => {
        const i = items.find((x) => x.id === s.evidence_id)
        const linked = (i?.links || []).some((l) => l.framework === s.framework && l.requirement_id === s.requirement_id)
        return [refOf[s.evidence_id], s.file_name, short(s.framework), s.requirement_id, { v: s.text || '', wrap: true }, s.strengthLabel,
          linked ? tx('Linked') : s.decision === 'dismissed' ? tx('Dismissed') : tx('Not linked'), { v: s.reason || '', wrap: true }, { v: s.quote || '', wrap: true }]
      }),
    })
  }
  return sheets
}

/* ── PDF ───────────────────────────────────────────────────────────────────── */

async function pdfBlob(kind, props) {
  const { renderPdf } = await import('@/lib/reports/generate')
  return renderPdf(() => import('@/lib/reports/EvidencePdf'), kind, props)
}

function metaFor(org, user, title, extra = {}) {
  return {
    title, shortTitle: title, eyebrow: tx('Evidence library'), orgName: org?.name ?? '', audience: tx('Compliance and audit'),
    classification: tx('Confidential — internal use'), generatedBy: user?.name ?? user?.email ?? null, ...extra,
  }
}

/* ── Public ────────────────────────────────────────────────────────────────── */

export async function exportLibrary({ items, members, organization, user, format, filterLabel, aiEnabled }) {
  const reqText = await requirementTexts(items.flatMap((i) => i.links || []))
  const ai = format === 'xlsx' ? await aiFindings(items.map((i) => i.id), aiEnabled) : null
  const name = `RISYS-evidence-register-${safe(organization?.name)}-${stamp()}`
  if (format === 'xlsx') {
    saveBlob(buildXlsx(excelSheets(items, members, reqText, [], ai, false), { title: tx('Evidence register') }), `${name}.xlsx`)
    return
  }
  const rows = items.map((i) => itemRow(i, members))
  const blob = await pdfBlob('register', { rows, meta: metaFor(organization, user, tx('Evidence register'), { periodLabel: filterLabel }) })
  saveBlob(blob, `${name}.pdf`)
}

export async function exportItem({ item, members, organization, user, controls = [], format, aiEnabled }) {
  const reqText = await requirementTexts(item.links || [])
  let ai = await aiFindings([item.id], aiEnabled)
  const name = `RISYS-${safe(item.ref)}-${safe(item.title)}-${stamp()}`
  if (format === 'xlsx') {
    saveBlob(buildXlsx(excelSheets([item], members, reqText, controls, ai, true), { title: `${item.ref} ${item.title}` }), `${name}.xlsx`)
    return
  }
  const row = itemRow(item, members)
  const fileName = (path) => (item.files || []).find((f) => f.path === path)?.name || ''
  const links = (item.links || []).map((l) => {
    // The file a requirement rests on: the file RISYS mapped it from, else the best-checked file.
    const checks = (ai?.checks || []).filter((c) => c.framework === l.framework && c.requirement_id === l.requirement_id)
    const rank = { supports: 3, partly: 2, does_not_support: 1, not_relevant: 0 }
    const best = [...checks].sort((a, b) => (rank[b.verdict] ?? 0) - (rank[a.verdict] ?? 0))[0]
    const from = (l.mapped_by_ai && l.ai_suggestion_id && ai?.suggestionFile?.[l.ai_suggestion_id]) || best?.file_path
    return {
      label: linkLabel(l, controls), text: reqText[`${l.framework}|${l.requirement_id}`] || '',
      by: l.mapped_by_ai ? tx('RISYS') : personName(members, l.linked_by) || '', at: l.linked_at,
      file: from ? fileName(from) : '', verdict: best?.verdictLabel || '', verdictKey: best?.verdict || '',
    }
  })
  // Files in the order they were attached; checks by requirement.
  if (ai) {
    const order = Object.fromEntries((item.files || []).map((f, k) => [f.path, k]))
    ai = { ...ai,
      analyses: [...ai.analyses].sort((a, b) => (order[a.file_path] ?? 99) - (order[b.file_path] ?? 99)),
      checks: [...ai.checks].sort((a, b) => `${a.framework} ${a.requirement_id}`.localeCompare(`${b.framework} ${b.requirement_id}`, undefined, { numeric: true })),
      open: (ai.suggestions || []).filter((s) => s.evidence_id === item.id && !(item.links || []).some((l) => l.framework === s.framework && l.requirement_id === s.requirement_id) && s.decision !== 'dismissed'),
    }
  }
  const blob = await pdfBlob('item', {
    item: { ...row, description: item.description || '', files: item.files || [] }, links, ai,
    meta: metaFor(organization, user, `${item.ref} — ${item.title}`, { eyebrow: tx('Evidence record') }),
  })
  saveBlob(blob, `${name}.pdf`)
}
