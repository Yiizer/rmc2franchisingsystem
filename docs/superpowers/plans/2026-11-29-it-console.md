# IT console Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** When the IT Admin signs in they get an IT console (compact one-screen health overview plus drill-down screens) backed by an in-app health log, and they lose every franchising-workflow permission.

**Architecture:** A new `health_events` table is written by small, never-throwing hooks in the mail transport, PDF renderer, inbox check, push sender, sign-in, error recorder and config changes, plus a 5-minute claimed sample (database and storage). A new `lib/operations/it-console.ts` turns the log and existing tables into typed views served under `GET /api/operations/it/*`. The Admin is held to a route whitelist (like Division Heads and SOAs), and the client renders a separate `ItConsoleApp` for them.

**Tech Stack:** Next.js 16.4.5 (read `node_modules/next/dist/docs/` before Next code), React, TypeScript, SQLite (local) and Postgres on Supabase (schema `rmc2`), plain CSS with the app's tokens, tests as Node scripts on `scripts/feedback-harness.mjs` (isolated SQLite, no network).

**Spec:** `docs/superpowers/specs/2026-11-29-it-console-design.md` (approved 2026-11-29). Mockup: `.superpowers/brainstorm/6759-1795953780/content/it-console-v3.html`.

## Global Constraints

- The IT Admin (`role==='Admin'`) never receives client data: no inquiry, client name, form content, email recipient, email subject or body, in any `it/*` response or health-log row.
- A failed health-log write never fails, slows or changes the action it records (catch, `console.error` a code only, continue).
- `health_events.ref` holds only: an `err-` id, an outbox id, an inquiry reference number, a staff account id, a template id, or null. Never typed text.
- Retention 30 days; sample slot 5 minutes; at most 500 `error` rows per hour.
- Strip: 24 hourly cells, oldest left; grey = no entries ("no activity"), never green.
- Overview fits 1440×860 with no scrolling. Plain and light, "framed sheet": tinted L-frame (sidebar + top bar, no rule between), white sheet inset 8px, 1px edge, 14px radius, no shadows at rest. IBM Plex Sans (`--ops-font`); IBM Plex Mono only for error IDs; tabular figures; colour on data and status only; RMC2 orange `#c3410c` only on "Run full check".
- Times in Manila time (`manilaTime`); "Today" means since 00:00 Manila.
- Phone alerts unchanged; the Head's new notice is in-app only (no push).
- New tables need both SQLite (`lib/operations/database.ts`) and a Supabase migration with a rollback. Applying the migration to the test Supabase project and any deploy need the PO's explicit go-ahead.
- Commit after each task; never commit `.env*`, `.superpowers/`, `.taste-skill/` or `test-results/`.

## Review Focus

1. **Empty log on day one** (fresh database, nothing logged yet): every strip is grey, the verdict is not "problem", and no block shows NaN or a broken chart. Test in Task 4.
2. **An Admin who bookmarks an old URL or calls a workflow API directly** (`GET inquiries/:id`, `GET file/:id/pdf`, `GET directory`, `POST inquiries/:id/confirm-sent`): 403 with no data read. Test in Task 3.
3. **An error storm** (the same crash 2,000 times in an hour): at most 500 `error` rows, the chart total still matches the rows, and the page stays responsive. Test in Task 2.
4. **Sign-in attempts for a name that is no account** (a typo or a probe): logged with `ref` null and the typed name stored nowhere. Test in Task 2.
5. **A session older than its user** (the Admin account deactivated, or its role changed to Head while signed in): the next `it/*` call follows the new role at once. Test in Task 3.

---

### Task 1: Health log store

**Files:**
- Create: `lib/operations/health-log.ts`
- Create: `supabase/migrations/20261129000000_health_events.sql`, `supabase/rollbacks/20261129000000_health_events.down.sql`
- Modify: `lib/operations/database.ts` (the SQLite `CREATE TABLE` block near line 42)
- Test: `scripts/test-health-log.mjs`

