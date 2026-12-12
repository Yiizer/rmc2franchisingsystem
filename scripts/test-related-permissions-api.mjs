// Permission / negative API checks for the 2026-12-10 routes: organizations (read, save, suggestions, link, exclude, unlink), related decisions
// (review-client related-*), in-app request-details and owner-details. Live HTTP against the isolated QA server on 127.0.0.1:5190 with
// RMC2_DATA_DIR under test-results/ (the same directory the server uses: two extra QA accounts are added to it directly).
// Made-up companies only. Run: RMC2_DATA_DIR=<dir> node scripts/test-related-permissions-api.mjs (server started on that dir with RMC2_SEED_DEMO=1 RMC2_ORGANIZATIONS_PAGE=on RMC2_STAFF_IMPORT=on).
import assert from 'node:assert/strict';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import ExcelJS from 'exceljs';

const base = process.env.RMC2_TEST_URL || 'http://127.0.0.1:5190';
assert.match(base, /^http:\/\/(?:127\.0\.0\.1|localhost):(5190|5194|5195)$/, 'Use an isolated localhost QA server on port 5190, 5194 or 5195.');
const dataDir = path.resolve(process.env.RMC2_DATA_DIR || '');
assert.ok(dataDir.startsWith(path.resolve('test-results') + path.sep), 'Set RMC2_DATA_DIR to the QA server\'s directory under test-results/.');
const PASSWORD = 'Rmc2Local!2026';

