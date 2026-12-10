# Build plan: organization groups, unit check, in-app details request

Date: 2026-12-10. Design: `docs/superpowers/specs/2026-12-06-ai-checker-company-groups.md`. This plan covers Phase A
(organization groups, the unit block, the supervisor's related-client decisions) and D1 (in-app "Request missing details", inbox
import off). **No AI in this plan.** Branch: `ai-checker-groups` (from `phase-4-postgres`).

## Storage: no migration

The organization list lives in `settings('organization_list')` as JSON, like the Divisions & Branches table
(`lib/operations/division-store.ts`). No new table, no Postgres migration, no grant change. Group keys go into the existing
`inquiry_keys` index; `PROJECTION_VERSION` goes from `'2'` to `'3'` so every inquiry is re-indexed once, and saving the list calls
`enqueueFullReindex()`.

## Contracts

### Organization list (`lib/operations/organizations.ts`, pure and client-safe)

```ts
type OrganizationSector = 'Government' | 'DepEd' | 'Private';
type Organization = {
  id: string;            // stable, e.g. 'org-dost'
  name: string;          // display name, e.g. 'DOST'
  sector: OrganizationSector;
  names: string[];       // every name it is known by: 'DOST', 'Department of Science and Technology', 'PAGASA' …
  members: string[];     // normalized company keys a supervisor linked by hand ("SM Supermarket Lipa")
};
type OrganizationList = { organizations: Organization[]; updatedAt?: string; updatedBy?: string };
```

