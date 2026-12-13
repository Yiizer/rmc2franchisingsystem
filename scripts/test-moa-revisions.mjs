// MOA flow Task 8: MOA revisions after release, close revision without changes, template revisions,
// running-number preservation (REV001), closeMoaRequest guard on released MOAs, expired protection,
// and controller ruling (BOR transfer auto-cancels open MOA revision).
// Isolated QA server only (never .data, never online; LibreOffice required):
//   rm -rf test-results/moa-revisions/qa-data; RMC2_DATA_DIR=$PWD/test-results/moa-revisions/qa-data RMC2_SEED_DEMO=1 RMC2_STAFF_IMPORT=on RMC2_OFFICE_EXECUTABLE=/Applications/LibreOffice.app/Contents/MacOS/soffice node node_modules/next/dist/bin/next dev -p 5195 -H 127.0.0.1
//   RMC2_TEST_URL=http://127.0.0.1:5195 RMC2_DATA_DIR=$PWD/test-results/moa-revisions/qa-data node scripts/test-moa-revisions.mjs
// RMC2_PROPOSAL_EMAIL must be unset (off). Fixtures are [TEST] records only.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import ExcelJS from 'exceljs';
import { PDFDocument } from 'pdf-lib';

const base = process.env.RMC2_TEST_URL || 'http://127.0.0.1:5195';
if (!/^http:\/\/(127\.0\.0\.1|localhost):(5190|5194|5195)$/.test(base)) throw new Error('Use an isolated localhost QA instance on port 5190, 5194 or 5195.');
const data = path.resolve(process.env.RMC2_DATA_DIR || 'test-results/moa-revisions/qa-data');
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
const askRevision = (user, id, body, expected = 201) => call(user, 'my-clients/' + id + '/moa-revision', body, expected);
const startHandling = (user, id) => call(user, 'inquiries/' + id + '/activity', { tab: tabs[user] ??= randomUUID(), action: 'start' });
const leaveHandling = (user, id) => call(user, 'inquiries/' + id + '/activity', { tab: tabs[user] ??= randomUUID(), action: 'leave' });
const login = (user, email, password = PASSWORD) => call(user, 'login', { email: email || (user === 'division-head' ? 'divisionhead@rmc2.local' : user + '@rmc2.local'), password });
const notices = async (user, id, title) => (await call(user, 'bootstrap')).notifications.filter(n => n.inquiryId === id && (!title || n.title === title));
const view = (user, params) => call(user, 'workspace?' + new URLSearchParams(params));
const filenameOf = headers => {
  const cd = headers.get('content-disposition') || '';
  const match = /filename="([^"]+)"/.exec(cd);
  return { cd, filename: match ? match[1] : '' };
};

for (const user of ['cryssa', 'jefferson', 'judy', 'emerson', 'zeo', 'admin', 'soa', 'division-head']) await login(user);
const db = new DatabaseSync(path.join(data, 'rmc2.sqlite')); db.exec('PRAGMA busy_timeout=5000');
const row = id => JSON.parse(db.prepare('SELECT data FROM inquiries WHERE id=?').get(id).data);
const edit = (id, change) => { const rec = row(id); change(rec); db.prepare('UPDATE inquiries SET data=? WHERE id=?').run(JSON.stringify(rec), id); };
const moaCounter = () => Number(db.prepare("SELECT n FROM counters WHERE name='moa'").get()?.n || 0);
const outboxBefore = db.prepare('SELECT COUNT(*) n FROM outbox').get().n;
const sample = await call('cryssa', 'sample-form');
const ownerMoaTemplates = (await call('soa', 'my-moa-templates')).templates;
assert.ok(ownerMoaTemplates.length >= 2, 'need at least 2 active MOA templates');

const NOTE = '[TEST] Please update the MOA signatory to Maria Clara.';

async function releasedProposal(label, { templateId = 'd024', company, ownerId = 'soa', division = 'Division 4', branch = 'Antipolo', agentName, agentPhone } = {}) {
  const book = new ExcelJS.Workbook(); await book.xlsx.load(sample);
  const name = company || ('[TEST] MOA rev ' + label + ' ' + randomUUID().slice(0, 6));
  for (const cell of ['B10', 'D14', 'B21']) book.worksheets[0].getCell(cell).value = name;
  book.worksheets[0].getCell('G7').value = agentPhone || ('0917' + String(Math.floor(1000000 + Math.random() * 8999999)));
  const form = new FormData();
  form.append('file', new File([await book.xlsx.writeBuffer()], 'moa-rev.xlsx'));
  form.append('sender', label.replace(/\W/g, '') + '.' + randomUUID().slice(0, 6) + '@example.test');
  form.append('ownerId', ownerId);
  let record = (await call('cryssa', 'intake', form, 201)).inquiry;
  if (agentName || agentPhone) {
    edit(record.id, r => {
      if (agentName) { r.fields.agentName = agentName; r.source.fields.agentName = agentName; }
      if (agentPhone) { r.fields.agentPhone = agentPhone; r.source.fields.agentPhone = agentPhone; }
    });
    record = row(record.id);
  }
  await startHandling('cryssa', record.id);
  record = (await call('cryssa', 'inquiries/' + record.id + '/save', {
    revision: record.revision,
    fields: { ...record.fields, employeeAges: '25–58', dependents: '0', payment: 'Annual', division, branch },
    templateId, notes: '', email: record.email, emailOverrides: [],
  })).inquiry;
  record = await act('cryssa', record, 'generate');
  record = await act('cryssa', record, 'submit');
  await leaveHandling('cryssa', record.id);
  return await act('emerson', record, 'decision', { version: 1, action: 'approve', note: '', flags: [] });
}

async function releasedMoa(label, opts = {}) {
  const owner = opts.ownerId || 'soa';
  let rec = await releasedProposal(label, opts);
  await call(owner, 'my-clients/' + rec.id + '/moa-request', { signatory: '[TEST] Juan Dela Cruz', designation: '[TEST] President', effectiveDate: '', note: '' }, 201);
  await startHandling('cryssa', rec.id);
  rec = row(rec.id);
  rec = await moaAct('cryssa', rec, 'save', { fields: rec.moa.fields, templateId: rec.moa.templateId });
  rec = await moaAct('cryssa', rec, 'generate');
  rec = await moaAct('cryssa', rec, 'submit');
  return await moaAct('emerson', rec, 'decision', { version: 1, action: 'approve', note: '', flags: [] });
}

