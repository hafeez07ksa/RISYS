# RISYS to-do

From the competitor comparison of 4 Dec 2026 (`GRC Competitor Comparison.xlsx`, sheets "AI Capabilities" and "Feature Matrix"). RISYS ranks 4th of 16 (0.56); Sahl is 1st (0.69). The plan below takes RISYS to about 0.83, with an AI score of 0.8 (today 0.25).

**Rules for every AI item:**
- AI proposes, a person decides.
- Every quote is checked against its source.
- AI is off by default for each company.
- Every call goes through `ai-gateway`, which checks the user's access, the company's AI setting, the region and the daily limit, and logs to `ai_requests`.

---

## Plan, in order

### Now
- [ ] **AI-1** AI inside KSA: code done (`GROQ_URL`, region shown in Settings → AI and the console); the contract, the endpoint and zero data retention remain
- [x] **AI-4** AI activity log for the client: Settings → AI
- [x] **SAMA CSF end to end**: the 402 controls are already in `sama_csf`. Add requirements, compliance status and findings, the same way as ECC and CCC.
- [x] **AI-5** Policy drafting
- [x] **AI-6** Policy translation (Arabic ↔ English)
- [x] **AI-9** Risk analysis
- [x] **AI-2** Confidence routing: low confidence goes to My Work ("Check an AI result")

Follow-ups from the "Now" items:
- SAMA CSF: no framework status report yet (the dashboard hides the report link), Ask RISYS's compliance tool does not read SAMA yet, and risk requirement links (`parse_risk_requirement_refs`) do not parse SAMA ids.
- AI-1: when Groq's Saudi endpoint is live, set `GROQ_URL` on risys-ai and `AI_ENDPOINT` + `AI_PROCESSING_REGION=ksa` on ai-gateway together.
- AI-5 and AI-9 read no workspace memory (AI-3) yet.

### Next
- [ ] **Third-party risk (TPRM)**: vendor register, questionnaires, and a vendor risk that feeds the risk register. Covers PDPL's rules on processors.
- [ ] **AI-12** Vendor document review
- [ ] **AI-13** Vendor questionnaire scoring
- [ ] **ISO 27001 framework**: use our own wording of the controls, not the ISO text, which is copyrighted.
- [ ] **AI-11** Cross-framework control mapping
- [ ] **AI-15** Fix steps for connector findings
- [ ] **AI-7** Policy rewrite and summary
- [ ] **AI-8** Policy gaps
- [ ] **AI-14** Pre-filled control statements

### Then
- [ ] **AI-19** Saudi regulatory change
- [ ] **AI-20** Obligation extraction
- [ ] **AI-16** Gap-closing agent
- [ ] **AI-17** Stale evidence agent
- [ ] **AI-18** Failed-control agent
- [ ] **AI-21**–**AI-24** Privacy assistant ("AI DPO")
- [ ] **Cloud evidence connectors**: AWS, Azure, GCP. Today we have M365, Entra, Defender, SharePoint and Jira.

### Later
- [ ] **AI-25**–**AI-27** Audit and incident assistant
- [ ] **AI-28** Questionnaire answering
- [ ] **AI-29** Report and board summaries
- [ ] **AI-30**–**AI-31** AI governance register
- [ ] **AI-10** Risk scenarios
- [ ] **AI-3** Workspace memory
- [ ] **BCM / resilience**

### Not now
SOC 2, trust center, Monte Carlo risk quantification, plus the AI items under "Not for RISYS" at the end.

### Not code
- [ ] Finish the cut-over to OCI Riyadh/Jeddah.
- [ ] Decide pricing. The typical spend among competitors that publish figures is about $20K a year (75K SAR); only VComply publishes prices.
- [ ] Verify the "Unknown" cells for CyberArrow, Ahkam, RSM and GRC360 in demos. Unknown counts as 0, so they are probably scored too low.

---

## AI catalogue: every competitor use case, as a RISYS workflow

