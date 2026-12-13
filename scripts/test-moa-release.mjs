// MOA flow Task 7: release to the owner, owner PDF download, running numbers (incl. concurrent approvals),
// file-name rules (<= 100 chars, spaces preserved), access scoping, file_access logging, expired protection while
// awaiting approval, and Archives › Released after release.
// Isolated QA server only (never .data, never online; LibreOffice required):
//   rm -rf test-results/moa-release/qa-data; RMC2_DATA_DIR=$PWD/test-results/moa-release/qa-data RMC2_SEED_DEMO=1 RMC2_STAFF_IMPORT=on RMC2_OFFICE_EXECUTABLE=/Applications/LibreOffice.app/Contents/MacOS/soffice node node_modules/next/dist/bin/next dev -p 5195 -H 127.0.0.1
//   RMC2_TEST_URL=http://127.0.0.1:5195 RMC2_DATA_DIR=$PWD/test-results/moa-release/qa-data node scripts/test-moa-release.mjs
// RMC2_PROPOSAL_EMAIL must be unset (off). Fixtures are [TEST] records only.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import ExcelJS from 'exceljs';

const base = process.env.RMC2_TEST_URL || 'http://127.0.0.1:5195';
if (!/^http:\/\/(127\.0\.0\.1|localhost):(5190|5194|5195)$/.test(base)) throw new Error('Use an isolated localhost QA instance on port 5190, 5194 or 5195.');
const data = path.resolve(process.env.RMC2_DATA_DIR || 'test-results/moa-release/qa-data');
if (!data.includes(path.sep + 'test-results' + path.sep)) throw new Error('The data directory must be inside test-results/.');

const PASSWORD = 'Rmc2Local!2026';
const sessions = {}, checks = [], tabs = {};
const ok = (name, test = true) => { assert.ok(test, name); checks.push(name); process.stdout.write('PASS ' + name + '\n'); };
const sha = bytes => createHash('sha256').update(bytes).digest('hex');

async function callRaw(user, route, body, expected = 200) {
  const response = await fetch(base + '/api/operations/' + route, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      ...(sessions[user] ? { Cookie: sessions[user] } : {}),
      ...(body instanceof FormData || body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    body: body === undefined ? undefined : body instanceof FormData ? body : JSON.stringify(body),
  });
  if (route === 'login' && response.ok) sessions[user] = response.headers.get('set-cookie').split(';')[0];
  const type = response.headers.get('content-type') || '';
  const value = type.includes('json') ? await response.json() : Buffer.from(await response.arrayBuffer());
  assert.equal(response.status, expected, route + ': ' + (Buffer.isBuffer(value) ? `(binary ${value.length}B)` : JSON.stringify(value).slice(0, 400)));
  return { status: response.status, headers: response.headers, value };
}
const call = async (user, route, body, expected = 200) => (await callRaw(user, route, body, expected)).value;
const act = async (user, record, name, extra = {}, expected = 200) => (await call(user, 'inquiries/' + record.id + '/' + name, { revision: record.revision, ...extra }, expected)).inquiry;
const moaAct = async (user, record, action, extra = {}, expected = 200) => {
  const res = await call(user, 'inquiries/' + record.id + '/moa/' + action, { revision: record.revision, ...extra }, expected);
  return expected === 200 ? res.inquiry : res;
};
const startHandling = (user, id) => call(user, 'inquiries/' + id + '/activity', { tab: tabs[user] ??= randomUUID(), action: 'start' });
const leaveHandling = (user, id) => call(user, 'inquiries/' + id + '/activity', { tab: tabs[user] ??= randomUUID(), action: 'leave' });
const login = (user, email, password = PASSWORD) => call(user, 'login', { email: email || (user === 'division-head' ? 'divisionhead@rmc2.local' : user + '@rmc2.local'), password });
const filenameOf = headers => {
  const cd = headers.get('content-disposition') || '';
  const match = /filename="([^"]+)"/.exec(cd);
  return { cd, filename: match ? match[1] : '' };
};
const view = (user, params) => call(user, 'workspace?' + new URLSearchParams(params));
const partitionAddsUp = async () => {
  const c = (await view('emerson', { view: 'Archives' })).tabCounts;
  return c.released + c.declined + c.expired + c.transferred === c.archived;
};