// 1. Happy path: owner asks for Signatory revision -> 201, staff list shows MOA revision requested,
//    owner keeps downloading v1; staff prepare v2 and release -> SAME running number + REV001.pdf,
//    owner downloads v2; proposal stays locked throughout; carry-over (a) closeMoaRequest returns 409.
{
  let rec = await releasedMoa('happy');
  const v1Number = rec.moa.number;
  const counterAfterV1 = moaCounter();
  const protectionBefore = JSON.stringify(rec.protection);
  const handledBefore = JSON.stringify(rec.handledBy);
  const v1Dl = await callRaw('soa', 'my-clients/' + rec.id + '/moa?download=1');
  const v1Sha = sha(v1Dl.value);
  const v1Name = filenameOf(v1Dl.headers).filename;
  const numPad = String(v1Number).padStart(4, '0');
  assert.ok(v1Name.endsWith(' - ' + numPad + '.pdf'), v1Name);

  // Carry-over (a): a released MOA has no open MoaRequest; close-request returns 409.
  const closeReqReleased = await moaAct('emerson', rec, 'close-request', { reason: '[TEST] No longer needed' }, 409);
  ok('Carry-over (a): released MOA has no open MoaRequest and close-request returns 409',
    rec.moa.requests.every(r => r.status !== 'open') && closeReqReleased.error === 'There is no open MOA request to close.');

  // Owner requests revision (tick Signatory + note) -> 201.
  const revRes = await askRevision('soa', rec.id, { items: ['signatory'], note: NOTE }, 201);
  const afterAsk = row(rec.id);
  ok('POST my-clients/:id/moa-revision -> 201, status MOA revision requested, owner DTO stays released, proposal stays locked, handledBy unchanged',
    afterAsk.moa.status === 'MOA revision requested' &&
    afterAsk.moa.generated === undefined &&
    JSON.stringify(afterAsk.handledBy) === handledBefore &&
    !afterAsk.handledBy.includes('soa') &&
    revRes.client.moa.status === 'released' &&
    revRes.client.moa.version === 1 &&
    revRes.client.moa.canRequestRevision === false &&
    revRes.client.moa.canCancel === false &&
    revRes.client.canRequestMoa === false &&
    revRes.client.canRequestRevision === false &&
    revRes.client.moa.revisionRequests.length === 1 &&
    revRes.client.moa.revisionRequests[0].status === 'open' &&
    revRes.client.moa.revisionRequests[0].fromVersion === 1 &&
    revRes.client.moa.revisionRequests[0].items.map(i => i.key + ':' + i.label).join() === 'signatory:Signatory' &&
    revRes.client.moa.revisionRequests[0].note === NOTE &&
    revRes.client.moa.revisionRequests[0].template === null);

  // Proposal revision stays locked while MOA revision is open.
  const propLock = await call('soa', 'my-clients/' + rec.id + '/revision-request', { items: ['address'], note: '[TEST] Try revising proposal.' }, 409);
  ok('Proposal stays locked while MOA revision is open (409)',
    propLock.error === 'The proposal is final once an MOA is requested.');

  // Carry-over (a): even while an MOA revision is open, moa.requests has no open request and close-request returns 409.
  const closeReqDuringRev = await moaAct('emerson', afterAsk, 'close-request', { reason: '[TEST] Wrong route for revision' }, 409);
  ok('Carry-over (a): during an open MOA revision, moa.requests has no open request and close-request returns 409',
    afterAsk.moa.requests.every(r => r.status !== 'open') && closeReqDuringRev.error === 'There is no open MOA request to close.');

  // Notifies moa.preparedBy (cryssa) only, not other preparers or owner.
  const cryssaNotes = await notices('cryssa', rec.id, 'MOA revision requested');
  const jeffNotes = await notices('jefferson', rec.id, 'MOA revision requested');
  const soaNotes = await notices('soa', rec.id, 'MOA revision requested');
  ok('Revision request notifies moa.preparedBy (cryssa) naming the requester, not unrelated preparers or owner',
    cryssaNotes.length === 1 &&
    cryssaNotes[0].message === `${rec.fields.company} · SOA asked to revise the MOA: Signatory. Note: ${NOTE}` &&
    jeffNotes.length === 0 && soaNotes.length === 0);

  // Staff list shows MOA revision requested in To prepare and MOA filter, and leaves Archives.
  const toPrepare = await view('emerson', { view: 'Inquiries', filter: 'To prepare' });
  const moaFilter = await view('emerson', { view: 'Inquiries', filter: 'MOA' });
  const archives = await view('emerson', { view: 'Archives', filter: 'Released' });
  const toPrepRow = toPrepare.inquiries.find(item => item.id === rec.id);
  ok('Staff lists: To prepare & MOA show MOA revision requested; record leaves Archives › Released',
    !!toPrepRow && toPrepRow.moaStatus === 'MOA revision requested' &&
    moaFilter.inquiries.some(item => item.id === rec.id && item.moaStatus === 'MOA revision requested') &&
    !archives.inquiries.some(item => item.id === rec.id));

  // Owner still downloads v1 while revision is open.
  const duringRevDl = await callRaw('soa', 'my-clients/' + rec.id + '/moa?download=1');
  ok('Owner keeps downloading v1 PDF while MOA revision is open',
    sha(duringRevDl.value) === v1Sha && filenameOf(duringRevDl.headers).filename === v1Name);

  // Second open MOA revision -> 409.
  const secondRev = await askRevision('soa', rec.id, { items: ['address'], note: '[TEST] Another open revision request.' }, 409);
  ok('Second open MOA revision -> 409 An MOA revision request for this client is already open., nothing added',
    secondRev.error === 'An MOA revision request for this client is already open.' && row(rec.id).moa.revisionRequests.length === 1);

  // Owner cannot cancel an MOA revision (409).
  const cancelRev = await call('soa', 'my-clients/' + rec.id + '/moa-cancel', {}, 409);
  ok('Owner cannot cancel an MOA revision (409 The MOA was already released.)',
    cancelRev.error === 'The MOA was already released.');

  // Staff prepare v2 and submit.
  await startHandling('cryssa', rec.id);
  rec = row(rec.id);
  rec = await moaAct('cryssa', rec, 'save', {
    fields: { ...rec.moa.fields, signatory: '[TEST] Maria Clara' },
    templateId: rec.moa.templateId,
  });
  assert.equal(rec.moa.status, 'Preparing MOA');
  rec = await moaAct('cryssa', rec, 'generate');
  rec = await moaAct('cryssa', rec, 'submit');
  assert.equal(rec.moa.status, 'MOA awaiting approval');

  // While awaiting approval, owner still downloads v1 and close-revision is refused (409).
  const whileWaitingDl = await callRaw('soa', 'my-clients/' + rec.id + '/moa?download=1');
  const closeWhileWaiting = await moaAct('emerson', rec, 'close-revision', { reason: '[TEST] Too late, already submitted for approval.' }, 409);
  ok('While v2 awaits approval: owner still downloads v1 and close-revision -> 409',
    sha(whileWaitingDl.value) === v1Sha && /waiting for approval/i.test(closeWhileWaiting.error));

  // Approve v2 -> released as <SAME NUMBER> - REV001.pdf!
  rec = await moaAct('emerson', rec, 'decision', { version: 2, action: 'approve', note: '', flags: [] });
  const v2Dl = await callRaw('soa', 'my-clients/' + rec.id + '/moa?download=1');
  const v2Inline = await callRaw('soa', 'my-clients/' + rec.id + '/moa');
  const v2Staff = await callRaw('cryssa', 'inquiries/' + rec.id + '/moa/file?kind=pdf&version=2');
  const v2Name = filenameOf(v2Dl.headers).filename;
  const ownerAfterV2 = (await call('soa', 'my-clients/' + rec.id)).client;
  ok('Carry-over (b): v2 release keeps the SAME running number, counter untouched, ends - 0NNN - REV001.pdf, owner downloads v2, proposal stays locked',
    rec.moa.status === 'MOA released' &&
    rec.moa.number === v1Number &&
    moaCounter() === counterAfterV1 &&
    rec.moa.submissions[1].delivery.filename.endsWith(' - ' + numPad + ' - REV001.pdf') &&
    v2Name.endsWith(' - ' + numPad + ' - REV001.pdf') &&
    filenameOf(v2Dl.headers).cd.startsWith('attachment; filename="') &&
    filenameOf(v2Inline.headers).cd.startsWith('inline; filename="') &&
    sha(v2Dl.value) === sha(v2Staff.value) &&
    sha(v2Dl.value) !== v1Sha &&
    JSON.stringify(row(rec.id).protection) === protectionBefore &&
    ownerAfterV2.moa.status === 'released' &&
    ownerAfterV2.moa.version === 2 &&
    ownerAfterV2.moa.canRequestRevision === true &&
    ownerAfterV2.canRequestRevision === false &&
    ownerAfterV2.moa.revisionRequests[0].status === 'done' &&
    ownerAfterV2.moa.revisionRequests[0].doneVersion === 2 &&
    !!ownerAfterV2.moa.revisionRequests[0].doneAt);
}

