# 4 December 2026 — document versions, audit hardening, one AI evidence system

**Not yet applied to Tokyo.** Apply through the Supabase MCP in version order (120200 → 120800), then rename each file to the version the MCP applied. **Never `db push`.**

| Version | Name | What it does |
|---|---|---|
| 20261204120200 | document_versions | `documents`, `document_versions`, `document_chunks` (pgvector, multilingual-e5-large); `add_document_version()` (service role only); `match_document_chunks()` (as the caller, under RLS). A new upload of a document becomes a new version; the old one is kept and marked superseded. |
| 20261204120300 | audit_hardening | **Document identity:** title within framework and control.<br>**Search:** vector search keeps scanning for the workspace's rows (`hnsw.iterative_scan`).<br>**Membership:** no client inserts; nobody is promoted to owner through an update.<br>**Workspaces:** created only from the console (`org_insert` dropped, `create_organization` revoked).<br>**`app_settings`:** dropped. |
| 20261204120400 | evidence_check_status | **`approve_evidence_check(check, next_review)`:** a second person turns RISYS's check of an *accepted* library item into the requirement's compliance status. Mapping: supports → compliant, partly → partial, does not support → not compliant.<br>**`extraction_method`:** may be `ocr`. |
| 20261204120500 | member_wide_policies | **`next_ref()`** runs with elevated rights and checks membership; clients lose direct access to `org_counters`.<br>**Notifications:** only members who can write, only to a member of the same workspace, links only to `/app/…`.<br>**`finding_triage`:** members read, compliance writers write; tenant guard added. |
| 20261204120600 | delete_organization_complete | `policy_versions_guard` lets a platform admin delete a suspended company's versions. Before this, deleting any company with a published policy failed. |
| 20261204120700 | privacy_files | Breach-notification copies live in `<org>/privacy/breaches/`, readable only by privacy readers (compliance writers, auditors); members' bucket read excludes that folder. |
| 20261204120800 | platform_audit_actor_no_fk | `platform_audit_log.actor_id` loses its foreign key to `auth.users`. Its `on delete set null` was an update, which the append-only log refuses, so nobody who had used the console could be deleted. The ID and `actor_email` stay on the row. |

Each file is idempotent. They were tested in a throwaway Supabase Postgres 17 container (pgvector 0.8.2): every file applied twice with no error, and 26 behaviour tests passed (see `AUDIT_FIXES_2026-12-04.md`, Section 5).

## The approval rules (all in the database)

| Rule | Message when refused |
|---|---|
| Compliance writers only (admin, owner, risk manager, compliance officer) | Only compliance officers, risk managers and admins can set a compliance status |
| Workspace active | This workspace is not active |
| Item accepted, not replaced | Accept the evidence first… / This evidence was replaced… |
| Not the person who added the item or asked for the check | Another compliance officer, risk manager or admin must approve this… |
| File still in the item, item still linked to the requirement | That file is no longer part of this evidence / The evidence is no longer linked… |
| Newest check for that file and requirement | RISYS has checked this file again since… |
| No reviewer disagreed with any condition | A reviewer disagreed with this check… |
| Verdict is not "not relevant" | RISYS found this file not relevant… |
| "Compliant" refused while the connectors measure the control as failing | The connector measures this control as failing… |
| A not-applicable requirement is left alone | This requirement is marked not applicable |

**What gets recorded:**
- **Evidence:** written to `compliance_evidence` with `answers.source = 'library'`, plus the item, check, verdict and approver. This is the same pattern a published policy uses.
- **Status:** the requirement's status points to that evidence.
- **Review date:** taken from the approval if given, otherwise from the item's `valid_until`; with neither, the existing date is kept.
- **Audit:** logged as `evidence_check.status_approved`, with the old and new status.

## Removed before reaching Tokyo

`evidence_reviews`, `decide_evidence_review()`, `org_expected_evidence` and `stale_evidence_reviews` belonged to the separate Evidence Review pipeline. That pipeline was merged into Evidence Intelligence on 4 Dec. These objects were never applied to Tokyo, so nothing needs dropping there.
