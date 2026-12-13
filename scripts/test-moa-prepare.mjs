// MOA flow Task 6: staff preparation, checks, attachment, approval, self-release, leases and release smoke.
// Isolated QA server only (never .data, never online; LibreOffice required):
//   rm -rf test-results/moa-prepare/qa-data; RMC2_DATA_DIR=$PWD/test-results/moa-prepare/qa-data RMC2_SEED_DEMO=1 RMC2_STAFF_IMPORT=on RMC2_OFFICE_EXECUTABLE=/Applications/LibreOffice.app/Contents/MacOS/soffice node node_modules/next/dist/bin/next dev -p 5195 -H 127.0.0.1
//   RMC2_TEST_URL=http://127.0.0.1:5195 node scripts/test-moa-prepare.mjs
// RMC2_PROPOSAL_EMAIL must be unset (off). Fixtures are [TEST] records only.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import zlib from 'node:zlib';
import ExcelJS from 'exceljs';
import PizZip from 'pizzip';
import { PDFDocument, StandardFonts } from 'pdf-lib';

const base = process.env.RMC2_TEST_URL || 'http://127.0.0.1:5195';
if (!/^http:\/\/(127\.0\.0\.1|localhost):(5190|5194|5195)$/.test(base)) throw new Error('Use an isolated localhost QA instance on port 5190, 5194 or 5195.');
const data = path.resolve(process.env.RMC2_DATA_DIR || 'test-results/moa-prepare/qa-data');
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
const startHandling = (user, id, expected = 200) => call(user, 'inquiries/' + id + '/activity', { tab: tabs[user] ??= randomUUID(), action: 'start' }, expected);
const leaveHandling = (user, id) => call(user, 'inquiries/' + id + '/activity', { tab: tabs[user] ??= randomUUID(), action: 'leave' });
const notices = async (user, id, title) => (await call(user, 'bootstrap')).notifications.filter(n => n.inquiryId === id && (!title || n.title === title));
const login = user => call(user, 'login', { email: user === 'division-head' ? 'divisionhead@rmc2.local' : user + '@rmc2.local', password: PASSWORD });

