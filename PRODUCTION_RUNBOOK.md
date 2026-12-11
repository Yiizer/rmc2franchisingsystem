# Production cutover runbook (phase 8)

The order of steps to move RMC2 from the test version to production. Every step marked **[PO]** needs the Product
Owner's go-ahead at that moment. Nothing here contains a password, key or connection string; those live only in the
Vercel and Supabase dashboards and in git-ignored env files. Decisions behind this plan: `TEAM_DECISIONS.md`
("Production deployment decisions", 2026-11-11, and "Monday 2026-11-16 is a real beta", 2026-11-13). Open items: `REMAINING_WORK.md`.

## Schedule (PO 2026-11-13)

| When | What | Waits on |
|---|---|---|
| Sat 14 – Sun 15 Nov | Company mailbox in; live email switched on on the test version (caps 60/300); real staff accounts created, demo accounts off | Mailbox (PO, 14th), staff list, signature |
| **Mon 16 Nov** | **Real beta** on the test version: employees do real work, agents get real emails | The above |
| 16 – 20 Nov | Fix what the beta finds, daily. Every fix is deployed to the test version the same day. Client creates the production Vercel team and Supabase organisation | Client accounts by the 18th at the latest |
| 19 – 21 Nov | Production setup (§1 to §3). Rehearse the data move twice from a copy of TEST into production, then empty it again (§4) | Accounts |
| Sat 22 – Sun 23 Nov | Final check on production with mail redirected. The PO signs off | |
| **Tue 24 Nov** | **Go-live:** move the beta's real records from TEST, switch production mail live, staff move to the production address | PO go-ahead |

**From the 16th, the test version holds real work.** Its real inquiries, notifications, files and the client directory are
**moved** to production at go-live (§4), never wiped. Only fictional records stay behind.

## 0. Before starting

- [ ] The final check (`REMAINING_WORK.md` §0 and §2) has passed on the test version.
- [ ] `phase-4-postgres` is merged into `main`. **[PO]**
- [ ] The client has created and pays for both accounts (Pro plans, about US$45/month), and has invited us as members
      **[client]**:
  - a Vercel team;
  - a Supabase organisation.
- [ ] The client has approved: the cutover date, the sample PDFs and templates, the branch answers and the real staff list (name, role, email). **[client]**
- [ ] The dedicated company franchising mailbox exists, with an app password for the app's sign-in (used for Forgot password emails; proposal/decline emails are off by default, behind `RMC2_PROPOSAL_EMAIL=on`, and inbox import is off by default, behind `RMC2_INBOX_IMPORT=on`). **[client]**

## 1. Supabase production project

1. Create the project in the client's organisation, in region **Southeast Asia (Singapore)**. It must sit next to
   Vercel `sin1`. Choose **Pro**; daily backups are included. **[PO]**
2. Do **not** add schema `rmc2` to the Data API "exposed schemas".
3. Apply the migrations **one file at a time, in order**, each in one transaction, and **never with `db push`**.
   The pattern is `scripts/apply-migration-test.mjs`: copy it with the project ref changed, or use
   `psql -v ON_ERROR_STOP=1 -1 -f`. Migrations 200 and 500 end with self-checks and roll back if anything is off.
4. **Right after the first file (`20261101000000_init.sql`) and before `20261101000500`**, as the database owner:
   ```sql
   insert into rmc2.app_meta (key, value) values ('environment', 'production');
   ```
   Migration 500 stamps `test` only when no value exists. Skip this step, and production would be stamped `test`,
   so the rollback scripts' guard would let them run there. Then apply the remaining 12 files. From migration
   `20261109000000` on, only the owner can change the marker. This order was checked on a local PostgreSQL 17
   (see `REMAINING_WORK.md`).
5. Check that `select value from rmc2.app_meta where key='environment'` returns **`production`**.
6. Give `rmc2_app` a long random password, set out of band and stored only in Vercel
   (`supabase/README.md`, "Set the rmc2_app password").
7. Storage: create a **private** bucket (for example `rmc2-files`) with a **25 MB** file limit (PO decision
   2026-11-09); `scripts/set-bucket-limit-test.mjs` shows how. Leave `RMC2_STORAGE_PREFIX` empty, or use
   `production`.
8. Download the Supabase CA certificate (Project Settings > Database > SSL) for `RMC2_DATABASE_CA`.

## 2. Vercel production project

1. Create the project in the client's team, region `sin1` (from `vercel.json`). Connect GitHub only if the PO
   wants deploys from git. **[PO]**
