// A password reset, a password or role change and a deactivation remove that account's phone-alert subscriptions together with
// its sessions. Local only: isolated SQLite under test-results/, no network, nothing is pushed.   node scripts/test-account-phones.mjs
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setup } from './feedback-harness.mjs';

const t = await setup('account-phones');
const [accounts, team] = await Promise.all(['accounts', 'division-team'].map(t.load));
const PW = t.PASSWORD, head = t.user('emerson'), admin = t.user('admin'), dh = t.user('division-head');

const subscribe = userId => t.db.run('INSERT INTO push_subscriptions(id,user_id,endpoint,p256dh,auth,label,created_at,last_used_at) VALUES (?,?,?,?,?,?,?,?)',
  randomUUID(), userId, 'https://push.example.test/' + randomUUID(), 'k'.repeat(30), 'a'.repeat(12), 'Phone', new Date().toISOString(), '');
const phones = async userId => Number((await t.db.get('SELECT COUNT(*) AS n FROM push_subscriptions WHERE user_id=?', userId)).n);
const fresh = async id => (await t.database.allUsers()).find(u => u.id === id);
const account = async (id, changes) => { const u = await fresh(id); return accounts.updateAccount(head, { id, active: u.active, role: u.role, canApprove: u.canApprove, currentPassword: PW, ...changes }); };
const bystander = 'zeo';
await subscribe(bystander);

for (const [who, label] of [[head, 'Head'], [admin, 'IT Admin']]) {
  await subscribe('cryssa'); await subscribe('cryssa');
  await accounts.resetPassword(who, { userId: 'cryssa', currentPassword: PW });
  assert.equal(await phones('cryssa'), 0, label);
}
t.pass('Password reset by the Head or the IT Admin removes every phone of that account');

await subscribe('soa');
await team.resetSoaPassword(dh, 'soa', { currentPassword: PW });
assert.equal(await phones('soa'), 0);
await subscribe('soa');
await team.deactivateSoa(dh, 'soa', { currentPassword: PW });
assert.equal(await phones('soa'), 0);
t.pass("A Division Head's reset and deactivation of an SOA remove the SOA's phones");

await subscribe('jefferson');
await accounts.updateOwnAccount(await fresh('jefferson'), { username: 'jefferson', currentPassword: PW });
assert.equal(await phones('jefferson'), 1, 'a username change keeps the phone');
await accounts.updateOwnAccount(await fresh('jefferson'), { username: 'jefferson', currentPassword: PW, password: 'a-brand-new-passphrase-42' });
assert.equal(await phones('jefferson'), 0);
t.pass('Changing your own password removes your phones; changing only the username does not');

await subscribe('judy');
await account('judy', { position: 'Franchising Coordinator' });
assert.equal(await phones('judy'), 1, 'a position change keeps the phone');
await account('judy', { role: 'Supervisor' });
assert.equal(await phones('judy'), 0);
await subscribe('judy');
await account('judy', { active: false });
assert.equal(await phones('judy'), 0);
t.pass('A role change or deactivation by the Head removes the phones; other edits keep them');

// Same transaction: a reset that rolls back keeps the phones.
await subscribe('cryssa');
await t.db.run("CREATE TRIGGER no_event BEFORE INSERT ON security_events BEGIN SELECT RAISE(ABORT,'refused'); END");
await assert.rejects(accounts.resetPassword(head, { userId: 'cryssa', currentPassword: PW }), /refused/);
assert.equal(await phones('cryssa'), 1);
assert.equal(await phones(bystander), 1, 'nobody else lost a phone');
t.pass('The removal is part of the same transaction; other accounts keep their phones');
console.log(t.checks.length + ' checks passed');
