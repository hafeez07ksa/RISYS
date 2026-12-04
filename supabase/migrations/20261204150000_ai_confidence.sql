-- ─────────────────────────────────────────────────────────────────────────────
-- Confidence routing (TODO AI-2)
--
-- Every AI result carries a confidence level, worked out from how much of it
-- rests on a quote RISYS found in the source:
--
--   evidence_analyses    high: no fact was dropped for an unverified quote.
--   evidence_checks      high: the model answered every condition and no
--                        claim was downgraded for an unverified quote.
--   evidence_suggestions high: every suggested requirement has a verified quote.
--   ai_drafts            set by ai-gateway (drafts.ts) when it is written.
--
-- Generated columns: computed in one place, for old rows as well as new.
--
-- Routing: low confidence goes to a "needs a person" queue (ai_needs_person)
-- and is never mapped automatically (ai-gateway/worker.ts reads
-- evidence_suggestions.confidence). High confidence keeps today's behaviour.
-- ─────────────────────────────────────────────────────────────────────────────

alter table public.evidence_analyses
  add column if not exists confidence text generated always as (
    case when status <> 'done' then null
         when coalesce((details -> '_meta' ->> 'dropped_unverified')::int, 0) = 0 then 'high'
         else 'low' end) stored;

alter table public.evidence_checks
  add column if not exists confidence text generated always as (
    case when jsonb_array_length(conditions) = 0 then 'low'
         when coalesce(jsonb_array_length(meta -> 'downgraded'), 0) = 0
          and coalesce((meta ->> 'answered')::int, 0) >= jsonb_array_length(conditions) then 'high'
         else 'low' end) stored;

alter table public.evidence_suggestions
  add column if not exists confidence text generated always as (
    case when jsonb_array_length(suggestions) = 0 then null
         when jsonb_path_exists(suggestions, '$[*] ? (@.verified != true)') then 'low'
         else 'high' end) stored;

-- ── The "needs a person" queue ──────────────────────────────────────────────
-- Low-confidence AI results nobody has decided on yet. security_invoker: each
-- person sees only what RLS lets them see of the underlying tables.
create or replace view public.ai_needs_person
with (security_invoker = true) as
  select c.org_id, 'evidence_check'::text as kind, c.id, c.evidence_id as subject_id,
         c.framework || ' ' || c.requirement_id as label, coalesce(c.file_name, c.file_path) as detail,
         'Some conditions could not be shown with a quote from the file'::text as reason,
         c.created_at, '/app/evidence/' || c.evidence_id as link, c.requested_by
    from evidence_checks c
   where c.confidence = 'low'
     and not exists (select 1 from evidence_check_decisions d where d.check_id = c.id)
     -- only the latest check of this file against this requirement
     and not exists (select 1 from evidence_checks n where n.evidence_id = c.evidence_id and n.file_path = c.file_path
                       and n.framework = c.framework and n.requirement_id = c.requirement_id and n.created_at > c.created_at)
  union all
  select s.org_id, 'evidence_suggest', s.id, s.evidence_id,
         'Suggested requirements', coalesce(s.file_name, s.file_path),
         'A suggested requirement has no quote from the file',
         s.created_at, '/app/evidence/' || s.evidence_id, s.requested_by
    from evidence_suggestions s
   where s.confidence = 'low'
     and not exists (select 1 from evidence_suggestion_decisions d where d.suggestion_id = s.id)
     and not exists (select 1 from evidence_suggestions n where n.evidence_id = s.evidence_id and n.file_path = s.file_path and n.created_at > s.created_at)
  union all
  select d.org_id, d.feature, d.id, d.target_id,
         case d.feature when 'policy_draft' then 'Policy draft' when 'policy_translate' then 'Policy translation' else 'Risk analysis' end,
         coalesce(p.ref || ' ' || p.title, r.risk_id || ' ' || r.title),
         coalesce(d.confidence_reason, 'Not every part rests on a verified source'),
         d.created_at,
         case when d.target_type = 'risk' then '/app/risks/' || d.target_id
              else '/app/policies/' || coalesce(v.policy_id::text, '') || '?tab=text' end,
         d.requested_by
    from ai_drafts d
    left join policy_versions v on d.target_type = 'policy_version' and v.id = d.target_id
    left join policies p on p.id = v.policy_id
    left join risks r on d.target_type = 'risk' and r.id = d.target_id
   where d.confidence = 'low' and d.status = 'proposed';

grant select on public.ai_needs_person to authenticated;
revoke all on public.ai_needs_person from anon;

comment on view public.ai_needs_person is
  'Low-confidence AI results nobody has decided on (TODO AI-2). Never auto-applied; a person looks first.';