Each item shows who offers it, what starts it, what the AI does, what the person decides and where the result is saved.

### Already in RISYS
- **Q&A over workspace records with citations** (Vanta, Archer, Sahl Copilot, MetricStream): Ask RISYS.
- **Q&A over documents, with version comparison** (Archer, ServiceNow Document Intelligence): the document assistant (`ai-service/app/agent.py`, `ai-gateway/documents.ts`, `diff.ts`).
- **Evidence review against requirements** (Vanta, Secureframe, Sprinto, MetricStream, ServiceNow): Evidence Intelligence phases 1 and 2 (`evidence.ts`, `check.ts`), condition by condition with verified quotes.
- **Automatic control-to-evidence mapping** (Sahl, Sprinto): Evidence Intelligence phase 3 (`suggest.ts`, `worker.ts`). Strong matches are mapped in the background with `mapped_by_ai = true`.

### Platform

- [ ] **AI-1 · AI inside KSA**: no competitor confirms it; ServiceNow is "Partial".
  - [x] In `ai-service/app/providers/groq.py`: `URL = os.environ.get("GROQ_URL", ...)`, and update the "outside KSA" comment.
  - [ ] Get a Groq Enterprise contract with the Saudi regional endpoint, with "processed in KSA only" in the DPA. Then set `GROQ_URL` on OCI.
  - [ ] Switch on zero data retention in the Groq console.
  - [x] Show "AI processed in Saudi Arabia" in AI settings and in the AI log.
- [x] **AI-2 · Confidence routing**: Archer, MetricStream.
  - *AI:* every AI result carries a confidence level, worked out from how many conditions had a verified quote.
  - *Routing:* low confidence goes to a "needs a person" queue and is never auto-mapped. High confidence keeps today's behaviour.
  - *Saved:* a `confidence` column on `evidence_analyses`, `evidence_suggestions` and each new AI output table.
- [x] **AI-4 · AI activity log for the client**: ServiceNow (AI Control Tower), MetricStream (model-agnostic gateway).
  - *What:* a page where a company admin sees every AI request on their data, read from `ai_requests`: who asked, which feature, which model, the region, tokens used and what was decided.
  - *Why:* it is the proof behind AI-1 and "a person decides".
- [ ] **AI-3 · Workspace memory**: Vanta.
  - *What:* a short list of facts about the company that every AI feature reads: sector, CCC role, systems in scope and preferred terms.
  - *Who maintains it:* an admin, in settings.
  - *Rule:* the AI never writes to it itself; it can only suggest additions.

### Policies

- [x] **AI-5 · Policy drafting**: Vanta, Secureframe, Sprinto, VComply, Sahl.
  - *Trigger:* the owner chooses "Draft with AI" on a new policy and picks the requirements it must cover.
  - *AI:* writes one section per requirement, built from that requirement's conditions (`conditions.json`), and marks the clause each section covers. Uses workspace memory (AI-3) for names and scope.
  - *Person:* edits the draft, then the normal approval flow publishes it.
  - *Saved:* a draft `policy_versions` row, with the AI request ID in its history.
- [x] **AI-6 · Policy translation (Arabic ↔ English)**: VComply. This matters more in KSA than anywhere else.
  - *Trigger:* "Translate" on a policy version.
  - *AI:* translates section by section and keeps the clause references.
  - *Person:* a reviewer approves the translation.
  - *Saved:* the other-language text, stored alongside the version.
- [ ] **AI-7 · Policy rewrite and summary**: VComply.
  - *Rewrite:* the AI rewrites a selected section more plainly or more strictly.
  - *Summary:* a plain-language summary for staff, shown on the attestation page (`AttestPage.jsx`).
- [ ] **AI-8 · Policy gaps**: Sprinto, Sahl.
  - *What:* on the policy coverage page (`PolicyCoveragePage.jsx`), the AI checks a published policy against each requirement mapped to it, using the same condition check as Evidence Intelligence.
  - *Result:* it lists the missing conditions. The owner either opens a new version or accepts the gap.