// 2. Fallback notification: when moa.preparedBy is absent, every active canPrepareProposal user is notified.
{
  const rec = await releasedMoa('fallback-notify');
  edit(rec.id, r => { delete r.moa.preparedBy; });
  await askRevision('soa', rec.id, { items: ['effectiveDate'], note: '[TEST] Please set the effective date to next month.' }, 201);
  const [cN, jN, eN, zN, oN] = await Promise.all([
    notices('cryssa', rec.id, 'MOA revision requested'),
    notices('jefferson', rec.id, 'MOA revision requested'),
    notices('emerson', rec.id, 'MOA revision requested'),
    notices('zeo', rec.id, 'MOA revision requested'),
    notices('soa', rec.id, 'MOA revision requested'),
  ]);
  ok('When moa.preparedBy is missing, fallback notifies everyone with canPrepareProposal (never the owner)',
    cN.length === 1 && jN.length === 1 && eN.length === 1 && zN.length === 1 && oN.length === 0);
}

// 3. Template revision: validation + pre-selection for staff + saveMoa accepts it + v2 uses new template.
{
  let rec = await releasedMoa('template-rev');
  const currentTplId = rec.moa.submissions[0].generated.templateId;
  const otherTpl = ownerMoaTemplates.find(t => t.id !== currentTplId);
  assert.ok(otherTpl, 'need a second active MOA template different from ' + currentTplId);

  // Validation errors -> 400, nothing written.
  for (const [label, body, pattern] of [
    ['template item without templateId', { items: ['template'], note: NOTE }, /template/i],
    ['templateId without template item', { items: ['signatory'], note: NOTE, templateId: otherTpl.id }, /template/i],
    ['unknown templateId', { items: ['template'], note: NOTE, templateId: 'no-such-moa' }, /listed MOA templates/i],
    ['proposal templateId', { items: ['template'], note: NOTE, templateId: 'd024' }, /listed MOA templates/i],
    ['current MOA templateId', { items: ['template'], note: NOTE, templateId: currentTplId }, /current MOA/i],
  ]) {
    const err = await askRevision('soa', rec.id, body, 400);
    assert.match(err.error, pattern, label + ': ' + err.error);
  }
  ok('Template revision validation (missing templateId, un-ticked template, unknown/proposal/current template) -> 400, nothing written',
    row(rec.id).moa.status === 'MOA released' && row(rec.id).moa.revisionRequests.length === 0);

  // Valid template revision.
  const asked = await askRevision('soa', rec.id, { items: ['template', 'content'], note: '[TEST] Switch to the other active MOA template please.', templateId: otherTpl.id }, 201);
  const saved = row(rec.id);
  ok('Template revision pre-selects the new template for staff while owner currentTemplateId stays on v1 until v2 releases',
    saved.moa.templateId === otherTpl.id &&
    saved.moa.revisionRequests[0].templateId === otherTpl.id &&
    saved.moa.revisionRequests[0].templateName === otherTpl.name &&
    asked.client.moa.currentTemplateId === currentTplId &&
    asked.client.moa.revisionRequests[0].template === otherTpl.name);

  // Staff saves accepting pre-selected template, generates, submits, approves -> v2 releases with new template.
  await startHandling('cryssa', rec.id);
  rec = row(rec.id);
  rec = await moaAct('cryssa', rec, 'save', { fields: rec.moa.fields, templateId: rec.moa.templateId });
  assert.equal(rec.moa.templateId, otherTpl.id);
  rec = await moaAct('cryssa', rec, 'generate');
  rec = await moaAct('cryssa', rec, 'submit');
  rec = await moaAct('emerson', rec, 'decision', { version: 2, action: 'approve', note: '', flags: [] });
  const afterDto = (await call('soa', 'my-clients/' + rec.id)).client;
  ok('Staff saveMoa/generate/release accepts requested template and updates currentTemplateId on v2 release',
    rec.moa.status === 'MOA released' &&
    rec.moa.submissions[1].generated.templateId === otherTpl.id &&
    afterDto.moa.currentTemplateId === otherTpl.id &&
    rec.moa.submissions[1].delivery.filename.includes(' - REV001.pdf'));
}

