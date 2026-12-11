// IT console task 3: the IT Admin is cut off from the workflow (route whitelist), and the Head confirms unclear deliveries.
// Local only: isolated SQLite under test-results/, no network, no mailbox.
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { register } from 'tsx/esm/api';
import { setup } from './feedback-harness.mjs';

const t = await setup('it-admin-scope');
const [guard, perm, service] = await Promise.all(['scope-guard', 'permissions', 'service'].map(t.load));
// push.ts imports next/server (not loadable from the transpiled copy), so read its mapping straight from source through tsx.
register();
const push = await import(pathToFileURL(path.resolve('lib/operations/push.ts')).href);
const admin = t.user('admin'), head = t.user('emerson'), cryssa = t.user('cryssa');

// 1. Route whitelist
for (const r of [['workspace'], ['bootstrap'], ['inquiries', 'INQ-1'], ['file', 'INQ-1', 'pdf'], ['directory'], ['inbound'], ['form-preview', 'INQ-1'], ['source', 't1'], ['template-history'], ['it'], ['it', 'a', 'b'], ['it', 'x'.repeat(41)], []])
  assert.equal(guard.itRouteAllowed('GET', r), false, 'GET ' + r.join('/'));
for (const r of [['it', 'overview'], ['monitoring'], ['session'], ['push'], ['stored-files'], ['problem-reports'], ['it', 'x'.repeat(40)]])
  assert.equal(guard.itRouteAllowed('GET', r), true, 'GET ' + r.join('/'));
for (const r of [['inquiries', 'INQ-1', 'confirm-sent'], ['intake'], ['users'], ['create-account'], ['divisions'], ['inbound'], ['inbound', 'INQ-1', 'import'], ['inbound', 'check', 'x'], ['problem-reports', '1'], ['problem-reports', '1', 'other'], ['uploads', 'start'], ['it', 'overview'], ['my-clients', 'x', 'progress-report']])
  assert.equal(guard.itRouteAllowed('POST', r), false, 'POST ' + r.join('/'));
for (const r of [['reset-password'], ['unlock-account'], ['inbound', 'check'], ['logout'], ['account-settings'], ['notifications'], ['problem-reports'], ['problem-reports', 'abc', 'status'], ['push', 'subscribe'], ['push', 'unsubscribe'], ['push', 'mute'], ['push', 'test'], ['monitoring-check'], ['stored-files', 'scan'], ['stored-files', 'delete']])
  assert.equal(guard.itRouteAllowed('POST', r), true, 'POST ' + r.join('/'));
t.pass('itRouteAllowed: workflow routes denied, console and own-account routes allowed, no wildcards');

assert.throws(() => guard.assertItAdminRoute(admin, 'GET', ['bootstrap']), e => e.status === 403 && e.message === 'Your account cannot use this part of the workspace.');
assert.throws(() => guard.assertItAdminRoute(admin, 'POST', ['inquiries', 'INQ-1', 'confirm-sent']), e => e.status === 403);
for (const who of [head, cryssa]) { guard.assertItAdminRoute(who, 'GET', ['bootstrap']); guard.assertItAdminRoute(who, 'POST', ['intake']); }
guard.assertItAdminRoute(admin, 'GET', ['it', 'overview']);
t.pass('assertItAdminRoute answers 403 for the Admin and leaves every other role alone');

// 2. Permissions
assert.equal(perm.canConfirmDelivery(admin), false); assert.equal(perm.canConfirmDelivery(head), true);
assert.equal(perm.canSeeAllInquiries(admin), false); assert.equal(perm.canImportInquiry(admin), false); assert.equal(perm.canReviewInbound(admin), false);
assert.equal(perm.canSeeItConsole(admin), true); assert.equal(perm.canSeeItConsole(head), false);
assert.equal(perm.canRunInboxCheck(admin), true); assert.equal(perm.canRunInboxCheck(cryssa), true); assert.equal(perm.canRunInboxCheck(t.user('division-head')), false);
t.pass('Admin loses inquiry, import, Requests and delivery rights; keeps inbox check and the console');

