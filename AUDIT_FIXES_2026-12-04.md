# RISYS — audit fixes and one AI evidence system, 4 December 2026

**Branch:** `feat/ai-evidence-review`, after merging `feat/evidence-intelligence`.

**Scope:**
1. Resolve the merge conflict.
2. Audit the code against `project-description-2026-12-03.md`, and fix each finding or record why not.
3. Merge Sufiyan's Evidence Review into Hafeez's Evidence Intelligence, so there is one AI evidence system.

Nothing here is committed or deployed yet; Section 8 lists the steps.

**Hafeez needs to review Section 3 before this is deployed.** It changes his Evidence Intelligence: a second person can now set a compliance status from a RISYS check, where before checks were advice only.

---

## 1. Summary

| | |
|---|---|
| Audit findings fixed in code | 25 (17 in the first round, 8 in the second) |
| Duplicate AI evidence pipeline | Removed. Its useful parts are now in Evidence Intelligence. |
| Still to decide | 2 (Section 6) |
| Deferred, with reason | 3 (Section 6) |
| Migrations (in order) | Six, `20261204120200` to `20261204120700` (notes: `supabase/MIGRATIONS_2026-12-04.md`) |
| Tests | 26 database behaviour tests (run outside the repo, Section 7), 3 new Python tests |

**The most serious problems:**
- **AI calls that ignored the AI switch.** Two paths sent client documents to an AI model whether or not AI was on for the workspace.
- **Admin to owner.** An admin could make themselves owner.
- **Open workspaces.** Any signed-in user could create a workspace, or join one that had no members.

All three are closed. Tests show each hole existed before the fix and is gone after it.

---

## 2. Merge resolution (`feat/evidence-intelligence` → `feat/ai-evidence-review`)

| File | Resolution |
|---|---|
| `supabase/functions/ai-gateway/index.ts` | Both branches created this file. Hafeez's version (Ask RISYS + Evidence Intelligence) stays the entry point. Sufiyan's document code (`action: 'ingest' \| 'ask'`) moved into **`ai-gateway/documents.ts`**, and `index.ts` routes to it. The two dispatch on different fields (`feature` and `action`), so neither can catch the other's requests. |
| `src/features/compliance/ComplianceControlPage.jsx` | Takes the framework-aware imports. Keeps `DocumentVersionsPanel`. |
| `src/locales/ar.json`, `.gitignore`, `supabase/config.toml` | Both sides kept. |

The merge also brings in `pdf-lib` and `fflate`, so run **`npm install`** after pulling.

---

## 3. One AI evidence system

### Before

| | Evidence Review (Sufiyan) | Evidence Intelligence (Hafeez) |
|---|---|---|
| Where | One requirement page | Evidence library, every framework |
| When | On a click | Automatically after upload |
| Checks against | Conditions **sent by the browser** | Conditions on the server (`conditions.json`) |
| Result | A second person approves, and the status changes | Advice only; the status never changes |
| Scanned PDFs | OCR (Python service) | "Unreadable" |
| Running on Tokyo | No | Yes (Test workspace) |

### After

**Evidence Intelligence is the one system.** It reads, maps and checks every library file automatically, against conditions held on the server. Three changes bring in what Evidence Review did:

1. **A second person sets the status.** This was decided by Sufiyan on 4 Dec.
   - **Where:** on an *accepted* evidence item, each check has an **Approve status** action.
   - **What it does:** calls `approve_evidence_check()`, which sets the requirement's compliance status from RISYS's verdict: supports → compliant, partly → partial, does not support → not compliant.
   - **Rules:** all enforced in the database; see `supabase/MIGRATIONS_2026-12-04.md` for the full list. The main ones:
     - compliance writers only, in an active workspace
     - not the person who added the evidence or asked for the check
     - the newest check only, and no reviewer disagreement on any condition
     - "compliant" is refused while the connectors measure the control as failing
     - a not-applicable requirement is left alone
   - **Record:** the evidence goes on record the way a published policy's does, and the change is audited.
   - **Review date:** defaults to the item's "valid until".