for (const user of ['cryssa', 'emerson', 'zeo', 'admin', 'soa', 'division-head']) await login(user);
const db = new DatabaseSync(path.join(data, 'rmc2.sqlite')); db.exec('PRAGMA busy_timeout=5000');
const row = id => JSON.parse(db.prepare('SELECT data FROM inquiries WHERE id=?').get(id).data);
const edit = (id, change) => { const rec = row(id); change(rec); db.prepare('UPDATE inquiries SET data=? WHERE id=?').run(JSON.stringify(rec), id); };
const outboxBefore = db.prepare('SELECT COUNT(*) n FROM outbox').get().n;
const sample = await call('cryssa', 'sample-form');

async function releasedClient(label, { templateId = 'd024', company, ownerId = 'soa', division = 'Division 4', branch = 'Antipolo' } = {}) {
  const book = new ExcelJS.Workbook(); await book.xlsx.load(sample);
  const name = company || ('[TEST] MOA release ' + label + ' ' + randomUUID().slice(0, 6));
  for (const cell of ['B10', 'D14', 'B21']) book.worksheets[0].getCell(cell).value = name;
  book.worksheets[0].getCell('G7').value = '0917' + String(Math.floor(1000000 + Math.random() * 8999999));
  const form = new FormData();
  form.append('file', new File([await book.xlsx.writeBuffer()], 'moa-release.xlsx'));
  form.append('sender', label.replace(/\W/g, '') + '.' + randomUUID().slice(0, 6) + '@example.test');
  form.append('ownerId', ownerId);
  let record = (await call('cryssa', 'intake', form, 201)).inquiry;
  await startHandling('cryssa', record.id);
  record = (await call('cryssa', 'inquiries/' + record.id + '/save', {
    revision: record.revision,
    fields: { ...record.fields, employeeAges: '25–58', dependents: '0', payment: 'Annual', division, branch },
    templateId, notes: '', email: record.email, emailOverrides: [],
  })).inquiry;
  record = await act('cryssa', record, 'generate');
  record = await act('cryssa', record, 'submit');
  await leaveHandling('cryssa', record.id);
  record = await act('emerson', record, 'decision', { version: 1, action: 'approve', note: '', flags: [] });
  return record;
}
async function requestMoa(id, owner = 'soa') {
  await call(owner, 'my-clients/' + id + '/moa-request', { signatory: '[TEST] Juan Dela Cruz', designation: '[TEST] President', effectiveDate: '', note: '' }, 201);
  return row(id);
}
async function prepareAndSubmitMoa(id) {
  await startHandling('cryssa', id);
  let rec = row(id);
  rec = await moaAct('cryssa', rec, 'save', { fields: rec.moa.fields, templateId: rec.moa.templateId });
  rec = await moaAct('cryssa', rec, 'generate');
  rec = await moaAct('cryssa', rec, 'submit');
  return rec;
}