// 3. Uncertain delivery: Head confirms, Admin cannot, Head is notified in-app only
const inquiryId = (await t.db.all('SELECT id FROM inquiries ORDER BY id'))[0].id;
const r = await t.get(inquiryId), revision0 = r.revision;
r.status = 'Approved — email failed';
r.submissions = [{ version: 1, at: new Date().toISOString(), submittedBy: 'cryssa', fields: { ...r.fields }, email: { to: 'agent@client.test', subject: 'P', body: 'B' }, emailOverrides: [], generated: { pdf: 'files/x.pdf', filename: 'P' }, notes: '', warnings: [], decision: { action: 'approve', by: 'emerson', at: new Date().toISOString(), note: '', flags: [] } }];
await t.database.persist(r, revision0);
await t.db.run('INSERT INTO outbox (id,inquiry_id,version,kind,status,data) VALUES (?,?,?,?,?,?)', 'stuck-1', inquiryId, 1, 'proposal', 'sending', JSON.stringify({ sendingAt: new Date(Date.now() - 600000).toISOString(), mode: 'local-test' }));
await service.recoverStuckMail();
const after = await t.get(inquiryId);
assert.equal(after.mailUncertain, true);
const notices = (await t.db.all('SELECT data FROM notifications')).map(row => JSON.parse(row.data)).filter(n => n.title === 'Delivery unclear');
const activeHeads = t.users.filter(u => u.active && u.role === 'Head').map(u => u.id);
assert.ok(activeHeads.length >= 1);
assert.equal(notices.length, 1);
assert.deepEqual([...notices[0].recipientIds].sort(), [...activeHeads].sort());
assert.equal(notices[0].inquiryId, inquiryId); assert.equal(notices[0].message, 'Check the Sent folder, then confirm.');
assert.ok(!notices[0].recipientIds.includes('admin'));
assert.equal(push.pushTypeForTitle('Delivery unclear'), null);
// Phone alerts open the console screen they are about.
const { ALERT_TITLES } = await t.load('app-alerts');
assert.deepEqual(ALERT_TITLES.map(title => [title, push.alertUrl(title)]), [['App error', '/#it/errors'], ['Server error', '/#it/errors'], ['New problem report', '/#it/reports'], ['Error happened again', '/#it/errors'], ['Alerts paused', '/#it/errors']]);
await service.recoverStuckMail(); // already uncertain: no second notice
assert.equal((await t.db.all('SELECT data FROM notifications')).filter(row => JSON.parse(row.data).title === 'Delivery unclear').length, 1);
t.pass('recoverStuckMail notifies every active Head once ("Delivery unclear", linked to the inquiry); the Admin gets none; no phone push type');

const rev = after.revision, body = { revision: rev, reason: 'Seen in the Sent folder' };
// Role check runs before the proposal-email switch: even with proposal email off (default), Admin gets 403 and Head gets 409.
assert.equal(await t.status(service.confirmSent(inquiryId, admin, body)), 403);
assert.equal(await t.status(service.confirmNotSent(inquiryId, admin, body)), 403);
assert.equal(await t.status(service.confirmSent(inquiryId, head, body)), 409);
assert.equal(await t.status(service.confirmNotSent(inquiryId, head, body)), 409);
const prevEmail = process.env.RMC2_PROPOSAL_EMAIL;
process.env.RMC2_PROPOSAL_EMAIL = 'on';
try {
  assert.equal(await t.status(service.confirmSent(inquiryId, admin, body)), 403);
  assert.equal(await t.status(service.confirmNotSent(inquiryId, admin, body)), 403);
  assert.equal(await t.status(service.confirmSent(inquiryId, head, body)), 200);
} finally {
  if (prevEmail === undefined) delete process.env.RMC2_PROPOSAL_EMAIL;
  else process.env.RMC2_PROPOSAL_EMAIL = prevEmail;
}
t.pass('confirmSent / confirmNotSent: role check runs first (Admin gets 403 email-off or email-on); Head gets 409 email-off and 200 with RMC2_PROPOSAL_EMAIL=on');

