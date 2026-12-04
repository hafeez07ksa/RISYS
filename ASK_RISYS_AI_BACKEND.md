# Ask RISYS — AI Backend Design for the POC

*How each proposed Ask RISYS feature works on the backend: which AI pattern it uses and why,
the request flow, and what has to be built. Written against branch `feat/ai-evidence-review`,
2026-10-31.*

> **4 Dec 2026:** the separate evidence-review pipeline described below (`evidence-review`
> function, `evidence_reviews`, `stale_evidence_reviews`, Dify) was merged into Evidence
> Intelligence and removed. Checks now come from `ai-gateway` (`evidence_check`), and a second
> person sets the status with `approve_evidence_check()`. The AI service now provides
> `/v1/extract` (text and OCR for scanned PDFs), `/v1/chunks`, `/v1/embed`, `/v1/rerank` and
> `/v1/agent/step`. See `AUDIT_FIXES_2026-12-04.md`. Sections about the old pipeline are kept as history.

Today Ask RISYS is **agentic RAG with the tools run on our own server**. Some features below fit
that loop as new tools. Others should be a fixed workflow with no agent at all, because the steps
are always the same.

---

## Patterns and when each fits

| Pattern | How it works | Use it when |
|---|---|---|
| **Classic RAG** | Retrieve top-k passages once, then make one LLM call | A simple lookup from one source |
| **Agentic RAG** | The LLM loops: picks a tool, reads the result, decides the next step, stops when it can answer | Questions that need several hops or sources, or are unclear |
| **Tool calling over structured data** | The LLM picks a typed function; code runs a fixed query | You need exact numbers and records |
| **Text-to-SQL** | The LLM writes the SQL itself | **Don't use it here.** It can pick wrong tables, run unbounded scans and bypass the safety of fixed queries |
| **Workflow / pipeline** | Code fixes the steps and calls the LLM at set points | The steps are known, and the result must be repeatable and auditable |
| **Event-driven job** | A workflow started by a data change or a schedule | Proactive or long-running work |

## How Ask RISYS works today

```
Browser ──ask──▶ ai-gateway (Deno, user's JWT)            loop ≤ 7 steps
                   ├─▶ risys-ai /v1/agent/step  ── LLM decides: {tool,args} or {answer}
                   ├─ runTool() AS THE USER (RLS applies) ─▶ Postgres / pgvector
                   │     search = /v1/embed (e5) → match_document_chunks (top 30)
                   │              → /v1/rerank (bge cross-encoder) → top 8
                   ├─▶ /v1/agent/step again with all results so far
                   │     on an answer, risys-ai runs verified(): every quote must appear
                   │     in a tool result, otherwise the reply is "I could not find this"
                   └─ audit_log 'ai.ask' (tools, tokens, ms)
```

- **risys-ai decides; ai-gateway executes.** The AI service has no database access. The gateway
  runs every tool with the user's own token, so row-level security (RLS) decides what the agent
  can see.
- **Ingest:** Docling splits each document along its own sections (up to 480 tokens per chunk).
  Chunks are embedded with multilingual-e5-large into `vector(1024)` and stored in
  `document_chunks`.

Key files: [ai-gateway/index.ts](supabase/functions/ai-gateway/index.ts) (the loop and `runTool`),
[agent.py](ai-service/app/agent.py) (prompt, parsing, quote verification),
[schemas.py](ai-service/app/schemas.py) (`TOOL_ARGS`). Adding a tool means changing those three.

**Feature types at a glance:**

- **Agent tools:** features 1, 2, 3 and 8 add tools to this loop.
- **Fixed workflows:** features 4, 6 and 7 don't use the agent loop at all.
- **Feature 5:** the agent only decides when to run it; a fixed review pipeline does the judging.

---

## 1. Chat panel: agentic RAG (exists) + memory + better retrieval

**Flow:** the same loop as above, plus:

- **Follow-up questions:** today `AgentRequest` carries only one question, so "and in the old
  version?" fails. Add `history: [{q, a}]`, at most 3 turns, kept in the browser.
  `build_messages()` puts it before the question. Old tool results are not re-sent; the agent
  searches again if it needs them.
- **Hybrid search:** pgvector is weak on exact IDs like "ECC 2-1-2" or "POL-007". Add a keyword
  search (pg_trgm on `document_chunks.text`) next to the vector search. Merge both candidate
  lists before the reranker, which already decides the final order.
- **Filters:** add optional `framework` and `document_id` to `SearchArgs`.
  `match_document_chunks` filters on `documents.framework` and `documents.control_id`, which
  already exist.
- **Latency:** up to 7 LLM calls means several seconds of waiting. Streaming the step names over
  SSE ("Searching documents…") is optional; returning `steps` at the end works for the POC.

