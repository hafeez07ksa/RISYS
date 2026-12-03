-- ============================================================
-- Evidence Intelligence — phase 3: find where a file belongs.
--
-- After RISYS has read a file (phase 1), the ai-gateway (feature
-- "evidence_suggest") shortlists the requirements the workspace works against
-- (NCA ECC; NCA CCC for its role; SDAIA PDPL articles in scope) by keyword
-- ranking, then asks the model which of that shortlist the file is evidence
-- for. Each suggestion carries a strength (strong / possible), a reason and a
-- quote checked against the file. Nothing is linked automatically: a person
-- clicks Link (an ordinary evidence_links insert, under its own RLS) or
-- dismisses the suggestion. Both are recorded here — the measure of how good
-- the suggestions are.
--
-- Rules (AI strategy §25):
--   • Suggestions are written only by the ai-gateway (service role).
--   • Decisions go through decide_evidence_suggestion() only. "linked" is
--     accepted only when the link really exists.
--   • Advice only: no status, review or link is changed by this table.
-- ============================================================

create table if not exists public.evidence_suggestions (
  id                 uuid primary key default gen_random_uuid(),
  org_id             uuid not null references public.organizations(id) on delete cascade,
  evidence_id        uuid not null references public.evidence_items(id) on delete cascade,
  analysis_id        uuid references public.evidence_analyses(id) on delete set null,
  file_path          text not null,
  file_name          text,
  -- [{ framework, requirement_id, strength, reason, quote, verified, rank }]
  suggestions        jsonb not null default '[]'::jsonb check (jsonb_typeof(suggestions) = 'array'),
  -- shortlist sent to the model, frameworks in scope, dropped answers — for tuning
  meta               jsonb not null default '{}'::jsonb check (jsonb_typeof(meta) = 'object'),
  summary_lang       text check (summary_lang in ('en', 'ar')),
  request_id         uuid references public.ai_requests(id) on delete set null,
  provider           text,
  model              text,
  processing_region  text,
  requested_by       uuid references auth.users(id) on delete set null,
  created_at         timestamptz not null default now()
);

create index if not exists evidence_suggestions_item_idx on public.evidence_suggestions (evidence_id, file_path, created_at desc);

create table if not exists public.evidence_suggestion_decisions (
  id              uuid primary key default gen_random_uuid(),
  org_id          uuid not null references public.organizations(id) on delete cascade,
  suggestion_id   uuid not null references public.evidence_suggestions(id) on delete cascade,
  framework       text not null,
  requirement_id  text not null,
  strength        text,
  decision        text not null check (decision in ('linked', 'dismissed')),
  decided_by      uuid not null references auth.users(id) on delete restrict,
  decided_at      timestamptz not null default now(),
  constraint evidence_suggestion_decisions_one unique (suggestion_id, framework, requirement_id)
);

create index if not exists evidence_suggestion_decisions_org_idx on public.evidence_suggestion_decisions (org_id, decided_at desc);

alter table public.evidence_suggestions enable row level security;
alter table public.evidence_suggestion_decisions enable row level security;

drop policy if exists evidence_suggestions_select on public.evidence_suggestions;
create policy evidence_suggestions_select on public.evidence_suggestions
  for select to authenticated using (is_org_member(org_id));
drop policy if exists evidence_suggestion_decisions_select on public.evidence_suggestion_decisions;
create policy evidence_suggestion_decisions_select on public.evidence_suggestion_decisions
  for select to authenticated using (is_org_member(org_id));

do $$
declare t text;
begin
  foreach t in array array['evidence_suggestions', 'evidence_suggestion_decisions'] loop
    execute format('drop policy if exists tenant_active_guard on public.%I', t);
    execute format('create policy tenant_active_guard on public.%I as restrictive for all to authenticated using (org_id is null or is_org_active(org_id)) with check (org_id is null or is_org_active(org_id))', t);
  end loop;
end $$;

revoke all on public.evidence_suggestions, public.evidence_suggestion_decisions from anon;
revoke insert, update, delete, truncate on public.evidence_suggestions, public.evidence_suggestion_decisions from authenticated;
grant select on public.evidence_suggestions, public.evidence_suggestion_decisions to authenticated;
grant all on public.evidence_suggestions, public.evidence_suggestion_decisions to service_role;

-- ── Record what a person did with one suggestion ────────────────────────────
-- Same people who may link this item (compliance writers, or whoever added it).
-- 'linked' only when the evidence_links row exists; null clears a decision.
create or replace function public.decide_evidence_suggestion(p_suggestion uuid, p_framework text, p_requirement text, p_decision text)
returns void language plpgsql security definer set search_path = public as $$
declare s evidence_suggestions; item evidence_items; sug jsonb;
begin
  select * into s from evidence_suggestions where id = p_suggestion;
  if not found or not is_org_member(s.org_id) then raise exception 'Suggestion not found'; end if;
  if not is_org_active(s.org_id) or is_org_readonly(s.org_id) then raise exception 'This workspace is read-only'; end if;
  select * into item from evidence_items where id = s.evidence_id;
  if not (is_compliance_writer(s.org_id) or item.added_by = auth.uid()) then
    raise exception 'Only compliance officers, risk managers, admins or the person who added this evidence can do this';
  end if;
  select x into sug from jsonb_array_elements(s.suggestions) x
   where x->>'framework' = p_framework and x->>'requirement_id' = p_requirement;
  if sug is null then raise exception 'That requirement was not suggested'; end if;
  if p_decision is null then
    delete from evidence_suggestion_decisions
     where suggestion_id = p_suggestion and framework = p_framework and requirement_id = p_requirement;
    return;
  end if;
  if p_decision not in ('linked', 'dismissed') then raise exception 'Decision must be linked or dismissed'; end if;
  if p_decision = 'linked' and not exists (
    select 1 from evidence_links l where l.evidence_id = s.evidence_id and l.framework = p_framework and l.requirement_id = p_requirement
  ) then raise exception 'Link the requirement first'; end if;
  insert into evidence_suggestion_decisions (org_id, suggestion_id, framework, requirement_id, strength, decision, decided_by)
  values (s.org_id, p_suggestion, p_framework, p_requirement, sug->>'strength', p_decision, auth.uid())
  on conflict (suggestion_id, framework, requirement_id) do update
    set decision = excluded.decision, decided_by = excluded.decided_by, decided_at = now();
end $$;

revoke all on function public.decide_evidence_suggestion(uuid, text, text, text) from public, anon;
grant execute on function public.decide_evidence_suggestion(uuid, text, text, text) to authenticated;

comment on table public.evidence_suggestions is
  'Evidence Intelligence phase 3: requirements RISYS suggests one evidence file is evidence for. Advice only; written by ai-gateway.';
comment on table public.evidence_suggestion_decisions is
  'What a person did with each suggestion (linked / dismissed). Written only through decide_evidence_suggestion().';
