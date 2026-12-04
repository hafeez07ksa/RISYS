-- ─────────────────────────────────────────────────────────────────────────────
-- AI activity log for the client (TODO AI-4) and one table for AI proposals
-- (used by AI-2 confidence, AI-5 policy drafting, AI-6 translation, AI-9 risk
-- analysis).
--
--   ai_drafts       every new AI proposal: what the model proposed, how sure
--                   RISYS is (confidence), and what a person decided. Written
--                   by ai-gateway (service role); decided only through
--                   decide_ai_draft(). The proposal itself never changes a
--                   record: the person applies it through the normal screens.
--   ai_activity()   the workspace's AI requests for owners, admins and
--                   auditors: who asked, which feature, which model, where it
--                   was processed, tokens, outcome and what a person decided.
--   platform_get_ai_settings()  now also returns where the last request ran.
-- ─────────────────────────────────────────────────────────────────────────────

create table if not exists public.ai_drafts (
  id                 uuid primary key default gen_random_uuid(),
  org_id             uuid not null references public.organizations(id) on delete cascade,
  feature            text not null check (feature in ('policy_draft', 'policy_translate', 'risk_analysis')),
  -- What the proposal is for: a policy, a policy version or a risk.
  target_type        text not null check (target_type in ('policy', 'policy_version', 'risk')),
  target_id          uuid not null,
  content            jsonb not null default '{}'::jsonb check (jsonb_typeof(content) = 'object'),
  -- high: every part rests on a verified source. low: something does not, so a
  -- person must look before anything is used ("needs a person").
  confidence         text not null default 'low' check (confidence in ('high', 'low')),
  confidence_reason  text,
  status             text not null default 'proposed' check (status in ('proposed', 'accepted', 'rejected')),
  decided_by         uuid references auth.users(id) on delete set null,
  decided_at         timestamptz,
  decision_note      text check (decision_note is null or length(decision_note) <= 500),
  request_id         uuid references public.ai_requests(id) on delete set null,
  provider           text,
  model              text,
  processing_region  text,
  requested_by       uuid references auth.users(id) on delete set null,
  created_at         timestamptz not null default now()
);
create index if not exists ai_drafts_target_idx on public.ai_drafts (org_id, target_type, target_id, created_at desc);
create index if not exists ai_drafts_request_idx on public.ai_drafts (request_id);
create index if not exists ai_drafts_queue_idx on public.ai_drafts (org_id, created_at desc) where status = 'proposed' and confidence = 'low';
alter table public.ai_drafts enable row level security;

drop policy if exists ai_drafts_read on public.ai_drafts;
create policy ai_drafts_read on public.ai_drafts
  for select to authenticated using (is_org_member(org_id));
drop policy if exists tenant_active_guard on public.ai_drafts;
create policy tenant_active_guard on public.ai_drafts as restrictive
  for all using ((org_id is null) or is_org_active(org_id)) with check ((org_id is null) or is_org_active(org_id));

revoke all on public.ai_drafts from anon;
revoke insert, update, delete, truncate on public.ai_drafts from authenticated;
grant select on public.ai_drafts to authenticated;
grant all on public.ai_drafts to service_role;

comment on table public.ai_drafts is
  'AI proposals (policy drafts, translations, risk analyses). Advice only; written by ai-gateway, decided through decide_ai_draft().';

-- A person accepts or rejects a proposal. Accepting records the decision only:
-- the caller has already applied the content through the normal screens, where
-- the usual permissions, approvals and tolerance gate apply.
create or replace function public.decide_ai_draft(p_draft uuid, p_decision text, p_note text default null)
returns void
language plpgsql
security definer
set search_path to 'public'
as $$
declare d ai_drafts;
begin
  select * into d from ai_drafts where id = p_draft;
  if not found or not is_org_member(d.org_id) then raise exception 'Proposal not found'; end if;
  if d.requested_by is distinct from auth.uid()
     and coalesce(my_role(d.org_id), '') not in ('owner', 'admin', 'risk_manager', 'compliance_officer') then
    raise exception 'Only the person who asked, or a risk or compliance lead, can decide on this proposal';
  end if;
  if p_decision not in ('accepted', 'rejected') then raise exception 'Decision must be accepted or rejected'; end if;
  if d.status <> 'proposed' then raise exception 'This proposal has already been decided'; end if;
  update ai_drafts set status = p_decision, decided_by = auth.uid(), decided_at = now(),
         decision_note = nullif(left(trim(coalesce(p_note, '')), 500), '')
   where id = p_draft;
