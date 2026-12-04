-- ============================================================
-- Documents, their versions, and searchable chunks (RAG).
--
-- A new upload of the same document never overwrites the old one: it becomes a
-- new version and the previous version is marked superseded. Old versions keep
-- their chunks, so an approved review stays provable against the exact bytes it
-- approved (evidence_reviews.document_sha256 = document_versions.sha256), and the
-- assistant can say what changed between versions.
--
-- Members read their organisation's rows under RLS. Nothing is written by
-- clients: ai-gateway writes through add_document_version() with the service
-- role, after checking the caller is a compliance writer.
-- ============================================================

create extension if not exists vector with schema extensions;

create table if not exists public.documents (
  id          uuid primary key default gen_random_uuid(),
  org_id      uuid not null references public.organizations(id) on delete cascade,
  title       text not null,
  framework   text,
  control_id  text,
  created_by  uuid references auth.users(id),
  created_at  timestamptz not null default now(),
  unique (org_id, title)
);

create table if not exists public.document_versions (
  id               uuid primary key default gen_random_uuid(),
  document_id      uuid not null references public.documents(id) on delete cascade,
  org_id           uuid not null references public.organizations(id) on delete cascade,
  version_no       integer not null,
  storage_path     text not null,                 -- in the compliance-evidence bucket
  file_name        text not null,
  sha256           text not null,
  embedding_model  text not null,
  uploaded_by      uuid references auth.users(id),
  uploaded_at      timestamptz not null default now(),
  superseded_at    timestamptz,                   -- null = the current version
  unique (document_id, version_no)
);

-- At most one current version per document.
create unique index if not exists document_versions_current_idx
  on public.document_versions (document_id) where superseded_at is null;
create index if not exists document_versions_sha_idx on public.document_versions (org_id, sha256);

create table if not exists public.document_chunks (
  id          uuid primary key default gen_random_uuid(),
  version_id  uuid not null references public.document_versions(id) on delete cascade,
  org_id      uuid not null references public.organizations(id) on delete cascade,
  page        integer,
  section     text,                                -- heading path from Docling, e.g. 'Backup Policy › 2. Retention'
  seq         integer not null,
  text        text not null,
  embedding   extensions.vector(1024) not null  -- intfloat/multilingual-e5-large ("passage: " prefix)
);

create index if not exists document_chunks_version_idx on public.document_chunks (version_id, seq);
create index if not exists document_chunks_embedding_idx
  on public.document_chunks using hnsw (embedding extensions.vector_cosine_ops);

-- ============================================================
-- Row Level Security: members read, nobody writes directly.
-- ============================================================

do $policies$
declare t text;
begin
  foreach t in array array['documents', 'document_versions', 'document_chunks'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists %I on public.%I', t || '_member_read', t);
    execute format('create policy %I on public.%I for select to authenticated using (public.is_org_member(org_id))',
                   t || '_member_read', t);
    execute format('drop policy if exists tenant_active_guard on public.%I', t);
    execute format('create policy tenant_active_guard on public.%I as restrictive for all to public
                    using (org_id is null or public.is_org_active(org_id))
                    with check (org_id is null or public.is_org_active(org_id))', t);
  end loop;
end
$policies$;

-- ============================================================
-- Writing a version (service role only, called by ai-gateway).
-- One transaction: find or create the document, supersede the current version,
-- add the new one with its chunks. The same bytes again are a no-op.
-- ============================================================

create or replace function public.add_document_version(
  p_org             uuid,
  p_document_id     uuid,       -- an existing document, or null to find/create by title
  p_title           text,
  p_framework       text,
  p_control_id      text,
  p_storage_path    text,
  p_file_name       text,
  p_sha256          text,
  p_uploaded_by     uuid,
  p_embedding_model text,
  p_chunks          jsonb       -- [{ page, section, seq, text, embedding: [1024 floats] }]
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
    on conflict (org_id, title) do update set title = excluded.title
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

-- ============================================================
-- Search, run as the asking user: security invoker, so RLS decides what is visible.
-- Returns candidates; ai-gateway reranks them (bge-reranker-v2-m3) and keeps the best.
-- ============================================================

create or replace function public.match_document_chunks(
  p_org                uuid,
  p_embedding          extensions.vector(1024),
  p_count              integer default 8,
  p_include_superseded boolean default false
)
returns table (chunk_id uuid, document_id uuid, title text, version_id uuid, version_no integer,
               current boolean, page integer, section text, text text, similarity real)
language sql
stable
security invoker
set search_path = public, extensions
as $$
  select c.id, d.id, d.title, v.id, v.version_no, v.superseded_at is null, c.page, c.section, c.text,
         (1 - (c.embedding <=> p_embedding))::real
    from document_chunks c
    join document_versions v on v.id = c.version_id
    join documents d on d.id = v.document_id
   where c.org_id = p_org
     and (p_include_superseded or v.superseded_at is null)
   order by c.embedding <=> p_embedding
   limit least(greatest(p_count, 1), 50);
$$;

revoke execute on function public.match_document_chunks(uuid, extensions.vector, integer, boolean) from public, anon;
grant execute on function public.match_document_chunks(uuid, extensions.vector, integer, boolean) to authenticated;

-- ============================================================
-- Approved reviews whose document has since had a new version: review again.
-- ============================================================

create or replace view public.stale_evidence_reviews with (security_invoker = true) as
select r.id            as review_id,
       r.org_id,
       r.framework,
       r.requirement_id,
       d.id            as document_id,
       d.title         as document_title,
       v.version_no    as reviewed_version,
       cur.version_no  as current_version,
       cur.uploaded_at as current_uploaded_at
  from evidence_reviews r
  join document_versions v   on v.org_id = r.org_id and v.sha256 = r.document_sha256 and v.superseded_at is not null
  join documents d           on d.id = v.document_id
  join document_versions cur on cur.document_id = v.document_id and cur.superseded_at is null
 where r.status = 'approved'
   and not exists (  -- the current version itself was approved later
         select 1 from evidence_reviews r2
          where r2.org_id = r.org_id and r2.document_sha256 = cur.sha256 and r2.status = 'approved');

grant select on public.stale_evidence_reviews to authenticated;
