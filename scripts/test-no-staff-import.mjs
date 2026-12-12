// No staff imports (PO 2026-12-11, portal-round Task 10): inquiries come only through Division Head / SOA Submit inquiry
// unless RMC2_STAFF_IMPORT=on.
//
// In-process (default, no server needed):
//   node scripts/test-no-staff-import.mjs
//
// Live HTTP against an isolated QA server on 5190 / 5194 / 5195:
//   Switch OFF (default):
//     RMC2_TEST_URL=http://127.0.0.1:5194 RMC2_DATA_DIR=$PWD/test-results/no-staff-import/qa-data node scripts/test-no-staff-import.mjs
//   Switch ON (server started with RMC2_STAFF_IMPORT=on):
//     RMC2_TEST_URL=http://127.0.0.1:5194 RMC2_DATA_DIR=$PWD/test-results/no-staff-import/qa-data RMC2_EXPECT_STAFF_IMPORT=on node scripts/test-no-staff-import.mjs
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import ExcelJS from 'exceljs';
import { setup } from './feedback-harness.mjs';

const EXACT_OFF = 'Inquiries are filed by Division Heads and SOAs in their portal.';
const REF = { referenceName: '[TEST] No-staff-import Ref', referencePhone: '0917 555 8899' };
const source = file => readFileSync(path.resolve(file), 'utf8');

function countFiles(dir) {
  if (!existsSync(dir)) return 0;
  let total = 0;
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) total += countFiles(full);
    else total++;
  }
  return total;
}

let seq = 0;
const sampleFields = (company, extra = {}) => ({
  company,
  sector: 'Private',
  industry: 'Services',
  address: 'Antipolo City',
  branch: 'Antipolo',
  requestDate: '2026-12-11',
  agentName: '[TEST] Agent ' + (++seq),
  agentEmail: `agent.${seq}@example.test`,
  agentPhone: '0917' + String(3000000 + seq * 7919).slice(-7),
  contactName: 'Contact ' + company,
  contactEmail: 'contact@example.test',
  contactPhone: '09985550001',
  contactPosition: 'HR',
  addressee: 'Contact ' + company,
  addresseePosition: 'HR',
  requestedPlan: 'Group',
  existingProvider: 'None',
  payment: 'Annual',
  employees: '25',
  dependents: '0',
  employeeAges: '22-50',
  dependentAges: 'N/A',
  hospitals: 'St. Luke’s',
  dental: 'Smile Dental',
  ...extra,
});