end $$;

revoke all on function public.decide_ai_draft(uuid, text, text) from public, anon;
grant execute on function public.decide_ai_draft(uuid, text, text) to authenticated;

-- ── The client's AI activity log ────────────────────────────────────────────
create or replace function public.ai_activity(p_org uuid, p_days integer default 30, p_limit integer default 500)
returns jsonb
language plpgsql
stable security definer
set search_path to 'public'
as $$
begin
  if not is_org_member(p_org) or coalesce(my_role(p_org), '') not in ('owner', 'admin', 'auditor') then
    raise exception 'Only owners, admins and auditors can see the AI activity log';
  end if;
  return coalesce((
    select jsonb_agg(x order by x->>'created_at' desc) from (
      select jsonb_build_object(
        'id', r.id, 'created_at', r.created_at, 'feature', r.feature,
        'user_name', coalesce(nullif(p.full_name, ''), p.email, case when r.user_id is null then 'RISYS (background)' end),
        'provider', r.provider, 'model', r.model, 'processing_region', r.processing_region,
        'status', r.status, 'error', r.error,
        'prompt_tokens', r.prompt_tokens, 'completion_tokens', r.completion_tokens, 'latency_ms', r.latency_ms,
        'decision', case
          when r.feature = 'evidence_check' then (
            select jsonb_build_object(
              'agree', count(*) filter (where d.decision = 'agree'),
              'disagree', count(*) filter (where d.decision = 'disagree'))
              from evidence_checks c join evidence_check_decisions d on d.check_id = c.id
             where c.request_id = r.id)
          when r.feature = 'evidence_suggest' then (
            select jsonb_build_object(
              'linked', (select count(*) from evidence_suggestion_decisions d where d.suggestion_id = s.id and d.decision = 'linked'),
              'dismissed', (select count(*) from evidence_suggestion_decisions d where d.suggestion_id = s.id and d.decision = 'dismissed'),
              'auto_mapped', (select count(*) from evidence_links l where l.ai_suggestion_id = s.id and l.mapped_by_ai))
              from evidence_suggestions s where s.request_id = r.id limit 1)
          else (
            select jsonb_build_object('draft', d.status, 'confidence', d.confidence)
              from ai_drafts d where d.request_id = r.id limit 1)
        end
      ) as x
      from ai_requests r
      left join profiles p on p.id = r.user_id
      where r.org_id = p_org
        and r.created_at > now() - make_interval(days => least(greatest(coalesce(p_days, 30), 1), 365))
      order by r.created_at desc
      limit least(greatest(coalesce(p_limit, 500), 1), 2000)
    ) t
  ), '[]'::jsonb);
end $$;

revoke all on function public.ai_activity(uuid, integer, integer) from public, anon;
grant execute on function public.ai_activity(uuid, integer, integer) to authenticated;

-- ── Console: where the last request was processed ───────────────────────────
create or replace function public.platform_get_ai_settings(p_org uuid)
returns json
language plpgsql
stable security definer
set search_path to 'public'
as $function$
declare s ai_settings;
begin
  if not is_platform_admin() then raise exception 'Platform admin access required'; end if;
  select * into s from ai_settings where org_id = p_org;
  return json_build_object(
    'enabled', coalesce(s.enabled, false),
    'mode', coalesce(s.mode, 'off'),
    'daily_request_limit', coalesce(s.daily_request_limit, 200),
    'updated_at', s.updated_at,
    'updated_by_email', (select email from profiles where id = s.updated_by),
    'requests_today', ai_requests_today(p_org),
    'requests_30d', (select count(*) from ai_requests where org_id = p_org and created_at > now() - interval '30 days' and status in ('ok', 'error')),
    'refused_30d', (select count(*) from ai_requests where org_id = p_org and created_at > now() - interval '30 days' and status in ('refused', 'limited')),
    'people_30d', (select count(distinct user_id) from ai_requests where org_id = p_org and created_at > now() - interval '30 days' and status = 'ok'),
    'last_request_at', (select max(created_at) from ai_requests where org_id = p_org),
    'last_region', (select processing_region from ai_requests where org_id = p_org and model_calls > 0 order by created_at desc limit 1)
  );
end $function$;
