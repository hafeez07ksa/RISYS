-- ============================================================
-- Evidence library — deleting an evidence item.
--
-- Rules (enforced here, mirrored in the UI):
--   • Accepted evidence is part of the compliance record and is never deleted:
--     replace it with newer evidence (supersede) instead. The same holds for a
--     superseded item and for an item that replaced another one.
--   • Evidence that comes from a published policy version is managed by the
--     policy, not here.
--   • Pending or returned evidence may be deleted by a compliance writer, or by
--     the person who added it.
--   • Every deletion is written to the audit log with the item's reference,
--     title, files (name and SHA-256) and what it was linked to.
-- Links, RISYS readings, suggestions, checks and queued jobs go with the item
-- (ON DELETE CASCADE). The function returns the item's file paths; the browser
-- then removes them from storage, which the new storage policy allows only for
-- library evidence files that no evidence item refers to any more.
-- ============================================================

-- A removed RISYS mapping counts as a wrong suggestion — but not when the
-- whole item is being deleted (the item, and its suggestions, are gone).
create or replace function public.evidence_links_ai_removed()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if old.mapped_by_ai and old.ai_suggestion_id is not null and auth.uid() is not null
     and exists (select 1 from evidence_items where id = old.evidence_id)
     and exists (select 1 from evidence_suggestions where id = old.ai_suggestion_id) then
    insert into evidence_suggestion_decisions (org_id, suggestion_id, framework, requirement_id, strength, decision, decided_by)
    values (old.org_id, old.ai_suggestion_id, old.framework, old.requirement_id, 'strong', 'dismissed', auth.uid())
    on conflict (suggestion_id, framework, requirement_id) do update
      set decision = 'dismissed', decided_by = excluded.decided_by, decided_at = now();
  end if;
  return old;
end $$;
revoke all on function public.evidence_links_ai_removed() from public, anon, authenticated;

create or replace function public.delete_evidence(p_id uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare i evidence_items; paths jsonb; n_links integer;
begin
  select * into i from evidence_items where id = p_id;
  if not found or not is_org_member(i.org_id) then raise exception 'Evidence not found'; end if;
  if not is_org_active(i.org_id) or is_org_readonly(i.org_id) then raise exception 'This workspace is read-only'; end if;
  if coalesce(i.source_type, '') = 'policy_version' then
    raise exception 'This evidence comes from a published policy version. Manage it from the policy.';
  end if;
  if i.review_status = 'accepted' or i.superseded_by is not null
     or exists (select 1 from evidence_items o where o.superseded_by = i.id) then
    raise exception 'Accepted evidence is part of the compliance record and cannot be deleted. Replace it with newer evidence instead.';
  end if;
  if not (is_compliance_writer(i.org_id) or i.added_by = auth.uid()) then
    raise exception 'You can delete evidence you added. A compliance officer can delete any evidence that is not accepted.';
  end if;

  select count(*) into n_links from evidence_links where evidence_id = i.id;
  paths := coalesce((select jsonb_agg(f->>'path') from jsonb_array_elements(coalesce(i.files, '[]'::jsonb)) f where coalesce(f->>'path', '') <> ''), '[]'::jsonb);

  perform audit_log_write(i.org_id, 'evidence.deleted', 'evidence', i.id, i.ref || ' ' || i.title,
    jsonb_build_object(
      'ref', i.ref, 'title', i.title, 'review_status', i.review_status, 'added_by', i.added_by,
      'files', coalesce((select jsonb_agg(jsonb_build_object('name', f->>'name', 'sha256', f->>'sha256'))
                         from jsonb_array_elements(coalesce(i.files, '[]'::jsonb)) f), '[]'::jsonb),
      'links', coalesce((select jsonb_agg(coalesce(l.framework || ' ' || l.requirement_id, 'control ' || l.control_id::text, 'audit test'))
                         from evidence_links l where l.evidence_id = i.id), '[]'::jsonb),
      'link_count', n_links));

  delete from evidence_items where id = i.id;
  return paths;
end $$;
revoke all on function public.delete_evidence(uuid) from public, anon;
grant execute on function public.delete_evidence(uuid) to authenticated;

-- Is a storage path still the file of some evidence item? (Server-side, so the
-- storage policy sees every item, whatever the caller may read.)
create or replace function public.evidence_file_in_use(p_path text)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from evidence_items e
                  where e.org_id = storage_object_org(p_path)
                    and e.files @> jsonb_build_array(jsonb_build_object('path', p_path)))
$$;
revoke all on function public.evidence_file_in_use(text) from public, anon;
grant execute on function public.evidence_file_in_use(text) to authenticated;

-- Removing the files of deleted evidence: only library evidence files, only by
-- a compliance writer or the person who uploaded the file, only once no
-- evidence item refers to them. Policy files and everything else stay.
drop policy if exists compliance_evidence_library_delete on storage.objects;
create policy compliance_evidence_library_delete on storage.objects for delete to authenticated
  using (
    bucket_id = 'compliance-evidence'
    and name like '%/library/evidence/%'
    and not is_org_readonly(storage_object_org(name))
    and (is_compliance_writer(storage_object_org(name))
         or (is_org_member(storage_object_org(name)) and owner_id = (auth.uid())::text))
    and not public.evidence_file_in_use(name)
  );