2. **Scanned PDFs are read with OCR.** When the AI service is configured (`RISYS_AI_URL`), a PDF without a text layer is sent to its new `/v1/extract` endpoint, which OCRs it in English and Arabic. Without the service, it stays "unreadable" as before.
3. **Approved library evidence shows on the requirement page:** "Evidenced by library item EVD-… · checked by RISYS, approved by …".

**Removed:** the duplicate pipeline was never applied to Tokyo, so nothing live is lost. It is in git history (commit `2c606ae`).

| Removed item | Files |
|---|---|
| The review function and its tests | `supabase/functions/evidence-review/` |
| The Dify workflow | `tools/dify/` |
| Its tools | `tools/evidence-review-check.mjs`, `tools/import_expected_evidence.py` |
| The requirement-page panel and its helper library | `AiEvidenceReviewPanel.jsx`, `src/lib/evidenceReview.js` |
| Its hook | `useEvidenceReviews` |
| Its database objects | `evidence_reviews`, `decide_evidence_review()`, `org_expected_evidence`, `stale_evidence_reviews` |
| Its Python endpoint and code | `/v1/evidence-review` and `ai-service/app/review.py`; the two shared helpers moved to `app/llm.py` |

**The browser no longer supplies the conditions a status is based on:** Evidence Intelligence takes them from the server. That was the open security point about review conditions; it is now closed.

**Kept as they are:** document versions and the document assistant (`ai-gateway/documents.ts`, `DocumentVersionsPanel`). Both still work on checklist uploads (per-control files), not on library items. **Next step:** index library files the same way, so versions and search cover the library (Section 6).

---

## 4. Audit fixes

### High