**Interfaces:**
- Produces:
  - `type HealthService = 'database'|'storage'|'inbox'|'pdf'|'email'|'push'|'signin'|'error'|'config'`
  - `type HealthEvent = { service: HealthService; ok: boolean; ms?: number|null; code?: string|null; ref?: string|null; at?: string }`
  - `type HealthRow = { id: string; at: string; service: HealthService; ok: boolean; ms: number|null; code: string|null; ref: string|null }`
  - `HEALTH_RETENTION_DAYS = 30`, `SAMPLE_SLOT_MS = 300_000`, `ERROR_EVENTS_PER_HOUR = 500`
  - `logHealth(event: HealthEvent): Promise<void>` (never throws; for `service:'error'` enforces the hourly cap)
  - `claimHealthSample(now?: number): Promise<boolean>` (true for exactly one caller per 5-minute slot; inserts a marker row `id = 'sample-' + slot` with insert-or-ignore, the way other claims in the codebase do it)
  - `runHealthSample(): Promise<void>` (times `SELECT 1` → `database` row; storage put/get/delete of a probe → `storage` row; then `pruneHealth`)
  - `pruneHealth(now?: number): Promise<number>` (deletes rows older than 30 days, at most 5,000 per call)
  - `healthRows(since: string, services?: HealthService[]): Promise<HealthRow[]>`

- [ ] **Step 1: Write the failing test** `scripts/test-health-log.mjs` with these checks:
  - `logHealth({service:'pdf',ok:true,ms:812})` then `healthRows(<1 h ago>)` returns one row with `ok===true, ms===812, ref===null`.
  - `logHealth` with the `health_events` table dropped resolves (no throw).
  - 600 calls of `logHealth({service:'error',ok:false,ref:'err-1'})` in one hour store exactly 500 rows.
  - `claimHealthSample(t)` twice with the same `t` gives `[true,false]`; with `t + 300000` gives `true`.
  - A row dated 31 days ago is removed by `pruneHealth()`; a row 29 days old stays.
- [ ] **Step 2: Run** `node scripts/test-health-log.mjs` and expect FAIL (module missing).
- [ ] **Step 3: Add the table.** SQLite: `CREATE TABLE IF NOT EXISTS health_events (id TEXT PRIMARY KEY, at TEXT NOT NULL, service TEXT NOT NULL, ok INTEGER NOT NULL, ms INTEGER, code TEXT, ref TEXT)` plus indexes `health_events_at (at)` and `health_events_service_at (service, at)`. Postgres migration: copy the style of `20261108000000_problem_reports.sql` (collate "C" text, `check (service in (...))`, `ok boolean`, grants to `rmc2_app`, RLS `app_all`). Rollback drops the table. Check how `20261108000000_problem_reports.sql` treated `app_meta.schema_version` and do the same.
- [ ] **Step 4: Implement `lib/operations/health-log.ts`** to the interfaces above.
- [ ] **Step 5: Run** `node scripts/test-health-log.mjs` and `npm run typecheck`. Expect PASS.
- [ ] **Step 6: Commit** `feat(it-console): health log table and module`.

### Task 2: Health log writers

