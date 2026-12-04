-- Trigger functions of the background evidence queue are never called directly.
revoke all on function public.evidence_items_queue_ai() from public, anon, authenticated;
revoke all on function public.evidence_links_ai_removed() from public, anon, authenticated;
