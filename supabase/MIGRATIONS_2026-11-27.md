# Evidence Intelligence — phase 1 (27 November 2026)

**Read and understand one evidence file.** On an evidence-library item, "Read with RISYS" reads a file and shows what it is, a short summary, its key facts (version, dates, approver, owner, organisation, system, signature), each with the exact words it relied on, and problems a reviewer should check. It is advice only: it never accepts, returns or changes the item or any compliance status.

## 20261126205121_evidence_intelligence_p1

Applied to Tokyo through the Supabase MCP on 26 Nov 2026 (UTC). The file carries the applied version. **Do not `db push` it.** `supabase migration list` should show nothing pending.

| Part | What it adds |
|---|---|
| `evidence_analyses` | One row per reading of one file: status (`done` / `unreadable` / `failed`), `doc_type` (14 values), title, summary (+ language), document language, `details` (facts as `{value, quote, verified}`), `signed`, `is_draft`, `topics`, `quality_flags`, how it was read (method, pages, characters, partial), the extracted text (capped at 200,000 characters, for later phases), the `ai_requests` row, provider, model, region, who asked and when. Re-reading adds a row; the newest per file is shown. |
| Access | Members of the workspace read (same as the evidence item and its file). Clients cannot insert, update or delete; only the ai-gateway (service role) writes. Restrictive `tenant_active_guard`. Cascades when the evidence item is deleted. |

Tests: 10 checks in a rolled-back transaction before applying, all passed: service insert; bad status and doc type refused; a Test member reads; member insert, update and delete refused; another workspace sees nothing; anon refused; cascade on delete. Security advisor: nothing new.

## Edge function: `ai-gateway` (new files `evidence.ts`, `extract.ts`)

Feature `evidence_analyse` shares the Ask RISYS door: same session check, the workspace's `ai_settings` (on, mode, region), the same daily limit and the same `ai_requests` log (feature `evidence_analyse`). Ask RISYS is unchanged; `index.ts` only reads the body once and hands evidence requests to `evidence.ts`.

1. **Who:** owner, admin, risk manager, compliance officer and auditor for any item; anyone else only for items they added. Viewers who did not add an item cannot.
2. **Reads as the caller:** the item through RLS, and the file through storage policies, using the caller's JWT.
3. **Extraction in Deno (no Python):** PDF text layer (`npm:unpdf`), Word `.docx` and Excel `.xlsx` (unzipped with `npm:fflate`, no SheetJS), CSV / TXT / MD / JSON (UTF-8, falling back to Windows-1256). Images (PNG, JPEG, WebP, GIF, up to 4 MB) go to the vision model, which also transcribes the text.
4. **Unreadable** (saved with a reason, no model call): scanned PDF, unsupported type (.doc, .xls …), password-protected, over 15 MB, image over 4 MB, empty, damaged.
5. **Model:** text → `openai/gpt-oss-120b`; images → `qwen/qwen3.8-27b`. JSON answer; email addresses removed first; long documents send the start and the end (12,000 characters by default). The prompt treats file content as data, never instructions.
6. **Checks before saving:**
   - a fact is kept only if its quote is found in the file (ignoring case, spacing, Arabic diacritics, letter variants and Arabic-Indic digits);
   - a date must agree with its own quote (the year must appear in it);
   - "signed" needs a verified sign-off quote, or it becomes "unclear";
   - "review overdue" is decided by the server from a verified next-review date, never taken from the model;
   - unknown document types and flag codes are dropped.