// 4. A role change is honoured on the next request (the user is re-read from the database per request)
await t.db.run("UPDATE users SET data=? WHERE id='admin'", JSON.stringify({ ...admin, role: 'Head' }));
const reread = (await t.database.allUsers()).find(u => u.id === 'admin');
assert.equal(reread.role, 'Head');
guard.assertItAdminRoute(reread, 'GET', ['bootstrap']);
assert.equal(perm.canConfirmDelivery(reread), true);
await t.db.run("UPDATE users SET data=? WHERE id='admin'", JSON.stringify({ ...admin, role: 'Admin' }));
const back = (await t.database.allUsers()).find(u => u.id === 'admin');
assert.equal(back.role, 'Admin');
assert.throws(() => guard.assertItAdminRoute(back, 'GET', ['bootstrap']), e => e.status === 403);
t.pass('A role change Admin -> Head in the database is checked against the Head rules at once, and back');
// 5. The Admin is never a recipient of a workflow notice; only IT alerts reach it
{
  const alerts = await t.load('app-alerts');
  const service2 = service, forms = await t.load('forms');
  await service2.intakeFields(cryssa, { fields: { company: 'Notice Co', sector: 'Private', industry: 'Services', address: 'Antipolo City', branch: 'Antipolo', requestDate: '2026-11-05', agentName: 'A', agentPhone: '09175550001', contactName: 'C', contactEmail: 'c@example.com', contactPhone: '09175550002', contactPosition: 'Owner', addressee: 'X', addresseePosition: 'Y', agentEmail: 'agent@example.com' }, idempotencyKey: crypto.randomUUID() });
  await alerts.alertAdmins('App error', 'boom', '', Date.now());
  const rows = (await t.db.all('SELECT data FROM notifications')).map(r => JSON.parse(r.data));
  assert.ok(rows.length > 3);
  assert.ok(rows.filter(n => n.recipientIds.includes('admin')).every(n => alerts.isAlertTitle(n.title)), 'workflow notice reached the Admin');
  assert.ok(rows.some(n => n.title === 'App error' && n.recipientIds.includes('admin')), 'alerts still reach the Admin');
  assert.ok(rows.some(n => n.title === 'New inquiry' && !n.recipientIds.includes('admin')));
  t.pass('No workflow notice (seed, new inquiry, delivery) lists the Admin as a recipient; IT alerts still do');
}
// 6. Every password reset by the IT Admin notifies the active Heads, in-app only (PO decision 2026-11-29)
{
  const accounts = await t.load('accounts'), TITLE = 'Password reset by IT Admin';
  const count = async () => (await t.db.all('SELECT data FROM notifications')).map(r => JSON.parse(r.data)).filter(n => n.title === TITLE);
  const heads = (await t.database.allUsers()).filter(u => u.active && u.role === 'Head');
  assert.ok(heads.length >= 1);
  assert.equal((await count()).length, 0);
  assert.equal(await t.status(accounts.resetPassword(admin, { userId: head.id, currentPassword: t.PASSWORD })), 403);
  assert.equal(await t.status(accounts.resetPassword(admin, { userId: 'no-such-user', currentPassword: t.PASSWORD })), 404);
  assert.equal((await count()).length, 0, 'failed resets leave no notice');
  await accounts.resetPassword(admin, { userId: 'cryssa', currentPassword: t.PASSWORD });
  const found = await count();
  assert.equal(found.length, 1);
  assert.deepEqual([...found[0].recipientIds].sort(), heads.map(h => h.id).sort());
  assert.ok(!found[0].recipientIds.includes('admin'));
  assert.ok(found[0].message.startsWith(cryssa.name + "'s password was reset at "), found[0].message);
  assert.match(found[0].message, /at \d{2}:\d{2}\.$/);
  assert.equal(found[0].inquiryId, '');
  assert.equal(push.pushTypeForTitle(TITLE), null);
  await accounts.resetPassword(head, { userId: 'cryssa', currentPassword: t.PASSWORD });
  assert.equal((await count()).length, 1, 'a reset by the Head adds no notice');
  t.pass('Admin reset of an Employee notifies every active Head once (in-app, no push type); Head resets and failed resets add none');

  // The notice is part of the reset: if it cannot be written, nothing about the account changes. The Head can still reset.
  const state = async () => ({ ...await t.db.get("SELECT data,password FROM users WHERE id='judy'"), sessions: Number((await t.db.get("SELECT COUNT(*) AS n FROM sessions WHERE user_id='judy'")).n), events: Number((await t.db.get('SELECT COUNT(*) AS n FROM security_events')).n) });
  await t.session(t.user('judy'));
  await t.db.run("CREATE TRIGGER no_reset_notice BEFORE INSERT ON notifications WHEN NEW.data LIKE '%Password reset by IT Admin%' BEGIN SELECT RAISE(ABORT,'notice refused'); END");
  const before = await state();
  await assert.rejects(accounts.resetPassword(admin, { userId: 'judy', currentPassword: t.PASSWORD }), /notice refused/);
  assert.deepEqual(await state(), before, 'password, account, sessions and activity log unchanged');
  assert.ok((await accounts.resetPassword(head, { userId: 'judy', currentPassword: t.PASSWORD })).temporaryPassword);
  await t.db.run('DROP TRIGGER no_reset_notice');
  t.pass('If the Head notice cannot be written, the IT Admin reset fails and changes nothing; the Head can still reset');
}
console.log('Passed ' + t.checks.length + ' checks');
