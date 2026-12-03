-- ════════════════════════════════════════════════════════════════════════════
-- refresh_risk_suggestions: "an existing risk may cover this area" reads the
-- risk_requirements links (risk_covering_area), with the old free-text match
-- as fallback. Applied right after 20261130172702_risk_requirements.
-- ════════════════════════════════════════════════════════════════════════════

create or replace function public.refresh_risk_suggestions(p_org uuid)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  a        record;
  t        record;
  s        record;
  v_new    int := 0;
  v_upd    int := 0;
  v_ret    int := 0;
  v_l      int;
  v_cause  text;
  v_desc   text;
  v_title  text;
  v_dup    uuid;
  v_conn   text;
  v_ev     jsonb;
  v_fw     text[];
  v_mapped text;
  v_refs   jsonb;
begin
  if p_org is null then raise exception 'org_id is required'; end if;
  v_fw := coalesce(org_frameworks(p_org), array['NCA ECC']);

  -- Evidence, held in a variable rather than a temp table: a temp table
  -- inside a function breaks on pooled connections after its first use.
  with fw as (
    select f, ord from unnest(v_fw) with ordinality as u(f, ord)
  ),
  req as (  -- area of every requirement
    select framework, requirement_id, subdomain_id from framework_requirements_v
  ),
  -- Every key of every finding, in the active frameworks.
  fkeys as (
    select k.source_table, k.finding_row_id, k.connector_id, k.framework, k.requirement_id,
           fw.ord, k.is_primary, k.position, r.subdomain_id as area
      from finding_control_refs k
      join fw on fw.f = k.framework
      left join req r on r.framework = k.framework and r.requirement_id = k.requirement_id
     where k.org_id = p_org and k.requirement_id is not null
       and framework_requirement_applies(p_org, k.framework, k.requirement_id)
  ),
  findings as (
    select 'm365_findings'::text src, id, finding_id, title, severity, status, first_seen_at, created_at, recommendation, source_url from m365_findings where org_id = p_org
    union all select 'defender_findings', id, finding_id, title, severity, status, first_seen_at, created_at, recommendation, source_url from defender_findings where org_id = p_org
    union all select 'sharepoint_findings', id, finding_id, title, severity, status, first_seen_at, created_at, recommendation, source_url from sharepoint_findings where org_id = p_org
  ),
  -- One row per open critical/warning finding, under its anchor key.
  fitems as (
    select distinct on (k.source_table, k.finding_row_id)
           k.framework, coalesce(k.area, split_part(k.requirement_id, '-', 1) || '-' || split_part(k.requirement_id, '-', 2)) as area,
           k.requirement_id as ctrl, 'finding' as kind, k.connector_id as connector, f.finding_id as ref,
           f.title, f.severity, coalesce(f.first_seen_at, f.created_at) as seen,
           nullif(f.recommendation, '') as recommendation, nullif(f.source_url, '') as url,
           (select jsonb_agg(distinct jsonb_build_object('framework', k2.framework, 'requirement_id', k2.requirement_id))
              from fkeys k2 where k2.source_table = k.source_table and k2.finding_row_id = k.finding_row_id) as refs,
           k.ord
      from fkeys k
      join findings f on f.src = k.source_table and f.id = k.finding_row_id
     where f.status = 'open' and f.severity in ('critical', 'warning')
     order by k.source_table, k.finding_row_id, k.ord, k.is_primary desc, k.position
  ),
  -- Failing or partial measurements from connected systems (not RISYS's own
  -- governance checks), with every requirement they are mapped to.
  skeys as (
    select r.signal_key, m.framework, m.requirement_id, fw.ord, rq.subdomain_id as area,
           c.connector_id, c.name, c.description, r.summary, r.status, r.computed_at
      from org_signal_results r
      join compliance_signals c on c.signal_key = r.signal_key and c.is_active and c.method <> 'internal'
      join signal_requirement_map m on m.signal_key = r.signal_key and (m.org_id is null or m.org_id = p_org)
      join fw on fw.f = m.framework
      left join req rq on rq.framework = m.framework and rq.requirement_id = m.requirement_id
     where r.org_id = p_org and r.status in ('fail', 'partial')
       and framework_requirement_applies(p_org, m.framework, m.requirement_id)
  ),
  -- One row per measurement and requirement of its anchor framework.
  sitems as (
    select distinct on (sk.signal_key, sk.requirement_id)
           sk.framework, coalesce(sk.area, split_part(sk.requirement_id, '-', 1) || '-' || split_part(sk.requirement_id, '-', 2)) as area,
           sk.requirement_id as ctrl, 'signal' as kind, sk.connector_id as connector, sk.signal_key as ref,
           sk.name || coalesce(' — ' || sk.summary, '') as title,
           case sk.status when 'fail' then 'critical' else 'warning' end as severity,
           sk.computed_at as seen,
           -- What passing looks like, as the action for a failing measurement.
           'Target: ' || coalesce(sk.description, sk.name) as recommendation, null::text as url,
           (select jsonb_agg(distinct jsonb_build_object('framework', s2.framework, 'requirement_id', s2.requirement_id))
              from skeys s2 where s2.signal_key = sk.signal_key) as refs,
           sk.ord
      from skeys sk
     where sk.ord = (select min(s3.ord) from skeys s3 where s3.signal_key = sk.signal_key)
     order by sk.signal_key, sk.requirement_id
  )
  select coalesce(jsonb_agg(to_jsonb(x)), '[]') into v_ev
    from (select * from fitems union all select * from sitems) x;

  -- One suggestion per anchor framework and area with evidence.
  for a in
    select e.framework, e.area, min(e.ord) as ord,
           (select subdomain_name from framework_requirements_v n
             where n.framework = e.framework and n.subdomain_id = e.area limit 1) as area_name,
           array_agg(distinct e.ctrl order by e.ctrl) as controls,
           array_agg(distinct e.connector order by e.connector) as connectors,
           count(*) filter (where e.kind = 'finding') as n_find,
           count(*) filter (where e.kind = 'finding' and e.severity = 'critical') as n_crit,
           count(*) filter (where e.kind = 'signal') as n_sig,
           max(e.seen) filter (where e.kind = 'finding') as newest_finding,
           jsonb_agg(jsonb_build_object(
             'kind', e.kind, 'connector', e.connector, 'ref', e.ref, 'title', e.title,
             'severity', e.severity, 'framework', e.framework, 'control', e.ctrl, 'refs', coalesce(e.refs, '[]'::jsonb),
             'seen', e.seen, 'recommendation', e.recommendation, 'url', e.url)
             order by case e.severity when 'critical' then 0 else 1 end, e.kind, e.seen desc) as evidence,
           (array_agg(e.title order by case e.severity when 'critical' then 0 else 1 end, e.seen desc))[1:3] as top_titles,
           jsonb_agg(coalesce(e.refs, '[]'::jsonb)) as refs_raw
      from jsonb_to_recordset(v_ev) as e(framework text, area text, ctrl text, kind text, connector text, ref text,
                                         title text, severity text, seen timestamptz,
                                         recommendation text, url text, refs jsonb, ord int)
     group by e.framework, e.area
  loop
    select * into t from risk_suggestion_templates where framework = a.framework and area_id = a.area;
    v_conn := array_to_string(array(
      select case c when 'm365' then 'Microsoft 365' when 'defender' then 'Microsoft Defender'
                    when 'sharepoint' then 'SharePoint' when 'entra' then 'Microsoft Entra ID' else initcap(c) end
        from unnest(a.connectors) c), ', ');

    -- Every requirement across frameworks, anchor framework first.
    select coalesce(jsonb_agg(z.r order by array_position(v_fw, z.r ->> 'framework'), z.r ->> 'requirement_id'), '[]'::jsonb)
      into v_refs
      from (select distinct r from jsonb_array_elements(a.refs_raw) arr, jsonb_array_elements(arr) r) z;

    -- "NCA ECC 2-2 (2-2-3-1, 2-2-3-3); NCA CCC (2-2-T-1-4); SDAIA PDPL (IR-17)"
    -- The anchor framework lists the requirements the evidence is grouped under.
    select string_agg(z.fw || ' (' || z.ids || ')', '; ' order by array_position(v_fw, z.fw))
      into v_mapped
      from (select r ->> 'framework' as fw, string_agg(r ->> 'requirement_id', ', ' order by r ->> 'requirement_id') as ids
              from jsonb_array_elements(v_refs) r where r ->> 'framework' <> a.framework group by 1) z;
    v_mapped := a.framework || ' ' || a.area || ' (' || array_to_string(a.controls, ', ') || ')' || coalesce('; ' || v_mapped, '');

    v_title := coalesce(t.title, 'Weaknesses in ' || coalesce(a.area_name, a.framework || ' ' || a.area));
    v_cause := coalesce(t.cause, coalesce(a.area_name, a.framework || ' ' || a.area) || ' controls are not fully implemented')
      || '. Detected by ' || v_conn || ': '
      -- Items are joined with '; ', so drop each one's own closing full stop.
      || array_to_string(array(select rtrim(x, '. ') from unnest(a.top_titles) x), '; ')
      || case when a.n_find + a.n_sig > 3 then format(' (and %s more)', a.n_find + a.n_sig - 3) else '' end
      || '.';
    v_desc := format('Raised automatically by RISYS from %s open finding%s%s and %s failing measurement%s in %s, mapped to %s.',
                     a.n_find, case when a.n_find = 1 then '' else 's' end,
                     case when a.n_crit > 0 then format(' (%s critical)', a.n_crit) else '' end,
                     a.n_sig, case when a.n_sig = 1 then '' else 's' end,
                     v_conn, v_mapped);
    v_l := least(5, coalesce(t.likelihood, 3) + case when a.n_crit > 0 or a.n_find + a.n_sig >= 10 then 1 else 0 end);

    -- A live risk that may already cover this area: one linked to a
    -- requirement of the area, or (older risks) naming it in its reference.
    v_dup := risk_covering_area(p_org, a.framework, a.area);

    select * into s from risk_suggestions where org_id = p_org and framework = a.framework and area_id = a.area;

    if s.id is null then
      insert into risk_suggestions (org_id, framework, area_id, area_name, controls, framework_refs, title, description, cause, event,
                                    impact_statement, category, subcategory, inherent_likelihood, inherent_impact,
                                    evidence, open_findings, critical_findings, failing_signals, connectors, existing_risk_id)
      values (p_org, a.framework, a.area, a.area_name, a.controls, v_refs, v_title, v_desc, v_cause,
              coalesce(t.event, case when a.framework = 'SDAIA PDPL' then 'Personal data is processed or disclosed in breach of the PDPL'
                                     else 'A weakness in this area is exploited' end),
              coalesce(t.impact, case when a.framework = 'SDAIA PDPL' then 'Harm to data subjects, SDAIA penalties and loss of trust'
                                      else 'Loss, disclosure or disruption of the systems and data the controls protect' end),
              coalesce(t.category, case when a.framework = 'SDAIA PDPL' then 'Data Privacy' else 'Cybersecurity' end),
              coalesce(t.subcategory, case when a.framework = 'SDAIA PDPL' then 'Unauthorized Disclosure' end),
              v_l, coalesce(t.impact_score, 3),
              a.evidence, a.n_find, a.n_crit, a.n_sig, a.connectors, v_dup);
      v_new := v_new + 1;
    else
      update risk_suggestions set
        area_name = a.area_name, controls = a.controls, framework_refs = v_refs, evidence = a.evidence,
        open_findings = a.n_find, critical_findings = a.n_crit, failing_signals = a.n_sig,
        connectors = a.connectors, existing_risk_id = coalesce(v_dup, existing_risk_id),
        last_evaluated_at = now(),
        -- Untouched wording follows the evidence; a person's edits are kept.
        title = case when edited then title else v_title end,
        description = case when edited then description else v_desc end,
        cause = case when edited then cause else v_cause end,
        inherent_likelihood = case when edited then inherent_likelihood else v_l end,
        -- Retired (fixed) or dismissed suggestions come back only with new evidence.
        status = case
          when status = 'resolved' then 'pending'
          when status = 'dismissed' and a.newest_finding > decided_at then 'pending'
          else status end,
        reraised_at = case
          when status = 'resolved' or (status = 'dismissed' and a.newest_finding > decided_at) then now()
          else reraised_at end
      where id = s.id;
      if s.status = 'resolved' or (s.status = 'dismissed' and a.newest_finding > s.decided_at) then
        v_new := v_new + 1;
      else
        v_upd := v_upd + 1;
      end if;
    end if;
  end loop;

  -- Pending suggestions whose findings were all fixed (or whose framework the
  -- workspace no longer works against) retire themselves.
  update risk_suggestions rs set status = 'resolved', last_evaluated_at = now(),
         open_findings = 0, critical_findings = 0, failing_signals = 0, evidence = '[]'
   where rs.org_id = p_org and rs.status = 'pending'
     and not exists (select 1 from jsonb_to_recordset(v_ev) as e(framework text, area text)
                      where e.framework = rs.framework and e.area = rs.area_id);
  get diagnostics v_ret = row_count;

  -- Approved suggestions keep tracking their area for the risk's
  -- Recommended actions; when nothing is open any more, say so.
  update risk_suggestions rs set evidence = '[]', open_findings = 0, critical_findings = 0,
         failing_signals = 0, last_evaluated_at = now()
   where rs.org_id = p_org and rs.status = 'added' and rs.evidence <> '[]'::jsonb
     and not exists (select 1 from jsonb_to_recordset(v_ev) as e(framework text, area text)
                      where e.framework = rs.framework and e.area = rs.area_id);

  -- Tell the people who approve risks.
  if v_new > 0 then
    insert into notifications (org_id, user_id, type, title, body, link)
    select p_org, m.user_id, 'workflow',
           case when v_new = 1 then 'RISYS suggested a new risk' else format('RISYS suggested %s new risks', v_new) end,
           'Raised automatically from findings in your connected systems, written and scored. Review and approve them for the register.',
           '/app/risks/suggestions'
      from organization_members m
     where m.org_id = p_org and m.role in ('owner', 'admin', 'risk_manager');
  end if;

  return jsonb_build_object('new', v_new, 'updated', v_upd, 'resolved', v_ret, 'frameworks', to_jsonb(v_fw));
end $function$;

