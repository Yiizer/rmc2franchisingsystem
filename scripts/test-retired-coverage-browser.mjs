// Closes every still-live behaviour gap from the 15 retired pre-revamp browser suites (PO 2026-12-13; see scripts/retired/README.md).
// Run against a fresh isolated QA server on port 5194 started with:
//   RMC2_DATA_DIR=$PWD/test-results/retired-coverage/qa-data RMC2_SEED_DEMO=1 RMC2_STAFF_IMPORT=on \
//   RMC2_RESOURCES_DIR=/Users/rein/Documents/Projects/rmc2franchisingsystem/resources/private \
//   RMC2_OFFICE_EXECUTABLE=/Applications/LibreOffice.app/Contents/MacOS/soffice \
//   node node_modules/next/dist/bin/next start -p 5194 -H 127.0.0.1
//   RMC2_TEST_URL=http://127.0.0.1:5194 RMC2_DATA_DIR=$PWD/test-results/retired-coverage/qa-data \
//   RMC2_BROWSER_EXECUTABLE="/Applications/Brave Browser.app/Contents/MacOS/Brave Browser" \
//   node scripts/test-retired-coverage-browser.mjs
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import ExcelJS from 'exceljs';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { chromium } from 'playwright-core';
import { navigate } from './revamp-navigation.mjs';

const base = (process.env.RMC2_TEST_URL || 'http://127.0.0.1:5194').replace(/\/$/, '');
assert.match(base, /^http:\/\/(?:127\.0\.0\.1|localhost):(5190|5194|5195)$/, 'Use an isolated localhost QA server on port 5190, 5194 or 5195.');
const out = path.resolve('test-results/retired-coverage');
const dataDir = path.resolve(process.env.RMC2_DATA_DIR || path.join(out, 'qa-data'));
assert.notEqual(dataDir, path.resolve('.data'), 'Never run this against the working .data directory.');
await mkdir(out, { recursive: true });

const executablePath = process.env.RMC2_BROWSER_EXECUTABLE || [
  '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
].find(existsSync);
assert.ok(executablePath, 'No Chromium-based browser found. Set RMC2_BROWSER_EXECUTABLE.');

const PASSWORD = 'Rmc2Local!2026';
const checks = [];
const errors = [];
const pass = label => { checks.push(label); console.log('PASS ' + label); };
const sha = bytes => createHash('sha256').update(bytes).digest('hex');

function contrastRatio(fg, bg) {
  const lum = rgb => rgb.match(/[\d.]+/g).slice(0, 3).map(Number).map(n => n / 255)
    .map(n => (n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4))
    .reduce((sum, n, i) => sum + n * [0.2126, 0.7152, 0.0722][i], 0);
  const a = lum(fg);
  const b = lum(bg);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

const browser = await chromium.launch({ executablePath, headless: true });
const openContexts = [];

async function loginCtx(email, viewport = { width: 1540, height: 980 }) {
  const ctx = await browser.newContext({ viewport, reducedMotion: 'reduce' });
  ctx.setDefaultTimeout(90000);
  openContexts.push(ctx);
  const res = await ctx.request.post(base + '/api/operations/login', { data: { email, password: PASSWORD } });
  assert.ok(res.ok(), 'login ' + email + ' -> ' + res.status());
  return ctx;
}

async function newPage(ctx, who) {
  const page = await ctx.newPage();
  page.on('pageerror', err => errors.push(who + ': ' + err.message));
  return page;
}

async function openInquiry(page, id, view = 'Inquiries') {
  await navigate(page, view);
  if (view === 'Inquiries') {
    const allTab = page.locator('.dir-status-filters').getByRole('button', { name: /^All\b/ });
    if (await allTab.count()) await allTab.click();
  }
  await page.getByLabel('Search inquiries').fill(id);
  const row = page.locator('.ops-inq-table tbody tr[role="link"]').filter({ hasText: id }).first();
  await row.waitFor();
  await row.click();
  await page.locator('.ops-workspace-id').filter({ hasText: id }).waitFor();
}

async function waitPreview(scope) {
  await scope.locator('.ops-doc-preview[aria-busy="false"]').waitFor({ timeout: 120000 });
  assert.equal(await scope.locator('.ops-doc-preview [role="alert"]').count(), 0);
}

async function makeExcel(sampleBytes, cells) {
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(sampleBytes);
  const sheet = book.worksheets[0];
  for (const [addr, val] of Object.entries(cells)) sheet.getCell(addr).value = val;
  return Buffer.from(await book.xlsx.writeBuffer());
}

async function makeSamplePdf(text) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  doc.addPage().drawText(text, { x: 50, y: 700, size: 14, font });
  return Buffer.from(await doc.save());
}

function editDbRecord(id, fn) {
  const db = new DatabaseSync(path.join(dataDir, 'rmc2.sqlite'));
  db.exec('PRAGMA busy_timeout=5000');
  try {
    const row = db.prepare('SELECT data FROM inquiries WHERE id=?').get(id);
    assert.ok(row, 'DB row exists: ' + id);
    const rec = JSON.parse(row.data);
    fn(rec);
    rec.revision += 1;
    db.prepare('UPDATE inquiries SET revision=?,data=? WHERE id=?').run(rec.revision, JSON.stringify(rec), id);
    db.prepare('INSERT INTO inquiry_index_pending(id) VALUES (?) ON CONFLICT DO NOTHING').run(id);
    return rec;
  } finally {
    db.close();
  }
}

