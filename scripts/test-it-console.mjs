// IT console task 4: the it/* data views. Local only: isolated SQLite under test-results/, no network, no mailbox.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { register } from 'tsx/esm/api';
import { setup } from './feedback-harness.mjs';

const t = await setup('it-console');
const [con, health] = await Promise.all(['it-console', 'health-log'].map(t.load));
const admin = t.user('admin'), cryssa = t.user('cryssa'), head = t.user('emerson');
const NOW = Date.parse('2026-11-29T03:20:00Z'); // 11:20 in Manila
const iso = (offsetMin) => new Date(NOW + offsetMin * 60000).toISOString();
const at = (z) => new Date(z).toISOString();
const log = (e) => health.logHealth(e);
const none24 = Array(24).fill('none');
// The harness has no inbound mailbox, so most checks pass inboxConnected: true; section 4d checks the not-set-up case.
// Every overview answer: each row has its plain and technical name and a plain sentence of at most 70 characters; every
// attention item has a title, a sentence, one action and the details block for the developer.
const NAMES = { inbox: ['Receiving forms', 'inbox check'], database: ['Saving data', 'database'], storage: ['Storing files', 'file storage'], pdf: ['Making PDFs', 'PDF converter'], email: ['Sending emails', 'outgoing email'], push: ['Phone alerts', 'push notifications'] };
const PILLS = ['Working', 'Some failed', 'Some waiting', 'Unclear', 'Not working', 'Not set up', 'Off', 'No activity', 'Waiting for the first check', 'Not checked lately'];
function shape(view) {
  for (const s of view.services) {
    assert.deepEqual([s.name, s.tech], NAMES[s.service], s.service);
    assert.ok(s.say && s.say.length <= 70, s.service + ' says ' + JSON.stringify(s.say) + ' (' + s.say.length + ')');
    assert.ok(PILLS.includes(s.now), s.service + ': ' + s.now);
    assert.equal(s.detail, undefined); assert.equal(s.action, undefined);
  }
  for (const a of view.attention) {
    assert.ok(a.title && a.say && a.action?.label && (a.action.run || a.action.screen), JSON.stringify(a));
    assert.ok(a.details?.what && a.details.version, JSON.stringify(a.details));
  }
  // The verdict counts what Needs your attention lists, so it never says everything works next to an item.
  assert.equal(view.verdict.attention, view.attention.length);
  return view;
}
const ov = async (opts = {}) => shape(await con.itOverview(admin, NOW, { inboxConnected: true, ...opts }));
const zero24 = Array.from({ length: 24 }, () => ({ ok: 0, failed: 0 }));

// 1. Fresh database
let o = await ov();
assert.deepEqual(o.services.map(s => s.service), ['inbox', 'database', 'storage', 'pdf', 'email', 'push']);
for (const s of o.services) assert.deepEqual(s.cells, none24, s.service);
assert.equal(o.verdict.problems, 0); assert.equal(o.errors.total, 0); assert.deepEqual(o.attention, []);
assert.equal(o.verdict.checked, false, 'nothing checked: no "All working"');
assert.deepEqual(o.services.map(s => s.now), ['No activity', 'Waiting for the first check', 'Waiting for the first check', 'No activity', 'No activity', 'No activity'], 'idle is not unchecked');
assert.deepEqual(o.services.filter(s => s.service === 'email' || s.service === 'push').map(s => s.say), ['No email sent in the last 24 hours.', 'No phone alert sent in the last 24 hours.']);
assert.equal(o.errors.perHour.length, 24); assert.equal(o.errors.spike, undefined);
for (const s of o.services) assert.deepEqual(s.counts, zero24, s.service);
t.pass('fresh database: 24 empty cells per service, no problems, no errors, no attention');

// 2. stripCells
const H = Math.floor(NOW / 3600000) * 3600000;
const cells = con.stripCells([
  { at: new Date(H - 23 * 3600000 + 60000).toISOString(), ok: true },
  { at: new Date(H - 10 * 3600000 + 60000).toISOString(), ok: false },
  { at: new Date(H + 60000).toISOString(), ok: true }, { at: new Date(H + 120000).toISOString(), ok: false },
  { at: new Date(H - 24 * 3600000 - 1000).toISOString(), ok: false }, // before the window
], NOW);
assert.equal(cells.length, 24);
assert.deepEqual([cells[0], cells[13], cells[23]], ['ok', 'bad', 'warn']);
assert.equal(cells.filter(c => c === 'none').length, 21);
t.pass('stripCells: ok / bad / warn in their hours, none elsewhere');
const counted = con.stripCounts([{ at: new Date(H + 60000).toISOString(), ok: true }, { at: new Date(H + 120000).toISOString(), ok: false }, { at: new Date(H + 180000).toISOString(), ok: true }], NOW);
assert.equal(counted.length, 24); assert.deepEqual(counted[23], { ok: 2, failed: 1 }); assert.deepEqual(counted[0], { ok: 0, failed: 0 });
t.pass('stripCounts: ok and failed rows per hour, in the same hours as the cells');