// 4. Validation (missing/short/long/hidden-char note, bad items, note cleaning), scoping, Division Head on behalf, concurrency.
{
  const rec = await releasedMoa('validation');
  const bad = [
    ['missing items', { note: NOTE }],
    ['empty items', { items: [], note: NOTE }],
    ['unknown item', { items: ['salary'], note: NOTE }],
    ['duplicate items', { items: ['company', 'company'], note: NOTE }],
    ['missing note', { items: ['signatory'] }],
    ['short note (< 10)', { items: ['signatory'], note: 'too short' }],
    ['blank note', { items: ['signatory'], note: '            ' }],
    ['control-only note', { items: ['signatory'], note: '\u0001\u0007\u0008'.repeat(6) }],
    ['note > 2000', { items: ['signatory'], note: 'x'.repeat(2001) }],
    ['bidi RLO in note', { items: ['signatory'], note: 'Please fix \u202e signatory name.' }],
    ['zero-width in note', { items: ['signatory'], note: 'Please fix \u200b signatory name.' }],
    ['extra field', { items: ['signatory'], note: NOTE, status: 'MOA released' }],
  ];
  for (const [label, body] of bad) {
    const err = await askRevision('soa', rec.id, body, 400);
    assert.ok(err.error, label);
  }
  ok('Invalid items, missing/short/long/hidden-char note, extra keys -> 400, nothing written',
    row(rec.id).moa.status === 'MOA released' && row(rec.id).moa.revisionRequests.length === 0);

  // Staff roles and Admin -> 403.
  for (const who of ['cryssa', 'emerson', 'zeo', 'admin']) {
    await askRevision(who, rec.id, { items: ['signatory'], note: NOTE }, 403);
  }
  ok('Staff roles (Employee, Supervisor, Head) and IT Admin calling POST my-clients/:id/moa-revision -> 403',
    row(rec.id).moa.revisionRequests.length === 0);

  // Foreign client & missing client -> indistinguishable 404.
  const missingErr = await askRevision('soa', 'INQ-0000-00000', { items: ['signatory'], note: NOTE }, 404);
  const foreign = await releasedMoa('foreign');
  edit(foreign.id, r => { r.ownerId = 'other-division-soa'; r.ownerAgent = { name: 'Other SOA', email: 'other@example.test', phone: '' }; });
  const foreignSoaErr = await askRevision('soa', foreign.id, { items: ['signatory'], note: NOTE }, 404);
  const foreignDhErr = await askRevision('division-head', foreign.id, { items: ['signatory'], note: NOTE }, 404);
  ok('Other division owner or missing client -> indistinguishable 404 Not found',
    missingErr.error === 'Not found' && foreignSoaErr.error === 'Not found' && foreignDhErr.error === 'Not found' &&
    row(foreign.id).moa.revisionRequests.length === 0);

  // Unreleased MOA -> 409.
  const noMoa = await releasedProposal('no-moa');
  const unrelErr = await askRevision('soa', noMoa.id, { items: ['signatory'], note: NOTE }, 409);
  ok('Unreleased MOA -> 409 Only a released MOA can be revised.',
    unrelErr.error === 'Only a released MOA can be revised.');

  // Note cleaning (keeps \n and \t, drops CR and other controls) + Division Head acting on behalf of SOA.
  const dhRes = await askRevision('division-head', rec.id, {
    items: ['company', 'address', 'signatory', 'designation', 'effectiveDate', 'content'],
    note: '  [TEST] Line one\r\nLine\ttwo\u0000\u0007  ',
  }, 201);
  const afterDh = row(rec.id);
  const dhNotes = await notices('cryssa', rec.id, 'MOA revision requested');
  ok('Division Head acts on behalf of SOA, notice names requester on behalf, note is cleaned (CR/controls stripped, \\n/\\t kept), handledBy unchanged',
    dhRes.client.moa.revisionRequests[0].note === '[TEST] Line one\nLine\ttwo' &&
    afterDh.moa.revisionRequests[0].by === 'division-head' &&
    afterDh.history.at(-1).action.includes('on behalf of SOA') &&
    dhNotes.length === 1 &&
    dhNotes[0].message.startsWith(`${rec.fields.company} · Division Head on behalf of SOA asked to revise the MOA: `) &&
    !afterDh.handledBy.includes('division-head'));

  // Concurrent revision requests -> exactly one 201 and one 409.
  const race = await releasedMoa('race');
  const fire = () => fetch(base + '/api/operations/my-clients/' + race.id + '/moa-revision', {
    method: 'POST',
    headers: { Cookie: sessions.soa, 'Content-Type': 'application/json' },
    body: JSON.stringify({ items: ['address'], note: NOTE }),
  }).then(r => r.status);
  const codes = (await Promise.all([fire(), fire()])).sort();
  ok('Two simultaneous MOA revision requests give exactly one 201 and one 409',
    codes.join() === '201,409' && row(race.id).moa.revisionRequests.length === 1);
}

