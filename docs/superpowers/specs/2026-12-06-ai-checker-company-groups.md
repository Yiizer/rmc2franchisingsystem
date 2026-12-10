# AI proposal checker and company groups: design and build plan

Date: 2026-12-06. Status: **plan, not started.** Decisions are in `TEAM_DECISIONS.md` ("2026-12-06: AI proposal checker returns; related companies").

## The problem

A client's branch (say "SM Supermarket – Lipa") gets a proposal through Agent A. Later the parent company ("SM Investments
Corporation") inquires through Agent B. Today the duplicate hold (`duplicateClients` in `lib/operations/client-rules.ts`) only
matches the same normalized company name or the same submitted file, so:

1. both agents work one client group, and
2. the group can be quoted different plans, rates or benefits.

## What the PO decided

- **Supervisor decides** who keeps a related client. No automatic "first agent wins" for related companies.
- **Same terms across a group.** A new proposal for a group member is checked against what the group was already quoted.
- **RMC2 standards = the plan catalog and the proposal templates.** `resources/private/catalog.json` (14 plans; each entry already
  holds its template text) and the D0xx Word templates. Nothing else.
- **Provider: Claude (Anthropic API).** Start on Claude Sonnet 5.5, compare Claude Haiku 5.5 before go-live. A separate account owned by the PO,
  monthly spend limit, zero data retention requested.

## Ground rules for the AI (all phases)

- **It flags; people decide.** The AI never changes rates, fields, documents, approvals, holds or protection by itself.
- **It reads only what we send it.** No web tools, no general knowledge in findings. **One exception (PO 2026-12-10):** to
  recognise organizations (is this a government body, which sector, what is it part of, is a unit missing) the AI may use what it
  knows about Philippine government and companies. It only flags and suggests; it never fills in a unit or changes the sector.
- **Every finding is checked by code before anyone sees it.** A finding that quotes a standard must quote text that really is in
  that template; a finding that quotes the proposal must quote text that really is in the proposal; a related-company finding must
  name a candidate we sent. Anything else is dropped and counted.
- **If the AI is down or over budget, work continues.** The plain rules still run; the screen says the AI check did not run.
- **Least data out.** Related-company checks send company name, industry, address and email domain, not people's names or phones.
  Proposal checks send the plan text and the proposal's terms, not the contact person's details.
- **Wording:** the AI parts are labelled ("AI check · staff review required"). This replaces the 2026-11-11 "no AI wording" rule for
  these two features only; `test-no-ai-text-browser` gets an allow-list for them.

## Organizations, units and sector (added 2026-12-10)

**Parent-organization list (no AI).** Supervisors and the Head keep a list of parent organizations (DOST, DepEd, DOH, DPWH, LGUs,
big company groups) with the names each is known by ("DOST", "Department of Science and Technology", and attached agencies such as
"PAGASA" if wanted), its sector, and its units when known (Region IV-A, PAGASA …). The list is seeded from the client directory:
we propose candidates and the PO confirms them.

- An account name that matches a listed name **joins that group automatically** (Phase A group key). This is what makes "always
  flag" hold for listed organizations: no hand-linking, no AI needed.
- **Unit not specified blocks the inquiry** (PO 2026-12-10). An account name that is only the parent ("DOST") gets the state
  "Unit not specified": staff cannot prepare the proposal until the unit is given, like today's `identify` state
  ("Client details needed"). "Request missing details" opens with "Which unit or office?" ticked.

**Related units are held like duplicates.** Head office, regional office or attached agency, in any order, two units of one group,
or a unit-less name: each is held for the supervisor with the earlier inquiry, its agent, its protection and what the group was
quoted. Unlike exact duplicates, a related-unit request is **never declined automatically**, even from the same agent after expiry
(`expiredSameAgent` does not apply to group matches); the supervisor decides.

**AI organization check** (runs with the Phase B related-company check, same call). For organizations not on the list, or to check
one that is, the AI returns:

- `sector`: Government / DepEd / Private / unsure, and `kind`: national agency, attached agency, GOCC, state university or college,
  LGU, constitutional body, private company, other;
- `parent`: the organization it belongs to, if any (PAGASA → DOST; a provincial hospital → the province);
- `unitMissing`: true when the name is a parent with no unit;
- `reasons` and `confidence`; `unsure` is always allowed.

What happens with it:

- **Sector mismatch is flagged.** Today `sector` comes from a word match on the business text (`lib/operations/forms.ts`: "deped"
  → DepEd, "gov" → Government, else Private), so "DOST" alone comes out **Private**. That matters because the BureauHealth programs
  (D023–D026, D097) are government-only in the catalog. When the AI's sector differs from the form's, staff see "Sector may be
  wrong: the AI reads this as a national government agency"; a person changes it.
- **Unit missing** from the AI is a flag for staff, who confirm it and then the block above applies. (A listed parent with no unit
  blocks without asking.)