// 1. Unreleased states: before request, after request, draft (Preparing MOA), awaiting approval -> owner gets 404.
//    After approval -> owner client.moa.status === 'released', PDF download matches filename contract,
//    file_access logged ('owner-moa'), record.protection untouched byte-for-byte, back in Archives › Released.
{
  let rec = await releasedClient('main');
  const protectionBefore = JSON.stringify(rec.protection);

  const beforeReq = await call('soa', 'my-clients/' + rec.id + '/moa', undefined, 404);
  ok('Before MOA request: GET my-clients/:id/moa -> 404 No MOA has been released for this client.',
    beforeReq.error === 'No MOA has been released for this client.');

  rec = await requestMoa(rec.id);
  const whileReq = await call('soa', 'my-clients/' + rec.id + '/moa', undefined, 404);
  ok('While MOA requested: GET my-clients/:id/moa -> 404', whileReq.error === 'No MOA has been released for this client.');

  await startHandling('cryssa', rec.id);
  rec = await moaAct('cryssa', rec, 'save', { fields: rec.moa.fields, templateId: rec.moa.templateId });
  rec = await moaAct('cryssa', rec, 'generate');
  const whileDraft = await call('soa', 'my-clients/' + rec.id + '/moa', undefined, 404);
  ok('While Preparing MOA (draft generated): owner cannot get the draft (404)',
    whileDraft.error === 'No MOA has been released for this client.');

  rec = await moaAct('cryssa', rec, 'submit');
  const whileWaiting = await call('soa', 'my-clients/' + rec.id + '/moa', undefined, 404);
  ok('While MOA awaiting approval: owner cannot get the unapproved submission (404)',
    whileWaiting.error === 'No MOA has been released for this client.');

  // Approve -> release!
  rec = await moaAct('emerson', rec, 'decision', { version: 1, action: 'approve', note: '', flags: [] });
  const delivery = rec.moa.submissions[0].delivery;
  const ownerDto = (await call('soa', 'my-clients/' + rec.id)).client;
  ok('After approval: owner client.moa.status === released with releasedAt, version, currentTemplateId, proposal final',
    ownerDto.moa.status === 'released' &&
    ownerDto.moa.releasedAt === delivery.at &&
    ownerDto.moa.version === 1 &&
    ownerDto.moa.currentTemplateId === rec.moa.submissions[0].generated.templateId &&
    ownerDto.moa.canCancel === false &&
    ownerDto.canRequestMoa === false &&
    ownerDto.canRequestRevision === false &&
    ownerDto.moa.canRequestRevision === true);

  ok('After release: record.protection is unchanged byte-for-byte and record.status stays Sent',
    JSON.stringify(row(rec.id).protection) === protectionBefore && row(rec.id).status === 'Sent');

  // Owner opens the released MOA PDF (inline by default, matching the proposal route; ?download=1 for attachment).
  const accessBefore = db.prepare("SELECT COUNT(*) n FROM file_access WHERE inquiry_id=? AND kind='owner-moa'").get(rec.id).n;
  const dl = await callRaw('soa', 'my-clients/' + rec.id + '/moa');
  const { cd, filename } = filenameOf(dl.headers);
  const staffPdf = await callRaw('cryssa', 'inquiries/' + rec.id + '/moa/file?kind=pdf&version=1');
  ok('GET my-clients/:id/moa returns inline application/pdf with formatted RMC2 - MOA filename (<= 100 chars, spaces preserved)',
    dl.headers.get('content-type').includes('application/pdf') &&
    cd.startsWith('inline; filename="') &&
    filename.length <= 100 &&
    filename.startsWith('RMC2 - MOA - ') &&
    /^RMC2 - MOA - DIV\d+ - .+ - 0\d{3}\.pdf$/.test(filename) &&
    dl.value.subarray(0, 5).toString('latin1') === '%PDF-' &&
    sha(dl.value) === sha(staffPdf.value));

  const accessAfter = db.prepare("SELECT user_id, kind FROM file_access WHERE inquiry_id=? AND kind='owner-moa'").all(rec.id);
  ok('Owner MOA download is logged in file_access as owner-moa',
    accessAfter.length === accessBefore + 1 && accessAfter.at(-1).user_id === 'soa');

  // Attachment option (?download=1) works and ?kind=docx still returns PDF (never Word).
  const attachDl = await callRaw('soa', 'my-clients/' + rec.id + '/moa?download=1');
  ok('GET my-clients/:id/moa?download=1 returns attachment PDF',
    (attachDl.headers.get('content-disposition') || '').startsWith('attachment; filename="') && sha(attachDl.value) === sha(staffPdf.value));
  const docxProbe = await callRaw('soa', 'my-clients/' + rec.id + '/moa?kind=docx');
  ok('GET my-clients/:id/moa?kind=docx never returns Word (returns application/pdf %PDF-)',
    docxProbe.headers.get('content-type').includes('application/pdf') && docxProbe.value.subarray(0, 5).toString('latin1') === '%PDF-');

  // Same-division Division Head can also download their SOA's released MOA.
  const dhDl = await callRaw('division-head', 'my-clients/' + rec.id + '/moa');
  ok('Same-division Division Head can download their SOA client released MOA (200, logged)',
    dhDl.headers.get('content-type').includes('application/pdf') && sha(dhDl.value) === sha(staffPdf.value) &&
    db.prepare("SELECT COUNT(*) n FROM file_access WHERE inquiry_id=? AND user_id='division-head' AND kind='owner-moa'").get(rec.id).n === 1);

  // Owner Word request path does not exist; staff calling owner route gets 403; another Division Head / SOA gets 404.
  await call('soa', 'my-clients/' + rec.id + '/moa/word', undefined, 403);
  await call('soa', 'my-clients/' + rec.id + '/moa-word', undefined, 403);
  await call('division-head', 'my-clients/' + rec.id + '/moa/word', undefined, 403);
  await call('cryssa', 'my-clients/' + rec.id + '/moa/word', undefined, 404);
  ok('Owner Word path does not exist (404 Route not found on server; owners blocked by whitelist with 403)');

  for (const staffUser of ['cryssa', 'emerson', 'zeo', 'admin']) {
    await call(staffUser, 'my-clients/' + rec.id + '/moa', undefined, 403);
  }
  ok('Staff (cryssa, emerson, zeo) and IT Admin calling GET my-clients/:id/moa -> 403');

  // Another Division Head / another SOA gets 404 identical to missing id.
  const missingErr = await call('soa', 'my-clients/INQ-0000-00000/moa', undefined, 404);
  const foreign = await releasedClient('foreign-check');
  edit(foreign.id, r => { r.ownerId = 'other-division-soa'; r.ownerAgent = { name: 'Other SOA', email: 'other@example.test', phone: '' }; });
  const otherSoaErr = await call('soa', 'my-clients/' + foreign.id + '/moa', undefined, 404);
  const otherDhErr = await call('division-head', 'my-clients/' + foreign.id + '/moa', undefined, 404);
  ok('Another Division Head / SOA gets 404 indistinguishable from a missing client',
    otherSoaErr.error === missingErr.error && otherDhErr.error === missingErr.error && missingErr.error === 'Not found');

  // Deferred from Task 5: after release the record is back in Archives › Released with moaStatus 'MOA released',
  // out of Approval Queue / To prepare / Awaiting approval, and the Archives partition still adds up.
  const archReleased = await view('emerson', { view: 'Archives', filter: 'Released' });
  const archRow = archReleased.inquiries.find(item => item.id === rec.id);
  const queueAfter = await view('emerson', { view: 'Approval Queue' });
  const toPrepAfter = await view('emerson', { view: 'Inquiries', filter: 'To prepare' });
  const awaitingAfter = await view('emerson', { view: 'Inquiries', filter: 'Awaiting approval' });
  ok('After release: record is back in Archives › Released with summary moaStatus MOA released, out of active MOA queues, and partition adds up',
    !!archRow && archRow.moaStatus === 'MOA released' &&
    !queueAfter.inquiries.some(item => item.id === rec.id) &&
    !toPrepAfter.inquiries.some(item => item.id === rec.id) &&
    !awaitingAfter.inquiries.some(item => item.id === rec.id) &&
    await partitionAddsUp());
}