// 3. Inbox: app in use (2 database samples) and no ok inbox row in that hour
await log({ service: 'database', ok: true, ms: 3, at: iso(-190) }); await log({ service: 'database', ok: true, ms: 3, at: iso(-185) });
o = await ov();
const inbox = o.services.find(s => s.service === 'inbox');
assert.equal(inbox.cells[Math.floor((Date.parse(iso(-190)) - (H - 23 * 3600000)) / 3600000)], 'bad');
assert.ok(o.verdict.problems >= 1 || inbox.state !== 'ok');
await log({ service: 'inbox', ok: true, ms: 40, at: iso(-186) });
o = await ov();
assert.notEqual(o.services.find(s => s.service === 'inbox').cells[Math.floor((Date.parse(iso(-190)) - (H - 23 * 3600000)) / 3600000)], 'bad');
t.pass('inbox cell is bad with 2 database samples and no ok inbox row, and clears once one ok row exists');

// 4. Email waiting 25 minutes
const inquiries = await t.database.inquiries();
const inq = inquiries[0].id;
await t.db.run('INSERT INTO outbox (id,inquiry_id,version,kind,status,data) VALUES (?,?,?,?,?,?)', 'ob-wait', inq, 99, 'proposal', 'ready',
  JSON.stringify({ id: 'ob-wait', createdAt: iso(-25), email: { to: 'agent@client.test', subject: 'Proposal — Secret Client Corp', body: 'Dear Agent' }, filename: 'x.pdf', error: '' }));
o = await ov();
const email = o.services.find(s => s.service === 'email');
assert.equal(email.state, 'warn'); assert.equal(email.now, 'Some waiting'); assert.match(email.say, /^1 waiting over 15 min, the oldest since \d\d:\d\d\.$/);
assert.ok(o.attention.some(a => a.action.screen === 'emails' && a.action.label === 'View emails' && a.title === '1 email waiting to be sent'));
assert.equal(o.today.emailsWaiting, 1);
assert.ok(o.verdict.problems >= 1 && o.verdict.first);
t.pass('an outbox row waiting 25 minutes: email warn and an attention item for the Emails screen');
// failed in the last 24h with no later success: bad; a later sent mail for the same inquiry clears it
await t.db.run('UPDATE outbox SET status=?,data=? WHERE id=?', 'failed', JSON.stringify({ id: 'ob-wait', createdAt: iso(-60), email: { to: 'a@b.test', subject: 's', body: 'b' }, error: 'Mailbox full' }), 'ob-wait');
assert.equal((await ov()).services.find(s => s.service === 'email').state, 'bad');
await t.db.run('INSERT INTO outbox (id,inquiry_id,version,kind,status,data) VALUES (?,?,?,?,?,?)', 'ob-sent', inq, 100, 'proposal', 'sent', JSON.stringify({ id: 'ob-sent', createdAt: iso(-10), email: { to: 'a@b.test', subject: 's', body: 'b' }, error: '' }));
await log({ service: 'email', ok: true, ms: 800, ref: 'ob-sent', at: iso(-9) });
assert.notEqual((await ov()).services.find(s => s.service === 'email').state, 'bad');
t.pass('a failed email is bad until a later send for the same inquiry succeeds');

// 4b. Unclear delivery makes email at least warn (attention item stays)
await t.db.run('INSERT INTO outbox (id,inquiry_id,version,kind,status,data) VALUES (?,?,?,?,?,?)', 'ob-unclear', inq, 101, 'proposal', 'uncertain', JSON.stringify({ id: 'ob-unclear', createdAt: iso(-5), error: '' }));
o = await ov();
assert.notEqual(o.services.find(s => s.service === 'email').state, 'ok'); assert.equal(o.services.find(s => s.service === 'email').state, 'warn');
assert.ok(o.attention.some(a => a.action.screen === 'emails' && a.title === '1 email may not have arrived'));
assert.equal(o.services.find(s => s.service === 'email').now, 'Unclear');
t.pass('an unclear outbox row makes the email row warn and keeps its attention item');

// 4c. Inbox Missed: app in use in the last 30 minutes, no ok inbox row in that time. "In use" needs a sample at least 2 minutes
// old, so the first visit after idle time (whose own check is still running) is not called missed.
await log({ service: 'database', ok: true, ms: 2, at: iso(-1) });
assert.notEqual((await ov()).services.find(s => s.service === 'inbox').state, 'bad', 'only a 1-minute-old sample');
t.pass('a database sample under 2 minutes old does not count as "in use" for the Missed rule');
await log({ service: 'database', ok: true, ms: 2, at: iso(-10) });
let ib0 = (await ov()).services.find(s => s.service === 'inbox');
assert.equal(ib0.state, 'bad'); assert.equal(ib0.now, 'Not working');
assert.ok((await ov()).attention.some(a => a.action.run === 'inbox' && a.action.label === 'Try again'));
await log({ service: 'inbox', ok: true, ms: 30, at: iso(-5) });
ib0 = (await ov()).services.find(s => s.service === 'inbox');
assert.equal(ib0.state, 'ok');
t.pass('inbox is Missed (bad) when the app was in use for 30 minutes without an ok check, and ok after one');

