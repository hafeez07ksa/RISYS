-- ============================================================
-- RISYS — fixes from the 4 Dec 2026 code audit
--
--   1. Documents are a title within one framework and control, so the same
--      file name uploaded for two controls is two documents, not two versions.
--   2. Vector search keeps scanning until it has the workspace's rows
--      (hnsw.iterative_scan), so a workspace's recall does not fall as
--      other workspaces add documents.
--   3. Memberships: clients cannot insert them at all (invitations and the
--      console create them through SECURITY DEFINER functions), and an admin
--      cannot promote anyone — themselves included — to owner.
--   4. Workspaces are created only from the console: the client insert policy
--      and create_organization() are withdrawn.
--   5. app_settings (n8n placeholders, readable without signing in) is dropped;
--      nothing reads it.
--
-- Run after 20261204120200_document_versions.sql. Idempotent.
-- ============================================================

-- ── 1. Document identity: title within framework and control ────────────────
alter table public.documents drop constraint if exists documents_org_id_title_key;
create unique index if not exists documents_org_scope_title_key
  on public.documents (org_id, framework, control_id, title) nulls not distinct;

create or replace function public.add_document_version(
  p_org             uuid,
  p_document_id     uuid,
  p_title           text,
  p_framework       text,
  p_control_id      text,
  p_storage_path    text,
  p_file_name       text,
  p_sha256          text,
  p_uploaded_by     uuid,
  p_embedding_model text,
  p_chunks          jsonb
)
returns public.document_versions
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_doc uuid;
  v_cur public.document_versions;
  v_new public.document_versions;
begin
  if p_document_id is not null then
    select id into v_doc from documents where id = p_document_id and org_id = p_org;
    if not found then raise exception 'Document not found'; end if;
  else
    insert into documents (org_id, title, framework, control_id, created_by)
    values (p_org, p_title, p_framework, p_control_id, p_uploaded_by)
    on conflict (org_id, framework, control_id, title) do update set title = excluded.title
    returning id into v_doc;
  end if;

  select * into v_cur from document_versions
   where document_id = v_doc and superseded_at is null for update;
  if found and v_cur.sha256 = p_sha256 then
    return v_cur;
  end if;
  if found then
    update document_versions set superseded_at = now() where id = v_cur.id;
  end if;

  insert into document_versions (document_id, org_id, version_no, storage_path, file_name, sha256,
                                 embedding_model, uploaded_by)
  values (v_doc, p_org, coalesce(v_cur.version_no, 0) + 1, p_storage_path, p_file_name, p_sha256,
          p_embedding_model, p_uploaded_by)
  returning * into v_new;

  insert into document_chunks (version_id, org_id, page, section, seq, text, embedding)
  select v_new.id, p_org, (c->>'page')::int, c->>'section', (c->>'seq')::int, c->>'text', (c->'embedding')::text::vector
    from jsonb_array_elements(p_chunks) c;

  return v_new;
end;
$$;

revoke execute on function public.add_document_version(uuid, uuid, text, text, text, text, text, text, uuid, text, jsonb)
  from public, anon, authenticated;
grant execute on function public.add_document_version(uuid, uuid, text, text, text, text, text, text, uuid, text, jsonb)
  to service_role;

-- ── 2. Vector search per workspace (pgvector >= 0.8) ─────────────────────────
-- The HNSW index covers every workspace; without iterative scan the org filter
-- is applied to the first ef_search neighbours only, so a small workspace can
-- get few or no results once larger ones fill the index.
-- Loading pgvector first registers hnsw.* as user-settable; until then the
-- parameter is a placeholder only a superuser may set.
select '[1]'::extensions.vector;
alter function public.match_document_chunks(uuid, extensions.vector, integer, boolean)
  set hnsw.iterative_scan = 'relaxed_order';

-- ── 3. Memberships ───────────────────────────────────────────────────────────
-- No client insert: accept_invitation(), create/platform functions are SECURITY
-- DEFINER and add members themselves. The old policy let an admin add any user
-- with any role (owner included) without an invitation, and let anyone join a
-- workspace that had no members.
drop policy if exists members_insert on public.organization_members;

-- Owner stays owner, and nobody becomes one through an update — including an
-- admin editing their own row. my_role() reads the row as it was before the update.
alter policy members_update on public.organization_members
  using (is_org_admin(org_id) and (role <> 'owner' or user_id = auth.uid()))
  with check (role <> 'owner' or (user_id = auth.uid() and my_role(org_id) = 'owner'));

-- ── 4. Workspaces come from the console only ─────────────────────────────────
drop policy if exists "org_insert" on public.organizations;

do $orgs$
declare r record;
begin
  for r in select p.oid::regprocedure as sig from pg_proc p
            where p.pronamespace = 'public'::regnamespace and p.proname = 'create_organization'
  loop
    execute format('revoke execute on function %s from public, anon, authenticated', r.sig);
  end loop;
end
$orgs$;

-- ── 5. Leftover settings table ───────────────────────────────────────────────
drop table if exists public.app_settings;
