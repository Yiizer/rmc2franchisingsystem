// IT console Task 2: the health log writers. Local only (harness, isolated SQLite, fake SMTP); nothing leaves this computer.
//   node scripts/test-health-writers.mjs
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setup } from './feedback-harness.mjs';

const t = await setup('health-writers');
process.env.RMC2_MAIL_TEST_HOOK = '1'; // after setup, which clears RMC2_MAIL*
const [health, accounts, transport, reports, templates, divisions] = await Promise.all(['health-log', 'accounts', 'mail-transport', 'problem-reports', 'template-admin', 'division-store'].map(t.load));
const since = () => new Date(Date.now() - 600000).toISOString();
const rows = async service => (await health.healthRows(since(), [service]));
const cryssa = t.user('cryssa'), head = t.user('emerson'), PW = t.PASSWORD;

// 1. Email: one row per send, mapped code, outbox id as ref, no address.
let calls = 0;
transport.setTestTransport(() => ({ async send() { if (++calls === 1) return { at: new Date().toISOString(), mode: 'local-test', dryRun: true, eml: Buffer.from('') }; throw transport.mapSmtpError({ responseCode: 421, command: 'RCPT TO', message: 'x@example.test refused' }); } }));
const mail = id => ({ messageId: id, to: 'someone@example.test', subject: 'Private subject', body: 'b', attachments: [], kind: 'reply' });
await transport.mailTransport().send(mail('outbox-1'));
await assert.rejects(transport.mailTransport().send(mail('outbox-2')));
transport.setTestTransport(null);
const email = (await rows('email')).sort((a, b) => a.ref.localeCompare(b.ref)); // same-millisecond rows tie-break on a random id
assert.deepEqual(email.map(r => [r.ok, r.ref]), [[true, 'outbox-1'], [false, 'outbox-2']]);
assert.ok(email[1].code && !email[0].code);
assert.ok(email.every(r => r.ms != null && !JSON.stringify(r).includes('@') && !JSON.stringify(r).includes('Private')));
t.pass('Email: a row per send (ok, then failed with a mapped code), ref is the outbox id, no address or subject');

// 2. Sign-in rows; unknown typed name is never stored.
await accounts.authenticate({ email: 'cryssa', password: PW });
await assert.rejects(accounts.authenticate({ email: 'cryssa', password: 'wrong-password-1' }));
await assert.rejects(accounts.authenticate({ email: 'nobody-here', password: 'whatever' }));
const sign = await rows('signin');
assert.deepEqual(sign.map(r => r.ref), ['cryssa', 'cryssa', null]);
assert.deepEqual(sign.map(r => [r.ok, r.code]), [[true, null], [false, 'wrong-password'], [false, 'wrong-password']]);
const all = JSON.stringify(await health.healthRows(since()));
assert.ok(!all.includes('nobody-here'));
for (let i = 0; i < 9; i++) await accounts.authenticate({ email: 'judy', password: 'bad-' + i }).catch(() => {});
assert.ok((await rows('signin')).some(r => r.code === 'locked' && r.ref === 'judy'));
t.pass('Sign-in: one row per attempt, wrong-password and locked codes, ref is the staff id or null, typed name never stored');

// 3. Errors: every occurrence, new or repeat, same ref.
const crash = { kind: 'error', source: 'error', message: 'Boom in render', stack: 'Error: Boom\n at a (x.js:1:1)', page: 'Dashboard' };
const ids = [];
for (let i = 0; i < 3; i++) ids.push((await reports.submitProblemReport(cryssa, crash, 'agent')).id);
const errs = await rows('error');
assert.equal(errs.length, 3); assert.ok(errs.every(r => !r.ok && r.ref === ids[0]) && new Set(ids).size === 1);
assert.equal(Number((await t.db.get("SELECT COUNT(*) AS n FROM problem_reports WHERE id=?", ids[0])).n), 1);
assert.equal(JSON.parse((await t.db.get('SELECT data FROM problem_reports WHERE id=?', ids[0])).data).count, 3);
await reports.recordServerError({ method: 'POST', route: ['inquiries', 'abc', 'submit'], status: 500, error: Object.assign(new Error('secret text'), { code: 'X1' }) });
assert.equal((await rows('error')).length, 4);
t.pass('Errors: 3 identical crashes give 3 error rows with the same err- ref; a server error adds one more');

// 4. Config rows.
const stageId = randomUUID(), template = { id: 'tzzhealth', name: 'Health · Test', family: 'Health', variant: 'Test', sector: 'x', sourceName: 'a.docx', sourceId: 'TZZ', sourceHash: 'h1', file: '', storage: 'templates/h1.docx', text: 'text', placeholders: [], warnings: [], annualOnly: false, active: true, updatedAt: new Date().toISOString() };
await t.db.run('INSERT INTO template_versions (id,template_id,data,state,actor_id,at) VALUES (?,?,?,?,?,?)', stageId, template.id, JSON.stringify({ template, expectedHash: null, pdf: 'templates/previews/x.pdf', pages: 1 }), 'staged', head.id, new Date().toISOString());
await templates.publishTemplate(head, { id: stageId, reviewed: true });
await templates.publishTemplate(head, { id: stageId, reviewed: true }); // already published: no second row
let config = await rows('config');
assert.deepEqual(config.map(r => r.ref), ['tzzhealth']);
const table = await (await t.load('division-table')).getDivisionTable();
await divisions.saveDivisionTable(head, table);
config = await rows('config');
assert.deepEqual(config.map(r => r.ref), ['tzzhealth', 'divisions']);
t.pass('Config: publishing a template and saving the division table each add one row (ref = template id / divisions)');

// 5. PDF: one row per call, with a failure code.
const renderer = await t.load('document-renderer');
await renderer.pdfFromDocx(Buffer.from('not a docx'), true).then(() => assert.fail('should not convert'), () => {});
const pdf = await rows('pdf');
assert.equal(pdf.length, 1); assert.equal(pdf[0].ok, false); assert.ok(pdf[0].code && pdf[0].ms != null);
t.pass('PDF: a failed conversion adds one pdf row with a code');

// 5b. Sign-in cap: 2100 writes in one hour store 2000.
const at = new Date().toISOString();
for (let i = 0; i < 2100; i++) await health.logHealth({ service: 'signin', ok: false, code: 'wrong-password', at });
const capped = await t.db.get("SELECT COUNT(*) AS n FROM health_events WHERE service='signin' AND at>=?", since());
assert.equal(Number(capped.n), health.SIGNIN_EVENTS_PER_HOUR);
t.pass('Sign-in rows stop at 2000 an hour');

// 6. Logging must never change an outcome: drop the table.
await t.db.run('DROP TABLE health_events');
assert.equal((await accounts.authenticate({ email: 'cryssa', password: PW })).id, 'cryssa');
await reports.submitProblemReport(cryssa, { description: 'The table is gone but this still works.', page: 'Dashboard' }, 'agent');
await reports.submitProblemReport(cryssa, crash, 'agent');
t.pass('With health_events dropped, sign-in and problem reports still succeed');