// 4d. Short copy, and an inbox that is not set up (no inbound mailbox configured)
await t.db.run('DELETE FROM health_events WHERE service=? AND at=?', 'inbox', iso(-5));
o = await ov();
const missedRow = o.services.find(s => s.service === 'inbox');
assert.equal(missedRow.now, 'Not working'); assert.equal(missedRow.say, 'No inbox check has worked since 08:14.');
assert.equal(o.verdict.first, "new forms aren't coming in", o.verdict.first);
for (const s of o.services) assert.equal(s.counts.length, 24);
const missed = o.attention.find(a => a.action.run === 'inbox');
assert.equal(missed.title, "New franchise forms aren't coming in");
assert.equal(missed.say, "The inbox hasn't been checked since 08:14, so forms sent after that aren't in the app yet.");
assert.deepEqual([missed.details.service, missed.details.code, missed.details.version], ['Inbox check', 'missed', 'local']);
const before = o.verdict.problems;
o = await ov({ inboxConnected: false });
const notSet = o.services.find(s => s.service === 'inbox');
assert.equal(notSet.state, 'unknown'); assert.equal(notSet.now, 'Off'); assert.deepEqual(notSet.cells, none24); assert.equal(notSet.say, 'Reading forms from the inbox is turned off.'); // inbox import is off by default since 2026-12-10
assert.equal(o.verdict.problems, before - 1); assert.ok(!o.attention.some(a => a.action.run === 'inbox'));
assert.equal((await con.itOverview(admin, NOW)).services.find(s => s.service === 'inbox').now, 'Off', 'default: reading the inbox is off (RMC2_INBOX_IMPORT is not on)');
// Import switched on (RMC2_INBOX_IMPORT=on) but no mailbox set up: that is "Not set up", still grey and not a problem (the off case above says "Off").
process.env.RMC2_INBOX_IMPORT = 'on';
try {
  const wanted = await ov({ inboxConnected: false }), row = wanted.services.find(s => s.service === 'inbox');
  assert.deepEqual([row.state, row.now, row.say, row.cells], ['unknown', 'Not set up', 'No inbox is connected to the app yet.', none24]);
  assert.equal(wanted.verdict.problems, before - 1, 'not a problem'); assert.ok(!wanted.attention.some(a => a.action.run === 'inbox'));
} finally { delete process.env.RMC2_INBOX_IMPORT; }
assert.equal((await con.itOverview(admin, NOW)).services.find(s => s.service === 'inbox').now, 'Off', 'and off again once the switch is removed');
await log({ service: 'inbox', ok: true, ms: 30, at: iso(-5) });
t.pass('rows say what they mean in plain words, the verdict reads "new forms aren\'t coming in", and an inbox that is not set up is grey and not a problem');

// 5. Errors per hour, kinds, spike label
const mk = (id, message, status = 'new') => t.db.run('INSERT INTO problem_reports(id,at,user_id,status,data) VALUES (?,?,?,?,?)', id, iso(-200), 'cryssa', status,
  JSON.stringify({ kind: 'error', source: 'error', description: message, page: 'Dashboard', role: 'Employee', version: 'local', browser: 'x', count: 1, lastAt: iso(-200), userIds: ['cryssa'] }));
await mk('err-aaa', 'TypeError: a is undefined'); await mk('err-bbb', 'RangeError: b'); await mk('err-ccc', 'Error: c', 'fixed');
const tmpl = (await t.database.catalog()).find(x => x.active) || (await t.database.catalog())[0];
for (let i = 0; i < 4; i++) await log({ service: 'error', ok: false, ref: 'err-aaa', at: at('2026-11-29T02:0' + (i + 1) + ':00Z') }); // 10:0x Manila
for (let i = 0; i < 2; i++) await log({ service: 'error', ok: false, ref: 'err-bbb', at: at('2026-11-28T08:0' + i + ':00Z') }); // 16:00 yesterday Manila
await log({ service: 'error', ok: false, ref: 'err-ccc', at: at('2026-11-29T01:10:00Z') }); // 09:10 Manila
await log({ service: 'config', ok: true, ref: tmpl.id, at: at('2026-11-29T02:38:00Z') }); // 10:38 Manila
o = await ov();
assert.equal(o.errors.total, 7); assert.equal(o.errors.perHour.reduce((a, b) => a + b, 0), 7);
assert.deepEqual(o.errors.kinds.map(k => k.count), [4, 2, 1]);
assert.equal(o.errors.kinds[0].id, 'err-aaa'); assert.equal(o.errors.kinds[0].message, 'TypeError: a is undefined');
assert.ok(o.errors.spike, 'spike'); assert.equal(o.errors.spike.label, `The spike at 10:00 started right after the template "${tmpl.name}" was published at 10:38.`);
assert.equal(o.errors.problems, 3, 'three different errors');
const jumped = o.attention.find(a => a.title === 'Errors jumped');
assert.deepEqual([jumped.action.label, jumped.action.screen, jumped.action.ref, jumped.details.errorId, jumped.details.page, jumped.details.service], ['Open problem', 'errors', 'err-aaa', 'err-aaa', 'Dashboard', 'App errors']);
assert.equal(o.latestErrors.length, 3); assert.ok(o.attention.length >= 1 && o.attention.length <= 5);
t.pass('errors: per-hour sums to 7, kinds 4/2/1, the spike names the template published at 10:38');

