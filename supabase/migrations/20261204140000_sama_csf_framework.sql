-- ============================================================================
-- SAMA Cyber Security Framework (CSF 1.0) as an active framework
--
-- Brings SAMA CSF into Compliance the same way as NCA ECC, NCA CCC and SDAIA
-- PDPL. The 402 controls are already in sama_csf (99 main controls, 303
-- sub-controls). Every row is scored: a SAMA sub-control (3.1.1-3a) has no
-- parent row of its own, so nothing rolls up.
--
--  1. organizations.sama_in_scope, set by a workspace admin through
--     set_sama_scope(); every change is written to audit_log. A Member
--     Organization of SAMA (bank, insurer, finance company) turns it on.
--  2. framework_requirements_v and org_frameworks() gain SAMA CSF.
--  3. framework_crosswalk ECC → SAMA (evidence): the ECC controls the
--     Microsoft connectors measure, and the SAMA controls they also evidence.
--  4. Findings: finding_control_refs gains SAMA keys, derived from each
--     finding's ECC keys through the crosswalk, as for CCC and PDPL.
--  5. Signals: every ECC signal also counts for the SAMA controls its ECC
--     control evidences.
-- ============================================================================

-- ── 1. Workspace scope ──────────────────────────────────────────────────────
alter table public.organizations
  add column if not exists sama_in_scope   boolean not null default false,
  add column if not exists sama_updated_at timestamptz,
  add column if not exists sama_updated_by uuid references auth.users(id) on delete set null;

create or replace function public.set_sama_scope(p_org uuid, p_in_scope boolean)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare v_old boolean; v_name text;
begin
  if not is_org_admin(p_org) then
    raise exception 'Only a workspace administrator can change the SAMA CSF scope';
  end if;
  select sama_in_scope into v_old from organizations where id = p_org for update;
  update organizations
     set sama_in_scope = coalesce(p_in_scope, false), sama_updated_at = now(), sama_updated_by = auth.uid()
   where id = p_org;
  select coalesce(full_name, email) into v_name from profiles where id = auth.uid();
  insert into audit_log (org_id, actor_id, actor_name, action, entity_type, entity_id, entity_title, meta, created_at)
  values (p_org, auth.uid(), v_name, 'compliance.sama_scope_changed', 'organization', p_org, 'SAMA CSF scope',
          jsonb_build_object('from', v_old, 'to', coalesce(p_in_scope, false)), now());
  return jsonb_build_object('sama_in_scope', coalesce(p_in_scope, false));
end
$$;

revoke all on function public.set_sama_scope(uuid, boolean) from public, anon;
grant execute on function public.set_sama_scope(uuid, boolean) to authenticated;

-- ── 2. Requirements ─────────────────────────────────────────────────────────
-- A reference table: everyone signed in reads it, nobody writes it through the API.
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'sama_csf_control_id_key' and conrelid = 'public.sama_csf'::regclass) then
    alter table public.sama_csf add constraint sama_csf_control_id_key unique (control_id);
  end if;
end $$;
revoke insert, update, delete, truncate on public.sama_csf from anon, authenticated;

create or replace view public.framework_requirements_v
with (security_invoker = true) as
 SELECT 'NCA ECC'::text AS framework,
    nca_ecc.control_id::text AS requirement_id,
    nca_ecc.control_type::text AS requirement_type,
    nca_ecc.control_text AS requirement_text,
    nca_ecc.domain_id::text AS domain_id,
    nca_ecc.domain_name::text AS domain_name,
    nca_ecc.subdomain_id::text AS subdomain_id,
    nca_ecc.subdomain_name::text AS subdomain_name,
        CASE
            WHEN nca_ecc.control_id::text ~ '^[0-9]+(-[0-9]+){3,}$'::text THEN regexp_replace(nca_ecc.control_id::text, '-[0-9]+$'::text, ''::text)
            ELSE NULL::text
        END AS parent_requirement_id
   FROM nca_ecc
UNION ALL
 SELECT 'NCA CCC'::text,
    nca_ccc.control_id::text, nca_ccc.control_type::text, nca_ccc.control_text,
    nca_ccc.domain_id::text, nca_ccc.domain_name::text, nca_ccc.subdomain_id::text, nca_ccc.subdomain_name::text,
    nca_ccc.parent_control_id::text
   FROM nca_ccc
