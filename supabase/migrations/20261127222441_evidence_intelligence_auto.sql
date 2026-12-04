-- ============================================================
-- Evidence Intelligence — automatic processing in the background.
--
-- When a file is attached to an evidence-library item (new item or added to
-- an existing one) in a workspace with AI switched on, it is queued here. A
-- worker (pg_cron every minute → pg_net → ai-gateway feature
-- "evidence_worker", authenticated with the Vault scheduler secret like
-- scan-dispatcher) then, per file:
--   1. reads it                                  (evidence_analyses)
--   2. finds where it fits                       (evidence_suggestions)
--   3. maps the STRONG matches itself            (evidence_links, mapped_by_ai)
--   4. checks it against every linked requirement (evidence_checks)
-- Possible matches stay suggestions for a person to link.
--
-- Approval: a mapping made by RISYS is part of the evidence item, and the
-- item still needs the four-eyes review (review_evidence) before it counts as
-- accepted. The reviewer sees "Mapped by RISYS" and can remove any mapping.
-- Removing one is recorded as a dismissed suggestion (the quality measure).
-- ============================================================

-- ── Links made by RISYS ─────────────────────────────────────────────────────
alter table public.evidence_links add column if not exists mapped_by_ai boolean not null default false;
alter table public.evidence_links add column if not exists ai_suggestion_id uuid references public.evidence_suggestions(id) on delete set null;

-- Removing a RISYS mapping tells us the mapping was wrong.
create or replace function public.evidence_links_ai_removed()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if old.mapped_by_ai and old.ai_suggestion_id is not null and auth.uid() is not null then
    insert into evidence_suggestion_decisions (org_id, suggestion_id, framework, requirement_id, strength, decision, decided_by)
    values (old.org_id, old.ai_suggestion_id, old.framework, old.requirement_id, 'strong', 'dismissed', auth.uid())
    on conflict (suggestion_id, framework, requirement_id) do update
      set decision = 'dismissed', decided_by = excluded.decided_by, decided_at = now();
  end if;
  return old;
end $$;
drop trigger if exists evidence_links_ai_removed on public.evidence_links;
create trigger evidence_links_ai_removed after delete on public.evidence_links
  for each row execute function public.evidence_links_ai_removed();

-- ── The queue ───────────────────────────────────────────────────────────────
create table if not exists public.evidence_ai_jobs (
  id            uuid primary key default gen_random_uuid(),
  org_id        uuid not null references public.organizations(id) on delete cascade,
  evidence_id   uuid not null references public.evidence_items(id) on delete cascade,
  file_path     text not null,
  file_name     text,
  status        text not null default 'queued' check (status in ('queued', 'running', 'done', 'failed', 'skipped')),
  -- next step to run: read → suggest → map → check → done
  step          text not null default 'read' check (step in ('read', 'suggest', 'map', 'check', 'done')),
  attempts      integer not null default 0,
  not_before    timestamptz not null default now(),
  lang          text not null default 'en' check (lang in ('en', 'ar')),
  last_error    text,
  -- { mapped: [...], checked: [...], suggestion_id, analysis_status }
  result        jsonb not null default '{}'::jsonb check (jsonb_typeof(result) = 'object'),
  requested_by  uuid references auth.users(id) on delete set null,
  created_at    timestamptz not null default now(),
  started_at    timestamptz,
  finished_at   timestamptz
);

-- One live job per file.
create unique index if not exists evidence_ai_jobs_live on public.evidence_ai_jobs (evidence_id, file_path)
  where status in ('queued', 'running');
create index if not exists evidence_ai_jobs_due on public.evidence_ai_jobs (status, not_before);
create index if not exists evidence_ai_jobs_item on public.evidence_ai_jobs (evidence_id, created_at desc);

alter table public.evidence_ai_jobs enable row level security;
drop policy if exists evidence_ai_jobs_select on public.evidence_ai_jobs;
create policy evidence_ai_jobs_select on public.evidence_ai_jobs
  for select to authenticated using (is_org_member(org_id));
drop policy if exists tenant_active_guard on public.evidence_ai_jobs;
create policy tenant_active_guard on public.evidence_ai_jobs as restrictive
  for all to authenticated using (org_id is null or is_org_active(org_id))
  with check (org_id is null or is_org_active(org_id));
revoke all on public.evidence_ai_jobs from anon;
revoke insert, update, delete, truncate on public.evidence_ai_jobs from authenticated;
grant select on public.evidence_ai_jobs to authenticated;
grant all on public.evidence_ai_jobs to service_role;

