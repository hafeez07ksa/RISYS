import { useState, useEffect, useCallback, useMemo } from 'react'
import { supabase } from '@/lib/supabase'
import { callEdgeFunction } from '@/lib/functions'
import { language } from '@/lib/i18n'
import { fail } from '@/lib/policies'
import { useAuth } from './useAuth'

/* ── Evidence Intelligence ───────────────────────────────────────────────────
 *
 * Phase 1 — read: RISYS reads one file of an evidence item and says what it
 * is, its key facts (each with the exact words it relied on, checked against
 * the file), signature and draft state, and problems a reviewer would care
 * about. Stored in evidence_analyses.
 *
 * Phase 2 — check: for each requirement the item is linked to, RISYS checks
 * the file against that requirement's conditions (NCA expected deliverables /
 * the RISYS evidence guide): met, partly, not met or not shown, with a quote.
 * Stored in evidence_checks. Reviewers agree or disagree per condition through
 * decide_evidence_check(); that is the AI quality measure.
 *
 * Phase 3 — find where it belongs: after reading, RISYS suggests the
 * requirements (in the workspace's frameworks) the file is evidence for, each
 * strong / possible with a reason and a quote. A person links or dismisses
 * each one (decide_evidence_suggestion records it); linking then checks the
 * file against that requirement. Stored in evidence_suggestions.
 *
 * Background (useEvidenceAiJobs.js): every uploaded file is queued by the
 * database and a worker runs read → find → map strong matches → check, so
 * nobody has to click. The actions below are for running a step again.
 *
 * Reads go straight to the tables (RLS: members of the workspace). Asking goes
 * through the ai-gateway edge function, which checks the workspace's AI
 * setting and daily limit, reads as the signed-in person and logs the request.
 * Both are advice: they never change the item, its review or its links. A
 * compliance status changes only when a second person approves a check of an
 * accepted item (approveStatus → approve_evidence_check(), rules in the database).
 * -------------------------------------------------------------------------- */

const ANALYSIS_COLUMNS = 'id, evidence_id, file_path, file_name, status, doc_type, title, summary, summary_lang, doc_language, ' +
  'details, signed, is_draft, topics, quality_flags, extraction_method, pages, extracted_chars, read_partially, ' +
  'error, confidence, requested_by, created_at'

const CHECK_COLUMNS = 'id, evidence_id, analysis_id, file_path, file_name, framework, requirement_id, verdict, summary, ' +
  'summary_lang, conditions, missing, meta, confidence, requested_by, created_at'

const SUGGESTION_COLUMNS = 'id, evidence_id, analysis_id, file_path, file_name, suggestions, meta, confidence, requested_by, created_at'

const lang = () => (language() === 'ar' ? 'ar' : 'en')
const checkKey = (filePath, framework, requirementId) => `${filePath}|${framework}|${requirementId}`