async function textPdf(label, pages = 2) {
  const doc = await PDFDocument.create(), font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < pages; i++) doc.addPage().drawText('[TEST] Attached MOA ' + label + ' page ' + (i + 1), { x: 50, y: 700, size: 14, font });
  return Buffer.from(await doc.save());
}
function png() {
  const chunk = (type, body) => {
    const length = Buffer.alloc(4); length.writeUInt32BE(body.length);
    const typed = Buffer.concat([Buffer.from(type), body]), crc = Buffer.alloc(4);
    crc.writeUInt32BE(zlib.crc32(typed));
    return Buffer.concat([length, typed, crc]);
  };
  const width = 16, height = 16, raw = Buffer.alloc((width * 3 + 1) * height, 0x90);
  for (let y = 0; y < height; y++) raw[y * (width * 3 + 1)] = 0;
  const header = Buffer.alloc(13); header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
async function scannedPdf() {
  const doc = await PDFDocument.create(), image = await doc.embedPng(png());
  for (let i = 0; i < 2; i++) doc.addPage([595, 842]).drawImage(image, { x: 0, y: 0, width: 595, height: 842 });
  return Buffer.from(await doc.save());
}
function attachForm(revision, bytes, name = '[TEST] moa.pdf') {
  const form = new FormData();
  form.append('revision', String(revision));
  form.append('file', new File([bytes], name, { type: 'application/pdf' }));
  return form;
}
const attachMoa = async (user, record, bytes, name = '[TEST] moa.pdf', expected = 200) => {
  const res = await call(user, 'inquiries/' + record.id + '/moa/attach', attachForm(record.revision, bytes, name), expected);
  return expected === 200 ? res.inquiry : res;
};
const docxText = buf => new PizZip(buf).file('word/document.xml').asText().replace(/<[^>]+>/g, '');

for (const user of ['cryssa', 'emerson', 'zeo', 'soa', 'division-head']) await login(user);
const db = new DatabaseSync(path.join(data, 'rmc2.sqlite')); db.exec('PRAGMA busy_timeout=5000');
const row = id => JSON.parse(db.prepare('SELECT data FROM inquiries WHERE id=?').get(id).data);
const edit = (id, change) => { const rec = row(id); change(rec); db.prepare('UPDATE inquiries SET data=? WHERE id=?').run(JSON.stringify(rec), id); };
const outboxBefore = db.prepare('SELECT COUNT(*) n FROM outbox').get().n;
const sample = await call('cryssa', 'sample-form');
const manilaMonth = new Intl.DateTimeFormat('en-PH', { month: 'long', year: 'numeric', timeZone: 'Asia/Manila' }).format(new Date());

async function releasedClient(label, templateId = 'd024') {
  const book = new ExcelJS.Workbook(); await book.xlsx.load(sample);
  const company = '[TEST] MOA prepare ' + label + ' ' + randomUUID().slice(0, 6);
  for (const cell of ['B10', 'D14', 'B21']) book.worksheets[0].getCell(cell).value = company;
  book.worksheets[0].getCell('G7').value = '0917' + String(Math.floor(1000000 + Math.random() * 8999999));
  const form = new FormData();
  form.append('file', new File([await book.xlsx.writeBuffer()], 'moa-prepare.xlsx'));
  form.append('sender', label.replace(/\W/g, '') + '.' + randomUUID().slice(0, 6) + '@example.test');
  form.append('ownerId', 'soa');
  let record = (await call('cryssa', 'intake', form, 201)).inquiry;
  await startHandling('cryssa', record.id);
  record = (await call('cryssa', 'inquiries/' + record.id + '/save', {
    revision: record.revision,
    fields: { ...record.fields, employeeAges: '25–58', dependents: '0', payment: 'Annual', division: 'Division 4', branch: 'Antipolo' },
    templateId, notes: '', email: record.email, emailOverrides: [],
  })).inquiry;
  record = await act('cryssa', record, 'generate');
  record = await act('cryssa', record, 'submit');
  await leaveHandling('cryssa', record.id);
  record = await act('emerson', record, 'decision', { version: 1, action: 'approve', note: '', flags: [] });
  return record;
}
async function requestMoa(id, extra = {}) {
  await call('soa', 'my-clients/' + id + '/moa-request', { signatory: '[TEST] Juan Dela Cruz', designation: '[TEST] President', effectiveDate: '', note: '', ...extra }, 201);
  return row(id);
}

// Snapshot Monitoring for cryssa BEFORE MOA work (we check after that MOA work adds no proposals).
const monBefore = await call('emerson', 'monitoring/proposals/employee?user=cryssa&range=day');

// 1. Handling lease on Sent + active MOA, 423 carry-over, save cleaning, generate, Word download, submit, return, resubmit v2, Supervisor approve (release smoke).
{
  let rec = await releasedClient('main');
  const protectionBefore = JSON.stringify(rec.protection);
  rec = await requestMoa(rec.id);

  // Employee starts handling the Sent record with active MOA.
  const started = await startHandling('cryssa', rec.id);
  ok('Employee can start handling an MOA on a Sent record (lease granted)', started.handling === true && started.activity.some(a => a.userId === 'cryssa'));
  ok('History shows Started handling MOA (and does not add a second Started handling)', row(rec.id).history.some(h => h.action === 'Started handling MOA' && h.actorId === 'cryssa') && row(rec.id).history.filter(h => h.action === 'Started handling' && h.actorId === 'cryssa').length === 1);

  // Carry-over: Employee holds MOA lease -> Head close-request -> 423.
  const lockedClose = await moaAct('emerson', row(rec.id), 'close-request', { reason: 'Client is not ready yet' }, 423);
  ok('Employee holds the MOA lease -> Head close-request -> 423', /colleague is handling/i.test(lockedClose.error));

  // Carry-over security: saveMoa refuses bidi / zero-width characters, cleans multiline/control chars.
  const bidiErr = await moaAct('cryssa', row(rec.id), 'save', { fields: { ...rec.moa.fields, signatory: 'Bad\u202eName' }, templateId: rec.moa.templateId }, 400);
  ok('saveMoa refuses bidi/zero-width characters', /hidden direction or zero-width/i.test(bidiErr.error));

  rec = await moaAct('cryssa', row(rec.id), 'save', {
    fields: { ...rec.moa.fields, signatory: '  Dr. Maria\n\tSantos\u0007  ', designation: 'Managing Director' },
    templateId: rec.moa.templateId,
    notes: 'Prepared for review',
  });
  ok('First save moves MOA requested -> Preparing MOA, cleans single-line fields, adds user to handledBy, keeps MoaRequest open',
    rec.moa.status === 'Preparing MOA' && rec.moa.fields.signatory === 'Dr. Maria Santos' && rec.moa.handledBy.includes('cryssa') && rec.moa.requests[0].status === 'open');

  // Generate MOA package.
  rec = await moaAct('cryssa', rec, 'generate');
  ok('generateMoa builds docx + pdf and stores current Manila signingMonth',
    !!rec.moa.generated && rec.moa.generated.signingMonth === manilaMonth && rec.moa.generated.docx.startsWith('generated/') && rec.moa.generated.pdf.endsWith('.pdf') && rec.moa.requests[0].status === 'open');

  // Download Word draft (staff only).
  const wordRes = await callRaw('cryssa', 'inquiries/' + rec.id + '/moa/word');
  const wordText = docxText(wordRes.value);
  ok('GET inquiries/:id/moa/word returns 200 .docx containing account name and signatory',
    wordRes.headers.get('content-type').includes('wordprocessingml.document') &&
    /MOA draft\.docx/.test(wordRes.headers.get('content-disposition') || '') &&
    wordText.includes(rec.moa.fields.company) && wordText.includes('Dr. Maria Santos'));
  const ownerAttachBytes = await textPdf('owner-403');
  for (const ownerUser of ['soa', 'division-head']) {
    await call(ownerUser, 'inquiries/' + rec.id + '/moa/word', undefined, 403);
    await call(ownerUser, 'inquiries/' + rec.id + '/moa/file?kind=pdf', undefined, 403);
    await moaAct(ownerUser, rec, 'save', { fields: rec.moa.fields, templateId: rec.moa.templateId }, 403);
    await moaAct(ownerUser, rec, 'generate', {}, 403);
    await attachMoa(ownerUser, rec, ownerAttachBytes, '[TEST] owner.pdf', 403);
    await moaAct(ownerUser, rec, 'remove-attachment', {}, 403);
    await moaAct(ownerUser, rec, 'submit', {}, 403);
    await moaAct(ownerUser, rec, 'decision', { version: 1, action: 'approve', note: '', flags: [] }, 403);
    await moaAct(ownerUser, rec, 'self-release', {}, 403);
  }
  ok('Owners (soa and division-head) get 403 on every staff MOA GET and POST route');

  // Staff file GET validation + download.
  const pdfRes = await callRaw('cryssa', 'inquiries/' + rec.id + '/moa/file?kind=pdf');
  const docxRes = await callRaw('cryssa', 'inquiries/' + rec.id + '/moa/file?kind=docx');
  ok('GET inquiries/:id/moa/file returns draft PDF and DOCX', pdfRes.value.subarray(0, 5).toString('latin1') === '%PDF-' && docxRes.value.subarray(0, 2).toString('latin1') === 'PK');
  await call('cryssa', 'inquiries/' + rec.id + '/moa/file?kind=exe', undefined, 400);
  await call('cryssa', 'inquiries/' + rec.id + '/moa/file?kind=pdf&version=0', undefined, 400);
  await call('cryssa', 'inquiries/' + rec.id + '/moa/file?kind=pdf&version=-1', undefined, 400);
  ok('GET inquiries/:id/moa/file validates kind and positive integer version');

  // Submit v1.
  rec = await moaAct('cryssa', rec, 'submit');
  ok('submitMoa -> MOA awaiting approval, version 1, MoaRequest stays open, warnings include Verify Signatory',
    rec.moa.status === 'MOA awaiting approval' && rec.moa.submissions.length === 1 && rec.moa.submissions[0].version === 1 &&
    rec.moa.requests[0].status === 'open' && rec.moa.submissions[0].warnings.some(w => w.startsWith('Verify Signatory:')));
  ok('Approvers receive MOA awaiting approval notice', (await notices('emerson', rec.id, 'MOA awaiting approval')).length === 1 && (await notices('zeo', rec.id, 'MOA awaiting approval')).length === 1);

  // Return without a note -> 400.
  await moaAct('emerson', rec, 'decision', { version: 1, action: 'return', note: '   ', flags: [] }, 400);
  // Head returns v1 with a note -> MOA needs correction, Employee notified.
  rec = await moaAct('emerson', rec, 'decision', { version: 1, action: 'return', note: 'Please update the designation.', flags: ['Designation'] });
  ok('Head returns MOA with note -> MOA needs correction, MoaRequest stays open, Employee notified',
    rec.moa.status === 'MOA needs correction' && rec.moa.returnNote === 'Please update the designation.' &&
    rec.moa.requests[0].status === 'open' && (await notices('cryssa', rec.id, 'MOA needs correction')).length === 1);

  // Resubmit v2.
  await startHandling('cryssa', rec.id);
  rec = await moaAct('cryssa', rec, 'save', { fields: { ...rec.moa.fields, designation: 'Chief Executive Officer' }, templateId: rec.moa.templateId });
  rec = await moaAct('cryssa', rec, 'generate');
  rec = await moaAct('cryssa', rec, 'submit');
  ok('Resubmit produces v2 in MOA awaiting approval', rec.moa.status === 'MOA awaiting approval' && rec.moa.submissions.length === 2 && rec.moa.submissions[1].version === 2);

  // Supervisor with approval approves v2 -> released!
  rec = await moaAct('zeo', rec, 'decision', { version: 2, action: 'approve', note: '', flags: [] });
  const delivery = rec.moa.submissions[1].delivery;
  ok('Approving Supervisor releases MOA: status MOA released, running number assigned, delivery filename formatted, request done, protection and proposal status untouched',
    rec.moa.status === 'MOA released' && rec.status === 'Sent' &&
    typeof rec.moa.number === 'number' && rec.moa.number >= 1 &&
    !!delivery && delivery.mode === 'in-app' && /^RMC2 - MOA - DIV4 - ANTIPOLO - BUREAUHEALTH - .+ - \d{4}\.pdf$/.test(delivery.filename) &&
    rec.moa.requests[0].status === 'done' && !!rec.moa.requests[0].doneAt &&
    JSON.stringify(rec.protection) === protectionBefore);
  ok('Owner and submitter receive MOA released notices',
    (await notices('soa', rec.id, 'MOA released')).length === 1 && (await notices('cryssa', rec.id, 'MOA released')).length === 1);
  const verPdf = await callRaw('cryssa', 'inquiries/' + rec.id + '/moa/file?kind=pdf&version=2');
  ok('GET inquiries/:id/moa/file?kind=pdf&version=2 returns released PDF', verPdf.value.subarray(0, 5).toString('latin1') === '%PDF-');

  // Proposal Monitoring for cryssa must not count MOA work as a new proposal (only the 1 proposal fixture we created above, no extra!).
  const monAfter = await call('emerson', 'monitoring/proposals/employee?user=cryssa&range=day');
  const moaTimeline = monAfter.proposals.find(p => p.inquiryId === rec.id);
  ok('Proposal Monitoring does not count MOA handling/submission/release as proposal work',
    monAfter.summary.created === monBefore.summary.created + 1 &&
    monAfter.summary.sent === monBefore.summary.sent + 1 &&
    !!moaTimeline && moaTimeline.events.filter(e => e.kind === 'started').length === 1 && moaTimeline.events.filter(e => e.kind === 'submitted').length === 1);
}

// 2. Attach path: text PDF -> Attached MOA warning; generate refused while attached; docx refused; remove-attachment; scanned PDF -> no readable text (does not block).
{
  let rec = await releasedClient('attach');
  rec = await requestMoa(rec.id);
  // Permission/lease check before PDF inspection: not holding lease with garbage bytes -> 423, not 400!
  await attachMoa('cryssa', rec, Buffer.from('not-a-pdf'), 'bad.pdf', 423);
  ok('attachMoa checks lease before PDF inspection (423 instead of 400)');

  await startHandling('cryssa', rec.id);
  const oversized = Buffer.alloc(15 * 1024 * 1024 + 1, 0x20);
  oversized.write('%PDF-1.4\n', 0, 'latin1');
  const tooLargeErr = await attachMoa('cryssa', rec, oversized, '[TEST] too-large.pdf', 400);
  ok('attachMoa refuses PDFs over 15 MB', tooLargeErr.error === 'The PDF must be 15 MB or smaller.');

  const pdf = await textPdf('readable');
  rec = await attachMoa('cryssa', rec, pdf, '[TEST] Final MOA.pdf');
  ok('attachMoa stores attached PDF with text=yes and label Attached MOA',
    rec.moa.generated?.renderer === 'attached' && rec.moa.generated.attached?.text === 'yes' && rec.moa.generated.attached.sha256 === sha(pdf) && rec.moa.status === 'Preparing MOA');
  const genRefused = await moaAct('cryssa', rec, 'generate', {}, 409);
  ok('generateMoa refuses when an attachment is in use', /Use the template instead/.test(genRefused.error));
  await call('cryssa', 'inquiries/' + rec.id + '/moa/file?kind=docx', undefined, 404);
  ok('GET inquiries/:id/moa/file?kind=docx refused for attached MOA (404)');
  const gotPdf = await callRaw('cryssa', 'inquiries/' + rec.id + '/moa/file?kind=pdf');
  ok('GET inquiries/:id/moa/file?kind=pdf returns exact attached bytes', sha(gotPdf.value) === sha(pdf));

  rec = await moaAct('cryssa', rec, 'submit');
  ok('Attached text PDF submit warnings include Attached MOA',
    rec.moa.submissions[0].warnings.some(w => w.includes('Attached MOA — review the attached PDF itself')) &&
    !rec.moa.submissions[0].warnings.some(w => w.includes('no readable text')));

  // Return -> remove attachment -> attach scanned (no-text) PDF -> submit does not block, includes AI check warning.
  rec = await moaAct('emerson', rec, 'decision', { version: 1, action: 'return', note: 'Attach scanned copy for test.', flags: [] });
  await startHandling('cryssa', rec.id);
  rec = await moaAct('cryssa', rec, 'remove-attachment');
  ok('removeMoaAttachment clears the attached PDF', !rec.moa.generated);
  const scan = await scannedPdf();
  rec = await attachMoa('cryssa', rec, scan, '[TEST] Scanned MOA.pdf');
  ok('Scanned PDF attaches with text=none', rec.moa.generated?.attached?.text === 'none');
  rec = await moaAct('cryssa', rec, 'submit');
  ok('Scanned PDF submit does not block and includes AI check did not run: no readable text',
    rec.moa.status === 'MOA awaiting approval' && rec.moa.submissions[1].warnings.includes('AI check did not run: no readable text'));
}

// 3. Plan mismatch: CorpoShield MOA (m008) on a BureauHealth proposal (d024).
{
  let rec = await releasedClient('mismatch', 'd024');
  rec = await requestMoa(rec.id);
  await startHandling('cryssa', rec.id);
  rec = await moaAct('cryssa', rec, 'save', { fields: rec.moa.fields, templateId: 'm008' });
  rec = await moaAct('cryssa', rec, 'generate');
  rec = await moaAct('cryssa', rec, 'submit');
  ok('CorpoShield MOA on BureauHealth proposal produces plan-mismatch warning',
    rec.moa.submissions[0].warnings.some(w => w === "MOA plan (Total CorpoShield) differs from the released proposal's plan (BureauHealth 7K & 5K)"));
}

// 4. Own work: Head prepares and self-releases -> no approval step, other approvers get Released without a second approval.
{
  let rec = await releasedClient('self-release');
  rec = await requestMoa(rec.id);
  await startHandling('cryssa', rec.id);
  await moaAct('cryssa', rec, 'self-release', {}, 403);
  await leaveHandling('cryssa', rec.id);
  ok('Employee cannot self-release an MOA (403)');

  await startHandling('emerson', rec.id);
  rec = await moaAct('emerson', rec, 'save', { fields: rec.moa.fields, templateId: rec.moa.templateId });
  rec = await moaAct('emerson', rec, 'generate');
  rec = await moaAct('emerson', rec, 'self-release');
  ok('Head self-releases own MOA directly to MOA released without a second approval',
    rec.moa.status === 'MOA released' && !!rec.moa.submissions[0].delivery &&
    (await notices('zeo', rec.id, 'MOA awaiting approval')).length === 0 &&
    (await notices('zeo', rec.id, 'Released without a second approval')).length === 1 &&
    (await notices('emerson', rec.id, 'Released without a second approval')).length === 0);

  // Own work by an approving Supervisor (not the Head) via self-release.
  let sup = await releasedClient('sup-self-release');
  sup = await requestMoa(sup.id);
  await startHandling('zeo', sup.id);
  sup = await moaAct('zeo', sup, 'save', { fields: sup.moa.fields, templateId: sup.moa.templateId });
  sup = await moaAct('zeo', sup, 'generate');
  sup = await moaAct('zeo', sup, 'self-release');
  ok('Approving Supervisor self-releases own MOA directly to MOA released without a second approval',
    sup.moa.status === 'MOA released' && !!sup.moa.submissions[0].delivery &&
    (await notices('emerson', sup.id, 'MOA awaiting approval')).length === 0 &&
    (await notices('emerson', sup.id, 'Released without a second approval')).length === 1 &&
    (await notices('zeo', sup.id, 'Released without a second approval')).length === 0);

  // Own work through the normal decision route (submit -> approve own v1 via decision, not self-release).
  let ownDec = await releasedClient('own-decision');
  ownDec = await requestMoa(ownDec.id);
  await startHandling('zeo', ownDec.id);
  ownDec = await moaAct('zeo', ownDec, 'save', { fields: ownDec.moa.fields, templateId: ownDec.moa.templateId });
  ownDec = await moaAct('zeo', ownDec, 'generate');
  ownDec = await moaAct('zeo', ownDec, 'submit');
  ownDec = await moaAct('zeo', ownDec, 'decision', { version: 1, action: 'approve', note: '', flags: [] });
  ok('Approving Supervisor approves own submitted MOA via normal decision route (own-work audit + other approver notified)',
    ownDec.moa.status === 'MOA released' && !!ownDec.moa.submissions[0].delivery &&
    ownDec.history.some(h => h.action === 'Prepared and released MOA v1 — no second approval' && h.actorId === 'zeo') &&
    (await notices('emerson', ownDec.id, 'Released without a second approval')).length === 1 &&
    (await notices('zeo', ownDec.id, 'Released without a second approval')).length === 0);

  // Colleague's prepared MOA released by an approver via self-release: preparer notified, colleague-release audit wording, other approvers notified.
  let col = await releasedClient('colleague-release');
  col = await requestMoa(col.id);
  await startHandling('cryssa', col.id);
  col = await moaAct('cryssa', col, 'save', { fields: col.moa.fields, templateId: col.moa.templateId });
  col = await moaAct('cryssa', col, 'generate');
  await leaveHandling('cryssa', col.id);
  await startHandling('emerson', col.id);
  col = await moaAct('emerson', col, 'self-release');
  const cryssaNotices = await notices('cryssa', col.id, 'MOA released');
  ok("Approver releasing a colleague's prepared MOA: colleague notified, audit says colleague's MOA, other approvers notified",
    col.moa.status === 'MOA released' && !!col.moa.submissions[0].delivery &&
    col.history.some(h => h.action === "Released a colleague's MOA without a second approval" && h.actorId === 'emerson') &&
    !col.history.some(h => /Prepared and released/.test(h.action)) &&
    cryssaNotices.length === 1 && cryssaNotices[0].message.includes(col.moa.fields.company) &&
    (await notices('soa', col.id, 'MOA released')).length === 1 &&
    (await notices('zeo', col.id, 'Released without a second approval')).length === 1 &&
    (await notices('emerson', col.id, 'Released without a second approval')).length === 0 &&
    (await notices('emerson', col.id, 'MOA released')).length === 0);
}

// 5. Owner cancel race vs staff approve (and vs staff submit) -> 409.
{
  let rec = await releasedClient('cancel-approve');
  rec = await requestMoa(rec.id);
  await startHandling('cryssa', rec.id);
  rec = await moaAct('cryssa', rec, 'save', { fields: rec.moa.fields, templateId: rec.moa.templateId });
  rec = await moaAct('cryssa', rec, 'generate');
  rec = await moaAct('cryssa', rec, 'submit');
  const stale = rec;
  await call('soa', 'my-clients/' + rec.id + '/moa-cancel', {});
  await moaAct('emerson', stale, 'decision', { version: 1, action: 'approve', note: '', flags: [] }, 409);
  ok('Owner cancels while MOA awaiting approval -> later approve gets 409', row(rec.id).moa.status === 'Not requested');

  // Also owner cancel while Preparing MOA -> later submit gets 409.
  rec = await requestMoa(rec.id);
  await startHandling('cryssa', rec.id);
  rec = await moaAct('cryssa', rec, 'save', { fields: rec.moa.fields, templateId: rec.moa.templateId });
  rec = await moaAct('cryssa', rec, 'generate');
  const stalePrep = rec;
  await call('soa', 'my-clients/' + rec.id + '/moa-cancel', {});
  await moaAct('cryssa', stalePrep, 'submit', {}, 409);
  ok('Owner cancels while Preparing MOA -> later submit gets 409', row(rec.id).moa.status === 'Not requested');
}

// 6. d023 client (no MOA template): generate -> 400; word -> 400; attach -> submit -> approve works with no plan warning.
{
  let rec = await releasedClient('d023', 'd023');
  rec = await requestMoa(rec.id);
  assert.equal(rec.moa.templateId, '', 'd023 request has empty templateId');
  await startHandling('cryssa', rec.id);
  const genErr = await moaAct('cryssa', rec, 'generate', {}, 400);
  ok('d023 client (no MOA template): generate -> 400 Choose an MOA template, or attach a PDF.', genErr.error === 'Choose an MOA template, or attach a PDF.');
  const wordErr = await call('cryssa', 'inquiries/' + rec.id + '/moa/word', undefined, 400);
  ok('d023 client: Word download -> 400 Choose an MOA template, or attach a PDF.', wordErr.error === 'Choose an MOA template, or attach a PDF.');

  rec = await attachMoa('cryssa', rec, await textPdf('d023'), '[TEST] d023 MOA.pdf');
  rec = await moaAct('cryssa', rec, 'submit');
  ok('d023 client: attach -> submit has no plan-mismatch warning', !rec.moa.submissions[0].warnings.some(w => /MOA plan/.test(w)));
  rec = await moaAct('emerson', rec, 'decision', { version: 1, action: 'approve', note: '', flags: [] });
  ok('d023 client: approve releases with proposal plan family and running number',
    rec.moa.status === 'MOA released' && /BUREAUHEALTH/.test(rec.moa.submissions[0].delivery.filename) && rec.moa.number >= 2);
}

// 7. Signing month mismatch: stale signingMonth refuses both self-release (before submit) and decision approve.
{
  let rec = await releasedClient('signing-month');
  rec = await requestMoa(rec.id);
  await startHandling('emerson', rec.id);
  rec = await moaAct('emerson', rec, 'save', { fields: rec.moa.fields, templateId: rec.moa.templateId });
  rec = await moaAct('emerson', rec, 'generate');
  edit(rec.id, r => { r.moa.generated.signingMonth = 'January 2020'; });
  const selfErr = await moaAct('emerson', row(rec.id), 'self-release', {}, 409);
  ok('Signing month from earlier month -> self-release refuses cleanly without submitting',
    selfErr.error === 'The month changed since this MOA was generated. Generate it again before approving.' &&
    row(rec.id).moa.status === 'Preparing MOA' && row(rec.id).moa.submissions.length === 0);
  await leaveHandling('emerson', rec.id);

  await startHandling('cryssa', rec.id);
  rec = await moaAct('cryssa', row(rec.id), 'generate');
  rec = await moaAct('cryssa', rec, 'submit');
  edit(rec.id, r => { r.moa.submissions[0].generated.signingMonth = 'January 2020'; });
  const err = await moaAct('emerson', rec, 'decision', { version: 1, action: 'approve', note: '', flags: [] }, 409);
  ok('Signing month from earlier month -> approve refuses with the month message',
    err.error === 'The month changed since this MOA was generated. Generate it again before approving.');
}

// 8. Expired protection mid-MOA: non-MOA paths (progress report) still get 409, while MOA lease/save/generate/submit/approve still work.
{
  let rec = await releasedClient('expired');
  rec = await requestMoa(rec.id);
  const day = 86400000, iso = offset => new Date(Date.now() + offset).toISOString();
  edit(rec.id, r => { r.protection = { ...r.protection, startedAt: iso(-40 * day), activityAt: iso(-40 * day), expiresAt: iso(-10 * day) }; });
  const expiredProtection = JSON.stringify(row(rec.id).protection);

  const prForm = new FormData();
  prForm.append('reference', '[TEST] PR-EXPIRED');
  prForm.append('summary', '[TEST] Progress report filed after protection expired while MOA is active.');
  const prErr = await call('soa', 'my-clients/' + rec.id + '/progress-report', prForm, 409);
  ok('Expired protection mid-MOA: owner POST my-clients/:id/progress-report returns 409 (archived refusal preserved)',
    /archived/i.test(prErr.error) && (row(rec.id).progressReports || []).length === 0);

  const started = await startHandling('cryssa', rec.id);
  ok('Expired protection mid-MOA: Employee can still start handling', started.handling === true);
  rec = await moaAct('cryssa', row(rec.id), 'save', { fields: row(rec.id).moa.fields, templateId: row(rec.id).moa.templateId });
  rec = await moaAct('cryssa', rec, 'generate');
  rec = await moaAct('cryssa', rec, 'submit');
  rec = await moaAct('emerson', rec, 'decision', { version: 1, action: 'approve', note: '', flags: [] });
  ok('Expired protection mid-MOA: preparation and release succeed without touching protection',
    rec.moa.status === 'MOA released' && JSON.stringify(rec.protection) === expiredProtection);
}

// 9. LAST: Template changed after generate (on a throwaway staged MOA) -> submit refuses, regenerate succeeds, change while awaiting approval refuses approve.
{
  const moaCatalog = JSON.parse(readFileSync('resources/private/moa-catalog.json', 'utf8'));
  const baseDocx = readFileSync(moaCatalog[0].file);
  const mutateDocx = (buf, tag) => {
    const zip = new PizZip(buf), xml = zip.file('word/document.xml').asText(), at = xml.lastIndexOf('<w:sectPr');
    zip.file('word/document.xml', xml.slice(0, at) + `<w:p><w:r><w:t>TEST throwaway ${tag}</w:t></w:r></w:p>` + xml.slice(at));
    return zip.generate({ type: 'nodebuffer' });
  };
  const stageForm = (buf, extra = {}) => {
    const f = new FormData();
    for (const [k, v] of Object.entries({ family: '[TEST] Throwaway MOA', variant: 'Standard', sector: 'All', annualOnly: 'false', kind: 'moa', proposalTemplateIds: 'd024', description: '[TEST] Throwaway.', ...extra })) f.set(k, v);
    f.set('file', new File([buf], 'throwaway-moa.docx'));
    return f;
  };
  const staged1 = await call('emerson', 'template-upload', stageForm(mutateDocx(baseDocx, 'v1')), 201);
  const pub1 = (await call('emerson', 'template-publish', { id: staged1.id, reviewed: true, kind: 'moa' })).template;

  let rec = await releasedClient('template-changed');
  rec = await requestMoa(rec.id);
  await startHandling('cryssa', rec.id);
  rec = await moaAct('cryssa', rec, 'save', { fields: rec.moa.fields, templateId: pub1.id });
  rec = await moaAct('cryssa', rec, 'generate');

  // Head publishes v2 of the throwaway MOA while the draft is open.
  const staged2 = await call('emerson', 'template-upload', stageForm(mutateDocx(baseDocx, 'v2'), { templateId: pub1.id, expectedHash: pub1.sourceHash }), 201);
  const pub2 = (await call('emerson', 'template-publish', { id: staged2.id, reviewed: true, kind: 'moa' })).template;

  const submitRefused = await moaAct('cryssa', rec, 'submit', {}, 400);
  ok('Template changed after generate -> submit refuses with exact sourceHash message',
    submitRefused.error === 'The MOA template changed after this draft was generated. Generate the MOA again before submitting.');

  // Regenerating picks up the new version and submits cleanly.
  rec = await moaAct('cryssa', rec, 'generate');
  rec = await moaAct('cryssa', rec, 'submit');
  ok('Regenerating after template change succeeds and submits', rec.moa.status === 'MOA awaiting approval' && rec.moa.submissions[0].generated.sourceHash === pub2.sourceHash);

  // Head publishes v3 while MOA is awaiting approval -> approve refuses (never releases old bytes silently).
  const staged3 = await call('emerson', 'template-upload', stageForm(mutateDocx(baseDocx, 'v3'), { templateId: pub2.id, expectedHash: pub2.sourceHash }), 201);
  const pub3 = (await call('emerson', 'template-publish', { id: staged3.id, reviewed: true, kind: 'moa' })).template;
  const approveRefused = await moaAct('emerson', rec, 'decision', { version: 1, action: 'approve', note: '', flags: [] }, 409);
  ok('Template changed while awaiting approval -> approve refuses (never releases old bytes)',
    approveRefused.error === 'The MOA template changed after this version was generated. Return it and generate again before approving.');

  // Retired moa.templateId -> attachMoa refuses with submitMoa's exact 400 message before storing the upload.
  let retiredRec = await releasedClient('attach-retired');
  retiredRec = await requestMoa(retiredRec.id);
  await startHandling('cryssa', retiredRec.id);
  retiredRec = await moaAct('cryssa', retiredRec, 'save', { fields: retiredRec.moa.fields, templateId: pub3.id, notes: '[TEST] notes to clear on close' });
  await call('emerson', 'template-active', { id: pub3.id, kind: 'moa', expectedHash: pub3.sourceHash, active: false });
  const attachRetired = await attachMoa('cryssa', retiredRec, await textPdf('retired-tpl'), '[TEST] Retired.pdf', 400);
  ok('attachMoa refuses an inactive/retired moa.templateId (400 with submitMoa message) before storing the upload',
    attachRetired.error === 'Choose an available MOA template, or clear the template for an attached PDF.' &&
    row(retiredRec.id).moa.generated === undefined);
  await leaveHandling('cryssa', retiredRec.id);
  const closedRetired = await moaAct('emerson', row(retiredRec.id), 'close-request', { reason: '[TEST] Closing to verify notes reset.' });
  ok('closeMoaRequest clears moa.notes via discardOpenMoaAttempt', closedRetired.moa.notes === undefined);
}

ok('No outbox emails were created during any MOA step', db.prepare('SELECT COUNT(*) n FROM outbox').get().n === outboxBefore);
process.stdout.write(`\n${checks.length} checks passed.\n`);