async function runSourceChecks(pass) {
  const app = source('app/operations-app.tsx');
  // Dashboard "Import agent form" button must be gated on staffImport (not bare canImportInquiry)
  assert.ok(!/\{canImportInquiry\(user\)&&<button[^>]*>[^<]*<Upload[^>]*\/>Import agent form/.test(app), 'Dashboard Import agent form button must not render on bare canImportInquiry(user)');
  assert.ok(/staffImport/.test(app) && /Import agent form/.test(app), 'operations-app.tsx gates Import agent form behind staffImport');
  // Staff InquiryEntry modal must be gated on staffImport
  assert.ok(!/\{intakeOpen&&<Modal title="Import/.test(app), 'Import modal must not render on bare intakeOpen without staffImport gate');
  assert.ok(/InquiryEntry variant="staff"/.test(app), 'staff InquiryEntry remains inside gated modal');
  // RequestsPage receive staffImport-gated create/import flags
  assert.ok(!/<RequestsPage\b[^>]*canCreate=\{canImportInquiry\(user\)\}/.test(app), 'RequestsPage canCreate must not pass bare canImportInquiry(user)');
  pass('operations-app.tsx gates Dashboard button, import modal and Requests create actions on staffImport');

  const list = source('app/operations-inquiry-list.tsx');
  assert.ok(!/group==='inquiries'&&canImportInquiry\(user\)&&<button/.test(list), 'Inquiries header Import agent form button must not render on bare canImportInquiry(user)');
  assert.ok(/staffImport/.test(list) && /Import agent form/.test(list), 'operations-inquiry-list.tsx gates header Import agent form button on staffImport');
  pass('operations-inquiry-list.tsx gates Inquiries header Import agent form button on staffImport');

  const table = source('app/operations-inquiry-table.tsx');
  assert.ok(!/Import an agent form to start/i.test(table), 'operations-inquiry-table.tsx no longer tells staff to import an agent form');
  assert.ok(/Division Heads and SOAs/i.test(table), 'operations-inquiry-table.tsx empty hint explains Division Heads and SOAs file inquiries in their portal');
  pass('operations-inquiry-table.tsx empty-state hint updated');

  const requests = source('app/operations-requests.tsx');
  assert.ok(/canImport\s*=\s*false/.test(requests), 'RequestsPage attachment import button defaults off (canImport = false)');
  assert.ok(/canCreate\s*=\s*false/.test(requests), 'RequestsPage create-from-email button defaults off (canCreate = false)');
  assert.ok(!/\{m\.state === 'new' && <button className="ops-btn primary"[^>]*onClick=\{\(\) => void importForm/.test(requests), 'RequestsPage attachment Create inquiry button is gated on canImport');
  assert.ok(/\{m\.state === 'new' && canImport && <button/.test(requests), 'RequestsPage gates attachment Create inquiry button on canImport');
  assert.ok(/\{typing && canCreate && <Modal/.test(requests), 'RequestsPage gates Create inquiry from this email modal on canCreate');
  pass('operations-requests.tsx hides both attachment import and create-from-email actions unless enabled');

  const workspace = source('app/operations-workspace.tsx');
  const match = workspace.match(/const canChangeOwner\s*=\s*([^;]+);/);
  assert.ok(match, 'operations-workspace.tsx defines canChangeOwner');
  assert.ok(/!record\.ownerId/.test(match[1]), 'canChangeOwner requires !record.ownerId so linked records never show OwnerPicker');
  assert.ok(/canSetInquiryOwner\(user\)/.test(match[1]) && /canApproveProposal\(user\)/.test(match[1]) && /!record\.protection/.test(match[1]), 'canChangeOwner keeps role and protection rules for unlinked records');
  assert.ok(/\{canChangeOwner\?/.test(workspace) && workspace.includes('<OwnerPicker'), 'OwnerPicker only renders inside canChangeOwner branch');
  pass('operations-workspace.tsx shows OwnerPicker only when !record.ownerId and keeps unlinked role rules');

  const route = source('app/api/operations/[[...path]]/route.ts');
  assert.ok(/staffImportOn/.test(route), 'API route checks staffImportOn()');
  pass('API route imports and checks staffImportOn()');
}

async function runInProcess() {
  const t = await setup('no-staff-import', { staffImport: false });
  delete process.env.RMC2_STAFF_IMPORT;

  const [staffImport, mailConfig, service, inbound, forms, largeFiles, fileStore, ownerView] = await Promise.all([
    'staff-import', 'mail-config', 'service', 'inbound', 'forms', 'large-files', 'file-store', 'owner-view',
  ].map(t.load));

  const cryssa = t.user('cryssa'), head = t.user('emerson'), zeo = t.user('zeo'), admin = t.user('admin');
  const soa = t.user('soa'), dh = t.user('division-head');
  const db = t.db;
  const inquiryCount = async () => Number((await db.get('SELECT COUNT(*) AS n FROM inquiries')).n);
  const attachCount = () => countFiles(path.join(process.env.RMC2_DATA_DIR, 'attachments'));

  const expect403 = async (promise, label) => {
    let caught;
    try { await promise; } catch (error) { caught = error; }
    assert.ok(caught, label + ': expected 403 error');
    assert.equal(caught.status, 403, label + ': status was ' + caught.status + ' (' + caught.message + ')');
    assert.equal(caught.message, EXACT_OFF, label + ': wrong message');
  };

  // 1. Switch parsing + MailStatus exposure
  for (const val of [undefined, '', 'off', 'false', '0', '1', 'true', 'yes']) {
    if (val === undefined) delete process.env.RMC2_STAFF_IMPORT;
    else process.env.RMC2_STAFF_IMPORT = val;
    assert.equal(staffImport.staffImportOn(), false, `RMC2_STAFF_IMPORT=${String(val)} must be off`);
    assert.equal(mailConfig.mailStatus().staffImport, false, `mailStatus().staffImport for ${String(val)}`);
  }
  for (const val of ['on', 'ON', ' On ', '\ton\n']) {
    process.env.RMC2_STAFF_IMPORT = val;
    assert.equal(staffImport.staffImportOn(), true, `RMC2_STAFF_IMPORT=${JSON.stringify(val)} must be on`);
    assert.equal(mailConfig.mailStatus().staffImport, true, `mailStatus().staffImport for ${JSON.stringify(val)}`);
  }
  delete process.env.RMC2_STAFF_IMPORT;
  t.pass('staffImportOn() and mailStatus().staffImport match RMC2_STAFF_IMPORT=on (trimmed, case-insensitive)');

  // Seed an inbound message with a valid Excel attachment for importInbound / createFromInbound checks
  const makeInbound = async company => {
    const id = randomUUID();
    const xlsx = Buffer.from(await forms.sampleForm(sampleFields(company)));
    const key = `inbound/${id}/0-form.xlsx`;
    await fileStore.files().put(key, xlsx, { contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', mode: 'replace' });
    const rec = {
      id,
      messageId: `<${id}@example.test>`,
      receivedAt: new Date().toISOString(),
      storedAt: new Date().toISOString(),
      from: 'agent.inbound@example.test',
      fromName: 'Agent Inbound',
      replyTo: '',
      subject: 'Franchise form ' + company,
      snippet: 'Attached form for ' + company,
      text: 'Attached form for ' + company,
      attachments: [{ name: 'form.xlsx', type: 'xlsx', size: xlsx.length, key }],
      auth: { spf: 'pass', dkim: 'pass', dmarc: 'pass', aligned: true },
      state: 'new',
    };
    await db.run('INSERT INTO inbound_messages (id,message_id,received_at,state,data) VALUES (?,?,?,?,?)', id, rec.messageId, rec.receivedAt, rec.state, JSON.stringify(rec));
    return id;
  };
  const inboundId1 = await makeInbound('[TEST] Inbound Import Co');
  const inboundId2 = await makeInbound('[TEST] Inbound Create Co');

  // 2. With switch OFF: every staff intake/import/inbound-create path gets 403 with exact copy and writes nothing
  const beforeInquiries = await inquiryCount();
  const beforeFiles = attachCount();
  const xlsxBytes = new Uint8Array(await forms.sampleForm(sampleFields('[TEST] Blocked Staff Upload')));
  const makeFile = name => new File([xlsxBytes], name, { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });

  for (const staffUser of [cryssa, head, zeo, admin]) {
    await expect403(service.intake(staffUser, makeFile('staff.xlsx'), 'agent@example.test'), `intake(${staffUser.role})`);
    await expect403(service.intakeFields(staffUser, { fields: sampleFields('[TEST] Blocked Typed ' + staffUser.role), idempotencyKey: randomUUID() }), `intakeFields(${staffUser.role})`);
  }
  // Even a malformed/partial staff intakeFields payload gets 403 (not 400) while off
  await expect403(service.intakeFields(cryssa, { fields: { company: '' } }), 'intakeFields(cryssa, partial)');

  // Staff large-file upload path (transfer/up + resolveUploads -> intake)
  const uploadId = Date.now() + '-' + randomUUID() + '/large-form.xlsx';
  const transferKey = 'transfer/up/' + cryssa.id + '/' + uploadId;
  await fileStore.files().put(transferKey, Buffer.from(xlsxBytes), { contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', mode: 'replace' });
  const uploadForm = new FormData();
  uploadForm.append('file__upload', uploadId);
  uploadForm.append('file__name', 'large-form.xlsx');
  uploadForm.append('sender', 'large.agent@example.test');
  const resolved = await largeFiles.resolveUploads(cryssa, uploadForm);
  const resolvedFile = resolved.get('file');
  assert.ok(resolvedFile instanceof File, 'resolveUploads reconstructed file');
  await expect403(service.intake(cryssa, resolvedFile, String(resolved.get('sender') || '')), 'large-file resolveUploads -> intake(cryssa)');

  // Inbound email import (both manual and automatic) + inbound create-from-email
  await expect403(inbound.importInbound(cryssa, inboundId1, 0, false), 'inbound.importInbound(manual)');
  await expect403(inbound.importInbound(cryssa, inboundId1, 0, true), 'inbound.importInbound(automatic)');
  await expect403(inbound.createFromInbound(cryssa, inboundId2, { fields: sampleFields('[TEST] Blocked Inbound Create'), idempotencyKey: randomUUID() }), 'inbound.createFromInbound');

  assert.equal((await db.get('SELECT state FROM inbound_messages WHERE id=?', inboundId1)).state, 'new', 'inbound message 1 stays new');
  assert.equal((await db.get('SELECT state FROM inbound_messages WHERE id=?', inboundId2)).state, 'new', 'inbound message 2 stays new');
  assert.equal(await inquiryCount(), beforeInquiries, 'no inquiries written while switch is off');
  assert.equal(attachCount(), beforeFiles, 'no attachment files written while switch is off');
  t.pass('Switch OFF: staff intake, intake-fields, large-file intake, email import, and inbound create-from-email all return 403 with exact copy and write nothing');

  // 3. Owner Submit inquiry still works while switch is off
  const ownerTyped = await service.intakeFields(soa, { fields: sampleFields('[TEST] Owner Typed Off'), idempotencyKey: randomUUID(), ...REF });
  assert.equal(ownerTyped.ownerId, soa.id);
  const ownerDto = await ownerView.ownerIntakeResult(ownerTyped);
  assert.equal(ownerDto.client.id, ownerTyped.id);

  const ownerUploaded = await service.intake(dh, makeFile('owner-form.xlsx'), dh.email, { extras: REF });
  assert.equal(ownerUploaded.ownerId, dh.id);
  t.pass('Switch OFF: Division Head and SOA Submit inquiry (typed and file upload) still succeed and link to the owner');

  // 4. With RMC2_STAFF_IMPORT=on, staff import works as before
  process.env.RMC2_STAFF_IMPORT = 'on';
  assert.equal(mailConfig.mailStatus().staffImport, true);
  const staffUpload = await service.intake(cryssa, makeFile('staff-on.xlsx'), 'staff.on@example.test');
  assert.match(staffUpload.id, /^INQ-\d{4}-\d{5}$/);
  assert.equal(staffUpload.ownerId, undefined);
  const staffTyped = await service.intakeFields(cryssa, { fields: sampleFields('[TEST] Staff Typed On'), idempotencyKey: randomUUID() });
  assert.match(staffTyped.id, /^INQ-\d{4}-\d{5}$/);
  const fromEmailImport = await inbound.importInbound(cryssa, inboundId1, 0, false);
  assert.match(fromEmailImport.id, /^INQ-\d{4}-\d{5}$/);
  const fromEmailCreate = await inbound.createFromInbound(cryssa, inboundId2, { fields: sampleFields('[TEST] Staff Inbound Create On'), idempotencyKey: randomUUID() });
  assert.match(fromEmailCreate.id, /^INQ-\d{4}-\d{5}$/);
  // Role checks stay intact when on: Head still cannot import
  assert.equal(await t.status(service.intake(head, makeFile('head-on.xlsx'), 'head@example.test')), 403);
  t.pass('Switch ON: staff intake, intake-fields, email import, and inbound create-from-email work as before (Head still refused)');

  // 5. Source checks
  await runSourceChecks(t.pass);
  console.log(`\n${t.checks.length} in-process checks passed.`);
}

async function runHttp() {
  const base = process.env.RMC2_TEST_URL.replace(/\/$/, '');
  assert.match(base, /^http:\/\/(127\.0\.0\.1|localhost):(5190|5194|5195)$/, 'Use an isolated localhost QA instance on port 5190, 5194 or 5195.');
  const dataDir = path.resolve(process.env.RMC2_DATA_DIR || 'test-results/no-staff-import/qa-data');
  const expectOn = (process.env.RMC2_EXPECT_STAFF_IMPORT || '').trim().toLowerCase() === 'on';
  const sessions = {}, checks = [];
  const pass = name => { checks.push(name); console.log('PASS ' + name); };

  async function call(user, route, body, expected = 200) {
    const response = await fetch(base + '/api/operations/' + route, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        ...(sessions[user] ? { Cookie: sessions[user] } : {}),
        ...(body instanceof FormData || body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: body === undefined ? undefined : body instanceof FormData ? body : JSON.stringify(body),
    });
    if (route === 'login' && response.ok) sessions[user] = response.headers.get('set-cookie').split(';')[0];
    const value = (response.headers.get('content-type') || '').includes('json') ? await response.json() : Buffer.from(await response.arrayBuffer());
    assert.equal(response.status, expected, `${user} ${route}: got ${response.status}, expected ${expected}: ${Buffer.isBuffer(value) ? '<binary>' : JSON.stringify(value)}`);
    return value;
  }

  for (const [id, email] of [['cryssa', 'cryssa@rmc2.local'], ['emerson', 'emerson@rmc2.local'], ['soa', 'soa@rmc2.local'], ['division-head', 'divisionhead@rmc2.local']]) {
    await call(id, 'login', { email, password: 'Rmc2Local!2026' });
  }

  // Bootstrap and workspace expose mail.staffImport
  const boot = await call('cryssa', 'bootstrap');
  const ws = await call('cryssa', 'workspace?view=Dashboard');
  assert.equal(boot.mail?.staffImport, expectOn, 'bootstrap mail.staffImport');
  assert.equal(ws.mail?.staffImport, expectOn, 'workspace mail.staffImport');
  pass(`HTTP bootstrap & workspace expose mail.staffImport === ${expectOn}`);

  // Build a fresh unique Excel form from sample-form
  const sampleBuf = await call('cryssa', 'sample-form');
  const makeXlsx = async company => {
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(sampleBuf);
    const sheet = book.worksheets[0];
    sheet.getCell('B10').value = company;
    sheet.getCell('D14').value = company;
    sheet.getCell('B21').value = company;
    sheet.getCell('D16').value = '[TEST] Agent ' + company.slice(-6);
    sheet.getCell('D18').value = '0917' + String(1000000 + Math.floor(Math.random() * 8000000));
    return Buffer.from(await book.xlsx.writeBuffer());
  };

  // Seed two inbound messages in the QA DB for HTTP inbound import / create tests
  const db = new DatabaseSync(path.join(dataDir, 'rmc2.sqlite'));
  db.exec('PRAGMA busy_timeout=5000');
  const seedInbound = async company => {
    const id = randomUUID();
    const bytes = await makeXlsx(company);
    const key = `inbound/${id}/0-form.xlsx`;
    const dest = path.join(dataDir, key);
    await mkdir(path.dirname(dest), { recursive: true });
    await writeFile(dest, bytes);
    const rec = {
      id,
      messageId: `<${id}@http.example.test>`,
      receivedAt: new Date().toISOString(),
      storedAt: new Date().toISOString(),
      from: 'agent.http@example.test',
      fromName: 'Agent HTTP',
      replyTo: '',
      subject: 'HTTP inbound ' + company,
      snippet: 'HTTP test',
      text: 'HTTP test',
      attachments: [{ name: 'form.xlsx', type: 'xlsx', size: bytes.length, key }],
      auth: { spf: 'pass', dkim: 'pass', dmarc: 'pass', aligned: true },
      state: 'new',
    };
    db.prepare('INSERT INTO inbound_messages (id,message_id,received_at,state,data) VALUES (?,?,?,?,?)').run(id, rec.messageId, rec.receivedAt, rec.state, JSON.stringify(rec));
    return id;
  };
  const inbImportId = await seedInbound('[TEST] HTTP Inbound Import ' + randomUUID());
  const inbCreateId = await seedInbound('[TEST] HTTP Inbound Create ' + randomUUID());

  const countInquiries = () => Number(db.prepare('SELECT COUNT(*) AS n FROM inquiries').get().n);
  const countAttachments = () => countFiles(path.join(dataDir, 'attachments'));

  if (!expectOn) {
    const beforeInq = countInquiries();
    const beforeAtt = countAttachments();

    // POST intake (direct file upload) by Employee and Head -> 403 exact copy
    for (const who of ['cryssa', 'emerson']) {
      const form = new FormData();
      form.append('file', new File([await makeXlsx('[TEST] HTTP Blocked ' + who + ' ' + randomUUID())], 'blocked.xlsx'));
      form.append('sender', 'blocked@example.test');
      const res = await call(who, 'intake', form, 403);
      assert.equal(res.error, EXACT_OFF);
    }

    // Staff large-file upload to POST intake (file__upload reference) -> 403 exact copy
    const uploadId = Date.now() + '-' + randomUUID() + '/large.xlsx';
    const transferPath = path.join(dataDir, 'transfer/up/cryssa', uploadId);
    await mkdir(path.dirname(transferPath), { recursive: true });
    await writeFile(transferPath, await makeXlsx('[TEST] HTTP Large Blocked ' + randomUUID()));
    const largeForm = new FormData();
    largeForm.append('file__upload', uploadId);
    largeForm.append('file__name', 'large.xlsx');
    largeForm.append('sender', 'large@example.test');
    const largeRes = await call('cryssa', 'intake', largeForm, 403);
    assert.equal(largeRes.error, EXACT_OFF);

    // POST intake-fields by Employee and Head -> 403 exact copy
    for (const who of ['cryssa', 'emerson']) {
      const res = await call(who, 'intake-fields', { fields: sampleFields('[TEST] HTTP Blocked Typed ' + who + ' ' + randomUUID()), idempotencyKey: randomUUID() }, 403);
      assert.equal(res.error, EXACT_OFF);
    }

    // POST inbound/:id/import -> 403 exact copy
    const inbImp = await call('cryssa', `inbound/${inbImportId}/import`, { index: 0 }, 403);
    assert.equal(inbImp.error, EXACT_OFF);
    assert.equal(db.prepare('SELECT state FROM inbound_messages WHERE id=?').get(inbImportId).state, 'new');

    // POST inbound/:id/create -> 403 exact copy
    const inbCr = await call('cryssa', `inbound/${inbCreateId}/create`, { fields: sampleFields('[TEST] HTTP Blocked InbCreate ' + randomUUID()), idempotencyKey: randomUUID() }, 403);
    assert.equal(inbCr.error, EXACT_OFF);
    assert.equal(db.prepare('SELECT state FROM inbound_messages WHERE id=?').get(inbCreateId).state, 'new');

    assert.equal(countInquiries(), beforeInq, 'HTTP switch OFF: inquiry count unchanged');
    assert.equal(countAttachments(), beforeAtt, 'HTTP switch OFF: attachment file count unchanged');
    pass('HTTP switch OFF: staff intake, large-file intake, intake-fields, inbound import, and inbound create all return 403 with exact copy and write nothing');

    // Owner Submit inquiry still returns 201 linked to owner
    const ownerTyped = await call('soa', 'intake-fields', { fields: sampleFields('[TEST] HTTP Owner Typed ' + randomUUID()), idempotencyKey: randomUUID(), ...REF }, 201);
    assert.ok(ownerTyped.client?.id);
    const savedTyped = JSON.parse(db.prepare('SELECT data FROM inquiries WHERE id=?').get(ownerTyped.client.id).data);
    assert.equal(savedTyped.ownerId, 'soa');

    const ownerForm = new FormData();
    ownerForm.append('file', new File([await makeXlsx('[TEST] HTTP Owner File ' + randomUUID())], 'owner.xlsx'));
    ownerForm.append('referenceName', REF.referenceName);
    ownerForm.append('referencePhone', REF.referencePhone);
    const ownerFile = await call('division-head', 'intake', ownerForm, 201);
    assert.ok(ownerFile.client?.id);
    const savedFile = JSON.parse(db.prepare('SELECT data FROM inquiries WHERE id=?').get(ownerFile.client.id).data);
    assert.equal(savedFile.ownerId, 'division-head');
    pass('HTTP switch OFF: owner Submit inquiry (intake-fields and intake) returns 201 and links to the owner');
  } else {
    // Switch ON: staff import works as before
    const form = new FormData();
    form.append('file', new File([await makeXlsx('[TEST] HTTP Staff On Upload ' + randomUUID())], 'staff-on.xlsx'));
    form.append('sender', 'staff.on@example.test');
    const up = await call('cryssa', 'intake', form, 201);
    assert.ok(up.inquiry?.id);

    const typed = await call('cryssa', 'intake-fields', { fields: sampleFields('[TEST] HTTP Staff On Typed ' + randomUUID()), idempotencyKey: randomUUID() }, 201);
    assert.ok(typed.inquiry?.id);

    const inbImp = await call('cryssa', `inbound/${inbImportId}/import`, { index: 0 }, 201);
    assert.ok(inbImp.inquiry?.id);

    const inbCr = await call('cryssa', `inbound/${inbCreateId}/create`, { fields: sampleFields('[TEST] HTTP Staff On InbCreate ' + randomUUID()), idempotencyKey: randomUUID() }, 201);
    assert.ok(inbCr.inquiry?.id);

    const ownerTyped = await call('soa', 'intake-fields', { fields: sampleFields('[TEST] HTTP Owner On ' + randomUUID()), idempotencyKey: randomUUID(), ...REF }, 201);
    assert.ok(ownerTyped.client?.id);
    pass('HTTP switch ON: staff intake, intake-fields, inbound import, inbound create, and owner Submit inquiry all return 201');
  }

  db.close();
  await runSourceChecks(pass);
  console.log(`\n${checks.length} HTTP checks passed.`);
}

if (process.env.RMC2_TEST_URL) await runHttp();
else await runInProcess();