- **A suggested parent** goes to the supervisor as a "same group?" suggestion (Phase B); confirming adds the organization or unit
  to the list, so next time the rules catch it without AI.
- Known limits: renamed or reorganized agencies, small local units, and private companies with government-sounding names. These
  come back as `unsure` or get corrected by the supervisor, and the list keeps the correction.

## Requesting missing details in the app (added 2026-12-10)

Replaces the email "Request missing details" now that inquiries come from Division Head / SOA accounts. Part of this plan
(PO 2026-12-10), together with turning off reading new inquiries from the inbox.

1. Staff press "Request missing details", tick what is missing (unit or office, address, contact person, headcount, …) and add a
   note. A flagged unit is pre-ticked.
2. The owning Division Head / SOA gets an in-app notice and a push; the client shows "Details needed" in My Clients with a form
   asking only for the ticked items. Status: "Waiting for agent details" (as today); protection starts as today.
3. Their answers update the inquiry (the original stays in history), the unit, sector and duplicate/group checks run again, and the
   inquiry returns to staff as "Preparing proposal".
4. A reminder goes out if there is no answer after a few days (number to set when building).
5. Turning off the inbox: new inquiries are no longer imported from email; the Requests page and the inbox settings are retired.
   Existing imported inquiries are untouched.

## Phase A: company groups (no AI)

The base for everything else, and useful on its own: once two companies are linked, the plain rules catch them every time.

**Data** (Postgres migration + rollback in `supabase/`, SQLite DDL in `lib/operations/database.ts`):

- `company_groups (id, name, created_by, created_at)`.
- `company_group_members (group_id, kind, value, added_by, added_at, note)`: `kind` is `company` (the normalized company key from
  `companyKeys`) or `historical` (a `historical_accounts.account_key`, so every sheet row of that account joins). One company belongs to at most one group (unique on kind+value).
- Changes are audited (who linked or unlinked what, and why, at least 10 characters).

**Matching:**

- `clientIdentityKeys` gets a `['group', <group id>]` key for a record whose company is in a group. The index sync
  (`synchronizeInquiryIndex`) looks the groups up; linking or unlinking a company queues every affected inquiry for reindex.
- `registryLockKeys` gets `ck:group:<id>` too, so two requests for one group can't both pass the check at once.
- `duplicateClients` returns a group match with the reason "Same company group (<name>)" and a new flag `related: true`
  (`DuplicateClientMatch`). Exact same-company matches keep today's rules unchanged.

**The supervisor's decision** (new actions on `reviewClientRegistration`, approving supervisors only, note required):

- `related-keep-existing`: the existing agent keeps the group; the new request is declined with the reason (existing decline flow).
- `related-separate`: both continue as separate deals; saved as an exception like today's `distinct`.
- `related-give-new`: see open question 1.

**Screens:**

- Client Directory and the inquiry's client panel: "Company group" with link / unlink (supervisors and the Head).
- Duplicate hold card: related matches show the group, the other agent, their protection end date and the three choices.

## Phase B: AI suggests related companies

Finds the links the first time, before a supervisor has made them.

1. **Candidates from our own data** (code, no AI): other inquiries and historical accounts sharing a distinctive company-name word
   (after dropping words like corporation, inc, branch, city names), the same email domain (not gmail/yahoo/etc.), the same address,
   or the same contact phone. At most 10, best first.
2. **AI judges the candidates**: for each one, `same group` / `unrelated` / `unsure`, with reasons that point to the fields compared.
   Structured output, validated as above.
3. **When it runs:** after intake and after the client details are saved, outside the database transaction. The result is stored on
   the inquiry (`relatedSuggestion`: candidates, verdicts, model, time, input hash) and not re-run unless the inputs change.
4. **What it does:** see open question 2. A supervisor's "yes, same group" creates the Phase A link; "no" is saved so it's not asked
   again.

## Phase C: AI checks the proposal against RMC2 standards

Extends the existing "Proposal checks" card (`app/operations-proposal-checks.tsx`), which keeps its current form checks.

> **Changed by the PO on 2026-12-10** (see `TEAM_DECISIONS.md`, "Division Head / SOA portal round"): Customize is removed and
> replaced by **Attach proposal** (a finished PDF). Group terms are compared **side by side by people, not by the AI**.

- **Input:** the catalog entry for the proposal's template (its template text) and the proposal's terms: either the filled fields of
  a template proposal, or the **text extracted from an attached PDF** (server side). There are no customized sections any more.
- **Output:**
  - `findings`: something in the proposal that differs from or isn't in the template, each with the proposal quote and the template
    quote (`D0xx`). For an attached PDF the proposal quote must really be in the extracted PDF text, or the finding is dropped.
  - `notCovered`: questions the templates don't answer. Shown as "Not covered by RMC2 standards", never guessed.
