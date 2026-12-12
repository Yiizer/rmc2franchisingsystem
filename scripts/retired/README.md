# Retired Pre-Revamp Browser Suites

Retired per PO decision (2026-12-13). These 15 Playwright browser suites were written for pre-revamp screens and removed workflows (email-era approvals, old staff-login `<select>`, inline Customize / document editor, "AI template advisor" cards, concurrent `Help alongside` / single `Handling: you` nodes, pre-revamp dashboard/sidebar, and dev `.data/` fixtures).

Every still-live behaviour that was not already checked by a current passing suite was first closed in `scripts/test-retired-coverage-browser.mjs` (19 checks, verified against a fresh isolated QA server on port 5194 with Brave using `[TEST]` fixtures only) before moving these files here via `git mv`.

Shared helpers still used by current suites (such as `scripts/revamp-navigation.mjs`) remain in `scripts/`.

## Summary by suite

| Suite | COVERED | GONE | GAP closed | Total |
| --- | ---: | ---: | ---: | ---: |
| `test-activity-scroll.mjs` | 5 | 4 | 3 | 12 |
| `test-browser.mjs` | 4 | 3 | 4 | 11 |
| `test-client-protection-browser.mjs` | 2 | 1 | 2 | 5 |
| `test-document-editor-browser.mjs` | 2 | 1 | 7 | 10 |
| `test-form-viewer-browser.mjs` | 2 | 1 | 5 | 8 |
| `test-franchising-final-smoke.mjs` | 0 | 2 | 2 | 4 |
| `test-franchising-ux-browser.mjs` | 2 | 2 | 5 | 9 |
| `test-pinned-proposal-sidebar.mjs` | 4 | 2 | 2 | 8 |
| `test-revamp.mjs` | 3 | 1 | 5 | 9 |
| `test-submitted-pdf.mjs` | 0 | 1 | 4 | 5 |
| `test-workspace-cards-browser.mjs` | 0 | 1 | 3 | 4 |
| `test-workspace-compact-browser.mjs` | 2 | 0 | 4 | 6 |
| `test-workspace-design-browser.mjs` | 2 | 0 | 5 | 7 |
| `test-workspace-improvements.mjs` | 2 | 1 | 1 | 4 |
| `test-workspace-upgrade-browser.mjs` | 3 | 3 | 4 | 10 |
| **Total** | **33** | **23** | **56** | **112** |

---

## 1. `test-activity-scroll.mjs`

| Behaviour | Status | COVERED by / GONE because / GAP closed in |
| --- | --- | --- |
| Opening an inquiry alone does not claim it or change contributor history | COVERED | `scripts/test-workflow.mjs` ("Viewing does not record a handler"); `scripts/test-exclusive-handling.mjs` ("Start handling is required...") |
| Starting handling claims activity without changing revision; leaving releases activity | COVERED | `scripts/test-exclusive-handling.mjs` ("Start handling is required..."; "Release to queue saves before unlocking") |
| Two staff accounts see live handling notices and can explicitly "Help alongside" without lock | GONE | Replaced by exclusive single-handler locking (`scripts/test-exclusive-handling.mjs` asserts `Help alongside` is absent and concurrent edits return 423) |
| Presence API enforces auth (403 admin), multi-tab scoping, outsider leave block, and late heartbeat rejection | COVERED | `scripts/test-exclusive-handling.mjs` (lines 37–44: admin 403, multi-tab scoping, outsider leave blocked, late heartbeat ignored) |
| Presence API rejects unknown inquiry (404) and invalid tab UUID (400) | GAP closed | `scripts/test-retired-coverage-browser.mjs` ("Presence activity API rejects unknown inquiry (404) and invalid tab UUID (400)") |
| Disconnected activity expires after 90 seconds | COVERED | `scripts/test-exclusive-handling.mjs` (lines 45–49: backdates `seen_at` and confirms expired lease cannot save/reclaim) |
| Editing starts handling automatically | GONE | Replaced by explicit `Start handling` exclusive lock (`scripts/test-exclusive-handling.mjs` verifies save without `Start handling` returns 423) |
| Embedded PDF scrolls independently (including mouse-wheel input) with fill details stationary | GAP closed | `scripts/test-retired-coverage-browser.mjs` (mouse-wheel scroll over `Scrollable proposal document` keeps `window.scrollY` and `.ops-doc-fields` top unchanged); read-only and CSS scroll also in `scripts/test-exclusive-handling.mjs` & `scripts/test-workspace-refinements-editor.mjs` |
| Independent document scrolling works beside AI comments (`.ops-ai-notes` / "Close AI notes") | GONE | Right-side `.ops-ai-notes` column removed; replaced by inline Proposal checks dock, and "AI" wording removed per PO decision (`scripts/test-no-ai-text-browser.mjs`) |
| Fill controls remain visible on short laptop viewport (1366x720) and phone preview (390x844) has no horizontal overflow | COVERED | `scripts/test-workspace-refinements-editor.mjs` (short-screen 1536x680 field/dock/PDF layout & 390x844 mobile editor overflow) |
| Template preview modal has one vertical scrollbar (`ops-doc-document-area`) while dialog and form stay still | GAP closed | `scripts/test-retired-coverage-browser.mjs` (template preview modal scroll & single `.ops-doc-document-area` scroller check) |
| Customized document uses the same scroll pane and keeps its formatting toolbar pinned | GONE | PO decision (2026-12-10): Customize → Attach proposal; inline document editor and formatting toolbar removed (`scripts/test-attached-proposal.mjs`) |