-- Is AI on for this workspace? (Same switch as Ask RISYS; set only by RISYS staff.)
create or replace function public.evidence_ai_enabled(p_org uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce((select enabled and mode <> 'off' from ai_settings where org_id = p_org), false)
$$;
revoke all on function public.evidence_ai_enabled(uuid) from public, anon, authenticated;

-- Queue every newly attached file.
create or replace function public.evidence_items_queue_ai()
returns trigger language plpgsql security definer set search_path = public as $$
declare f jsonb; old_paths text[];
begin
  if new.superseded_by is not null or coalesce(new.source_type, '') = 'policy_version' then return new; end if;
  if not evidence_ai_enabled(new.org_id) then return new; end if;
  old_paths := case when tg_op = 'UPDATE'
    then coalesce((select array_agg(x->>'path') from jsonb_array_elements(coalesce(old.files, '[]'::jsonb)) x), '{}')
    else '{}' end;
  for f in select * from jsonb_array_elements(coalesce(new.files, '[]'::jsonb)) loop
    continue when coalesce(f->>'path', '') = '' or (f->>'path') = any(old_paths);
    insert into evidence_ai_jobs (org_id, evidence_id, file_path, file_name, requested_by)
    values (new.org_id, new.id, f->>'path', f->>'name', coalesce(auth.uid(), new.added_by))
    on conflict do nothing;
  end loop;
  return new;
end $$;
drop trigger if exists evidence_items_queue_ai on public.evidence_items;
create trigger evidence_items_queue_ai after insert or update of files on public.evidence_items
  for each row execute function public.evidence_items_queue_ai();

-- ── Process again (a person asks) ───────────────────────────────────────────
-- Queues every file of an item (or one file). Same people who may ask RISYS to
-- read the item. p_lang: the language the person reads RISYS's notes in.
create or replace function public.queue_evidence_ai(p_evidence uuid, p_file text default null, p_lang text default 'en')
returns integer language plpgsql security definer set search_path = public as $$
declare i evidence_items; f jsonb; n integer := 0;
begin
  select * into i from evidence_items where id = p_evidence;
  if not found or not is_org_member(i.org_id) then raise exception 'Evidence not found'; end if;
  if not is_org_active(i.org_id) or is_org_readonly(i.org_id) then raise exception 'This workspace is read-only'; end if;
  if not (my_role(i.org_id) in ('owner', 'admin', 'risk_manager', 'compliance_officer', 'auditor') or i.added_by = auth.uid()) then
    raise exception 'You can ask RISYS to process evidence you added. A compliance officer can do it for any item.';
  end if;
  if not evidence_ai_enabled(i.org_id) then raise exception 'AI is turned off for this workspace.'; end if;
  for f in select * from jsonb_array_elements(coalesce(i.files, '[]'::jsonb)) loop
    continue when coalesce(f->>'path', '') = '' or (p_file is not null and f->>'path' <> p_file);
    insert into evidence_ai_jobs (org_id, evidence_id, file_path, file_name, requested_by, lang)
    values (i.org_id, i.id, f->>'path', f->>'name', auth.uid(), case when p_lang = 'ar' then 'ar' else 'en' end)
    on conflict do nothing;
    if found then n := n + 1; end if;
  end loop;
  return n;
end $$;
revoke all on function public.queue_evidence_ai(uuid, text, text) from public, anon;
grant execute on function public.queue_evidence_ai(uuid, text, text) to authenticated;

-- ── Worker helpers (service role only) ──────────────────────────────────────
-- Claim due jobs; a job left "running" for 10 minutes is taken back.
create or replace function public.claim_evidence_ai_jobs(p_limit integer)
returns setof public.evidence_ai_jobs language plpgsql security definer set search_path = public as $$
begin
  update evidence_ai_jobs set status = 'queued', last_error = 'Worker timed out; retrying'
   where status = 'running' and started_at < now() - interval '10 minutes';
  return query
  update evidence_ai_jobs j set status = 'running', started_at = now(), attempts = j.attempts + 1
   where j.id in (
     select id from evidence_ai_jobs
      where status = 'queued' and not_before <= now()
      order by created_at
      for update skip locked
      limit greatest(1, least(p_limit, 5)))
  returning j.*;
end $$;
revoke all on function public.claim_evidence_ai_jobs(integer) from public, anon, authenticated;
grant execute on function public.claim_evidence_ai_jobs(integer) to service_role;

-- ── Dispatch (pg_cron every minute) ─────────────────────────────────────────
create or replace function public.dispatch_evidence_ai()
returns void language plpgsql security definer set search_path to '' as $$
declare v_secret text; v_url text; v_anon text;
begin
  if not exists (select 1 from public.evidence_ai_jobs where status = 'queued' and not_before <= now()) then
    return;
  end if;
  select decrypted_secret into v_secret from vault.decrypted_secrets where name = 'risys_scheduler_secret';
  select decrypted_secret into v_url    from vault.decrypted_secrets where name = 'risys_project_url';
  select decrypted_secret into v_anon   from vault.decrypted_secrets where name = 'risys_anon_key';
  if v_secret is null or v_url is null then
    raise warning 'dispatch_evidence_ai: scheduler secrets missing';
    return;
  end if;
  perform net.http_post(
    url     := rtrim(v_url, '/') || '/functions/v1/ai-gateway',
    body    := '{"feature":"evidence_worker"}'::jsonb,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-risys-internal', v_secret)
               || case when v_anon is null then '{}'::jsonb
                       else jsonb_build_object('Authorization', 'Bearer ' || v_anon) end,
    timeout_milliseconds := 150000
  );
end $$;
revoke all on function public.dispatch_evidence_ai() from public, anon, authenticated;

select cron.unschedule(jobid) from cron.job where jobname = 'risys-evidence-ai';
select cron.schedule('risys-evidence-ai', '* * * * *', $job$ select public.dispatch_evidence_ai() $job$);

comment on table public.evidence_ai_jobs is
  'Evidence Intelligence: files waiting to be read, mapped and checked in the background. Queued by trigger; run by ai-gateway (evidence_worker).';
