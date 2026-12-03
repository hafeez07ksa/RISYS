/* What RISYS read in evidence files, for exports. Loaded only when AI is
 * compiled in (VITE_ASK_RISYS) and on for the workspace: the latest reading of
 * each file and the latest check of each file against each requirement.
 * Clients can only read these tables for their own workspace (RLS). */
import { supabase } from '@/lib/supabase'
import { tx } from '@/lib/i18n'

const FACTS = [
  ['version', 'Version'], ['document_date', 'Document date'], ['approval_date', 'Approval date'],
  ['approved_by', 'Approved by'], ['owner', 'Owner'], ['next_review_date', 'Next review'],
  ['period_covered', 'Period covered'], ['organisation', 'Organisation'], ['system', 'System'], ['classification', 'Classification'],
]
const FLAGS = {
  draft: 'Marked as a draft', unsigned: 'No signature or sign-off', no_date: 'No date',
  no_approval: 'No approver named', review_overdue: 'Review date has passed',
  other_organisation: 'Names another organisation', incomplete: 'Parts missing or cut off',
  not_evidence: 'Does not look like evidence', low_quality_image: 'Hard to read', cropped: 'Cropped',
  unreadable_parts: 'Some parts could not be read',
}
const SIGNED = { yes: 'Signed', no: 'Not signed', unclear: 'Signature unclear' }
const VERDICT = { supports: 'Supports', partly: 'Partly supports', does_not_support: 'Does not support', not_relevant: 'Not relevant' }
const STRENGTH = { strong: 'Strong match', possible: 'Possible match' }
const STATUS = { met: 'Met', partly: 'Partly met', not_met: 'Not met', not_shown: 'Not in this file' }

export async function loadAiFindings(itemIds) {
  if (!itemIds.length) return { analyses: [], checks: [], suggestions: [], suggestionFile: {}, suggestionFor: () => null }
  const [a, c, s] = await Promise.all([
    supabase.from('evidence_analyses')
      .select('id, evidence_id, file_path, file_name, status, doc_type, title, summary, signed, is_draft, quality_flags, details, error, created_at')
      .in('evidence_id', itemIds).order('created_at', { ascending: false }).limit(2000),
    supabase.from('evidence_checks')
      .select('id, evidence_id, file_path, file_name, framework, requirement_id, verdict, summary, conditions, missing, created_at')
      .in('evidence_id', itemIds).order('created_at', { ascending: false }).limit(4000),
    supabase.from('evidence_suggestions')
      .select('id, evidence_id, file_path, file_name, suggestions, created_at, decisions:evidence_suggestion_decisions ( framework, requirement_id, decision )')
      .in('evidence_id', itemIds).order('created_at', { ascending: false }).limit(2000),
  ])
  const seenA = new Set()
  const analyses = []
  for (const r of a.data || []) {
    const k = `${r.evidence_id}|${r.file_path}`
    if (seenA.has(k)) continue
    seenA.add(k)
    const facts = FACTS.filter(([f]) => r.details?.[f]?.value).map(([f, label]) => `${tx(label)}: ${r.details[f].value}`)
    const flagRows = (Array.isArray(r.quality_flags) ? r.quality_flags : []).map((x) => ({ label: tx(FLAGS[x.code] || x.code), note: x.note || '' }))
    const flags = flagRows.map((x) => `${x.label}${x.note ? ` — ${x.note}` : ''}`)
    const factMap = Object.fromEntries(FACTS.filter(([f]) => r.details?.[f]?.value).map(([f]) => [f, r.details[f].value]))
    analyses.push({
      ...r, doc_type: r.doc_type ? tx(r.doc_type.charAt(0).toUpperCase() + r.doc_type.slice(1)) : '',
      signed: r.signed ? tx(SIGNED[r.signed] || r.signed) : '', facts, flags, flagRows, factMap,
      factsText: facts.join('\n'), flagsText: flags.join('\n'),
      error: r.status === 'unreadable' ? tx('RISYS could not read this file.') : r.error,
    })
  }
  const seenC = new Set()
  const checks = []
  for (const r of c.data || []) {
    const k = `${r.evidence_id}|${r.file_path}|${r.framework}|${r.requirement_id}`
    if (seenC.has(k)) continue
    seenC.add(k)
    const conditions = (Array.isArray(r.conditions) ? r.conditions : []).map((x) => ({ ...x, statusLabel: tx(STATUS[x.status] || x.status) }))
    checks.push({
      ...r, conditions, verdictLabel: tx(VERDICT[r.verdict] || r.verdict),
      met: conditions.filter((x) => x.status === 'met').length,
      partly: conditions.filter((x) => x.status === 'partly').length,
      total: conditions.length,
    })
  }
  // Suggestions: every set says which file RISYS mapped a requirement from; the
  // newest set per file is the current list of matches.
  const suggestionFile = {}
  const latest = {}
  for (const r of s.data || []) {
    suggestionFile[r.id] = r.file_path
    const k = `${r.evidence_id}|${r.file_path}`
    if (!latest[k]) latest[k] = r
  }
  const suggestions = []
  for (const r of Object.values(latest)) {
    for (const x of Array.isArray(r.suggestions) ? r.suggestions : []) {
      const d = (r.decisions || []).find((y) => y.framework === x.framework && y.requirement_id === x.requirement_id)
      suggestions.push({ evidence_id: r.evidence_id, file_path: r.file_path, file_name: r.file_name, framework: x.framework, requirement_id: x.requirement_id,
        text: x.text, strength: x.strength, strengthLabel: tx(STRENGTH[x.strength] || x.strength || ''), reason: x.reason, quote: x.quote, decision: d?.decision || null })
    }
  }
  const suggestionFor = (itemId, path, framework, requirementId) =>
    suggestions.find((x) => x.evidence_id === itemId && x.file_path === path && x.framework === framework && x.requirement_id === requirementId) || null
  return { analyses, checks, suggestions, suggestionFile, suggestionFor }
}