## 2. `test-browser.mjs`

| Behaviour | Status | COVERED by / GONE because / GAP closed in |
| --- | --- | --- |
| Browser login with username/email + password works with real session cookie | COVERED | `scripts/test-workspace-pagination-browser.mjs` (lines 38–40); `scripts/test-it-console-browser.mjs` (lines 11–18) |
| My Inquiries navigation works | COVERED | `scripts/test-exclusive-handling.mjs` & `scripts/test-workspace-pagination-browser.mjs` (via revamped `Inquiries` sidebar item, defaulting to `Mine` for Employees; verified in `scripts/test-retired-coverage-browser.mjs`) |
| Browser Excel upload (`Import agent form`) creates an inquiry | GONE | PO decision (2026-12-11): staff import off by default unless `RMC2_STAFF_IMPORT=on`; replaced by Division Head / SOA `Submit inquiry` (`scripts/test-phase2-ui-browser.mjs`, `scripts/test-no-staff-import.mjs`) |
| Submitted Excel opens in `Agent submitted form` modal with `[data-cell="B10"]` and trapped keyboard focus | GAP closed | `scripts/test-retired-coverage-browser.mjs` ("Submitted Excel modal shows original B10 and images, traps focus, closes with Escape...") |
| Edit details dialog saves working edits | COVERED | `scripts/test-workspace-pagination-browser.mjs` (lines 54–59), `scripts/test-phase2-ui-browser.mjs` (lines 213–226), `scripts/test-retired-coverage-browser.mjs` (tabbed Edit details) |
| Proposal help modal ("Compare alternatives", 3 `.ops-help-option`) | GONE | Old AI proposal-help modal removed; replaced by Suggested templates cards + inline review panel (`scripts/test-workspace-advisors.mjs`, `scripts/test-no-ai-text-browser.mjs`) |
| One generate action prepares PDF + email; Edit email dialog preserves subject across return/resubmit; `Approve & email agent` → `Reply sent` | GONE | PO decision (2026-12-10): proposal email off by default; approval releases in the owner portal (`scripts/test-release-in-app.mjs`; email-on path still tested in `scripts/test-workflow.mjs`) |
| Browser employee submit → supervisor Approval Queue `Return for correction` (required notes) → employee sees `Supervisor correction note` & resubmits → supervisor approves/releases | GAP closed | `scripts/test-retired-coverage-browser.mjs` ("Browser approval cycle (Return for correction, resubmit, Edit before approval, Discard, Save & release)...") |
| Phone dashboard (390x844) and phone navigation drawer fit without horizontal overflow | COVERED | `scripts/test-revamp-visual.mjs`, `scripts/test-mockup-refinement.mjs` (line 35), `scripts/test-owner-layout-browser.mjs` |
| Phone workspace is navigable without horizontal overflow | GAP closed | `scripts/test-retired-coverage-browser.mjs` (phone workspace, editor, and action bar checks at 390x844) |
| Proposal Templates and Users & Roles management screens open | GAP closed | Users & Roles covered in `scripts/test-phase2-ui-browser.mjs` (Head) & `scripts/test-it-console-browser.mjs` (Admin IT Console); Head `Proposal Templates` + `Add template` closed in `scripts/test-retired-coverage-browser.mjs` |

