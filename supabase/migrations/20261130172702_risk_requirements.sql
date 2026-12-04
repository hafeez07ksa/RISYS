-- ════════════════════════════════════════════════════════════════════════════
-- Risks linked to requirements in every framework
-- ----------------------------------------------------------------------------
-- risks.framework_ref was one free-text string ("NCA ECC 2-4 (2-4-2, …)"),
-- typed by hand or written by RISYS. It could not be filtered, linked, checked
-- against the workspace's frameworks or shown on a requirement's page.
--
--   • risk_requirements: one row per risk and requirement, any framework in
--     framework_requirements_v. Clients read (only for risks they can see);
--     writes go through set_risk_requirements() and RISYS's own functions.
--   • set_risk_requirements(risk, refs): replaces a risk's requirements in the
--     workspace's active frameworks (others are kept), validates each id,
--     enforces the risk's write rule and logs the change in risk_audit_log.
--   • parse_requirement_refs(text): ids from a free-text reference, kept only
--     when they exist ("NCA ECC 2-4 (2-4-2)", "SDAIA PDPL IR-20", "2-2-3-1").
--   • accept_risk_suggestion: links every framework's requirements;
--     framework_ref stays for references outside the loaded frameworks.
--   • refresh_risk_suggestions: "an existing risk may cover this area" now
--     reads the links (risk_covering_area), with the old text match as fallback.
--   • Backfill: approved suggestions → their framework_refs; every other risk
--     → its framework_ref parsed. framework_ref is cleared where nothing but
--     framework names and requirement ids was in it.
-- ════════════════════════════════════════════════════════════════════════════

create table if not exists public.risk_requirements (
  id             uuid primary key default gen_random_uuid(),
  org_id         uuid not null references public.organizations(id) on delete cascade,
  risk_id        uuid not null references public.risks(id) on delete cascade,
  framework      text not null,
  requirement_id text not null,
  source         text not null default 'manual' check (source in ('manual', 'automated', 'imported')),
  created_by     uuid references auth.users(id) on delete set null,
  created_at     timestamptz not null default now(),
  unique (risk_id, framework, requirement_id)
);
create index if not exists risk_requirements_req_idx on public.risk_requirements (org_id, framework, requirement_id);

alter table public.risk_requirements enable row level security;
-- risks has its own text column risk_id ("RSK-0001"): qualify ours.
create policy risk_requirements_select on public.risk_requirements
  for select to authenticated
  using (is_org_member(org_id) and exists (select 1 from public.risks r where r.id = risk_requirements.risk_id));
create policy tenant_active_guard on public.risk_requirements as restrictive
  for all to authenticated
  using (org_id is null or is_org_active(org_id)) with check (org_id is null or is_org_active(org_id));
revoke all on public.risk_requirements from anon;
revoke insert, update, delete on public.risk_requirements from authenticated;
grant select on public.risk_requirements to authenticated;

comment on table public.risk_requirements is
  'Which framework requirements a risk relates to. Written by set_risk_requirements() and RISYS''s own functions; clients read only.';

-- ── Ids in a free-text reference ────────────────────────────────────────────
create or replace function public.parse_requirement_refs(p_text text)
returns table (framework text, requirement_id text)
language plpgsql stable security definer set search_path = public
as $$
declare
  m     text[];
  cur   text;
  v_fw  text;
  v_id  text;
begin
  if coalesce(trim(p_text), '') = '' then return; end if;
  for m in select regexp_matches(p_text,
      '(NCA ECC|NCA CCC|SDAIA PDPL|PDPL|ECC|CCC)|((?:IR|TR|L)-[0-9]+(?:-[0-9]+)*|[0-9]+(?:-(?:[0-9]+|[TP]))+)', 'g')
  loop
    if m[1] is not null then
      cur := case m[1] when 'ECC' then 'NCA ECC' when 'CCC' then 'NCA CCC' when 'PDPL' then 'SDAIA PDPL' else m[1] end;
    else
      v_id := m[2];
      v_fw := coalesce(cur, case when v_id ~ '^(IR|TR|L)-' then 'SDAIA PDPL' when v_id ~ '-[TP]-' then 'NCA CCC' else 'NCA ECC' end);
      if exists (select 1 from framework_requirements_v v where v.framework = v_fw and v.requirement_id = v_id) then
        framework := v_fw; requirement_id := v_id;
        return next;
      end if;
    end if;
  end loop;