// 2. Long account name (> 80 chars) truncates the ACCOUNT NAME segment so the whole name stays <= 100 chars
//    and preserves 'RMC2 - MOA - ' prefix and ' - 0NNN.pdf' suffix.
{
  const longCompany = '[TEST] LONG ACCOUNT NAME PHILIPPINES CONSOLIDATED HOLDINGS AND SERVICES CORPORATION INTERNATIONAL';
  let rec = await releasedClient('long-name', { templateId: 'd094', company: longCompany });
  rec = await requestMoa(rec.id);
  rec = await prepareAndSubmitMoa(rec.id);
  rec = await moaAct('emerson', rec, 'decision', { version: 1, action: 'approve', note: '', flags: [] });
  const dl = await callRaw('soa', 'my-clients/' + rec.id + '/moa');
  const { filename } = filenameOf(dl.headers);
  const storedName = rec.moa.submissions[0].delivery.filename;
  ok('Long account name: filename stays <= 100 chars, starts RMC2 - MOA - DIV4 - ANTIPOLO - TOTAL CORPOSHIELD - , ends - 0NNN.pdf',
    storedName.length <= 100 && filename.length <= 100 &&
    filename === storedName.replace(/[^a-zA-Z0-9_. -]/g, '_') &&
    filename.startsWith('RMC2 - MOA - DIV4 - ANTIPOLO - TOTAL CORPOSHIELD - ') &&
    /^RMC2 - MOA - DIV\d+ - .+ - 0\d{3}\.pdf$/.test(filename));
}

