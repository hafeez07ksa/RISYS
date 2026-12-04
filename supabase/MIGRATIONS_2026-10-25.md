# 25 October 2026 — AI evidence review (AI drafts, a person decides)

## Database — NOT yet applied

| Version | Name | What it does |
|---|---|---|
| 20261025120000 | evidence_reviews | `evidence_reviews` (append-only drafts, read by org members, no user write policy) and `decide_evidence_review(review, decision, comment, next_review)` — the only path from an AI review to a status change; the requester cannot approve their own review |
| 20261025130000 | org_expected_evidence | Each organisation's own expected evidence per control, behind RLS (members read, compliance writers maintain) |

Apply with `supabase db push`, or paste the files into the SQL editor. Needs
`log_audit_event`, `is_org_member`, `is_compliance_writer` and `compliance_evidence` (all applied earlier).

## Expected evidence — per organisation, never in the app

An organisation's expected evidence (e.g. its assessment workbook's "Required
Evidences" column) is its own data — internal document names, its name. It is
loaded into `org_expected_evidence` for that organisation only, and the edge
function reads it server-side; the browser never sends it.

```
python tools/import_expected_evidence.py "NCA Assessment-V1.3.xlsx" <org-uuid> > expected_evidence.sql
```

Review the SQL, then run it in the SQL editor. Only the "Required Evidences"
column is read; the workbook's observations and verdicts are ignored.

## Edge function — NOT yet deployed

`supabase functions deploy evidence-review`, then set the secrets:

| Secret | Value |
|---|---|
| `DIFY_API_URL` | Base URL of the Dify server, e.g. `https://dify.example.com`. It must be reachable from Supabase — a Dify on `localhost` is not. |
| `DIFY_EVIDENCE_REVIEW_KEY` | API key of the "RISYS Evidence Review" workflow app (`app-…`) |
| `EVIDENCE_REVIEW_MAX_CHARS` | Optional, default `60000`. Longer documents are refused with a clear message rather than cut. |

The Dify app is defined in `tools/dify/evidence-review.workflow.yml`: in Dify,
Studio → Import DSL file → Publish → API Access → create key. Its prompt
version (`evidence-review/v2`) must match `PROMPT_VERSION` in
`supabase/functions/evidence-review/review.ts`, which is stored on every review.

## How it works

1. **Upload.** On an ECC control's page (manual or semi-automated), a compliance
   writer uploads an existing document — PDF, DOCX, XLSX/XLS/CSV, TXT or MD — to
   the `compliance-evidence` bucket.
2. **Extract.** The edge function re-reads the file from storage (the path must sit
   under the caller's organisation) and numbers every line with a citable
   location: `p.3 L.12` (PDF), `¶41` (Word), `Sheet!7` (spreadsheet row), `L.12`
   (text). Scanned documents with no text layer are refused (no OCR yet).
3. **Conditions.** One per required item of the control's evidence checklist
   (`src/data/ecc*Requirements.js`), built by `src/lib/evidenceReview.js`, with
   the official control text and the RISYS implementation guide. The edge
   function adds the organisation's own expected evidence from
   `org_expected_evidence`. Items shown only in some situations are marked
   `applies_only_if`.
4. **AI verdicts.** The Dify workflow returns, per condition, `met` / `not_met` /
   `insufficient` / `not_applicable` with a verbatim quote and its location. It
   does not decide the overall status.
5. **Verification, in code.** Each quote must appear on the line it cites; a
   verdict whose quote is not there counts for nothing (`unverified`).
   `not_applicable` is only accepted on a conditional item.
6. **Proposal, in code.** Compliant only when every condition is verified met or
   not applicable and at least one is met; otherwise Partial (some met) or
   Non-Compliant. Saved as a **draft** review + audit `evidence_review.drafted`.
7. **Decision.** A compliance writer reads the verdicts and approves or rejects.

## Decisions (database function, role-checked)

| Action | Who | Result |
|---|---|---|
| Approve | admin, owner, risk_manager, compliance_officer — **not the person who requested the review** (four eyes) | `compliance_statuses` set to the proposed status, the document recorded as `compliance_evidence` (`answers.__mode = 'ai_review'`) and linked, review → approved, audit `evidence_review.approved` (from/to status, evidence id, prompt version) — one transaction |
| Reject | same, including the requester (withdrawing a wrong upload); comment required | review → rejected, status untouched, audit `evidence_review.rejected` |

An organisation with only one person in the compliance writer tier cannot
approve an AI review; the manual Comply checklist remains available to them.

The AI never changes a status: the edge function only inserts drafts, and
users have no write policy on `evidence_reviews`. On a semi-automated control
whose connector reports a failure, the UI blocks approving a Compliant
proposal, matching the Comply flow.

## Checks

- `npm run test:evidence-review` — conditions for all 108 checklist controls
- `deno test supabase/functions/evidence-review/review_test.ts` — quote
  verification, not-applicable rules, status proposal, output parsing