end $$;

-- Whether a free-text reference holds nothing but framework names and ids.
create or replace function public.reference_is_only_ids(p_text text)
returns boolean
language sql immutable set search_path = public
as $$
  select regexp_replace(coalesce(p_text, ''),
           '(NCA ECC|NCA CCC|SDAIA PDPL|PDPL|ECC|CCC|(?:IR|TR|L)-[0-9]+(?:-[0-9]+)*|[0-9]+(?:-(?:[0-9]+|[TP]))*|[[:space:],;()·.–—-]+)', '', 'g') = ''
$$;

revoke all on function public.parse_requirement_refs(text) from public, anon, authenticated;

-- "NCA ECC 2-2-3-1, 2-2-3-3; SDAIA PDPL IR-20" — for logs and exports.
create or replace function public.risk_requirements_label(p_risk uuid)
returns text
language sql stable security definer set search_path = public
as $$
  select string_agg(z.fw || ' ' || z.ids, '; ' order by z.o, z.fw)
    from (select q.framework as fw,
                 case q.framework when 'NCA ECC' then 1 when 'NCA CCC' then 2 when 'SDAIA PDPL' then 3 else 9 end as o,
                 string_agg(q.requirement_id, ', ' order by q.requirement_id) as ids
            from risk_requirements q where q.risk_id = p_risk group by q.framework) z
$$;
revoke all on function public.risk_requirements_label(uuid) from public, anon, authenticated;