### Risk

- [x] **AI-9 · Risk analysis**: Vanta, Secureframe, ServiceNow Risk Suggestion Agent, Sahl, CyberArrow.
  - *Trigger:* a new suggested risk (today rule-based), a finding or an incident.
  - *AI:* drafts the cause, event and consequence, plus likelihood and impact with reasons, quoting the source records.
  - *Person:* the risk owner accepts or edits. The existing tolerance gate and acceptance authority apply as normal.
- [ ] **AI-10 · Risk scenarios**: Archer (scenario simulation).
  - *What:* for a risk, the AI writes 2–3 "what could happen" scenarios with their effect on the score.
  - *Rule:* scenarios are for discussion only and never change the score.

### Controls and evidence

- [ ] **AI-11 · Cross-framework control mapping**: Sprinto, ServiceNow (control rationalisation).
  - *What:* the AI proposes which ECC, CCC, SAMA, PDPL and ISO requirements mean the same thing, so one piece of evidence counts for all of them.
  - *Person:* compliance approves each mapping once, for every workspace.
  - *Saved:* a requirement-mapping table, maintained by RISYS staff.
- [ ] **AI-14 · Pre-filled control statements**: Sahl ("AI pre-populates controls").
  - *Trigger:* when a workspace is set up.
  - *AI:* drafts how each requirement is met, from workspace memory and the documents uploaded.
  - *Person:* the owner confirms each one.
- [ ] **AI-15 · Fix steps for connector findings**: Secureframe (infrastructure-as-code fixes).
  - *What:* for an M365, Entra, Defender or SharePoint finding, the AI writes the fix steps (admin centre path or PowerShell).
  - *Person:* reviews them and creates a task. **RISYS never runs them.**

### Agents (act only with approval)

- [ ] **AI-16 · Gap-closing agent**: Sprinto, Vanta ("entire jobs").
  - *Runs:* weekly, from `pg_cron`.
  - *AI:* finds requirements with no evidence, searches the document library, proposes mappings and drafts a task for each remaining gap, with the right owner.
  - *Person:* approves or dismisses in one list. Approved tasks can also be raised in Jira.
- [ ] **AI-17 · Stale evidence agent**: Sahl (flags stale documents).
  - *What:* flags evidence that is past its `valid_until` date, or whose document has a newer version that was never checked.
  - *Action:* suggests re-running the check (Evidence Intelligence phase 2) and notifies the owner.
- [ ] **AI-18 · Failed-control agent**: ServiceNow (agentic continuous control monitoring), MetricStream (escalation).
  - *Trigger:* a connector measures a control as failing.
  - *AI:* writes a finding with its impact and the fix steps (AI-15), and proposes an owner and a deadline.
  - *Escalation:* if the finding stays open past its deadline, the agent drafts an escalation for a person to send.

### Regulatory change

- [ ] **AI-19 · Saudi regulatory change**: VComply, Archer (horizon scanning), MetricStream.
  - *Trigger:* RISYS staff load a new NCA, SAMA or SDAIA version.
  - *AI:* runs `diff.ts` and lists the requirements that changed and the controls, policies and evidence each change affects.
  - *Person:* compliance approves the impact list, and each workspace gets tasks.
- [ ] **AI-20 · Obligation extraction**: Archer.
  - *Trigger:* a company uploads a circular or regulation that isn't in the library.
  - *AI:* extracts each obligation with a verified quote.
  - *Person:* compliance accepts the obligations, which become custom requirements of that workspace.

### Privacy ("AI DPO", after Sahl)

- [ ] **AI-21 · Data subject request triage**: Sahl.
  - *What:* on a new request (`RequestPages.jsx`), the AI classifies the request type, the PDPL right and the systems likely involved.
  - *Draft:* writes a reply. The legal clock is unchanged.