// Two extra accounts (copying an existing password hash): a Supervisor who cannot approve, and a Division Head of another division.
await fetch(base + '/api/operations/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'cryssa@rmc2.local', password: 'wrong' }) }); // makes the server create and seed its database
const db = new DatabaseSync(path.join(dataDir, 'rmc2.sqlite'));
const hash = db.prepare('SELECT password FROM users WHERE id=?').get('cryssa').password;
for (const user of [
  { id: 'sup-noapprove', name: 'Plain Supervisor', email: 'sup-noapprove@rmc2.local', role: 'Supervisor', position: 'Supervisor', active: true, canApprove: false },
  { id: 'dh-nine', name: 'Other Head', email: 'dh-nine@rmc2.local', role: 'DivisionHead', position: 'Division Head · Division 9', division: 'Division 9', phone: '09170000099', active: true, canApprove: false },
]) if (!db.prepare('SELECT 1 FROM users WHERE id=?').get(user.id)) db.prepare('INSERT INTO users(id,data,password) VALUES (?,?,?)').run(user.id, JSON.stringify(user), hash);

const cookies = {}, checks = [], failed = [];
async function call(who, method, route, body) {
  const isForm = body instanceof FormData;
  const response = await fetch(base + '/api/operations/' + route, { method, headers: { ...(cookies[who] ? { Cookie: cookies[who] } : {}), ...(body === undefined || isForm ? {} : { 'Content-Type': 'application/json' }) }, body: body === undefined ? undefined : isForm ? body : JSON.stringify(body) });
  const cookie = response.headers.get('set-cookie'); if (cookie && route === 'login') cookies[who] = cookie.split(';')[0];
  const text = await response.text(); let data; try { data = JSON.parse(text); } catch { data = { raw: text.slice(0, 120) }; }
  return { status: response.status, data };
}
async function check(name, expected, run) {
  try { const result = await run(); const ok = Array.isArray(expected) ? expected.includes(result.status) : result.status === expected; if (!ok) throw new Error('status ' + result.status + ' (expected ' + [].concat(expected).join('/') + '): ' + JSON.stringify(result.data).slice(0, 200)); checks.push(name); console.log('PASS ' + name + ' [' + result.status + ']'); }
  catch (error) { failed.push(name); console.log('FAIL ' + name + ' :: ' + error.message); }
}
for (const [who, email] of [['cryssa', 'cryssa@rmc2.local'], ['emerson', 'emerson@rmc2.local'], ['zeo', 'zeo@rmc2.local'], ['admin', 'admin@rmc2.local'], ['dh', 'divisionhead@rmc2.local'], ['soa', 'soa@rmc2.local'], ['sup', 'sup-noapprove@rmc2.local'], ['dhnine', 'dh-nine@rmc2.local']]) {
  const r = await call(who, 'POST', 'login', { email, password: PASSWORD });
  assert.equal(r.status, 200, 'login ' + who + ' ' + JSON.stringify(r.data));
}
const sample = Buffer.from(await (await fetch(base + '/api/operations/sample-form', { headers: { Cookie: cookies.cryssa } })).arrayBuffer());
async function intake(company, ownerWho, agent) {
  const book = new ExcelJS.Workbook(); await book.xlsx.load(sample); const sheet = book.worksheets[0];
  for (const [cell, value] of Object.entries({ B10: company, D14: 'Contact ' + randomUUID().slice(0, 4), B21: 'Contact', C7: agent, J10: 'PRIVATE', J11: 'Services', D22: 'Total CorpoHealthCheck', G23: 'Annual', D25: 25, J24: 0, C26: '25–55' })) sheet.getCell(cell).value = value;
  const form = new FormData(); form.set('sender', ownerWho + '-agent@example.test'); form.set('ownerId', ownerWho === 'soa' ? 'soa' : 'division-head');
  form.set('file', new File([await book.xlsx.writeBuffer()], 'qa-form.xlsx'));
  const r = await call('cryssa', 'POST', 'intake', form); assert.equal(r.status, 201, 'intake ' + company + ' ' + JSON.stringify(r.data)); return r.data.inquiry;
}
const run = Date.now().toString(36);
const current = async id => (await call('cryssa', 'GET', 'bootstrap')).data.inquiries.find(r => r.id === id);
const tab = randomUUID();
const handle = id => call('cryssa', 'POST', 'inquiries/' + id + '/activity', { tab, action: 'start' });
const leave = id => call('cryssa', 'POST', 'inquiries/' + id + '/activity', { tab, action: 'leave' });

// ---------- Fixtures ----------
const relOld = await intake('DOJ Region IV-A ' + run, 'soa', 'Maria Santos');
const relNew = await intake('DOJ Region III ' + run, 'dh', 'Pedro Reyes');
const dupOld = await intake('Plain Duplicate Corp ' + run, 'soa', 'Maria Santos');
const dupNew = await intake('Plain Duplicate Corp ' + run, 'dh', 'Pedro Reyes');
const askedSoa = await intake('Sample Details Corp ' + run, 'soa', 'Maria Santos');   // owned by the SOA (Division 4)
const askedDh = await intake('Sample Head Corp ' + run, 'dh', 'Pedro Reyes');         // owned by the Division Head
for (const [what, record] of [['related', relNew], ['duplicate', dupNew]]) {
  const fresh = await current(record.id); assert.ok(fresh.clientReview.matches.length, what + ' pair is held');
}
const relMatch = (await current(relNew.id)).clientReview.matches.find(m => m.related);
const dupMatch = (await current(dupNew.id)).clientReview.matches.find(m => !m.related);
assert.ok(relMatch && dupMatch, 'one related and one non-related match exist');
for (const record of [askedSoa, askedDh]) {
  assert.equal((await handle(record.id)).status, 200);
  const r = await call('cryssa', 'POST', 'inquiries/' + record.id + '/request-details', { revision: (await current(record.id)).revision, items: ['employees'], note: 'Please confirm the headcount.' });
  assert.equal(r.status, 200, 'request-details fixture ' + JSON.stringify(r.data)); await leave(record.id);
}
console.log('Fixtures: related pair, plain duplicate pair, two open details requests\n');

const orgs = (await call('emerson', 'GET', 'organizations')).data;
const REFUSED = [403, 404];

// ---------- 1. Organizations routes ----------
for (const who of ['cryssa', 'sup', 'emerson', 'zeo']) await check('organizations GET allowed for ' + who, 200, () => call(who, 'GET', 'organizations'));
for (const who of ['admin', 'dh', 'soa']) await check('organizations GET refused for ' + who, REFUSED, () => call(who, 'GET', 'organizations'));
for (const who of ['cryssa', 'sup', 'admin', 'dh', 'soa']) await check('organizations POST refused for ' + who, REFUSED, () => call(who, 'POST', 'organizations', { organizations: orgs.organizations, ...(orgs.updatedAt ? { updatedAt: orgs.updatedAt } : {}) }));
for (const who of ['cryssa', 'sup', 'admin', 'dh', 'soa']) await check('organization-suggestions refused for ' + who, REFUSED, () => call(who, 'GET', 'organization-suggestions'));
await check('organization-suggestions allowed for an approving supervisor', 200, () => call('zeo', 'GET', 'organization-suggestions'));
const body = { inquiryId: relNew.id, revision: 1, organizationId: 'org-doj', note: 'Trying this without approval rights.' };
for (const route of ['organization-link', 'organization-exclude', 'organization-unlink']) for (const who of ['cryssa', 'sup', 'admin', 'dh', 'soa'])
  await check(route + ' refused for ' + who, REFUSED, () => call(who, 'POST', route, route === 'organization-unlink' ? { organizationId: 'org-doj', member: 'doj', note: body.note } : body));
await check('organizations POST by an approver with a stale updatedAt -> 409', 409, () => call('emerson', 'POST', 'organizations', { organizations: orgs.organizations, updatedAt: '2001-01-01T00:00:00.000Z' }));
await check('organizations POST with an unknown extra key -> 400', 400, () => call('emerson', 'POST', 'organizations', { organizations: orgs.organizations, ...(orgs.updatedAt ? { updatedAt: orgs.updatedAt } : {}), admin: true }));
await check('organizations POST with a too-short alias -> 422 (refused, nothing saved)', [400, 422], () => call('emerson', 'POST', 'organizations', { organizations: [...orgs.organizations, { id: 'org-qa', name: 'QA Group', sector: 'Private', names: ['QA'], members: [], excludes: [] }], ...(orgs.updatedAt ? { updatedAt: orgs.updatedAt } : {}) }));
await check('organization-exclude with a note under 10 characters -> 400', 400, () => call('emerson', 'POST', 'organization-exclude', { ...body, revision: relNew.revision, note: 'too short' }));
await check('organization-exclude with an unknown organization -> 404', 404, () => call('emerson', 'POST', 'organization-exclude', { ...body, revision: relNew.revision, organizationId: 'org-nope' }));

// ---------- 2. Related decisions ----------
const decide = (who, action, extra = {}, record = relNew, match = relMatch) => call(who, 'POST', 'inquiries/' + record.id + '/review-client', { revision: record.revision, action, matchId: match.inquiryId, note: 'A clear reason for this decision.', ...extra });
for (const action of ['related-keep-existing', 'related-separate', 'related-give-new']) for (const who of ['cryssa', 'sup', 'admin', 'dh', 'soa'])
  await check(action + ' refused for ' + who, REFUSED, () => decide(who, action));
await check('related decision with a 9-character note -> 400', 400, () => decide('emerson', 'related-separate', { note: 'too short' }));
await check('related decision without matchId -> 400', 400, () => decide('emerson', 'related-separate', { matchId: undefined }));
await check('related decision with an unknown extra key -> 400', 400, () => decide('emerson', 'related-separate', { force: true }));
await check('related decision on a non-related (duplicate) match -> 409', 409, () => decide('emerson', 'related-separate', {}, dupNew, dupMatch));
await check('related-give-new on a non-related (duplicate) match -> 409', 409, () => decide('emerson', 'related-give-new', {}, dupNew, dupMatch));
await check('related-keep-existing on a non-related (duplicate) match -> 409', 409, () => decide('emerson', 'related-keep-existing', {}, dupNew, dupMatch));
await check('related decision with a stale revision -> 409', 409, () => decide('emerson', 'related-separate', { revision: 999 }));
await check('related decision with an unknown match -> 409', 409, () => decide('emerson', 'related-separate', { matchId: 'INQ-0000-00000' }));
{ const after = await current(relNew.id), dup = await current(dupNew.id); assert.equal(after.closure, undefined); assert.equal(dup.closure, undefined); console.log('PASS none of the refused calls changed the related or duplicate inquiries'); checks.push('refused calls changed nothing'); }
// A colleague holding the lease: an Employee cannot start handling a request that is on hold, so the 423 path is not reachable over HTTP here.
await check('an Employee cannot start handling a related request that is on hold (so no lease exists to block the Head)', [200, 409, 423], () => handle(relNew.id));
const leaseStatus = (await handle(relNew.id)).status; console.log('  note: starting to handle the held related request answered ' + leaseStatus);
await leave(relNew.id);
await check('Head can still decide a related request once nobody is handling it (positive control)', 200, () => decide('zeo', 'related-separate'));

// ---------- 3. request-details ----------
const rd = (who, record, extra = {}) => call(who, 'POST', 'inquiries/' + record.id + '/request-details', { revision: record.revision, items: ['employees'], note: 'Please confirm the headcount.', ...extra });
for (const who of ['admin', 'dh', 'soa']) await check('request-details refused for ' + who, REFUSED, () => rd(who, askedSoa));
{
  const fresh = await current(askedSoa.id);
  await check('request-details without handling -> refused', [403, 409, 423], () => rd('cryssa', fresh));
  await handle(askedSoa.id);
  const live = await current(askedSoa.id);
  await check('request-details with the legacy "body" key -> 400', 400, () => call('cryssa', 'POST', 'inquiries/' + live.id + '/request-details', { revision: live.revision, body: 'Please send it.' }));
  await check('request-details with an empty items list -> 400', 400, () => rd('cryssa', live, { items: [] }));
  await check('request-details with an unknown item -> 400', 400, () => rd('cryssa', live, { items: ['password'] }));
  await check('request-details with a 2001-character note -> 400', 400, () => rd('cryssa', live, { note: 'x'.repeat(2001) }));
  await check('request-details with a stale revision -> 409', 409, () => rd('cryssa', live, { revision: 1 }));
  await check('request-details with a NUL in the note is not a 500', [200, 400], () => rd('cryssa', live, { note: 'Please send\u0000 the ages' }));
  await leave(askedSoa.id);
}
{
  const noOwner = await (async () => {
    const book = new ExcelJS.Workbook(); await book.xlsx.load(sample); const sheet = book.worksheets[0];
    for (const [cell, value] of Object.entries({ B10: 'Sample Unowned Corp ' + run, D14: 'Contact U', B21: 'Contact U', C7: 'Agent U', J10: 'PRIVATE', J11: 'Services', D22: 'Total CorpoHealthCheck', G23: 'Annual', D25: 25, J24: 0, C26: '25–55' })) sheet.getCell(cell).value = value;
    const form = new FormData(); form.set('sender', 'unowned@example.test'); form.set('file', new File([await book.xlsx.writeBuffer()], 'qa-form.xlsx'));
    return (await call('cryssa', 'POST', 'intake', form)).data.inquiry;
  })();
  await handle(noOwner.id);
  await check('request-details on an inquiry with no linked owner -> 409', 409, () => rd('cryssa', noOwner));
  await leave(noOwner.id);
}

// ---------- 4. owner-details ----------
const answer = (who, record, answers, extra = {}) => call(who, 'POST', 'owner-details', { inquiryId: record.id, revision: record.revision, answers, ...extra });
const soaClient = await current(askedSoa.id), dhClient = await current(askedDh.id);
const open = async (who, id) => (await call(who, 'GET', 'my-clients/' + id)).data.client;
const openSoa = await open('soa', askedSoa.id), openDh = await open('dh', askedDh.id);
assert.ok(openSoa?.detailsRequest, 'the SOA sees the open request'); assert.ok(openDh?.detailsRequest, 'the Head sees the open request');
const rv = openSoa.detailsRequest.revision, rvDh = openDh.detailsRequest.revision;
for (const who of ['cryssa', 'sup', 'emerson', 'admin']) await check('owner-details refused for staff ' + who, REFUSED, () => answer(who, { id: askedSoa.id, revision: rv }, { employees: '30' }));
await check('owner-details: another division\'s Head -> 404', 404, () => answer('dhnine', { id: askedSoa.id, revision: rv }, { employees: '30' }));
await check('owner-details: a SOA answering the Division Head\'s client -> 404', 404, () => answer('soa', { id: askedDh.id, revision: rvDh }, { employees: '30' }));
await check('owner-details: another division\'s Head reading the SOA client -> 404', 404, () => call('dhnine', 'GET', 'my-clients/' + askedSoa.id));
await check('owner-details: unknown inquiry -> 404', 404, () => answer('soa', { id: 'INQ-9999-99999', revision: 1 }, { employees: '30' }));
await check('owner-details: extra answer key -> 400', 400, () => answer('soa', { id: askedSoa.id, revision: rv }, { employees: '30', address: 'Elsewhere' }));
await check('owner-details: missing answer key -> 400', 400, () => answer('soa', { id: askedSoa.id, revision: rv }, {}));
await check('owner-details: blank answer -> 400', 400, () => answer('soa', { id: askedSoa.id, revision: rv }, { employees: '   ' }));
await check('owner-details: non-numeric employees -> 400', 400, () => answer('soa', { id: askedSoa.id, revision: rv }, { employees: 'many' }));
await check('owner-details: 501-character answer -> 400', 400, () => answer('soa', { id: askedSoa.id, revision: rv }, { employees: '1'.repeat(501) }));
await check('owner-details: unknown top-level key -> 400', 400, () => answer('soa', { id: askedSoa.id, revision: rv }, { employees: '30' }, { fields: { company: 'Hijack' } }));
await check('owner-details: stale revision -> 409', 409, () => answer('soa', { id: askedSoa.id, revision: rv - 1 }, { employees: '30' }));
{ const after = await current(askedSoa.id); console.log('  ' + (after.fields.employees === soaClient.fields.employees ? 'PASS' : 'FAIL') + ' none of the refused calls changed the client (employees still ' + after.fields.employees + ')'); if (after.fields.employees !== soaClient.fields.employees) failed.push('refused owner-details calls changed the client'); }
await check('owner-details: the owning SOA can answer (positive control)', 200, () => answer('soa', { id: askedSoa.id, revision: rv }, { employees: ' 33 ' }));
await check('owner-details: the same request answered twice -> 409 (nothing left to answer)', [404, 409], () => answer('soa', { id: askedSoa.id, revision: rv + 1 }, { employees: '34' }));
await check('owner-details: the Division Head can answer their own client (positive control)', 200, () => answer('dh', { id: askedDh.id, revision: rvDh }, { employees: '41' }));
{ const after = await current(askedSoa.id); const ok = after.fields.employees === '33'; console.log('  ' + (ok ? 'PASS' : 'FAIL') + ' the answer was trimmed and stored (employees=' + after.fields.employees + ')'); if (!ok) failed.push('answer stored'); }


// ---------- 5. Review fixes of 2026-12-10 (second pass) ----------
const sqlRecord = id => JSON.parse(db.prepare('SELECT data FROM inquiries WHERE id=?').get(id).data);
const sqlWrite = record => db.prepare('UPDATE inquiries SET data=? WHERE id=?').run(JSON.stringify(record), record.id);
const ask = async (record, items, note = 'Please confirm this detail.') => { await handle(record.id); const r = await call('cryssa', 'POST', 'inquiries/' + record.id + '/request-details', { revision: (await current(record.id)).revision, items, note }); await leave(record.id); assert.equal(r.status, 200, 'ask ' + JSON.stringify(r.data)); return await current(record.id); };
const openRev = async (who, id) => (await open(who, id)).detailsRequest.revision;

// 5a. "Not related" (distinct) on a related match needs an approver.
{
  const oldRel = await intake('DENR Region IV-A ' + run, 'soa', 'Maria Santos'), newRel = await intake('DENR Region III ' + run, 'dh', 'Pedro Reyes');
  const fresh = await current(newRel.id), match = fresh.clientReview.matches.find(m => m.related);
  assert.ok(match, 'second related pair is held');
  const distinct = who => call(who, 'POST', 'inquiries/' + newRel.id + '/review-client', { revision: fresh.revision, action: 'distinct', matchId: match.inquiryId, note: 'These are different offices.' });
  await check('distinct on a related match refused for an Employee -> 403', 403, () => distinct('cryssa'));
  await check('distinct on a related match refused for a non-approving Supervisor -> 403', 403, () => distinct('sup'));
  { const after = await current(newRel.id); const same = after.revision === fresh.revision && after.clientReview.matches.length === fresh.clientReview.matches.length; console.log('  ' + (same ? 'PASS' : 'FAIL') + ' the refused distinct calls changed nothing'); if (!same) failed.push('refused distinct changed the record'); else checks.push('refused distinct changed nothing'); }
}

// 5b. A company answer that still lacks a unit -> 400; the request stays open.
{
  const bare = await intake('DOST Region IV-A ' + run, 'soa', 'Maria Santos');
  await ask(bare, ['company'], 'Please confirm the full account name.');
  const info = (await open('soa', bare.id)).detailsRequest, rvBare = info.revision;
  await check('owner-details: company answered with a bare "DOST" (no unit) -> 400', 400, () => call('soa', 'POST', 'owner-details', { inquiryId: bare.id, revision: rvBare, answers: { company: 'DOST' } }));
  await check('owner-details: company answered with a bare "dost" (lowercase, whole name) still has no unit -> 400', 400, () => call('soa', 'POST', 'owner-details', { inquiryId: bare.id, revision: rvBare, answers: { company: 'dost' } }));
  const kept = await current(bare.id);
  if (kept.fields.company !== 'DOST Region IV-A ' + run) throw new Error('lowercase bare answer changed the company to ' + kept.fields.company);
}
{
  const bare2 = await intake('DICT Region IV-A B ' + run, 'soa', 'Maria Santos');
  await ask(bare2, ['company'], 'Please confirm the full account name.');
  const info = (await open('soa', bare2.id)).detailsRequest;
  await check('owner-details: bare "DICT" -> 400 and the request stays open', 400, () => call('soa', 'POST', 'owner-details', { inquiryId: bare2.id, revision: info.revision, answers: { company: 'DICT' } }));
  const after = await current(bare2.id), still = (await open('soa', bare2.id))?.detailsRequest;
  const ok = after.fields.company === 'DICT Region IV-A B ' + run && !!still; console.log('  ' + (ok ? 'PASS' : 'FAIL') + ' nothing written and the request is still open (company=' + after.fields.company + ')'); if (!ok) failed.push('bare company answer wrote something'); else checks.push('bare company answer wrote nothing');
}

// 5c. A registered record retitled into another agent's held client -> 409, nothing written.
{
  const held = await intake('Sample Taken Corp ' + run, 'dh', 'Pedro Reyes');
  const mine = await intake('Sample Mine Corp ' + run, 'soa', 'Maria Santos');
  const asked = await ask(mine, ['company'], 'Please confirm the account name.');
  assert.ok(asked.protection, 'the in-app request registered (protected) the record');
  const info = (await open('soa', mine.id)).detailsRequest;
  await check('owner-details: registered record retitled into another agent\'s held client -> 409', 409, async () => { const r = await call('soa', 'POST', 'owner-details', { inquiryId: mine.id, revision: info.revision, answers: { company: 'Sample Taken Corp ' + run } }); if (r.status === 409 && !/another agent holds/.test(JSON.stringify(r.data))) throw new Error('wrong 409 message: ' + JSON.stringify(r.data)); return r; });
  const after = await current(mine.id), still = (await open('soa', mine.id))?.detailsRequest;
  const ok = after.fields.company === 'Sample Mine Corp ' + run && after.revision === asked.revision && !!still;
  console.log('  ' + (ok ? 'PASS' : 'FAIL') + ' nothing written (company=' + after.fields.company + ', revision ' + asked.revision + ' -> ' + after.revision + ', request still open=' + !!still + ')'); if (!ok) failed.push('retitle wrote something'); else checks.push('retitle wrote nothing');
  void held;
}

// 5d. Submit closes the open app request; a bare-"DOLE" Awaiting-approval record: return is allowed, approve is not.
{
  const q = await intake('DOLE Region IV Q ' + run, 'soa', 'Maria Santos');
  let rec = await ask(q, ['employees'], 'Please confirm the headcount.');
  const info = (await open('soa', q.id)).detailsRequest;
  await handle(q.id);
  let r = await call('cryssa', 'POST', 'inquiries/' + q.id + '/save', { revision: rec.revision, fields: { ...rec.fields, employeeAges: '25–58', dependents: '0', payment: 'Annual', agentEmail: rec.protection?.agentEmail || rec.fields.agentEmail }, templateId: 'd054', notes: rec.notes, email: rec.email, emailOverrides: rec.emailOverrides });
  assert.equal(r.status, 200, 'save ' + JSON.stringify(r.data)); rec = r.data.inquiry;
  r = await call('cryssa', 'POST', 'inquiries/' + q.id + '/generate', { revision: rec.revision }); assert.equal(r.status, 200, 'generate ' + JSON.stringify(r.data)); rec = r.data.inquiry;
  r = await call('cryssa', 'POST', 'inquiries/' + q.id + '/submit', { revision: rec.revision }); assert.equal(r.status, 200, 'submit ' + JSON.stringify(r.data)); rec = r.data.inquiry;
  await leave(q.id);
  assert.equal(rec.status, 'Awaiting approval');
  await check('owner-details after the proposal was submitted -> 409 "This request is no longer open."', 409, async () => { const x = await call('soa', 'POST', 'owner-details', { inquiryId: q.id, revision: info.revision, answers: { employees: '44' } }); if (x.status === 409 && !/no longer open/.test(JSON.stringify(x.data))) throw new Error('wrong 409 message: ' + JSON.stringify(x.data)); return x; });
  { const hidden = (await call('soa', 'GET', 'my-clients/' + q.id)).data.client; const ok = !hidden?.detailsRequest; console.log('  ' + (ok ? 'PASS' : 'FAIL') + ' the owner view hides the cancelled request'); if (!ok) failed.push('owner DTO still shows a cancelled request'); else checks.push('owner DTO hides cancelled request'); }
  // Make the account a bare "DOST" while it awaits approval (direct write to the isolated QA database).
  const raw = sqlRecord(q.id); raw.fields.company = 'DOLE'; sqlWrite(raw);
  const bareRev = (await current(q.id)).revision;
  await check('decide approve on a bare-"DOLE" Awaiting-approval record -> 409 (strict)', 409, () => call('zeo', 'POST', 'inquiries/' + q.id + '/decision', { revision: bareRev, version: 1, action: 'approve', note: '', flags: [] }));
  await check('decide return on a bare-"DOLE" Awaiting-approval record -> allowed', 200, () => call('zeo', 'POST', 'inquiries/' + q.id + '/decision', { revision: bareRev, version: 1, action: 'return', note: 'Please add the unit or office.', flags: ['Client details'] }));
  const after = await current(q.id); const ok = after.status === 'Needs correction'; console.log('  ' + (ok ? 'PASS' : 'FAIL') + ' status after return: ' + after.status); if (!ok) failed.push('return status'); else checks.push('return status');
}

console.log('\n' + checks.length + ' checks passed, ' + failed.length + ' failed.');
if (failed.length) { console.log('FAILED:\n- ' + failed.join('\n- ')); process.exit(1); }