-- ── Set a risk's requirements ───────────────────────────────────────────────
create or replace function public.set_risk_requirements(p_risk uuid, p_refs jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  r        risks;
  v_fw     text[];
  v_before text;
  v_after  text;
  v_bad    text;
begin
  select * into r from risks where id = p_risk;
  if r.id is null or not is_org_member(r.org_id) then raise exception 'Risk not found'; end if;
  if not is_org_active(r.org_id) or is_org_readonly(r.org_id) then raise exception 'This workspace is read-only'; end if;
  if not can_write_risk(r.org_id, r.owner_id, r.created_by, r.assigned_to, r.id) then
    raise exception 'You cannot change this risk';
  end if;
  if p_refs is null or jsonb_typeof(p_refs) <> 'array' then raise exception 'refs must be a list'; end if;

  v_fw := coalesce(org_frameworks(r.org_id), array['NCA ECC']);

  -- Every requested requirement must exist in a framework this workspace works against.
  select string_agg(coalesce(x ->> 'framework', '?') || ' ' || coalesce(x ->> 'requirement_id', '?'), ', ') into v_bad
    from jsonb_array_elements(p_refs) x
   where not (x ->> 'framework' = any (v_fw))
      or not framework_requirement_applies(r.org_id, x ->> 'framework', x ->> 'requirement_id')
      or not exists (select 1 from framework_requirements_v v
                      where v.framework = x ->> 'framework' and v.requirement_id = x ->> 'requirement_id');
  if v_bad is not null then
    raise exception 'Not a requirement of this workspace''s frameworks: %', v_bad;
  end if;

  v_before := risk_requirements_label(p_risk);

  -- Requirements of frameworks the workspace no longer works against are kept.
  delete from risk_requirements q
   where q.risk_id = p_risk and q.framework = any (v_fw)
     and not exists (select 1 from jsonb_array_elements(p_refs) x
                      where x ->> 'framework' = q.framework and x ->> 'requirement_id' = q.requirement_id);

  insert into risk_requirements (org_id, risk_id, framework, requirement_id, source, created_by)
  select distinct r.org_id, p_risk, x ->> 'framework', x ->> 'requirement_id', 'manual', auth.uid()
    from jsonb_array_elements(p_refs) x
  on conflict (risk_id, framework, requirement_id) do nothing;

  v_after := risk_requirements_label(p_risk);
  if v_before is distinct from v_after then
    insert into risk_audit_log (org_id, risk_id, action, field_name, old_value, new_value, performed_by)
    values (r.org_id, p_risk, 'field_changed', 'requirements', v_before, v_after, auth.uid());
  end if;

  return coalesce((select jsonb_agg(jsonb_build_object('framework', q.framework, 'requirement_id', q.requirement_id, 'source', q.source)
                                    order by q.framework, q.requirement_id)
                     from risk_requirements q where q.risk_id = p_risk), '[]'::jsonb);
end $$;
revoke all on function public.set_risk_requirements(uuid, jsonb) from public, anon;
grant execute on function public.set_risk_requirements(uuid, jsonb) to authenticated;

-- ── A live risk that may already cover an area ──────────────────────────────
create or replace function public.risk_covering_area(p_org uuid, p_framework text, p_area text)
returns uuid
language sql stable security definer set search_path = public
as $$
  select r.id from risks r
   where r.org_id = p_org and coalesce(r.workflow_state, 'draft') <> 'closed'
     and (exists (select 1 from risk_requirements q
                    join framework_requirements_v v on v.framework = q.framework and v.requirement_id = q.requirement_id
                   where q.risk_id = r.id and q.framework = p_framework and v.subdomain_id = p_area)
          or (r.framework_ref ilike '%' || p_framework || '%'
              and (r.framework_ref ilike '%' || p_area || '-%' or r.framework_ref ilike '% ' || p_area || ' %'
                   or r.framework_ref ilike '% ' || p_area)))
   order by r.created_at desc limit 1
$$;
revoke all on function public.risk_covering_area(uuid, text, text) from public, anon, authenticated;

-- ── Accept: requirements as links ───────────────────────────────────────────
create or replace function public.accept_risk_suggestion(p_id uuid, p_admit boolean default true)
returns uuid
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  s        risk_suggestions;
  v_risk   uuid;
  v_state  text;
  v_conn   text;
  e        jsonb;
begin
  select * into s from risk_suggestions where id = p_id for update;
  if s.id is null then raise exception 'Suggestion not found'; end if;
  if not is_org_member(s.org_id) then raise exception 'Suggestion not found'; end if;
  if not is_org_active(s.org_id) or is_org_readonly(s.org_id) then raise exception 'This workspace is read-only'; end if;
  if s.status <> 'pending' then raise exception 'This suggestion has already been decided'; end if;
  if p_admit and not is_risk_manager_or_admin(s.org_id) then
    raise exception 'Only a risk manager or admin can approve a risk into the register. Add it as a draft instead.';
  end if;
  if not p_admit and my_role(s.org_id) not in ('owner', 'admin', 'risk_manager', 'compliance_officer') then
    raise exception 'You cannot add suggested risks';
  end if;
  if nullif(trim(coalesce(s.title, '')), '') is null then raise exception 'Give the risk a title first'; end if;

  v_state := case when p_admit then 'registered' else 'draft' end;
  v_conn := array_to_string(s.connectors, ', ');

  insert into risks (
    org_id, title, description, category, subcategory, cause, event, impact_statement, risk_statement,
    likelihood, impact, inherent_likelihood, inherent_impact,
    status, workflow_state, owner_id, business_unit, created_by,
    source, source_connector, source_entity_name, source_finding, framework_ref, identified_date,
    approved_at, approved_by)
  values (
    s.org_id, s.title, s.description, s.category, s.subcategory, s.cause, s.event, s.impact_statement,
    -- "Because <cause>, there is a risk that <event>, resulting in <impact>."
    -- The cause without its evidence list, which stays in the cause field.
    format('Because %s, there is a risk that %s, resulting in %s.',
           lower(left(rtrim(split_part(coalesce(s.cause, ''), '. Detected by', 1), '.'), 1))
             || substr(rtrim(split_part(coalesce(s.cause, ''), '. Detected by', 1), '.'), 2),
           lower(left(coalesce(s.event, ''), 1)) || substr(coalesce(s.event, ''), 2),
           lower(left(coalesce(s.impact_statement, ''), 1)) || substr(coalesce(s.impact_statement, ''), 2)),
    coalesce(s.inherent_likelihood, 3), coalesce(s.inherent_impact, 3),
    coalesce(s.inherent_likelihood, 3), coalesce(s.inherent_impact, 3),
    'open', v_state, s.owner_id, s.business_unit, auth.uid(),
    'Automated detection', v_conn, coalesce(s.area_name, s.framework || ' ' || s.area_id),
    format('%s open findings (%s critical), %s failing measurements', s.open_findings, s.critical_findings, s.failing_signals),
    -- The requirements live in risk_requirements (below); this field is
    -- for references outside the loaded frameworks.
    null,
    current_date,
    case when p_admit then now() end, case when p_admit then auth.uid() end)
  returning id into v_risk;

  -- Every requirement the evidence is keyed to, in every framework.
  insert into risk_requirements (org_id, risk_id, framework, requirement_id, source, created_by)
  select s.org_id, v_risk, r ->> 'framework', r ->> 'requirement_id', 'automated', auth.uid()
    from jsonb_array_elements(case when jsonb_array_length(s.framework_refs) > 0 then s.framework_refs
                                   else (select jsonb_agg(jsonb_build_object('framework', s.framework, 'requirement_id', c))
                                           from unnest(s.controls) c) end) r
   where exists (select 1 from framework_requirements_v v
                  where v.framework = r ->> 'framework' and v.requirement_id = r ->> 'requirement_id')
  on conflict (risk_id, framework, requirement_id) do nothing;

  insert into risk_workflow_history (org_id, risk_id, from_state, to_state, action, comment, performed_by)
  values (s.org_id, v_risk, null, v_state, case when p_admit then 'admitted' else 'created' end,
          'Raised automatically by RISYS from connector findings'
            || case when p_admit then '; approved into the register.' else '; added as a draft.' end,
          auth.uid());

  -- The findings behind it count as triaged into this risk (earlier decisions stand).
  for e in select * from jsonb_array_elements(s.evidence) loop
    if e ->> 'kind' = 'finding' then
      insert into finding_triage (org_id, finding_key, connector_id, finding_title, severity, control_ref,
                                  disposition, note, risk_id, decided_by, decided_at)
      values (s.org_id, (e ->> 'connector') || ':' || (e ->> 'ref'), e ->> 'connector', e ->> 'title',
              e ->> 'severity', coalesce(e ->> 'framework', s.framework) || ' ' || (e ->> 'control'), 'created',
              'Linked automatically when the suggested risk was added', v_risk, auth.uid(), now())
      on conflict (org_id, finding_key) do nothing;
    end if;
  end loop;

  -- The evidence at approval is the baseline for the risk's Recommended actions.
  update risk_suggestions set status = 'added', risk_id = v_risk, decided_by = auth.uid(), decided_at = now(),
         evidence_at_approval = evidence
   where id = p_id;

  return v_risk;
end $function$;

-- ── Backfill ────────────────────────────────────────────────────────────────
-- Risks RISYS raised: every framework their suggestion is keyed to.
insert into public.risk_requirements (org_id, risk_id, framework, requirement_id, source, created_by)
select s.org_id, s.risk_id, x ->> 'framework', x ->> 'requirement_id', 'automated', s.decided_by
  from public.risk_suggestions s
  join public.risks r on r.id = s.risk_id
  cross join lateral jsonb_array_elements(s.framework_refs) x
 where exists (select 1 from public.framework_requirements_v v
                where v.framework = x ->> 'framework' and v.requirement_id = x ->> 'requirement_id')
on conflict (risk_id, framework, requirement_id) do nothing;

-- Every risk: the ids in its free-text reference.
insert into public.risk_requirements (org_id, risk_id, framework, requirement_id, source, created_by)
select r.org_id, r.id, p.framework, p.requirement_id,
       case when r.source = 'Automated detection' then 'automated' else 'imported' end, r.created_by
  from public.risks r
  cross join lateral public.parse_requirement_refs(r.framework_ref) p
 where coalesce(r.framework_ref, '') <> ''
on conflict (risk_id, framework, requirement_id) do nothing;

-- The text is now redundant where it held nothing else.
update public.risks set framework_ref = null
 where coalesce(framework_ref, '') <> '' and public.reference_is_only_ids(framework_ref)
   and exists (select 1 from public.risk_requirements q where q.risk_id = risks.id);
