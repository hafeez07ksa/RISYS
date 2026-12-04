# 4 December 2026 — document versions, audit hardening, one AI evidence system, AI features, SAMA CSF

**Not yet applied to Tokyo.** Apply through the Supabase MCP in version order (120200 → 120800, then 130000 → 150100), then rename each file to the version the MCP applied. **Never `db push`.**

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

## Later on 4 December: AI features and SAMA CSF

Same rule: **not yet applied to Tokyo**. Apply them after `120800`, in this order.

| Version | Name | What it does |
|---|---|---|
| 20261204130000 | ai_activity_and_drafts | **AI-4:** `ai_activity()` lets owners, admins and auditors see every AI request on their workspace: who asked, which feature, which model, where it was processed, tokens, outcome and the decision. `platform_get_ai_settings()` also returns where the last request ran.<br>**`ai_drafts`:** one table for AI proposals (AI-5 policy drafting, AI-6 translation, AI-9 risk analysis). ai-gateway writes it (service role); a person decides through `decide_ai_draft()`. A proposal never changes a record by itself. |
| 20261204140000 | sama_csf_framework | **SAMA CSF 1.0 becomes an active framework**, like ECC, CCC and PDPL. All 402 controls in `sama_csf` are scored.<br>**Scope:** `organizations.sama_in_scope`, set through `set_sama_scope()` and written to `audit_log`.<br>**Wiring:** `framework_requirements_v` and `org_frameworks()` include SAMA. An ECC → SAMA crosswalk gives findings SAMA keys, and ECC signals count for the SAMA controls they evidence. |
| 20261204150000 | ai_confidence | **AI-2:** a generated `confidence` column on `evidence_analyses`, `evidence_checks` and `evidence_suggestions`, worked out from verified quotes, so old rows get it too. `ai_drafts.confidence` is set by ai-gateway. Low confidence goes to `ai_needs_person` and is never mapped automatically (`worker.ts`). |
| 20261204150100 | my_work_ai_queue | `my_work()` gains the "Check an AI result" items: low-confidence AI results nobody has decided on. Otherwise it is unchanged from `20261117224148`. |

**Tested locally:** all four are applied to the local Supabase database (SAMA has 402 rows), and each was run a second time inside a rolled-back transaction. That second run caught one problem: `140000` added `sama_csf_control_id_key` with no existence check, so it failed when run again. It is now guarded and all four pass. They have not been through the throwaway-container behaviour tests.

**Deploy them together with** the matching `ai-gateway` code (`drafts.ts`, `index.ts`, `evidence.ts`, `check.ts`, `suggest.ts`, `worker.ts`) and the web app. For AI-1, set `GROQ_URL` on risys-ai and `AI_ENDPOINT` + `AI_PROCESSING_REGION=ksa` on ai-gateway together, once Groq's Saudi endpoint is live.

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
