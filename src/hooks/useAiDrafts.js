import { useCallback, useEffect, useState } from 'react'
import { supabase } from '@/lib/supabase'
import { callEdgeFunction } from '@/lib/functions'
import { ASK_RISYS_ENABLED } from '@/lib/env'
import { language } from '@/lib/i18n'
import { useAuth } from './useAuth'
import { useAiSettings } from './useAskRisys'

/* ── AI proposals (ai_drafts) ─────────────────────────────────────────────────
 *
 * Policy drafts, translations and risk analyses (TODO AI-5, AI-6, AI-9). The
 * ai-gateway writes the proposal; the person applies it in the normal screens
 * and records the decision with decide_ai_draft(). Nothing here changes a
 * policy or a risk by itself.
 * -------------------------------------------------------------------------- */

export const DRAFT_COLUMNS = 'id, feature, target_type, target_id, content, confidence, confidence_reason, status, ' +
  'decided_by, decided_at, model, processing_region, requested_by, created_at'

/** Whether AI features are on for this workspace. */
export function useAiOn() {
  const { organization } = useAuth()
  return useAiSettings(ASK_RISYS_ENABLED ? organization?.id : null).enabled
}

/** Proposals for one record, newest first. */
export function useAiDrafts(targetType, targetId) {
  const [drafts, setDrafts] = useState([])
  const refetch = useCallback(async () => {
    if (!targetId) return
    const { data } = await supabase.from('ai_drafts').select(DRAFT_COLUMNS)
      .eq('target_type', targetType).eq('target_id', targetId).order('created_at', { ascending: false }).limit(20)
    setDrafts(data || [])
  }, [targetType, targetId])
  useEffect(() => { refetch() }, [refetch])
  return { drafts, refetch }
}

export async function requestDraft(orgId, feature, body) {
  const res = await callEdgeFunction('ai-gateway', {
    feature, org_id: orgId, lang: language() === 'ar' ? 'ar' : 'en', ...body,
  })
  return res.draft
}

export async function decideDraft(id, decision, note) {
  const { error } = await supabase.rpc('decide_ai_draft', { p_draft: id, p_decision: decision, p_note: note || null })
  if (error) throw new Error(error.message)
}

export async function getDraft(id) {
  const { data } = await supabase.from('ai_drafts').select(DRAFT_COLUMNS).eq('id', id).maybeSingle()
  return data
}
