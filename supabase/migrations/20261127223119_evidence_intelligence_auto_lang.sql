-- Evidence Intelligence — background processing: the language RISYS writes in.
-- Files are queued by trigger (default English). Right after uploading, the
-- browser tells the queue which language the person reads RISYS's notes in.
-- Only for the uploader's own jobs that have not started yet.
create or replace function public.set_evidence_ai_lang(p_evidence uuid, p_lang text)
returns integer language plpgsql security definer set search_path = public as $$
declare n integer;
begin
  if p_lang not in ('en', 'ar') then raise exception 'Unknown language'; end if;
  update evidence_ai_jobs set lang = p_lang
   where evidence_id = p_evidence and status = 'queued' and attempts = 0
     and requested_by = auth.uid() and is_org_member(org_id);
  get diagnostics n = row_count;
  return n;
end $$;
revoke all on function public.set_evidence_ai_lang(uuid, text) from public, anon;
grant execute on function public.set_evidence_ai_lang(uuid, text) to authenticated;
