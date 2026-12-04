-- SAMA CSF was created by hand on Tokyo and never had a migration, so a fresh
-- database failed at 20260607130719 (RLS on sama_csf). Definition copied from
-- Tokyo; RLS and the read policy come from 20260607130719.
-- Already on Tokyo: mark it applied there, do not run it
-- (supabase migration repair --status applied 20260607130200).
create table if not exists public.sama_csf (
  id                  serial primary key,
  framework           varchar not null,
  version             varchar not null,
  domain_id           varchar not null,
  domain_name         varchar not null,
  subdomain_id        varchar not null,
  subdomain_name      varchar not null,
  subdomain_objective text,
  control_id          varchar not null,
  control_type        varchar not null,
  control_text        text not null,
  created_at          timestamptz default now()
);