**New backend:** the `history` field, the keyword leg of `match_document_chunks`, and the search
filters.

## 2. Questions about your security status: agentic tool calling over structured data

This is not vector search ("how many" needs an exact count) and not text-to-SQL.

**Tools** (args validated by pydantic in `TOOL_ARGS`, with enums for every filter):

```
query_risks      {status?, band?, owner?, overdue?, category?}
get_findings     {severity?, connector?, framework?, requirement_id?, open_only}
get_compliance   {framework}            → score + worst requirements
get_incidents    {severity?, sla_state?}
get_audit_trail  {entity_type, entity_ref?, since?}
```

**Inside each tool** (in `runTool`, run as the user):

1. **Fixed query:** a fixed Supabase query with the validated filters, which RLS applies to.
2. **Summary first:** counts are done in SQL and returned as the first item, e.g.
   `"SUMMARY: 12 open risks match; 4 Critical, 8 High"`. Then up to 39 rows follow
   (`AgentStep.result` allows 40 items).
3. **One sentence per row:** each row comes back as a plain sentence with an id, e.g.
   `"R-12 Credential compromise — residual 20 Critical, owner Sara, treatment overdue since 2026-10-01"`.
4. **Numbers are checked:** the existing `verified()` check then forces every number in the
   answer to be quoted from a database row. No code change is needed for that.
5. **Record links:** extend the citation mapping in the gateway with `entity_type` and
   `entity_id`, so the UI can link to `/app/risks/:id`.

**One fix you can't skip:** the compliance score is computed in the browser, in
`computeFrameworkScore` at [useCompliance.js:715](src/hooks/useCompliance.js#L715). Move it into a
SQL view (`v_framework_score`, built on the existing `v_requirement_automation`) so the dashboard
and the agent read the same number. Otherwise they will eventually disagree.

**Why agentic here:** for "Does our policy require MFA, and how many users lack it?", the agent
calls `search` and then `get_findings` and combines them. A fixed router can't do that.

## 3. Clause readiness: one combined tool + agentic RAG for missing evidence

```
"Are we ready for the MFA clause?"
  → find_requirement {query:"MFA"}            semantic search over the clause library
  → get_requirement {framework, requirement_id}   ONE call, joins done in code:
        clause text · mapped controls + last test result · effective status
        · open findings (v_requirement_findings) · expected evidence (org_expected_evidence)
        · evidence on file · stale approvals (stale_evidence_reviews)
  → search {query: <each missing evidence item>, framework}   agent looks for unlinked docs
  → answer: covered / missing / "possibly in POL-007 p.4 (not linked)"
```

- **`find_requirement`:** users say "the MFA clause", not "2-1-2". Embed the clause library once
  with the same e5 model. It's global data, so one table shared by every organisation.
- **Why one combined tool:** the loop allows at most 6 steps, and joining five tables is code's
  job, not the LLM's. One tool call also gives the same shape of answer every time.
- **Missing-evidence searches:** this is the only part that needs the agent. Which phrasing finds
  the missing document isn't known in advance.

## 4. Policy change impact: event-driven workflow + one LLM call (no agent)

```
ingest() supersedes a version
  └─ EdgeRuntime.waitUntil(analyseChange)      upload returns immediately
       1. diffVersions(old, new)                code (diff.ts, exists)
       2. affected = stale_evidence_reviews (exists)
                   + requirements linked by documents.framework/control_id
       3. risys-ai /v1/change-summary           1 LLM call:
             diff items → [{change, material|editorial, quote}]
             quotes verified against the diff items (same normalise())
       4. save to document_versions.change_summary (jsonb column, no new table)
       5. material + affected approvals → notification_email_outbox (exists)
```

**In chat:** a `get_change_impact {document_id}` tool reads the stored result. It doesn't
recompute anything.

**Why not agentic:** it's the same steps every time, it has to run without anyone asking, and
auditors need it to be repeatable.

## 5. Gap analysis from chat: the agent routes; a fixed per-condition review judges

**Tool:** `review_document {document_id, framework, requirement_id}` runs the existing
evidence-review pipeline:

- **Per condition:** pick the relevant sections, make one LLM judge call, then verify the quote.
- **Overall result:** the proposal is derived in code.
- **Saved as a draft:** the result is stored in `evidence_reviews`. `decide_evidence_review()`
  stays the human gate.

**Three things that must change first:**

1. **Conditions are only in the browser.** They are built by `conditionsFromDef()` in
   [src/lib/evidenceReview.js](src/lib/evidenceReview.js) and sent by the client. The gateway
   can't build them. Move the checklist definitions into a DB table (or a JSON file in
   `supabase/functions/_shared`).
2. **One shared implementation.** Move the core of
   [evidence-review/index.ts](supabase/functions/evidence-review/index.ts) into `_shared/` so both
   functions call the same code. Don't copy it.
