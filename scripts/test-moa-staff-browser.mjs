// MOA flow Task 10: staff MOA panel in the inquiry workspace, Supervisor Review of an MOA, own-work Release and Close request, in a real browser.
// Isolated localhost QA server only (never .data, never online; LibreOffice required for Generate):
//   rm -rf test-results/moa-staff/qa-data; RMC2_DATA_DIR=$PWD/test-results/moa-staff/qa-data RMC2_SEED_DEMO=1 RMC2_STAFF_IMPORT=on RMC2_OFFICE_EXECUTABLE=/Applications/LibreOffice.app/Contents/MacOS/soffice node node_modules/next/dist/bin/next dev -p 5195 -H 127.0.0.1
//   RMC2_TEST_URL=http://127.0.0.1:5195 RMC2_DATA_DIR=$PWD/test-results/moa-staff/qa-data node scripts/test-moa-staff-browser.mjs
// RMC2_PROPOSAL_EMAIL must be unset (off). Fixtures are [TEST] records. Screenshots go to test-results/moa-staff/.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import ExcelJS from 'exceljs';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { chromium } from 'playwright-core';

const base = (process.env.RMC2_TEST_URL || 'http://127.0.0.1:5195').replace(/\/$/, '');
assert.match(base, /^http:\/\/(?:127\.0\.0\.1|localhost):(5190|5194|5195)$/, 'Use an isolated localhost QA server on port 5190, 5194 or 5195.');
const executablePath = process.env.RMC2_BROWSER_EXECUTABLE || ['/Applications/Brave Browser.app/Contents/MacOS/Brave Browser', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(existsSync);
assert.ok(executablePath, 'No Chromium-based browser found. Set RMC2_BROWSER_EXECUTABLE.');
const shots = 'test-results/moa-staff';
mkdirSync(shots, { recursive: true });
const dataDir = path.resolve(process.env.RMC2_DATA_DIR || 'test-results/moa-staff/qa-data');
assert.ok(dataDir.includes(path.sep + 'test-results' + path.sep), 'The data directory must be inside test-results/.');
let db; // opened after the first sign-in (the QA server creates the database on its first request)
const row = id => JSON.parse(db.prepare('SELECT data FROM inquiries WHERE id=?').get(id).data);

const PASSWORD = 'Rmc2Local!2026';
const checks = [], errors = [];
const pass = label => { checks.push(label); console.log('PASS ' + label); };

async function apiCall(ctx, route, body) {
  const res = body === undefined ? await ctx.request.get(base + '/api/operations/' + route) : await ctx.request.post(base + '/api/operations/' + route, { data: body });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* non-json */ }
  return { status: res.status(), json, text };
}
async function login(ctx, email) {
  const res = await ctx.request.post(base + '/api/operations/login', { data: { email, password: PASSWORD } });
  assert.ok(res.ok(), 'login ' + email + ': ' + res.status());
}
async function seedReleasedClient(cryssaCtx, emersonCtx, company, templateId = 'd024') {
  const sample = Buffer.from(await (await cryssaCtx.request.get(base + '/api/operations/sample-form')).body());
  const book = new ExcelJS.Workbook(); await book.xlsx.load(sample);
  const sheet = book.worksheets[0];
  for (const cell of ['B10', 'D14', 'B21']) sheet.getCell(cell).value = company;
  sheet.getCell('G7').value = '0917' + String(Math.floor(1000000 + Math.random() * 8999999));
  const intake = await cryssaCtx.request.post(base + '/api/operations/intake', { multipart: { sender: 'moa-staff-' + randomUUID().slice(0, 8) + '@example.test', ownerId: 'soa', file: { name: 'moa-staff.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: Buffer.from(await book.xlsx.writeBuffer()) } } });
  assert.equal(intake.status(), 201, 'intake: ' + await intake.text());
  let rec = (await intake.json()).inquiry;
  const tab = randomUUID();
  await apiCall(cryssaCtx, `inquiries/${rec.id}/activity`, { tab, action: 'start' });
  const saved = await apiCall(cryssaCtx, `inquiries/${rec.id}/save`, { revision: rec.revision, fields: { ...rec.fields, employeeAges: '25–58', dependents: '0', payment: 'Annual', division: 'Division 4', branch: 'Antipolo' }, templateId, notes: '', email: rec.email, emailOverrides: [] });
  assert.equal(saved.status, 200, 'save: ' + saved.text); rec = saved.json.inquiry;
  const gen = await apiCall(cryssaCtx, `inquiries/${rec.id}/generate`, { revision: rec.revision });
  assert.equal(gen.status, 200, 'generate: ' + gen.text); rec = gen.json.inquiry;
  const sub = await apiCall(cryssaCtx, `inquiries/${rec.id}/submit`, { revision: rec.revision });
  assert.equal(sub.status, 200, 'submit: ' + sub.text); rec = sub.json.inquiry;
  const approved = await apiCall(emersonCtx, `inquiries/${rec.id}/decision`, { revision: rec.revision, version: 1, action: 'approve', note: '', flags: [] });
  assert.equal(approved.status, 200, 'approve: ' + approved.text);
  return { ...approved.json.inquiry, company };
}
async function requestMoa(ownerCtx, id) {
  const res = await apiCall(ownerCtx, `my-clients/${id}/moa-request`, { signatory: '[TEST] Juan Dela Cruz', designation: '[TEST] President', effectiveDate: '', note: '[TEST] special terms' });
  assert.equal(res.status, 201, 'moa-request: ' + res.text);
  return res.json.client;
}
async function textPdf(label) {
  const doc = await PDFDocument.create(), font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < 2; i++) doc.addPage().drawText('[TEST] Finished MOA ' + label + ' page ' + (i + 1), { x: 50, y: 700, size: 14, font });
  return Buffer.from(await doc.save());
}

const noOverflow = async (page, label) => {
  const { scrollWidth, innerWidth } = await page.evaluate(() => ({ scrollWidth: document.documentElement.scrollWidth, innerWidth: window.innerWidth }));
  assert.ok(scrollWidth <= innerWidth + 1, `${label}: horizontal overflow (${scrollWidth} > ${innerWidth})`);
};
/** At the bottom of the page, the workspace content (main column and rail) must end above the fixed action bar. */
const barClear = async (page, label) => {
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await page.waitForTimeout(200);
  const { content, bar } = await page.evaluate(() => ({ content: document.querySelector('.ops-workspace-shell')?.getBoundingClientRect().bottom ?? 0, bar: document.querySelector('.ops-action-bar')?.getBoundingClientRect().top ?? Infinity }));
  assert.ok(content <= bar + 1, `${label}: the action bar covers content (${content} > ${bar})`);
  await page.evaluate(() => window.scrollTo(0, 0));
};
/** pdf.js redraws every MOA / proposal page after a viewport change, which keeps a headless page busy for a while; wait until frames flow again. */
const settle = async page => {
  const start = Date.now();
  for (let quick = 0; quick < 3 && Date.now() - start < 180000;) {
    const t0 = Date.now();
    const done = await Promise.race([page.evaluate(() => new Promise(res => requestAnimationFrame(() => res(true)))), new Promise(res => setTimeout(() => res(false), 2000))]);
    quick = done && Date.now() - t0 < 300 ? quick + 1 : 0;
  }
};
const calm = async page => {
  try { await page.waitForFunction(() => !document.querySelector('[data-sonner-toast]'), null, { timeout: 15000 }); }
  catch { throw new Error('A toast stayed open: ' + (await page.locator('[data-sonner-toast]').evaluateAll(list => list.map(n => n.outerHTML.slice(0, 600)))).join(' | ')); }
};
// Toasts only time out on the page in front (sonner pauses while a page is hidden), so bring the page forward first.
// Viewport screenshots only: a full-page capture makes pdf.js redraw every page at once. `at` scrolls that element to the top first.
const shot = async (page, name, at) => {
  if (at) await at.evaluate(element => element.scrollIntoView({ block: 'start' }));
  await settle(page); await calm(page);
  return page.screenshot({ path: `${shots}/${name}.png` });
};
const toast = (page, text) => page.locator('[data-sonner-toast]').filter({ hasText: text }).first().waitFor();
/** Holds the next POST to `pattern` until `release()`, so a test can look at the form while it is sending; release() lets it through and removes the hold. */
async function hold(page, pattern) {
  let letGo; const gate = new Promise(resolve => { letGo = resolve; });
  await page.route(pattern, async route => { await gate; await route.continue(); }, { times: 1 });
  return { release: () => letGo() };
}
const panelOf = page => page.getByRole('region', { name: 'MOA preparation' });
const bar = page => page.getByRole('region', { name: 'Next action' });
const openInquiry = async (page, id) => { await page.bringToFront(); await page.goto(base + '/#inquiry/' + id); await panelOf(page).waitFor(); };
const startHandling = async page => {
  await page.bringToFront();
  await bar(page).getByRole('button', { name: 'Start handling' }).first().click();
  await page.getByText('Handling:').first().waitFor();
};

const browser = await chromium.launch({ executablePath, headless: true });
try {
  const viewport = { width: 1280, height: 900 };
  const cryssa = await browser.newContext({ viewport, acceptDownloads: true }), emerson = await browser.newContext({ viewport }), zeo = await browser.newContext({ viewport }), soa = await browser.newContext();
  await login(cryssa, 'cryssa@rmc2.local'); await login(emerson, 'emerson@rmc2.local'); await login(zeo, 'zeo@rmc2.local'); await login(soa, 'soa@rmc2.local');
  db = new DatabaseSync(path.join(dataDir, 'rmc2.sqlite')); db.exec('PRAGMA busy_timeout=5000');
  const boot = (await apiCall(cryssa, 'bootstrap')).json;
  const name = id => boot.users.find(u => u.id === id)?.name || id;
  const moaTemplates = (await apiCall(cryssa, 'moa-templates')).json.templates;
  const suggested = moaTemplates.find(t => t.active && t.proposalTemplateIds?.includes('d024'));
  assert.ok(suggested, 'a BureauHealth MOA is paired with d024');
  const tag = randomUUID().slice(0, 6);
  // MOA_STAFF_ONLY=base,7,8,9 runs some sections only (the fix-round RED runs); by default everything runs.
  const only = process.env.MOA_STAFF_ONLY?.split(',');
  const want = section => !only || only.includes(section);
  const seeded = {};
  for (const [key, section, templateId] of [['A', 'base'], ['B', 'base'], ['C', 'base'], ['D', 'base'], ['E', 'base'], ['F', '7'], ['G', '8'], ['H', '9', 'd023'], ['I', '10']]) {
    if (!want(section)) continue;
    seeded[key] = await seedReleasedClient(cryssa, emerson, `[TEST] MOA Staff ${key} ${tag}`, templateId);
    await requestMoa(soa, seeded[key].id);
  }
  const { A, B, C, D, E, F, G, H, I } = seeded;

  const page = await cryssa.newPage(); page.setDefaultTimeout(30000);
  page.on('pageerror', e => errors.push('cryssa: ' + e.message));
  const proposalSaves = [];
  page.on('request', r => { if (/\/api\/operations\/inquiries\/[^/]+\/save$/.test(new URL(r.url()).pathname)) proposalSaves.push(r.url()); });

  const review = await emerson.newPage(); review.setDefaultTimeout(30000);
  review.on('pageerror', e => errors.push('emerson: ' + e.message));
  if (want('base')) {
  // ---- 1. Employee: Inquiries › MOA, suggested template, pre-filled fields, change Signatory, Word, Generate / preview, submit.
  await page.goto(base + '/#inquiries/all');
  await page.getByRole('button', { name: /^MOA \d+$/ }).click();
  await page.getByRole('link', { name: 'Open ' + A.company }).click();
  const panel = panelOf(page);
  await panel.waitFor();
  await panel.getByText('Proposal prepared by: ' + name('cryssa')).waitFor();
  await panel.locator(`input[type="radio"][value="${suggested.id}"]`).waitFor({ state: 'attached' });
  assert.equal(await panel.locator(`input[type="radio"][value="${suggested.id}"]`).isChecked(), true, 'the suggested MOA template is pre-selected');
  assert.equal(await panel.locator('.ops-oc-picker-card.selected').getByText('Suggested').count(), 1, 'the selected card is marked Suggested');
  assert.equal(await panel.getByLabel('Account name').inputValue(), A.company);
  assert.equal(await panel.getByLabel('Signatory').inputValue(), '[TEST] Juan Dela Cruz');
  assert.equal(await panel.getByLabel('Designation').inputValue(), '[TEST] President');
  assert.equal(await panel.getByLabel('Signatory').isDisabled(), true, 'read-only before Start handling');
  pass('Employee opens an MOA requested inquiry from Inquiries › MOA: suggested template pre-selected, fields pre-filled, read-only until handling');

  await startHandling(page);
  assert.equal(await panel.getByLabel('Signatory').isDisabled(), false);
  assert.equal(row(A.id).history.some(h => h.action === 'Started handling MOA' && h.actorId === 'cryssa'), true, 'lease logged as Started handling MOA');
  await panel.getByLabel('Signatory').fill('[TEST] Maria Santos');
  await panel.getByText('Changed from proposal').first().waitFor();
  pass('Changing Signatory shows the "Changed from proposal" note');

  const [download] = await Promise.all([page.waitForEvent('download'), panel.getByRole('button', { name: 'Download pre-filled Word file' }).click()]);
  assert.match(download.suggestedFilename(), /MOA draft\.docx$/);
  assert.equal(row(A.id).moa.fields.signatory, '[TEST] Maria Santos', 'the Word download saved the edits first');
  pass('Download pre-filled Word file saves the edits first and downloads the .docx');

  await panel.getByRole('button', { name: 'Generate / preview' }).click();
  await toast(page, 'MOA prepared');
  await panel.getByRole('region', { name: 'MOA preview' }).getByText(/\d+ pages/).waitFor({ timeout: 60000 });
  const checkList = panel.getByRole('region', { name: 'MOA checks' });
  await checkList.getByText(/Verify Signatory/).waitFor();
  assert.equal(row(A.id).moa.status, 'Preparing MOA');
  await shot(page, 'workspace-moa-panel-1280', panel);
  await shot(page, 'workspace-moa-checks-1280', checkList);
  await page.setViewportSize({ width: 390, height: 844 });
  await settle(page);
  await noOverflow(page, 'workspace 390'); await barClear(page, 'workspace 390');
  await shot(page, 'workspace-moa-panel-390', panel);
  await shot(page, 'workspace-moa-checks-390', checkList);
  await page.setViewportSize(viewport);
  await settle(page);
  pass('Generate / preview renders the MOA preview and the checks list (Verify Signatory); 390px has no horizontal scroll and the bar covers nothing');

  await bar(page).getByRole('button', { name: 'Submit for approval' }).click();
  await toast(page, 'MOA sent for approval');
  await page.locator('.ops-ws-heading').getByText('MOA awaiting approval').waitFor();
  assert.equal(row(A.id).moa.status, 'MOA awaiting approval');
  assert.deepEqual(proposalSaves, [], 'the proposal save route is never called while the MOA is active');
  pass('Submit for approval moves the MOA to MOA awaiting approval');

  // ---- 2. Approver: Approval Queue shows the MOA tag and the warnings; approve & release.
  await review.bringToFront();
  await review.goto(base + '/#approval-queue');
  const queueRow = review.getByRole('link', { name: 'Open ' + A.company });
  await queueRow.waitFor();
  assert.equal(await queueRow.locator('.ops-moa-chip').filter({ hasText: /^MOA$/ }).count(), 1, 'Approval Queue row has the MOA tag');
  await queueRow.click();
  const rpanel = panelOf(review);
  await rpanel.waitFor();
  await rpanel.getByText('Submitted version 1').waitFor();
  await rpanel.getByRole('region', { name: 'MOA checks' }).getByText(/Verify Signatory/).waitFor();
  await rpanel.getByRole('region', { name: 'MOA preview' }).getByText(/\d+ pages/).waitFor({ timeout: 60000 });
  await shot(review, 'supervisor-review-moa-1280', rpanel);
  await review.setViewportSize({ width: 390, height: 844 });
  await settle(review);
  await noOverflow(review, 'review 390'); await barClear(review, 'review 390');
  await shot(review, 'supervisor-review-moa-390', rpanel);
  await shot(review, 'supervisor-review-moa-checks-390', rpanel.getByRole('region', { name: 'MOA checks' }));
  await review.setViewportSize(viewport); await settle(review);
  pass('Approval Queue shows the MOA tag; Supervisor Review shows the version, its warnings and preview (390px clean)');

  await bar(review).getByRole('button', { name: 'Approve & release' }).click();
  await toast(review, 'MOA approved');
  await rpanel.getByText(/MOA released/).first().waitFor();
  assert.equal(row(A.id).moa.status, 'MOA released');
  pass('Approve & release releases the MOA');

  // The work lists (To prepare, Awaiting approval, Approval Queue) drop it. Inquiries › MOA lists every client with an MOA (Task 5), so there it reads MOA released.
  const listed = async (hash, tab) => {
    await review.goto(base + '/#' + hash);
    if (tab) await review.getByRole('button', { name: new RegExp('^' + tab + ' \\d+$') }).click();
    await review.getByLabel('Search inquiries').fill(A.company);
    await review.waitForFunction(() => !document.querySelector('.dir-register[aria-busy="true"]'));
    await review.waitForTimeout(1200);
    await review.waitForFunction(() => !document.querySelector('.dir-register[aria-busy="true"]'));
    return review.getByRole('link', { name: 'Open ' + A.company });
  };
  for (const [hash, tab] of [['inquiries/all', 'To prepare'], ['inquiries/all', 'Awaiting approval'], ['approval-queue', '']]) assert.equal(await (await listed(hash, tab)).count(), 0, `the released MOA leaves ${hash} ${tab}`);
  const moaTab = await listed('inquiries/all', 'MOA');
  assert.equal(await moaTab.locator('.ops-moa-chip.released').count(), 1, 'Inquiries › MOA reads MOA released');
  await review.goto(base + '/#closed/sent');
  await review.getByLabel('Search inquiries').fill(A.company);
  const archived = review.getByRole('link', { name: 'Open ' + A.company });
  await archived.waitFor();
  assert.equal(await archived.locator('.ops-moa-chip.released').filter({ hasText: 'MOA released' }).count(), 1);
  pass('The inquiry leaves the active lists and shows MOA released in Archives › Released');

  // ---- 3. Attach path via file chooser; the approver returns it with a note. (openInquiry brings each page to the front.)
  await openInquiry(page, B.id);
  await startHandling(page);
  const pb = panelOf(page);
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), pb.getByRole('button', { name: 'Attach MOA (PDF)' }).click()]);
  await chooser.setFiles({ name: 'TEST finished moa.pdf', mimeType: 'application/pdf', buffer: await textPdf('B') });
  await toast(page, 'MOA PDF attached');
  await pb.getByText('TEST finished moa.pdf').first().waitFor();
  await pb.getByRole('region', { name: 'MOA checks' }).getByText(/Attached MOA — review the attached PDF itself/).waitFor();
  assert.equal(row(B.id).moa.generated.attached.filename, 'TEST finished moa.pdf');
  await bar(page).getByRole('button', { name: 'Submit for approval' }).click();
  await toast(page, 'MOA sent for approval');
  assert.equal(row(B.id).moa.status, 'MOA awaiting approval');
  pass('Attach MOA (PDF) through the file chooser, then Submit for approval');

  await openInquiry(review, B.id);
  await panelOf(review).getByText('Submitted version 1').waitFor();
  await bar(review).getByRole('button', { name: 'Return for correction' }).click();
  const ret = review.getByRole('dialog', { name: 'Return MOA for correction' });
  await ret.waitFor();
  await ret.getByLabel('Correction note').fill('[TEST] Use the full registered name.');
  // The flags use the shared MOA field labels (types.ts MOA_FIELD_LABELS), in this order.
  assert.deepEqual(await ret.locator('.ops-moa-flags label').allInnerTexts(), ['Account name', 'Address', 'Signatory', 'Designation', 'Effective date', 'MOA template', 'MOA content (terms)'], 'the return flags');
  await ret.getByLabel('Account name').check();
  await ret.getByLabel('MOA content (terms)').check();
  await shot(review, 'return-dialog-1280');
  // Held in flight: the note and the flags are locked while the return is sending.
  const held = await hold(review, '**/api/operations/inquiries/*/moa/decision');
  await ret.getByRole('button', { name: 'Send correction request' }).click();
  await ret.getByRole('button', { name: 'Returning…' }).waitFor();
  assert.equal(await ret.getByLabel('Correction note').isDisabled(), true, 'the note is locked while sending');
  assert.equal(await ret.locator('.ops-moa-flags input:not([disabled])').count(), 0, 'the flags are locked while sending');
  held.release();
  await toast(review, 'MOA returned');
  assert.equal(row(B.id).moa.status, 'MOA needs correction');
  assert.deepEqual(row(B.id).moa.returnFlags, ['Account name', 'MOA content (terms)'], 'the server keeps the ticked labels');
  await openInquiry(page, B.id);
  await panelOf(page).getByText('[TEST] Use the full registered name.').waitFor();
  pass('Return for correction asks for a note, flags use the shared labels, the form locks while sending; the preparer sees the note');

  // ---- 4. The Head's own MOA: Release without a second approval.
  await openInquiry(review, C.id);
  await startHandling(review);
  const pc = panelOf(review);
  await pc.getByRole('button', { name: 'Generate / preview' }).click();
  await toast(review, 'MOA prepared');
  await bar(review).getByRole('button', { name: 'Release', exact: true }).click();
  const rel = review.getByRole('dialog', { name: 'Release without a second approval' });
  await rel.waitFor();
  await rel.getByRole('region', { name: 'Checks before release' }).waitFor();
  await rel.getByRole('button', { name: 'Release', exact: true }).click();
  await toast(review, 'MOA released');
  assert.equal(row(C.id).moa.status, 'MOA released');
  assert.ok(row(C.id).history.some(h => /Prepared and released MOA v1 — no second approval/.test(h.action)));
  const zeoNotices = (await apiCall(zeo, 'bootstrap')).json.notifications.filter(n => n.inquiryId === C.id && n.title === 'Released without a second approval');
  assert.equal(zeoNotices.length, 1, 'the other approver is told');
  pass('The Head releases their own MOA with Release (confirmation with checks); the other approvers are told');

  // ---- 5. Close request asks for a reason (390px and 1280px).
  for (const [width, label] of [[390, '390'], [1280, '1280']]) {
    await review.setViewportSize({ width, height: width === 390 ? 844 : 900 }); await review.bringToFront();
    await openInquiry(review, D.id);
    if (width === 390) await bar(review).getByRole('button', { name: 'More' }).click();
    await bar(review).getByRole('button', { name: 'Close request' }).click();
    const close = review.getByRole('dialog', { name: 'Close the MOA request' });
    await close.waitFor();
    assert.equal(await close.getByRole('button', { name: 'Close request' }).isDisabled(), true, 'a reason is required');
    await noOverflow(review, 'close dialog ' + label);
    await shot(review, 'close-request-dialog-' + label);
    if (width === 390) { await close.getByRole('button', { name: 'Cancel' }).click(); continue; }
    await close.getByLabel('Reason').fill('[TEST] The client chose another provider.');
    const held = await hold(review, '**/api/operations/inquiries/*/moa/close-request');
    await close.getByRole('button', { name: 'Close request' }).click();
    await close.getByRole('button', { name: 'Closing…' }).waitFor();
    assert.equal(await close.getByLabel('Reason').isDisabled(), true, 'the reason is locked while sending');
    held.release();
    await toast(review, 'MOA request closed');
  }
  assert.equal(row(D.id).moa.status, 'Not requested');
  assert.equal(row(D.id).moa.requests.at(-1).closedReason, '[TEST] The client chose another provider.');
  await panelOf(review).waitFor({ state: 'detached' });
  pass('Close request asks for a reason, locks it while sending and closes the request (panel gone)');

  await page.bringToFront();
  // ---- 6. Autosave: leaving the workspace saves the MOA through moa/save (never the proposal save), then pagehide does too.
  await openInquiry(page, E.id);
  await startHandling(page);
  await panelOf(page).getByLabel('Address').fill('[TEST] 1 Leave Street, Antipolo');
  await page.getByRole('button', { name: 'Back to inquiries' }).click();
  await page.getByRole('heading', { name: /Inquiries/ }).first().waitFor();
  await page.waitForTimeout(500);
  assert.equal(row(E.id).moa.fields.address, '[TEST] 1 Leave Street, Antipolo', 'leaving saved the MOA edits');
  assert.equal(row(E.id).moa.status, 'Preparing MOA');
  const leaseAfter = db.prepare('SELECT COUNT(*) n FROM inquiry_activity WHERE inquiry_id=?').get(E.id).n;
  assert.equal(leaseAfter, 0, 'the lease is released after leaving');
  await openInquiry(page, E.id);
  await startHandling(page);
  await panelOf(page).getByLabel('Designation').fill('[TEST] Chief Executive');
  await page.goto('about:blank');
  let saved = '';
  for (let i = 0; i < 50 && saved !== '[TEST] Chief Executive'; i++) { await new Promise(r => setTimeout(r, 200)); saved = row(E.id).moa.fields.designation; }
  assert.equal(saved, '[TEST] Chief Executive', 'pagehide saved the MOA edits');
  assert.deepEqual(proposalSaves, [], 'the proposal save route is never called for MOA work');
  pass('Leaving (in-app and pagehide) saves the MOA through moa/save and releases the lease; the proposal save is never called');

  }

  // ---- 7. Field alignment, buttons an Employee never gets, and MOA template list failures (fix round 1: I2, I3, M6).
  if (want('7')) {
    await openInquiry(page, F.id);
    await startHandling(page);
    const pf = panelOf(page);
    const tops = await Promise.all(['Account name', 'Address'].map(label => pf.getByLabel(label).evaluate(element => element.getBoundingClientRect().top)));
    assert.ok(Math.abs(tops[0] - tops[1]) <= 1, `Account name and Address sit on one row at 1280px (${tops.join(' vs ')})`);
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), pf.getByRole('button', { name: 'Attach MOA (PDF)' }).click()]);
    await chooser.setFiles({ name: 'TEST attached F.pdf', mimeType: 'application/pdf', buffer: await textPdf('F') });
    await toast(page, 'MOA PDF attached');
    const submitF = bar(page).getByRole('button', { name: 'Submit for approval' });
    await submitF.waitFor();
    assert.equal(await submitF.isDisabled(), false);
    assert.equal(await bar(page).getByRole('button', { name: 'Release', exact: true }).count(), 0, 'an Employee never gets Release');
    assert.equal(await bar(page).getByRole('button', { name: 'Close request' }).count(), 0, 'an Employee never gets Close request');
    pass('1280px form rows line up; an Employee sees Submit for approval, never Release or Close request');

    // The MOA template list fails to load: say so, never "no longer available"; nothing can be sent meanwhile.
    await page.route('**/api/operations/moa-templates', route => route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'down' }) }));
    await page.reload(); await panelOf(page).waitFor(); await startHandling(page);
    await panelOf(page).getByText('We couldn’t load the MOA templates. Please try again.').waitFor();
    await bar(page).getByText('The MOA templates could not be loaded. Choose Try again in step 2.').waitFor();
    assert.equal(await panelOf(page).getByText(/no longer available/).count(), 0, 'a failed load is not reported as a retired template');
    assert.equal(await bar(page).getByRole('button', { name: 'Submit for approval' }).isDisabled(), true);
    await page.unroute('**/api/operations/moa-templates');
    // The chosen template is retired while a PDF is attached for it: Submit is locked with the server's reason (it would refuse with 400).
    const chosen = row(F.id).moa.templateId;
    assert.ok(chosen, 'F has an MOA template chosen');
    await page.route('**/api/operations/moa-templates', async route => { const response = await route.fetch(); const body = await response.json(); body.templates = body.templates.map(item => item.id === chosen ? { ...item, active: false } : item); await route.fulfill({ response, json: body }); });
    await page.reload(); await panelOf(page).waitFor(); await startHandling(page);
    await bar(page).getByText('The chosen MOA template is no longer available. Choose another one, or clear the template for an attached PDF.').waitFor();
    assert.equal(await bar(page).getByRole('button', { name: 'Submit for approval' }).isDisabled(), true, 'Submit is locked while the attached PDF’s template is retired');
    await page.unroute('**/api/operations/moa-templates');
    await page.getByRole('button', { name: 'Release to queue' }).first().click();
    await page.getByRole('heading', { name: /Inquiries/ }).first().waitFor(); // releasing goes back to the list; let it finish before the next navigation
    pass('A failed MOA template load is reported as such; a retired template on an attached PDF locks Submit with the reason');
  }

  // ---- 8. Leaving after the owner cancelled meanwhile (409): the newer copy loads and the second leave goes through (fix round 1: I1).
  if (want('8')) {
    await openInquiry(page, G.id);
    await startHandling(page);
    await panelOf(page).getByLabel('Address').fill('[TEST] 8 Conflict Road');
    const cancelled = await apiCall(soa, `my-clients/${G.id}/moa-cancel`, {});
    assert.equal(cancelled.status, 200, 'owner cancel: ' + cancelled.text);
    const saves = [];
    const countSaves = request => { if (request.url().endsWith(`/inquiries/${G.id}/moa/save`)) saves.push(request.url()); };
    page.on('request', countSaves);
    await page.getByRole('button', { name: 'Back to inquiries' }).click();
    await toast(page, 'Your MOA draft could not be saved');
    await page.waitForTimeout(1500); // well inside the app's 10-second poll: only the guard's own refresh can have loaded the newer copy
    await page.getByRole('button', { name: 'Back to inquiries' }).click();
    await page.getByRole('heading', { name: /Inquiries/ }).first().waitFor({ timeout: 8000 });
    page.off('request', countSaves);
    assert.equal(saves.length, 1, 'the second leave does not retry the stale save');
    assert.equal(row(G.id).moa.status, 'Not requested');
    pass('A 409 on leaving loads the newer copy; leaving again works instead of retrying the stale save');
  }

  // ---- 9. A plan without an MOA template (d023): no suggestion, the no-template option, attach and submit (fix round 1: M6).
  if (want('9')) {
    await openInquiry(page, H.id);
    const ph = panelOf(page);
    await ph.locator('input[type="radio"][value=""]').waitFor({ state: 'attached' });
    assert.equal(await ph.locator('input[type="radio"][value=""]').isChecked(), true, 'the no-template option is selected');
    assert.equal(await ph.getByText('Suggested', { exact: true }).count(), 0, 'nothing is suggested for d023');
    await startHandling(page);
    assert.equal(await ph.getByRole('button', { name: 'Generate / preview' }).isDisabled(), true, 'Generate needs a template');
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), ph.getByRole('button', { name: 'Attach MOA (PDF)' }).click()]);
    await chooser.setFiles({ name: 'TEST d023 moa.pdf', mimeType: 'application/pdf', buffer: await textPdf('H') });
    await toast(page, 'MOA PDF attached');
    await bar(page).getByRole('button', { name: 'Submit for approval' }).click();
    await toast(page, 'MOA sent for approval');
    assert.equal(row(H.id).moa.status, 'MOA awaiting approval');
    assert.equal(row(H.id).moa.submissions.at(-1).warnings.some(w => /MOA plan/.test(w)), false, 'no plan-mismatch warning without a template');
    pass('d023: no suggestion, the no-template option, attach the PDF and submit for approval');
  }

  // ---- 10. Colleague-prepared MOA released by an approver: dialog names the colleague (never "You prepared it"), notifies them and logs colleague audit (Stage C L3).
  if (want('10')) {
    const tab = randomUUID();
    await apiCall(cryssa, `inquiries/${I.id}/activity`, { tab, action: 'start' });
    let recI = row(I.id);
    const savedI = await apiCall(cryssa, `inquiries/${I.id}/moa/save`, { revision: recI.revision, fields: recI.moa.fields, templateId: recI.moa.templateId, notes: '' });
    assert.equal(savedI.status, 200, 'save I: ' + savedI.text); recI = savedI.json.inquiry;
    const genI = await apiCall(cryssa, `inquiries/${I.id}/moa/generate`, { revision: recI.revision });
    assert.equal(genI.status, 200, 'generate I: ' + genI.text);
    await apiCall(cryssa, `inquiries/${I.id}/activity`, { tab, action: 'leave' });

    await openInquiry(review, I.id);
    await startHandling(review);
    await bar(review).getByRole('button', { name: 'Release', exact: true }).click();
    const rel = review.getByRole('dialog', { name: 'Release without a second approval' });
    await rel.waitFor();
    await rel.getByText(`${name('cryssa')} prepared it; releasing it now skips the second approval.`).waitFor();
    assert.equal(await rel.getByText(/You prepared it/).count(), 0, 'dialog must not say You prepared it for a colleague’s MOA');
    await rel.getByRole('button', { name: 'Release', exact: true }).click();
    await toast(review, 'MOA released');
    const releasedI = row(I.id);
    assert.equal(releasedI.moa.status, 'MOA released');
    assert.ok(releasedI.history.some(h => h.action === "Released a colleague's MOA without a second approval" && h.actorId === 'emerson'));
    const cryssaNotified = (await apiCall(cryssa, 'bootstrap')).json.notifications.filter(n => n.inquiryId === I.id && n.title === 'MOA released');
    assert.equal(cryssaNotified.length, 1, 'the colleague preparer receives MOA released');
    assert.ok(cryssaNotified[0].message.includes(I.company), 'the colleague preparer notice names the client');
    const zeoNotified = (await apiCall(zeo, 'bootstrap')).json.notifications.filter(n => n.inquiryId === I.id && n.title === 'Released without a second approval');
    assert.equal(zeoNotified.length, 1, 'other approvers receive Released without a second approval');
    pass("Colleague-prepared MOA release dialog names the preparer (not 'You prepared it'), notifies them and writes colleague audit");
  }

  assert.deepEqual(errors, [], 'no page errors');
  console.log(`\n${checks.length} checks passed.`);
} finally {
  await browser.close();
}
