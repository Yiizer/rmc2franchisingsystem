// Error alerts on Postgres (2026-11-21). HTTP checks against a `next start` instance on a throwaway local PostgreSQL:
//   node scripts/pg-local.mjs --pg-dir <dir> -- node scripts/test-pg-alerts.mjs
// Only localhost 5190-5199 is accepted, so it can never run against the online TEST version.
import assert from 'node:assert/strict';

const base = process.env.RMC2_TEST_URL || '';
assert.match(base, /^http:\/\/127\.0\.0\.1:519\d$/, 'Run through scripts/pg-local.mjs (RMC2_TEST_URL on 127.0.0.1:5190-5199).');
const PASSWORD = 'Rmc2Local!2026'; // the local demo password (lib/operations/database.ts LOCAL_PASSWORD)
const checks = [];
const pass = text => { checks.push(text); console.log('PASS ' + text); };
async function session(email) {
  const r = await fetch(base + '/api/operations/login', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base }, body: JSON.stringify({ email, password: PASSWORD }) });
  assert.equal(r.status, 200, 'sign-in ' + email);
  const cookie = r.headers.get('set-cookie').split(';')[0];
  const call = async (path, body) => { const res = await fetch(base + '/api/operations/' + path, { method: body ? 'POST' : 'GET', headers: { Cookie: cookie, Origin: base, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined }); return { status: res.status, json: await res.json().catch(() => null) }; };
  return call;
}
const employee = await session('cryssa@rmc2.local'), admin = await session('admin@rmc2.local'), head = await session('emerson@rmc2.local');
// The IT Admin has no workspace route; their notices come from it/bootstrap (alerts only).
const adminAlerts = async () => ((await admin('it/bootstrap')).json?.notices || []).filter(n => n.id.startsWith('alert-'));
const alerts = async who => ((await who('workspace?view=Notifications&noticePage=1')).json?.notifications || []).filter(n => n.id.startsWith('alert-'));

let r = await employee('problem-reports', { description: 'Postgres check: Generate PDF does nothing here.', page: 'Inquiry Workspace' });
assert.equal(r.status, 201);
const crash = { kind: 'error', source: 'error', message: 'TypeError: postgres alert check', stack: 'TypeError\n at x (a.js:1:1)', page: 'Dashboard' };
for (let i = 0; i < 3; i++) assert.equal((await employee('problem-reports', crash)).status, 201);
let mine = await adminAlerts();
assert.deepEqual(mine.map(n => n.title).sort(), ['App error', 'New problem report']);
assert.deepEqual(mine[0].recipientIds, ['admin']);
pass('On Postgres, a problem report and a new app error each alert the IT Admin once (three repeats of the crash, one alert)');

assert.equal((await alerts(employee)).length, 0);
assert.equal((await alerts(head)).length, 0);
pass('The Employee and the Head get no alert notices');

const list = (await admin('problem-reports')).json.reports;
const logged = list.find(x => x.kind === 'error');
assert.equal(logged.count, 3);
r = await admin('problem-reports/' + logged.id + '/status', { status: 'fixed' });
assert.equal(r.status, 200);
assert.equal((await employee('problem-reports', crash)).status, 201);
mine = await adminAlerts();
assert.ok(mine.some(n => n.title === 'Error happened again'));
pass('An error marked fixed that happens again alerts again (Postgres)');

for (let i = 0; i < 12; i++) await employee('problem-reports', { ...crash, message: 'TypeError: burst ' + i });
mine = await adminAlerts();
assert.equal(mine.length, 10);
assert.equal(mine.filter(n => n.title === 'Alerts paused').length, 1);
pass('The hourly cap holds on Postgres: 10 alert notices, the last "Alerts paused" (the id range count works with the "C" collation)');

assert.equal((await employee('problem-reports')).status, 403);
pass('An Employee still cannot read Problem Reports');

console.log(`\n${checks.length}/${checks.length} Postgres alert checks passed`);