**Files:**
- Modify: `lib/operations/mail-transport.ts` (`mailTransport()`: wrap the returned transport's `send` once, so all three callers are covered)
- Modify: `lib/operations/document-renderer.ts` (`pdfFromDocx`: one row per call, `ms`, `code` on failure; probe calls with `preview` included)
- Modify: `lib/operations/inbound.ts` (`checkInbox`: one `inbox` row per run, ok or failed with a short code; no addresses)
- Modify: `lib/operations/push.ts` (`sendPush`: one `push` row per batch, `code` = `sent:<n> removed:<n>`)
- Modify: `lib/operations/accounts.ts` (`authenticate`: one `signin` row per attempt; `code` `wrong-password` or `locked` on failure; `ref` = matched staff id or null)
- Modify: `lib/operations/problem-reports.ts` (every crash and server-error occurrence, new or repeat: `{service:'error',ok:false,ref:<err id>}`)
- Modify: the division-table save (`lib/operations/divisions.ts` or `division-store.ts`, where `securityEvent(... 'Updated the division table ...')` is) and template publish (where `securityEvent(... 'Published template ...')` is): one `config` row, `ref` = template id or `divisions`
- Modify: `app/api/operations/[[...path]]/route.ts` (in the `workspace` GET, next to `claimInboxCheck`: `if(await claimHealthSample())after(runHealthSample)`; same in any `it/*` GET; `monitoring-check` POST and the daily cron call `runHealthSample()` directly)
- Test: `scripts/test-health-writers.mjs`

**Interfaces:**
- Consumes: `logHealth`, `claimHealthSample`, `runHealthSample` (Task 1); `setTestTransport` (mail-transport.ts) for a fake SMTP.
- Produces: rows as described; mail `code` = the mapped SMTP code from `mapSmtpError` (or `unclear` for uncertain outcomes); mail `ref` = the outbox/message id passed to `send`.

- [ ] **Step 1: Write the failing test** `scripts/test-health-writers.mjs`:
  - A fake transport that succeeds then throws a mapped 421: two `email` rows, `ok` true then false with a non-null `code`; neither row's `ref` or `code` contains `@`.
  - `authenticate` with the right password, a wrong password for `cryssa`, and the name `nobody-here`: three `signin` rows; refs `['cryssa','cryssa',null]` in order of attempt (right password user's id first); no row contains `nobody-here`.
  - The same crash submitted 3 times: 3 `error` rows with the same `ref` and `problem_reports` count 3.
  - With `health_events` dropped, `authenticate` with the right password still returns the user, and `submitProblemReport` still succeeds.
  - Publishing a template (use the harness flow in `scripts/test-template-updates.mjs`) adds one `config` row with that template id.
- [ ] **Step 2: Run** `node scripts/test-health-writers.mjs`; expect FAIL.
- [ ] **Step 3: Add each writer** as listed. Each call is `void logHealth(...)` or awaited inside a `try/catch` that cannot change the outcome; timing via `Date.now()` around the existing call.
- [ ] **Step 4: Run** the new test, `node scripts/test-app-alerts.mjs`, `node scripts/test-mail-transport.mjs`, `node scripts/test-login-limits.mjs`, `node scripts/test-problem-reports.mjs`, `npm run typecheck`. Expect PASS.
- [ ] **Step 5: Commit** `feat(it-console): log inbox, pdf, email, push, sign-in, error and config events`.

### Task 3: Cut the IT Admin off from the workflow; the Head confirms unclear deliveries

**Files:**
- Modify: `lib/operations/permissions.ts` (remove `'Admin'` from `canSeeAllInquiries`, `canImportInquiry`, `canReviewInbound`, `canConfirmDelivery`; add `canSeeItConsole = is(user,'Admin')`; add `canRunInboxCheck = canReviewInbound(user) || is(user,'Admin')`)
- Modify: `lib/operations/scope-guard.ts` (add `itRouteAllowed(method, route): boolean` and `assertItAdminRoute(user, method, route)`, documented like the owner whitelist)
- Modify: `app/api/operations/[[...path]]/route.ts` (call `assertItAdminRoute` right after `staff(request)` in GET and POST, before any lookup; `inbound/check` POST uses `canRunInboxCheck`)
- Modify: `lib/operations/service.ts` (`recoverStuckMail` and the uncertain branch of `recordFailure`: also `notify` every active Head with title `Delivery unclear` and message `Check the Sent folder, then confirm.`; wording "an administrator must confirm" → "the Head must confirm" in history, the 409 in `claimOutbox`, and `needAdmin`'s message)
- Modify: `lib/operations/push.ts` only if needed so `Delivery unclear` maps to no push type (`pushTypeForTitle` returns null)
- Modify: `app/operations-workspace.tsx:174,246` (`user.role==='Admin'` → `canConfirmDelivery(user)`; non-confirmers read "the Head must confirm")
- Modify: `scripts/test-roles-scoping.mjs`, `scripts/test-pg-security.mjs` and any other test that expects the Admin to read inquiries or confirm delivery (grep `admin` in `scripts/test-*.mjs`)
- Test: `scripts/test-it-admin-scope.mjs`

**Interfaces:**
- Produces: `canSeeItConsole`, `canRunInboxCheck`, `itRouteAllowed`, `assertItAdminRoute`.
- The Admin whitelist (everything else answers 403 `Your account cannot use this part of the workspace.`):
  - GET: `session`, `push`, `monitoring`, `stored-files`, `problem-reports`, `it/<view>` (one segment, `<view>` ≤ 40 chars)
  - POST: `logout`, `account-settings`, `notifications`, `problem-reports` and `problem-reports/<id>` (status), `push/subscribe|unsubscribe|mute|test`, `monitoring-check`, `stored-files/scan`, `stored-files/delete`, `reset-password`, `unlock-account`, `inbound/check`
  - Check every route name above against `route.ts` before relying on it; if a console screen needs a route not listed, add it here with a comment, never a wildcard.

- [ ] **Step 1: Write the failing test** `scripts/test-it-admin-scope.mjs` (use `t.status` and call the route-level guard plus the service functions):
  - `itRouteAllowed('GET',r)` is false for `['workspace']`, `['bootstrap']`, `['inquiries','INQ-1']`, `['file','INQ-1','pdf']`, `['directory']`, `['inbound']`, `['form-preview','INQ-1']`, `['source','t1']`, `['template-history']`; true for `['it','overview']`, `['monitoring']`.
  - `itRouteAllowed('POST',r)` is false for `['inquiries','INQ-1','confirm-sent']`, `['intake']`, `['users']`, `['create-account']`, `['divisions']`; true for `['reset-password']`, `['inbound','check']`.
  - `canConfirmDelivery(admin)===false`, `canConfirmDelivery(head)===true`; `confirmSent` as the Admin → 403, as the Head → 200 on an uncertain inquiry built with the harness.
  - After `recoverStuckMail` turns a stale `sending` proposal row uncertain, every active Head has one notice titled `Delivery unclear` linked to that inquiry; the Admin has none; `pushTypeForTitle('Delivery unclear')===null`.
  - A user whose role changes from `Admin` to `Head` in the database is checked against the Head rules on the next request (re-read the user per request, as `staff(request)` does).
- [ ] **Step 2: Run** it; expect FAIL.
- [ ] **Step 3: Implement** the permission, guard, notice and wording changes above.
- [ ] **Step 4: Run** the new test, the updated role tests, `npm run test:workflow`, `npm run typecheck`, `npm run lint`. Expect PASS.
- [ ] **Step 5: Commit** `feat(it-console): IT Admin route whitelist; delivery confirm moves to the Head with an in-app notice`.

### Task 4: Console data (`it/*` views)

**Files:**
- Create: `lib/operations/it-console.ts`
- Modify: `app/api/operations/[[...path]]/route.ts` (GET `it/<view>` → the matching function; each throws 403 unless `canSeeItConsole`)
- Modify: `lib/operations/types.ts` (export the view types below)
- Test: `scripts/test-it-console.mjs`

**Interfaces:**
- Consumes: `healthRows` (Task 1); `problem_reports`, `outbox`, `inbound_cursor`, `sessions`, `security_events`, `users`, `auth_attempts`, the `monitoring()` result.
- Produces (all take `(user: Staff, now = Date.now())`):
  - `type Cell = 'ok'|'warn'|'bad'|'none'`
  - `stripCells(rows: {at:string; ok:boolean}[], now: number): Cell[]`: 24 cells; cell `i` covers hour `[H-23+i, H-22+i)` where `H` is the start of the current hour. `none` = no rows; `ok` = all ok; `bad` = all failed; `warn` = mixed.
  - `itOverview(user, now): Promise<ItOverview>` with:
    `ItOverview = { checkedAt: string; verdict: { problems: number; first?: string }; services: ServiceRow[]; errors: { total: number; perHour: number[]; kinds: { id: string; message: string; count: number }[]; spike?: { hour: number; label: string } }; latestErrors: LatestError[]; attention: Attention[]; today: { signedIn: number; activeAccounts: number; wrongPasswords: number; locked: number; emailsSent: number; emailsFailed: number; pdfsMade: number; pdfsFailed: number }; activity: { at: string; actor: string; action: string }[] }`
    `ServiceRow = { service: 'inbox'|'database'|'storage'|'pdf'|'email'|'push'; state: 'ok'|'warn'|'bad'|'unknown'; now: string; detail: string; cells: Cell[]; action?: 'run-inbox'|'view-emails' }` in the order inbox, database, storage, pdf, email, push.
    `LatestError = { id: string; message: string; page: string; count: number; lastAt: string; status: ProblemReportStatus }` (3-5 rows, newest first).
    `Attention = { tone: 'bad'|'warn'; title: string; detail: string; screen: ItScreen; ref?: string; action: string }` (3-5 items, bad first).
  - `type ItScreen = 'overview'|'errors'|'reports'|'emails'|'inbox'|'signins'|'sessions'|'storage'|'activity'|'accounts'|'integrations'|'settings'`
  - `itEmails(user, now)`: `{ rows: { id: string; kind: string; reference: string; status: 'sent'|'waiting'|'failed'|'unclear'; attempts: number; code: string|null; createdAt: string; updatedAt: string }[]; counts: Record<'sent'|'waiting'|'failed'|'unclear', number> }` (last 7 days, newest first, max 200; `reference` is the inquiry reference number only).
  - `itInbox(user, now)`: `{ lastOk?: string; lastFailure?: { at: string; code: string }; perHour: { ok: number; failed: number }[]; addedPerDay: { day: string; added: number; imported: number }[] }` (7 days).
  - `itSignins(user, now)`: `{ perHour: { ok: number; failed: number }[]; locked: { id: string; name: string; until: string }[]; failures: { id: string; name: string; count: number; lastAt: string }[] }` (unknown names counted as one `id:''` row named `Unknown account`).
  - `itSessions(user, now)`: `{ rows: { id: string; name: string; role: StaffRole; sessions: number; lastSignIn?: string; expires: string }[] }` (no tokens).
  - `itActivity(user, now)`: `{ rows: { at: string; actorId: string; actor: string; action: string }[] }` (newest 200).
  - `itSearch(user, q)`: `{ results: { screen: ItScreen; ref: string; label: string }[] }` over `err-` ids, staff names and usernames, outbox ids and inquiry reference numbers (max 10).
  - `itBootstrap(user)`: `{ user, users, notices, mail }` where `users` is what `UsersAndRoles` needs for the Admin, `notices` are only titles in `ALERT_TITLES`, and `mail` is the badge info the shell already shows.
- Rules the tests pin:
  - Inbox cell is `bad` when that hour has 2 or more `database` sample rows and no `ok` inbox row (the app was in use and no check worked).
  - Email row `state` is `warn` when any outbox row has waited over 15 minutes, `bad` when any failed in the last 24 h without a later success for the same inquiry; the cell for the hour holding a wait over 15 minutes is at least `warn`.
  - `verdict.problems` counts service rows with state `bad` plus `warn`; `first` is the `bad` row's `now` + `detail` text, else the first `warn`.
  - `spike` is set only when the largest hour is at least 3 and at least 3× the median of non-zero hours, labelled with the latest `config` row in the 30 minutes before that hour ends (`Template "<name>" was published 10:38`), else no label.
  - Totals are sums of the rows shown (`errors.total === sum(perHour)`).

- [ ] **Step 1: Write the failing test** `scripts/test-it-console.mjs`:
  - Fresh database: every `cells` is 24 × `'none'`, `verdict.problems===0`, `errors.total===0`, `attention` empty.
  - `stripCells` for rows at 3 hours with [ok], [fail], [ok,fail] gives `ok`, `bad`, `warn` in those cells, `none` elsewhere.
  - Two database samples and no inbox row in one hour → that inbox cell is `bad`.
  - An outbox row waiting 25 minutes → email `state==='warn'` and an attention item with `screen==='emails'`.
  - 2 errors at 16:00 yesterday, 1 at 09:00 and 4 at 10:00 → `perHour` sums to 7, `kinds` counts 4/2/1, and with a template publish row at 10:38 `spike.label` mentions that template.
  - `JSON.stringify(await itOverview(admin))` and `itEmails(admin)` contain no `@` and no client name from the harness inquiries.
  - `itOverview(cryssa)` → 403.
- [ ] **Step 2: Run** it; expect FAIL.
- [ ] **Step 3: Implement** `it-console.ts` and the route entries.
- [ ] **Step 4: Run** the test and `npm run typecheck`. Expect PASS.
- [ ] **Step 5: Commit** `feat(it-console): overview, emails, inbox, sign-ins, sessions, activity and search views`.

### Task 5: Console shell and overview screen

**Files:**
- Create: `app/it-console-app.tsx` (`ItConsoleApp({ onSignedOut })`: loads `it/bootstrap`, holds `screen: ItScreen`, renders the shell and the screen)
- Create: `app/it-console-shell.tsx` (`ItConsoleShell({ user, screen, counts, onGo, onSignOut, children })`: frame sidebar 208px, 44px top bar with ⌘K search, the environment chip, theme toggle, "Report a problem", account menu with Settings and Sign out)
- Create: `app/it-console-overview.tsx` (`ItOverviewScreen({ onGo })`: renders `ItOverview`; auto-refresh every 60 s while `document.visibilityState==='visible'`)
- Create: `app/it-console.css` (tokens mapped from `app/operations-tokens.css`; dark theme via the existing `operations-theme-dark.css` mechanism)
- Modify: `app/operations-app.tsx` (after sign-in, `session` returns `{scoped, console}`; when `console` render `<ItConsoleApp/>` instead of the operations shell); `app/api/operations/[[...path]]/route.ts` (`session` adds `console: canSeeItConsole(user)`)
- Test: `scripts/test-it-console-browser.mjs` (follow `scripts/test-workspace-pagination-browser.mjs` for starting the app and signing in; see `scripts/retired/README.md` for the retired pre-revamp browser script)

**Interfaces:**
- Consumes: `ItOverview`, `ItScreen`, `itBootstrap` shape (Task 4).
- Produces: `ItConsoleApp`, `ItConsoleShell` (Task 6 adds screens into it).

Layout is mockup v3 exactly: title row (h1 "System health" 20/600, verdict pill, "Checked hh:mm", Refresh, orange "Run full check" posting `monitoring-check` then reloading); body grid `minmax(0,1fr) 340px`, gap 16. Left: Services table (40px rows, columns Service · Now · Detail · 24-h strip · action), Errors last 24 hours (total and kinds at left, 24 bars in one hue `#2459a6`, gridlines 0/2/4/6 or scaled round ticks, spike label), Latest errors (38px rows, ID in Plex Mono). Right: Needs attention, Today (2×2), Activity (flex to the column end). Strip cells: 7×18px, 2px gap, ok `#1f8a55`, warn `#c98a00`, bad `#c4362e`, none `#dfe5ee`, each with a `title` ("10:00-11:00 · 3 checks, 1 failed" / "no activity"). Loading: grey bars at real size, no shimmer, no layout shift. Error: inside the block, "Couldn't load system health. Last updated hh:mm." with Retry. Phone (≤760px): sidebar folds into a 48px top bar with a menu sheet; blocks stack.

- [ ] **Step 1: Write the failing browser test**: sign in as `admin` (local password from the harness); the page shows heading `System health`, a sidebar link `Errors`, and no link named `Inquiries`, `Dashboard` or `Client Directory`; at 1440×860 `document.querySelector('.it-sheet').scrollHeight <= clientHeight`; sign in as `cryssa` still shows `Inquiries`.
- [ ] **Step 2: Run** it with the dev server; expect FAIL.
- [ ] **Step 3: Build** the shell, the overview and the switch.
- [ ] **Step 4: Run** the browser test, `npm run typecheck`, `npm run lint`, `npm run theme:check`. Expect PASS.
- [ ] **Step 5: Run the design gate:** `node ~/.claude/skills/design-taste-frontend/scripts/lint.mjs --app app/it-console-*.tsx app/it-console.css` and `inspect.mjs --app` on the signed-in overview; fix every FAIL; look at the 1440, 768 and 390 screenshots.
- [ ] **Step 6: Commit** `feat(it-console): console shell and one-screen overview`.

### Task 6: Detail screens and search

**Files:**
- Create: `app/it-console-screens.tsx` (`ItEmailsScreen`, `ItInboxScreen`, `ItSigninsScreen`, `ItSessionsScreen`, `ItActivityScreen`)
- Create: `app/it-console-search.tsx` (`ItSearch({ onGo })`: ⌘K / Ctrl+K opens, debounced `it/search?q=`, Enter opens the first result, Esc closes)
- Modify: `app/operations-report-problem.tsx` (`ProblemReportsPage` gains `kind?: 'error'|'report'` to show only crashes/server errors or only typed reports; Errors shows ID, message, count, first and last seen, page, app version, browser, status buttons New / Being fixed / Fixed, and the cleaned stack)
- Modify: `app/operations-administration.tsx` (export `StoredFiles` for the Storage & files screen, which also shows the `monitoring()` storage card and counts by folder)
- Modify: `app/operations-app.tsx` (move the inline Integrations block into an exported `IntegrationsPanel` used by both apps)
- Modify: `app/it-console-app.tsx` (route every `ItScreen` to its component; Accounts uses `UsersAndRoles` from `app/operations-accounts.tsx`; Settings uses `AccountSettings`)
- Test: extend `scripts/test-it-console-browser.mjs`

**Interfaces:**
- Consumes: the `it*` view shapes (Task 4), `ItConsoleShell` (Task 5).

Each list screen: h1 = the screen name, one grey line about the data, the table on the sheet (12px grey sentence-case headers, 1px row rules, numbers right-aligned), loading/empty/error states as in Task 5. Emails: status pills sent/waiting/failed/unclear; unclear rows read "Ask the Head to confirm"; no recipient or subject columns. Inbox check: "Check now" posts `inbound/check`. Sign-ins: Unlock on locked rows (existing `unlock-account`). Who is signed in: column "Last sign-in", not "last seen". Integrations stays read-only (mail settings come from environment variables; there is no in-app editor).

- [ ] **Step 1: Extend the browser test**: as `admin`, each sidebar item opens a screen whose h1 matches its label; Emails shows no `@`; ⌘K then typing an `err-` id from the harness and Enter opens Errors with that row; "Check now" on Inbox check returns without error.
- [ ] **Step 2: Run**; expect FAIL.
- [ ] **Step 3: Build** the screens and search.
- [ ] **Step 4: Run** the browser test, `npm run typecheck`, `npm run lint`. Expect PASS.
- [ ] **Step 5: Commit** `feat(it-console): detail screens and search`.

### Task 7: Whole-branch verification

- [ ] **Step 1:** `npm run typecheck && npm run lint && npm run theme:check && npm run test:workflow && npm run test:storage`, then every `scripts/test-*.mjs` touched or added in Tasks 1-6. All PASS; paste failures with output if any.
- [ ] **Step 2:** `npm run build` succeeds.
- [ ] **Step 3:** Independent review of the branch diff by the `code-reviewer` and `security-engineer` agents (focus: the Admin whitelist, no client data in `it/*` or `health_events`, logging never failing actions). Fix confirmed findings.
- [ ] **Step 4:** Manual check in the browser as `admin`, `emerson` (Head: the Delivery unclear notice and Confirm buttons) and `cryssa` (unchanged workflow).
- [ ] **Step 5: Commit** any fixes: `fix(it-console): review findings`.

### Task 8: Test version (needs the PO's go-ahead at each step)

- [ ] **Step 1:** Ask the PO to approve applying `20261129000000_health_events.sql` to the test Supabase project; apply it with the project's migration runner only after a yes.
- [ ] **Step 2:** Ask the PO to approve a preview deploy; then `vercel deploy --target=preview`, re-alias `rmc2-test-yiizer.vercel.app`, and smoke-check sign-in as `admin` (console) and as a Head (workflow) on the test version.
- [ ] **Step 3:** Update `REMAINING_WORK.md` and `TEAM_DECISIONS.md` (decisions of 2026-11-29: IT console, health log approach A, delivery confirm to the Head with an in-app notice, 5-minute production schedule deferred to the runbook); add the runbook line to `PRODUCTION_RUNBOOK.md`. Commit `docs: IT console`.