## 3. `test-client-protection-browser.mjs`

| Behaviour | Status | COVERED by / GONE because / GAP closed in |
| --- | --- | --- |
| Workspace displays the agent and a visual 30-day countdown timer (`role="timer"`) | GAP closed | `scripts/test-retired-coverage-browser.mjs` (asserts `role="timer"` countdown in staff workspace after release); owner countdown in `scripts/test-phase2-ui-browser.mjs` (line 168) and rules in `scripts/test-client-protection.mjs` |
| Staff clicks `Record progress report` dialog to record agent email report and reset timer | GONE | PO decision (2026-12-12 / Phase 2): staff progress-report recording replaced by Division Head / SOA filing + supervisor review panel (`scripts/test-phase2-ui-browser.mjs` line 200, `scripts/test-report-review-browser.mjs`, `scripts/test-client-protection.mjs` line 149) |
| Duplicate client review blocks preparation (`Start handling` absent) and opens existing inquiry directly | COVERED | `scripts/test-conflict-revamp.mjs` (line 11), `scripts/test-workspace-pagination-browser.mjs` (lines 60–63) |
| Archives lists expired inquiries with `Expired` badge and fits mobile duplicate review | COVERED | `scripts/test-archives-tabs-browser.mjs` (lines 222–228) & `scripts/test-conflict-revamp.mjs` (line 18) |
| Opening an expired archived inquiry shows read-only `Client protection expired` timer, no `Start handling`, and no overflow on 390px phone | GAP closed | `scripts/test-retired-coverage-browser.mjs` ("Workspace primary action states, phone action bar visibility, and expired Archives read-only timer/mobile layout work") |

## 4. `test-document-editor-browser.mjs`

| Behaviour | Status | COVERED by / GONE because / GAP closed in |
| --- | --- | --- |
| Old staff-login `<select>` (`Staff account`) | GONE | Replaced by username/email input to prevent staff enumeration (`scripts/test-workspace-upgrade.mjs` line 41 checks `login-options` returns `{users:[]}`) |
| `POST /proposal-preview` requires auth (401), accepts partial fields returning `%PDF-` without mutating inquiries, rejects unknown fields (400) & cross-origin (403) | GAP closed | `scripts/test-retired-coverage-browser.mjs` ("proposal-preview requires auth (401), rejects unknown fields (400) & cross-origin (403), and previews partial fields without mutating records") |
| Rendered PDF preview shows multi-page canvases and filled `.ops-doc-text-layer` values | GAP closed | `scripts/test-retired-coverage-browser.mjs` (verifies `canvas` count > 1, greeting & formatted phone in `.ops-doc-text-layer`) |
| Embedded editor scroll layout on desktop/short laptop | COVERED | `scripts/test-workspace-refinements-editor.mjs` (line 9) |
| Modal preview has one vertical scroll area | GAP closed | `scripts/test-retired-coverage-browser.mjs` (single `.ops-doc-document-area` scroller check in template preview modal) |
| Editing fill fields and clicking `Update preview` updates rendered `.ops-doc-text-layer` | GAP closed | `scripts/test-retired-coverage-browser.mjs` (manual `Update preview` fires 1 request and updates rendered text layer) |
| Edited fields can be restored from submitted form (`Restore ... from form`) | GAP closed | `scripts/test-retired-coverage-browser.mjs` (clicks `Restore Client / addressee from form` and verifies original value restored & check cleared) |
| `Show blank template` renders unfilled `[Date]` master; `Show filled proposal` switches back | GAP closed | `scripts/test-retired-coverage-browser.mjs` (toggles `Show blank template` -> `[Date]` -> `Show filled proposal`) |
| Saving proposal details updates fields and leaves original `source` unchanged; `Prepare PDF` enables submission | COVERED | API in `scripts/test-workflow.mjs` & `scripts/test-document-approval.mjs`; browser `Save changes` & `Prepare PDF` also verified in `scripts/test-retired-coverage-browser.mjs` |
| Phone editor (390x844) fits without horizontal overflow and paper width < 350px | GAP closed | `scripts/test-retired-coverage-browser.mjs` (asserts phone paper width < 350px & zero overflow); overflow also in `scripts/test-workspace-refinements-editor.mjs` |