3. **Permissions.** `ask` allows every role, but this tool writes a draft. Check the reviewer
   roles inside the tool. Because it costs one LLM call per condition (up to 40), the tool should
   return "this runs N checks" and the UI should confirm before running.

## 6. Drafting assistant: one generation call with gathered context (no agent, no quote rule)

```
UI: {action:'draft', kind:'treatment_plan', risk_id}
  → gateway assembles context IN CODE: risk row, linked findings, mapped controls
    + test results, clause texts, (optional) 3 similar approved risks as examples
  → risys-ai /v1/draft {kind, context}  → pydantic schema per kind
       e.g. treatment: [{action, owner_role, due_in_days, control_ref}]
  → drop any control_ref / clause id not present in the context
  → returned to the form; never saved by AI. audit 'ai.draft'
```

**Why not agentic:** the context needed is known in advance from the record. A loop would only
add cost and variation.

**Why a separate endpoint:** generated prose can't be checked against quotes. Two different
checks keep it honest: a fixed output schema, and only IDs that were in the input. The agent's
"no citation, no answer" rule stays intact for Q&A.

## 7. Board pack: scheduled workflow (code computes, LLM writes, code checks)

```
pg_cron (exists in your migrations) monthly / on demand → edge function
  1. Fact sheet: SQL only, reusing the feature-2 tool queries
  2. Per section, in parallel: 1 LLM call each (AR + EN)
       top risks · compliance movement · overdue treatments · incidents/SLA
  3. Number check: every number in the prose must appear in the fact sheet,
       otherwise regenerate once, then fall back to plain bullet facts
  4. BoardPackPdf.jsx + rtl.jsx render: tables and charts from facts, prose from the LLM
  5. Save a monthly snapshot for next month's comparison
```

**History gap:** there is `risk_score_history`, but no compliance-score history. Month-on-month
compliance changes only start from the first snapshot.

## 8. Questionnaire auto-answer: batch agentic RAG as a background job

```
upload xlsx → extract rows (extract already yields "Sheet!7") → user confirms question column
  → questionnaire_jobs + questionnaire_rows tables
  → pg_cron every minute → edge function processes N rows per run
       (one long request would hit the edge function's wall-clock limit)
     per row: 1. cache check: embed the question; reuse an answer to a near-identical
                 question in this organisation if its cited document versions are still current
              2. otherwise the ask loop with a step cap of 3
              3. status: answered / not found / needs a person
  → per-job token budget, stop and flag the rest when exceeded
  → export xlsx: answer + document + version + page
```

---

## Applies to every feature

- **One agent, more tools:** don't build multiple agents. One loop with about 12 tools is fine.
  Add a routing step (classify the question, then show only the relevant tools) only if your test
  questions show it picking the wrong tool.
- **Read tools run as the user:** RLS covers them. Anything that writes is proposed first, then
  confirmed in the UI and saved through a separate endpoint. The LLM never calls a write endpoint
  directly.
- **All tool data is untrusted:** risk descriptions and finding titles typed by users are as
  untrusted as uploaded files. Keep every tool result inside the existing `<tool_result>` fence.
- **Data residency:** Groq is outside KSA. The `provider` field already has a comment anticipating
  `oci_genai` for a KSA-hosted model; switch to it before any real customer data.
- **Testing and monitoring:** [test_agent.py](ai-service/tests/test_agent.py) already tests the
  loop with a fake model. Add about 30 real questions with known answers and track three things:
  whether it picked the right tool, how often the answer was backed by citations, and whether it
  was correct. Tokens and response time are already logged with every `ai.ask` audit entry.

## Summary

| # | Feature | Pattern | LLM calls | New backend |
|---|---|---|---|---|
| 1 | Chat | Agentic RAG (exists) | 2–7 / question | `history`, keyword search, filters |
| 2 | Status Q&A | Agentic tool calling, structured data | 2–7 / question | 5 read tools, `v_framework_score` |
| 3 | Clause readiness | Combined tool + agentic RAG | 3–7 / question | 2 tools, clause embeddings |
| 4 | Change impact | Event-driven workflow | 1 / new version | background step, `change_summary` column |
| 5 | Gap analysis | Agent → fixed review pipeline | 1 / condition | shared review code, checklists in DB |
| 6 | Drafting | One-call generation | 1 | `/v1/draft`, schema per kind |
| 7 | Board pack | Scheduled workflow | 1 / section | fact sheet, snapshots, number check |
| 8 | Questionnaire | Batch agentic RAG, background job | ≤3 / row | job tables, cron worker, cache |

**Recommended POC scope:** features 1, 2 and 3. Feature 1 costs almost nothing because the backend
exists. Features 2 and 3 follow the existing demo story (finding → risk → clause → evidence).