// 7. Today counters (Manila day starts 16:00Z the day before)
await log({ service: 'signin', ok: true, ref: 'cryssa', at: iso(-30) }); await log({ service: 'signin', ok: true, ref: 'cryssa', at: iso(-20) });
await log({ service: 'signin', ok: false, ref: 'cryssa', code: 'wrong-password', at: iso(-15) });
await log({ service: 'signin', ok: false, ref: null, code: 'locked', at: iso(-14) });
await log({ service: 'signin', ok: true, ref: 'emerson', at: '2026-11-28T15:00:00Z' }); // before Manila midnight
await log({ service: 'pdf', ok: true, at: iso(-12) }); await log({ service: 'pdf', ok: false, code: 'http-500', at: iso(-11) });
o = await ov();
assert.equal(o.today.signedIn, 1); assert.equal(o.today.wrongPasswords, 1); assert.equal(o.today.lockedNow, 0); assert.equal(o.today.emailsWaiting, 0);
assert.equal(o.services.find(s => s.service === 'pdf').say, '1 made today, 1 failed since 11:09.');
assert.deepEqual([o.services.find(s => s.service === 'pdf').state, o.services.find(s => s.service === 'pdf').now], ['warn', 'Some failed'], 'one failure is amber, not red');
assert.equal(o.today.pdfsMade, 1); assert.equal(o.today.pdfsFailed, 1); assert.equal(o.today.emailsSent, 1);
t.pass('today counters start at midnight Manila');

// 8. Privacy
const names = inquiries.map(i => i.fields.company).filter(Boolean);
assert.ok(names.length);
for (const view of [o, await con.itEmails(admin, NOW), await con.itInbox(admin, NOW), await con.itSignins(admin, NOW), await con.itSessions(admin, NOW), await con.itActivity(admin, NOW)]) {
  const text = JSON.stringify(view);
  assert.ok(!text.includes('@'), 'no @');
  for (const n of names) assert.ok(!text.includes(n), n);
  assert.ok(!text.includes('Secret Client Corp') && !text.includes('Dear Agent'));
}
const emails = await con.itEmails(admin, NOW);
assert.deepEqual(emails.rows.map(r => r.id).sort(), ['ob-sent', 'ob-unclear', 'ob-wait']);
assert.equal(emails.rows.find(r => r.id === 'ob-wait').status, 'failed'); assert.equal(emails.rows.find(r => r.id === 'ob-wait').reference, inq);
assert.equal(emails.rows.find(r => r.id === 'ob-sent').status, 'sent');
assert.equal(emails.counts.sent, 1); assert.equal(emails.counts.failed, 1); assert.equal(emails.counts.unclear, 1);
t.pass('no response holds an @, a client name, or email text; emails list status and inquiry reference only');

// 9. Signins, sessions, activity, inbox, search
const si = await con.itSignins(admin, NOW);
assert.equal(si.perHour.length, 24);
assert.ok(si.failures.some(f => f.id === 'cryssa' && f.count === 1 && f.name === cryssa.name));
assert.ok(si.failures.some(f => f.id === '' && f.name === 'Unknown account'));
await t.db.run('INSERT INTO auth_attempts(key,failures,window_start,blocked_until) VALUES (?,?,?,?)', 'login-user:cryssa', 9, NOW - 1000, NOW + 600000);
assert.deepEqual((await con.itSignins(admin, NOW)).locked.map(l => l.id), ['cryssa']);
await t.session(cryssa);
const ss = await con.itSessions(admin, Date.now());
assert.ok(ss.rows.some(r => r.id === 'cryssa' && r.sessions >= 1 && r.role === 'Employee'));
assert.ok(!JSON.stringify(ss).includes('tok-'));
await t.db.run('INSERT INTO security_events(id,at,actor_id,action) VALUES (?,?,?,?)', 'se1', iso(-5), 'admin', 'Unlocked sign-in for cryssa');
const act = await con.itActivity(admin, NOW);
assert.equal(act.rows[0].action, 'Unlocked sign-in for cryssa'); assert.equal(act.rows[0].actorId, 'admin');
const first = person => person.name.split(' ')[0];
assert.equal(act.rows[0].text, `You unlocked ${first(cryssa)}.`);
const ib = await con.itInbox(admin, NOW);
assert.equal(ib.perHour.length, 24); assert.ok(ib.lastOk); assert.equal(ib.addedPerDay.length, 7);
const found = await con.itSearch(admin, 'err-aa'); assert.deepEqual(found.results.map(r => [r.screen, r.ref]), [['errors', 'err-aaa']]);
assert.ok((await con.itSearch(admin, cryssa.name.split(' ')[0])).results.some(r => r.screen === 'accounts' && r.ref === 'cryssa'));
assert.ok((await con.itSearch(admin, 'ob-wa')).results.some(r => r.screen === 'emails' && r.ref === 'ob-wait'));
assert.deepEqual((await con.itSearch(admin, 'x')).results, []);
assert.ok((await con.itSearch(admin, '%')).results.length <= 10);
t.pass('sign-ins, sessions (no tokens), activity, inbox and search answer');

// 9b. Review round 1: free text, malformed rows, unknown statuses, totals vs rows shown
const nasty = `Cannot read 'Acme Corp' of "Juan Dela Cruz" 09171234567 mail juan@acme.test\nstack line two`;
await mk('err-nasty', nasty);
await t.db.run('INSERT INTO problem_reports(id,at,user_id,status,data) VALUES (?,?,?,?,?)', 'err-broken', iso(-1), 'cryssa', 'new', '{not json');
await log({ service: 'error', ok: false, ref: 'err-nasty', at: iso(-3) });
await t.db.run('INSERT INTO outbox (id,inquiry_id,version,kind,status,data) VALUES (?,?,?,?,?,?)', 'ob-odd', inq, 150, 'proposal', 'cancelled', JSON.stringify({ createdAt: iso(-2) }));
// Review 2026-11-30: a page with a query string and a fragment, and a message naming a client, reach the copied details clean.
await t.db.run('INSERT INTO problem_reports(id,at,user_id,status,data) VALUES (?,?,?,?,?)', 'err-paged', iso(-2), 'cryssa', 'new',
  JSON.stringify({ kind: 'error', source: 'error', description: 'Lookup failed for "Acme Corp" by \'Juan Dela Cruz\'', page: 'Client list?company=Acme Corp&agent=juan@acme.test#Juan Dela Cruz', role: 'Employee', version: 'local', browser: 'x', count: 5, lastAt: iso(-1), userIds: ['cryssa'] }));