## 5. `test-form-viewer-browser.mjs`

| Behaviour | Status | COVERED by / GONE because / GAP closed in |
| --- | --- | --- |
| `GET /form-preview/:id` requires staff session (401), returns submitted `B10` over working edits, and returns 404 without attachment | GAP closed | `scripts/test-retired-coverage-browser.mjs` ("form-preview requires auth (401), serves submitted B10 over working edits, returns 404 without attachment..."); workbook fidelity in `scripts/test-form-viewer.mjs` |
| `GET /file/:id/source` returns byte-for-byte unchanged original Excel attachment | GAP closed | `scripts/test-retired-coverage-browser.mjs` (sha256 equality check against uploaded Excel bytes + 401 unauth) |
| Old "From supplied templates" / `.ops-suggestion-explainer` / 3 `ul.ops-suggestion-reasons` | GONE | Replaced by Suggested templates card grid in `operations-workspace-templates.tsx` (`scripts/test-form-viewer.mjs`, `scripts/test-workspace-advisors.mjs`) |
| Desktop `View submitted form` displays original `[data-cell="B10"]` and loaded `.ops-sheet-image` images | GAP closed | `scripts/test-retired-coverage-browser.mjs` (verifies `B10` matches submitted company & `.ops-sheet-image` `complete && naturalWidth > 0`) |
| Workbook modal traps keyboard focus (`Shift+Tab`/`Tab`) and closes with `Escape` | GAP closed | `scripts/test-retired-coverage-browser.mjs` (dialog focus trap & Escape close) |
| Phone (390x844) `View submitted form` supports `Form preview zoom` (`1`) with `.ops-sheet-viewport` internal scroll and no page overflow | GAP closed | `scripts/test-retired-coverage-browser.mjs` (phone form viewer zoom & internal horizontal scroll check) |
| Viewing forms does not edit records or claim handling | COVERED | `scripts/test-workflow.mjs` (line 27), `scripts/test-exclusive-handling.mjs` (lines 36–39) |
| Workbook layout preservation (merged cells, borders, embedded images, empty-row pruning) | COVERED | `scripts/test-form-viewer.mjs` |

## 6. `test-franchising-final-smoke.mjs`

| Behaviour | Status | COVERED by / GONE because / GAP closed in |
| --- | --- | --- |
| Old staff-login `<select>` (`Staff account`) | GONE | Replaced by username/email input (`scripts/test-workspace-upgrade.mjs` line 41) |
| Leaving a draft immediately refreshes Dashboard `Your drafts` shortcut, saves `workProgress[user].step`, and creates `"Pick up where you left off"` notification | GAP closed | `scripts/test-retired-coverage-browser.mjs` ("Draft resume ('Your drafts' & reminder), phone autosave, preview==prepared PDF bytes, and submission clearing reminders work") |
| Clearing `proposalDate` blocks `POST /generate` with 400 mentioning `Proposal date` | GAP closed | `scripts/test-retired-coverage-browser.mjs` ("Server /generate rejects cleared proposalDate (400) and stripped professional title (400)") |
| Dev `.data/rmc2.sqlite` unchanged by QA | GONE | Dev `.data/` fixture pattern retired; all QA suites enforce isolated `RMC2_DATA_DIR !== path.resolve('.data')` |

## 7. `test-franchising-ux-browser.mjs`