// 5. Expired protection -> 409 on revision request; proposal stays locked; already-open revision continues to release.
{
  const exp = await releasedMoa('expired');
  const day = 86400000, iso = off => new Date(Date.now() + off).toISOString();
  edit(exp.id, r => { r.protection = { ...r.protection, startedAt: iso(-40 * day), activityAt: iso(-40 * day), expiresAt: iso(-5 * day) }; });
  const expDto = (await call('soa', 'my-clients/' + exp.id)).client;
  const expErr = await askRevision('soa', exp.id, { items: ['signatory'], note: NOTE }, 409);
  ok('Expired protection -> 409 on MOA revision request, canRequestRevision false for both MOA and proposal',
    expDto.moa.canRequestRevision === false &&
    expDto.canRequestRevision === false &&
    expErr.error === 'Protection for this client has ended, so an MOA revision cannot be requested.' &&
    row(exp.id).moa.revisionRequests.length === 0);

  // Protection expires AFTER revision was requested -> owner DTO keeps revision open; staff still finish and release v2.
  let carry = await releasedMoa('expired-mid-rev');
  await askRevision('soa', carry.id, { items: ['designation'], note: '[TEST] Update designation to CEO.' }, 201);
  edit(carry.id, r => { r.protection = { ...r.protection, startedAt: iso(-40 * day), activityAt: iso(-40 * day), expiresAt: iso(-2 * day) }; });
  const carryDto = (await call('soa', 'my-clients/' + carry.id)).client;
  ok('Owner DTO keeps an open MOA revision as open (not lapsed) after protection expires mid-way',
    carryDto.moa.status === 'released' && carryDto.moa.revisionRequests[0].status === 'open');
  await startHandling('cryssa', carry.id);
  carry = row(carry.id);
  carry = await moaAct('cryssa', carry, 'save', { fields: { ...carry.moa.fields, designation: '[TEST] CEO' }, templateId: carry.moa.templateId });
  carry = await moaAct('cryssa', carry, 'generate');
  carry = await moaAct('cryssa', carry, 'submit');
  carry = await moaAct('emerson', carry, 'decision', { version: 2, action: 'approve', note: '', flags: [] });
  ok('Protection expiring while an MOA revision is open still allows staff to finish and release v2',
    carry.moa.status === 'MOA released' && carry.moa.submissions[1].delivery.filename.includes(' - REV001.pdf'));
}

// 6. Close MOA revision without changes (POST inquiries/:id/moa/close-revision):
//    permissions, validation, stale revision, 423 colleague lease, lease clean-up, template/fields restored,
//    reason shown to owner, status returns to MOA released, owner can ask again, refused after v2 returned.
{
  let rec = await releasedMoa('close-rev');
  const v1Tpl = rec.moa.submissions[0].generated.templateId;
  const otherTpl = ownerMoaTemplates.find(t => t.id !== v1Tpl);
  await askRevision('soa', rec.id, { items: ['template', 'signatory'], note: '[TEST] Requesting different template and signatory.', templateId: otherTpl.id }, 201);
  rec = row(rec.id);

  // Permissions -> 403 for Employee, owner, Admin.
  for (const who of ['cryssa', 'soa', 'division-head', 'admin']) {
    await moaAct(who, rec, 'close-revision', { reason: '[TEST] Current MOA already matches the approved terms.' }, 403);
  }
  ok('close-revision -> 403 for Employee, Division Head, SOA and IT Admin', row(rec.id).moa.status === 'MOA revision requested');

  // Validation -> 400 (short, blank, hidden chars, extra key) and stale revision -> 409.
  for (const body of [
    { reason: 'short' },
    { reason: '          ' },
    { reason: '[TEST] Hidden \u202e char reason.' },
    { reason: '[TEST] Valid reason text.', extra: true },
  ]) {
    await moaAct('emerson', rec, 'close-revision', body, 400);
  }
  await call('emerson', 'inquiries/' + rec.id + '/moa/close-revision', { revision: rec.revision - 1, reason: '[TEST] Stale revision attempt.' }, 409);
  ok('close-revision validates reason (10–2000, no hidden chars, strict) and stale revision (409)',
    row(rec.id).moa.status === 'MOA revision requested');

  // Colleague holds lease -> 423; staff save (with notes) moves to Preparing MOA -> after colleague leaves, approver can still close before submit.
  await startHandling('cryssa', rec.id);
  rec = await moaAct('cryssa', row(rec.id), 'save', { fields: { ...rec.moa.fields, signatory: '[TEST] Draft Signatory' }, templateId: otherTpl.id, notes: '[TEST] Draft revision note to clear on close' });
  const heldErr = await moaAct('zeo', rec, 'close-revision', { reason: '[TEST] The current signatory is already correct.' }, 423);
  ok('close-revision returns 423 when a colleague holds the MOA handling lease',
    /colleague is handling/i.test(heldErr.error) && row(rec.id).moa.status === 'Preparing MOA');

  await leaveHandling('cryssa', rec.id);
  await startHandling('zeo', rec.id);
  const closeReason = '[TEST] Current released MOA already satisfies the client terms.';
  const closed = await moaAct('zeo', row(rec.id), 'close-revision', { reason: closeReason });
  const leaseAfter = db.prepare('SELECT COUNT(*) n FROM inquiry_activity WHERE inquiry_id=?').get(rec.id).n;
  const ownerAfterClose = (await call('soa', 'my-clients/' + rec.id)).client;
  const ownerCloseNotes = await notices('soa', rec.id, 'MOA revision closed');
  const staffCloseNotes = await notices('cryssa', rec.id, 'MOA revision closed');
  ok('close-revision returns status to MOA released, restores v1 template/fields, clears notes & lease, shows reason to owner, notifies owner + staff, proposal stays locked',
    closed.moa.status === 'MOA released' &&
    closed.moa.templateId === v1Tpl &&
    closed.moa.fields.signatory === '[TEST] Juan Dela Cruz' &&
    closed.moa.generated === undefined &&
    closed.moa.notes === undefined &&
    closed.moa.revisionRequests[0].status === 'closed' &&
    closed.moa.revisionRequests[0].closedBy === 'zeo' &&
    closed.moa.revisionRequests[0].closedReason === closeReason &&
    leaseAfter === 0 &&
    ownerAfterClose.moa.status === 'released' &&
    ownerAfterClose.moa.canRequestRevision === true &&
    ownerAfterClose.canRequestRevision === false &&
    ownerAfterClose.moa.revisionRequests[0].status === 'closed' &&
    ownerAfterClose.moa.revisionRequests[0].closedReason === closeReason &&
    !!ownerAfterClose.moa.revisionRequests[0].doneAt &&
    !/zeo|cryssa|emerson/.test(JSON.stringify(ownerAfterClose.moa)) &&
    ownerCloseNotes.length === 1 && ownerCloseNotes[0].message.includes(closeReason) &&
    staffCloseNotes.length === 1);

  // Closing again when none is open -> 409.
  await moaAct('emerson', closed, 'close-revision', { reason: '[TEST] Already closed revision.' }, 409);

  // Owner can request another revision after a closed one; if v2 is submitted and returned (MOA needs correction), close-revision -> 409.
  await askRevision('soa', rec.id, { items: ['address'], note: '[TEST] Second revision request after the first was closed.' }, 201);
  await startHandling('cryssa', rec.id);
  let r2 = row(rec.id);
  r2 = await moaAct('cryssa', r2, 'save', { fields: { ...r2.moa.fields, address: '[TEST] New Address' }, templateId: r2.moa.templateId });
  r2 = await moaAct('cryssa', r2, 'generate');
  r2 = await moaAct('cryssa', r2, 'submit');
  r2 = await moaAct('emerson', r2, 'decision', { version: 2, action: 'return', note: '[TEST] Fix formatting.', flags: ['Address'] });
  const afterReturnErr = await moaAct('emerson', r2, 'close-revision', { reason: '[TEST] Try closing after v2 was returned.' }, 409);
  ok('After a closed revision owner may ask again; once v2 was submitted/returned, close-revision -> 409',
    r2.moa.status === 'MOA needs correction' && /already submitted/i.test(afterReturnErr.error));
}

