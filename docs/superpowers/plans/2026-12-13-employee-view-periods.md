# Employee View: Own Periods and Plain Wording — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The Monitoring employee view (drill-down dialog) gets its own Today · Week · Month · Year buttons with ‹ › / Jump to / Back to current, and every duration reads in plain words instead of "+<1m".

**Architecture:** Client-only change in `app/operations-proposal-dashboard.tsx` plus one pure formatter. `EmployeeDetail` keeps its own `Selection` (initialised from the dashboard's summary) and reuses the existing `PeriodNav` and range buttons; the server endpoint `monitoring/proposals/employee?user=&range=&period=` already accepts any range/period, so no API change. A new pure `formatDurationWords()` in `lib/operations/proposal-periods.ts` (client-safe, already imported by the page) replaces `formatDuration()` for every user-facing duration, including the PDF export.

**Tech Stack:** Next.js 16.4 (read `node_modules/next/dist/docs/` before touching Next APIs), React, TypeScript, Node test scripts (`scripts/test-*.mjs` with `scripts/feedback-harness.mjs`), Playwright-core browser checks.

**Spec:** `TEAM_DECISIONS.md` → "2026-12-13: MOA after the proposal, and the employee view's own dates" → "Employee view on Monitoring".

## Global Constraints

- The employee view opens on the dashboard's selected range and period; changing it never changes the dashboard, its URL (`?range=&period=`) or its data.
- Buttons read exactly `Today`, `Week`, `Month`, `Year` (the dashboard keeps `Today · Weekly · Monthly · Yearly`).
- Step gap copy: `2 min later`, `Under a minute later`. Submitted: `Took 2 min to prepare`. Sent: `2 min from start to sent`.
- Duration copy: `Under a minute`, `2 min`, `3 hr 5 min`, `2 days 4 hr` (`1 day 4 hr`, `1 hr`, `2 days` — drop a zero second unit). Never `<1m`, `+`, or single-letter units on screen or in the PDF.
- Tiles: `Avg time to prepare` with help `From starting the inquiry to submitting it for approval.`; `Avg total time (start to sent)` with help `From starting the inquiry to the proposal being released.` The dashboard's Time per employee table headers and PDF columns use `Avg to prepare` / `Avg total time` for the same two numbers.
- No new dependencies. Phone width (≤ 400px): the four buttons and the period nav wrap; no horizontal scroll.

## Review Focus

- Opening the view from a **past** dashboard period (e.g. Monthly · October 2026): the view shows October, "Back to current" is offered, and the dashboard behind stays on October after closing.
- Switching range inside the view while a request is in flight: only the latest selection's answer is shown (no flash of the older period's list).
- A 0 ms gap and a 59 999 ms gap both read `Under a minute later`; exactly 60 000 ms reads `1 min later`.
- `—` (no value) still shows for missing averages; the "?" help is reachable by keyboard and has an accessible name.
- Closing and reopening the dialog for another employee resets the view to the dashboard's period (not the last one chosen).

---

### Task 1: `formatDurationWords` and the step copy helpers

**Files:**
- Modify: `lib/operations/proposal-periods.ts` (append; it is pure and client-safe)
- Test: `scripts/test-employee-view.mjs` (new; uses `setup('employee-view')` from `scripts/feedback-harness.mjs` and `t.load('proposal-periods')`)

**Interfaces:**
- Produces:
  - `formatDurationWords(ms: number | null | undefined): string` — `'—'` for null/undefined/non-finite; minutes = `Math.floor(ms / 60000)`; `< 1` → `'Under a minute'`; `< 60` → `'N min'`; `< 1440` → `'H hr'` or `'H hr M min'`; else `'D day(s)'` or `'D day(s) H hr'`.
  - `stepGapText(ms: number): string` — `'Under a minute later'` or `formatDurationWords(ms) + ' later'`.
  - `prepareText(ms: number): string` — `'Took ' + formatDurationWords(ms).replace(/^Under/, 'under') + ' to prepare'`.
  - `startToSentText(ms: number): string` — `formatDurationWords(ms) + ' from start to sent'`.

- [ ] **Step 1: Write the failing test** — `scripts/test-employee-view.mjs`, section "durations":