| Behaviour | Status | COVERED by / GONE because / GAP closed in |
| --- | --- | --- |
| Old inline `.ops-proposal-help` ("Need help with proposal?", "Compare your selection", "Close proposal help") | GONE | Replaced by Suggested templates card grid + inline review panel (`scripts/test-workspace-advisors.mjs`, `scripts/test-no-ai-text-browser.mjs`) |
| Embedded preview renders original document with professional greeting (`Dear Dr. ...:`) and formatted Philippine phone (`9171234567`, no leading 0) | GAP closed | `scripts/test-retired-coverage-browser.mjs` (browser text-layer assertion); server XML/PDF logic also in `scripts/test-proposal-document.mjs` & `scripts/test-proposal-fields.mjs` |
| Typing in fill fields does not auto-fire `/proposal-preview`; status flags pending edits; clicking `Update preview` fires 1 request and updates text layer | GAP closed | `scripts/test-retired-coverage-browser.mjs` (network listener asserting 0 requests while typing, 1 on `Update preview`) |
| `Check proposal details` flags changed values; removing supplied professional title (`Dr.` -> `Mr.`) disables `Prepare PDF` and server rejects `/generate` with 400 | GAP closed | `scripts/test-retired-coverage-browser.mjs` (browser title gate + server 400); pure rules also in `scripts/test-proposal-fields.mjs` |
| Blurring `Agent contact number` normalizes `(+63) 09171234567` to `(+63) 9171234567` | GAP closed | `scripts/test-retired-coverage-browser.mjs` (browser blur normalization assertion) |
| Desktop & phone editor scroll layout | COVERED | `scripts/test-workspace-refinements-editor.mjs` |
| Leaving saves unfinished edits, creates `"Pick up where you left off"`, resumes exact step/values from Dashboard, offers `Send to supervisor` when prepared, clears reminder on submit, and mobile nav also autosaves | GAP closed | `scripts/test-retired-coverage-browser.mjs` (desktop + mobile draft resume & reminder lifecycle) |
| `Approve & email agent` -> `Reply sent` into local test mailbox | GONE | PO decision (2026-12-10): proposal email off by default; approval releases in the owner portal (`scripts/test-release-in-app.mjs`) |
| Phone layout (390x844) fits without horizontal overflow | COVERED | `scripts/test-workspace-refinements-editor.mjs` (line 11), `scripts/test-retired-coverage-browser.mjs` |

## 8. `test-pinned-proposal-sidebar.mjs`

| Behaviour | Status | COVERED by / GONE because / GAP closed in |
| --- | --- | --- |
| Old staff-login `<select>` (`Staff account`) | GONE | Replaced by username/email input |
| Supervisors can prepare proposals and are attributed as `preparedBy` | COVERED | `scripts/test-self-release.mjs` (lines 38–49: supervisor prepares & releases own proposal) |
| Right-side `.ops-template-notes-column` / `.ops-doc-notes-column` / `.ops-ai-notes` ("Close AI notes", "Use suggestion") | GONE | Right-side AI notes column removed; replaced by inline Suggested templates review panel & Proposal checks dock, with "AI" wording removed (`scripts/test-no-ai-text-browser.mjs`) |
| Template preview modal keeps details visible while PDF scrolls with one vertical scrollbar | GAP closed | `scripts/test-retired-coverage-browser.mjs` (preview modal scroll & single scrollbar check) |
| `Use this template` in preview modal selects template and closes modal | GAP closed | `scripts/test-retired-coverage-browser.mjs` (clicks `Use this template` inside preview dialog) |
| Short laptop viewport (1366x720) keeps fill panel and controls usable | COVERED | `scripts/test-workspace-refinements-editor.mjs` (1536x680 short screen check) |
| Phone viewport (390x844) keeps checks accessible without horizontal overflow | COVERED | `scripts/test-workspace-refinements-editor.mjs` (lines 10–11) |
| Submitted versions stay locked against `/save` (409) | COVERED | `scripts/test-workflow.mjs` (line 43), `scripts/test-workspace-upgrade.mjs` (line 95) |

## 9. `test-revamp.mjs`