/** Analyses (phase 1) and checks (phase 2) of one evidence item, with actions. */
export function useEvidenceIntelligence(evidenceId) {
  const { organization } = useAuth()
  const [analyses, setAnalyses] = useState([])
  const [checks, setChecks] = useState([])
  const [decisions, setDecisions] = useState([])
  const [suggestions, setSuggestions] = useState([])
  const [sugDecisions, setSugDecisions] = useState([])
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState('')       // 'read:<path>' | 'check:<path>|<fw>|<req>'

  const fetchAll = useCallback(async () => {
    if (!organization?.id || !evidenceId) return
    const [a, c, sg] = await Promise.all([
      supabase.from('evidence_analyses').select(ANALYSIS_COLUMNS)
        .eq('org_id', organization.id).eq('evidence_id', evidenceId).order('created_at', { ascending: false }).limit(50),
      supabase.from('evidence_checks').select(CHECK_COLUMNS)
        .eq('org_id', organization.id).eq('evidence_id', evidenceId).order('created_at', { ascending: false }).limit(100),
      supabase.from('evidence_suggestions').select(SUGGESTION_COLUMNS)
        .eq('org_id', organization.id).eq('evidence_id', evidenceId).order('created_at', { ascending: false }).limit(30),
    ])
    setAnalyses(a.data || [])
    setChecks(c.data || [])
    setSuggestions(sg.data || [])
    const sids = (sg.data || []).map((x) => x.id)
    if (sids.length) {
      const sd = await supabase.from('evidence_suggestion_decisions')
        .select('id, suggestion_id, framework, requirement_id, strength, decision, decided_by, decided_at').in('suggestion_id', sids)
      setSugDecisions(sd.data || [])
    } else setSugDecisions([])
    const ids = (c.data || []).map((x) => x.id)
    if (ids.length) {
      const d = await supabase.from('evidence_check_decisions')
        .select('id, check_id, condition_id, ai_status, decision, note, decided_by, decided_at').in('check_id', ids)
      setDecisions(d.data || [])
    } else setDecisions([])
    setLoading(false)
  }, [organization?.id, evidenceId])

  useEffect(() => { setLoading(true); fetchAll() }, [fetchAll])

  /** Newest analysis per file path. */
  const latestAnalysis = useMemo(() => {
    const m = {}
    for (const r of analyses) if (!m[r.file_path]) m[r.file_path] = r
    return m
  }, [analyses])

  /** Newest check per file + requirement. */
  const latestCheck = useMemo(() => {
    const m = {}
    for (const r of checks) {
      const k = checkKey(r.file_path, r.framework, r.requirement_id)
      if (!m[k]) m[k] = r
    }
    return m
  }, [checks])

  /** Newest suggestion set per file path. */
  const latestSuggestion = useMemo(() => {
    const m = {}
    for (const r of suggestions) if (!m[r.file_path]) m[r.file_path] = r
    return m
  }, [suggestions])

  /** Which file each suggestion set was for (to tell which file RISYS mapped a requirement from). */
  const suggestionFile = useMemo(() => {
    const m = {}
    for (const r of suggestions) m[r.id] = r.file_path
    return m
  }, [suggestions])

  /** Suggestion decisions per suggestion id → { 'framework|requirement': decision }. */
  const suggestionDecisions = useMemo(() => {
    const m = {}
    for (const d of sugDecisions) (m[d.suggestion_id] ||= {})[`${d.framework}|${d.requirement_id}`] = d
    return m
  }, [sugDecisions])

  /** Decisions per check id → { conditionId: decision }. */
  const decisionsByCheck = useMemo(() => {
    const m = {}
    for (const d of decisions) (m[d.check_id] ||= {})[d.condition_id] = d
    return m
  }, [decisions])

  const read = useCallback(async (filePath) => {
    const res = await callEdgeFunction('ai-gateway', {
      feature: 'evidence_analyse', org_id: organization.id, evidence_id: evidenceId, file_path: filePath, lang: lang(),
    })
    if (res?.analysis) setAnalyses((list) => [res.analysis, ...list])
    return res?.analysis
  }, [organization?.id, evidenceId])

  const findMatches = useCallback(async (filePath) => {
    const res = await callEdgeFunction('ai-gateway', {
      feature: 'evidence_suggest', org_id: organization.id, evidence_id: evidenceId, file_path: filePath, lang: lang(),
    })
    if (res?.suggestion) setSuggestions((list) => [res.suggestion, ...list])
    return res?.suggestion
  }, [organization?.id, evidenceId])

  /** Read a file, then (if it could be read) find the requirements it fits. */
  const analyse = useCallback(async (filePath) => {
    setBusy(`read:${filePath}`)
    try {
      const a = await read(filePath)
      if (a?.status === 'done') { setBusy(`suggest:${filePath}`); await findMatches(filePath) }
      return a
    } finally { setBusy('') }
  }, [read, findMatches])

  /** Find matching requirements again (the file is already read). */
  const suggest = useCallback(async (filePath) => {
    setBusy(`suggest:${filePath}`)
    try { return await findMatches(filePath) } finally { setBusy('') }
  }, [findMatches])

  /** Record linked / dismissed (or clear) for one suggested requirement. */
  const decideSuggestion = useCallback(async (suggestionId, framework, requirementId, decision) => {
    const { error } = await supabase.rpc('decide_evidence_suggestion', {
      p_suggestion: suggestionId, p_framework: framework, p_requirement: requirementId, p_decision: decision,
    })
    fail(error)
    const d = await supabase.from('evidence_suggestion_decisions')
      .select('id, suggestion_id, framework, requirement_id, strength, decision, decided_by, decided_at').eq('suggestion_id', suggestionId)
    setSugDecisions((list) => [...list.filter((x) => x.suggestion_id !== suggestionId), ...(d.data || [])])
  }, [])

  /** Check a file against a linked requirement; reads the file first if RISYS has not yet. */
  const check = useCallback(async (filePath, framework, requirementId, opts = {}) => {
    setBusy(`check:${checkKey(filePath, framework, requirementId)}`)
    try {
      const current = latestAnalysis[filePath]
      if (!current && !opts.alreadyRead) {
        const a = await read(filePath)
        if (a?.status !== 'done') return null
      }
      const res = await callEdgeFunction('ai-gateway', {
        feature: 'evidence_check', org_id: organization.id, evidence_id: evidenceId,
        file_path: filePath, framework, requirement_id: requirementId, lang: lang(),
      })
      if (res?.check) setChecks((list) => [res.check, ...list])
      return res?.check
    } finally { setBusy('') }
  }, [organization?.id, evidenceId, latestAnalysis, read])

  const decide = useCallback(async (checkId, conditionId, decision, note) => {
    const { error } = await supabase.rpc('decide_evidence_check', {
      p_check: checkId, p_condition: conditionId, p_decision: decision, p_note: note || null,
    })
    fail(error)
    const d = await supabase.from('evidence_check_decisions')
      .select('id, check_id, condition_id, ai_status, decision, note, decided_by, decided_at').eq('check_id', checkId)
    setDecisions((list) => [...list.filter((x) => x.check_id !== checkId), ...(d.data || [])])
  }, [])

  // A second person sets the requirement's compliance status from a check. Throws, so the
  // inline confirmation can show the database's reason (not accepted, measured failing, …).
  const approveStatus = useCallback(async (checkId) => {
    const { error } = await supabase.rpc('approve_evidence_check', { p_check: checkId })
    fail(error)
  }, [])

  return {
    loading, busy, latestAnalysis, latestCheck, decisionsByCheck, latestSuggestion, suggestionDecisions, suggestionFile,
    analyse, suggest, check, decide, decideSuggestion, approveStatus, setBusy, refetch: fetchAll, checkKey,
  }
}