for (let i = 0; i < 5; i++) await log({ service: 'error', ok: false, ref: 'err-paged', at: iso(-2) });
const paged = await ov();
assert.equal(paged.latestErrors[0].id, 'err-paged'); assert.equal(paged.latestErrors[0].page, 'Client list');
for (const item of paged.attention.filter(a => a.details.errorId === 'err-paged')) assert.deepEqual([item.details.page, item.details.what], ['Client list', 'Lookup failed for "…" by \'…\''], item.title);
const pagedItem = paged.attention.find(a => a.details.errorId === 'err-paged' && / not looked at yet$/.test(a.title));
assert.ok(pagedItem, 'the newest new error is in Needs your attention');
assert.deepEqual([pagedItem.details.page, pagedItem.details.what, pagedItem.say], ['Client list', 'Lookup failed for "…" by \'…\'', 'The newest: Lookup failed for "…" by \'…\'']);
assert.equal(con.cleanPage('Client list?company=Acme Corp#Juan'), 'Client list');
assert.equal(con.cleanPage('Inquiry 20261129123456 · "Acme Corp"'), 'Inquiry # · "…"');
const texts = JSON.stringify([await ov(), await con.itSearch(admin, 'err-n'), await con.itSearch(admin, 'err-broken')]);
for (const bad of ['Acme Corp', 'Juan Dela Cruz', '09171234567', 'juan@', 'acme.test', 'stack line two']) assert.ok(!texts.includes(bad), bad);
assert.ok((await ov()).errors.kinds.some(k => k.message === 'Cannot read \'…\' of "…" # mail [email]'), 'quotes, digits and address replaced; first line only');
assert.ok(!(await con.itEmails(admin, NOW)).rows.some(r => r.id === 'ob-odd'), 'unknown status skipped');
for (let i = 0; i < 230; i++) await t.db.run('INSERT INTO outbox (id,inquiry_id,version,kind,status,data) VALUES (?,?,?,?,?,?)', 'bulk-' + i, inq, 1000 + i, 'proposal', 'sent', JSON.stringify({ createdAt: iso(-100 - i) }));
const big = await con.itEmails(admin, NOW);
assert.equal(big.rows.length, 200);
assert.equal(Object.values(big.counts).reduce((a, b) => a + b, 0), 200, 'counts sum to the rows shown');
t.pass('free text is hardened, malformed reports do not break views, unknown outbox statuses are skipped, email totals match the 200 rows shown');

// 10. Bootstrap: only alert titles reach the Admin
const notice = (id, title, recipientIds) => t.db.run('INSERT INTO notifications(id,data) VALUES (?,?)', id, JSON.stringify({ id, inquiryId: '', title, message: 'm', at: iso(-1), recipientIds, readBy: [] }));
await notice('n1', 'App error', ['admin']); await notice('n2', 'Proposal approved', ['admin', 'emerson']); await notice('n3', 'Server error', ['emerson']);
// An alert saved before 2026-11-30 quotes what was typed; none of it may reach the Admin's browser.
await t.db.run('INSERT INTO notifications(id,data) VALUES (?,?)', 'n4', JSON.stringify({ id: 'n4', inquiryId: 'INQ-2026-00129', title: 'New problem report', message: 'Cryssa Kate Aban (Employee) on Dashboard: Acme Corp asked about Juan Dela Cruz', at: iso(-2), recipientIds: ['admin', 'emerson'], readBy: ['emerson'] }));
const boot = await con.itBootstrap(admin);
assert.deepEqual(boot.notices.map(n => n.id), ['n1', 'n4']);
assert.deepEqual(boot.notices.find(n => n.id === 'n4'), { id: 'n4', title: 'New problem report', at: iso(-2), inquiryId: '', message: '', recipientIds: ['admin'], readBy: [] });
for (const text of ['Acme', 'Juan', 'Cryssa', 'INQ-2026-00129', 'emerson']) assert.ok(!JSON.stringify(boot.notices).includes(text), text);
assert.ok(!/pass(?!wordChange)|hash|salt|token|secret/i.test(JSON.stringify(Object.keys(boot.user).concat(...boot.users.map(u => Object.keys(u))).filter(k => k !== 'mustChangePassword'))), 'no credential fields');
assert.equal(boot.user.id, 'admin'); assert.ok(Array.isArray(boot.users) && boot.mail && boot.mail.mode);
t.pass('bootstrap lists only alert-title notices for the Admin, with id, title and time only (no stored message text)');