| Behaviour | Status | COVERED by / GONE because / GAP closed in |
| --- | --- | --- |
| Role navigation (Employee omits Approval Queue / admin / obsolete items; Head has Approval Queue; Admin uses IT Console), Dashboard queue count matches `attention.length`, default inquiry tab (`Mine` vs `All`), 1366x768 Account menu fits | GAP closed | Admin IT Console in `scripts/test-it-console-browser.mjs`; Employee/Head sidebar, counts, default tabs & 1366x768 Account menu closed in `scripts/test-retired-coverage-browser.mjs` |
| Legacy hashes redirect (`#my-inquiries`, `#notifications`, `#settings`, `#history`, `#closed/sent`, `#closed/archived`) | GAP closed | `#history`, `#closed/sent`, `#closed/archived` covered in `scripts/test-archives-tabs-browser.mjs` (lines 155–164); `#my-inquiries`, `#notifications`, `#settings` closed in `scripts/test-retired-coverage-browser.mjs` |
| Archives tabs match server pagination and omit irrelevant filters (`Filter status`, `Filter reason`, `Import agent form`) | COVERED | `scripts/test-archives-tabs-browser.mjs` (lines 166–229) |
| Mobile navigation drawer traps focus (`Shift+Tab`), closes with `Escape`, and restores focus to `Open navigation` | GAP closed | `scripts/test-retired-coverage-browser.mjs` (390x844 mobile drawer focus trap & Escape restore) |
| Approval Queue & Monitoring screens open by role | COVERED | `scripts/test-phase2-ui-browser.mjs` (lines 147–162, 247–251), `scripts/test-it-console-browser.mjs` |
| Workspace `.ops-next-main` follows record state and role (New, Awaiting approval employee vs supervisor, Released, Archived), steps 1–2 complete on submitted, phone action bar visible | GAP closed | `scripts/test-retired-coverage-browser.mjs` (state-by-state `.ops-next-main` and phone action bar visibility checks) |
| Sent state shows `Download email` link | GONE | PO decision (2026-12-10): proposal email off by default; in-app release shows `"Released in the owner portal · no email was sent"` (`scripts/test-release-in-app.mjs`, `scripts/test-retired-coverage-browser.mjs`) |
| Notification bell popover caps at 6, sorts unread first, respects failed-save leave guard (500), `See all notifications` -> `Unread only` + `Mark all as read` syncs `unreadCount` | GAP closed | `scripts/test-retired-coverage-browser.mjs` ("Notification popover caps at 6, sorts unread first, respects failed-save leave guard...") |
| No horizontal overflow at 1440, 1366 and 390 wide across roles | COVERED | `scripts/test-revamp-visual.mjs`, `scripts/test-owner-layout-browser.mjs`, `scripts/test-archives-tabs-browser.mjs` |

## 10. `test-submitted-pdf.mjs`

| Behaviour | Status | COVERED by / GONE because / GAP closed in |
| --- | --- | --- |
| PDF intake retains attachment (`source.format === 'pdf'`), does not fabricate company or claim handling, rejects invalid PDFs (400) | GAP closed | `scripts/test-retired-coverage-browser.mjs` ("Invalid PDF intake returns 400; valid PDF intake keeps exact bytes...") |
| `View submitted form` opens `Agent submitted form` dialog with `iframe[title="Agent submitted PDF"]`; `/file/:id/source` serves inline `application/pdf` & `?download=1` serves attachment with exact sha256; unauth returns 401 | GAP closed | `scripts/test-retired-coverage-browser.mjs` (API headers/sha256/401 + browser iframe check) |
| Tabbed `Edit details` (`Account`, `Agent and contact`, `Requested coverage`) saves PDF intake fields while original PDF bytes remain unchanged | GAP closed | `scripts/test-retired-coverage-browser.mjs` ("Submitted PDF viewer renders inline iframe, tabbed detail edits leave original PDF unchanged...") |
| Email-era generation (`Email to agent` tab, `Edit email`, `Approve & email agent`, `Reply sent`) | GONE | PO decision (2026-12-10): proposal email off by default; approval releases in the owner portal (`scripts/test-release-in-app.mjs`, `scripts/test-document-approval.mjs`) |
| Phone workspace (390x844) keeps `View submitted form` visible without horizontal overflow | GAP closed | `scripts/test-retired-coverage-browser.mjs` (390x844 PDF workspace check) |

## 11. `test-workspace-cards-browser.mjs`

