// Forgot password by email (PO 2026-12-10): single-use 30-minute link, same answer for every address, limits, sessions revoked.
// Needs a server on an isolated QA data dir (never .data, never port 5173), started like this:
//   RMC2_DATA_DIR=$PWD/test-results/password-reset/qa-data RMC2_APP_URL=http://127.0.0.1:5190 RMC2_SEED_DEMO=1 \
//     node node_modules/next/dist/bin/next start -p 5190 -H 127.0.0.1
//   (RMC2_PROPOSAL_EMAIL must be unset: reset mail is not gated by it.)
//   Optional second server on the SAME data dir with RMC2_APP_URL unset, for the "no app address" check (port 5191):
//     RMC2_DATA_DIR=... RMC2_SEED_DEMO=1 node node_modules/next/dist/bin/next start -p 5191 -H 127.0.0.1
//   RMC2_DATA_DIR=$PWD/test-results/password-reset/qa-data RMC2_TEST_URL=http://127.0.0.1:5190 RMC2_TEST_URL_NO_APP_URL=http://127.0.0.1:5191 node scripts/test-password-reset.mjs
// Local mail mode: the server writes each message to <data dir>/local-mailbox/*.eml, which this test reads. All accounts are [TEST] fixtures.
import assert from 'node:assert/strict';
import { createHash, randomBytes, scryptSync } from 'node:crypto';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';