try {
  const cryssa = await loginCtx('cryssa@rmc2.local');
  const jefferson = await loginCtx('jefferson@rmc2.local');
  const emerson = await loginCtx('emerson@rmc2.local');
  const zeo = await loginCtx('zeo@rmc2.local');
  const unauth = await browser.newContext();
  openContexts.push(unauth);

  const sampleBytes = Buffer.from(await (await cryssa.request.get(base + '/api/operations/sample-form')).body());
  const runId = randomUUID().slice(0, 8);

  async function intakeExcel(ctx, label, cells, sender, ownerId = 'soa') {
    const company = '[TEST] ' + label + ' ' + runId;
    const buffer = await makeExcel(sampleBytes, {
      B10: company,
      D14: 'Contact ' + label,
      B21: 'Contact ' + label,
      C7: 'Agent ' + label,
      J10: 'PRIVATE',
      J11: 'Services',
      D22: 'Total CorpoHealthCheck',
      G23: 'Annual',
      D25: 25,
      J24: 0,
      C26: '25-55',
      ...cells,
    });
    const multipart = {
      sender: sender || label.toLowerCase().replace(/[^a-z0-9]+/g, '-') + '@example.test',
      file: {
        name: label.toLowerCase().replace(/[^a-z0-9]+/g, '-') + '.xlsx',
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        buffer,
      },
    };
    if (ownerId) multipart.ownerId = ownerId;
    const res = await ctx.request.post(base + '/api/operations/intake', { multipart });
    assert.equal(res.status(), 201, 'intake ' + label + ': ' + await res.text());
    return { inquiry: (await res.json()).inquiry, bytes: buffer };
  }

  // =========================================================================
  // 1. API Guards & Preview Integrity
  // =========================================================================
  const { inquiry: apiRec, bytes: apiRecBytes } = await intakeExcel(cryssa, 'ApiForm', { B21: 'Dr. Maria Santos', D14: 'Dr. Maria Santos' });

  // Activity API 404 (unknown inquiry) & 400 (invalid tab)
  assert.equal((await cryssa.request.post(base + '/api/operations/inquiries/not-found/activity', { data: { tab: randomUUID(), action: 'start' } })).status(), 404);
  assert.equal((await cryssa.request.post(base + '/api/operations/inquiries/' + apiRec.id + '/activity', { data: { tab: 'invalid-tab', action: 'start' } })).status(), 400);
  pass('Presence activity API rejects unknown inquiry (404) and invalid tab UUID (400)');

  // proposal-preview auth (401), unknown field (400), cross-origin (403), partial fields -> %PDF- without mutating inquiries
  const beforeSnap = (await (await cryssa.request.get(base + '/api/operations/bootstrap')).json()).inquiries.map(r => [r.id, r.revision]);
  assert.equal((await unauth.request.post(base + '/api/operations/proposal-preview', { data: { templateId: 'd023', fields: {} } })).status(), 401);
  assert.equal((await cryssa.request.post(base + '/api/operations/proposal-preview', { data: { templateId: 'd023', fields: { inventedBenefit: 'free care' } } })).status(), 400);
  assert.equal((await cryssa.request.post(base + '/api/operations/proposal-preview', { headers: { Origin: 'https://unrelated.example' }, data: { templateId: 'd023', fields: {} } })).status(), 403);
  const partialPdf = await cryssa.request.post(base + '/api/operations/proposal-preview', { timeout: 120000, data: { templateId: 'd023', fields: {} } });
  assert.equal(partialPdf.status(), 200);
  assert.equal((await partialPdf.body()).subarray(0, 5).toString(), '%PDF-');
  const afterSnap = (await (await cryssa.request.get(base + '/api/operations/bootstrap')).json()).inquiries.map(r => [r.id, r.revision]);
  assert.deepEqual(afterSnap, beforeSnap);
  pass('proposal-preview requires auth (401), rejects unknown fields (400) & cross-origin (403), and previews partial fields without mutating records');

  // form-preview auth (401), returns original B10 even after working edit, 404 on typed/attachment-less record, /source byte equality
  assert.equal((await unauth.request.get(base + '/api/operations/form-preview/' + apiRec.id)).status(), 401);
  assert.equal((await unauth.request.get(base + '/api/operations/file/' + apiRec.id + '/source')).status(), 401);
  const apiTab = randomUUID();
  assert.equal((await cryssa.request.post(base + '/api/operations/inquiries/' + apiRec.id + '/activity', { data: { tab: apiTab, action: 'start' } })).status(), 200);
  const editedCompany = '[TEST] Working Edited Company ' + runId;
  const savedEdit = await cryssa.request.post(base + '/api/operations/inquiries/' + apiRec.id + '/save', {
    data: {
      revision: apiRec.revision,
      fields: { ...apiRec.fields, company: editedCompany },
      templateId: 'd024',
      notes: '',
      email: apiRec.email,
      emailOverrides: [],
    },
  });
  assert.equal(savedEdit.status(), 200);
  let apiRecNow = (await savedEdit.json()).inquiry;

  const formPrevRes = await cryssa.request.get(base + '/api/operations/form-preview/' + apiRec.id);
  assert.equal(formPrevRes.status(), 200);
  const formPrevJson = await formPrevRes.json();
  assert.ok(formPrevJson.sheets[0].cells.some(c => c.address === 'B10' && c.value === apiRec.source.fields.company));
  assert.notEqual(apiRec.source.fields.company, editedCompany);
  const sourceDownload = await cryssa.request.get(base + '/api/operations/file/' + apiRec.id + '/source');
  assert.equal(sourceDownload.status(), 200);
  assert.equal(sha(await sourceDownload.body()), sha(apiRecBytes));

  // Attachment-less non-sample inquiry returns 404 on form-preview
  const { inquiry: noAttachRec } = await intakeExcel(cryssa, 'NoAttachment', {});
  editDbRecord(noAttachRec.id, rec => {
    rec.source.kind = 'attachment';
    rec.source.storage = '';
    rec.source.filename = 'missing.xlsx';
  });
  assert.equal((await cryssa.request.get(base + '/api/operations/form-preview/' + noAttachRec.id)).status(), 404);
  pass('form-preview requires auth (401), serves submitted B10 over working edits, returns 404 without attachment, and Excel /source matches sha256');

  // Blank proposalDate and removed professional title both block /generate on the server (400)
  const blankDateSave = await cryssa.request.post(base + '/api/operations/inquiries/' + apiRecNow.id + '/save', {
    data: {
      revision: apiRecNow.revision,
      fields: { ...apiRecNow.fields, proposalDate: '' },
      templateId: 'd024',
      notes: '',
      email: apiRecNow.email,
      emailOverrides: [],
    },
  });
  assert.equal(blankDateSave.status(), 200);
  apiRecNow = (await blankDateSave.json()).inquiry;
  const blankDateGen = await cryssa.request.post(base + '/api/operations/inquiries/' + apiRecNow.id + '/generate', { data: { revision: apiRecNow.revision } });
  assert.equal(blankDateGen.status(), 400);
  assert.ok((await blankDateGen.text()).includes('Proposal date'));

  const badTitleSave = await cryssa.request.post(base + '/api/operations/inquiries/' + apiRecNow.id + '/save', {
    data: {
      revision: apiRecNow.revision,
      fields: { ...apiRecNow.fields, proposalDate: '2026-12-13', addressee: 'Maria Santos', addresseeTitle: 'Mr.' },
      templateId: 'd024',
      notes: '',
      email: apiRecNow.email,
      emailOverrides: [],
    },
  });
  assert.equal(badTitleSave.status(), 200);
  apiRecNow = (await badTitleSave.json()).inquiry;
  const badTitleGen = await cryssa.request.post(base + '/api/operations/inquiries/' + apiRecNow.id + '/generate', { data: { revision: apiRecNow.revision } });
  assert.equal(badTitleGen.status(), 400);
  await cryssa.request.post(base + '/api/operations/inquiries/' + apiRecNow.id + '/activity', { data: { tab: apiTab, action: 'leave' } });
  pass('Server /generate rejects cleared proposalDate (400) and stripped professional title (400)');

  // Invalid PDF intake rejected (400); valid PDF intake retains bytes & inline vs attachment headers
  const badPdf = await cryssa.request.post(base + '/api/operations/intake', {
    multipart: {
      sender: 'bad-pdf@example.test',
      file: { name: 'bad.pdf', mimeType: 'application/pdf', buffer: Buffer.from('Not a PDF') },
    },
  });
  assert.equal(badPdf.status(), 400);

  const submittedPdfBytes = await makeSamplePdf('[TEST] Agent submitted PDF ' + runId);
  const pdfIntake = await cryssa.request.post(base + '/api/operations/intake', {
    multipart: {
      sender: 'agent-pdf-' + runId + '@example.test',
      ownerId: 'soa',
      file: { name: 'Agent submitted request.pdf', mimeType: 'application/pdf', buffer: submittedPdfBytes },
    },
  });
  assert.equal(pdfIntake.status(), 201, await pdfIntake.text());
  const pdfRec = (await pdfIntake.json()).inquiry;
  assert.equal(pdfRec.source.format, 'pdf');
  assert.equal(pdfRec.fields.company, undefined);
  assert.equal(pdfRec.handledBy.length, 0);
  assert.equal((await unauth.request.get(base + '/api/operations/file/' + pdfRec.id + '/source')).status(), 401);
  const pdfInline = await cryssa.request.get(base + '/api/operations/file/' + pdfRec.id + '/source');
  assert.equal(pdfInline.status(), 200);
  assert.equal(pdfInline.headers()['content-type'], 'application/pdf');
  assert.ok((pdfInline.headers()['content-disposition'] || '').startsWith('inline'));
  assert.equal(sha(await pdfInline.body()), sha(submittedPdfBytes));
  const pdfDownload = await cryssa.request.get(base + '/api/operations/file/' + pdfRec.id + '/source?download=1');
  assert.equal(pdfDownload.status(), 200);
  assert.ok((pdfDownload.headers()['content-disposition'] || '').startsWith('attachment'));
  assert.equal(sha(await pdfDownload.body()), sha(submittedPdfBytes));
  pass('Invalid PDF intake returns 400; valid PDF intake keeps exact bytes for inline preview and attachment download with auth');

  // =========================================================================
  // 2. Submitted Form Viewer (Excel + PDF, focus trap, Escape, phone zoom)
  // =========================================================================
  const empPage = await newPage(cryssa, 'cryssa');
  await empPage.goto(base);
  await empPage.getByRole('heading', { name: 'Dashboard', exact: true }).waitFor();

  await openInquiry(empPage, apiRec.id);
  await empPage.getByRole('button', { name: 'View submitted form', exact: true }).click();
  const formDialog = empPage.getByRole('dialog', { name: 'Agent submitted form', exact: true });
  await formDialog.locator('[data-cell="B10"]').waitFor();
  assert.equal((await formDialog.locator('[data-cell="B10"]').innerText()).trim(), apiRec.source.fields.company);
  assert.equal(await formDialog.locator('.ops-sheet-image').count(), formPrevJson.sheets[0].images.length);
  await empPage.waitForFunction(() => [...document.querySelectorAll('.ops-sheet-image')].every(img => img.complete && img.naturalWidth > 0));
  await empPage.keyboard.press('Shift+Tab');
  assert.equal(await formDialog.evaluate(el => el.contains(document.activeElement)), true);
  await empPage.keyboard.press('Tab');
  assert.equal(await formDialog.evaluate(el => el.contains(document.activeElement)), true);
  await empPage.keyboard.press('Escape');
  assert.equal(await formDialog.count(), 0);

  // Phone zoom & internal scroll without page overflow
  await empPage.setViewportSize({ width: 390, height: 844 });
  await empPage.getByRole('button', { name: 'View submitted form', exact: true }).click();
  await empPage.locator('[data-cell="B10"]').waitFor();
  await empPage.getByLabel('Form preview zoom', { exact: true }).selectOption('1');
  assert.ok(await empPage.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
  assert.ok(await empPage.locator('.ops-sheet-viewport').evaluate(el => el.scrollWidth > el.clientWidth));
  await empPage.keyboard.press('Escape');
  await empPage.setViewportSize({ width: 1540, height: 980 });
  pass('Submitted Excel modal shows original B10 and images, traps focus, closes with Escape, and supports phone zoom without page overflow');

  // PDF form viewer + tabbed Edit details preserving original PDF bytes + phone visibility
  await openInquiry(empPage, pdfRec.id);
  await empPage.getByRole('button', { name: 'View submitted form', exact: true }).click();
  const pdfDialog = empPage.getByRole('dialog', { name: 'Agent submitted form', exact: true });
  await pdfDialog.waitFor();
  assert.ok((await pdfDialog.getByTitle('Agent submitted PDF', { exact: true }).getAttribute('src')).includes('/file/' + pdfRec.id + '/source'));
  await empPage.keyboard.press('Escape');
  await empPage.getByRole('button', { name: 'Start handling', exact: true }).click();
  await empPage.getByText(/^Handling: you/).waitFor();
  await empPage.getByRole('button', { name: 'Edit details', exact: true }).click();
  const editDialog = empPage.getByRole('dialog', { name: 'Edit inquiry details', exact: true });
  const pdfCompany = '[TEST] PDF Identified ' + runId;
  await editDialog.getByLabel('Account name', { exact: true }).fill(pdfCompany);
  await editDialog.getByLabel('Sector', { exact: true }).selectOption('Private');
  await editDialog.getByLabel('Address', { exact: true }).fill('Antipolo City, Rizal');
  await editDialog.getByLabel('Request date', { exact: true }).fill('2026-12-13');
  await editDialog.getByRole('tab', { name: 'Agent and contact', exact: true }).click();
  await editDialog.getByLabel('Agent name', { exact: true }).fill('Andrea Mendoza');
  await editDialog.getByLabel('Agent phone', { exact: true }).fill('09171234567');
  await editDialog.getByLabel('Proposal addressee', { exact: true }).fill('Ariana Santos');
  await editDialog.getByLabel('Addressee position', { exact: true }).fill('HR Manager');
  await editDialog.getByRole('tab', { name: 'Requested coverage', exact: true }).click();
  await editDialog.getByLabel('Requested plan', { exact: true }).fill('Total CorpoShield');
  await editDialog.getByLabel('Payment schedule', { exact: true }).selectOption('Annual');
  await editDialog.getByLabel('Regular employees', { exact: true }).fill('10');
  await editDialog.getByLabel('Dependents', { exact: true }).fill('0');
  await editDialog.getByLabel('Employee age range', { exact: true }).fill('25-58');
  await editDialog.getByRole('button', { name: 'Save details', exact: true }).click();
  await editDialog.waitFor({ state: 'hidden' });
  await empPage.getByRole('heading', { name: pdfCompany, exact: true }).waitFor();
  assert.equal(sha(await (await cryssa.request.get(base + '/api/operations/file/' + pdfRec.id + '/source')).body()), sha(submittedPdfBytes));
  await empPage.setViewportSize({ width: 390, height: 844 });
  assert.ok(await empPage.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
  assert.equal(await empPage.getByRole('button', { name: 'View submitted form', exact: true }).isVisible(), true);
  await empPage.setViewportSize({ width: 1540, height: 980 });
  await empPage.getByRole('button', { name: 'Release to queue', exact: true }).click();
  await empPage.getByRole('heading', { name: 'Inquiries', exact: true }).waitFor();
  pass('Submitted PDF viewer renders inline iframe, tabbed detail edits leave original PDF unchanged, and phone workspace fits cleanly');

  // =========================================================================
  // 3. Shell Navigation, Role Guards, Legacy Hashes, Mobile Drawer Focus,
  //    Head Proposal Templates, Employee Settings, Notification Popover & Leave Guard
  // =========================================================================
  const jeffPage = await newPage(jefferson, 'jefferson');
  await jeffPage.goto(base);
  await jeffPage.getByRole('heading', { name: 'Dashboard', exact: true }).waitFor();
  const jeffSide = jeffPage.locator('.ops-sidebar');
  for (const absent of ['Approval Queue', 'Monitoring', 'Users & Roles', 'Proposal Templates', 'My Inquiries', 'History', 'Closed', 'Notifications', 'Settings']) {
    assert.equal(await jeffSide.getByRole('button', { name: absent, exact: true }).count(), 0, 'Employee sidebar omits ' + absent);
  }
  const dashState = await (await jefferson.request.get(base + '/api/operations/workspace?view=Dashboard')).json();
  assert.equal(Number(await jeffPage.locator('.ops-dashboard .ops-card').first().locator('.ops-count').textContent()), dashState.attention.length);
  assert.equal(await jeffPage.locator('.dash-queue tbody tr').count(), dashState.attention.length);

  // Account menu Sign out fits at 1366x768
  await jeffPage.setViewportSize({ width: 1366, height: 768 });
  await jeffSide.getByRole('button', { name: 'Account menu', exact: true }).click();
  const signOutBox = await jeffSide.getByRole('button', { name: 'Sign out', exact: true }).boundingBox();
  assert.ok(signOutBox && signOutBox.y >= 0 && signOutBox.y + signOutBox.height <= 768, 'Sign out visible at 1366x768');
  await jeffPage.keyboard.press('Escape');
  await jeffPage.setViewportSize({ width: 1540, height: 980 });

  // Employee Inquiries default tab is Mine
  await jeffSide.getByRole('button', { name: 'Inquiries', exact: true }).click();
  const mineTab = jeffPage.locator('.dir-status-filters').getByRole('button', { name: /^Mine\b/ });
  await mineTab.waitFor();
  assert.equal(await mineTab.getAttribute('aria-pressed'), 'true');

  // Legacy hashes redirect cleanly
  for (const [hash, heading, canonical] of [
    ['my-inquiries', 'Inquiries', 'inquiries/mine'],
    ['notifications', 'Notifications', 'notifications'],
    ['settings', 'Settings', 'settings'],
  ]) {
    await jeffPage.goto(base + '/#' + hash);
    await jeffPage.getByRole('heading', { name: heading, exact: true }).first().waitFor();
    await jeffPage.waitForFunction(h => window.location.hash === '#' + h, canonical);
  }

  // Employee Settings tabs (Profile, Security, Notifications; no Email templates while email off) + mobile 390px overflow
  await jeffPage.getByRole('tab', { name: /Profile/ }).waitFor();
  await jeffPage.getByRole('tab', { name: /Security/ }).waitFor();
  await jeffPage.getByRole('tab', { name: /Notifications/ }).waitFor();
  assert.equal(await jeffPage.getByRole('tab', { name: /Email templates/ }).count(), 0);
  await jeffPage.setViewportSize({ width: 390, height: 844 });
  assert.ok(await jeffPage.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));

  // Mobile navigation drawer traps focus, closes with Escape, and restores focus to Open navigation
  await jeffPage.getByRole('button', { name: 'Open navigation', exact: true }).click();
  await jeffPage.keyboard.press('Shift+Tab');
  assert.equal(await jeffPage.locator('.ops-sidebar').evaluate(el => el.contains(document.activeElement)), true);
  await jeffPage.keyboard.press('Escape');
  await jeffPage.waitForTimeout(100);
  assert.equal(await jeffPage.getByRole('button', { name: 'Open navigation', exact: true }).evaluate(el => el === document.activeElement), true);
  await jeffPage.setViewportSize({ width: 1540, height: 980 });
  pass('Employee role nav, Dashboard counts, Mine default tab, 1366x768 account footer, legacy hashes, Settings tabs & mobile drawer focus trap work');

  // Head: default All tab + Proposal Templates -> Add template -> Upload & preview
  const headPage = await newPage(emerson, 'emerson');
  await headPage.goto(base);
  await headPage.getByRole('heading', { name: 'Dashboard', exact: true }).waitFor();
  const headSide = headPage.locator('.ops-sidebar');
  await headSide.getByRole('button', { name: 'Inquiries', exact: true }).click();
  const allTab = headPage.locator('.dir-status-filters').getByRole('button', { name: /^All\b/ });
  await allTab.waitFor();
  assert.equal(await allTab.getAttribute('aria-pressed'), 'true');
  await headSide.getByRole('button', { name: 'Proposal Templates', exact: true }).click();
  await headPage.getByRole('heading', { name: 'Proposal templates', exact: true }).waitFor();
  await headPage.getByRole('button', { name: 'Add template', exact: true }).click();
  const uploadDialog = headPage.getByRole('dialog', { name: 'Add proposal template', exact: true });
  await uploadDialog.getByRole('button', { name: 'Upload & preview', exact: true }).waitFor();
  await headPage.keyboard.press('Escape');
  assert.equal(await uploadDialog.count(), 0);
  pass('Head sees default All tab and Proposal Templates with Add template / Upload & preview dialog');

  // Notification bell popover: <= 6 rows, unread first, failed-save leave guard keeps workspace & popover open, Unread only + Mark all as read
  const { inquiry: guardRec } = await intakeExcel(cryssa, 'NoticeGuard', {});
  await openInquiry(jeffPage, guardRec.id);
  await jeffPage.getByRole('button', { name: 'Start handling', exact: true }).click();
  await jeffPage.getByText(/^Handling: you/).waitFor();
  // Make draft dirty via Edit details so leaving triggers save
  await jeffPage.getByRole('button', { name: 'Edit details', exact: true }).click();
  await jeffPage.getByRole('dialog').getByLabel('Account name', { exact: true }).fill('[TEST] Guard Dirty ' + runId);
  await jeffPage.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).click();

  await jeffPage.getByRole('button', { name: 'Notifications', exact: true }).click();
  const popover = jeffPage.getByRole('dialog', { name: 'Recent notifications', exact: true });
  await popover.locator('.ops-notification-row').first().waitFor();
  const popCount = await popover.locator('.ops-notification-row').count();
  assert.ok(popCount >= 1 && popCount <= 6, 'Popover row count ' + popCount);
  const unreadOrder = await popover.locator('.ops-notification-row').evaluateAll(els => els.map(e => e.classList.contains('unread')));
  assert.ok(unreadOrder.every((isUnread, idx) => isUnread || unreadOrder.slice(idx).every(later => !later)), 'Unread rows precede read rows');

  await jeffPage.route('**/api/operations/inquiries/' + guardRec.id + '/save', route =>
    route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'QA save failure' }) }),
  );
  await popover.locator('.ops-notification-row').first().click();
  await jeffPage.getByText(/Your draft could not be saved/).waitFor();
  assert.equal(await jeffPage.locator('.ops-workspace-id').filter({ hasText: guardRec.id }).isVisible(), true);
  assert.equal(await popover.isVisible(), true);
  await jeffPage.unroute('**/api/operations/inquiries/' + guardRec.id + '/save');

  await popover.getByRole('button', { name: 'See all notifications', exact: true }).click();
  await jeffPage.getByRole('heading', { name: 'Notifications', exact: true }).waitFor();
  await jeffPage.getByLabel('Unread only').check();
  await jeffPage.getByRole('button', { name: 'Mark all as read', exact: true }).click();
  await jeffPage.getByText("You're all caught up", { exact: true }).waitFor();
  const afterRead = await (await jefferson.request.get(base + '/api/operations/workspace?view=Dashboard')).json();
  assert.equal(afterRead.unreadCount, 0);
  pass('Notification popover caps at 6, sorts unread first, respects failed-save leave guard, and Unread only + Mark all as read syncs unreadCount');

  // =========================================================================
  // 4. Template Cards, Plan-Family Filter, Contrast, Preview Modal Scroll,
  //    Suggested Templates Review, Busy State, Unmatched/Empty Library
  // =========================================================================
  const externalRequests = [];
  const assistRequests = [];
  const tplPage = await newPage(cryssa, 'cryssa-templates');
  tplPage.on('request', req => {
    const url = req.url();
    if (!url.startsWith(base) && /^https?:/.test(url)) externalRequests.push(url);
    if (/proposal-help|\/ai(?:\/|$)/.test(url)) assistRequests.push(url);
  });

  const { inquiry: tplRec } = await intakeExcel(cryssa, 'TemplateCards', {
    D22: 'Total CorpoHealthCheck',
    J10: 'PRIVATE',
    G23: 'Annual',
    D25: 25,
    J24: 0,
  });

  await tplPage.goto(base);
  await openInquiry(tplPage, tplRec.id);
  await tplPage.getByRole('button', { name: 'Start handling', exact: true }).click();
  await tplPage.getByText(/^Handling: you/).waitFor();
  await tplPage.getByRole('navigation', { name: 'Proposal workflow' }).getByRole('button', { name: 'Choose template', exact: true }).click();
  assert.equal(await tplPage.getByRole('navigation', { name: 'Proposal workflow' }).getByRole('button', { name: 'Choose template', exact: true }).getAttribute('aria-current'), 'step');
  assert.equal(await tplPage.getByRole('group', { name: 'Filter by plan family' }).count(), 0);
  assert.equal(await tplPage.locator('.ops-advisor-result').count(), 0);

  const suggestedSection = tplPage.locator('section[aria-label="Suggested templates"]').first();
  const firstCard = suggestedSection.locator('.ops-template-card').first();
  assert.equal(await firstCard.getByRole('button', { name: /^Customize / }).count(), 0);
  assert.equal(await firstCard.getByRole('button', { name: /^Attach a finished PDF for / }).count(), 1);
  assert.ok((await firstCard.locator('.ops-template-description').innerText()).trim().length > 0);
  await firstCard.getByRole('button', { name: /^Select / }).click();
  const selectedName = await firstCard.getAttribute('aria-label');
  assert.equal(await tplPage.locator('.ops-simple-workspace').getAttribute('data-stage'), '1');
  assert.equal(await firstCard.getByRole('button', { name: /^Selected / }).getAttribute('aria-pressed'), 'true');
  assert.equal(await tplPage.locator('.ops-template-card.selected').count(), 1);

  // Contrast >= 4.5 on selected badge & card buttons (compositing transparent backgrounds against ancestors)
  const palette = await tplPage.locator('.ops-template-selection, .ops-select-template, .ops-customize-template').evaluateAll(els => {
    const effectiveBg = el => {
      for (let node = el; node; node = node.parentElement) {
        const bg = getComputedStyle(node).backgroundColor;
        const m = bg.match(/rgba?\(([^)]+)\)/);
        if (m) {
          const parts = m[1].split(/[ ,/]+/).filter(Boolean).map(Number);
          if ((parts[3] ?? 1) > 0) return bg;
        }
      }
      return 'rgb(255, 255, 255)';
    };
    return els.map(el => ({ text: el.textContent?.trim() || '', fg: getComputedStyle(el).color, bg: effectiveBg(el) }));
  });
  for (const c of palette) {
    assert.ok(contrastRatio(c.fg, c.bg) >= 4.5, 'Contrast < 4.5 for ' + c.text + ' (' + c.fg + ' on ' + c.bg + ')');
  }

  // Responsive card grid: 3 equal cards at 780px+, 1 col at 779px and 390px phone with >= 44px touch targets
  const grid = suggestedSection.locator('.ops-template-grid');
  const cardRects = await suggestedSection.locator('.ops-template-card').evaluateAll(els => els.map(e => e.getBoundingClientRect().toJSON()));
  assert.equal(cardRects.length, 3);
  assert.ok(cardRects.every(b => Math.abs(b.y - cardRects[0].y) < 2 && Math.abs(b.height - cardRects[0].height) < 2));
  await tplPage.locator('.ops-workspace-templates').evaluate(e => { e.style.width = '779px'; });
  assert.equal((await grid.evaluate(e => getComputedStyle(e).gridTemplateColumns)).split(' ').length, 1);
  await tplPage.locator('.ops-workspace-templates').evaluate(e => { e.style.width = '780px'; });
  assert.equal((await grid.evaluate(e => getComputedStyle(e).gridTemplateColumns)).split(' ').length, 3);
  await tplPage.locator('.ops-workspace-templates').evaluate(e => { e.style.removeProperty('width'); });

  await tplPage.setViewportSize({ width: 390, height: 844 });
  assert.ok(await tplPage.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
  assert.equal((await grid.evaluate(e => getComputedStyle(e).gridTemplateColumns)).split(' ').length, 1);
  assert.ok((await firstCard.getByRole('button', { name: /^Preview / }).boundingBox()).height >= 44);
  await tplPage.setViewportSize({ width: 1540, height: 980 });

  // Suggested templates review card: Check selected template -> Matches known requirements, Dismiss & Reopen
  const advisor = tplPage.locator('section.ops-template-advisor');
  await advisor.getByRole('button', { name: 'Check selected template', exact: true }).click();
  await advisor.getByText('Matches known requirements', { exact: true }).waitFor();
  await advisor.getByRole('button', { name: 'Dismiss template advice', exact: true }).click();
  await tplPage.getByRole('button', { name: 'Show suggested templates', exact: true }).click();
  await advisor.waitFor();

  // View all templates, CorpoAide excluded, Filter by plan family filters strictly, Preview modal single scroll + Use this template
  await tplPage.getByRole('button', { name: 'View all templates', exact: true }).click();
  const familyGroup = tplPage.getByRole('group', { name: 'Filter by plan family' });
  assert.equal(await familyGroup.locator('[aria-pressed="true"]').innerText(), 'Total CorpoHealthCheck');
  assert.equal(await tplPage.getByRole('button', { name: /CorpoAide/ }).count(), 0);
  await familyGroup.getByRole('button', { name: /BureauHealth 7K/ }).click();
  const libCards = tplPage.locator('#workspace-template-library .ops-template-card');
  assert.ok((await libCards.allTextContents()).every(txt => txt.includes('BureauHealth 7K')));

  const altCard = libCards.first();
  await altCard.getByRole('button', { name: /^Preview / }).click();
  const previewDialog = tplPage.getByRole('dialog');
  await waitPreview(previewDialog);
  assert.equal(await previewDialog.getByRole('button', { name: 'AI notes', exact: true }).count(), 0);
  const modalArea = previewDialog.getByRole('region', { name: 'Scrollable proposal document', exact: true });
  const beforeModalFieldsTop = await previewDialog.locator('.ops-doc-fields').evaluate(e => ({ top: e.getBoundingClientRect().top, modalTop: e.closest('.ops-modal')?.scrollTop || 0 }));
  await modalArea.evaluate(e => { e.scrollTop = 1800; });
  await tplPage.waitForTimeout(100);
  const afterModalFieldsTop = await previewDialog.locator('.ops-doc-fields').evaluate(e => ({ top: e.getBoundingClientRect().top, modalTop: e.closest('.ops-modal')?.scrollTop || 0 }));
  assert.deepEqual(afterModalFieldsTop, beforeModalFieldsTop);
  const modalScrollers = await previewDialog.evaluate(d =>
    [d, ...d.querySelectorAll('*')]
      .filter(n => ['auto', 'scroll'].includes(getComputedStyle(n).overflowY) && n.scrollHeight > n.clientHeight + 4)
      .map(n => n.className),
  );
  assert.deepEqual(modalScrollers, ['ops-doc-document-area']);
  await previewDialog.getByRole('button', { name: 'Use this template', exact: true }).click();
  await previewDialog.waitFor({ state: 'hidden' });
  await tplPage.getByRole('button', { name: 'Back to suggestions', exact: true }).click();
  // Reselect first suggested card so Matches known requirements applies before form edit
  await firstCard.getByRole('button', { name: /^Select / }).click();
  await advisor.getByRole('button', { name: /Check selected template|Review again/ }).click();
  await advisor.getByText('Matches known requirements', { exact: true }).waitFor();

  // Form edit invalidates template review without changing selection; window focus poll keeps it outdated; Review again shows Another template fits better
  await tplPage.getByRole('button', { name: 'Review form', exact: true }).click();
  await tplPage.getByRole('button', { name: 'Edit details', exact: true }).click();
  const formEditDialog = tplPage.getByRole('dialog', { name: 'Edit inquiry details', exact: true });
  await formEditDialog.getByRole('tab', { name: 'Requested coverage', exact: true }).click();
  await formEditDialog.getByLabel('Requested plan', { exact: true }).fill('Total CorpoShield');
  await formEditDialog.getByRole('button', { name: 'Save details', exact: true }).click();
  await formEditDialog.waitFor({ state: 'hidden' });
  await tplPage.getByRole('navigation', { name: 'Proposal workflow' }).getByRole('button', { name: 'Choose template', exact: true }).click();
  await advisor.getByText('Details or templates changed · review again', { exact: true }).waitFor();
  assert.equal(await suggestedSection.locator('.ops-template-card').first().getAttribute('aria-label').then(s => s.includes('CorpoShield')), true);
  const pollRes = tplPage.waitForResponse(r => r.url().includes('/api/operations/workspace?'));
  await tplPage.evaluate(() => window.dispatchEvent(new Event('focus')));
  await pollRes;
  await advisor.getByText('Details or templates changed · review again', { exact: true }).waitFor();
  await advisor.getByRole('button', { name: 'Review again', exact: true }).click();
  await advisor.getByText('Another template fits better', { exact: true }).waitFor();
  assert.ok(selectedName);

  // Catalog revision change invalidates review and wraps long template name without overflow
  let injectCatalog = true;
  const liveTemplates = (await (await cryssa.request.get(base + '/api/operations/bootstrap')).json()).templates;
  await tplPage.route('**/api/operations/workspace?**', async route => {
    const res = await route.fetch();
    const json = await res.json();
    if (injectCatalog) {
      delete json.unchanged;
      json.templates = liveTemplates.map(t => (t.id === 'd094' ? { ...t, sourceHash: 'new-qa-revision', name: 'Total CorpoShield · Updated master with a very long display name for layout wrap' } : t));
    }
    await route.fulfill({ response: res, json });
  });
  const catPoll = tplPage.waitForResponse(r => r.url().includes('/api/operations/workspace?'));
  await tplPage.evaluate(() => window.dispatchEvent(new Event('focus')));
  await catPoll;
  await advisor.getByText('Details or templates changed · review again', { exact: true }).waitFor();
  await advisor.getByRole('button', { name: 'Review again', exact: true }).click();
  await tplPage.getByText('Total CorpoShield · Standard. Preview this template for its benefits, rates and eligibility.', { exact: true }).waitFor();
  assert.ok(await tplPage.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
  injectCatalog = false;
  await tplPage.unroute('**/api/operations/workspace?**');

  // Busy state: holding /save disables select & attach buttons while saving
  let releaseSave;
  let saveStarted;
  const holdSave = new Promise(resolve => { releaseSave = resolve; });
  const observedSave = new Promise(resolve => { saveStarted = resolve; });
  await tplPage.route('**/api/operations/inquiries/' + tplRec.id + '/save', async route => {
    saveStarted();
    await holdSave;
    await route.continue();
  }, { times: 1 });
  await tplPage.getByRole('button', { name: 'Continue to preview', exact: true }).click();
  await observedSave;
  assert.equal(await suggestedSection.locator('.ops-template-card .ops-select-template').first().isDisabled(), true);
  assert.equal(await suggestedSection.locator('.ops-template-card .ops-attach-template').first().isDisabled(), true);
  releaseSave();
  await tplPage.locator('.ops-doc-editor').waitFor();
  await tplPage.getByRole('button', { name: 'Release to queue', exact: true }).click();
  await tplPage.getByRole('heading', { name: 'Inquiries', exact: true }).waitFor();
  assert.deepEqual(externalRequests, []);
  assert.deepEqual(assistRequests, []);
  pass('Template cards (contrast, 3->1 responsive grid, preview modal single scroll + Use this template, review invalidation, busy locks, zero external requests) work');

  // Unmatched & empty catalog fixtures on a view-only (unhandled) inquiry
  const catalogViewer = await newPage(jefferson, 'jefferson-catalog');
  let catalogMode = 'unmatched';
  await catalogViewer.route('**/api/operations/**', async route => {
    const url = new URL(route.request().url());
    if (route.request().method() !== 'GET' || (!url.pathname.endsWith('/workspace') && !url.pathname.endsWith('/inquiries/' + tplRec.id))) {
      return route.continue();
    }
    const res = await route.fetch();
    const json = await res.json();
    if (json.templates && catalogMode === 'empty') json.templates = [];
    for (const item of [json.current, json.inquiry]) {
      if (item?.id === tplRec.id) item.fields = { ...item.fields, sector: '', requestedPlan: '' };
    }
    await route.fulfill({ response: res, json });
  });
  await catalogViewer.goto(base);
  await openInquiry(catalogViewer, tplRec.id);
  await catalogViewer.getByRole('navigation', { name: 'Proposal workflow' }).getByRole('button', { name: 'Choose template', exact: true }).click();
  await catalogViewer.getByText('No matching templates for the known details.', { exact: false }).waitFor();
  await catalogViewer.getByRole('button', { name: 'View all templates', exact: true }).click();
  assert.equal(await catalogViewer.locator('.ops-template-card .ops-select-template').first().isDisabled(), true);
  catalogMode = 'empty';
  await catalogViewer.reload();
  await openInquiry(catalogViewer, tplRec.id);
  await catalogViewer.getByRole('navigation', { name: 'Proposal workflow' }).getByRole('button', { name: 'Choose template', exact: true }).click();
  await catalogViewer.getByText('No active templates are available.', { exact: false }).waitFor();
  assert.equal(await catalogViewer.locator('.ops-template-card').count(), 0);
  await catalogViewer.unroute('**/api/operations/**');
  await catalogViewer.close();
  pass('Unmatched details show manual-review guidance; empty catalog shows clear empty state with disabled view-only controls');

  // =========================================================================
  // 5. Document Editor: Filled Text Layer, Mouse-Wheel Scroll, Manual Update Preview,
  //    Checks + Stale + Restore + Title Gate + Phone Blur, Blank Template, Save Changes,
  //    Draft Resume & "Pick up where you left off", Preview==PDF Bytes, Phone Autosave
  // =========================================================================
  const { inquiry: docRec } = await intakeExcel(cryssa, 'EditorFlow', {
    B21: 'Dr. Maria Santos',
    D14: 'Dr. Maria Santos',
    J8: '09171234567',
    D22: 'Total CorpoHealthCheck',
    J10: 'PRIVATE',
    G23: 'Annual',
    D25: 25,
    J24: 0,
  });

  const docPage = await newPage(cryssa, 'cryssa-editor');
  await docPage.goto(base);
  await openInquiry(docPage, docRec.id);
  await docPage.getByRole('button', { name: 'Start handling', exact: true }).click();
  await docPage.getByText(/^Handling: you/).waitFor();
  await docPage.getByRole('navigation', { name: 'Proposal workflow' }).getByRole('button', { name: 'Choose template', exact: true }).click();
  await docPage.locator('.ops-template-card').first().getByRole('button', { name: /^Select / }).click();
  await docPage.getByRole('button', { name: 'Continue to preview', exact: true }).click();
  await waitPreview(docPage);

  assert.ok(await docPage.locator('.ops-doc-paper canvas').count() > 1);
  assert.equal(await docPage.getByLabel('Addressee title', { exact: true }).inputValue(), 'Dr.');
  const renderedText = (await docPage.locator('.ops-doc-text-layer').allTextContents()).join(' ');
  assert.ok(renderedText.includes('Dear Dr. Maria Santos:'), 'Greeting includes professional title');
  assert.ok(renderedText.includes('9171234567') && !renderedText.includes('09171234567'), 'Philippine phone formatted without leading zero');

  // Mouse-wheel scroll on embedded document keeps window.scrollY and .ops-doc-fields stationary
  await docPage.locator('.ops-doc-toolbar').evaluate(e => window.scrollBy(0, e.getBoundingClientRect().top - 64));
  const scrollArea = docPage.getByRole('region', { name: 'Scrollable proposal document', exact: true });
  await scrollArea.evaluate(e => { e.scrollTop = 0; });
  const beforeWheel = await docPage.locator('.ops-doc-fields').evaluate(e => ({ top: e.getBoundingClientRect().top, winY: window.scrollY }));
  await scrollArea.evaluate(e => { e.scrollTop = 1200; });
  const areaBox = await scrollArea.boundingBox();
  await docPage.mouse.move(areaBox.x + areaBox.width / 2, areaBox.y + Math.min(150, areaBox.height / 2));
  await docPage.mouse.wheel(0, 500);
  await docPage.waitForTimeout(250);
  const afterWheel = await docPage.locator('.ops-doc-fields').evaluate(e => ({ top: e.getBoundingClientRect().top, winY: window.scrollY }));
  assert.deepEqual(afterWheel, beforeWheel);
  assert.ok(await scrollArea.evaluate(e => e.scrollTop > 1200));

  // Manual preview refresh: typing does NOT fire /proposal-preview
  let previewCalls = 0;
  docPage.on('request', req => { if (req.url().endsWith('/proposal-preview')) previewCalls++; });
  await docPage.getByLabel('Client / addressee', { exact: true }).fill('Dr. Maria Updated');
  await docPage.waitForTimeout(900);
  assert.equal(previewCalls, 0, 'Typing must not auto-request /proposal-preview');
  await docPage.getByText(/Preview has pending edits/).waitFor();
  assert.equal(await docPage.locator('.ops-proposal-checks').count(), 0);

  // Proposal checks: click -> shows changed values -> edit marks stale -> Check again updates -> Restore restores original
  const controls = docPage.locator('.ops-doc-controls');
  await controls.getByRole('button', { name: 'Check proposal details', exact: true }).click();
  await docPage.locator('.ops-check-values').getByText('Dr. Maria Updated', { exact: true }).waitFor();
  await docPage.getByLabel('Client / addressee', { exact: true }).fill('Dr. Maria Second Edit');
  await docPage.getByText('Details changed · check again', { exact: true }).waitFor();
  assert.equal(await docPage.locator('.ops-check-values').count(), 0);
  await controls.getByRole('button', { name: 'Check again', exact: true }).click();
  await docPage.locator('.ops-check-values').getByText('Dr. Maria Second Edit', { exact: true }).waitFor();
  await docPage.getByRole('button', { name: 'Restore Client / addressee from form', exact: true }).click();
  assert.equal(await docPage.getByLabel('Client / addressee', { exact: true }).inputValue(), 'Dr. Maria Santos');
  await controls.getByRole('button', { name: 'Check again', exact: true }).click();
  await docPage.locator('.ops-checks-summary').waitFor();
  assert.equal((await docPage.locator('.ops-proposal-checks').innerText()).includes('Dr. Maria Second Edit'), false);
  assert.equal(await docPage.locator('.ops-check-item h4', { hasText: 'Proposal addressee' }).count(), 0);

  // Clearing required addressee disables Prepare PDF and flags Complete before preparing
  const nextAction = docPage.getByRole('region', { name: 'Next action', exact: true });
  await docPage.getByLabel('Client / addressee', { exact: true }).fill('');
  assert.equal(await nextAction.getByRole('button', { name: 'Prepare PDF', exact: true }).isDisabled(), true);
  await controls.getByRole('button', { name: 'Check again', exact: true }).click();
  await docPage.locator('.ops-check-item.error').getByText('Complete before preparing', { exact: true }).waitFor();

  // Removing supplied professional title flags error and disables Prepare PDF
  await docPage.getByLabel('Client / addressee', { exact: true }).fill('Maria Updated');
  await docPage.getByLabel('Addressee title', { exact: true }).selectOption('Mr.');
  await controls.getByRole('button', { name: 'Check again', exact: true }).click();
  assert.ok((await docPage.locator('.ops-proposal-checks').textContent()).includes('Keep the professional title'));
  assert.equal(await nextAction.getByRole('button', { name: 'Prepare PDF', exact: true }).isDisabled(), true);

  // Restore Dr. title, normalize phone on blur, click Update preview -> 1 request & updated text layer
  await docPage.getByLabel('Addressee title', { exact: true }).selectOption('Dr.');
  await docPage.getByLabel('Agent contact number', { exact: true }).fill('(+63) 09171234567');
  await docPage.getByLabel('Account name', { exact: true }).click();
  assert.equal(await docPage.getByLabel('Agent contact number', { exact: true }).inputValue(), '(+63) 9171234567');
  await controls.getByRole('button', { name: 'Update preview', exact: true }).click();
  await waitPreview(docPage);
  assert.equal(previewCalls, 1);
  assert.ok((await docPage.locator('.ops-doc-text-layer').allTextContents()).join(' ').includes('Dear Dr. Maria Updated:'));

  // Show blank template -> renders [Date] -> Show filled proposal switches back
  await docPage.getByRole('button', { name: 'Show blank template', exact: true }).click();
  await waitPreview(docPage);
  assert.ok((await docPage.locator('.ops-doc-text-layer').allTextContents()).join('').includes('[Date]'));
  await docPage.getByRole('button', { name: 'Show filled proposal', exact: true }).click();
  await waitPreview(docPage);

  // Save changes saves edits, disables Save changes, keeps original source untouched
  await controls.getByRole('button', { name: 'Save changes', exact: true }).click();
  await docPage.getByText(/All changes saved/).waitFor();
  assert.equal(await controls.getByRole('button', { name: 'Save changes', exact: true }).isDisabled(), true);
  const afterSaveRec = (await (await cryssa.request.get(base + '/api/operations/inquiries/' + docRec.id)).json()).inquiry;
  assert.equal(afterSaveRec.fields.addressee, 'Maria Updated');
  assert.deepEqual(afterSaveRec.source, docRec.source);
  pass('Document editor: text layer, mouse-wheel scroll, manual Update preview, checks/stale/restore/title gate, phone blur, blank template & Save changes work');

  // Leave to Dashboard -> saves paused draft, creates "Pick up where you left off", Dashboard "Your drafts" resumes exact step & values
  await docPage.getByLabel('Client / addressee', { exact: true }).fill('Maria Draft Resume');
  await docPage.locator('.ops-sidebar').getByRole('button', { name: 'Dashboard', exact: true }).click();
  await docPage.getByRole('heading', { name: 'Dashboard', exact: true }).waitFor();
  const draftRow = docPage.locator('.ops-draft-row').filter({ hasText: docRec.fields.company });
  await draftRow.waitFor();
  const pausedBoot = await (await cryssa.request.get(base + '/api/operations/bootstrap')).json();
  const pausedRec = pausedBoot.inquiries.find(r => r.id === docRec.id);
  assert.equal(pausedRec.fields.addressee, 'Maria Draft Resume');
  assert.equal(pausedRec.workProgress.cryssa.step, 2);
  assert.equal(pausedRec.workProgress.cryssa.paused, true);
  assert.ok(pausedBoot.notifications.some(n => n.title === 'Pick up where you left off' && n.inquiryId === docRec.id));

  await draftRow.click();
  await docPage.getByRole('heading', { name: 'Prepare the proposal', exact: true }).waitFor();
  await waitPreview(docPage);
  assert.equal(await docPage.getByLabel('Client / addressee', { exact: true }).inputValue(), 'Maria Draft Resume');

  // Phone editor fits (<350px paper, no overflow) and mobile navigation back to Dashboard autosaves
  await docPage.setViewportSize({ width: 390, height: 844 });
  await docPage.getByRole('button', { name: 'Start handling', exact: true }).click();
  await docPage.getByText(/^Handling: you/).waitFor();
  await waitPreview(docPage);
  assert.ok(await docPage.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
  const paperWidth = await docPage.locator('.ops-doc-paper').first().evaluate(e => e.getBoundingClientRect().width);
  assert.ok(paperWidth < 350, 'Phone paper width ' + paperWidth);
  await docPage.getByLabel('Client / addressee', { exact: true }).fill('Maria Phone Saved');
  await docPage.getByRole('button', { name: 'Open navigation', exact: true }).click();
  await docPage.locator('.ops-sidebar').getByRole('button', { name: 'Dashboard', exact: true }).click();
  await docPage.getByRole('heading', { name: 'Dashboard', exact: true }).waitFor();
  assert.equal((await (await cryssa.request.get(base + '/api/operations/inquiries/' + docRec.id)).json()).inquiry.fields.addressee, 'Maria Phone Saved');
  await docPage.setViewportSize({ width: 1540, height: 980 });

  // Resume, Prepare PDF -> preview bytes === prepared PDF bytes -> Dashboard shows "Send to supervisor" -> submit clears reminder
  await docPage.locator('.ops-draft-row').filter({ hasText: docRec.fields.company }).click();
  await docPage.getByRole('button', { name: 'Start handling', exact: true }).click();
  await docPage.getByText(/^Handling: you/).waitFor();
  await docPage.getByRole('region', { name: 'Next action', exact: true }).getByRole('button', { name: 'Prepare PDF', exact: true }).click();
  await docPage.getByRole('region', { name: 'Next action', exact: true }).getByRole('button', { name: 'Send to supervisor', exact: true }).waitFor({ timeout: 120000 });

  const preparedRec = (await (await cryssa.request.get(base + '/api/operations/inquiries/' + docRec.id)).json()).inquiry;
  const savedPdfBytes = Buffer.from(await (await cryssa.request.get(base + '/api/operations/file/' + docRec.id + '/pdf')).body());
  const previewMatchRes = await cryssa.request.post(base + '/api/operations/proposal-preview', {
    data: { inquiryId: docRec.id, templateId: preparedRec.templateId, fields: preparedRec.generated.fields },
  });
  assert.equal(previewMatchRes.status(), 200);
  assert.equal(sha(await previewMatchRes.body()), sha(savedPdfBytes));

  await docPage.locator('.ops-sidebar').getByRole('button', { name: 'Dashboard', exact: true }).click();
  await docPage.getByRole('heading', { name: 'Dashboard', exact: true }).waitFor();
  assert.ok((await docPage.locator('.ops-draft-row').filter({ hasText: docRec.fields.company }).textContent()).includes('Send to supervisor'));
  await docPage.locator('.ops-draft-row').filter({ hasText: docRec.fields.company }).click();
  await docPage.getByRole('button', { name: 'Start handling', exact: true }).click();
  await docPage.getByText(/^Handling: you/).waitFor();
  await docPage.getByRole('region', { name: 'Next action', exact: true }).getByRole('button', { name: 'Send to supervisor', exact: true }).click();
  await docPage.getByText('Waiting for supervisor approval').first().waitFor();
  const submittedBoot = await (await cryssa.request.get(base + '/api/operations/bootstrap')).json();
  const submittedRec = submittedBoot.inquiries.find(r => r.id === docRec.id);
  assert.equal(submittedRec.status, 'Awaiting approval');
  assert.ok(submittedRec.submissions[0].warnings.some(w => w.includes('Maria Phone Saved')));
  assert.equal(submittedBoot.notifications.some(n => n.title === 'Pick up where you left off' && n.inquiryId === docRec.id), false);
  // Employee sees no main action on Awaiting approval; steps 1 & 2 complete
  assert.equal(await docPage.getByRole('region', { name: 'Next action', exact: true }).locator('.ops-next-main').count(), 0);
  assert.equal(await docPage.locator('.ops-workspace-steps button').evaluateAll(es => es.slice(0, 2).every(e => e.classList.contains('complete'))), true);
  pass('Draft resume ("Your drafts" & reminder), phone autosave, preview==prepared PDF bytes, and submission clearing reminders work');

  // =========================================================================
  // 6. Browser Approval Cycle, Return for Correction, Supervisor Edit / Discard /
  //    Save & Release, Historical Version Checks, State Primary Actions,
  //    Active/Expired Protection Timers & Duplicate Recheck / Decline
  // =========================================================================
  const zeoPage = await newPage(zeo, 'zeo');
  await zeoPage.goto(base);
  await zeoPage.locator('.ops-sidebar').getByRole('button', { name: 'Approval Queue', exact: true }).click();
  await zeoPage.getByLabel('Search inquiries').fill(docRec.id);
  await zeoPage.locator('.ops-inq-table tbody tr[role="link"]').filter({ hasText: docRec.id }).click();
  await zeoPage.locator('.ops-workspace-id').filter({ hasText: docRec.id }).waitFor();

  // Supervisor sees Approve & release as the single main action
  await zeoPage.getByRole('region', { name: 'Next action', exact: true }).getByRole('button', { name: 'Approve & release', exact: true }).waitFor();
  // Return for correction disables submit until notes are filled
  await zeoPage.getByRole('button', { name: 'Return for correction', exact: true }).click();
  const returnDialog = zeoPage.getByRole('dialog', { name: 'Return proposal for correction', exact: true });
  assert.equal(await returnDialog.getByRole('button', { name: 'Send correction request', exact: true }).isDisabled(), true);
  await returnDialog.getByLabel('Supervisor notes', { exact: true }).fill('Please confirm the addressee name.');
  await returnDialog.getByRole('button', { name: 'Send correction request', exact: true }).click();
  await returnDialog.waitFor({ state: 'hidden' });

  // Employee sees Supervisor correction note, edits, prepares v2, resubmits
  await docPage.reload();
  await docPage.getByText('Supervisor correction note', { exact: true }).waitFor();
  await docPage.getByText('Please confirm the addressee name.', { exact: true }).waitFor();
  await docPage.getByRole('button', { name: 'Start handling', exact: true }).click();
  await docPage.getByText(/^Handling: you/).waitFor();
  await docPage.getByRole('navigation', { name: 'Proposal workflow' }).getByRole('button', { name: 'Preview & approval', exact: true }).click();
  await waitPreview(docPage);
  await docPage.getByLabel('Client / addressee', { exact: true }).fill('Maria Confirmed');
  await docPage.getByRole('region', { name: 'Next action', exact: true }).getByRole('button', { name: 'Prepare PDF', exact: true }).click();
  await docPage.getByRole('region', { name: 'Next action', exact: true }).getByRole('button', { name: 'Send to supervisor', exact: true }).waitFor({ timeout: 120000 });
  await docPage.getByRole('region', { name: 'Next action', exact: true }).getByRole('button', { name: 'Send to supervisor', exact: true }).click();
  await docPage.getByText('Waiting for supervisor approval').first().waitFor();

  // Submitted version checks ignore later working field edits and changed catalog sourceHash (both on workspace & Activity & versions modal)
  const checkSup = await newPage(emerson, 'emerson-version-check');
  await checkSup.route('**/api/operations/**', async route => {
    if (route.request().method() !== 'GET') return route.continue();
    const url = new URL(route.request().url());
    if (!url.pathname.endsWith('/workspace') && !url.pathname.endsWith('/inquiries/' + docRec.id)) return route.continue();
    const res = await route.fetch();
    const json = await res.json();
    if (json.templates) json.templates = json.templates.map(t => ({ ...t, sourceHash: 'later-catalog-hash' }));
    for (const item of [json.current, json.inquiry]) {
      if (item?.id === docRec.id) item.fields = { ...item.fields, addressee: 'WORKING DETAIL SHOULD NOT APPEAR' };
    }
    await route.fulfill({ response: res, json });
  });
  await checkSup.goto(base);
  await openInquiry(checkSup, docRec.id);
  await checkSup.getByRole('navigation', { name: 'Proposal workflow' }).getByRole('button', { name: 'Preview & approval', exact: true }).click();
  assert.equal(await checkSup.locator('.ops-proposal-checks').count(), 0);
  await checkSup.locator('.ops-doc-actions').getByRole('button', { name: 'Check proposal details', exact: true }).click();
  const checkResult = checkSup.getByRole('region', { name: 'Proposal detail checks' });
  await checkResult.getByText('Submitted version 2 · compared with the submitted form', { exact: true }).waitFor();
  assert.equal((await checkResult.innerText()).includes('WORKING DETAIL SHOULD NOT APPEAR'), false);
  await checkResult.getByText('Form details checked. This saved master differs from the current catalog; refer to its original proposal for template rules.', { exact: true }).waitFor();

  await checkSup.getByRole('button', { name: /Activity & versions/ }).click();
  const histDialog = checkSup.getByRole('dialog', { name: 'Activity & versions', exact: true });
  await histDialog.waitFor();
  await histDialog.getByRole('button', { name: /^Version 1/ }).click();
  const v1Dialog = checkSup.getByRole('dialog', { name: 'Proposal version 1', exact: true });
  await v1Dialog.getByRole('button', { name: 'Check proposal details', exact: true }).click();
  await v1Dialog.getByText('Submitted version 1 · compared with the submitted form', { exact: true }).waitFor();
  assert.equal((await v1Dialog.locator('.ops-proposal-checks').innerText()).includes('WORKING DETAIL SHOULD NOT APPEAR'), false);
  await checkSup.keyboard.press('Escape');
  assert.equal(await v1Dialog.count(), 0);
  await checkSup.unroute('**/api/operations/**');
  await checkSup.close();
  pass('Submitted & historical version checks use frozen snapshots, ignore working edits/changed masters, and Activity & versions closes on Escape');

  // Supervisor Edit before approval -> Discard supervisor edits -> Edit again -> Prepare PDF -> Save & release
  await headPage.goto(base + '/#inquiry/' + docRec.id);
  await headPage.getByRole('button', { name: 'Edit before approval', exact: true }).waitFor();
  await headPage.getByRole('button', { name: 'Edit before approval', exact: true }).click();
  await headPage.getByRole('button', { name: 'Start handling', exact: true }).click();
  await headPage.locator('.ops-handling-pill[title="Editing a copy of version 2"]').waitFor();
  await headPage.getByRole('button', { name: 'Discard supervisor edits', exact: true }).click();
  await headPage.getByRole('button', { name: 'Edit before approval', exact: true }).waitFor();

  await headPage.getByRole('button', { name: 'Edit before approval', exact: true }).click();
  await headPage.getByRole('button', { name: 'Start handling', exact: true }).click();
  await headPage.locator('.ops-handling-pill[title="Editing a copy of version 2"]').waitFor();
  await headPage.getByLabel('Client / addressee', { exact: true }).fill('Maria Head Reviewed');
  await headPage.getByRole('region', { name: 'Next action', exact: true }).getByRole('button', { name: 'Prepare PDF', exact: true }).click();
  await headPage.getByRole('region', { name: 'Next action', exact: true }).getByRole('button', { name: 'Save & release', exact: true }).waitFor({ timeout: 120000 });
  await headPage.getByRole('region', { name: 'Next action', exact: true }).getByRole('button', { name: 'Save & release', exact: true }).click();
  const relConfirm = headPage.getByRole('dialog', { name: 'Save your edits and release', exact: true });
  await relConfirm.getByRole('button', { name: 'Save & release', exact: true }).click();
  await relConfirm.waitFor({ state: 'hidden' });
  await headPage.getByText('Released in the owner portal · no email was sent', { exact: true }).waitFor();
  const finalDoc = (await (await emerson.request.get(base + '/api/operations/inquiries/' + docRec.id)).json()).inquiry;
  assert.equal(finalDoc.status, 'Sent');
  assert.equal(finalDoc.submissions.length, 3);
  assert.equal(finalDoc.submissions[2].delivery.mode, 'in-app');
  assert.equal(finalDoc.submissions[2].supervisorRevision.fromVersion, 2);
  // Released (in-app): no .ops-next-main
  assert.equal(await headPage.getByRole('region', { name: 'Next action', exact: true }).locator('.ops-next-main').count(), 0);
  // Active protection timer visible in staff workspace on step 0
  await headPage.getByRole('navigation', { name: 'Proposal workflow' }).getByRole('button', { name: 'Review form', exact: true }).click();
  await headPage.getByRole('timer', { name: /\d+ days of client protection remaining/ }).waitFor();
  pass('Browser approval cycle (Return for correction, resubmit, Edit before approval, Discard, Save & release) and staff protection timer work');

  // Workspace primary action bar on New inquiry (bar disabled until Start handling, phone visibility)
  const { inquiry: freshRec } = await intakeExcel(cryssa, 'FreshState', {});
  await openInquiry(docPage, freshRec.id);
  const bar = docPage.getByRole('region', { name: 'Next action', exact: true });
  await bar.getByRole('button', { name: 'Start handling', exact: true }).waitFor();
  assert.equal(await bar.locator('.ops-next-main').isDisabled(), true);
  await docPage.setViewportSize({ width: 390, height: 844 });
  const startBox = await bar.getByRole('button', { name: 'Start handling', exact: true }).boundingBox();
  const barBox = await bar.boundingBox();
  assert.ok(startBox && startBox.y >= 0 && startBox.y + startBox.height <= 844, 'Start handling visible on phone');
  assert.ok(barBox && barBox.y + barBox.height <= 845, 'Action bar visible on phone');
  await docPage.setViewportSize({ width: 1540, height: 980 });

  // Expired archived inquiry: read-only Client protection expired timer, no Start handling, no main action, phone no overflow
  const { inquiry: expRec } = await intakeExcel(cryssa, 'ExpiredArchive', {});
  editDbRecord(expRec.id, rec => {
    rec.status = 'Sent';
    rec.protection = {
      startedAt: new Date(Date.now() - 40 * 86400000).toISOString(),
      activityAt: new Date(Date.now() - 40 * 86400000).toISOString(),
      expiresAt: new Date(Date.now() - 5 * 86400000).toISOString(),
      agentName: 'Agent ExpiredArchive',
      agentEmail: 'expired@example.test',
      agentPhone: '',
      activityKind: 'proposal',
    };
  });
  await openInquiry(docPage, expRec.id, 'Archives');
  await docPage.getByRole('timer', { name: 'Client protection expired', exact: true }).waitFor();
  assert.equal(await docPage.getByRole('button', { name: 'Start handling', exact: true }).count(), 0);
  assert.equal(await docPage.getByRole('region', { name: 'Next action', exact: true }).locator('.ops-next-main').count(), 0);
  await docPage.setViewportSize({ width: 390, height: 844 });
  assert.ok(await docPage.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
  await docPage.setViewportSize({ width: 1540, height: 980 });
  pass('Workspace primary action states, phone action bar visibility, and expired Archives read-only timer/mobile layout work');

  // Duplicate inquiry: Recheck availability + browser Decline & archive moves it to Archives
  const dupCompany = '[TEST] DupDecline ' + runId;
  await intakeExcel(cryssa, 'DupOrig', { B10: dupCompany, D14: 'Dup Contact', B21: 'Dup Contact', C7: 'First Agent' }, 'first-dup@example.test');
  const { inquiry: dupRec } = await intakeExcel(cryssa, 'DupSecond', { B10: dupCompany, D14: 'Dup Contact', B21: 'Dup Contact', C7: 'Second Agent' }, 'second-dup@example.test');
  assert.equal(dupRec.clientReview.state, 'duplicate');
  await openInquiry(docPage, dupRec.id);
  const holdRegion = docPage.getByRole('region', { name: 'Duplicate client review' });
  await holdRegion.getByRole('button', { name: 'Recheck availability', exact: true }).click();
  await docPage.getByText('This submission is still on hold', { exact: true }).waitFor();
  await holdRegion.getByRole('button', { name: /^(Suggested step )?Decline request$/ }).click();
  const declineDialog = docPage.getByRole('dialog', { name: 'Decline and archive request', exact: true });
  await declineDialog.getByLabel('Reason for declining').fill('Confirmed duplicate of existing registration.');
  await declineDialog.getByRole('button', { name: 'Decline & archive', exact: true }).click();
  await docPage.getByRole('heading', { name: 'Request declined · Archived', exact: true }).waitFor();
  await openInquiry(docPage, dupRec.id, 'Archives');
  await docPage.getByRole('heading', { name: 'Request declined · Archived', exact: true }).waitFor();
  pass('Duplicate Recheck availability and browser Decline & archive flow move the request to Archives');

  assert.deepEqual(errors, [], 'Browser JavaScript errors: ' + errors.join(' | '));
  pass('No browser JavaScript errors');
  await writeFile(path.join(out, 'checks.json'), JSON.stringify({ at: new Date().toISOString(), checks, errors }, null, 2));
  console.log('\n' + checks.length + ' checks passed.');
} finally {
  for (const ctx of openContexts) await ctx.close().catch(() => {});
  await browser.close();
}