**Optional function secrets** (all have defaults): `EVIDENCE_TEXT_MODEL`, `EVIDENCE_VISION_MODEL`, `EVIDENCE_MAX_MODEL_CHARS` (raise once off Groq's free tier), plus the existing `GROQ_API_KEY`, `AI_ENDPOINT`, `AI_PROCESSING_REGION`.

Tested locally with Deno: extraction of English PDF, scanned PDF, Arabic/English Word with header and table, Excel with two sheets, CSV and PNG; 14 result-shaping checks (invented quote dropped, mismatched date dropped, signature downgrade, overdue only from verified dates, Arabic-Indic digits); the provider call against a fake server (400 → retry without optional parameters, 429 → wait and retry, fenced JSON). `deno check` passes. **Not yet tested against Groq** (needs the rotated key).

## Frontend

- `src/features/evidence/EvidenceInsight.jsx` — the "Evidence insight" section (per file: Read with RISYS / Read again, reading state, result or the unreadable reason and how to fix it).
- `src/hooks/useEvidenceAnalysis.js` — reads `evidence_analyses`; asks through `ai-gateway`; sends the interface language so the summary and flag notes come back in Arabic or English.
- `EvidenceDetailPage.jsx` — shows the section when `VITE_ASK_RISYS=true` **and** AI is on for the workspace, and the item has files.
- Arabic: 56 new strings; coverage 100 % (3,988).
- With `VITE_ASK_RISYS=false`, and in the console build, none of this code is in the bundle (checked).

---

# Evidence Intelligence — phase 2 (27 November 2026)

**Check a file against a control.** For every requirement an evidence item is linked to, "Check" compares the file with that requirement's conditions and shows: an overall verdict (Supports / Partly supports / Does not support / Not relevant), each condition as Met / Partly met / Not met / Not in this file with a reason and its proof, and "To fully meet this requirement, add …". Reviewers agree or disagree per condition. Advice only: no compliance status, review, link or evidence item changes.

## 20261126224634_evidence_intelligence_p2

Applied to Tokyo through the Supabase MCP on 26 Nov 2026 (UTC). **Do not `db push` it.**

| Part | What it adds |
|---|---|
| `evidence_checks` | One row per check of one file against one requirement: verdict, summary (+ language), `conditions` (`{id, text, source, ref, status, reason, quote, verified}`), `missing`, `meta` (conditions downgraded because their quote was not found), the phase 1 analysis used, the `ai_requests` row, provider, model, region, who and when. Members read; only the ai-gateway writes. |
| `evidence_check_decisions` | One agree / disagree per (check, condition), with the AI's status at the time, an optional note (≤ 500), who and when. Members read; written only by `decide_evidence_check`. This is the AI quality measure (release gate ≤ 2 % rejected "met"). |
| `decide_evidence_check(p_check, p_condition, p_decision, p_note)` | SECURITY DEFINER. Compliance writers and auditors; refuses other roles, other workspaces, read-only or inactive workspaces, unknown conditions and other values; `null` clears; writes `audit_log` (`evidence.ai_check_reviewed`). |

Tests: 14 checks in a rolled-back transaction, all passed (service insert; bad verdict refused; member reads but cannot decide or insert; direct decision insert refused; admin agrees, changes to disagree with a note, clears; unknown condition and bad value refused; other workspace sees nothing and cannot decide; anon refused). Advisor: only the expected "authenticated can execute SECURITY DEFINER" note, as for every RPC.

## Edge function `ai-gateway` (new `check.ts`, `conditions.json`)

Feature `evidence_check`, same door and policy as phase 1 (`enforceAiPolicy` is now shared), logged as `evidence_check` in `ai_requests`.

1. **Who:** as phase 1 (owner, admin, risk manager, compliance officer, auditor; others only for items they added).
2. **Refuses** unless the item is linked to that requirement, and unless phase 1 has read the file (the page reads it first automatically).
3. **Conditions come from the server**, never the browser: `conditions.json`, generated by `node tools/build-evidence-conditions.mjs` from `src/data` — NCA "expected deliverables" (ECC, CCC) and the RISYS PDPL deliverables, plus the RISYS "evidence to keep" as context. Rule: the requirement's own deliverables; else its subcontrols' (round-robin so each subcontrol is represented); else its parent's; else the control text. At most 8 conditions; every "formal approval by the head of the organisation…" variant counts once. **Re-run the script whenever `src/data` changes.**
4. **Reuses the text read in phase 1** (no second download); long documents send start and end.
5. **Trust rules:** a condition counts as met / partly / not met only if its quote is found in the file — otherwise it becomes "Not in this file" and is counted in `meta.downgraded`. The overall verdict is computed by the server from the statuses, never taken from the model.

Phase 1 also changed: screenshots and system exports get no signature / approver flags; spreadsheets take period and date from sheet names and date columns; dropped facts are stored (hidden) for tuning.

Tested locally with Deno: `deno check` passes; 17 condition/verdict checks (ECC main control via subcontrols, capped and deduplicated, every subcontrol represented; ECC/CCC/PDPL deliverables; control-text fallback; real quote kept, invented quote downgraded; verdict rules; unanswered conditions), plus the 17 phase 1 shaping checks and 4 provider checks. **Not yet run against Groq.**

## Frontend

- `EvidenceInsight.jsx` rewritten: per-file status chip (Looks good / Needs attention / Can't read / Not read yet), summary, "Needs attention" box, key facts grid with a "Show proof" toggle, and a "Checked against linked requirements" block (verdict, x/y met, Check / Check again, expandable conditions with agree / disagree and a note on disagree, "To fully meet …"). **The model name and "processed outside Saudi Arabia" are no longer shown** (still recorded in `ai_requests`).
- `verdicts.jsx` (no AI imports) and `LibraryEvidencePanel.jsx`: the compliance requirement page now lists evidence-library items linked to the requirement, with their review state and, when AI is on, the latest verdict.
- `useEvidenceAnalysis.js`: `useEvidenceIntelligence` (analyses, checks, decisions; read, check, decide) and `useRequirementLibraryEvidence`.
- Arabic: coverage 100 % (4,008).

---

# Evidence Intelligence — phase 3 (27 November 2026)

**Find where a file belongs.** After RISYS reads a file it suggests the requirements the file is evidence for — "Where this file fits": each a **Strong match** or **Possible match**, with a reason and its proof. **Link** (one click) links the item to that requirement and immediately checks the file against it (phase 2). **Link all strong matches** does them in turn. **✕** marks a suggestion not relevant (undo available). Nothing is linked without a person clicking.

Also: **Read with RISYS now reads and then suggests** in one click; **evidence added from a requirement page** ("Add evidence for this requirement") is read, checked against that requirement and suggested automatically when you land on it (`?new=1`).

## 20261127011337_evidence_intelligence_p3

Applied to Tokyo through the Supabase MCP on 27 Nov 2026 (UTC). **Do not `db push` it.**

| Part | What it adds |
|---|---|
| `evidence_suggestions` | One row per "find matches" for one file: `suggestions` (`{framework, requirement_id, strength, reason, quote, verified, text, subdomain, rank}`), `meta` (frameworks in scope, the shortlist sent to the model with scores, dropped answers), the phase 1 analysis used, the `ai_requests` row, who and when. Members read; only the ai-gateway writes. |
| `evidence_suggestion_decisions` | linked / dismissed per (suggestion, requirement), with the strength at the time — the measure of suggestion quality. |
| `decide_evidence_suggestion(p_suggestion, p_framework, p_requirement, p_decision)` | SECURITY DEFINER. Same people who may link the item (compliance writers, or whoever added it). Refuses requirements that were not suggested, other workspaces, read-only workspaces, other values, and **"linked" unless the evidence_links row exists**. `null` clears. |

Tests: 13 checks in a rolled-back transaction, all passed.

## Edge function `ai-gateway` (new `suggest.ts`)

Feature `evidence_suggest`, same door and policy, logged as `evidence_suggest`.

1. **Scope:** NCA ECC; NCA CCC only with a CCC profile, and only tenant (`-T-`) controls for `cst`, provider (`-P-`) for `csp`; SDAIA PDPL only with a PDPL scope, and only the scored articles. Requirements already linked are left out.
2. **Shortlist (no AI):** BM25 keyword ranking over each requirement's text, subdomain name (weighted) and NCA deliverables, with GRC synonyms (MFA → multi-factor authentication, DMARC → email, EDR → malware/endpoint …). Subcontrols roll up to their main control. Top 14 go to the model.
3. **Model:** chooses only from the shortlist; strong / possible, reason, quote; at most 5.
4. **Trust rules:** ids not in the shortlist are dropped (recorded in `meta.dropped`); "strong" needs a quote found in the file, otherwise it becomes "possible".

Tested with the real requirement texts from Tokyo (734) and the five real phase 1 results: **the expected requirements were in the shortlist 8 of 8** (access policy → ECC 2-2-1 / 2-2-3; draft backup policy → ECC 2-9-1 / 2-9-3; Arabic email policy → ECC 2-4-1 / 2-4-3; access review export and Conditional Access screenshot → ECC 2-2-3), with CCC 2-2-T-1 surfacing for the access files. `deno check` passes; 41 other Deno checks pass. **Not yet run against Groq.**

## Frontend

- `EvidenceInsight.jsx`: "Where this file fits" section between the reading and the checks; Link → link + record + check; Link all strong matches; ✕ / Undo; auto-run for `?new=1`.
- `useEvidenceAnalysis.js`: suggestions and their decisions; `analyse` now reads then suggests; `suggest`, `decideSuggestion`.
- `EvidenceDetailPage.jsx`: passes `canLink`, `onLink`, auto-start; `EvidenceFormPage.jsx` opens the new item with `?new=1`.
- `LibraryEvidencePanel.jsx` (requirement page): **Add evidence for this requirement** (ECC, CCC, PDPL), and an empty state.
- Arabic: coverage 100 % (4,022). No AI code in the AI-off or console builds.

## Evidence Intelligence — automatic background processing (28 Nov 2026)

Applied to Tokyo through the Supabase MCP. Do **not** `supabase db push` these;
`supabase migration list` should show them as applied (local = remote).

| Version | What |
|---|---|
| 20261127222441_evidence_intelligence_auto | `evidence_ai_jobs` queue, trigger on `evidence_items` (queues each newly attached file when AI is on), `queue_evidence_ai()`, `claim_evidence_ai_jobs()` (service role), `dispatch_evidence_ai()` + pg_cron `risys-evidence-ai` every minute, `evidence_links.mapped_by_ai` / `ai_suggestion_id`, removing a RISYS mapping records a dismissed suggestion |
| 20261127223119_evidence_intelligence_auto_lang | `set_evidence_ai_lang()` — the uploader's language for RISYS's notes |
| 20261127223638_evidence_intelligence_auto_revoke_triggers | revoke EXECUTE on the two trigger functions |

Flow: upload → trigger queues one job per file → pg_cron → pg_net → `ai-gateway`
`{ feature: 'evidence_worker' }` (x-risys-internal = Vault scheduler secret) →
per file: read → suggest → map strong matches (verified quote only, max 5,
never one a person removed/dismissed) → check every linked requirement. Each
step is saved; a job that runs out of time or hits Groq's per-minute limit is
requeued and resumes. Daily limit → resumes after midnight Riyadh. AI off →
nothing is queued (and running jobs are skipped).

Approval: mappings are part of the evidence item, which still needs the
four-eyes review. The reviewer sees "Mapped by RISYS" and removes what does not
fit. RISYS never accepts evidence or changes a compliance status.

Tests: rolled-back DB tests 15/15 + 4/4; Deno: shape 17, check 17, chat 4,
rank 3, worker 4.

## Every active framework (28 Nov 2026, no database change)

- Suggestions search every framework the workspace works against (today ECC; CCC
  with a CCC profile; PDPL with a PDPL profile). Each framework gets at least 5
  candidates, then the best overall up to 22; at most 8 suggestions, 4 per framework.
- Policies, standards, procedures and plans also get their area's "documented
  and approved" control as a candidate (ECC 2-9-1, CCC 2-15-T-1 …).
- Checks accept any active framework (no hard-coded list); the worker checks
  links of any active framework; up to 8 strong matches mapped per file.
- One place to change when a framework is added: `activeFrameworks()` in
  `supabase/functions/ai-gateway/suggest.ts` (mirrors `activeFrameworksFor()` in
  `src/hooks/useCompliance.js`). Requirements come from framework_requirements_v;
  where no expected evidence is on record, the requirement text is the condition.
- Offline shortlist recall on the 44-file test set: 36/38 (ECC 26/27, PDPL 8/8, CCC 2/3).

## What a document can prove (29 Nov 2026, no database change)

- A policy, standard, procedure or plan is a strong match only for "identified,
  documented and approved" requirements and requirements listing what must be
  covered. For "shall be implemented" and "periodically reviewed" it is at most a
  possible match (those need records). A register, report, export, screenshot,
  record, minutes or training log is never a strong match for "documented and
  approved". Enforced on the server from the requirement wording
  (`requirementKind` / `strongAllowed` in suggest.ts), whatever the model says;
  downgrades are noted in the suggestion's meta.
- "Find again" / "Read again" by a person now maps strong matches like the
  background does, and queues the checks (`mapAfterManualSuggest` in worker.ts).
- "Documented and approved" asks for THE policy of that area: a policy is a strong
  match only when its own subject (title, file name, two main topics) names the
  area (subdomain or requirement wording). A backup policy that mentions
  encryption is not the cryptography policy (`isAreaPolicy`). The model is also
  told which requirements are already linked, so "Find again" doesn't hunt for
  replacements.
- Quote matching ignores punctuation and table separators (":" "|" "," "،" "-" …),
  so a quote of a Word table row ("اعتمدها: فيصل الحربي") is found. The words must
  still be there in order. A quote that still isn't found is kept as
  `unverified_quote` on the suggestion, for diagnosis.
- A draft, another organisation's document or something that is not evidence
  (from the reading's is_draft / quality_flags) is never a strong match, so RISYS
  never maps it on its own (`notInForce`). It still appears as possible matches
  and a person can link it knowingly.

## Evidence library: export and delete (29 Nov 2026)

| Version | What |
|---|---|
| 20261129130532_evidence_delete | `delete_evidence(p_id)` — never accepted, superseded, replacing or policy evidence; compliance writers or the person who added it; audit-logged (`evidence.deleted`, with files and links); returns file paths. `evidence_file_in_use()`; storage policy `compliance_evidence_library_delete` (library evidence files only, once no item refers to them). The removed-RISYS-mapping trigger now ignores whole-item deletes. 9 rolled-back checks passed. |

Frontend: Export (PDF register / Excel with every field; per item PDF / Excel incl. what RISYS found when AI is on), search, selection + bulk delete in the library, redesigned record card. Excel is written by `src/lib/xlsx.js` (fflate, now a direct dependency — run `npm install`).
- (29 Nov) When the model rates a policy/plan strong for its area's "implemented"
  or "reviewed" requirement (not allowed), the area's "documented and approved"
  requirement in the same answer — with words found in the file — becomes the
  strong match instead (e.g. incident response plan → ECC 2-13-1). Not for drafts.

## 30 Nov — Bulk upload (frontend only, no database change)

- New page `/app/evidence/bulk` (`src/features/evidence/EvidenceBulkPage.jsx`), opened from **Upload many** in the library.
- Drop files or a whole folder (drag-and-drop walks sub-folders; "Choose a folder" uses `webkitdirectory`). Up to 100 files per batch, 50 MB each; hidden/system files (`.xxx`, `~$xxx`, Thumbs.db, desktop.ini) are skipped.
- One evidence item per file. Title from the file name (extension, `_`/`-` and leading "NN_" numbering removed), editable. Kind guessed from the extension or set once for all.
- Owner and validity (default today → +12 months) set once for all items.
- Duplicates: SHA-256 of each file is compared with every file already in the library and within the batch; matches are unticked and show "Already in the library as EVD-xxxx".
- Upload is sequential through `addItem(..., { refresh: false })`, one library refetch at the end. A failed file does not stop the batch.
- Progress view (`useBulkProgress`): Read / Requirements mapped / Needs attention / Could not read / Still working, and per item the RISYS step, issues and the requirements RISYS mapped. Polls while any job is live (and for up to 2 minutes for an item whose job has not appeared yet).
- The background queue does the AI work exactly as for a single upload; on the Groq free tier a large batch spreads over days (it resumes after midnight Riyadh).

## 30 Nov — Suggested risks across every framework (`20261130150826_suggested_risks_all_frameworks`, applied to Tokyo via MCP)

**Problem.** `refresh_risk_suggestions()` read only `framework = 'NCA ECC'`. CCC and PDPL keys on findings, and measurements mapped to CCC/PDPL, were ignored, and every suggestion said "mapped to NCA ECC".

**Database**
- `org_frameworks(org)` — the database's one list of the frameworks a workspace works against (ECC; CCC when a CCC profile exists; PDPL when a PDPL profile exists). Mirrors `activeFrameworksFor()` (app) and `activeFrameworks()` (ai-gateway). Internal: no client grants.
- `framework_requirement_applies(org, fw, id)` — CCC CST-only (`-T-`) or CSP-only (`-P-`) by the workspace's role.
- `risk_suggestions.framework_refs jsonb` — every requirement the evidence is keyed to, in every active framework, anchor framework first.
- `refresh_risk_suggestions()`:
  - collects every key of every open finding and every mapping of every failing measurement in the active frameworks;
  - groups each finding/measurement once, under its *anchor* (first active framework it has a key in: ECC, else CCC, else PDPL), so one problem never becomes two suggestions;
  - areas come from `framework_requirements_v.subdomain_id` (ECC `2-2`, CCC `2-2`, PDPL `IR-17`), so any framework added to that view works;
  - templates per framework and area; generic wording otherwise (PDPL → Data Privacy / Unauthorized Disclosure);
  - description: "mapped to NCA ECC 2-2 (…); NCA CCC (…); SDAIA PDPL (…)";
  - each evidence item carries `framework` and `refs`;
  - retiring compares framework + area, so turning a framework off retires its pending suggestions.
- `accept_risk_suggestion()` writes all frameworks into `risks.framework_ref` and each finding's own framework into `finding_triage.control_ref`.
- `ai_tool_suggested_risks()` returns the framework and `requirements`.
- Ran `refresh_risk_suggestions` for both workspaces after applying: Test (ECC, CCC, PDPL) updated 5; Demo (ECC) unchanged.

**Frontend**
- `suggestionParts.jsx`: `refsByFramework`, `refsLabel`, `areaLabel`, `evRefs`, `evFramework`, `OtherFrameworks` chips.
- List and detail pages show the anchor area ("ECC 2-2") plus chips for the other frameworks ("CCC · 4", "PDPL · 3"); "Mapped to NCA ECC …, NCA CCC …, SDAIA PDPL …".
- Evidence lines and Recommended actions show every framework per item and link to the right framework's requirement.
- Register banner names the workspace's own frameworks.

**To add a framework later:** add it to `framework_requirements_v`, then one line each in `org_frameworks()`, `activeFrameworksFor()` and `activeFrameworks()` (and `framework_requirement_applies()` if only part of it applies). Signals/crosswalk rows for it then flow into suggestions automatically.

## 30 Nov — Risks linked to requirements in every framework (`20261130172702_risk_requirements`, `20261130172744_risk_suggestions_dup_via_links`, applied to Tokyo via MCP)

**Why.** `risks.framework_ref` was one free-text string. It could not be filtered, linked, validated against the workspace's frameworks or shown on a requirement's page, and RISYS-raised risks carried only their ECC area.

**Database (one migration file; apply before deploying this frontend — the register reads `risk_requirements`)**
- `risk_requirements` (org_id, risk_id, framework, requirement_id, source manual/automated/imported, created_by): RLS select for members who can see the risk; no client writes; restrictive tenant_active_guard.
- `set_risk_requirements(risk, refs)`: replaces the risk's requirements in the workspace's active frameworks (others kept), validates every id (active framework, CCC role, exists), applies `can_write_risk`, logs `requirements` old → new in `risk_audit_log`.
- `parse_requirement_refs(text)`, `reference_is_only_ids(text)`, `risk_requirements_label(risk)`, `risk_covering_area(org, fw, area)` (internal).
- `accept_risk_suggestion`: links every framework's requirements (source automated); `framework_ref` left null.
- `refresh_risk_suggestions`: "an existing risk may cover this area" via `risk_covering_area` (links first, old text match as fallback).
- Backfill: approved suggestions' `framework_refs` → links; every risk's `framework_ref` parsed → links; `framework_ref` cleared where it held only framework names and ids.

**Frontend**
- `src/lib/frameworkRefs.js`: groupRefs, refsText, parseRefs, requirementPath, connectorNames, fwShort/fwOrder, compareIds.
- `src/hooks/useRiskRequirements.js`: `useRiskRequirements`, `saveRiskRequirements`, `useRequirementRisks`.
- `src/features/risks/RiskRequirements.jsx`: `RequirementsField` (multi-select across active frameworks, reusing the clause list), `RequirementChips`, `RequirementsCard`.
- Risk page: new **Frameworks** card (grouped, each id with its text, linked to its compliance page, editable); **Classification** rebuilt (label/value grid, category with subcategory, type, business unit, appetite, direction, other reference); new **Origin** card (source, detected by with connector names, raised from, area, identified); origin banner says "Raised by RISYS from Microsoft Defender, SharePoint" / "Area:" instead of raw ids / "User:".
- Risk form: **Framework requirements** picker; the old free-text field becomes **Other reference** (ISO, internal policies).
- Register: **All frameworks** filter (+ "Not linked to a framework"; `?framework=` from the overview), framework badges per row (ECC 3 · CCC 1 · PDPL 1), banner frameworks in ECC → CCC → PDPL order; CSV has one column per framework plus Other reference.
- Risk overview (oversight): **Risks by framework** — open risks, outside tolerance, requirements affected, highest current score per framework, and open risks not linked to any framework.
- Compliance requirement page: **Risks** rail card — risks linked to the requirement or its subcontrols.
- Triage: a risk created from a finding gets the finding's requirements linked; candidate matching uses links.
- Risk report PDF: one row per framework with its requirement ids, plus Other reference.

Applied 30 Nov 20:27. First attempt failed (`uuid = text`): inside the select policy an unqualified `risk_id` bound to `risks.risk_id` (the text "RSK-0001"); now `risk_requirements.risk_id`. Backfill result on Test: RSK-0001 ECC 3 + PDPL 1; RSK-0002 ECC 3 + PDPL 4; RSK-0003 ECC 6 + CCC 4 + PDPL 3; RSK-0004 ECC 1 + CCC 1 + PDPL 2. `framework_ref` cleared on all four (it held only ids). Suggestions refreshed (5 updated).

`useRisks` falls back to the plain select if `risk_requirements` cannot be read (e.g. a database without this migration), so the register never shows empty because of it.
