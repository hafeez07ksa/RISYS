-- ============================================================
-- RISYS — one AI evidence system (4 Dec 2026)
--
-- Evidence Review (Sufiyan) and Evidence Intelligence (Hafeez) are merged.
-- Evidence Intelligence reads, maps and checks every library file; this adds
-- the one thing Evidence Review did that it did not:
--
--   approve_evidence_check(check)  A second person turns RISYS's check of an
--                                  ACCEPTED evidence item into the compliance
--                                  status of that requirement:
--                                    supports → compliant · partly → partial
--                                    does_not_support → not compliant
--
-- The rules, all enforced here:
--   * compliance writers only, in an active workspace
--   * the item is accepted (four-eyes review), not replaced, and still holds
--     the file and the link; the check is the newest for that file
--   * whoever added the item or asked for the check cannot approve it
--   * no reviewer disagreed with any of the check's conditions
--   * "compliant" is refused while the connectors measure the control as failing
--   * a requirement marked not applicable is left alone
--   * the next review date defaults to the item's valid_until
-- The evidence goes on record the way a published policy's does
-- (compliance_evidence, answers.source = 'library'), and the change is audited.
--
-- Also: extraction_method may be 'ocr' (scanned PDFs read by the AI service).
--
-- Run after 20261204120300_audit_hardening.sql. Idempotent.
-- ============================================================

alter table public.evidence_analyses drop constraint if exists evidence_analyses_extraction_method_check;
alter table public.evidence_analyses add constraint evidence_analyses_extraction_method_check
  check (extraction_method in ('pdf_text', 'docx', 'xlsx', 'text', 'vision', 'ocr'));

create or replace function public.approve_evidence_check(p_check uuid, p_next_review date default null)
returns uuid               -- the compliance_evidence row now on record
language plpgsql
security definer
set search_path = public
as $$
declare
  c      evidence_checks;
  i      evidence_items;
  v_file jsonb;
  v_to   text;
  v_from text;
  v_ev   uuid;
  v_next date;
begin
  select * into c from evidence_checks where id = p_check;
  if not found then raise exception 'Check not found'; end if;

  if not is_compliance_writer(c.org_id) then
    raise exception 'Only compliance officers, risk managers and admins can set a compliance status';
  end if;
  if not is_org_active(c.org_id) then
    raise exception 'This workspace is not active';
  end if;

  select * into i from evidence_items where id = c.evidence_id for update;
  if i.superseded_by is not null then
    raise exception 'This evidence was replaced by a newer item. Approve the check on that item';
  end if;
  if i.review_status is distinct from 'accepted' then
    raise exception 'Accept the evidence first: a status rests only on accepted evidence';
  end if;
  -- No date given: the status comes up for review when the evidence stops being valid.
  v_next := coalesce(p_next_review, i.valid_until);
  if auth.uid() = i.added_by or auth.uid() = c.requested_by then
    raise exception 'Another compliance officer, risk manager or admin must approve this — not the person who added the evidence or asked for the check';
  end if;

  select f into v_file from jsonb_array_elements(i.files) f where f->>'path' = c.file_path limit 1;
  if v_file is null then
    raise exception 'That file is no longer part of this evidence';
  end if;
  if not exists (select 1 from evidence_links l
                  where l.evidence_id = c.evidence_id and l.framework = c.framework and l.requirement_id = c.requirement_id) then
    raise exception 'The evidence is no longer linked to this requirement';
  end if;
  if exists (select 1 from evidence_checks n
              where n.evidence_id = c.evidence_id and n.file_path = c.file_path
                and n.framework = c.framework and n.requirement_id = c.requirement_id and n.created_at > c.created_at) then
    raise exception 'RISYS has checked this file again since. Approve the newest check';
  end if;
  if exists (select 1 from evidence_check_decisions d where d.check_id = c.id and d.decision = 'disagree') then
    raise exception 'A reviewer disagreed with this check. Check the file again, or record compliance through the checklist';
  end if;

  v_to := case c.verdict when 'supports' then 'compliant' when 'partly' then 'partial'
                         when 'does_not_support' then 'not_compliant' end;
  if v_to is null then
    raise exception 'RISYS found this file not relevant to the requirement, so it cannot set a status';
  end if;

  if v_to = 'compliant' and exists (
       select 1 from v_requirement_automation a
        where a.org_id = c.org_id and a.framework = c.framework and a.requirement_id = c.requirement_id
          and a.automated_status in ('not_compliant', 'partial')) then
    raise exception 'The connector measures this control as failing. Resolve what it reports before approving it as compliant';
  end if;

  select status into v_from from compliance_statuses
   where org_id = c.org_id and framework = c.framework and requirement_id = c.requirement_id;
  if v_from = 'not_applicable' then
    raise exception 'This requirement is marked not applicable';
  end if;

  insert into compliance_evidence (org_id, framework, requirement_id, answers, files, next_review_date, submitted_by)
  values (c.org_id, c.framework, c.requirement_id,
          jsonb_build_object('source', 'library', 'title', format('%s %s', i.ref, i.title),
                             'evidence_item', i.id, 'evidence_ref', i.ref, 'check_id', c.id,
                             'verdict', c.verdict, 'approver_id', auth.uid()),
          jsonb_build_array(v_file), v_next, auth.uid())
  returning id into v_ev;

  insert into compliance_statuses (org_id, framework, requirement_id, status, notes, updated_by, updated_at, review_due_at, evidence_id)
  values (c.org_id, c.framework, c.requirement_id, v_to, format('Approved from the RISYS check of %s', i.ref),
          auth.uid(), now(), v_next, v_ev)
  on conflict (org_id, framework, requirement_id) do update
     set status = excluded.status, notes = excluded.notes, updated_by = excluded.updated_by, updated_at = now(),
         review_due_at = coalesce(excluded.review_due_at, compliance_statuses.review_due_at),
         evidence_id = excluded.evidence_id;

  perform log_audit_event(
    c.org_id, 'evidence_check.status_approved', 'evidence_check', c.id, c.framework || ' ' || c.requirement_id,
    jsonb_build_object('from_status', v_from, 'to_status', v_to, 'evidence', i.ref, 'file', c.file_name,
                       'verdict', c.verdict, 'compliance_evidence_id', v_ev));
  return v_ev;
end;
$$;

revoke all on function public.approve_evidence_check(uuid, date) from public, anon;
grant execute on function public.approve_evidence_check(uuid, date) to authenticated;