| Behaviour | Status | COVERED by / GONE because / GAP closed in |
| --- | --- | --- |
| Template cards show non-empty descriptions, preserve selection, meet WCAG AA 4.5:1 contrast, and fit 390px mobile | GAP closed | `scripts/test-retired-coverage-browser.mjs` (description, selection, composited WCAG >= 4.5 contrast, 390px mobile fit) |
| Busy state (held `/save`) disables `.ops-select-template` and `.ops-attach-template` (formerly `.ops-customize-template`) | GAP closed | `scripts/test-retired-coverage-browser.mjs` (route-held `/save` checks both buttons disabled) |
| Inline customization (`Customize`, `[data-custom-block][contenteditable="true"]`, `Continue customizing`, `Create another customized copy?`, `customizationArchive`) | GONE | PO decision (2026-12-10): Customize → Attach proposal (`scripts/test-attached-proposal.mjs`, `scripts/test-customized-proposals.mjs`) |
| Unmatched details show manual-review guidance; empty catalog shows clear empty state with 0 cards and disabled view-only controls | GAP closed | `scripts/test-retired-coverage-browser.mjs` ("Unmatched details show manual-review guidance; empty catalog shows clear empty state...") |

## 12. `test-workspace-compact-browser.mjs`

| Behaviour | Status | COVERED by / GONE because / GAP closed in |
| --- | --- | --- |
| Handling status & date formatting | COVERED | `scripts/test-exclusive-handling.mjs`, `scripts/test-workspace-advisors.mjs` (`manilaTime` checks) |
| Suggested templates by default, explicit `Check selected template` -> `Matches known requirements`, `View all templates` family filter, 3 equal cards switching to 1 column at 779px & 390px phone with >= 44px touch targets | GAP closed | `scripts/test-retired-coverage-browser.mjs` (Note: old "AI template advisor" heading removed per PO no-AI-text decision; panel is now `Suggested templates`) |
| Form edit and catalog hash change invalidate explicit template review (`Details or templates changed · review again`) without changing selection; focus poll does not auto-review; `Review again` updates verdict & long names wrap | GAP closed | `scripts/test-retired-coverage-browser.mjs` (browser flow); pure rules also in `scripts/test-workspace-advisors.mjs` |
| Document editor footer: `Proposal checks` does not run on load/typing, stale edits show `Details changed · check again` and hide old values, `Check again` updates, `Save changes` disables when saved, `Update preview` refreshes, zero external requests | GAP closed | `scripts/test-retired-coverage-browser.mjs` (Note: old "AI proposal checker" label removed per PO no-AI-text decision) |
| Short-screen and mobile editor field/PDF scrolling | COVERED | `scripts/test-workspace-refinements-editor.mjs` |
| Submitted & historical version checks (`Submitted version 1/2`) ignore later working edits and changed catalog `sourceHash`, showing the safe master-differs note on workspace & inside `Activity & versions` -> `Version 1` | GAP closed | `scripts/test-retired-coverage-browser.mjs` ("Submitted & historical version checks use frozen snapshots, ignore working edits/changed masters...") |

## 13. `test-workspace-design-browser.mjs`

| Behaviour | Status | COVERED by / GONE because / GAP closed in |
| --- | --- | --- |
| Duplicate client review (`Open existing inquiry`, `Transfer with BOR` dialog, `Confirm different clients` supervisor dialog, mobile touch size & overflow) | COVERED | `scripts/test-conflict-revamp.mjs` (lines 11–18), `scripts/test-workspace-pagination-browser.mjs` (lines 60–63) |
| Duplicate `Recheck availability` ("This submission is still on hold") | GAP closed | `scripts/test-retired-coverage-browser.mjs` ("Duplicate Recheck availability and browser Decline & archive flow...") |
| Form review `Request missing details` and `View submitted form`; colleague view-only template preview | COVERED | `scripts/test-details-inapp.mjs`, `scripts/test-owner-na-browser.mjs`, `scripts/test-exclusive-handling.mjs` (lines 53–56) |
| Template cards stay on `data-stage="1"`, set `aria-pressed="true"` & single `.selected`, `Filter by plan family` filters strictly, mobile 1-column & >= 44px touch targets | GAP closed | `scripts/test-retired-coverage-browser.mjs` |
| Step 2 proposal checks: not run on load, stale edit invalidation, blank required field disables `Prepare PDF` & shows `Complete before preparing` | GAP closed | `scripts/test-retired-coverage-browser.mjs` |
| `Activity & versions` dialog opens and closes with `Escape` | GAP closed | `scripts/test-retired-coverage-browser.mjs` |
| Browser `Decline request` -> `Decline & archive` moves duplicate to `Archives` with `"Request declined · Archived"` | GAP closed | `scripts/test-retired-coverage-browser.mjs` (API also in `scripts/test-workspace-upgrade.mjs` & `scripts/test-release-in-app.mjs`) |

