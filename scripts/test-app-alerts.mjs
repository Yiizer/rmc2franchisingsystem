// Error alerts (PO 2026-11-21). Local only (harness, isolated SQLite), no server; the notice hook is captured, so nothing is pushed.
import assert from 'node:assert/strict';
import { setup } from './feedback-harness.mjs';

const t = await setup('app-alerts');
const [reports, alerts] = await Promise.all(['problem-reports', 'app-alerts'].map(t.load));
const cryssa = t.user('cryssa'), admin = t.user('admin'), dh = t.user('division-head');
const hooked = [];
t.database.setNoticeHook((notice, clientName, ownerIds) => hooked.push({ notice, clientName, ownerIds }));
const alertRows = async () => (await t.db.all("SELECT data FROM notifications WHERE id>='alert-' AND id<'alert.' ORDER BY id")).map(row => typeof row.data === 'string' ? JSON.parse(row.data) : row.data);

await reports.submitProblemReport(cryssa, { description: 'Generate PDF does nothing on this inquiry.', page: 'Inquiry Workspace', inquiryId: 'INQ-2026-00129' }, 'Test');
let rows = await alertRows();
assert.equal(rows.length, 1);
assert.deepEqual([rows[0].title, rows[0].recipientIds, rows[0].inquiryId], ['New problem report', ['admin'], 'INQ-2026-00129']);
assert.match(rows[0].message, /Cryssa Kate Aban \(Employee\) on Inquiry Workspace: Generate PDF does nothing/);
assert.equal(hooked.at(-1).clientName, alerts.ALERT_PUSH_BODY);
t.pass('A problem report alerts the IT Admin only; the phone text is the fixed "Open Problem Reports" line, not what was typed');

const crash = { kind: 'error', source: 'error', message: 'TypeError: x is undefined', stack: 'TypeError\n at a (x.js:1:1)', page: 'Dashboard' };
await reports.submitProblemReport(cryssa, crash, 'Test');
await reports.submitProblemReport(cryssa, crash, 'Test');
await reports.submitProblemReport(dh, crash, 'Test');
rows = await alertRows();
assert.deepEqual(rows.map(r => r.title).sort(), ['App error', 'New problem report']);
t.pass('A new app error alerts once; repeats of the same error only add to its count');

const crashId = (await reports.listProblemReports(admin)).reports.find(r => r.kind === 'error').id;
await reports.updateProblemReport(admin, crashId, { status: 'fixed' });
await reports.submitProblemReport(cryssa, crash, 'Test');
rows = await alertRows();
assert.equal(rows.filter(r => r.title === 'Error happened again').length, 1);
t.pass('An error marked fixed that happens again alerts again');

const failure = Object.assign(new Error('secret client name Acme in the message'), { code: 'ECONNRESET' });
await reports.recordServerError({ method: 'POST', route: ['inquiries', 'INQ-2026-00129', 'submit'], status: 500, error: failure, user: cryssa });
await reports.recordServerError({ method: 'POST', route: ['inquiries', 'INQ-2026-00131', 'submit'], status: 500, error: failure, user: admin });
const server = (await reports.listProblemReports(admin)).reports.filter(r => r.source === 'server');
assert.equal(server.length, 1);
assert.deepEqual([server[0].description, server[0].count, server[0].userIds, server[0].userId, server[0].page], ['POST /inquiries/:id/submit failed (500): Error ECONNRESET', 2, ['cryssa', 'admin'], reports.SYSTEM_USER, 'Server · /inquiries/:id/submit']);
assert.ok(!JSON.stringify(server[0]).includes('Acme'));
rows = await alertRows();
assert.equal(rows.filter(r => r.title === 'Server error').length, 1);
assert.ok(!rows.some(r => r.message.includes('Acme')));
t.pass('A 5xx is logged once per failing action (ids folded into :id) with the error name and code only, and alerts once');

assert.equal(reports.routePattern(['workspace']), 'workspace');
assert.equal(reports.routePattern(['inquiries', '6f1c2d3e-aaaa-bbbb-cccc-1234567890ab', 'files', '3']), 'inquiries/:id/files/:id');
assert.equal(reports.routePattern([]), 'root');
t.pass('Route patterns keep action words and replace ids');

const now = Date.UTC(2026, 10, 21, 3, 0, 0);
for (let i = 0; i < alerts.ALERTS_PER_HOUR + 3; i++) await alerts.alertAdmins('App error', 'burst ' + i, '', now + i);
const hour = (await alertRows()).filter(r => r.at.startsWith('2026-11-21T03'));
assert.equal(hour.length, alerts.ALERTS_PER_HOUR);
assert.equal(hour.filter(r => r.title === 'Alerts paused').length, 1);
t.pass('At most ' + alerts.ALERTS_PER_HOUR + ' alerts an hour; the last says the rest are on Problem Reports');

for (const title of alerts.ALERT_TITLES) assert.equal(alerts.isAlertTitle(title), true);
assert.equal(alerts.isAlertTitle('New inquiry'), false);
t.pass('Every alert title is recognised as an alert (push.ts maps these to the IT Admin-only "alerts" phone type)');

await t.db.run("UPDATE users SET data=? WHERE id='admin'", JSON.stringify({ ...admin, active: false }));
assert.equal(await alerts.alertAdmins('App error', 'nobody to tell'), false);
t.pass('With no active IT Admin, no alert is written');

console.log(`\n${t.checks.length}/${t.checks.length} app alert checks passed`);