```js
const p = await t.load('proposal-periods');
assert.equal(p.formatDurationWords(undefined), '—');
assert.equal(p.formatDurationWords(0), 'Under a minute');
assert.equal(p.formatDurationWords(59_999), 'Under a minute');
assert.equal(p.formatDurationWords(60_000), '1 min');
assert.equal(p.formatDurationWords(2 * 60_000), '2 min');
assert.equal(p.formatDurationWords(60 * 60_000), '1 hr');
assert.equal(p.formatDurationWords(185 * 60_000), '3 hr 5 min');
assert.equal(p.formatDurationWords(1440 * 60_000), '1 day');
assert.equal(p.formatDurationWords((2 * 1440 + 240) * 60_000), '2 days 4 hr');
assert.equal(p.stepGapText(30_000), 'Under a minute later');
assert.equal(p.stepGapText(120_000), '2 min later');
assert.equal(p.prepareText(120_000), 'Took 2 min to prepare');
assert.equal(p.prepareText(10_000), 'Took under a minute to prepare');
assert.equal(p.startToSentText(120_000), '2 min from start to sent');
```

- [ ] **Step 2: Run it and see it fail** — `node scripts/test-employee-view.mjs` → FAIL (`formatDurationWords is not a function`).
- [ ] **Step 3: Implement the four functions** in `lib/operations/proposal-periods.ts`.
- [ ] **Step 4: Run it and see it pass** — `node scripts/test-employee-view.mjs` → `PASS durations`.
- [ ] **Step 5: Commit** — `git add lib/operations/proposal-periods.ts scripts/test-employee-view.mjs && git commit -m "feat(monitoring): plain-word durations for the employee view"`

### Task 2: Plain wording on the dashboard, the employee view and the PDF

**Files:**
- Modify: `app/operations-proposal-dashboard.tsx` — `formatDuration` (line ~54) becomes a re-export alias of `formatDurationWords` so every caller changes at once; `EmployeeDetail` tiles and timeline (`pd-tl-dur` span, ~line 399); `TIMING_HEAD` (~line 317).
- Modify: `app/operations-proposal-dashboard-pdf.ts` — column labels and **widths** (~line 131: `avgCreate` is `w: 48`, `avgHandling` `w: 56`, and `fit()` at ~45–50 truncates with `…`); widen both so `Under a minute`, `2 days 4 hr`, `Avg to prepare`, `Avg total time` fit untruncated (take the width from the name column).
- Modify: `app/operations-proposal-dashboard.css` — `.pd-avg-h` (~line 132, fixed `width: 84px`, `nowrap`, `table-layout: fixed`) must fit the longer words; the "?" help button; wrapping in `.pd-tl-dur` and `.pd-detail-kpis dd`.
- Test: `scripts/test-employee-view-browser.mjs` (new, separate from the pure test so that one stays server-free; playwright-core with the port / `RMC2_BROWSER_EXECUTABLE` setup of `scripts/test-owner-na-browser.mjs`, QA server with `RMC2_DATA_DIR=test-results/employee-view/qa-data RMC2_SEED_DEMO=1 RMC2_STAFF_IMPORT=on`). **Seed first:** the demo seed has no handled or released proposals, so the script intakes and releases `[TEST]` proposals for two employees (cryssa and zeo) through the API (pattern: `released()` in `scripts/test-revision-requests.mjs`), then backdates one employee's history and submissions into the previous month in SQLite (the `edit()` helper there).

**Interfaces:**
- Consumes: Task 1's `formatDurationWords`, `stepGapText`, `prepareText`, `startToSentText`.
- Produces: tiles array entries `[label, value, help?]`; the help renders as a button with `aria-label="What is <label>?"` that toggles a one-line `<p role="note">` (no tooltip-only content).

- [ ] **Step 1: Write the failing browser check** — after seeding (see Files), sign in as the Head (emerson) on the isolated QA server, open Monitoring → a person in Time per employee, and assert: the page text contains none of `+<1m`, `<1m`, `time to create`, `handling `; contains `Avg time to prepare` and `Avg total time (start to sent)`; each timeline row after the first matches `/(Under a minute|\d+ (min|hr|days?)( \d+ (min|hr))?) later/`; the Submitted row contains `to prepare`; a Sent row contains `from start to sent`. Press the "What is Avg time to prepare?" button with the keyboard and assert the note text.
- [ ] **Step 2: Run it and see it fail.**
- [ ] **Step 3: Implement** — timeline span: `{since !== null ? stepGapText(since) : ''}{event.createMs !== undefined && <b> · {prepareText(event.createMs)}</b>}{event.handlingMs !== undefined && <b> · {startToSentText(event.handlingMs)}</b>}`; rename tiles and table headers per Global Constraints; PDF labels `Avg to prepare` / `Avg total time`.
- [ ] **Step 4: Run it and see it pass**, then `npm run typecheck && npm run lint && npm run theme:check && node scripts/test-proposal-stats.mjs` (still passes: stats numbers unchanged). Export the PDF once and check the two columns are not cut with `…`.
- [ ] **Step 5: Commit** — `feat(monitoring): plain wording for times, tiles and PDF`