// 11. Authorization
for (const who of [cryssa, head]) {
  for (const [name, args] of [['itOverview', []], ['itEmails', []], ['itInbox', []], ['itSignins', []], ['itSessions', []], ['itActivity', []], ['itSearch', ['err']], ['itBootstrap', []]])
    assert.equal(await t.status(name === 'itSearch' ? con[name](who, 'err') : con[name](who, ...args)), 403, name + ' ' + who.id);
}
t.pass('every it view answers 403 to anyone but the Admin');
// 12. No green when nothing was checked. A later time, so every row above is outside the windows.
const LATER = NOW + 40 * 86400000;
const later = (offsetMin) => new Date(LATER + offsetMin * 60000).toISOString();
const ovl = async () => shape(await con.itOverview(admin, LATER, { inboxConnected: true }));
const row = (view, service) => view.services.find(s => s.service === service);
await t.db.run('INSERT INTO outbox (id,inquiry_id,version,kind,status,data) VALUES (?,?,?,?,?,?)', 'ob-old', inq, 3000, 'proposal', 'sent', JSON.stringify({ createdAt: later(-3 * 1440) }));
o = await ovl();
assert.equal(o.verdict.problems, 0); assert.equal(o.verdict.checked, false);
assert.deepEqual([row(o, 'email').state, row(o, 'email').now, row(o, 'email').say], ['unknown', 'No activity', 'No email sent in the last 24 hours.'], 'an email sent 3 days ago says nothing about today');
await log({ service: 'database', ok: true, ms: 2, at: later(-20) }); await log({ service: 'storage', ok: true, ms: 9, at: later(-20) });
o = await ovl();
assert.deepEqual([row(o, 'database').state, row(o, 'storage').state, o.verdict.checked], ['unknown', 'unknown', false], 'samples older than 15 minutes');
assert.deepEqual([row(o, 'database').now, row(o, 'database').say], ['Not checked lately', 'Last checked 20 min ago. Checks run while the app is in use.']);
await log({ service: 'database', ok: true, ms: 2, at: later(-14) });
assert.equal((await ovl()).verdict.checked, false, 'storage is still stale');
await log({ service: 'storage', ok: true, ms: 9, at: later(-14) }); await log({ service: 'inbox', ok: true, ms: 9, at: later(-14) });
o = await ovl();
assert.deepEqual([row(o, 'database').state, row(o, 'storage').state, o.verdict.checked, o.verdict.problems], ['ok', 'ok', true, 0]);
assert.equal(row(o, 'database').say, 'Answers in 2 ms. Normal.');
assert.match(row(o, 'storage').say, /^Saved and private\. Last checked \d\d:\d\d\.$/);
await log({ service: 'email', ok: true, ms: 700, ref: 'ob-old', at: later(-60) });
assert.deepEqual([row(await ovl(), 'email').state, row(await ovl(), 'email').now], ['ok', 'Working']);
t.pass('verdict.checked needs a database and storage sample under 15 minutes old; the email row is "Working" only after a send attempt in 24 hours');

// 13. Phone alerts: one missed phone among several is amber; red only when every phone failed
await log({ service: 'push', ok: false, code: 'sent:2 removed:0 failed:1', at: later(-200) });
o = await ovl();
const partialHour = row(o, 'push').counts.findIndex(c => c.failed);
assert.deepEqual([row(o, 'push').state, row(o, 'push').now, row(o, 'push').say, row(o, 'push').cells[partialHour]], ['warn', 'Some failed', 'The last alert reached 2 of 3 phones.', 'warn']);
await log({ service: 'push', ok: false, code: 'sent:0 removed:0 failed:2', at: later(-10) });
o = await ovl();
assert.equal(row(o, 'push').state, 'bad'); assert.equal(row(o, 'push').cells[23], 'bad'); assert.match(row(o, 'push').say, /^No phone got the last alert, at \d\d:\d\d\.$/);
await log({ service: 'push', ok: true, code: 'sent:3 removed:0 failed:0', at: later(-5) });
assert.equal(row(await ovl(), 'push').state, 'warn', 'working again, with a failure in the last hour');
t.pass('phone alerts: a partly failed batch is amber in the row and the strip; all failed is red');

// 13b. Making PDFs (review 2026-11-30): red only after 3 failures in a row; amber when some failed today but later ones worked.
await log({ service: 'pdf', ok: true, at: later(-50) });
await log({ service: 'pdf', ok: false, code: 'http-500', at: later(-40) }); await log({ service: 'pdf', ok: false, code: 'http-500', at: later(-39) });
assert.deepEqual([row(await ovl(), 'pdf').state, row(await ovl(), 'pdf').now], ['warn', 'Some failed'], 'two failures in a row stay amber');
await log({ service: 'pdf', ok: false, code: 'http-500', at: later(-38) });
o = await ovl();
assert.deepEqual([row(o, 'pdf').state, row(o, 'pdf').now, row(o, 'pdf').say], ['bad', 'Not working', '1 made today, 3 failed since 10:40.'], 'three failures in a row are red');
assert.ok(o.attention.some(a => a.title === "PDFs can't be made" && a.action.run === 'check' && a.details.code === 'http-500'));
await log({ service: 'pdf', ok: true, at: later(-30) });
o = await ovl();
assert.deepEqual([row(o, 'pdf').state, row(o, 'pdf').say], ['warn', '2 made today, 3 failed since 10:40.'], 'a later success makes it amber');
assert.ok(o.attention.some(a => a.title === 'Some PDFs failed (3 times)'));
// The monitoring check's probe is not a PDF someone made: it adds no health row, worked or failed.
const renderer = await t.load('document-renderer');
const pdfRows = async () => Number((await t.db.get("SELECT COUNT(*) AS n FROM health_events WHERE service='pdf'")).n);
const beforeProbe = await pdfRows();
await renderer.pdfFromDocx(Buffer.from('not a docx'), true, { log: false }).then(() => assert.fail('should not convert'), () => {});
assert.equal(await pdfRows(), beforeProbe);
assert.match(await readFile(path.resolve('lib/operations/monitoring.ts'), 'utf8'), /pdfFromDocx\(await templateBytes\(template\),true,\{log:false\}\)/);
t.pass('Making PDFs: red only after 3 failures in a row, amber when later ones worked; the Check now probe logs no PDF');