UNION ALL
 SELECT 'SDAIA PDPL'::text,
    sdaia_pdpl.control_id::text, sdaia_pdpl.control_type, sdaia_pdpl.control_text,
    sdaia_pdpl.domain_id::text, sdaia_pdpl.domain_name, sdaia_pdpl.subdomain_id::text, sdaia_pdpl.subdomain_name,
    sdaia_pdpl.parent_control_id::text
   FROM sdaia_pdpl
UNION ALL
 SELECT 'SAMA CSF'::text,
    sama_csf.control_id::text, sama_csf.control_type::text, sama_csf.control_text,
    sama_csf.domain_id::text, sama_csf.domain_name::text, sama_csf.subdomain_id::text, sama_csf.subdomain_name::text,
    NULL::text
   FROM sama_csf;

-- Mirrors activeFrameworksFor() in src/hooks/useCompliance.js and
-- activeFrameworks() in ai-gateway/suggest.ts; keep the three in step.
create or replace function public.org_frameworks(p_org uuid)
returns text[]
language sql stable security definer set search_path = public
as $$
  select array_remove(array[
           'NCA ECC',
           case when o.ccc_role in ('cst', 'csp', 'both') and o.ccc_level between 1 and 4 then 'NCA CCC' end,
           case when jsonb_typeof(o.pdpl_profile) = 'object' then 'SDAIA PDPL' end,
           case when o.sama_in_scope then 'SAMA CSF' end
         ]::text[], null)
    from organizations o where o.id = p_org
$$;
revoke all on function public.org_frameworks(uuid) from public, anon, authenticated;

-- ── 3. Crosswalk ECC → SAMA ─────────────────────────────────────────────────
insert into public.framework_crosswalk (from_framework, from_requirement_id, to_framework, to_requirement_id, relation, connector_ids, note)
select 'NCA ECC', e, 'SAMA CSF', s, 'evidence', c, note from (values
  ('2-2-2',    '3.3.5-2',    '{m365,defender,sharepoint}'::text[], 'Compliance with the identity and access policy'),
  ('2-2-3-1',  '3.3.5-4e',   '{m365,defender,sharepoint}'::text[], 'Authentication strength on sensitive systems'),
  ('2-2-3-2',  '3.3.5-4e',   '{m365,defender,sharepoint}'::text[], 'Multi-factor authentication for sensitive systems'),
  ('2-2-3-2',  '3.3.5-4f1a', '{m365,defender,sharepoint}'::text[], 'Multi-factor authentication for remote access'),
  ('2-2-3-3',  '3.3.5-4a',   '{m365,defender,sharepoint}'::text[], 'Need-to-know and need-to-have access'),
  ('2-2-3-3',  '3.3.5-4b4',  '{m365,defender,sharepoint}'::text[], 'Access approved on need-to-know'),
  ('2-2-3-4',  '3.3.5-4f1b', '{m365,defender,sharepoint}'::text[], 'Multi-factor authentication for privileged access'),
  ('2-2-3-4',  '3.3.5-4f4a', '{m365,defender,sharepoint}'::text[], 'Privileged accounts limited and monitored'),
  ('2-2-3-5',  '3.3.5-4b6',  '{m365,defender,sharepoint}'::text[], 'Periodic review of access rights'),
  ('2-2-3-5',  '3.3.5-4f2',  '{m365,defender,sharepoint}'::text[], 'Periodic review of privileged accounts'),
  ('2-2-4',    '3.3.5-3',    '{m365,defender,sharepoint}'::text[], 'Identity and access controls measured and evaluated'),
  ('2-12-3-1', '3.3.14-3',   '{m365,defender,sharepoint}'::text[], 'Mandatory security events monitored'),
  ('2-4-2',    '3.3.8-6c',   '{m365,defender,sharepoint}'::text[], 'Mail forwarded outside is unintended data leakage'),
  ('2-4-3-1',  '3.3.8-6f',   '{m365,defender,sharepoint}'::text[], 'Malicious code and phishing protection'),
  ('2-4-3-2',  '3.3.5-4f1a', '{m365,defender,sharepoint}'::text[], 'Multi-factor authentication for webmail (remote access)'),
  ('2-4-3-4',  '3.3.8-6f',   '{m365,defender,sharepoint}'::text[], 'APT protection'),
  ('2-4-3-5',  '3.3.8-6d',   '{m365,defender,sharepoint}'::text[], 'Secure mail protocols (SPF, DKIM, DMARC)'),
  ('2-6-3-1',  '3.3.10-4c',  '{m365,defender,sharepoint}'::text[], 'Business data isolated on personal devices'),
  ('2-6-3-1',  '3.3.10-4e',  '{m365,defender,sharepoint}'::text[], 'Device management and encryption on personal devices'),
  ('2-6-3-2',  '3.3.10-4e',  '{m365,defender,sharepoint}'::text[], 'Device management and access control on personal devices'),
  ('2-7-2',    '3.3.8-6c',   '{m365,defender,sharepoint}'::text[], 'Data protected according to its classification'),
  ('4-2-3-1',  '3.4.3-4d1',  '{m365,defender,sharepoint}'::text[], 'Cloud provider implements and monitors security controls'),
  -- RISYS's own signals (no connector).
  ('1-5-2',    '3.2.1-1',    null, 'Risk management process implemented'),
  ('1-8-1',    '3.2.2-1a',   null, 'Compliance reviewed periodically'),
  ('2-13-2',   '3.3.15-1',   null, 'Incident management process implemented')
  ) as v(e, s, c, note)