// 3. Two different clients approved concurrently (Promise.all) get different running numbers.
{
  let a = await releasedClient('concurrent-a');
  let b = await releasedClient('concurrent-b');
  a = await requestMoa(a.id);
  b = await requestMoa(b.id);
  a = await prepareAndSubmitMoa(a.id);
  b = await prepareAndSubmitMoa(b.id);
  const [resA, resB] = await Promise.all([
    moaAct('emerson', a, 'decision', { version: 1, action: 'approve', note: '', flags: [] }),
    moaAct('zeo', b, 'decision', { version: 1, action: 'approve', note: '', flags: [] }),
  ]);
  const numA = resA.moa.number, numB = resB.moa.number;
  const dlA = filenameOf((await callRaw('soa', 'my-clients/' + a.id + '/moa')).headers).filename;
  const dlB = filenameOf((await callRaw('soa', 'my-clients/' + b.id + '/moa')).headers).filename;
  ok('Concurrent approvals (Promise.all) assign distinct running numbers and distinct owner PDF filenames',
    resA.moa.status === 'MOA released' && resB.moa.status === 'MOA released' &&
    typeof numA === 'number' && typeof numB === 'number' && numA !== numB &&
    dlA.endsWith(' - ' + String(numA).padStart(4, '0') + '.pdf') &&
    dlB.endsWith(' - ' + String(numB).padStart(4, '0') + '.pdf'));
}

// 4. Protection expires while MOA is awaiting approval -> still releases, protection untouched byte-for-byte,
//    owner downloads the released PDF, and record moves to Archives › Expired with moaStatus 'MOA released'.
{
  let rec = await releasedClient('expired-awaiting');
  rec = await requestMoa(rec.id);
  rec = await prepareAndSubmitMoa(rec.id);
  assert.equal(rec.moa.status, 'MOA awaiting approval');

  const day = 86400000, iso = offset => new Date(Date.now() + offset).toISOString();
  edit(rec.id, r => { r.protection = { ...r.protection, startedAt: iso(-40 * day), activityAt: iso(-40 * day), expiresAt: iso(-5 * day) }; });
  const expiredProtection = JSON.stringify(row(rec.id).protection);

  rec = await moaAct('emerson', row(rec.id), 'decision', { version: 1, action: 'approve', note: '', flags: [] });
  const dl = await callRaw('soa', 'my-clients/' + rec.id + '/moa');
  const { filename } = filenameOf(dl.headers);
  const archExpired = await view('emerson', { view: 'Archives', filter: 'Expired' });
  const expRow = archExpired.inquiries.find(item => item.id === rec.id);
  const expActive = await view('emerson', { view: 'Inquiries' });
  ok('Protection expired while MOA awaiting approval: still releases, protection unchanged byte-for-byte, owner downloads PDF, leaves Inquiries for Archives › Expired',
    rec.moa.status === 'MOA released' &&
    JSON.stringify(row(rec.id).protection) === expiredProtection &&
    dl.headers.get('content-type').includes('application/pdf') &&
    /^RMC2 - MOA - DIV\d+ - .+ - 0\d{3}\.pdf$/.test(filename) &&
    !!expRow && expRow.moaStatus === 'MOA released' &&
    !expActive.inquiries.some(item => item.id === rec.id) &&
    await partitionAddsUp());
}

ok('No outbox emails were created', db.prepare('SELECT COUNT(*) n FROM outbox').get().n === outboxBefore);
process.stdout.write(`\n${checks.length} checks passed.\n`);