// 14. Unclear emails: listed once in Needs attention; "the Head confirms" only for proposal replies
const unclearBox = (id, kind, version) => t.db.run('INSERT INTO outbox (id,inquiry_id,version,kind,status,data) VALUES (?,?,?,?,?,?)', id, inq, version, kind, 'uncertain', JSON.stringify({ createdAt: later(-30) }));
await unclearBox('ob-u-details', 'details', 3001);
o = await ovl();
let listed = o.attention.filter(a => a.action.screen === 'emails');
assert.equal(listed.length, 1, JSON.stringify(listed)); assert.equal(listed[0].say, 'Check the Sent folder.');
await unclearBox('ob-u-proposal', 'proposal', 3002);
listed = (await ovl()).attention.filter(a => a.action.screen === 'emails');
assert.equal(listed.length, 1); assert.equal(listed[0].title, '2 emails may not have arrived'); assert.equal(listed[0].say, 'Check the Sent folder. The Head confirms the proposal replies.');
assert.deepEqual([row(await ovl(), 'email').now, row(await ovl(), 'email').say], ['Unclear', '2 emails may not have arrived.']);
await t.db.run("DELETE FROM outbox WHERE id='ob-u-details'");
assert.equal((await ovl()).attention.find(a => a.action.screen === 'emails').say, 'The Head confirms these after checking the Sent folder.');
t.pass('unclear emails appear once in Needs attention, and only proposal replies point to the Head');

// 14b. Activity in plain words: staff first names, "You" for the viewing Admin, the stored text when there is no wording.
const event = (id, actor, action, min) => t.db.run('INSERT INTO security_events(id,at,actor_id,action) VALUES (?,?,?,?)', id, later(min), actor, action);
await event('se-reset', 'admin', 'Reset password and signed out cryssa', -9);
await event('se-div', 'emerson', 'Updated the division table (4 divisions, 9 branches; added North)', -8);
await event('se-pub', 'emerson', 'Published template ' + tmpl.id + ' source abc123', -7);
await event('se-files', 'admin', 'Deleted 6 unused stored files', -6);
await event('se-own', 'cryssa', 'Changed own account credentials; all sessions revoked', -5);
await event('se-head-reset', 'emerson', 'Reset password and signed out cryssa', -4);
await event('se-odd', 'emerson', 'Exported something new for ops@rmc2.test', -3);
await event('se-self', 'emerson', 'Updated staff account emerson (Head)', -2);
await event('se-branch', 'emerson', 'Set branch of SOA cryssa to Makati Branch in Division 4', -1);
const allPlain = (await con.itActivity(admin, LATER)).rows.map(r => r.text);
assert.deepEqual(allPlain.slice(0, 2), [`${first(head)} moved ${first(cryssa)} to the Makati branch.`, `${first(head)} changed their own account.`], 'no "branch branch", "their own" for oneself');
const plain = allPlain.slice(2, 9);
assert.deepEqual(plain, [
  'Exported something new for [email]',
  `${first(head)} reset ${first(cryssa)}'s password.`,
  `${first(cryssa)} changed their own sign-in details.`,
  'You deleted 6 unused files.',
  `${first(head)} published the template "${tmpl.name}".`,
  `${first(head)} changed the division list.`,
  `You reset ${first(cryssa)}'s password. The Head was told.`,
]);
const overviewActivity = (await ovl()).activity;
assert.equal(overviewActivity.length, 5); assert.equal(overviewActivity[3].text, `${first(head)} reset ${first(cryssa)}'s password.`);
assert.equal(overviewActivity[2].action, 'Exported something new for [email]');
assert.ok(!JSON.stringify(overviewActivity).includes('@'));
t.pass('activity reads as plain sentences with first names and "You", unknown actions keep their stored text (addresses masked)');

// 15. Search by inquiry reference number, matched without LIKE (see test-phase4-callsites)
const byReference = await con.itSearch(admin, inq.slice(-8).toLowerCase());
assert.ok(byReference.results.some(r => r.screen === 'emails' && r.label === 'Email for ' + inq));
assert.equal(byReference.results.filter(r => r.screen === 'emails').length, 5);
assert.deepEqual((await con.itSearch(admin, '%_')).results, [], '% and _ are ordinary characters');
t.pass('search matches inquiry reference numbers, at most 5 emails, and treats % and _ as text');

// 16. Screen wording and address rules (pure helpers of the console)
register();
const source = file => readFile(path.resolve(file), 'utf8');
const fmt = await import(pathToFileURL(path.resolve('app/it-console-format.ts')).href);
assert.deepEqual(['#it/reports', '#it/errors', '#problem-reports', '#dashboard', ''].map(fmt.hashScreen), ['reports', 'errors', 'reports', undefined, undefined]);
const healthy = { name: 'Database', state: 'healthy', detail: 'ok' };
assert.deepEqual(fmt.fullCheckResult({ services: [healthy, { name: 'Email', state: 'simulated', detail: 'test' }] }), { ok: true, text: 'Full check finished.' });
assert.deepEqual(fmt.fullCheckResult({ services: [healthy, { name: 'PDF converter', state: 'offline', detail: 'PDF conversion check failed' }, { name: 'Private file storage', state: 'offline', detail: 'Storage is unavailable' }] }),
  { ok: false, text: 'Not working: PDF converter (PDF conversion check failed), Private file storage (Storage is unavailable)' });