## 14. `test-workspace-improvements.mjs`

| Behaviour | Status | COVERED by / GONE because / GAP closed in |
| --- | --- | --- |
| Client protection controls render directly (not collapsed under `<summary>`) | COVERED | `scripts/test-phase2-ui-browser.mjs` (lines 198–206), `scripts/test-report-review-browser.mjs` (lines 84–90), `scripts/test-retired-coverage-browser.mjs` |
| Old all-templates-by-default view with `Suggest templates` button and `Save changes` next to `Continue to preview` | GONE | Superseded by current UI where Suggested templates show by default with `View all templates` toggle and `Save draft` lives in the bottom action bar |
| Zero external / AI network requests while browsing templates | GAP closed | `scripts/test-retired-coverage-browser.mjs` (asserts 0 external and 0 `/proposal-help` or `/ai` requests) |
| Responsive layout across desktop and 390px phone without horizontal overflow | COVERED | `scripts/test-owner-layout-browser.mjs`, `scripts/test-revamp-visual.mjs`, `scripts/test-workspace-refinements-editor.mjs` |

## 15. `test-workspace-upgrade-browser.mjs`

| Behaviour | Status | COVERED by / GONE because / GAP closed in |
| --- | --- | --- |
| Employee cannot see `Monitoring`; opens `Settings` (with mobile 390px fit) | COVERED | `scripts/test-no-ai-text-browser.mjs`, `scripts/test-owner-layout-browser.mjs`, and explicitly verified for Employee in `scripts/test-retired-coverage-browser.mjs` |
| Admin Monitoring with `AI usage` heading | GONE | Admin moved to IT Console (`System health`, 6 services, no AI wording); covered by `scripts/test-it-console-browser.mjs` & `scripts/test-no-ai-text-browser.mjs` |
| `Proposal Templates` screen -> `Add template` -> `Upload & preview` dialog (now Head-owned) | GAP closed | `scripts/test-retired-coverage-browser.mjs` ("Head sees default All tab and Proposal Templates with Add template / Upload & preview dialog") |
| Template selection excludes retired `CorpoAide`, preview modal has no `AI notes`, cards offer `Attach proposal` instead of `Customize` | COVERED | `scripts/test-workspace-upgrade.mjs` (line 37), `scripts/test-exclusive-handling.mjs` (line 54), `scripts/test-attached-proposal.mjs`, and browser check in `scripts/test-retired-coverage-browser.mjs` |
| Template preview bytes (`POST /proposal-preview`) match prepared approval PDF bytes (`GET /file/:id/pdf`) | COVERED | `scripts/test-proposal-document.mjs` (line 58) and HTTP sha256 check in `scripts/test-retired-coverage-browser.mjs` |
| Supervisor `Edit before approval` -> `Start handling` -> `Discard supervisor edits` restores submitted version; re-editing -> `Prepare PDF` -> `Save & release` creates new version without modifying earlier version | GAP closed | `scripts/test-retired-coverage-browser.mjs` (updated for PO 2026-12-12 self-release confirmation; API also in `scripts/test-workspace-upgrade.mjs` & `scripts/test-self-release.mjs`) |
| Customized-content review checkbox & `Flag for correction` disabling Approve | GONE | PO decision (2026-12-10): Customize → Attach proposal; legacy customized-draft server rules remain covered in `scripts/test-customized-proposals.mjs` |
| `Return for correction` dialog disables `Send correction request` until notes are entered | GAP closed | `scripts/test-retired-coverage-browser.mjs` |
| `Approve` -> `Reply sent` into local test mailbox | GONE | PO decision (2026-12-10): proposal email off by default; approval releases in the owner portal (`scripts/test-release-in-app.mjs`) |
| Submitted version `Check proposal details` (`Submitted version 1`) | GAP closed | `scripts/test-retired-coverage-browser.mjs` |
