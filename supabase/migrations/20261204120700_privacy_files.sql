-- ============================================================
-- RISYS — copies of SDAIA breach notifications are privacy records
--
-- The breach page stored the copy of what was sent to SDAIA (PDPL Art. 24(3))
-- in <org>/library/evidence/, where compliance_evidence_read lets every member,
-- viewers included, open it, and the evidence-library delete policy let its
-- uploader delete it. Breach records themselves are limited to can_read_privacy.
--
-- Now: the copy goes to <org>/privacy/breaches/ (src/lib/policies.js
-- uploadPrivacyFile), which only privacy readers (compliance writers and
-- auditors) can open, and which no client can delete. Uploads keep using
-- compliance_evidence_upload (compliance writers), the role that records the
-- notification. No breach copy existed before this change.
--
-- Run after 20261204120600_delete_organization_complete.sql. Idempotent.
-- ============================================================

-- Members keep reading the bucket, except the privacy folder.
drop policy if exists compliance_evidence_read on storage.objects;
create policy compliance_evidence_read on storage.objects for select to authenticated
  using (bucket_id = 'compliance-evidence'
         and (storage.foldername(name))[2] is distinct from 'privacy'
         and public.is_org_member(public.storage_object_org(name)));

drop policy if exists compliance_evidence_privacy_read on storage.objects;
create policy compliance_evidence_privacy_read on storage.objects for select to authenticated
  using (bucket_id = 'compliance-evidence'
         and (storage.foldername(name))[2] = 'privacy'
         and public.can_read_privacy(public.storage_object_org(name)));
