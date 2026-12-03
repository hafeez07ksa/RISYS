-- ============================================================
-- Evidence Intelligence — phase 2: check a file against a control.
--
-- For an evidence item linked to a requirement (NCA ECC, NCA CCC, SDAIA PDPL),
-- the ai-gateway (feature "evidence_check") compares the text RISYS read in
-- phase 1 with that requirement's conditions — NCA's expected deliverables
-- and the RISYS evidence guide — and stores, per condition: met / partly /
-- not met / not shown in this file, a reason and a quote checked against the
-- file. It also stores an overall verdict and what is missing.
--
-- A reviewer may agree or disagree with each condition. Those decisions are
-- the quality measure for the AI (release gate: reviewers reject ≤ 2 % of
-- "met" verdicts) and are recorded with who and when.
--
-- Rules (AI strategy §25):
--   • Advice only: no compliance status, evidence review or link changes.
--   • Checks are written only by the ai-gateway (service role); clients read.
--   • Decisions go through decide_evidence_check() only.
-- ============================================================

create table if not exists public.evidence_checks (
  id                 uuid primary key default gen_random_uuid(),
  org_id             uuid not null references public.organizations(id) on delete cascade,
  evidence_id        uuid not null references public.evidence_items(id) on delete cascade,
  analysis_id        uuid references public.evidence_analyses(id) on delete set null,
  file_path          text not null,
  file_name          text,
  framework          text not null,
  requirement_id     text not null,
  verdict            text not null check (verdict in ('supports', 'partly', 'does_not_support', 'not_relevant')),
  summary            text,
  summary_lang       text check (summary_lang in ('en', 'ar')),
  -- [{ id, text, source, ref, status, reason, quote, verified }]
  conditions         jsonb not null default '[]'::jsonb check (jsonb_typeof(conditions) = 'array'),
  -- ["what is missing", …]
  missing            jsonb not null default '[]'::jsonb check (jsonb_typeof(missing) = 'array'),
  meta               jsonb not null default '{}'::jsonb check (jsonb_typeof(meta) = 'object'),
  request_id         uuid references public.ai_requests(id) on delete set null,
  provider           text,
  model              text,
  processing_region  text,
  requested_by       uuid references auth.users(id) on delete set null,
  created_at         timestamptz not null default now()
);

create index if not exists evidence_checks_item_idx on public.evidence_checks (evidence_id, framework, requirement_id, file_path, created_at desc);
create index if not exists evidence_checks_req_idx on public.evidence_checks (org_id, framework, requirement_id, created_at desc);

create table if not exists public.evidence_check_decisions (
  id            uuid primary key default gen_random_uuid(),
  org_id        uuid not null references public.organizations(id) on delete cascade,
  check_id      uuid not null references public.evidence_checks(id) on delete cascade,
  condition_id  text not null,
  ai_status     text not null,
  decision      text not null check (decision in ('agree', 'disagree')),
  note          text check (note is null or length(note) <= 500),
  decided_by    uuid not null references auth.users(id) on delete restrict,
  decided_at    timestamptz not null default now(),
  constraint evidence_check_decisions_one unique (check_id, condition_id)
);

create index if not exists evidence_check_decisions_org_idx on public.evidence_check_decisions (org_id, decided_at desc);

alter table public.evidence_checks enable row level security;
alter table public.evidence_check_decisions enable row level security;

drop policy if exists evidence_checks_select on public.evidence_checks;
create policy evidence_checks_select on public.evidence_checks
  for select to authenticated using (is_org_member(org_id));
drop policy if exists evidence_check_decisions_select on public.evidence_check_decisions;
create policy evidence_check_decisions_select on public.evidence_check_decisions
  for select to authenticated using (is_org_member(org_id));

do $$
declare t text;
begin
  foreach t in array array['evidence_checks', 'evidence_check_decisions'] loop
    execute format('drop policy if exists tenant_active_guard on public.%I', t);
    execute format('create policy tenant_active_guard on public.%I as restrictive for all to authenticated using (org_id is null or is_org_active(org_id)) with check (org_id is null or is_org_active(org_id))', t);
  end loop;
end $$;

revoke all on public.evidence_checks, public.evidence_check_decisions from anon;
revoke insert, update, delete, truncate on public.evidence_checks, public.evidence_check_decisions from authenticated;
grant select on public.evidence_checks, public.evidence_check_decisions to authenticated;
grant all on public.evidence_checks, public.evidence_check_decisions to service_role;

-- ── Agree / disagree with one condition ─────────────────────────────────────
-- Compliance writers and auditors. p_decision null clears the decision.
create or replace function public.decide_evidence_check(p_check uuid, p_condition text, p_decision text, p_note text)
returns void language plpgsql security definer set search_path = public as $$
declare c evidence_checks; cond jsonb;
begin
  select * into c from evidence_checks where id = p_check;
  if not found or not is_org_member(c.org_id) then raise exception 'Check not found'; end if;
  if not is_org_active(c.org_id) or is_org_readonly(c.org_id) then raise exception 'This workspace is read-only'; end if;
  if not (is_compliance_writer(c.org_id) or my_role(c.org_id) = 'auditor') then
    raise exception 'Only compliance officers, risk managers, admins and auditors review AI checks';
  end if;
  select x into cond from jsonb_array_elements(c.conditions) x where x->>'id' = p_condition;
  if cond is null then raise exception 'Unknown condition %', p_condition; end if;
  if p_decision is null then
    delete from evidence_check_decisions where check_id = p_check and condition_id = p_condition;
    return;
  end if;
  if p_decision not in ('agree', 'disagree') then raise exception 'Decision must be agree or disagree'; end if;
  insert into evidence_check_decisions (org_id, check_id, condition_id, ai_status, decision, note, decided_by)
  values (c.org_id, p_check, p_condition, coalesce(cond->>'status', ''), p_decision, nullif(btrim(left(p_note, 500)), ''), auth.uid())
  on conflict (check_id, condition_id) do update
    set decision = excluded.decision, note = excluded.note, decided_by = excluded.decided_by, decided_at = now();
  perform audit_log_write(c.org_id, 'evidence.ai_check_reviewed', 'evidence', c.evidence_id,
    c.framework || ' ' || c.requirement_id,
    jsonb_build_object('check', p_check, 'condition', p_condition, 'ai_status', cond->>'status', 'decision', p_decision));
end $$;

revoke all on function public.decide_evidence_check(uuid, text, text, text) from public, anon;
grant execute on function public.decide_evidence_check(uuid, text, text, text) to authenticated;

comment on table public.evidence_checks is
  'Evidence Intelligence phase 2: one evidence file checked against one requirement''s conditions. Advice only; written by ai-gateway.';
comment on table public.evidence_check_decisions is
  'Reviewer agree/disagree per AI-checked condition (quality measure). Written only through decide_evidence_check().';
