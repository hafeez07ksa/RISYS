-- ============================================================
-- Evidence Intelligence — phase 1: read and understand a file.
--
-- A person asks RISYS to read one file of an evidence-library item. The
-- ai-gateway (feature "evidence_analyse") extracts its text, asks the model
-- what the file is and pulls out its key facts (title, version, dates,
-- approver, signature, organisation, system), checks every quoted fact
-- against the extracted text, and stores the result here.
--
-- Rules (AI strategy §25):
--   • An analysis is advice. It never changes the evidence item, its review
--     status or any compliance status. Review stays a four-eyes human step.
--   • Rows are written only by the ai-gateway (service role). Clients read.
--   • Every analysis points at its ai_requests row (provider, model, region,
--     tokens), so the AI audit trail covers it.
--   • Re-analysing adds a new row; the newest row per file is the current one.
--
-- extracted_text holds the text read from the file (capped), so later phases
-- (checking against controls, mapping) need not read the file again and can
-- verify quotes. It is no more visible than the file itself: the same
-- workspace members can read both.
-- ============================================================

create table if not exists public.evidence_analyses (
  id                 uuid primary key default gen_random_uuid(),
  org_id             uuid not null references public.organizations(id) on delete cascade,
  evidence_id        uuid not null references public.evidence_items(id) on delete cascade,
  file_path          text not null,
  file_name          text,
  file_sha256        text,
  status             text not null check (status in ('done', 'unreadable', 'failed')),
  -- What the file is.
  doc_type           text check (doc_type in (
                       'policy', 'procedure', 'standard', 'plan', 'report', 'register', 'export',
                       'screenshot', 'record', 'contract', 'certificate', 'training', 'minutes', 'other')),
  title              text,
  summary            text,
  summary_lang       text check (summary_lang in ('en', 'ar')),
  doc_language       text check (doc_language in ('en', 'ar', 'mixed', 'other')),
  -- Key facts: { "<field>": { "value": "...", "quote": "...", "verified": true } }
  details            jsonb not null default '{}'::jsonb check (jsonb_typeof(details) = 'object'),
  signed             text check (signed in ('yes', 'no', 'unclear')),
  is_draft           boolean,
  topics             text[] not null default '{}',
  -- Problems found: [{ "code": "unsigned", "note": "..." }]
  quality_flags      jsonb not null default '[]'::jsonb check (jsonb_typeof(quality_flags) = 'array'),
  -- How the file was read.
  extraction_method  text check (extraction_method in ('pdf_text', 'docx', 'xlsx', 'text', 'vision')),
  pages              integer,
  extracted_chars    integer,
  read_partially     boolean not null default false,
  extracted_text     text,
  error              text,
  -- Who and which model.
  request_id         uuid references public.ai_requests(id) on delete set null,
  provider           text,
  model              text,
  processing_region  text,
  requested_by       uuid references auth.users(id) on delete set null,
  created_at         timestamptz not null default now()
);

create index if not exists evidence_analyses_item_idx on public.evidence_analyses (evidence_id, file_path, created_at desc);
create index if not exists evidence_analyses_org_idx on public.evidence_analyses (org_id, created_at desc);

alter table public.evidence_analyses enable row level security;

-- Whoever can see the evidence item can see what RISYS read from it.
drop policy if exists evidence_analyses_select on public.evidence_analyses;
create policy evidence_analyses_select on public.evidence_analyses
  for select to authenticated using (is_org_member(org_id));

drop policy if exists tenant_active_guard on public.evidence_analyses;
create policy tenant_active_guard on public.evidence_analyses as restrictive
  for all to authenticated using (org_id is null or is_org_active(org_id))
  with check (org_id is null or is_org_active(org_id));

-- Clients read; only the ai-gateway (service role) writes.
revoke all on public.evidence_analyses from anon;
revoke insert, update, delete, truncate on public.evidence_analyses from authenticated;
grant select on public.evidence_analyses to authenticated;
grant all on public.evidence_analyses to service_role;

comment on table public.evidence_analyses is
  'Evidence Intelligence phase 1: what RISYS read from one evidence file (type, key facts, quality flags). Advice only; written by ai-gateway.';
