-- my_work() gains the "needs a person" queue (TODO AI-2): low-confidence AI
-- results nobody has decided on. Otherwise unchanged from
-- 20261117224148_erm_intake_assessment_acceptance.sql.
create or replace function public.my_work(p_org uuid)
 RETURNS TABLE(kind text, item_id uuid, ref text, title text, detail text, due_on date, since timestamp with time zone, href text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare me uuid := auth.uid(); v_today date := (now() at time zone 'Asia/Riyadh')::date; v_writer boolean; v_rm boolean;
begin
  if me is null or not is_org_member(p_org) then return; end if;
  v_writer := is_compliance_writer(p_org);
  v_rm := is_risk_manager_or_admin(p_org);
  return query
    select 'policy_approval'::text, pv.id, p.ref, p.title, format('Version %s', pv.version_no),
           null::date, pv.submitted_at, '/app/policies/' || p.id || '?tab=text'
      from policy_versions pv join policies p on p.id = pv.policy_id
     where pv.org_id = p_org and pv.status = 'in_review'
       and me in (select policy_eligible_approvers(pv.id));
  return query
    select 'attestation'::text, a.id, p.ref, p.title, format('Version %s', pv.version_no),
           c.due_on, a.created_at, '/app/my-policies/' || a.id
      from attestations a
      join attestation_campaigns c on c.id = a.campaign_id
      join policies p on p.id = a.policy_id
      join policy_versions pv on pv.id = a.policy_version_id
     where a.org_id = p_org and a.user_id = me and a.status = 'pending' and c.status = 'open';
  return query
    select 'policy_review'::text, p.id, p.ref, p.title, null::text,
           p.next_review_on, null::timestamptz, '/app/policies/' || p.id
      from policies p
     where p.org_id = p_org and p.owner_id = me and p.status = 'published'
       and p.next_review_on is not null and p.next_review_on <= v_today + 30;
  return query
    select 'exception_decision'::text, e.id, e.ref, e.title, initcap(e.risk_rating) || ' risk',
           null::date, e.requested_at, '/app/exceptions/' || e.id
      from exceptions e
     where e.org_id = p_org and e.status = 'submitted' and e.requested_by is distinct from me
       and authority_rank(user_authority(p_org, me, e.subject_owner_id)) >= authority_rank(e.required_authority);
  if v_writer then
    return query
      select 'evidence_review'::text, i.id, i.ref, i.title, null::text,
             null::date, i.created_at, '/app/evidence/' || i.id
        from evidence_items i
       where i.org_id = p_org and i.review_status = 'pending' and i.added_by is distinct from me;
  end if;
  return query
    select 'dsr_due'::text, d.id, d.ref, initcap(replace(d.request_type, '_', ' ')) || ' request', d.requester_name,
           coalesce(d.extended_due_on, d.due_on), d.received_at, '/app/privacy/requests/' || d.id
      from data_subject_requests d
     where d.org_id = p_org and d.status in ('received', 'in_progress')
       and (d.assigned_to = me or (d.assigned_to is null and v_writer))
       and coalesce(d.extended_due_on, d.due_on) <= v_today + 7;
  if v_writer then
    return query
      select 'breach_notify'::text, b.id, b.ref, i.title,
             case when now() > b.sdaia_due_at then 'SDAIA deadline passed'
                  else format('SDAIA due in %s h', ceil(extract(epoch from b.sdaia_due_at - now()) / 3600)::int) end,
             (b.sdaia_due_at at time zone 'Asia/Riyadh')::date, b.aware_at, '/app/privacy/breaches/' || b.id
        from personal_data_breaches b join incidents i on i.id = b.incident_id
       where b.org_id = p_org and b.status = 'open' and b.sdaia_notified_at is null and b.notifiable <> 'not_notifiable';
    return query
      select 'dpia_approval'::text, a.id, a.ref, a.title, format('Version %s', a.version_no),
             null::date, a.submitted_at, '/app/privacy/assessments/' || a.id
        from privacy_assessments a
       where a.org_id = p_org and a.status = 'in_review' and me is distinct from a.assessor_id and me is distinct from a.submitted_by;
  end if;

  -- ERM
  if v_rm then
    return query
      select 'risk_triage'::text, s.id, s.ref, s.title, case when s.urgent then 'Marked urgent' end,
             null::date, s.submitted_at, '/app/risks/intake/' || s.id
        from risk_submissions s
       where s.org_id = p_org and s.status = 'submitted' and s.submitted_by is distinct from me;
  end if;
  return query
    select 'risk_clarify'::text, s.id, s.ref, s.title, null::text,
           null::date, s.clarification_requested_at, '/app/risks/intake/' || s.id
      from risk_submissions s
     where s.org_id = p_org and s.status = 'needs_clarification' and s.submitted_by = me;
  return query
    select 'risk_assessment'::text, r.id, r.risk_id, r.title, null::text,
           (r.assessment_due_at at time zone 'Asia/Riyadh')::date, r.approved_at, '/app/risks/' || r.id
      from risks r
     where r.org_id = p_org and r.workflow_state = 'registered' and r.owner_id = me
       and r.assessment_due_at is not null and (r.assessment_due_at at time zone 'Asia/Riyadh')::date <= v_today + 7;
  return query
    select 'acceptance_review'::text, x.id, r.risk_id, r.title, x.exception_ref,
           x.decision_due_on, x.created_at, '/app/risks/' || r.id || '?tab=treatment'
      from risk_exceptions x join risks r on r.id = x.risk_id
     where x.org_id = p_org and x.status = 'pending' and x.management_review_required
       and x.management_reviewed_at is null and x.management_reviewer_id = me;
  return query
    select 'acceptance_decision'::text, x.id, r.risk_id, r.title,
           initcap(coalesce(x.band_at_request, '')) || case when x.exception_type = 'exception' then ' · exception' else '' end,
           x.decision_due_on, x.created_at, '/app/risks/' || r.id || '?tab=treatment'
      from risk_exceptions x join risks r on r.id = x.risk_id
     where x.org_id = p_org and x.status = 'pending'
       and (not x.management_review_required or x.management_reviewed_at is not null)
       and (x.requested_by is distinct from me or (x.required_authority = 'risk_owner' and r.owner_id = me))
       and authority_rank(user_authority(p_org, me, r.owner_id)) >= authority_rank(x.required_authority);
  -- Low-confidence AI results nobody has decided on (TODO AI-2): for compliance
  -- writers and risk managers, and for whoever asked.
  return query
    select 'ai_needs_person'::text, q.id, null::text, q.label,
           concat_ws(' · ', q.detail, q.reason), null::date, q.created_at, q.link
      from ai_needs_person q
     where q.org_id = p_org and (v_writer or v_rm or q.requested_by = me);
end $function$;
