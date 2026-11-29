# IT console for the IT Admin: design

Date: 2026-11-29 · Product Owner: Rein · Status: for PO approval (reviewed)

Approved mockup: `.superpowers/brainstorm/6759-1795953780/content/it-console-v3.html` (local only, git-ignored; open it in a
browser at 1440×860). Sample data in the mockup is invented.

## Intent

The IT Admin's job is to watch whether the RMC2 franchising system is working and to find the cause when it is not. They
are not part of the franchising workflow. Today the IT Admin signs in to the same screens as the franchising staff
(Dashboard, Inquiries, Requests, Client Directory, History) plus a folded "Admin" group with four service cards. That gives
them client data they do not need and buries what they do need.

When the IT Admin signs in, they get an **IT console** instead: a compact, plain and light screen in RMC2's colours that
answers "is anything wrong, where, what do I do, and why did it break" without scrolling, and drill-down screens for
debugging.

## Goals

1. The overview fits one screen with no scrolling at 1440×860 (a MacBook browser window) and answers, in reading order:
   - Is anything wrong? (a verdict pill next to the title)
   - Where? (the services table with a 24-hour strip per service)
   - What do I do? (a "Needs attention" list, each with its action)
   - Why? (errors per hour with the spike's likely cause labelled, and the latest errors with their IDs)
   - Anything odd with accounts? (today's counts and the admin/security activity log)
2. A health log inside the app records what happens, so the strips and charts show real history (approach A below).
3. The IT Admin has no access to the franchising workflow or client data, enforced on the server, not only hidden.
4. Every screen is useful for debugging: error IDs, times, counts, the page and the app version where it happened.

## Non-goals

- No access to inquiries, client names, form contents, email recipients or email subjects for the IT Admin.
- No page-speed (load time) tracking in this round. ("Slowest page" was dropped from the mockup.)
- No external monitoring service and no reading of Vercel or Supabase logs (approaches B and C).
- No change to what the franchising roles see, apart from the Head getting the delivery-confirm buttons (below).
- No new phone-alert types. The existing IT Admin alerts (app-alerts.ts) stay as they are.

## Anti-goals (a failure even if it works)

- The console shows green for an hour when nothing was checked. A gap must read as a gap.
- The overview needs scrolling at 1440×860, or reads like a template (icon tiles, KPI cards with sparklines).
- The health log leaks client data (names, emails, form text) or secrets into the database or the console.
- Logging slows down or breaks the work it records. A failed log write must never fail the PDF, the email or the check.

## Constraints

- Next.js 16.4.5 in this repo; read `node_modules/next/dist/docs/` before writing Next code (AGENTS.md).
- One SPA page (`app/operations-app.tsx`) switches screens by `page` state; one API route
  (`app/api/operations/[[...path]]/route.ts`). The console lives inside this app with the same sign-in.
- Two databases: SQLite locally (tables created in `lib/operations/database.ts`) and Postgres on Supabase (migrations in
  `supabase/migrations/` with a rollback in `supabase/rollbacks/`, schema `rmc2`, role `rmc2_app`, RLS on). New tables need
  both. **Applying the migration to the test Supabase project needs the PO's go-ahead.**
- The test version runs on Vercel **Hobby**: one scheduled job a day, and Vercel Cron runs only on production deployments.
  Production will be on Pro (client pays), where a 5-minute schedule is possible.
- The inbox is already checked about every 2 minutes while anyone has the app open (`after()` on the workspace poll, one claim
  per slot), plus "Check mail now" and the daily cron. The mockup's "runs daily 08:00" line is wrong and must not ship.
- Permissions live in `lib/operations/permissions.ts` (pure, used by UI and server). The server enforces every rule.
- Design: the app's tokens (`app/operations-tokens.css`): IBM Plex Sans, navy ink, RMC2 orange (`#c3410c`) for the one
  primary action only. Style dealt by the design skill: "framed sheet" (seed 752207707): one tinted L-frame for the sidebar and
  48px top bar with no rule between them, the work on a white sheet inset 8px with a 1px edge, 14-16px radius, no shadows.
  Colour on data and status only. Tabular figures. Outline icons at 15-16px. Error IDs in IBM Plex Mono (one job).
- Times shown in Manila time, as elsewhere in the app (`manilaTime`).

## Approaches considered

- **A. Health log inside the app (chosen by the PO).** The app writes a short entry when something happens (inbox check,
  PDF made or failed, email sent or failed, push sent, error, sign-in) and samples database and storage at most every 5
  minutes while someone is using the app. Hours with no entries show grey "no activity". Entries kept 30 days. No new service
  and no cost. On production (Pro) a 5-minute cron fills the gaps with one schedule change.
- **B. An outside uptime monitor** pinging the app every 5 minutes. Full coverage, but another account to keep, and it only
  sees "the site is up", not PDFs, emails or the inbox. Not chosen.
- **C. Reading Vercel and Supabase logs** through their APIs. Richest detail, but needs access keys to the client's accounts in
  the app and breaks when those services change. Not chosen.

## What the PO decided

- The IT Admin sees **only the IT console**. No Dashboard, Inquiries, Requests, Client Directory, History or Notifications
  about inquiries.
- The IT Admin **keeps four actions**, because they don't touch the workflow:
  1. Reset a password or unlock an account (current rules: reset Employees only; unlock anyone but the Head and Admin).
     Because the reset shows the IT Admin the temporary password, **every reset by the IT Admin sends each active Head an
     in-app notice** (title `Password reset by IT Admin`, message `<name>'s password was reset at hh:mm.`, no phone push) and
     appears in the console's activity log. (PO, 2026-11-29, after the security review.)
  2. Integrations (email settings). *Found while planning: email settings come from environment variables and the page is
     read-only today; there is no in-app editor, and this round adds none.*
  3. Delete unused stored files (existing 24-hour-safe sweep).
  4. Set an error or problem report to New / Being fixed / Fixed.
- **Confirming an email whose delivery is unclear moves to the Head only.** The IT Admin loses `canConfirmDelivery`. The
  workspace currently shows the "Confirm sent… / Not received…" buttons only to `role==='Admin'`; they must show to whoever
  passes `canConfirmDelivery` (the Head). The console's Emails screen counts these as "delivery unclear" with no details.
- **The Head gets an in-app notice** when an email's delivery becomes unclear (where `recoverStuckMail` marks it), linking
  to the inquiry: "Delivery unclear: check the Sent folder, then confirm". In-app only, no phone push. The inquiry history
  and the workspace wording change from "an administrator must confirm" to "the Head must confirm". (PO, 2026-11-29.)
- Look: plain and light, compact, mockup v3 layout.
- History: approach A.

## Permission changes (server-enforced)

Remove `Admin` from: `canSeeAllInquiries`, `canImportInquiry`, `canReviewInbound`, `canConfirmDelivery`. Keep: `canResetPassword`,
`canSeeSystemHealth`, `canSeeIntegrations`, `canSeeProblemReports`. Add console-only permissions as needed (for example
`canSeeItConsole` = Admin). Every workflow endpoint the Admin could reach before (workspace list, inquiry read, file download,
Requests, import, delivery confirm, client directory) must return 403 for the Admin, and tests must prove it. The IT Admin's
in-app notices are limited to the existing alert titles (`ALERT_TITLES`).

## The health log

One new table, `health_events`, in both databases.

| column | meaning |
| --- | --- |
| `id` | random UUID |
| `at` | ISO time |
| `service` | one of: `database`, `storage`, `inbox`, `pdf`, `email`, `push`, `signin`, `error`, `config` |
| `ok` | 1 = worked, 0 = failed |
| `ms` | duration in ms, or null |
| `code` | a short machine code for failures (`timeout`, `auth`, `smtp-421`, `wrong-password`, `locked`), or null |
| `ref` | a non-personal reference: an error ID, an outbox id, an inquiry reference number, a staff account id. Never a client name, an email address, a subject or typed text |

Writers (each wrapped so a failed write is logged to the console and swallowed):

- **database / storage**: a sample at most once per 5-minute slot, claimed like the inbox check (one claim per slot), run in
  `after()` on the existing workspace poll and on any IT console request; also on "Run full check" and on the daily cron.
- **inbox**: one entry per inbox check run (claimed slot, button or cron), ok or failed with a code.
- **pdf**: one entry per conversion in `pdfFromDocx` (ok with ms, or failed).
- **email**: one entry per send attempt (ok, failed with the mapped SMTP code, or "unclear"), `ref` = outbox id.
- **push**: one entry per push batch with the count sent and removed.
- **error**: one entry per occurrence of an app crash or server failure, `ok` = 0, `ref` = its `err-` id, written where
  `problem-reports.ts` records the crash or server error (also for repeats that only raise `count`). At most 500 a hour, so a
  broken screen cannot flood the table; past the cap only the `problem_reports` count rises. This feeds the errors-per-hour
  chart and its per-kind breakdown. *(Builder's call, from the review.)*
- **config**: one entry when the division table changes or a template is published (`ref` = the template
  id), so a spike can be labelled with the nearest change. *(Builder's call.)*
- **signin**: one entry per sign-in attempt: ok, `wrong-password` or `locked`, `ref` = the matched staff account id, or null when
  the name matches no account (the typed name is not stored).

Retention: entries older than 30 days are deleted by the 5-minute sampler (bounded delete per run). Indexes on `at` and
`(service, at)`.

The 24-hour strip per service is 24 hourly cells, oldest left:
- green: at least one entry, none failed;
- amber: some failed, some worked, or (email) one waiting more than 15 minutes;
- red: entries in that hour and all failed, or (inbox) no successful check for over 30 minutes while the app was in use;
- grey: no entries ("no activity" in the tooltip).

The "Now" state comes from the latest entry and the live check, not from the strip.

## Screens

The console shell: frame sidebar (208px) and 44-48px top bar on one tint, white sheet. Sidebar groups, from the mockup:
System health · What to fix (Errors, Problem reports, each with a count of "new" only) · Check (Emails, Inbox check,
Sign-ins & security, Who is signed in, Storage & files, Activity log) · Manage (Accounts, Integrations). The IT Admin's account
row at the bottom (Settings, Sign out). Top bar: search (⌘K) and the environment chip ("Test version" / nothing on production).
Theme toggle and "Report a problem" stay available.

1. **System health (overview)**: exactly the mockup v3 layout and blocks. Title + verdict pill ("All working" green, or
   "N problems · <first problem>"), freshness stamp ("Checked 10:58"), Refresh and **Run full check** (the one orange button;
   runs today's connectivity checks including the PDF probe). Services table rows in this order: Inbox check, Database, File
   storage, PDF converter, Outgoing email, Phone alerts. Errors per hour (24 bars, one hue), with the total and per-kind
   breakdown at the left and the largest spike labelled with the nearest event (a template publish, an email-settings change)
   when one exists within 30 minutes before it, otherwise unlabelled. Latest errors (3-5 rows). Needs attention (3-5 items,
   each with one action). Today (signed in / of active accounts; wrong passwords / locked; emails sent / failed; PDFs made /
   failed). Activity (latest 6 from `security_events`). Auto-refresh every 60 s while the tab is visible.
2. **Errors**: the existing crash and server-error entries from `problem_reports` (kind `err-`), with ID, message, count, first
   and last seen, page, app version, browser, status, and the cleaned stack. Status buttons New / Being fixed / Fixed.
3. **Problem reports**: the existing Problem Reports page restyled into the console.
4. **Emails**: outbox and send log as rows of kind, inquiry reference number, status (sent / waiting / failed / unclear),
   attempts, last error code, times. No recipient, no subject, no body. Unclear deliveries show "Ask the Head to confirm".
5. **Inbox check**: last successful check, last failure and its code, checks per hour (from `health_events`), messages added
   or imported per day as counts, and a **Check now** button (the existing check-mail action, allowed for the Admin).
6. **Sign-ins & security**: sign-ins per hour (ok vs failed), currently locked accounts with Unlock, the latest failures by
   account (staff id and name, never the typed name of an unknown account), and `security_events`.
7. **Who is signed in**: accounts with an unexpired session (name, role, number of sessions, last sign-in from
   `health_events`, session expiry), no tokens shown. `sessions` has no last-seen time and this round adds none, so the screen
   says "last sign-in", not "last seen". *(Builder's call, from the review.)* A sign-out-everyone button is
   **not** in scope.
8. **Storage & files**: the existing unused-files sweep, plus storage used and file counts by folder.
9. **Activity log**: `security_events` in full, filterable by actor.
10. **Accounts**: the existing Users & Roles view limited to reset and unlock, as today for the Admin.
11. **Integrations**: the existing page, restyled.

Search (⌘K): error IDs, staff account names and usernames, outbox ids and inquiry reference numbers (results open the matching
console screen, never an inquiry).

Every block has its loading (grey bars at the real size, no shimmer), empty ("No errors in the last 24 hours."), error
("Couldn't load emails. Last updated 10:58. Retry") and zero states. A phone layout folds the sidebar into a 48px top bar with
a menu sheet; the overview stacks into one column (scrolling is fine on a phone).

## Production schedule (deferred)

`vercel.json` is shared by the test and production deployments, and a schedule more often than daily fails to deploy on
Hobby. This build keeps the daily cron and makes the sampler safe to call often (claimed slots). Switching production to a
5-minute schedule is a production step for the runbook, done with the PO's approval when production moves to Pro.
*(Builder's call, from the review.)*

## Verification

- Unit/workflow tests: the permission cut (every workflow endpoint returns 403 for the Admin; the Head can confirm delivery),
  health-log writers (a failed write does not fail the action; no personal data in `ref`), strip colouring rules, retention.
- Existing suites (`typecheck`, `lint`, `test:workflow`, the pg tests) still pass.
- The design skill's inspector (`inspect.mjs --app`) on the overview at 1440, 768 and 390: no FAILs, and no scroll at 1440×860.
- A browser check signed in as `admin` on local, then on the test version after the PO approves the migration and the deploy.

## Left to the builder

- Component and file structure, the API route names, how the console fetches data (one overview endpoint is fine).
- Exact copy of empty and error states, following the tone above.
- Whether the strip and chart are hand-written SVG or adapted from the design skill's `charts.js`.
- How the "nearest event" label for a spike is chosen, within the rule above.