2. Set the environment variables for **Production** only (names below). Then pull them and compare the names with
   this list; never print the values.
3. Deploy the PDF converter (`converter/`) as its own project in the same team, with its own
   `RMC2_CONVERTER_SECRET`.
4. Add the **Vercel Firewall rate-limit rule** in front of `POST /api/operations/login` (PO decision 2026-11-11).
   The app's own limits stay in place behind it.
5. Before deploying forgot-password: apply `supabase/migrations/20261210000000_password_resets.sql` to the **TEST Supabase project before the TEST deploy**, and to production before the production deploy (the code expects the table; its rollback note is in the file). Set `RMC2_APP_URL`. The reset email is the one email the system still sends, whatever `RMC2_PROPOSAL_EMAIL` says, so every account needs a real mailbox: **[PO]** checks the account list before go-live. On the TEST version (`RMC2_MAIL_ENV=staging`) reset links go to the test redirect inbox, not to the account holder.
6. Before deploying the IT console: apply `supabase/migrations/20261129000000_health_events.sql` (the code expects the table). With Pro, a 5-minute schedule for the health sample can be added (PO approval).
7. Pro runs the daily cron in `vercel.json` (health sample and protection reminders; inbox import stays skipped unless `RMC2_INBOX_IMPORT=on`). If inbox import is ever turned on later, change the schedule to `* * * * *` (Pro only).

### Environment variables (production)

| Name | Value / note |
|---|---|
| `RMC2_DB` | `postgres` |
| `RMC2_DATABASE_URL` | `rmc2_app` through the transaction pooler (port 6543). Secret |
| `RMC2_DATABASE_CA` | Supabase CA certificate (turns on certificate checks) |
| `RMC2_DATABASE_SSL` | `verify-full` |
| `RMC2_STORAGE` | `supabase` |
| `RMC2_SUPABASE_URL`, `RMC2_SUPABASE_SECRET_KEY` | production project. The key is secret and server-only |
| `RMC2_STORAGE_BUCKET`, `RMC2_STORAGE_PREFIX` | the private bucket; empty or `production` |
| `RMC2_CONVERTER_URL`, `RMC2_CONVERTER_SECRET`, `RMC2_CONVERTER_STORAGE_HOST` | the production converter |
| `RMC2_APP_URL` | the public address of this deployment, for example `https://rmc2-franchising.example.com` (https only; no path). **Required for forgot-password**: reset links are built only from this value, never from the request, and no reset mail is sent while it is unset |
| `RMC2_MAIL_MODE` | `smtp` (used for Forgot password; proposal/decline emails stay off unless `RMC2_PROPOSAL_EMAIL=on`) |
| `RMC2_PROPOSAL_EMAIL` | **leave unset (off by default)**. Approved proposals are released in the Division Head / SOA portal and declines/details are delivered in the app; set `on` only to re-enable the old email path |
| `RMC2_INBOX_IMPORT` | **leave unset (off by default)**. Set `on` only to re-enable reading incoming inquiries from the email inbox |
| `RMC2_ORGANIZATIONS_PAGE` | **leave unset (off by default)**. Keeps the Organizations management page hidden from the sidebar and its page API at 404 (in-inquiry related-organization review and matching stay on); set `on` only to show the page |
| `RMC2_STAFF_IMPORT` | **leave unset (off by default)**. Inquiries come only through Division Head / SOA Submit inquiry (staff import routes answer 403 and staff UI hides import entry points); set `on` only to re-enable staff imports |
| `RMC2_MAIL_ENV` | `production`, **only at go-live** (see 5). Until then `staging`, with `RMC2_MAIL_REDIRECT_TO` set |
| `RMC2_MAIL_LIVE_CONFIRM` | set only at go-live **[PO]** |
| `RMC2_SMTP_HOST`, `RMC2_SMTP_PORT`, `RMC2_SMTP_USER`, `RMC2_SMTP_APP_PASSWORD` | the company franchising mailbox. The password is secret |
| `RMC2_MAIL_FROM_NAME`, `RMC2_MAIL_FROM_ADDRESS` | as approved by the client |
| `RMC2_MAIL_CAP_PER_HOUR`, `RMC2_MAIL_CAP_PER_DAY` | agree production caps with the PO |
| `RMC2_IMAP_HOST`, `RMC2_IMAP_PORT`, `RMC2_IMAP_AUTHSERV_ID` | Gmail defaults, unless the mailbox is elsewhere |
| `RMC2_VAPID_PUBLIC_KEY`, `RMC2_VAPID_PRIVATE_KEY`, `RMC2_VAPID_SUBJECT` | **new** keys for production phone notifications |
| `CRON_SECRET` | at least 16 random characters. Secret |
| **Never set** | `RMC2_SEED_DEMO`, `RMC2_MAIL_TEST_HOOK`, `RMC2_CONVERTER_BYPASS`, `RMC2_DATA_DIR` |

