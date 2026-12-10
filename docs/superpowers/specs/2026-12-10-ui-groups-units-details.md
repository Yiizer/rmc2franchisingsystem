# UI spec: organizations, unit check, related hold, in-app details request

Date: 2026-12-10. From the ui-ux-designer pass, with the tech lead's decisions on its open questions and the server contract as
built (see "Server contract as built"). Plan: `docs/superpowers/plans/2026-12-10-groups-units-inapp-details.md`, step 2.

## Global rules
- Plain words, no AI wording. Light mode default; tokens only (`var(--ops-*)`, no hex) so `npm run theme:check` passes.
- Loading = skeletons from `operations-skeleton.tsx`. Errors = `<p className="ops-message amber" role="alert">… <button className="ops-btn">Try again</button></p>`. Toasts = `sonner`.
- Phone 390px: no sideways scroll, inputs 16px, tap targets ≥ 40px (checkbox rows ≥ 44px).
- Meaning never colour-only: amber states carry an icon and a word.
- Dialogs use `Modal` from `operations-common.tsx`; bodies `ops-pad`, actions `ops-actions` (Cancel left of primary).

## Server contract as built (read these files, don't guess)
- Types: `lib/operations/types.ts` (`ClientState.unit?: {organizationId, organization}`, `DuplicateClientMatch.related?`,
  `DetailRequest`, `MailStatus.inboxImport`), `lib/operations/organizations.ts` (`Organization` with
  `members: {key,name,linkedBy,linkedAt}[]` and `excludes` of the same shape — "Not part of this organization"),
  `lib/operations/detail-items.ts` (`DETAIL_ITEMS` = the requestable fields with labels and groups; use this, not all of
  `FORM_GROUPS`: agent fields, division, branch and request date can't be requested), `UNIT_LABEL`.
- Routes (`app/api/operations/[[...path]]/route.ts`): `GET organizations`; `POST organizations {organizations, updatedAt?}` —
  **send back the `updatedAt` you loaded (none if it was the default list)**, 409 means someone else saved: reload; `POST
  organization-link` / `organization-exclude {inquiryId, revision, organizationId, note≥10}`; `POST organization-unlink
  {organizationId, member, note≥10, list?:'members'|'excludes'}`; `GET organization-suggestions` → `{groups:{key,count,examples}[]}`;
  `POST inquiries/:id/review-client {revision, action:'related-keep-existing'|'related-separate'|'related-give-new', matchId, note}`;
  `POST inquiries/:id/request-details {revision, items, note?}` (needs handling, 423 otherwise; 409 without an owner);
  owner `POST owner-details {inquiryId, revision, answers}`; owner client DTO `detailsRequest: null | {revision, askedAt, note,
  items:{key,label,value}[]}`; owner status label "Waiting for your details".
- Related match reason text: `Same organization: <name>`.

## 1. Organizations page
- **Menu:** `operations-shell.tsx`, RECORDS group after Client Directory, `item('Organizations','Organizations',Network,…)`; shown
  when `canSeeAllInquiries(user)` and not owner-scoped and not Admin. `hashPage` `organizations: 'Organizations'`.
  `operations-app.tsx`: `{page==='Organizations'&&canSeeAllInquiries(user)&&<OrganizationsPage canEdit={canApproveProposal(user)}/>}`.
- **Files:** new `app/operations-organizations.tsx` + `.css` (`ops-org-*`), reusing `./operations-divisions.css` and every `ops-div-*`
  class. In `operations-divisions.tsx`: export `TagInput`, add optional `readOnly` and `noun` (default "spelling") props; Divisions
  copy unchanged.
- **Layout:** same two panes as Divisions & Branches. Heading h1 "Organizations"; p "Big organizations such as DOST or DepEd, and
  the names each one goes by. When an account name matches, the inquiry is checked against other inquiries from the same
  organization. A name that is only the organization, with no unit or office, needs the unit before a proposal can be prepared."
  + " Last saved {Manila date}." Read-only users add "You can look at this list. Approving supervisors and the Head change it."
- **Stats tiles:** organizations · names covered · linked companies; editors also "{n} suggested groups" (amber, `ops-div-stat-warn`,
  "–" until suggestions are opened).
- **Rail:** search ("Find an organization or name"; matches name, names, linked companies; hits show "matched: …"); editors: pinned
  "Suggested from your clients" (Lightbulb, count pill); alphabetical list (name, meta "Government · 4 names · 2 linked", count
  pill of linked companies when > 0); editors: "Add organization" inline form (placeholder "e.g. Department of Health").
- **Detail pane:** eyebrow "Organization" / "New organization · not saved yet"; h2 name (input when new, maxLength 60); chips
  sector, names, linked; editors: "Delete organization" (danger).
  - Sector select Government / DepEd / Private. Help: "Decides which programs can be offered. Government and DepEd accounts get the
    government-only programs."
  - "Names it goes by": `TagInput noun="name"`, help "Any account name that contains one of these names as whole words joins this
    organization. Include the full name and the short name, for example DOST and Department of Science and Technology. Each name
    needs at least 3 letters, so write Department of Agriculture, not DA."
  - "Linked companies" (help "Companies a supervisor linked by hand because their name does not contain any name above.") and
    "Not part of this organization" (help "Companies a supervisor marked as not belonging here, so they are never grouped or
    blocked because of a shared name."): rows show `name`, `overflow-wrap:anywhere`, editors get an Unlink / Remove button
    (aria-label "Unlink {company} from {organization}"). Empty: `ops-div-empty` "No companies linked by hand." / "None."
  - Unlink/remove is immediate (own endpoint, reason ≥ 10 chars dialog: title "Unlink {company}?", body "{company} will no longer
    be treated as part of {organization}. Inquiries from it are checked again against the list." — for excludes: "Remove
    {company} from Not part of {organization}?" / "It can be grouped with {organization} again if its name matches."; buttons Cancel /
    danger "Unlink company"|"Remove"; busy "Unlinking…"; toast "{company} unlinked from {organization}."). Disabled while the draft
    has unsaved changes: "Save or discard your changes first."
- **Save bar:** reuse `ops-div-savebar`: "**{n}** organization(s) changed · not saved yet", Discard, Save changes ("Saving…"). Toast
  "Organizations saved. Every inquiry is being checked against the new list." Client checks before saving: "Give the organization a
  name." · "There is already an organization called "X"." · "“DA” is too short. Names need at least 3 letters." · "“DOST” is already
  used by another organization (DepEd)." Server message as-is otherwise; 409 → "Someone else saved this list. Reload to see their
  changes." with Reload.
- **Delete** (staged): confirm "Delete {name}?" "Inquiries that matched it are no longer grouped. Nothing changes until you save."
  (+ "Its {n} linked companies are unlinked with it." when > 0).
- **Suggestions pane** (editors): loads on first open; h2 "Suggested from your clients"; p "Groups of three or more company names
  that start the same way and are not on the list yet. Add the ones that belong together." Cards: label, "{n} company names", up to
  5 example tags, "+{n} more", primary "Add as organization" → adds a draft organization (name = label, names = [label], sector
  Private), selects it, focuses sector, hint "Check the sector and add the other names, then save.", card removed, status "{label}
  added to your draft." Loading `SkeletonCards` "Loading suggestions…"; empty "No suggestions right now." "Groups of three or more
  similar names that are not on the list show up here."; error "We couldn't work out suggestions." + Try again.
- **States:** loading `SkeletonSplit` "Loading organizations…"; load error + Try again; empty list ("No organizations yet.", editors
  "Add the first organization", others "Ask an approving supervisor to add them."); read-only: no Add/Delete/Unlink/Suggestions,
  fields as text, no save bar, line "Only approving supervisors and the Head can change this list."
- **Phone:** as Divisions at ≤ 760px: picker select "Organization" (options "{name} · {n} names", + Suggestions for editors), member
  rows stack, save bar full width, suggestion buttons full width.
- **A11y:** `aria-current` on the selected rail item; status line `sr-only role="status"`; unlink dialog returns focus to its
  button, or to the "Linked companies" h3 (`tabIndex=-1`) if the row is gone.

## 2. Related hold card (`operations-client-protection.tsx`, `duplicate` branch)
- When the selected match has `related`: title "On hold · Related to {agentName}'s inquiry", subtitle "{inquiryId} · {reasons[0]}".
- `ClientComparison` (`operations-client-comparison.tsx`), related only: row "Account owner" (each side's `ownerAgent.name` or "Not
  linked"); Protection shows "{n} days left · until {Mon D, YYYY}" / "Expired {date}"; evidence line "Matched on: Same organization:
  DOST. These are different accounts of one organization, not the same account, so nothing is declined automatically." (+ "The
  earlier protection ended on {date}. This still needs a decision because it is a different unit." when expired). "Open existing
  inquiry" and "Recheck availability" stay.
- `ProtectionIndicator` (also in list rows): all matches related → "Related · on hold" (warning, TriangleAlert).
- **Decisions** (new `app/operations-related-decision.tsx`, CSS `ops-related-*` in `operations-client-protection.css`), replacing the
  card's actions for related matches (no Suggested step, BOR, Confirm different, Approve after expiry or Decline). Approving
  supervisors (`canApproveProposal`): a `role="group" aria-label="Decide this related request"` column of three
  `ops-resolution-option` rows, none marked suggested, disabled while locked/busy:
  | Option | Icon | Sentence | Button |
  |---|---|---|---|
  | Keep with existing agent | ShieldCheck | "{ExistingAgent} keeps {Org}. This request is declined." | danger "Keep with {ExistingAgent}" |
  | Both continue separately | Split | "Both inquiries go ahead as separate deals. Nobody is declined." | "Keep both separate" |
  | Give to new agent | ArrowRightLeft | "{ExistingAgent} loses {Org}. This request, from {NewAgent}, continues." | danger "Give to {NewAgent}" |
- **Confirm dialog** (one component, three variants), "What happens" `<ul>`:
  - Keep: title "Keep {Org} with {ExistingAgent}?" · "{thisId} ({NewAgent}) is declined and moved to Archives." · "{ExistingAgent}
    keeps {Org} under {existingId}." · "No email is sent." · "{ThisOwner} is told in the app." / "Nobody is told in the app: this
    inquiry has no Division Head or SOA linked." Primary danger "Decline this request".
  - Separate: "Let both inquiries continue?" · "{thisId} and {existingId} go ahead as separate deals." · "Nobody is declined and
    nobody is told." · "This check will not come back for these two inquiries." Primary "Keep both separate".
  - Give: "Give {Org} to {NewAgent}?" · "{existingId} ({ExistingAgent}) is closed as transferred today, even though its protection
    runs until {date}." · "{thisId} ({NewAgent}) continues." · "{ExistingOwner} is told in the app. No email is sent." / "Nobody is
    told in the app: {existingId} has no Division Head or SOA linked." Primary danger "Transfer to {NewAgent}".
  - Reason textarea (label "Reason (at least 10 characters)", rows 4, max 3000, `ops-char-count`, `aria-describedby` the list);
    primary disabled until ≥ 10 trimmed chars; busy "Saving…"; error `ops-client-error role="alert"`; 409 → "This inquiry changed
    while you were deciding. Close this and check it again." (keep the reason). Toasts: "Request declined. {Org} stays with
    {ExistingAgent}." / "Both inquiries continue separately." / "{Org} given to {NewAgent}. {ExistingAgent} was told." Then
    `onChange(result.inquiry)` and `onRefresh()`.
- **Non-approvers:** no buttons; note (`ops-readonly-explanation role="note"`, Info): "An approving supervisor or the Head decides
  this: {up to 3 names}…". Employees keep "Recheck availability".
- **Several matches:** chips as today; decisions apply to the selected one; mixed exact + related → hint "Decide every match to
  clear the hold."
- **Approvers also get** (decision 2026-12-10, open question 1): "Not part of {Org}" link-button under the options → reason dialog →
  `organization-exclude` (sentence: "{company} is marked as not part of {Org}. It is no longer grouped with {Org} or blocked for a
  missing unit. You can undo this on the Organizations page."). Toast "{company} marked as not part of {Org}."

## 3. "Unit not specified" banner
- New `app/operations-unit-banner.tsx` (`UnitNotSpecified`), rendered in `operations-workspace.tsx` on step 0 right after the
  `ops-shared-mobile` block, before `HistoricalMatches`. Reuse `.ops-client-identify` (amber, TriangleAlert 20, `role="status"`),
  `.ops-unit-actions` (flex-wrap, gap 8px).
- Copy: **Unit not specified** — "“{company}” names only {Org}. Say which unit or office this is for, for example “{Org} Region
  IV-A”. A proposal cannot be prepared until then."
- Buttons: "Correct the account name" (`setEditGroup(0); setEditOpen(true)`, focus Account name, hint "Add the unit or office, for
  example DOST Region IV-A."), primary "Request missing details" (opens section 4 with the unit item). Approvers also: link-button
  "Not part of {Org}" (same exclude dialog as section 2) and "Link to another organization…" is not needed (link happens from the
  Organizations names or the hold card).
- Not handling yet: buttons `aria-disabled` + title, line "Start handling to change this."
- Open request including company (status "Waiting for agent details"): replace buttons with "Waiting for the agent: {Owner} was
  asked for the unit on {date}." + "Correct the account name".
- Workspace: `WorkspaceSteps` disables steps 2 and 3 when `clientState.unit`; step 1–2 context notice "Unit not specified.
  Templates and the proposal wait for it." with "View client check". `ProtectionIndicator`: "Unit not specified" pill (warning)
  instead of "Client check needed"/"Not started", also in `operations-inquiry-list.tsx`. Saved name clears it → toast "Unit found.
  You can choose a template now." Don't duplicate the server 409 toast.

## 4. Request missing details (staff)
- Replaces the email modal in `operations-workspace.tsx` (`detailsOpen` modal, `requestMissingDetails()`, `detailsBody`,
  `SaveAsTemplate`, mail-redirect wording). New `app/operations-request-details.tsx` (`RequestDetailsModal`, `DetailsWaiting`) +
  `.css` (`ops-reqd-*`). Helper text in `.ops-form-followup`: "Ask the Division Head or SOA to complete or confirm the form. They
  answer in the app, no email."
- Modal "Request missing details" (wide): owner line "Asking: {Owner} · {Division Head|SOA} · {division}"; intro "Tick what you need.
  They see a form in My Clients with only these items. No email is sent."; one `<fieldset>`/`<legend>` per `DETAIL_ITEMS` group,
  2-column grid (1 column ≤ 560px); each row a `label.ops-check.ops-reqd-item` with checkbox, label and "Now: {value}" (ellipsis,
  full text in title) or "Not supplied" + `ops-review-missing` "Missing". Company row uses `UNIT_LABEL` and is ticked + disabled
  while `clientState.unit` ("Needed to clear Unit not specified.", `aria-describedby`). "Tick all missing" link when any requestable
  field is empty. Note (optional, rows 3, max 1000 — server allows 2000): hint "The agent sees this above the form. For example:
  please confirm which office signs the proposal." Live count "{n} items selected" / "Tick at least one item." Buttons Cancel /
  primary Send "Send request" (busy "Sending…"), disabled at 0 items / not editable / busy.
- No owner: replace the form with amber "**Link this inquiry to a Division Head or SOA first.** Details are asked for in the app, so
  the inquiry needs an owner." + "Link an owner" (closes, `setEditGroup(0);setEditOpen(true)`); no Send.
- Open request exists: blue note "You already asked {Owner} for {n} items on {date}. Sending again replaces that request. The
  earlier one stays in the history.", prefilled, primary "Send updated request".
- Errors: amber in the modal, form kept; network adds "Nothing was sent."; 423 → server message. Success: close, toast "Request sent
  to {Owner}. They will see it in My Clients."
- History: `channel==='app'` entries show "Asked in the app for: {labels}" + note, no "view email" link.
- `DetailsWaiting` replaces `.ops-form-followup` while waiting: "Waiting for agent details" · "Asked {Owner} on {date} ({age}) by
  {staff}." · item chips `ops-reqd-chip` · note · "Change request" (editors). After the answer: green "{Owner} sent the details on
  {date}. Updated: {labels}. The original answers stay in the history." until the next request.
- Hide the "details" card in `operations-email-templates.tsx` (no details email any more).
- Phone: groups single column; `.ops-reqd-body{max-height:calc(100dvh - 190px);overflow:auto}` with actions outside it; check at 390px.

## 5. Owner "Details needed"
- `operations-owner-clients.tsx`: filter `details` (`c => !!c.detailsRequest`) + chip "Details needed" (count); badge under
  `<OwnerStatus>` `<span className="ops-badge amber ops-oc-need"><TriangleAlert size={12} aria-hidden/>Details needed</span>`, also
  on the phone card; row aria-label "Open {client}, details needed"; banner when count > 0 and filter not active: "{n} client(s)
  need(s) details from you." + "Show them". CSS `.ops-oc-need` in `operations-owner-app.css`.
- `operations-owner-client.tsx`: first card in `ops-oc-main`, `ops-card ops-oc-details`, aria-label "Details needed", h2 with
  TriangleAlert: "Franchising needs a few details to prepare the proposal for {client}." (Division Head on an SOA client: "…for
  {client}, submitted by {SOA}. You can answer for them as their Division Head."); note as blockquote with label "Note from
  franchising"; form with one field per item in server order, prefilled, hint "Now on file: {value}" / "Nothing on file yet":
  textarea for address/hospitals/dental, email for contactEmail, tel for contactPhone, numeric for employees/dependents, select
  Government/DepEd/Private for sector, text otherwise; maxLength 500, required. Company with the unit label: hint "For example:
  DOST Region IV-A. Please add the unit or office to the name."; unchanged value (case-insensitive) refused "Add the unit or office,
  for example DOST Region IV-A." Blank → "Please fill this in." (`aria-invalid`, focus first invalid). Submit primary Send "Send
  details" (busy "Sending…", controls disabled).
- Success: status panel (focus, `tabIndex=-1`) CheckCircle2 "Details sent" "Franchising has them and will carry on with {client}. We
  will tell you if anything else is needed." + toast "Details sent to franchising." + `onChanged()`.
- Errors keep answers: network/5xx "We couldn't send your details. Nothing was saved. Please try again."; 404 "This request is no
  longer open. It may already have been answered." + Reload; 409 "This client was updated while you were typing. Your answers are
  still here. Send again." (refetch, keep typed values).

## 6. Requests hidden when the inbox is off
- `operations-shell.tsx`: `canReviewInbound(user)&&mail?.inboxImport===true&&item('Requests',…)`; same in `operations-app.tsx`;
  `#requests` while off → Dashboard (effect). Requests code stays.

## Acceptance (summary)
Menu visibility by role; edit vs read-only on Organizations; client-side validation without a request; save/409/discard; unlink and
exclude with reasons; suggestions add to the draft; related card copy, three decisions with dialogs and toasts, non-approver view,
"Related · on hold" pill; unit banner, step disabling, clearing toast; request modal (no-owner, replace, send, waiting panel, no email
wording); owner badge, banner, form validation, success and errors; Requests hidden when off; no sideways scroll at 390px; tab
order and focus return in dialogs.
