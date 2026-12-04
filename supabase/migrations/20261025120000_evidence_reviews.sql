-- ============================================================
-- RISYS — AI evidence review, human decision
--
-- A user uploads an existing document against a control. The
-- evidence-review edge function extracts its text, asks the AI reviewer
-- for a verdict on each of the control's conditions (with the page or line
-- it relied on), verifies every quote against the document, and stores the
-- result here as a DRAFT with a proposed status.
--
-- The audit-trail rule: the AI never changes a compliance status. Only
-- decide_evidence_review() — called by a compliance writer (see "Who") —
-- turns a draft into a status change, links the evidence and writes the
-- audit log, in one transaction.
--
-- Who: the compliance writer tier (admin, owner, risk_manager,
-- compliance_officer) may request a review and decide it — but the person who
-- requested a review cannot approve it (four eyes).
--
--   * evidence_reviews          — one row per AI review, append-only for users;
--                                 inserted by the edge function (service role)
--   * decide_evidence_review()  — approve (status + evidence + audit) or
--                                 reject (comment required, status untouched)
--
-- Everything is additive. Run after 004_compliance_evidence.sql.
-- ============================================================

create table if not exists evidence_reviews (
  id                 uuid primary key default gen_random_uuid(),
  org_id             uuid not null references organizations(id) on delete cascade,
  framework          text not null,
  requirement_id     text not null,
  file               jsonb not null,                        -- { path, name, size, type } in the compliance-evidence bucket
  document_sha256    text not null,                         -- the exact bytes that were reviewed
  document_chars     integer not null,
  conditions         jsonb not null,                        -- what was checked: [{ id, text, applies_only_if? }]
  findings           jsonb not null,                        -- [{ id, verdict, quote, location, reason, quote_verified, effective }]
  summary            text,
  proposed_status    text not null check (proposed_status in ('compliant', 'partial', 'not_compliant')),
  prompt_version     text not null,
  workflow_run_id    text,
  status             text not null default 'draft' check (status in ('draft', 'approved', 'rejected')),
  created_by         uuid references auth.users(id),
  created_at         timestamptz not null default now(),
  decided_by         uuid references auth.users(id),
  decided_at         timestamptz,
  decision_comment   text,
  evidence_id        uuid references compliance_evidence(id) on delete set null
);

create index if not exists evidence_reviews_req_idx
  on evidence_reviews (org_id, framework, requirement_id, created_at desc);

-- ============================================================
-- Row Level Security
-- Members read their organisation's reviews. There is no insert, update or
-- delete policy: drafts are written by the edge function with the service
-- role, and the only change after that is decide_evidence_review().
-- ============================================================

alter table evidence_reviews enable row level security;

do $policies$
begin
  if not exists (select 1 from pg_policies where tablename = 'evidence_reviews' and policyname = 'evidence_reviews_select') then
    create policy "evidence_reviews_select" on evidence_reviews for select
      using (org_id in (select org_id from organization_members where user_id = auth.uid()));
  end if;
end
$policies$;

-- ============================================================
-- The human decision
-- ============================================================

create or replace function public.decide_evidence_review(
  p_review_id   uuid,
  p_decision    text,          -- 'approve' | 'reject'
  p_comment     text default null,
  p_next_review date default null
)
returns evidence_reviews
language plpgsql
security definer
set search_path = public
as $$
declare
  v_review      evidence_reviews;
  v_evidence_id uuid;
  v_status_id   uuid;
  v_from_status text;
begin
  select * into v_review from evidence_reviews where id = p_review_id for update;
  if not found then
    raise exception 'Review not found';
  end if;

  -- The compliance writer tier (admin, owner, risk_manager, compliance_officer),
  -- the same tier that may set compliance statuses and upload evidence.
  if not is_compliance_writer(v_review.org_id) then
    raise exception 'Only compliance officers, risk managers and admins can decide an evidence review';
  end if;

  if v_review.status <> 'draft' then
    raise exception 'This review was already %', v_review.status;
  end if;

  -- Four eyes: whoever requested the review cannot approve it. Rejecting your own
  -- draft (withdrawing a wrong upload) is allowed — it changes no status.
  if p_decision = 'approve' and v_review.created_by = auth.uid() then
    raise exception 'Another compliance officer, risk manager or admin must approve this review — the person who requested it cannot';
  end if;

  if p_decision = 'reject' then
    if coalesce(trim(p_comment), '') = '' then
      raise exception 'A comment is required to reject a review';
    end if;
    update evidence_reviews
       set status = 'rejected', decided_by = auth.uid(), decided_at = now(), decision_comment = trim(p_comment)
     where id = p_review_id
     returning * into v_review;
    perform log_audit_event(
      v_review.org_id, 'evidence_review.rejected', 'evidence_review', v_review.id,
      v_review.framework || ' ' || v_review.requirement_id,
      jsonb_build_object('proposed_status', v_review.proposed_status, 'comment', v_review.decision_comment,
                         'document', v_review.file->>'name')
    );
    return v_review;
  end if;

  if p_decision <> 'approve' then
    raise exception 'Unknown decision %', p_decision;
  end if;

  -- The reviewed document becomes the evidence on record.
  insert into compliance_evidence (org_id, framework, requirement_id, answers, files, next_review_date, submitted_by)
  values (
    v_review.org_id, v_review.framework, v_review.requirement_id,
    jsonb_build_object('__mode', 'ai_review', 'review_id', v_review.id,
                       'proposed_status', v_review.proposed_status, 'summary', v_review.summary),
    jsonb_build_object('document', jsonb_build_array(v_review.file)),
    p_next_review,
    auth.uid()
  )
  returning id into v_evidence_id;

  select id, status into v_status_id, v_from_status
    from compliance_statuses
   where org_id = v_review.org_id and framework = v_review.framework and requirement_id = v_review.requirement_id;

  if v_status_id is null then
    insert into compliance_statuses (org_id, framework, requirement_id, status, updated_by, review_due_at, evidence_id, notes)
    values (v_review.org_id, v_review.framework, v_review.requirement_id, v_review.proposed_status,
            auth.uid(), p_next_review, v_evidence_id, 'Approved from AI evidence review')
    returning id into v_status_id;
  else
    update compliance_statuses
       set status = v_review.proposed_status, updated_by = auth.uid(), updated_at = now(),
           review_due_at = p_next_review, evidence_id = v_evidence_id
     where id = v_status_id;
  end if;

  update evidence_reviews
     set status = 'approved', decided_by = auth.uid(), decided_at = now(),
         decision_comment = nullif(trim(coalesce(p_comment, '')), ''), evidence_id = v_evidence_id
   where id = p_review_id
   returning * into v_review;

  perform log_audit_event(
    v_review.org_id, 'evidence_review.approved', 'evidence_review', v_review.id,
    v_review.framework || ' ' || v_review.requirement_id,
    jsonb_build_object('from_status', v_from_status, 'to_status', v_review.proposed_status,
                       'evidence_id', v_evidence_id, 'document', v_review.file->>'name',
                       'prompt_version', v_review.prompt_version)
  );

  return v_review;
end;
$$;

revoke all on function public.decide_evidence_review(uuid, text, text, date) from public;
grant execute on function public.decide_evidence_review(uuid, text, text, date) to authenticated;