### Task 3: The employee view's own period controls

**Files:**
- Modify: `app/operations-proposal-dashboard.tsx` — `EmployeeDetail` props and state; extract the range buttons into `RangeButtons`; thread the dashboard's `selection` down `ProposalDashboard` → `Body({ stats, view, busy, selection })` → `Timing` → `EmployeeDetail` (`Body` and `Timing` do not receive it today, ~lines 156, 409, 427); replace `key={person.userId + stats.summary!.period}` (~line 355) with `key={person.userId}`.
- Modify: `app/operations-proposal-dashboard.css` — `.pd-detail-controls` row under the dialog title (wraps on phones).
- Test: `scripts/test-employee-view-browser.mjs` (same seeded fixtures as Task 2)

**Interfaces:**
- Consumes: existing `PeriodNav({ selection, now, onSelect })`, `useNow()`, `startOf()`, `periodStart`, `earliestStart`, `periodKey`; Task 2's wording.
- Produces:
  - `function RangeButtons({ range, labels, onPick }: { range: ProposalStatsRange; labels: Record<ProposalStatsRange, string>; onPick: (range: ProposalStatsRange) => void })` — used by the dashboard (labels `Today/Weekly/Monthly/Yearly`) and the view (labels `Today/Week/Month/Year`).
  - `EmployeeDetail({ person, initial, onBack, onClose }: { person: TimingRow; initial: Selection; ... })` — owns `const [selection, setSelection] = useState(initial)`; fetches `monitoring/proposals/employee?user=…&range=${selection.range}&period=${periodKey(selection.range, startOf(selection, now))}`; ignores answers whose request key ≠ the latest (same `loaded.request` guard the page uses); header line shows `{RANGE_LABEL} · {label}` from the response.
  - The dialog mounts `EmployeeDetail` with `key={person.userId}` and `initial` = the dashboard selection at open time, so reopening resets to the dashboard's period.

- [ ] **Step 1: Write the failing browser check** — on the dashboard choose Monthly and step back one month; open a person; assert the view header shows that month and the four buttons `Today`, `Week`, `Month`, `Year` with `Month` pressed; press `Week` → header shows the current week and the tiles reload; press ‹ → previous week; open Jump to, pick a date, Go; press `Back to current`; close the dialog and assert the dashboard header still shows the month chosen before and the URL `period=` is unchanged; reopen for another person → back on that month. At 390px wide assert `document.documentElement.scrollWidth <= 390`.
- [ ] **Step 2: Run it and see it fail.**
- [ ] **Step 3: Implement** `RangeButtons`, the `EmployeeDetail` selection state and request guard. **Range buttons inside the view always jump to the current period of that range** (`setSelection({ range, key: null })`) — this differs from the dashboard's `select()`, which keeps a past anchor; the PO's rule is "pressing a button switches to the current day, week, month or year". ‹ ›, Jump to and Back to current reuse `PeriodNav` unchanged. The view header prints the view's own words: `Week · <period label>` (labels `Today/Week/Month/Year`), not the dashboard's `Weekly`.
- [ ] **Step 4: Run it and see it pass**; then `npm run typecheck && npm run lint && npm run theme:check && npm run build`.
- [ ] **Step 5: Commit** — `feat(monitoring): employee view has its own Today/Week/Month/Year and period navigation`

### Task 4: Verify and put on TEST

- [ ] Run `node scripts/test-employee-view.mjs`, `node scripts/test-employee-view-browser.mjs` (QA server running), `node scripts/test-proposal-stats.mjs`, `npm run typecheck`, `npm run lint`, `npm run theme:check`, `npm run build` — all pass.
- [ ] Independent review (code-reviewer) of the branch diff; fix findings.
- [ ] Follow the "deploy test after commit" routine (preview deploy, re-alias the TEST version, smoke check Monitoring → employee view on desktop and phone width). Approval gate: none for TEST; production stays with the PO.
