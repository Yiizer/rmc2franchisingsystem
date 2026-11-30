// Health log store (IT console task 1). Local only: isolated SQLite and local file store, no network.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { setup } from './feedback-harness.mjs';

const t = await setup('health-log');
const health = await t.load('health-log');
const hourAgo = () => new Date(Date.now() - 3600000).toISOString();

await health.logHealth({ service: 'pdf', ok: true, ms: 812 });
let rows = await health.healthRows(hourAgo());
assert.equal(rows.length, 1);
assert.deepEqual([rows[0].service, rows[0].ok, rows[0].ms, rows[0].ref, rows[0].code], ['pdf', true, 812, null, null]);
assert.deepEqual(await health.healthRows(hourAgo(), ['email']), []);
t.pass('logHealth stores one row that healthRows reads back (ok as boolean, ms kept, ref null)');

for (let i = 0; i < 600; i++) await health.logHealth({ service: 'error', ok: false, ref: 'err-1' });
assert.equal((await health.healthRows(hourAgo(), ['error'])).length, health.ERROR_EVENTS_PER_HOUR);
assert.equal(health.ERROR_EVENTS_PER_HOUR, 500);
t.pass('600 error events in one hour store exactly 500');

const before = (await t.db.get('SELECT COUNT(*) AS n FROM health_events')).n;
const t0 = Date.UTC(2026, 10, 29, 3, 0, 0);
assert.deepEqual([await health.claimHealthSample(t0), await health.claimHealthSample(t0)], [true, false]);
assert.equal(await health.claimHealthSample(t0 + 300000), true);
assert.equal((await t.db.get('SELECT COUNT(*) AS n FROM health_events')).n, before);
t.pass('A 5-minute slot is claimed by exactly one caller, and claiming writes nothing to health_events');

const day = 86400000, old = Date.now() - 31 * day, fresh = Date.now() - 29 * day;
for (const [id, ms] of [['old', old], ['fresh', fresh]]) await t.db.run('INSERT INTO health_events (id,at,service,ok) VALUES (?,?,?,?)', id, new Date(ms).toISOString(), 'inbox', 1);
assert.equal(await health.pruneHealth(), 1);
const left = (await t.db.all("SELECT id FROM health_events WHERE id IN ('old','fresh')")).map(r => r.id);
assert.deepEqual(left, ['fresh']);
t.pass('pruneHealth removes a 31-day-old row and keeps a 29-day-old one');

await health.runHealthSample();
rows = await health.healthRows(hourAgo(), ['database', 'storage']);
assert.deepEqual(rows.map(r => r.service).sort(), ['database', 'storage']);
assert.ok(rows.every(r => r.ok && typeof r.ms === 'number'));
t.pass('runHealthSample records a database row and a storage row');

// Postgres: the log is append-only for the app role; the schema's default privileges would otherwise grant UPDATE.
const migration = await readFile('supabase/migrations/20261129000000_health_events.sql', 'utf8');
assert.match(migration, /^grant select, insert, delete on rmc2\.health_events to rmc2_app;$/m);
assert.match(migration, /^revoke update, truncate on rmc2\.health_events from rmc2_app;$/m);
assert.ok(migration.indexOf('revoke update') > migration.indexOf('grant select'), 'revoke after the grant');
assert.match(await readFile('supabase/rollbacks/20261129000000_health_events.down.sql', 'utf8'), /drop table if exists rmc2\.health_events;/);
t.pass('Migration: rmc2_app may select, insert and delete health rows, never update or truncate them; the rollback drops the table');

await t.db.run('DROP TABLE health_events');
await health.logHealth({ service: 'pdf', ok: true });
t.pass('logHealth never throws, even when the table is missing');
console.log(t.checks.length + ' checks passed');
