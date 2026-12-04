-- ============================================================
-- RISYS — Expected evidence, per organisation
--
-- What evidence an organisation expects to hold for each control (e.g. the
-- "Required Evidences" column of its assessment workbook) is that
-- organisation's own data: document names, internal programmes, its name.
-- It lives here, behind row level security, never in the app bundle.
--
-- The evidence-review edge function reads the caller's organisation's row
-- server-side and gives it to the AI reviewer as context. The browser never
-- sends it, so one tenant's list cannot reach another tenant's review.
--
--   * org_expected_evidence — one row per organisation, framework and control
--
-- Load a workbook with tools/import_expected_evidence.py. Everything is
-- additive. Run after 20261025120000_evidence_reviews.sql.
-- ============================================================

create table if not exists org_expected_evidence (
  id              uuid primary key default gen_random_uuid(),
  org_id          uuid not null references organizations(id) on delete cascade,
  framework       text not null,
  requirement_id  text not null,
  evidence        text not null,                 -- one item per line, as the organisation lists it
  source          text,                          -- where it came from, e.g. the workbook name
  updated_by      uuid references auth.users(id),
  updated_at      timestamptz not null default now(),
  unique (org_id, framework, requirement_id)
);

-- ============================================================
-- Row Level Security
-- Members read their organisation's list; the compliance writer tier
-- (admin, owner, risk_manager, compliance_officer) maintains it.
-- ============================================================

alter table org_expected_evidence enable row level security;

do $policies$
begin
  if not exists (select 1 from pg_policies where tablename = 'org_expected_evidence' and policyname = 'org_expected_evidence_select') then
    create policy "org_expected_evidence_select" on org_expected_evidence for select
      using (is_org_member(org_id));
  end if;
  if not exists (select 1 from pg_policies where tablename = 'org_expected_evidence' and policyname = 'org_expected_evidence_write') then
    create policy "org_expected_evidence_write" on org_expected_evidence for all
      using (is_compliance_writer(org_id)) with check (is_compliance_writer(org_id));
  end if;
end
$policies$;