/** Library evidence linked to one requirement, with the newest AI check per item (requirement page). */
export function useRequirementLibraryEvidence(framework, requirementId) {
  const { organization } = useAuth()
  const [rows, setRows] = useState([])
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    if (!organization?.id || !framework || !requirementId) return
    let alive = true
    ;(async () => {
      const { data: links } = await supabase.from('evidence_links')
        .select('evidence_id, item:evidence_items ( id, ref, title, kind, review_status, superseded_by, valid_until )')
        .eq('org_id', organization.id).eq('framework', framework).eq('requirement_id', requirementId)
      const items = (links || []).map((l) => l.item).filter((i) => i && !i.superseded_by)
      let latest = {}
      if (items.length) {
        const { data: checks } = await supabase.from('evidence_checks')
          .select('id, evidence_id, file_path, file_name, verdict, conditions, created_at')
          .eq('org_id', organization.id).eq('framework', framework).eq('requirement_id', requirementId)
          .in('evidence_id', items.map((i) => i.id)).order('created_at', { ascending: false })
        // Newest check per file, then the file that supports the requirement best.
        const RANK = { supports: 3, partly: 2, does_not_support: 1, not_relevant: 0 }
        const perFile = {}
        for (const c of checks || []) { const k = `${c.evidence_id}|${c.file_path}`; if (!perFile[k]) perFile[k] = c }
        for (const c of Object.values(perFile)) {
          const cur = latest[c.evidence_id]
          if (!cur || (RANK[c.verdict] ?? 0) > (RANK[cur.verdict] ?? 0)) latest[c.evidence_id] = c
        }
      }
      if (alive) { setRows(items.map((i) => ({ ...i, check: latest[i.id] || null }))); setLoading(false) }
    })()
    return () => { alive = false }
  }, [organization?.id, framework, requirementId])

  return { rows, loading }
}