// 7. Controller ruling: client closed via BOR transfer while an MOA revision is open on a released MOA.
{
  const company = '[TEST] MOA REV BOR ' + randomUUID().slice(0, 6);
  let held = await releasedMoa('bor-rev', { company, ownerId: 'division-head', agentName: '[TEST] Agent Alpha', agentPhone: '09170000111' });
  const v1Signatory = held.moa.fields.signatory;
  const v1Tpl = held.moa.templateId;
  assert.equal(v1Signatory, '[TEST] Juan Dela Cruz');
  await askRevision('division-head', held.id, { items: ['signatory'], note: '[TEST] Change signatory before transfer.' }, 201);
  // Staff prepares an undelivered v2 submission so we also verify undelivered attempt cleanup while v1 stays preserved.
  await startHandling('cryssa', held.id);
  held = row(held.id);
  held = await moaAct('cryssa', held, 'save', { fields: { ...held.moa.fields, signatory: '[TEST] Draft Rev Signatory' }, templateId: held.moa.templateId });
  held = await moaAct('cryssa', held, 'generate');
  held = await moaAct('cryssa', held, 'submit');
  assert.equal(held.moa.status, 'MOA awaiting approval');
  assert.equal(held.moa.submissions.length, 2);

  // Add an inactive preparer plus non-preparers to handledBy to verify auto-cancel filters recipients to active canPrepareProposal users.
  const inactiveUser = { id: 'inactive-moa-rev', name: 'Inactive Coordinator', email: 'inactive.moarev@rmc2.local', role: 'Employee', position: 'Coordinator', active: false, canApprove: false };
  db.prepare('INSERT OR REPLACE INTO users(id,data,password) VALUES (?,?,?)').run(inactiveUser.id, JSON.stringify(inactiveUser), 'x');
  edit(held.id, r => { r.moa.handledBy = [...new Set([...(r.moa.handledBy || []), inactiveUser.id, 'soa', 'admin'])]; });

  // Incoming rival client submits BOR and Head approves transfer -> closes `held` as 'transferred'.
  const incoming = (await call('soa', 'intake-fields', {
    fields: {
      company, sector: 'Private', industry: 'Services', address: 'Antipolo City', branch: 'Antipolo',
      requestDate: '2026-12-13', agentName: '[TEST] Agent Beta', agentPhone: '09170000222',
      contactName: 'Contact ' + company, contactEmail: 'contact@example.test', contactPhone: '09985550002',
      contactPosition: 'HR', addressee: 'Contact ' + company, addresseePosition: 'HR',
      requestedPlan: 'Group Plan', existingProvider: 'None', payment: 'Annual', employees: '20',
      dependents: '0', employeeAges: '22-55', dependentAges: 'N/A', hospitals: 'St. Luke’s', dental: 'Smile Dental',
    },
    idempotencyKey: randomUUID(), referenceName: '[TEST] Reference', referencePhone: '0917 555 7788',
  }, 201)).client;
  const pdf = await PDFDocument.create(); pdf.addPage([300, 200]);
  const bor = new FormData();
  bor.set('reference', '[TEST] BOR dated Dec 14, 2026');
  bor.set('file', new File([await pdf.save()], 'bor.pdf'));
  await call('soa', 'my-clients/' + incoming.id + '/bor', bor, 201);
  const pending = row(incoming.id);
  await call('emerson', 'inquiries/' + incoming.id + '/agent-transfer-decision', {
    revision: pending.revision, requestId: pending.agentTransferRequest.id, action: 'approve', note: '[TEST] Verified signed BOR.',
  });

  const closed = row(held.id);
  const staffCancelNotes = await notices('cryssa', held.id, 'MOA revision cancelled');
  const ownerCancelNotes = await notices('division-head', held.id, 'MOA revision cancelled');
  const rawCancelNotice = db.prepare('SELECT data FROM notifications').all()
    .map(r => JSON.parse(r.data))
    .find(n => n.inquiryId === held.id && n.title === 'MOA revision cancelled');
  db.prepare('DELETE FROM users WHERE id=?').run(inactiveUser.id);
  const ownerClosedView = (await call('division-head', 'my-clients/' + held.id)).client;
  ok('Controller ruling (BOR transfer during open MOA revision): revision cancelled, status returns to MOA released, v1 fields/template restored, undelivered v2 dropped, system history added, only active preparers notified MOA revision cancelled',
    closed.status === 'Transferred' &&
    closed.closure?.kind === 'transferred' &&
    closed.moa.status === 'MOA released' &&
    closed.moa.templateId === v1Tpl &&
    closed.moa.fields.signatory === '[TEST] Juan Dela Cruz' &&
    closed.moa.submissions.length === 1 &&
    !!closed.moa.submissions[0].delivery &&
    closed.moa.generated === undefined &&
    closed.moa.revisionRequests[0].status === 'cancelled' &&
    closed.moa.revisionRequests[0].cancelledReason === 'The client was closed.' &&
    closed.moa.revisionRequests[0].closedReason === undefined &&
    closed.history.some(h => h.actorId === 'system' && h.action === 'MOA revision request cancelled automatically: the client was closed.') &&
    staffCancelNotes.length === 1 &&
    staffCancelNotes[0].message === `${company} was transferred, so the MOA revision request was cancelled.` &&
    !!rawCancelNotice && JSON.stringify(rawCancelNotice.recipientIds) === JSON.stringify(['cryssa']) &&
    ownerCancelNotes.length === 0 &&
    ownerClosedView.moa.status === 'released' &&
    ownerClosedView.moa.canRequestRevision === false &&
    ownerClosedView.moa.revisionRequests[0].status === 'lapsed');
}

