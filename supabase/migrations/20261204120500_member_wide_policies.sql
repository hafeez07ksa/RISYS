-- ============================================================
-- RISYS — the last member-wide write policies (project description §17.2)
--
--   org_counters_all   any member, viewers included, could read, rewrite or
--                      reset every reference counter (RSK-, EVD-, POL-, …),
--                      so references could collide or be skipped.
--                      → next_ref() now runs as its owner and checks the
--                        caller belongs to the workspace; clients get no
--                        direct access to org_counters at all.
--   notif_insert_org   any member could send any other member a notification
--                      with any title and any link.
--                      → only members who can write (not viewers or auditors),
--                        only to a member of the same workspace, and the link
--                        must be an in-app path (/app/…), never another site.
--   finding_triage_all any member, viewers included, could triage, edit or
--                      delete finding decisions.
--                      → members read; compliance writers (owner, admin,
--                        risk manager, compliance officer — the roles with
--                        findings.triage in src/lib/roles.js) write.
--
-- Run after 20261204120400_evidence_check_status.sql. Idempotent.
-- ============================================================

-- ── Reference counters ───────────────────────────────────────────────────────
create or replace function public.next_ref(p_org uuid, p_prefix text)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare v int;
begin
  -- Scheduled jobs and the service role have no auth.uid(); people must belong to the workspace.
  if auth.uid() is not null and not is_org_member(p_org) then
    raise exception 'Not a member of this organisation';
  end if;
  insert into org_counters (org_id, key, value) values (p_org, p_prefix, 1)
  on conflict (org_id, key) do update set value = org_counters.value + 1
  returning value into v;
  return p_prefix || '-' || lpad(v::text, 4, '0');
end $$;

revoke all on function public.next_ref(uuid, text) from public, anon;
grant execute on function public.next_ref(uuid, text) to authenticated, service_role;

drop policy if exists org_counters_all on public.org_counters;
revoke all on public.org_counters from anon, authenticated;

-- ── Notifications sent from the browser ──────────────────────────────────────
drop policy if exists notif_insert_org on public.notifications;
create policy notif_insert_org on public.notifications for insert to authenticated
  with check (
    is_org_member(org_id)
    and not is_org_readonly(org_id)
    and exists (select 1 from organization_members m
                 where m.org_id = notifications.org_id and m.user_id = notifications.user_id)
    and (link is null or link ~ '^/app/[A-Za-z0-9]')
  );

-- ── Finding triage ───────────────────────────────────────────────────────────
drop policy if exists "finding_triage_all" on public.finding_triage;
drop policy if exists finding_triage_select on public.finding_triage;
create policy finding_triage_select on public.finding_triage for select to authenticated
  using (is_org_member(org_id));
drop policy if exists finding_triage_write on public.finding_triage;
create policy finding_triage_write on public.finding_triage for all to authenticated
  using (is_compliance_writer(org_id)) with check (is_compliance_writer(org_id));
drop policy if exists tenant_active_guard on public.finding_triage;
create policy tenant_active_guard on public.finding_triage as restrictive for all to authenticated
  using (org_id is null or is_org_active(org_id))
  with check (org_id is null or is_org_active(org_id));