where exists (select 1 from nca_ecc where control_id = e) and exists (select 1 from sama_csf where control_id = s)
on conflict on constraint framework_crosswalk_unique do nothing;

-- ── 4. Findings keyed to SAMA ───────────────────────────────────────────────
alter table public.finding_control_refs
  add column if not exists sama_control_id varchar references public.sama_csf(control_id) on update cascade on delete restrict;
alter table public.finding_control_refs
  alter column requirement_id set expression as
    (coalesce(ecc_control_id::text, ccc_control_id::text, sama_control_id::text, (pdpl_part || '-'::text) || pdpl_article::text));
alter table public.finding_control_refs drop constraint if exists finding_control_refs_framework_check;
alter table public.finding_control_refs add constraint finding_control_refs_framework_check
  check (framework = any (array['NCA ECC', 'SDAIA PDPL', 'NCA CCC', 'SAMA CSF']));
alter table public.finding_control_refs drop constraint if exists finding_control_refs_sama_key;
alter table public.finding_control_refs add constraint finding_control_refs_sama_key
  check ((framework = 'SAMA CSF') = (sama_control_id is not null));

create or replace function public.sync_finding_control_refs(p_table text, p_row uuid, p_org uuid, p_finding_id text, p_label text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  r record;
  v_conn text := case p_table when 'm365_findings' then 'm365'
                              when 'defender_findings' then 'defender'
                              when 'sharepoint_findings' then 'sharepoint' end;
begin
  if v_conn is null then raise exception 'Unsupported findings table %', p_table; end if;

  delete from finding_control_refs       where source_table = p_table and finding_row_id = p_row;
  delete from finding_control_ref_issues where source_table = p_table and finding_row_id = p_row;

  for r in select * from parse_control_label(p_label) loop
    if r.framework is null then
      insert into finding_control_ref_issues (org_id, source_table, finding_row_id, finding_id, segment, problem)
      values (p_org, p_table, p_row, p_finding_id, r.segment, 'unparsed')
      on conflict do nothing;
    elsif r.framework = 'NCA ECC' and not exists (select 1 from nca_ecc where control_id = r.requirement_id) then
      insert into finding_control_ref_issues (org_id, source_table, finding_row_id, finding_id, segment, problem)
      values (p_org, p_table, p_row, p_finding_id, r.segment, 'unknown_ecc_control')
      on conflict do nothing;
    else
      insert into finding_control_refs
        (org_id, source_table, finding_row_id, connector_id, framework, ecc_control_id, pdpl_part, pdpl_article, position, is_primary)
      values
        (p_org, p_table, p_row, v_conn, r.framework,
         case when r.framework = 'NCA ECC' then r.requirement_id end,
         r.pdpl_part, r.pdpl_article, r.pos, r.pos = 1)
      on conflict on constraint finding_control_refs_unique do nothing;
    end if;
  end loop;

  -- CCC keys derived from the ECC keys just written. The ECC reference stays
  -- the primary key of the finding; the CCC row says which ECC id it came from.
  insert into finding_control_refs
    (org_id, source_table, finding_row_id, connector_id, framework, ccc_control_id, via_requirement_id, position, is_primary)
  select distinct on (x.to_requirement_id)
         p_org, p_table, p_row, v_conn, 'NCA CCC', x.to_requirement_id, k.ecc_control_id,
         (100 + k.position)::smallint, k.is_primary
    from finding_control_refs k
    join framework_crosswalk x
      on x.relation = 'evidence' and x.from_framework = 'NCA ECC' and x.to_framework = 'NCA CCC'
     and x.from_requirement_id = k.ecc_control_id
     and (x.connector_ids is null or v_conn = any (x.connector_ids))
   where k.source_table = p_table and k.finding_row_id = p_row and k.framework = 'NCA ECC'
   order by x.to_requirement_id, k.is_primary desc, k.position
  on conflict on constraint finding_control_refs_unique do nothing;

  -- PDPL keys derived the same way. A finding whose label already names the
  -- PDPL article keeps that direct key (the insert skips it).
  insert into finding_control_refs
    (org_id, source_table, finding_row_id, connector_id, framework, pdpl_part, pdpl_article, via_requirement_id, position, is_primary)
  select distinct on (x.to_requirement_id)
         p_org, p_table, p_row, v_conn, 'SDAIA PDPL',
         split_part(x.to_requirement_id, '-', 1), split_part(x.to_requirement_id, '-', 2)::int,
         k.ecc_control_id, (200 + k.position)::smallint, false
    from finding_control_refs k
    join framework_crosswalk x
      on x.relation = 'evidence' and x.from_framework = 'NCA ECC' and x.to_framework = 'SDAIA PDPL'
     and x.from_requirement_id = k.ecc_control_id
     and (x.connector_ids is null or v_conn = any (x.connector_ids))
   where k.source_table = p_table and k.finding_row_id = p_row and k.framework = 'NCA ECC'
   order by x.to_requirement_id, k.is_primary desc, k.position
  on conflict on constraint finding_control_refs_unique do nothing;

  -- SAMA keys derived the same way.
  insert into finding_control_refs
    (org_id, source_table, finding_row_id, connector_id, framework, sama_control_id, via_requirement_id, position, is_primary)
  select distinct on (x.to_requirement_id)
         p_org, p_table, p_row, v_conn, 'SAMA CSF', x.to_requirement_id, k.ecc_control_id,
         (300 + k.position)::smallint, k.is_primary
    from finding_control_refs k
    join framework_crosswalk x
      on x.relation = 'evidence' and x.from_framework = 'NCA ECC' and x.to_framework = 'SAMA CSF'
     and x.from_requirement_id = k.ecc_control_id
     and (x.connector_ids is null or v_conn = any (x.connector_ids))
   where k.source_table = p_table and k.finding_row_id = p_row and k.framework = 'NCA ECC'
   order by x.to_requirement_id, k.is_primary desc, k.position
  on conflict on constraint finding_control_refs_unique do nothing;
end
$$;

comment on column public.finding_control_refs.via_requirement_id is
  'For a derived key (NCA CCC, SDAIA PDPL, SAMA CSF): the ECC requirement on the finding that the crosswalk derived it from.';

-- Key the findings already on record.
do $$
declare f record;
begin
  for f in
    select 'm365_findings' t, id, org_id, finding_id, control from m365_findings
    union all select 'defender_findings', id, org_id, finding_id, control from defender_findings
    union all select 'sharepoint_findings', id, org_id, finding_id, control from sharepoint_findings
  loop
    perform sync_finding_control_refs(f.t, f.id, f.org_id, f.finding_id, f.control);
  end loop;
end $$;

-- ── 5. Signals ──────────────────────────────────────────────────────────────
-- Each platform-wide ECC signal also measures the SAMA controls its ECC
-- control evidences.
insert into public.signal_requirement_map (signal_key, framework, requirement_id, weight, note)
select distinct on (m.signal_key, x.to_requirement_id)
       m.signal_key, 'SAMA CSF', x.to_requirement_id, m.weight, 'Via NCA ECC ' || m.requirement_id
  from public.signal_requirement_map m
  join public.framework_crosswalk x
    on x.relation = 'evidence' and x.from_framework = 'NCA ECC' and x.to_framework = 'SAMA CSF'
   and x.from_requirement_id = m.requirement_id
 where m.framework = 'NCA ECC' and m.org_id is null
 order by m.signal_key, x.to_requirement_id, m.weight desc
on conflict do nothing;