| # | Problem | Fix | Files |
|---|---|---|---|
| 1 | **The AI switch was bypassed.**<br>• The Evidence Review function and the document assistant / ingest never checked `ai_settings`, the region, or the daily limit.<br>• Neither wrote to `ai_requests`.<br>• Every upload called `ingest` automatically. | **Server:**<br>• Document ingest and ask now call the same `enforceAiPolicy()` as Ask RISYS and Evidence Intelligence, before any file is read.<br>• Every request, refusal and failure is logged in `ai_requests` (`document_ingest`, `document_ask`).<br>• The review function was removed (Section 3).<br>**Browser:** the Documents panel and automatic ingest appear or run only when `VITE_ASK_RISYS` is set **and** AI is on for the workspace. | `ai-gateway/documents.ts`<br>`ComplianceControlPage.jsx`<br>`hooks/useCompliance.js` |
| 2 | **A failing measurement could be bypassed.** "Cannot be made compliant while the connectors measure it as failing" was enforced only in the browser. | Enforced in the database, in `approve_evidence_check()`. | migration `…120400` |
| 3 | **Any signed-in user could create a workspace.** `create_organization()` was still granted to everyone, and the `org_insert` policy was never dropped. | **Database:** `org_insert` dropped; every `create_organization` overload revoked. Workspaces come only from the console.<br>**Frontend:** the dead `OnboardingPage.jsx` and the unused `useOrg.js` are deleted. | migration `…120300`<br>`src/features/onboarding/`<br>`src/hooks/useOrg.js` |
| 4 | **An admin could promote themselves to owner.** | **Updates:** `members_update` allows `owner` only for someone already owner; owners can still edit their own row.<br>**Inserts:** client inserts are removed (see #5). Before, an admin could add any user as owner without an invitation. | migration `…120300` |

### Medium

| # | Problem | Fix | Files |
|---|---|---|---|
| 5 | **Anyone could join a workspace with no members.** | `members_insert` dropped. Invitations and the console add members through SECURITY DEFINER functions; no browser code inserts memberships. | migration `…120300` |
| 6 | **Unrelated files became versions of one document.** "Policy.pdf" uploaded for two controls became versions 1 and 2 of one document. | A document is its title **within one framework and control**: unique `(org_id, framework, control_id, title) nulls not distinct`. | migration `…120300`<br>`ai-gateway/documents.ts` |
| 7 | **Suspended workspaces could still approve.** | `approve_evidence_check()` refuses in a workspace that is not active. The old review tables went with the merge. | migration `…120400` |
| 8 | **Approval could wipe the review date.** | The date comes from the approval if given, else from the item's "valid until", else the existing date is kept. | migration `…120400` |
| 9 | **Files of 10–25 MB failed after downloading.** | Gone with the review pipeline. The remaining limits are 15 MB (Evidence Intelligence) and 10 MB (AI service: OCR and documents). A scanned PDF over 10 MB stays "unreadable". | — |
| 10 | **Search would degrade for small workspaces.** The workspace filter was applied after the nearest-neighbour cut. | `match_document_chunks` runs with `hnsw.iterative_scan = relaxed_order` (pgvector ≥ 0.8). | migration `…120300` |
| 11 | **The document assistant could give ungrounded answers.** One real quote let invented statements through. | **One invented or unknown citation now voids the whole answer.** The prose between citations is still not checked (marked `ponytail:` in the code). | `ai-service/app/agent.py` |
| 12 | **The migrations would apply in the wrong order.** They were dated 25–27 Oct, before Tokyo's latest. | Renamed to sort after Tokyo's head. | `supabase/migrations/` |

### Low

| # | Problem | Fix | Files |
|---|---|---|---|
| 13 | **Error text leaked to the browser.** `errorResponse` sent raw internal messages from every edge function. | **Unexpected errors** return a generic message and are logged on the server.<br>**Deliberate errors** still say what went wrong. | `_shared/auth.ts` |
| 14 | **The Jira webhook accepted tokens with no expiry.** | `exp` is required. | `_shared/auth.ts` |
| 15 | **`app_settings` was readable without signing in.** It held only n8n placeholders, and nothing reads it. | Dropped. | migration `…120300` |
| 16 | **Arabic coverage was 99%.** | **100% (4,184 strings)**, including the new approval strings. | `src/locales/ar.json` |
| 17 | **npm dependencies had known vulnerabilities.** | `npm audit fix` (non-breaking updates only). | `package-lock.json` |
| — | **8 type errors in the original document code.** | Fixed. **Every edge function passes `deno check`.** | `ai-gateway/documents.ts`<br>`ai-gateway/diff.ts` |

### Second round (open items from the project description and bug register)

| # | Problem | Fix | Files |
|---|---|---|---|
| 18 | **Three policies still let any member write.**<br>• `org_counters_all`: any member, viewers included, could rewrite or reset reference counters (RSK-, EVD-, POL-…).<br>• `notif_insert_org`: any member could send anyone a notification with any text and any link.<br>• `finding_triage_all`: any member could triage, edit or delete finding decisions. | **Counters:** `next_ref()` runs with elevated rights and checks membership; clients have no access to the counters.<br>**Notifications:** writers only, to a member of the same workspace, in-app links only.<br>**Triage:** members read, compliance writers (the roles with `findings.triage`) write. | migration `…120500` |
| 19 | **Deleting any company with a published policy failed.** The policy-version guard refused, with no exception for a company being deleted. | The guard uses the same exception as the privacy registers: a platform admin deleting a suspended company. | migration `…120600` |
| 20 | **A deleted company's files were never deleted.** Supabase refuses SQL deletes on storage, and the error was swallowed, so files stayed in every bucket. | New edge function **`platform-purge-files`**: removes `<org>/…` from all four buckets through the Storage API. Platform admins only, and only for a company whose deletion is in `platform_audit_log`. The console calls it after the deletion, and says so if it fails. | `supabase/functions/platform-purge-files/`<br>`hooks/usePlatform.js`<br>`config.toml` |
| 21 | **Breach-notification copies were readable by every member,** viewers included, and deletable by their uploader. They were kept in the evidence-library folder, but they contain personal data, and PDPL Art. 24(3) requires keeping them. | Stored in `<org>/privacy/breaches/`. Only privacy readers (compliance writers, auditors) can open them; no client can delete them. | migration `…120700`<br>`lib/policies.js`<br>`privacy/BreachPages.jsx` |
| 22 | **"Waiting on you" details stayed English in Arabic** ("Version 3", "SDAIA due in 5 h", "Critical · exception"). | `src/lib/workDetail.js` translates the known shapes and keeps the numbers. Checked by `npm run test:work-detail`, which is part of `npm run check`. | `lib/workDetail.js`<br>3 pages<br>`ar.json` |
| 23 | **Google Fonts were blocked by the CSP,** so production fell back to system fonts. | Self-hosted: `src/styles/fonts.css`. It reuses the PDF report fonts, plus IBM Plex Mono (OFL licence saved next to them). No request leaves for Google. | `styles/fonts.css`<br>`index.html`<br>`assets/fonts/` |
| 24 | **Misspelled `piggybakcsOn`** (bug register B6), with a two-spelling workaround. | Renamed `piggybacksOn` everywhere; workaround removed. | `lib/constants.js`<br>`lib/findings.js`<br>2 settings files |
| 25 | **Leftover `SentrixLogo.jsx`.** | Deleted; it was not used anywhere. | — |

---

## 5. Decisions taken (4 Dec)

| Decision | By |
|---|---|
| A second person's approval sets the compliance status. **Update project description §23.6** ("today: never") to match. | Sufiyan |
| Merge the two AI evidence systems into Evidence Intelligence (Section 3) | Sufiyan |
| The AI service (`ai-service`) runs as a Docker container on OCI, on the same Docker network as the edge-functions container, with no published port. On Tokyo, `RISYS_AI_URL` stays unset: OCR, document versions and the assistant are off, and everything else works. | Sufiyan |

---

## 6. Still open

### For a decision
1. **Hafeez's sign-off on Section 3.** This changes his live design. Until now, Evidence Intelligence checks never changed a status.
2. **The migration chain cannot be replayed from scratch.** Early migrations depend on catalogue tables loaded outside migrations, and the legacy `00x_` files run out of order. Move day copies the database, so it is not blocking, but a fresh database (disaster recovery, a new region) needs a schema baseline.

### Next build step
**Versions and search for the library.** Index library files into `document_chunks` during the background worker's read step, and treat superseding an item as a new version. The document assistant and stale-approval flags would then cover the library, not only checklist uploads.

### Deferred, with reason

| Item | Why it was not changed |
|---|---|
| **Invitation tokens stored in plain text** | `send-email` rebuilds the link from the stored token, by design: the browser never supplies email content. Hashing tokens means redesigning invitation email and "copy link". Only workspace admins and the service role can read the column. |
| **`react-router` 6.x advisory (high)** | The fix is v7, a major upgrade.<br>• **Open redirect:** the app never navigates to a path taken from the URL.<br>• **Constructor injection:** needs server rendering, which the app does not use. |
| **`i18next`, `esbuild` / Vite (moderate)** | Major upgrades.<br>• **i18next:** the issue needs attacker-supplied resources; RISYS ships its own.<br>• **esbuild:** affects the dev server only. |

---

## 7. How it was verified

| Check | Result |
|---|---|
| **Database behaviour tests.**<br>A throwaway Supabase Postgres 17 container (pgvector 0.8.2), with stubs of the tables these migrations touch. | **Before the migrations:** 6 of 6 membership/workspace/settings holes reproduced.<br>**After:** 26 of 26 pass. That includes all 6 holes closed, document identity per control, and vector search callable as a signed-in user.<br>**All 16 approval rules pass:**<br>• who may approve, and four eyes<br>• pending and superseded items<br>• older and disputed checks<br>• not-relevant verdicts and not-applicable requirements<br>• suspended workspace<br>• failing measurement: "compliant" refused, "partial" allowed<br>• review date from "valid until"<br>• evidence record and audit<br>• no call without signing in<br>• OCR allowed as a reading method |
| **Migration idempotency** | Each migration applied twice with no error. |
| **Bug caught by testing** | `ALTER FUNCTION … SET hnsw.iterative_scan` is refused for `postgres` until pgvector is loaded in the session. **It would have failed on Tokyo.** Fixed. |
| `npm run check` | 61 gate tests and 10 work-detail checks pass; RTL check passes. |
| `npm run check:i18n` | 100% (4,185 / 4,185). |
| `npm run build` | App and console build. |
| `deno check` (Deno 2.5.6) | All 14 edge functions pass. |
| `pytest` (ai-service) | 29 passed, including OCR of a scanned page and the invented-citation tests. |

**Not verified:**
- **On Tokyo:** the migrations are not applied there yet.
- **Live:** the Approve status action has not been clicked in a running app; the database function behind it is fully tested.
- **A real Jira webhook:** `exp` is now required.
- **A real OCR run:** Tesseract inside the Docker image; the test replaces it.
- **The Approve status action and breach upload in a running app:** the database rules behind both are tested.

**Two-tenant isolation test (project description §12), now run.** On the full local schema, inside a rolled-back transaction, workspace A's owner tried workspace B's data:
- **Tables:** in **all 102 tables with `org_id`**, A could not read, insert, update or delete any of B's rows.
- **Storage:** B's files were invisible, and A could not write into B's folder.
- **Functions:** all 30 that take a workspace ID refused, returned nothing, or returned "not a member".

**Company deletion, run end to end** through the API, Auth and Storage:
- **Rows:** every row of the company is gone.
- **Files:** the purge removed all of the company's files, including those in subfolders.
- **Refusals:** the purge is refused while the company exists, and for anyone who is not a platform admin.

**Found and fixed:** a user who had acted in the platform console could never be deleted. The `on delete set null` on `platform_audit_log.actor_id` is an update, and the append-only log refused it. Migration `…120800` drops that foreign key, so the log rows stay unchanged and keep the actor's ID and email. Tested locally: the delete failed before the migration and works after it, and the migration runs twice without error.

---

## 8. Commit and deploy

**Commit the merge and the work separately.** The index currently holds only the merge resolution.

```
git commit
git add -A AUDIT_FIXES_2026-12-04.md ASK_RISYS_AI_BACKEND.md ai-service package.json package-lock.json src supabase/config.toml supabase/functions tools supabase/MIGRATIONS_2026-10-25.md supabase/MIGRATIONS_2026-12-04.md "supabase/migrations/2026102*" "supabase/migrations/202612041*"
git commit -m "feat: one AI evidence system; audit fixes 4 Dec"
```

`supabase/migrations/001_initial_schema.sql` had an unrelated local edit before this work; it is in neither commit.

**Deploy order:**
1. **Hafeez reviews Section 3.**
2. **Apply the six migrations through the Supabase MCP, in order:** `…120200` to `…120700`. Rename each file to the version the MCP applied. **Never `db push`.**
3. **Redeploy all edge functions, including the new `platform-purge-files`.** All of them use `_shared/auth.ts`. There is no `evidence-review` function to deploy any more.
4. `npm install`, `npm run check`, `npm run deploy`.
5. **After deploy:**
   - Send one test Jira webhook.
   - On Test, accept an evidence item as a second person, and approve one of its checks.
   - Confirm the Documents panel is hidden where AI is off.
6. **OCI move day:**
   - Copy the whole `ai-gateway` folder (it now includes `documents.ts`, `diff.ts`).
   - Run `ai-service` in Docker on the edge-functions network as container `risys-ai-service` (see `docker-compose.yml`, which does the same locally).
   - Set `RISYS_AI_URL=http://risys-ai-service:8090` and `RISYS_AI_SECRET` for the functions, and `RISYS_AI_SECRET` and `GROQ_API_KEY` for the container.
   - Check free memory first.