// 8. Stage D security L2: a Supervisor without approval rights (canApprove: false) can still do non-approver
//    MOA work (GET inquiry, prepare/submit MOA), but is refused (403, record revision unchanged) on all four
//    approver-only MOA routes: close-request, self-release, decision (approve/return), and close-revision.
{
  const tag = randomUUID().slice(0, 6);
  const supUsername = 'supnoapp' + tag;
  const supPassword = 'NonApprovingSup!2026-' + tag;
  const created = await call('emerson', 'create-account', {
    name: '[TEST] Non-Approving Supervisor',
    username: supUsername,
    email: supUsername + '@rmc2.local',
    role: 'Supervisor',
    position: 'Supervisor (No Approval)',
    canApprove: false,
    currentPassword: PASSWORD,
  }, 201);
  assert.equal(created.user.role, 'Supervisor');
  assert.equal(created.user.canApprove, false);

  try {
    await login('non-approver', supUsername, created.temporaryPassword);
    await call('non-approver', 'account-settings', {
      username: supUsername,
      currentPassword: created.temporaryPassword,
      password: supPassword,
    });
    await login('non-approver', supUsername, supPassword);

    let rec = await releasedProposal('non-approver-sup');
    await call('soa', 'my-clients/' + rec.id + '/moa-request', {
      signatory: '[TEST] Juan Dela Cruz',
      designation: '[TEST] President',
      effectiveDate: '',
      note: '',
    }, 201);
    rec = row(rec.id);

    // Non-approver work allowed: read the inquiry via GET inquiries/:id.
    const viewed = await call('non-approver', 'inquiries/' + rec.id);
    ok('Supervisor without approval rights can GET inquiries/:id',
      viewed.inquiry.id === rec.id && viewed.inquiry.moa.status === 'MOA requested');

    // Approver-only route 1: POST inquiries/:id/moa/close-request -> 403, revision unchanged.
    const revBeforeCloseReq = rec.revision;
    const closeReqErr = await moaAct('non-approver', rec, 'close-request', {
      reason: '[TEST] Supervisor without approval rights cannot close MOA request.',
    }, 403);
    ok('Supervisor without approval rights: POST moa/close-request -> 403, revision unchanged',
      /Head or an approving supervisor/i.test(closeReqErr.error) &&
      row(rec.id).revision === revBeforeCloseReq &&
      row(rec.id).moa.status === 'MOA requested' &&
      row(rec.id).moa.requests[0].status === 'open');

    // Non-approver MOA work allowed: prepare (save + generate) the MOA.
    await startHandling('non-approver', rec.id);
    rec = await moaAct('non-approver', row(rec.id), 'save', { fields: rec.moa.fields, templateId: rec.moa.templateId });
    rec = await moaAct('non-approver', rec, 'generate');
    ok('Supervisor without approval rights can prepare (save + generate) an MOA',
      rec.moa.status === 'Preparing MOA' && !!rec.moa.generated);

    // Approver-only route 2: POST inquiries/:id/moa/self-release -> 403, revision unchanged.
    const revBeforeSelfRel = rec.revision;
    const selfRelErr = await moaAct('non-approver', rec, 'self-release', {}, 403);
    ok('Supervisor without approval rights: POST moa/self-release -> 403, revision unchanged',
      /Head or an approving supervisor/i.test(selfRelErr.error) &&
      row(rec.id).revision === revBeforeSelfRel &&
      row(rec.id).moa.status === 'Preparing MOA' &&
      row(rec.id).moa.submissions.length === 0);

    // Non-approver MOA work allowed: submit the MOA for approval.
    rec = await moaAct('non-approver', row(rec.id), 'submit');
    assert.equal(rec.moa.status, 'MOA awaiting approval');

    // Approver-only route 3: POST inquiries/:id/moa/decision (approve & return) -> 403, revision unchanged.
    const revBeforeDecision = rec.revision;
    const approveErr = await moaAct('non-approver', rec, 'decision', { version: 1, action: 'approve', note: '', flags: [] }, 403);
    const returnErr = await moaAct('non-approver', rec, 'decision', { version: 1, action: 'return', note: '[TEST] Cannot return without approval rights.', flags: ['Signatory'] }, 403);
    ok('Supervisor without approval rights: POST moa/decision (approve & return) -> 403, revision unchanged',
      /approval permission/i.test(approveErr.error) &&
      /approval permission/i.test(returnErr.error) &&
      row(rec.id).revision === revBeforeDecision &&
      row(rec.id).moa.status === 'MOA awaiting approval' &&
      row(rec.id).moa.submissions[0].decision === undefined);

    // Head approves v1 and owner requests an MOA revision so close-revision is in an eligible state.
    rec = await moaAct('emerson', rec, 'decision', { version: 1, action: 'approve', note: '', flags: [] });
    await askRevision('soa', rec.id, { items: ['signatory'], note: NOTE }, 201);
    rec = row(rec.id);

    // Approver-only route 4: POST inquiries/:id/moa/close-revision -> 403, revision unchanged.
    const revBeforeCloseRev = rec.revision;
    const closeRevErr = await moaAct('non-approver', rec, 'close-revision', {
      reason: '[TEST] Supervisor without approval rights cannot close MOA revision.',
    }, 403);
    ok('Supervisor without approval rights: POST moa/close-revision -> 403, revision unchanged',
      /Head or an approving supervisor/i.test(closeRevErr.error) &&
      row(rec.id).revision === revBeforeCloseRev &&
      row(rec.id).moa.status === 'MOA revision requested' &&
      row(rec.id).moa.revisionRequests[0].status === 'open');
  } finally {
    await call('emerson', 'users', {
      id: created.user.id,
      active: false,
      role: 'Supervisor',
      canApprove: false,
      currentPassword: PASSWORD,
    });
  }
}

  // 11. Final-fix assertions:
  //   (a) moaPreparedBy projection (I1): B picks up a returned MOA and a v2 revision -> B's Dashboard resume shows it (not A's), list column shows B.
  //   (b) moa.notes cleared on requestMoaRevision (I2).
  //   (c) Owner DTO releaseCount / doneRelease (item 10): return v1 then release v2 (releaseCount 1), revision v3 returned then v4 released (doneRelease 2, file REV001).
  {
    let rec = await releasedProposal('handoff-release-count');
    await call('soa', 'my-clients/' + rec.id + '/moa-request', {
      signatory: '[TEST] Juan Dela Cruz',
      designation: '[TEST] President',
      effectiveDate: '',
      note: '',
    }, 201);
    rec = row(rec.id);

    // Employee A (cryssa) prepares v1 with notes and submits -> Head returns v1.
    await startHandling('cryssa', rec.id);
    rec = await moaAct('cryssa', rec, 'save', { fields: rec.moa.fields, templateId: rec.moa.templateId, notes: '[TEST] v1 approver note' });
    rec = await moaAct('cryssa', rec, 'generate');
    rec = await moaAct('cryssa', rec, 'submit');
    rec = await moaAct('emerson', rec, 'decision', { version: 1, action: 'return', note: '[TEST] Please revise signatory.', flags: ['Signatory'] });

    // Employee B (jefferson) picks up the returned MOA and saves.
    await startHandling('jefferson', rec.id);
    rec = await moaAct('jefferson', rec, 'save', { fields: { ...rec.moa.fields, signatory: '[TEST] Juan Dela Cruz Jr.' }, templateId: rec.moa.templateId, notes: '[TEST] v2 note for first release' });
    const dashBReturned = await view('jefferson', { view: 'Dashboard' });
    const dashAReturned = await view('cryssa', { view: 'Dashboard' });
    const listReturned = await view('emerson', { view: 'Inquiries', filter: 'MOA' });
    const rowReturned = listReturned.inquiries.find(i => i.id === rec.id);
    ok('I1 returned MOA handoff: B saves -> B Dashboard resume shows it (not A), list moaPreparedBy is B',
      dashBReturned.resume.some(i => i.id === rec.id) &&
      !dashAReturned.resume.some(i => i.id === rec.id) &&
      rowReturned?.moaPreparedBy === 'jefferson');

    // B generates & submits v2; Head approves -> first release (internal v2, releaseCount 1, no REV suffix).
    rec = await moaAct('jefferson', rec, 'generate');
    rec = await moaAct('jefferson', rec, 'submit');
    const awaitingRow = (await view('emerson', { view: 'Inquiries', filter: 'MOA' })).inquiries.find(i => i.id === rec.id);
    assert.equal(awaitingRow?.moaPreparedBy, 'jefferson');
    rec = await moaAct('emerson', rec, 'decision', { version: 2, action: 'approve', note: '', flags: [] });
    const ownerFirst = (await call('soa', 'my-clients/' + rec.id)).client;
    ok('Item 10 first release after return: owner DTO has version 2, releaseCount 1, filename has no REV suffix',
      ownerFirst.moa.version === 2 &&
      ownerFirst.moa.releaseCount === 1 &&
      !/REV\d{3}/.test(rec.moa.submissions[1].delivery.filename));

    // Owner requests MOA revision -> I2: moa.notes from v2 must be cleared!
    await askRevision('soa', rec.id, { items: ['designation'], note: '[TEST] Update the signatory designation.' }, 201);
    ok('I2 requestMoaRevision clears stale moa.notes', row(rec.id).moa.notes === undefined);

    // Employee A (cryssa) picks up the v2 revision (when jefferson submitted the previous version!) and saves -> A's Dashboard resume shows it (not B's), list shows A.
    await startHandling('cryssa', rec.id);
    rec = await moaAct('cryssa', row(rec.id), 'save', { fields: { ...row(rec.id).moa.fields, designation: '[TEST] Managing Director' }, templateId: row(rec.id).moa.templateId });
    const dashARev = await view('cryssa', { view: 'Dashboard' });
    const dashBRev = await view('jefferson', { view: 'Dashboard' });
    const listRev = await view('emerson', { view: 'Inquiries', filter: 'MOA' });
    const rowRev = listRev.inquiries.find(i => i.id === rec.id);
    ok('I1 revision handoff: A picks up revision after B submitted v2 -> A Dashboard resume shows it (not B), list moaPreparedBy is A',
      dashARev.resume.some(i => i.id === rec.id) &&
      !dashBRev.resume.some(i => i.id === rec.id) &&
      rowRev?.moaPreparedBy === 'cryssa');

    // A submits v3 -> Head returns v3 -> A fixes & submits v4 -> Head approves v4 -> doneRelease 2, releaseCount 2, file REV001!
    rec = await moaAct('cryssa', rec, 'generate');
    rec = await moaAct('cryssa', rec, 'submit');
    assert.equal(rec.moa.submissions.at(-1).notes, '', 'v3 submission has empty notes (stale v2 note cleared)');
    rec = await moaAct('emerson', rec, 'decision', { version: 3, action: 'return', note: '[TEST] One more tweak.', flags: ['Designation'] });
    await startHandling('cryssa', rec.id);
    rec = await moaAct('cryssa', row(rec.id), 'save', { fields: { ...row(rec.id).moa.fields, designation: '[TEST] Executive Director' }, templateId: row(rec.id).moa.templateId });
    rec = await moaAct('cryssa', rec, 'generate');
    rec = await moaAct('cryssa', rec, 'submit');
    rec = await moaAct('emerson', rec, 'decision', { version: 4, action: 'approve', note: '', flags: [] });
    const ownerSecond = (await call('soa', 'my-clients/' + rec.id)).client;
    const revEntry = ownerSecond.moa.revisionRequests[0];
    ok('Item 10 revision released after return: releaseCount 2, version 4, doneVersion 4, doneRelease 2, file ends REV001.pdf',
      ownerSecond.moa.releaseCount === 2 &&
      ownerSecond.moa.version === 4 &&
      revEntry.status === 'done' &&
      revEntry.doneVersion === 4 &&
      revEntry.doneRelease === 2 &&
      rec.moa.submissions[3].delivery.filename.endsWith(' - REV001.pdf'));
  }

  ok('No outbox emails were created', db.prepare('SELECT COUNT(*) n FROM outbox').get().n === outboxBefore);
process.stdout.write(`\n${checks.length} checks passed.\n`);