- Names are compared with `normalizeClient` + the same suffix rules as `company()` in `client-rules.ts`. A name must be at least 3
  characters after normalizing (so "DA" can't match "Da Vinci"; use "Department of Agriculture").
- `matchOrganization(companyName, list)` → `{ organization, unitMissing } | null`:
  - matches when the normalized company is in `members`, or an organization name appears in it as whole words;
  - `unitMissing` is true when, after dropping filler words (`the`, `philippines`, `republic of the philippines`), the company is
    exactly one of the organization's names (e.g. "DOST", "Department of Science and Technology"). Anything more ("DOST Region
    IV-A", "DOST Central Office", "PAGASA") counts as a unit;
  - a member match never has `unitMissing`;
  - if two organizations match, the longest matching name wins.
- Default list (used when the settings row does not exist yet): Philippine national departments only, public names, no client
  data. DOST (+ "Department of Science and Technology"), DepEd (sector DepEd, + "Department of Education"), DOH, DPWH, DILG,
  DENR, DOLE, DTI, DSWD, DICT, DOF, DBM, DOTr, DOE, DFA, DND, DOJ, DOT, DHSUD, DAR, DMW, Department of Agriculture: each with
  its full name, sector Government unless stated. The PO edits it from there.

### Store and API (`lib/operations/organization-store.ts`, routes in `app/api/operations/[[...path]]/route.ts`)

- `GET organizations`: anyone who `canSeeAllInquiries`.
- `PUT organizations` (whole list, zod-validated): `canApproveProposal` (approving supervisors and the Head). Rejects duplicate ids,
  a name used by two organizations, names under 3 characters. Saves, records a security event, calls `enqueueFullReindex()`,
  logs health `config` / `organizations` after commit (same shape as `saveDivisionTable`).
- `POST organization-link` `{ inquiryId, revision, organizationId, note }` (note ≥ 10 chars, `canApproveProposal`): adds that
  inquiry's normalized company key to the organization's `members`, audits on the inquiry, re-runs its client review.
- `POST organization-unlink` `{ organizationId, member, note }`: removes a member key.
- `GET organization-suggestions` (`canApproveProposal`): computed in the app, never exported. Groups company names from
  inquiries and historical accounts by their leading word(s); returns groups of 3+ names not covered by the list, with counts and
  up to 5 example names each. Read-only.

### Matching (`client-rules.ts`, `inquiry-index.ts`, `client-service.ts`)

- `clientIdentityKeys(record, orgs?)` adds `['group', organization.id]` when the company matches an organization. All server call
  sites pass the list (index sync, `registryLockKeys`, `matchingInquiries`); the list is read once per request/transaction.
- `duplicateClients(record, records, now, orgs?)`: a candidate with the same group key (and not the same company or file) is a
  match with reason `Same organization: <name>` and a new flag `related: true` on `DuplicateClientMatch`. Every existing filter
  (closures, precedence, exceptions, expiry) applies unchanged. **`expiredSameAgent` is only set for same-company / same-file
  matches**, so a related unit is never declined automatically.
- `ClientReview` gets `unit?: { organizationId: string; organization: string }` when `unitMissing`. `ClientState` carries it too.
  `assertClientReady` refuses with 409: "Which unit or office of <org>? Correct the account name or request it from the agent."
  The `identify` exception (`allowIdentify`) does not lift it. Saving a corrected account name re-runs the check.

### Supervisor decisions on a related match (`reviewClientRegistration`)

New actions, `canApproveProposal` only, `matchId` required, note ≥ 10 chars, the match must have `related: true`:

- `related-keep-existing`: this (newer) inquiry is declined: closure `declined`, reason "Same organization: kept by <agent> in
  <id>: <note>", `relatedId`, status `Declined`. No email. In-app notice to this inquiry's owner (if any).
- `related-separate`: same effect as `distinct` for that one match (exception saved both ways as today).
- `related-give-new`: the existing inquiry closes as `transferred` (reason, `relatedId` = this one) **even while its protection
  runs**; this inquiry gets the exception and continues. In-app notice to the existing inquiry's owner ("the agent who loses the
  group is told"). Same locks and colleague checks as `reassign-expired`.

### In-app details request (D1)

- `detailRequests` entries get optional `channel: 'app'`, `items: string[]` (form field keys from `FORM_GROUPS`), `note`,
  `ownerId`, `answeredAt`, `answeredBy`, `answers`. Old email entries stay as they are.
- `POST request-details` `{ revision, items, note }` (staff who `canPrepareProposal`):
  - needs `ownerId`; without one, 409 "Link this inquiry to a Division Head or SOA first.";
  - when the client review has `unit`, `company` must be among `items` (the server adds it if missing);
  - starts protection as today (`startClientProtection(..., 'details')`), status `Waiting for agent details`, audit, in-app notice
    + push to the owner. **No email.** Only one open request at a time (a new one replaces the open one's items, keeping history).
- Owner side (`owner-view.ts` and its whitelisted routes): the owner's client view returns the open request (items, labels,
  note, current values). `POST owner-details` `{ inquiryId, revision, answers }` by the owner, or by their Division Head for an
  SOA client (`visibleOwnerIds`). Answers must be exactly the requested keys, trimmed, max 500 chars, none blank. Updates
  `fields` (history keeps before/after), marks the request answered, status → `Preparing proposal` when it was
  `Waiting for agent details`, re-runs the client review (duplicates, groups, unit), in-app notice to the staff member who asked.
- The `company` item is labelled "Account name with unit or office (e.g. DOST Region IV-A)" when the review has `unit`.
- Reminders: not in this plan (D2).

### Inbox import off

- `inboundConnected()` and the mailbox check return "off" unless `RMC2_INBOX_IMPORT=on`. The cron route answers `{ skipped: 'off' }`.
  Requests is hidden from the menu when the inbox is off. Imported inquiries and stored inbound rows are untouched. The IT
  console shows the inbox as "Off" (not an error).

## Steps

1. **Server** (backend-developer): `organizations.ts`, `organization-store.ts`, matching, unit block, related decisions, routes,
   in-app details request and owner answer, inbox flag, `PROJECTION_VERSION` 3. Tests below. Owns `lib/operations/**`,
   `app/api/**`, `scripts/test-organization-*.mjs`, `scripts/test-details-inapp.mjs`.
2. **Screens** (frontend-developer, after 1): Organizations page (list, names, members, suggestions; read-only for those who can't
   edit), the related hold card with the three decisions, the "Unit not specified" banner, the Request-missing-details form
   (ticks, pre-ticked unit), the owner's "Details needed" form in My Clients, Requests hidden when the inbox is off.
3. **Checks** (qa-engineer, code-reviewer, security-engineer): see Testing.

## Testing

- New, local (feedback-harness, nothing sent): organization matching and unit detection; group hold in each order (head office
  first, unit first, two units, unit-less name); no automatic decline for related units; the three decisions incl. permissions
  and the notice; list save permissions, validation and re-index; `organization-link`; in-app request (no owner → 409, unit
  pre-added, protection, status), owner answer (wrong owner 404, extra keys refused, status back, review re-run); inbox off.
- Existing that must still pass: `test-duplicate-company-rule`, `test-client-protection`, `test-roles-scoping`, `test-soa-branch`,
  `test-division-team`, `test-protection-reminders-employees`, `tsc`, `lint`, `theme:check`, `next build`.
- Postgres: `test-pg-http` / `test-pg-concurrency` with `scripts/pg-local.mjs` (made-up data only).
- Browser: the new screens on a local server, light/dark and phone width.
- Nothing is deployed and no online database is touched without the PO's go-ahead.