`VERCEL_ENV=production` already stops demo seeding, whatever `RMC2_SEED_DEMO` says.

## 3. Templates and accounts

1. Upload and publish the proposal templates on production, **including the 13 new ones**
   (`REMAINING_WORK.md`, demo feedback round). Check each preview against the client's signed-off PDFs.
2. Create the real staff accounts with temporary passwords: the Head (Emerson), Supervisors, Employees, the IT
   Admin, and the Division Heads and SOAs with their divisions. Each person sets their own password at first
   sign-in. No demo or `check.` accounts exist on production.
3. Enter the Divisions & Branches table, with the client's branch answers.

## 4. Moving the data (two rehearsals, then the real move) **[PO]**

Since the 16 Nov beta, **the source is the TEST Supabase project**, not the PC copy. TEST holds the real inquiries from
the beta, their notifications, history and stored files, the client directory, the Divisions & Branches table, email
templates and the staff accounts.

1. **The move script is `scripts/move-to-production.mjs`** (built 2026-11-13). It is configured by `SRC_*` and `DST_*` env vars (the header lists them) and only plans unless given `--apply`. It refuses a target that isn't `environment=production` or that already holds inquiries. It was rehearsed on made-up data on two local PostgreSQL 17 databases (`node scripts/pg-local.mjs --pg-dir <dir> -- node scripts/rehearse-move-local.mjs`): plan, move, every count and file SHA-256 verified, and a second move refused. It copies TEST to production table by table (schema `rmc2`), with these rules:
   - leave out fictional records (the same rules as `scripts/clear-test-inquiries-online.mjs`; anything unclear is
     listed for the PO);
   - leave out the demo accounts and `check.` accounts, sessions and sign-in attempts;
   - keep the inquiry counter;
   - copy the referenced stored files under the same keys, from bucket `rmc2-test-files` under `preview/` to the
     production bucket.
2. **Rehearsal 1 and 2:** move a copy into production, then compare the counts per table, the file counts and the
   SHA-256 of every file. Open several inquiries and their PDFs. Then empty production again.
3. **Real move, at go-live:** freeze TEST first (switch its mail to staging and tell staff to stop), take a backup
   outside the repo, move, then check as in step 2.
4. Keep TEST **read-only for 30 days**, then pause it **[PO]**. The PC copy (`.data`) holds only pre-beta records; keep
   it read-only too.

## 5. Go-live

1. Deploy `main` to production (`vercel deploy --prod` in the production project). **[PO]**
2. While mail is still in staging, run these checks:
   - `scripts/roles-check-online.mjs`, pointed at the production URL with the real accounts' test sign-ins;
   - one inquiry end to end: approve and confirm the proposal appears in the Division Head / SOA portal (and verify one Forgot password email lands in the staging redirect inbox).
3. Switch mail to live: `RMC2_MAIL_ENV=production` and `RMC2_MAIL_LIVE_CONFIRM`, then redeploy. **[PO]**
   The "TEST VERSION" login badge disappears on its own.
4. Verify one Forgot password email reaches a real staff mailbox (proposal emails remain off by default, behind `RMC2_PROPOSAL_EMAIL=on`).

## 6. After go-live

- Admin: run "Scan stored files" on Monitoring after the first week. Delete leftovers only after the 24-hour second
  pass.
- Email retention runs by itself: 30, 60 and 90 days.
- Watch Problem reports, including the App errors tab, every day for the first two weeks.
- After 30 days, if nothing is missing, retire the PC copy. **[PO]**
- Wind down the test setup **[PO]**:
  - revoke the yiizer17 Gmail app password;
  - delete or transfer `rmc2-preview` and `rmc2-converter`;
  - pause the Supabase TEST project.

## Rollback

- **App:** promote the previous production deployment in Vercel (instant).
- **Mail:** set `RMC2_MAIL_ENV=staging` and redeploy. All email goes to the redirect again.
- **Database:** the rollback scripts refuse to run on production (environment marker). Restore from the Supabase
  daily backup instead **[PO]**. Since this loses up to a day of work, keep the PC copy until 30 days have passed.
