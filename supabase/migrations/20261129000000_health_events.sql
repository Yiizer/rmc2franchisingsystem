-- IT console health log: one row per real event (PDF, email, sign-in, error, ...) plus the 5-minute database and
-- storage samples. Rows older than 30 days are pruned by the app. Holds no personal data: ref is an opaque id.
-- Like problem_reports, this adds a table only; app_meta.schema_version stays at 1.
set local search_path = rmc2;

create table if not exists rmc2.health_events (
  id      text collate "C" primary key,   -- random UUID
  at      text collate "C" not null,      -- ISO time of the event
  service text collate "C" not null check (service in ('database', 'storage', 'inbox', 'pdf', 'email', 'push', 'signin', 'error', 'config')),
  ok      smallint not null check (ok in (0, 1)),  -- 1 = worked, 0 = failed (same as SQLite)
  ms      integer,                        -- how long it took, when timed
  code    text collate "C",               -- short error code, never a message
  ref     text collate "C"                -- opaque reference (e.g. a problem report id)
);
create index if not exists health_events_at on rmc2.health_events (at);
create index if not exists health_events_service_at on rmc2.health_events (service, at);

grant select, insert, delete on rmc2.health_events to rmc2_app;
-- The schema's default privileges (20261101000200_security) already gave UPDATE on new tables; a log is never rewritten.
-- TRUNCATE is listed so this stays true if those defaults ever widen.
revoke update, truncate on rmc2.health_events from rmc2_app;
alter table rmc2.health_events enable row level security;
drop policy if exists app_all on rmc2.health_events;
create policy app_all on rmc2.health_events for all to rmc2_app using (true) with check (true);