- **Attached PDF with no readable text** (a scan): the check does not run and says "AI check did not run: no readable text".
  Submitting and approving are not blocked.
- **When it runs:** on the "Check proposal details" button (server side), cached by input hash. It runs once more automatically when a
  proposal is submitted for approval, so the supervisor sees a result.
- **Group terms (no AI):** when the client is in a group, the proposal screen and the approval screen show the group's earlier
  approved or released proposals from the last 12 months side by side (plan, template, PDF link) for people to compare.
- **Approval:** the AI result never blocks approval.

## Shared AI module

- `lib/operations/ai/`: one client (`@anthropic-ai/sdk`), the prompts, the output schemas and the validators. Server only.
- Settings: `ANTHROPIC_API_KEY` (secret, server only), `RMC2_AI_MODEL` (default `claude-sonnet-5-5`), `RMC2_AI_MONTHLY_TOKEN_CAP`.
- Every call is logged in the existing `ai_usage` table (already append-only on Postgres) and in `health_events` as a new service `ai` (added to `HealthService`
  in `lib/operations/health-log.ts` and the IT console),
  so the IT console shows whether the AI is working. Admin Monitoring gets a monthly AI usage line back.
- Timeouts and retries; over the monthly cap the check is skipped with a notice.
- `PRIVACY.md` gets what is sent, to whom, and the retention setting.

## Testing

- Unit: group keys and reindex, group locks, related-match rules and the three supervisor actions; candidate finding; the output
  validators (fake quotes are dropped, unknown candidates are dropped); AI-down and over-cap paths. The AI is faked in these tests.
- Postgres: migration, rollback, grants, the group lock (`test-pg-*`).
- Browser: link/unlink a group, the related hold and decisions, the standards check results and the approval tick.
- **Accuracy check before go-live:** a set of fictional proposals with known problems (wrong benefit, changed rate, mixed templates,
  group differences) and fictional company groups, run on Sonnet 5.5 and Haiku 5.5. Built from fictional data only: no copies of
  real RMC2 data on any PC. Pick the model from these results.

## Build order

| Step | What | Who (AI team) |
|---|---|---|
| A1 | Tables, migration, rollback, grants | database-engineer |
| A2 | Group keys, locks, related matches, supervisor actions + tests | backend-developer |
| A3 | Group screens and the related hold card | frontend-developer |
| A3b | Parent-organization list, automatic group keys, "Unit not specified" block; seed candidates from the directory for the PO | backend-developer + frontend-developer |
| D1 | In-app "Request missing details" for the Division Head / SOA, reminders; inbox import turned off | backend-developer + frontend-developer |
| A4 | Review, then deploy to TEST and smoke check | code-reviewer, security-engineer, qa-engineer |
| B1 | AI module, usage log, health log, settings | ai-integration-engineer |
| B2 | Candidates, related-company judge and organization check (sector, parent, missing unit), storing and showing suggestions | ai-integration-engineer + frontend-developer |
| C1 | Standards check, group differences, approval tick | ai-integration-engineer + backend-developer + frontend-developer |
| C2 | Accuracy check (Sonnet vs Haiku), privacy notes, review, TEST deploy | qa-engineer, security-engineer, code-reviewer |

Phase A and D1 need nothing from outside and can start now. B and C need the API key.

## Before B and C can start

- The PO creates a separate Anthropic account for this system (PO 2026-12-10), sets the monthly spend limit (US$25 to start) and
  asks for zero data retention.
- The PO adds the API key to the Vercel project as a secret (TEST first). We never see or store it elsewhere.

## Decided (PO 2026-12-10: "go with your recommendations")

1. **Giving the client to the new agent:** allowed while Agent A's protection is still running. A's registration closes as
   "transferred" with the supervisor's reason (action `related-give-new`).
2. **AI suggestion:** holds only when the AI says "same group" **and** the other client is protected by a different agent;
   otherwise it is a note.
3. **Old-sheet clients:** historical directory accounts can be group members.
4. **Who links and unlinks groups:** approving supervisors and the Head.
5. **Same terms** means plan, rates and benefits.
6. **Group proposals count** if sent or approved in the last 12 months.
7. **The agent who loses the group is told:** an in-app notice to the owning Division Head / SOA.
8. **AI results are shown to** employees and supervisors; Division Heads and SOAs do not see them.

## Volume and budget (PO 2026-12-10)

- A bit more than 100 inquiries a month. At about US$0.10 per inquiry on Sonnet 5.5 (one related-company check and two proposal
  checks) that is about US$10–15 a month.
- Spend limit US$25 a month: about twice the expected use, leaving room for extra "Check again" runs and the accuracy check. The
  app's own cap (`RMC2_AI_MONTHLY_TOKEN_CAP`) is set a little under it, so the app stops calling and says so before the provider
  refuses. Review after the first month.
