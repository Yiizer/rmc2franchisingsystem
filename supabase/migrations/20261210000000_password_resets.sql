-- Forgot password by email (PO 2026-12-10). One row per reset link that was mailed. Only the SHA-256 hash of the link's
-- token is stored (same tokenHash() as sessions), so a database read cannot be turned into a working link. A link works
-- once (used_at) and for 30 minutes (expires). Rows older than a day are pruned by the app when a link is issued (never on the sign-in path).
-- The request limits (3 per account and 10 per IP address per hour) count these rows, hence the two indexes.
-- Like health_events and problem_reports, this adds a table only; app_meta.schema_version stays at 1.
--
-- ROLLBACK: drop table if exists rmc2.password_resets;   -- indexes go with the table. Sign-in does not touch this table, so it keeps
-- working without it; only "Forgot password?" stops sending links (the request is still answered, a health event is logged).
set local search_path = rmc2;

create table if not exists rmc2.password_resets (
  token_hash text collate "C" primary key,  -- sha256 of the token in the mailed link; the token itself is never stored
  user_id    text collate "C" not null,
  ip         text collate "C" not null,     -- sha256 of the first x-forwarded-for address ('' when unknown); no raw IP is kept
  created    text collate "C" not null,     -- ISO time
  expires    text collate "C" not null,     -- ISO time, created + 30 minutes
  used_at    text collate "C"               -- ISO time the link (or a sibling link of the same account) was used
);
create index if not exists password_resets_user_created on rmc2.password_resets (user_id, created);
create index if not exists password_resets_ip_created on rmc2.password_resets (ip, created);

-- Same grants and policy as every other table (see 20261101000200_security.sql: DML for rmc2_app, one app_all policy).
-- UPDATE is needed for used_at; TRUNCATE is revoked so this stays true if the schema's default privileges ever widen.
grant select, insert, update, delete on rmc2.password_resets to rmc2_app;
revoke truncate on rmc2.password_resets from rmc2_app;
alter table rmc2.password_resets enable row level security;
drop policy if exists app_all on rmc2.password_resets;
create policy app_all on rmc2.password_resets for all to rmc2_app using (true) with check (true);
