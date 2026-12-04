-- ============================================================
-- RISYS — deleting a company works with published policies
--
-- platform_delete_organization() failed for any company that had ever
-- published a policy: policy_versions_guard() refuses to delete a version
-- that is not a draft, with no exception for a company being deleted
-- ("Policy versions are kept; retire the policy instead"). The privacy
-- registers already had that exception (privacy_org_deleting: a platform
-- admin deleting a suspended company); policy versions now use it too.
-- Found by running the deletion on a seeded company (rolled back).
--
-- Run after 20261204120500_member_wide_policies.sql. Idempotent.
-- ============================================================

create or replace function public.policy_versions_guard()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
declare v_system boolean := coalesce(current_setting('risys.policy_system', true), '') = 'on';
begin
  if tg_op <> 'DELETE' then new.updated_at := now(); end if;
  if tg_op = 'INSERT' then
    if not v_system then raise exception 'New versions are created with new_policy_version()'; end if;
    return new;
  end if;
  if tg_op = 'DELETE' then
    -- A platform admin deleting a suspended company removes everything, versions included.
    if privacy_org_deleting(old.org_id) then return old; end if;
    -- Only an unpublished draft goes, with its never-published policy (admin delete).
    if old.status = 'draft' and not exists (select 1 from policies where id = old.policy_id and current_version_id is not null) then
      return old;
    end if;
    raise exception 'Policy versions are kept; retire the policy instead';
  end if;
  if new.policy_id <> old.policy_id or new.org_id <> old.org_id or new.version_no <> old.version_no then
    raise exception 'A version cannot move';
  end if;
  if not v_system then
    if old.status <> 'draft' then
      raise exception 'Version % is % and cannot be edited', old.version_no, replace(old.status, '_', ' ');
    end if;
    if (new.status, new.sha256, new.submitted_by, new.submitted_at, new.approver_id, new.approved_at, new.approved_authority,
        new.published_by, new.published_at, new.effective_on, new.superseded_at, new.evidence_item_id, new.created_by)
       is distinct from
       (old.status, old.sha256, old.submitted_by, old.submitted_at, old.approver_id, old.approved_at, old.approved_authority,
        old.published_by, old.published_at, old.effective_on, old.superseded_at, old.evidence_item_id, old.created_by) then
      raise exception 'Only the text, file and change summary of a draft can be edited';
    end if;
  elsif old.status in ('published', 'superseded', 'retired')
        and (new.body_md, new.body_md_ar, new.file, new.sha256) is distinct from (old.body_md, old.body_md_ar, old.file, old.sha256) then
    raise exception 'A published version never changes';
  end if;
  return new;
end $function$;