- [ ] **AI-22 · Processing records (RoPA) drafting**: OneTrust, Sahl.
  - *What:* from a short description or a process document, the AI drafts the processing record: purpose, legal basis, data categories, recipients and retention.
  - *Person:* the privacy officer approves it (`ProcessingPages.jsx`).
- [ ] **AI-23 · Privacy assessment (DPIA) assistant**: OneTrust (conversational assessments with sources).
  - *What:* the AI answers each assessment question from the processing record and documents, quoting the source.
  - *Person:* the assessor confirms or changes each answer (`AssessmentPages.jsx`).
- [ ] **AI-24 · Breach notification drafting**: Sahl.
  - *What:* drafts the SDAIA notification and the message to affected people from the breach record (`BreachPages.jsx`).
  - *Rule:* the 72-hour clock is unchanged, and a person sends.

### Audit and incidents

- [ ] **AI-25 · Answering audit requests**: MetricStream (evidence collection).
  - *What:* for an auditor's request (`RequestPage.jsx`), the AI proposes evidence from the library and drafts the response.
  - *Person:* the owner submits it.
- [ ] **AI-26 · Audit finding and opinion drafting**: ServiceNow (summarisation).
  - *What:* from scope test results, the AI drafts findings (condition, criteria, cause, effect) and the opinion (`OpinionPage.jsx`).
  - *Person:* the auditor edits and signs.
- [ ] **AI-27 · Incident summary and classification**: ServiceNow.
  - *What:* the AI summarises an incident, proposes its severity and the NCA notification need, and links related risks and findings.
  - *Person:* the handler confirms.

### Trust and reporting

- [ ] **AI-12 · Vendor document review** (with TPRM): Secureframe (answers from SOC 2 reports), Vanta, Drata, Sprinto.
  - *What:* runs Evidence Intelligence's condition checks on a vendor's ISO or SOC 2 report, or on its questionnaire answers.
  - *Result:* produces a vendor risk draft. The vendor owner decides.
- [ ] **AI-13 · Vendor questionnaire scoring**: Drata (agentic TPRM), OneTrust.
  - *What:* the AI scores the vendor's answers against the questionnaire, flags weak or missing ones and drafts follow-up questions.
- [ ] **AI-28 · Questionnaire answering**: Vanta, Drata, Secureframe, Sprinto, OneTrust.
  - *What:* the client uploads a security questionnaire, and the AI answers each question from approved policies and evidence, with sources.
  - *Rule:* an answer with no source is left blank. A person approves the set.
- [ ] **AI-29 · Report and board summaries**: ServiceNow, Archer.
  - *What:* on report generation (`GenerateReportPage.jsx`), the AI writes the narrative (posture, trend, top risks), citing the figures in the report.
  - *Person:* edits it before export.

### AI governance (the client's own AI)

- [ ] **AI-30 · AI system register**: Vanta, Drata, OneTrust, Sprinto, ServiceNow, Archer.
  - *What:* a register of the client's AI systems: owner, purpose, data used and risk level. Same pattern as the privacy registers.
  - *Mapping:* each system is mapped to SDAIA's AI ethics principles, with ISO 42001 and the NIST AI RMF later.
- [ ] **AI-31 · Finding AI apps through Entra**: Drata ("shadow AI agent discovery"), Sprinto.
  - *What:* the Entra connector lists the AI apps and service principals the tenant has consented to (Copilot, ChatGPT and others), and proposes them for the register (AI-30).
  - *Person:* the owner confirms each one.

### Not for RISYS (for now)
- **MCP server** (Vanta, Secureframe, VComply, OneTrust): it sends client data to outside AI models, which works against "nothing leaves the Kingdom".
- **No-code custom agents** (Sprinto): too broad before the built-in agents exist.
- **Runtime AI guardrails** (Archer, OneTrust): this is AI security infrastructure, not GRC.
- **Microsoft Teams assistant** (OneTrust): revisit after AI-16.
- **Knowledge graph** (MetricStream): the relational model plus document search already covers it.
