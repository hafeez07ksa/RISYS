import { useCallback, useEffect, useState } from 'react'
import { supabase } from '@/lib/supabase'

/* ── A risk's framework requirements ──────────────────────────────────────────
 * risk_requirements holds one row per risk and requirement, in any framework.
 * Clients read it; set_risk_requirements() writes it (it validates each id
 * against the workspace's frameworks, applies the risk's write rule and logs
 * the change). Requirements of a framework the workspace no longer works
 * against are kept by the database and shown here as they are.
 * -------------------------------------------------------------------------- */

export async function saveRiskRequirements(riskId, refs) {
  const clean = (refs || []).map(r => ({ framework: r.framework, requirement_id: r.requirement_id }))
  const { data, error } = await supabase.rpc('set_risk_requirements', { p_risk: riskId, p_refs: clean })
  if (error) throw error
  return data || []
}

export function useRiskRequirements(riskId) {
  const [refs, setRefs] = useState([])
  const [loading, setLoading] = useState(!!riskId)

  const fetchRefs = useCallback(async () => {
    if (!riskId) { setRefs([]); setLoading(false); return }
    setLoading(true)
    const { data } = await supabase.from('risk_requirements')
      .select('framework, requirement_id, source, created_at')
      .eq('risk_id', riskId)
    setRefs(data || [])
    setLoading(false)
  }, [riskId])

  useEffect(() => { fetchRefs() }, [fetchRefs])

  const save = async (next) => {
    const saved = await saveRiskRequirements(riskId, next)
    setRefs(saved)
    return saved
  }

  return { refs, loading, save, refetch: fetchRefs }
}

/** Risks linked to a requirement (or any of its subcontrols), for its compliance page. */
export function useRequirementRisks(framework, requirementId) {
  const [risks, setRisks] = useState([])
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    let live = true
    if (!framework || !requirementId) { setRisks([]); setLoading(false); return }
    setLoading(true)
    supabase.from('risk_requirements')
      .select('requirement_id, risk:risks(id, risk_id, title, workflow_state, status, inherent_likelihood, inherent_impact, residual_likelihood, residual_impact)')
      .eq('framework', framework)
      .or(`requirement_id.eq.${requirementId},requirement_id.like.${requirementId}-*`)
      .then(({ data }) => {
        if (!live) return
        const byRisk = new Map()
        for (const row of data || []) {
          if (!row.risk) continue // not visible to this person
          const cur = byRisk.get(row.risk.id) || { ...row.risk, via: [] }
          cur.via.push(row.requirement_id)
          byRisk.set(row.risk.id, cur)
        }
        setRisks([...byRisk.values()].sort((a, b) => String(a.risk_id).localeCompare(String(b.risk_id))))
        setLoading(false)
      })
    return () => { live = false }
  }, [framework, requirementId])

  return { risks, loading }
}