const base = process.env.RMC2_TEST_URL || '';
const dir = path.resolve(process.env.RMC2_DATA_DIR || '');
const appUrl = (process.env.RMC2_APP_URL || 'http://127.0.0.1:5190').replace(/\/$/, '');
if (!base || /:5173(\/|$)/.test(base)) throw new Error('Set RMC2_TEST_URL to the QA server (never port 5173).');
if (!process.env.RMC2_DATA_DIR || !dir.split(path.sep).includes('test-results') || /[\\/]\.data([\\/]|$)/.test(dir)) throw new Error('RMC2_DATA_DIR must be an isolated test-results folder.');
const { DatabaseSync } = await import('node:sqlite');
const db = new DatabaseSync(path.join(dir, 'rmc2.sqlite'));
db.exec('PRAGMA busy_timeout=5000');
const sha = text => createHash('sha256').update(text).digest('hex');
const OLD = 'Old-Fixture-Passw0rd!', NEW = 'Brand-New-Passw0rd!42';
const hash = password => { const salt = randomBytes(16).toString('hex'); return salt + ':' + scryptSync(password, salt, 64).toString('hex'); };
const run = Date.now().toString(36);
let ipCounter = 0;
const nextIp = () => '198.51.100.' + (++ipCounter);
const fixture = (name, active = true) => {
  const id = 'test-reset-' + run + '-' + name, email = id + '@example.test';
  db.prepare('INSERT INTO users(id,data,password) VALUES (?,?,?)').run(id, JSON.stringify({ id, name: '[TEST] Reset ' + name, email, username: id, role: 'Employee', position: '[TEST] fixture', active, canApprove: false }), hash(OLD));
  return { id, email };
};
const post = async (route, body, ip = nextIp(), cookie = '', origin = base) => {
  const response = await fetch(origin + '/api/operations/' + route, { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': ip, ...(cookie ? { cookie } : {}) }, body: JSON.stringify(body) });
  const text = await response.text();
  let json; try { json = JSON.parse(text); } catch { json = text; }
  return { status: response.status, json, text, headers: response.headers };
};
const requestReset = (email, ip) => post('password-reset/request', { email }, ip);
const complete = (token, password, ip) => post('password-reset/complete', { token, password }, ip);
const signIn = async (email, password) => { const r = await post('login', { email, password }); return { ...r, cookie: (r.headers.get('set-cookie') || '').split(';')[0] }; };
const sessionStatus = async cookie => (await fetch(base + '/api/operations/session', { headers: { cookie } })).status;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

const mailDir = path.join(dir, 'local-mailbox');
const mailsFor = email => {
  let names = []; try { names = readdirSync(mailDir).filter(n => n.endsWith('.eml')); } catch { /* none yet */ }
  return names.map(name => { const file = path.join(mailDir, name), raw = readFileSync(file, 'utf8'), to = /^To: (.+)$/m.exec(raw)?.[1]?.trim();
    const b64 = raw.split(/\r?\n\r?\n/)[2] || '', body = Buffer.from(b64.split(/\r?\n--/)[0].replace(/\s+/g, ''), 'base64').toString('utf8');
    return { to, body, at: statSync(file).mtimeMs, token: /[?&]reset=([A-Za-z0-9_-]+)/.exec(body)?.[1] || '' }; }).filter(m => m.to === email).sort((a, b) => a.at - b.at);
};
/** Mail goes out after the answer is sent, so wait for it; for "no mail" wait long enough that one would have arrived. */
const waitForMails = async (email, count) => { for (let i = 0; i < 60; i++) { if (mailsFor(email).length >= count) break; await sleep(100); } if (count === 0) await sleep(700); return mailsFor(email); };
const rowsFor = id => db.prepare('SELECT * FROM password_resets WHERE user_id=? ORDER BY created').all(id);
const EXPIRED = 'This link has expired or was already used.';
let passed = 0;
const check = async (name, fn) => { await fn(); passed++; console.log('PASS ' + name); };

await check('Unknown and known emails get the same answer', async () => {
  const known = fixture('same');
  const a = await requestReset(known.email), b = await requestReset('nobody-' + run + '@example.test'), c = await requestReset(known.email.toUpperCase());
  for (const r of [a, b, c]) assert.equal(r.status, 200);
  assert.deepEqual(a.json, { ok: true }); assert.equal(a.text, b.text); assert.equal(a.text, c.text);
  const mails = await waitForMails(known.email, 2);
  assert.equal(mails.length, 2, 'the known address got its mails (upper-case address matches too)');
  assert.equal((await waitForMails('nobody-' + run + '@example.test', 0)).length, 0, 'the unknown address got nothing');
  const rows = rowsFor(known.id), [row] = rows, mail = mails[0];
  assert.ok(mail.token.length >= 43, 'token is at least 32 random bytes in base64url');
  assert.ok(mail.body.includes(appUrl + '/?reset=' + mail.token), 'link is built from RMC2_APP_URL');
  assert.equal(rows.length, 2); for (const r of rows) assert.ok(mails.some(m => sha(m.token) === r.token_hash), 'the stored value is the hash of the mailed token');
  assert.ok(!JSON.stringify(rowsFor(known.id)).includes(mail.token), 'the token itself is never stored');
  const minutes = (Date.parse(row.expires) - Date.parse(row.created)) / 60000;
  assert.ok(Math.abs(minutes - 30) < 0.1, 'expires 30 minutes after creation');
});

await check('Host header cannot poison the link', async () => {
  const known = fixture('host'), url = new URL(base);
  await new Promise((resolve, reject) => { const body = JSON.stringify({ email: known.email });
    const req = http.request({ host: url.hostname, port: url.port, path: '/api/operations/password-reset/request', method: 'POST', headers: { host: 'evil.example', 'content-type': 'application/json', 'x-forwarded-host': 'evil.example', 'x-forwarded-for': nextIp(), 'content-length': Buffer.byteLength(body) } }, res => { res.resume(); res.on('end', resolve); });
    req.on('error', reject); req.end(body); });
  const [mail] = await waitForMails(known.email, 1);
  assert.ok(mail.body.includes(appUrl + '/?reset='), 'link still uses RMC2_APP_URL'); assert.ok(!mail.body.includes('evil.example'));
});

await check('Link works once', async () => {
  const user = fixture('once');
  await requestReset(user.email);
  const [mail] = await waitForMails(user.email, 1);
  const weak = await complete(mail.token, 'short');
  assert.equal(weak.status, 400); assert.match(weak.text, /Use at least 14 characters\./);
  assert.equal((await complete('x'.repeat(43), NEW)).status, 400);
  assert.equal((await complete('x'.repeat(43), NEW)).json.error, EXPIRED);
  const ok = await complete(mail.token, NEW);
  assert.equal(ok.status, 200); assert.deepEqual(ok.json, { ok: true });
  assert.equal(ok.headers.get('set-cookie'), null, 'completing a reset does not sign anyone in');
  const again = await complete(mail.token, NEW + 'x');
  assert.equal(again.status, 400); assert.equal(again.json.error, EXPIRED);
  assert.equal((await signIn(user.email, OLD)).status, 401, 'the old password stops working');
  assert.equal((await signIn(user.email, NEW)).status, 200, 'the new password signs in');
  const audit = db.prepare('SELECT action FROM security_events WHERE actor_id=?').all(user.id).map(r => r.action);
  assert.ok(audit.includes('Reset own password by email link'), 'audited'); assert.ok(!audit.some(a => a.includes(mail.token)));
});

await check('Completing one link retires the other unused links', async () => {
  const user = fixture('two');
  await requestReset(user.email); await requestReset(user.email);
  const mails = await waitForMails(user.email, 2);
  assert.equal((await complete(mails[1].token, NEW)).status, 200);
  assert.equal((await complete(mails[0].token, NEW + 'y')).json.error, EXPIRED);
  assert.equal(rowsFor(user.id).filter(r => !r.used_at).length, 0);
});

await check('Link expires after 30 minutes', async () => {
  const user = fixture('expiry');
  await requestReset(user.email);
  const [mail] = await waitForMails(user.email, 1);
  // Clock fixture: age the stored row instead of waiting. 29 minutes left still works for another link; 1 second past does not.
  const past = new Date(Date.now() - 1000).toISOString(), created = new Date(Date.now() - 30 * 60000 - 1000).toISOString();
  db.prepare('UPDATE password_resets SET created=?,expires=? WHERE user_id=?').run(created, past, user.id);
  const late = await complete(mail.token, NEW);
  assert.equal(late.status, 400); assert.equal(late.json.error, EXPIRED);
  assert.equal((await signIn(user.email, OLD)).status, 200, 'the password was not changed');
});

await check('Old sessions are signed out', async () => {
  const user = fixture('sessions');
  const first = await signIn(user.email, OLD), second = await signIn(user.email, OLD);
  assert.equal(first.status, 200); assert.equal(await sessionStatus(first.cookie), 200); assert.equal(await sessionStatus(second.cookie), 200);
  await requestReset(user.email);
  const [mail] = await waitForMails(user.email, 1);
  assert.equal((await complete(mail.token, NEW)).status, 200);
  assert.equal(await sessionStatus(first.cookie), 401); assert.equal(await sessionStatus(second.cookie), 401);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sessions WHERE user_id=?').get(user.id).n, 0);
});

await check('Temporary-password flag is cleared by a reset', async () => {
  const user = fixture('temp');
  const record = JSON.parse(db.prepare('SELECT data FROM users WHERE id=?').get(user.id).data); record.mustChangePassword = true;
  db.prepare('UPDATE users SET data=? WHERE id=?').run(JSON.stringify(record), user.id);
  await requestReset(user.email);
  const [mail] = await waitForMails(user.email, 1);
  assert.equal((await complete(mail.token, NEW)).status, 200);
  assert.equal(JSON.parse(db.prepare('SELECT data FROM users WHERE id=?').get(user.id).data).mustChangePassword, false);
});

await check('Fourth request in an hour is not sent', async () => {
  const user = fixture('limit');
  for (let i = 0; i < 3; i++) assert.equal((await requestReset(user.email)).status, 200);
  assert.equal((await waitForMails(user.email, 3)).length, 3);
  const fourth = await requestReset(user.email);
  assert.equal(fourth.status, 200); assert.deepEqual(fourth.json, { ok: true });
  assert.equal((await waitForMails(user.email, 0)).length, 3, 'no fourth mail');
  assert.equal(rowsFor(user.id).length, 3, 'no fourth row');
});

await check('Eleventh request from one address in an hour is not sent', async () => {
  const ip = '203.0.113.' + (Math.floor(Math.random() * 200) + 20), users = Array.from({ length: 11 }, (_, i) => fixture('ip' + i));
  for (const u of users) assert.equal((await requestReset(u.email, ip)).status, 200);
  // The work runs after each answer, so which of the 11 is the one left out is not fixed; exactly one is.
  await sleep(2500);
  const counts = users.map(u => mailsFor(u.email).length);
  assert.equal(counts.reduce((a, b) => a + b, 0), 10, 'ten mails, no more: ' + counts);
  assert.equal(users.reduce((n, u) => n + rowsFor(u.id).length, 0), 10);
});

await check('Deactivated account gets no mail', async () => {
  const user = fixture('off', false);
  const r = await requestReset(user.email), unknown = await requestReset('ghost-' + run + '@example.test');
  assert.equal(r.status, 200); assert.equal(r.text, unknown.text);
  assert.equal((await waitForMails(user.email, 0)).length, 0); assert.equal(rowsFor(user.id).length, 0);
});

await check('A link made before deactivation cannot reset the password', async () => {
  const user = fixture('late');
  await requestReset(user.email);
  const [mail] = await waitForMails(user.email, 1);
  const record = JSON.parse(db.prepare('SELECT data FROM users WHERE id=?').get(user.id).data); record.active = false;
  db.prepare('UPDATE users SET data=? WHERE id=?').run(JSON.stringify(record), user.id);
  assert.equal((await complete(mail.token, NEW)).json.error, EXPIRED);
});

await check('Bad input is refused without echoing the address', async () => {
  const r = await post('password-reset/request', { email: 'not-an-address' });
  assert.equal(r.status, 400); assert.ok(!r.text.includes('not-an-address'));
  assert.equal((await post('password-reset/request', {})).status, 400);
  assert.equal((await post('password-reset/complete', { token: 'abc' })).status, 400);
});

await check('Two simultaneous uses of one link: exactly one wins', async () => {
  const user = fixture('race');
  await requestReset(user.email);
  const [mail] = await waitForMails(user.email, 1);
  const results = await Promise.all([complete(mail.token, NEW), complete(mail.token, NEW + 'z')]);
  assert.deepEqual(results.map(r => r.status).sort(), [200, 400]);
  assert.equal(results.find(r => r.status === 400).json.error, EXPIRED);
});

await check('A locked-out account can sign in right after a reset', async () => {
  const user = fixture('locked');
  for (let i = 0; i < 8; i++) assert.equal((await signIn(user.email, 'wrong-' + i)).status, 401);
  assert.equal((await signIn(user.email, OLD)).status, 429, 'locked, even with the right password');
  await requestReset(user.email);
  const [mail] = await waitForMails(user.email, 1);
  assert.equal((await complete(mail.token, NEW)).status, 200);
  assert.equal((await signIn(user.email, NEW)).status, 200);
});

await check('Reset mail is sent while the proposal-email switch is off', async () => {
  const user = fixture('switch');
  const { cookie } = await signIn(user.email, OLD);
  const view = await (await fetch(base + '/api/operations/workspace', { headers: { cookie } })).json();
  assert.equal(view.mail?.proposalEmail, false, 'the QA server runs with RMC2_PROPOSAL_EMAIL unset');
  await requestReset(user.email);
  assert.equal((await waitForMails(user.email, 1)).length, 1);
});

const noApp = process.env.RMC2_TEST_URL_NO_APP_URL;
if (noApp) await check('Without RMC2_APP_URL: same answer, no row, no mail, a health event', async () => {
  const user = fixture('noapp'), before = new Date().toISOString();
  const r = await post('password-reset/request', { email: user.email }, nextIp(), '', noApp), ghost = await post('password-reset/request', { email: 'ghost-' + run + '@example.test' }, nextIp(), '', noApp);
  assert.equal(r.status, 200); assert.equal(r.text, ghost.text);
  let event; for (let i = 0; i < 40 && !event; i++) { event = db.prepare("SELECT * FROM health_events WHERE code='reset-app-url-missing' AND ref=? AND at>=?").get(user.id, before); if (!event) await sleep(100); }
  assert.ok(event, 'health event logged'); assert.equal(event.ok, 0);
  assert.equal(rowsFor(user.id).length, 0); assert.equal((await waitForMails(user.email, 0)).length, 0);
}); else console.log('SKIP no-app-url check (set RMC2_TEST_URL_NO_APP_URL to a second server without RMC2_APP_URL)');

console.log(`\n${passed} password-reset checks passed`);
db.close();