assert.match(await source('app/it-console-overview.tsx'), /fullCheckResult\(await itApi[^;]*'monitoring-check'[\s\S]{0,120}toast\.error\(result\.text/);
assert.deepEqual(['proposal', 'details', 'decline'].map(fmt.unclearAsk), ['Ask the Head to confirm', 'Check the Sent folder', 'Check the Sent folder']);
assert.deepEqual([fmt.attemptsText(0), fmt.attemptsText(2), fmt.noErrorText(0), fmt.noErrorText(1)], ['–', '2', '–', 'None']);
// The six menu items and the bridge: every old screen sits in one item, the first view is where the item opens.
assert.deepEqual(['overview', 'errors', 'reports', 'emails', 'inbox', 'signins', 'sessions', 'accounts', 'storage', 'activity', 'settings', 'integrations'].map(fmt.sectionOf),
  ['overview', 'problems', 'problems', 'email', 'email', 'people', 'people', 'people', 'storage', 'activity', 'settings', 'settings']);
assert.deepEqual(Object.values(fmt.SECTION_LABELS), ['System health', 'Problems', 'Email', 'People', 'Storage', 'Activity log', 'Settings']);
assert.equal(fmt.sectionOf('problems'), 'problems');
// Problems' Copy details: the page loses its query string and fragment, quoted names and long numbers go, for both kinds.
const crashEntry = { id: 'err-x', at: iso(-30), userId: 'cryssa', status: 'new', kind: 'error', source: 'render', description: 'Cannot read "Acme Corp"', page: 'Client list?company=Acme Corp#Juan', role: 'Employee', version: 'abc1234', browser: 'x', count: 2, lastAt: iso(-5), userIds: ['cryssa'] };
const typedEntry = { id: 'pr-1', at: iso(-40), userId: 'cryssa', status: 'new', description: "The PDF for 'Acme Corp' stayed blank\nphone 09171234567", page: 'Inquiry?id=INQ-1', role: 'Employee', version: 'abc1234', browser: 'x' };
assert.deepEqual(fmt.problemDetails(crashEntry), { what: 'Cannot read "…"', when: iso(-5), service: 'App errors', code: 'render', errorId: 'err-x', version: 'abc1234', page: 'Client list' });
assert.deepEqual(fmt.problemDetails(typedEntry), { what: "The PDF for '…' stayed blank", when: iso(-40), service: 'Problem report', errorId: 'pr-1', version: 'abc1234', page: 'Inquiry' });
for (const text of [fmt.detailsText(fmt.problemDetails(crashEntry)), fmt.detailsText(fmt.problemDetails(typedEntry))]) for (const bad of ['Acme', 'Juan', '0917', 'company=']) assert.ok(!text.includes(bad), bad);
assert.deepEqual(Object.values(fmt.SECTION_HOME), ['overview', 'problems', 'emails', 'signins', 'storage', 'activity', 'settings']);
assert.deepEqual(['problems', 'errors', 'reports'].map(fmt.problemFilter), ['all', 'app', 'staff'], 'old Errors / Problem reports addresses open the matching filter');
assert.deepEqual(['2026-11-29T01:00:00Z', '2026-11-28T01:00:00Z', '2026-11-20T01:00:00Z'].map(at => fmt.dayLabel(at, NOW)), ['Today', 'Yesterday', 'Friday 20 November']);
assert.equal(fmt.detailsText({ what: "New franchise forms aren't coming in", when: '2026-11-29T02:58:00Z', service: 'Inbox check', code: 'auth', version: 'abc1234' }),
  "What: New franchise forms aren't coming in\nWhen: 29 Nov 2026, 10:58 (Manila)\nService: Inbox check\nCode: auth\nApp version: abc1234");
assert.equal(fmt.detailsText({ what: 'TypeError', errorId: 'err-1', version: 'local', page: 'Dashboard' }), 'What: TypeError\nError ID: err-1\nApp version: local\nPage: Dashboard');
const screens = await source('app/it-console-screens.tsx');
assert.ok(screens.includes('Not recorded') && !screens.includes('Over 7 days ago'));
t.pass('console helpers: alert addresses, what Check now found, unclear-email advice, dashes, "Not recorded", the six menu items and the copied details');
// The staff app: a notice with no inquiry is only marked read (both handlers), and a console address survives the sign-in screen.
const staffApp = await source('app/operations-app.tsx');
assert.equal(staffApp.match(/if\(!n\.inquiryId\)\{await readNotices\(\[n\.id\]\);[^}]*return;[^}]*\}if\(await openRelated\(n\.inquiryId\)\)/g)?.length, 2, 'popover and Notifications page');
assert.match(staffApp, /const navigate=async\(\)=>\{if\(window\.location\.hash\.startsWith\('#it\/'\)\)return;/);
t.pass('staff app: notices without an inquiry are marked read and stop; #it/ addresses are left alone before sign-in');
console.log(t.checks.length + ' checks passed');
