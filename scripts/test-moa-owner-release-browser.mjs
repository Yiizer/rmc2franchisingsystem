// MOA flow Task 9b: the owner's released MOA card (Download / View MOA, Request an MOA revision, revision history) and the staff
// "Close revision" action, in a real browser. Isolated localhost QA server only (never .data, never online; LibreOffice required):
//   rm -rf test-results/moa-owner-9b/qa-data; RMC2_DATA_DIR=$PWD/test-results/moa-owner-9b/qa-data RMC2_SEED_DEMO=1 RMC2_STAFF_IMPORT=on RMC2_OFFICE_EXECUTABLE=/Applications/LibreOffice.app/Contents/MacOS/soffice node node_modules/next/dist/bin/next dev -p 5190 -H 127.0.0.1
//   RMC2_TEST_URL=http://127.0.0.1:5190 RMC2_DATA_DIR=$PWD/test-results/moa-owner-9b/qa-data node scripts/test-moa-owner-release-browser.mjs
// RMC2_PROPOSAL_EMAIL must be unset (off). Fixtures are [TEST] records. Screenshots go to test-results/moa-owner-9b/.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import ExcelJS from 'exceljs';
import { chromium } from 'playwright-core';

const base = (process.env.RMC2_TEST_URL || 'http://127.0.0.1:5190').replace(/\/$/, '');
assert.match(base, /^http:\/\/(?:127\.0\.0\.1|localhost):(5190|5194|5195)$/, 'Use an isolated localhost QA server on port 5190, 5194 or 5195.');
const executablePath = process.env.RMC2_BROWSER_EXECUTABLE || ['/Applications/Brave Browser.app/Contents/MacOS/Brave Browser', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(existsSync);
assert.ok(executablePath, 'No Chromium-based browser found. Set RMC2_BROWSER_EXECUTABLE.');
const shots = 'test-results/moa-owner-9b';
mkdirSync(shots, { recursive: true });
const dataDir = path.resolve(process.env.RMC2_DATA_DIR || 'test-results/moa-owner-9b/qa-data');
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
async function ok(ctx, route, body, expected = 200) {
  const res = await apiCall(ctx, route, body);
  assert.equal(res.status, expected, route + ': ' + res.text.slice(0, 400));
  return res.json;
}
async function login(ctx, email) {
  const res = await ctx.request.post(base + '/api/operations/login', { data: { email, password: PASSWORD } });
  assert.ok(res.ok(), 'login ' + email + ': ' + res.status());
}

/** A released proposal (d024, BureauHealth) for the SOA, then an MOA requested, generated, submitted by cryssa and approved by emerson. */
async function releasedMoa(cryssa, emerson, soa, company) {
  const sample = Buffer.from(await (await cryssa.request.get(base + '/api/operations/sample-form')).body());
  const book = new ExcelJS.Workbook(); await book.xlsx.load(sample);
  const sheet = book.worksheets[0];
  for (const cell of ['B10', 'D14', 'B21']) sheet.getCell(cell).value = company;
  sheet.getCell('G7').value = '0917' + String(Math.floor(1000000 + Math.random() * 8999999));
  const intake = await cryssa.request.post(base + '/api/operations/intake', { multipart: { sender: 'moa-9b-' + randomUUID().slice(0, 8) + '@example.test', ownerId: 'soa', file: { name: 'moa-9b.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: Buffer.from(await book.xlsx.writeBuffer()) } } });
  assert.equal(intake.status(), 201, 'intake: ' + await intake.text());
  let rec = (await intake.json()).inquiry;
  const tab = randomUUID();
  await ok(cryssa, `inquiries/${rec.id}/activity`, { tab, action: 'start' });
  rec = (await ok(cryssa, `inquiries/${rec.id}/save`, { revision: rec.revision, fields: { ...rec.fields, employeeAges: '25–58', dependents: '0', payment: 'Annual', division: 'Division 4', branch: 'Antipolo' }, templateId: 'd024', notes: '', email: rec.email, emailOverrides: [] })).inquiry;
  rec = (await ok(cryssa, `inquiries/${rec.id}/generate`, { revision: rec.revision })).inquiry;
  rec = (await ok(cryssa, `inquiries/${rec.id}/submit`, { revision: rec.revision })).inquiry;
  await ok(cryssa, `inquiries/${rec.id}/activity`, { tab, action: 'leave' });
  rec = (await ok(emerson, `inquiries/${rec.id}/decision`, { revision: rec.revision, version: 1, action: 'approve', note: '', flags: [] })).inquiry;
  await ok(soa, `my-clients/${rec.id}/moa-request`, { signatory: '[TEST] Juan Dela Cruz', designation: '[TEST] President', effectiveDate: '', note: '' }, 201);
  return await prepareAndRelease(cryssa, emerson, rec.id);
}
/** Staff prepare the open MOA (or MOA revision) from its template and the Head approves it (or, with action 'return', returns it for correction). */
async function prepareAndRelease(cryssa, emerson, id, action = 'approve') {
  const tab = randomUUID();
  await ok(cryssa, `inquiries/${id}/activity`, { tab, action: 'start' });
  let rec = row(id);
  rec = (await ok(cryssa, `inquiries/${id}/moa/save`, { revision: rec.revision, fields: rec.moa.fields, templateId: rec.moa.templateId, notes: '' })).inquiry;
  rec = (await ok(cryssa, `inquiries/${id}/moa/generate`, { revision: rec.revision })).inquiry;
  rec = (await ok(cryssa, `inquiries/${id}/moa/submit`, { revision: rec.revision })).inquiry;
  await apiCall(cryssa, `inquiries/${id}/activity`, { tab, action: 'leave' });
  rec = (await ok(emerson, `inquiries/${id}/moa/decision`, { revision: row(id).revision, version: rec.moa.submissions.at(-1).version, action, note: action === 'return' ? '[TEST] Please check the address again.' : '', flags: action === 'return' ? ['Address'] : [] })).inquiry;
  assert.equal(rec.moa.status, action === 'return' ? 'MOA needs correction' : 'MOA released');
  return rec;
}

const noOverflow = async (page, label) => {
  const { scrollWidth, innerWidth } = await page.evaluate(() => ({ scrollWidth: document.documentElement.scrollWidth, innerWidth: window.innerWidth }));
  assert.ok(scrollWidth <= innerWidth + 1, `${label}: horizontal overflow (${scrollWidth} > ${innerWidth})`);
};
/** pdf.js redraws proposal pages after a viewport change, which keeps a headless page busy; wait until frames flow again. */
const settle = async page => {
  const start = Date.now();
  for (let quick = 0; quick < 3 && Date.now() - start < 180000;) {
    const t0 = Date.now();
    const done = await Promise.race([page.evaluate(() => new Promise(res => requestAnimationFrame(() => res(true)))), new Promise(res => setTimeout(() => res(false), 2000))]);
    quick = done && Date.now() - t0 < 300 ? quick + 1 : 0;
  }
};
const calm = page => page.waitForFunction(() => !document.querySelector('[data-sonner-toast]'), null, { timeout: 15000 });
const shot = async (page, name, at) => {
  if (at) await at.evaluate(element => element.scrollIntoView({ block: 'start' }));
  // Park the pointer away from the sidebar (a hover expands the rail over the content) and let a resize's transitions finish.
  const size = page.viewportSize(); await page.mouse.move(size.width - 4, size.height / 2); await page.waitForTimeout(400);
  await settle(page); await calm(page);
  return page.screenshot({ path: `${shots}/${name}.png` });
};
/** Owners never see the internal MOA version number ("version 2"); only "Revision N", counted from the releases. */
const noInternalVersion = async (locator, label) => assert.doesNotMatch(await locator.innerText(), /version \d/i, label + ': no internal version number on the owner card');
const toast = (page, text) => page.locator('[data-sonner-toast]').filter({ hasText: text }).first().waitFor();
const focusText = page => page.evaluate(() => document.activeElement?.textContent || '');
const DATE = /[A-Z][a-z]{2} \d{1,2}, \d{4}/;
const NOTE = '[TEST] The signatory changed to Maria Clara, please update the MOA.';
const REASON = '[TEST] The signatory on the current MOA is already correct.';

const browser = await chromium.launch({ executablePath, headless: true });
try {
  const cryssa = await browser.newContext({ viewport: { width: 1280, height: 900 } }), emerson = await browser.newContext({ viewport: { width: 1280, height: 900 } }), soa = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await login(cryssa, 'cryssa@rmc2.local'); await login(emerson, 'emerson@rmc2.local'); await login(soa, 'soa@rmc2.local');
  db = new DatabaseSync(path.join(dataDir, 'rmc2.sqlite')); db.exec('PRAGMA busy_timeout=5000');
  const tag = randomUUID().slice(0, 6);
  const A = await releasedMoa(cryssa, emerson, soa, `[TEST] MOA 9b A ${tag}`);
  const moaTemplates = (await ok(soa, 'my-moa-templates')).templates;
  const currentId = A.moa.submissions.at(-1).generated.templateId;
  assert.ok(currentId, 'the released MOA has a template');
  const other = moaTemplates.find(t => t.id !== currentId && t.family === moaTemplates.find(c => c.id === currentId)?.family) || moaTemplates.find(t => t.id !== currentId);
  assert.ok(other, 'another MOA template exists');

  const page = await soa.newPage(); page.setDefaultTimeout(30000);
  page.on('pageerror', e => errors.push('owner: ' + e.message));
  const open = async id => { await page.goto(base + '/#my-clients/' + id); await page.getByRole('heading', { name: 'Proposal', exact: true }).waitFor(); };
  const card = () => page.getByRole('region', { name: 'MOA', exact: true });
  const posts = [];
  page.on('request', request => { if (request.method() === 'POST' && request.url().endsWith('/moa-revision')) posts.push(request.url()); });

  // ---- 1. Released card, Download / View MOA, the dialog's validation, the Current template and keyboard (1280 and 390).
  for (const [width, height, label] of [[1280, 900, '1280'], [390, 844, '390']]) {
    await page.setViewportSize({ width, height });
    await open(A.id);
    const c = card();
    await c.getByText(new RegExp('^Released ' + DATE.source)).waitFor();
    const download = c.getByRole('link', { name: 'Download MOA' });
    assert.equal(await download.getAttribute('href'), `/api/operations/my-clients/${A.id}/moa?download=1`);
    const view = c.getByRole('link', { name: /View MOA/ });
    assert.equal(await view.getAttribute('href'), `/api/operations/my-clients/${A.id}/moa`);
    assert.equal(await view.getAttribute('target'), '_blank');
    assert.equal(await view.getAttribute('rel'), 'noopener noreferrer');
    assert.equal(await page.getByText('The proposal is final now that the MOA is released.').count(), 1, 'the released lock line');
    assert.equal(await c.getByRole('button', { name: 'Request MOA', exact: true }).count(), 0, 'no Request MOA once released');
    await noInternalVersion(c, 'first release');
    assert.doesNotMatch(await c.innerText(), /Revision \d/, 'the first release shows no revision number');
    await noOverflow(page, 'card released ' + label); await shot(page, 'card-released-' + label, c);
    pass(`Released card at ${label}px: Released <date> with no version or revision number, Download MOA (?download=1), View MOA in a new tab, released lock line`);

    if (label === '1280') {
      const file = await soa.request.get(base + await download.getAttribute('href'));
      assert.equal(file.status(), 200);
      assert.match(file.headers()['content-type'], /application\/pdf/);
      assert.match(file.headers()['content-disposition'], /^attachment; filename="RMC2 - MOA - .+ - \d{4}\.pdf"/);
      assert.equal((await file.body()).subarray(0, 5).toString(), '%PDF-');
      const inline = await soa.request.get(base + await view.getAttribute('href'));
      assert.match(inline.headers()['content-disposition'], /^inline;/);
      pass('Download MOA returns the PDF as an attachment; View MOA serves it inline');
    }

    const opener = c.getByRole('button', { name: 'Request an MOA revision' });
    await opener.click();
    const dialog = page.getByRole('dialog', { name: 'Request an MOA revision' });
    await dialog.waitFor();
    for (const item of ['Account name', 'Address', 'Signatory', 'Designation', 'Effective date', 'MOA content (terms)', 'Different template / plan']) await dialog.getByRole('checkbox', { name: item, exact: true }).waitFor();
    assert.equal(await dialog.getByLabel('Note').getAttribute('maxlength'), '2000');
    await dialog.getByRole('button', { name: 'Request revision' }).click();
    await dialog.getByText('Tick at least one thing to change.').waitFor();
    await dialog.getByText('Write a note of at least 10 characters.').waitFor();
    await dialog.getByRole('checkbox', { name: 'Signatory', exact: true }).check();
    await dialog.getByLabel('Note').fill('too short');
    await dialog.getByRole('button', { name: 'Request revision' }).click();
    assert.equal(await dialog.getByText('Tick at least one thing to change.').count(), 0, 'the tick message goes once ticked');
    await dialog.getByText('Write a note of at least 10 characters.').waitFor();
    // Different template / plan: cards (never a select), the released MOA's template marked Current and not selectable.
    await dialog.getByRole('checkbox', { name: 'Different template / plan', exact: true }).check();
    await dialog.locator('.ops-oc-picker-card').first().waitFor();
    assert.equal(await dialog.locator('select').count(), 0, 'no <select> for the MOA template');
    const current = dialog.locator('.ops-oc-picker-card.is-current');
    assert.equal(await current.count(), 1, 'one Current card');
    assert.equal(await current.locator(`input[value="${currentId}"]`).isDisabled(), true, 'the Current template cannot be picked');
    await current.getByText('Current', { exact: true }).waitFor();
    await dialog.getByLabel('Note').fill(NOTE);
    await dialog.getByRole('button', { name: 'Request revision' }).click();
    await dialog.getByText('Choose the template you want.').waitFor();
    assert.deepEqual(posts, [], 'nothing is sent while the dialog is invalid');
    await noOverflow(page, 'revision dialog ' + label); await shot(page, 'revision-dialog-' + label);
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'detached' });
    await page.waitForFunction(() => document.activeElement?.textContent === 'Request an MOA revision');
    assert.equal(await focusText(page), 'Request an MOA revision', 'focus returns to the opener');
    pass(`Revision dialog at ${label}px: needs a tick and a 10+ character note, template cards with Current disabled, Escape closes and focus returns`);
  }

  // ---- 2. Submit with a different template: waiting line, history entry, focus on the card heading, nothing replaced.
  await page.setViewportSize({ width: 390, height: 844 });
  await open(A.id);
  await card().getByRole('button', { name: 'Request an MOA revision' }).click();
  const dialog = page.getByRole('dialog', { name: 'Request an MOA revision' });
  await dialog.getByRole('checkbox', { name: 'Different template / plan', exact: true }).check();
  await dialog.getByRole('checkbox', { name: 'Signatory', exact: true }).check();
  await dialog.locator('.ops-oc-picker-card').first().waitFor();
  const chip = dialog.getByRole('button', { name: new RegExp('^' + other.family) });
  if (await chip.count()) await chip.click();
  await dialog.locator(`label.ops-oc-picker-card:has(input[value="${other.id}"])`).click();
  await dialog.getByLabel('Note').fill(NOTE);
  await dialog.getByRole('button', { name: 'Request revision' }).click();
  await dialog.waitFor({ state: 'detached' });
  await card().getByText('MOA revision requested · Franchising is preparing it').waitFor();
  await page.waitForFunction(() => document.activeElement?.tagName === 'H2' && document.activeElement.textContent === 'MOA');
  assert.equal(await card().getByRole('button', { name: 'Request an MOA revision' }).count(), 0, 'one open revision at a time');
  await card().getByRole('link', { name: 'Download MOA' }).waitFor();
  const history = card().getByRole('list', { name: 'MOA revision requests' });
  await history.getByText(`Signatory, Different template / plan: ${other.name}`).waitFor();
  await history.getByText(NOTE).waitFor();
  await history.getByText(new RegExp('^Open since ' + DATE.source + ' · waiting for the new version')).waitFor();
  const stored = row(A.id).moa;
  assert.equal(stored.status, 'MOA revision requested');
  assert.deepEqual(stored.revisionRequests.at(-1).items, ['signatory', 'template'], 'items in the fixed list order');
  assert.equal(stored.revisionRequests.at(-1).templateId, other.id);
  await noOverflow(page, 'card revision open 390'); await shot(page, 'card-revision-open-390', card());
  await page.setViewportSize({ width: 1280, height: 900 }); await shot(page, 'card-revision-open-1280', card());
  const v1 = await soa.request.get(base + `/api/operations/my-clients/${A.id}/moa?download=1`);
  assert.match(v1.headers()['content-disposition'], / - \d{4}\.pdf"/, 'the owner keeps downloading v1 while the revision is open');
  pass('Submitting with a template: waiting line, focus on the MOA heading, history entry with items, template and note; v1 still downloads');

  // ---- 3. Staff: the approver sees the revision details and Close revision (More menu on phones); an Employee does not.
  const review = await emerson.newPage(); review.setDefaultTimeout(30000);
  review.on('pageerror', e => errors.push('emerson: ' + e.message));
  const panel = review.getByRole('region', { name: 'MOA preparation' });
  const bar = review.getByRole('region', { name: 'Next action' });
  await review.goto(base + '/#inquiry/' + A.id); await panel.waitFor();
  const meta = panel.getByRole('region', { name: 'Open MOA revision' });
  await meta.getByText('Signatory, Different template / plan').waitFor();
  await meta.getByText(other.name, { exact: true }).waitFor();
  await meta.getByText(NOTE).waitFor();
  const soaName = (await ok(emerson, 'bootstrap')).users.find(u => u.id === 'soa')?.name;
  assert.ok(soaName, 'the SOA is listed');
  await meta.getByText(soaName, { exact: false }).first().waitFor();
  const employee = await cryssa.newPage(); employee.setDefaultTimeout(30000);
  employee.on('pageerror', e => errors.push('cryssa: ' + e.message));
  await employee.goto(base + '/#inquiry/' + A.id); await employee.getByRole('region', { name: 'MOA preparation' }).waitFor();
  assert.equal(await employee.getByRole('region', { name: 'Next action' }).getByRole('button', { name: 'Close revision' }).count(), 0, 'an Employee never gets Close revision');
  await employee.close();
  pass('The panel shows the open revision (requested by, items, template pick, note); an Employee never gets Close revision');

  for (const [width, label] of [[390, '390'], [1280, '1280']]) {
    await review.setViewportSize({ width, height: width === 390 ? 844 : 900 }); await review.bringToFront();
    await review.goto(base + '/#inquiry/' + A.id); await panel.waitFor(); await meta.waitFor();
    await noOverflow(review, 'workspace ' + label); await shot(review, 'workspace-revision-' + label, panel);
    if (width === 390) await bar.getByRole('button', { name: 'More' }).click();
    const closeButton = bar.getByRole('button', { name: 'Close revision' });
    await closeButton.click();
    const close = review.getByRole('dialog', { name: 'Close the MOA revision request' });
    await close.waitFor();
    const confirm = close.getByRole('button', { name: 'Close revision' });
    assert.equal(await confirm.isDisabled(), true, 'a reason is required');
    await close.getByLabel('Reason').fill('too short');
    assert.equal(await confirm.isDisabled(), true, 'a reason needs 10 characters');
    await close.getByText('at least 10 characters', { exact: false }).waitFor();
    assert.equal(await close.getByLabel('Reason').getAttribute('maxlength'), '2000');
    await noOverflow(review, 'close revision dialog ' + label);
    await shot(review, 'close-revision-dialog-' + label);
    if (width === 390) {
      await review.keyboard.press('Escape');
      await close.waitFor({ state: 'detached' });
      continue;
    }
    // A colleague holds the inquiry: the server's 423 shows and nothing changes.
    const tab = randomUUID();
    await ok(cryssa, `inquiries/${A.id}/activity`, { tab, action: 'start' });
    await close.getByLabel('Reason').fill(REASON);
    await confirm.click();
    await toast(review, 'A colleague is handling this inquiry');
    assert.equal(row(A.id).moa.status, 'MOA revision requested', '423 leaves the revision open');
    await ok(cryssa, `inquiries/${A.id}/activity`, { tab, action: 'leave' });
    await calm(review);
    if (!await close.isVisible()) { await closeButton.click(); await close.waitFor(); await close.getByLabel('Reason').fill(REASON); }
    await confirm.click();
    await toast(review, 'MOA revision closed');
  }
  const closed = row(A.id).moa;
  assert.equal(closed.status, 'MOA released');
  assert.equal(closed.revisionRequests.at(-1).status, 'closed');
  assert.equal(closed.revisionRequests.at(-1).closedReason, REASON);
  await bar.getByRole('button', { name: 'Close revision' }).waitFor({ state: 'detached' });
  pass('Close revision: More menu on phones, a 10–2000 character reason, a colleague’s lease (423) shows and changes nothing, then closes');

  // ---- 4. The owner sees the MOA released again with "Closed by franchising: <reason>" and may ask again.
  await page.bringToFront(); await page.setViewportSize({ width: 1280, height: 900 });
  await open(A.id);
  await card().getByText(new RegExp('^Released ' + DATE.source)).waitFor();
  await card().getByRole('button', { name: 'Request an MOA revision' }).waitFor();
  assert.equal(await card().getByText('MOA revision requested · Franchising is preparing it').count(), 0);
  await card().getByText('Closed by franchising: ' + REASON).waitFor();
  pass('Owner: after the close the card is released again, history says "Closed by franchising: <reason>", Request an MOA revision is back');

  // ---- 5. A revision carried out: the card says "Revision 1" and the history "Released as revision 1" (the REV001 file), never the internal version.
  // The first revised draft is returned for correction before the second one is approved: the release is internal version 3, yet it is the owner's Revision 1.
  await ok(soa, `my-clients/${A.id}/moa-revision`, { items: ['address'], note: '[TEST] Please update the address to the new office.' }, 201);
  await prepareAndRelease(cryssa, emerson, A.id, 'return');
  const revised = await prepareAndRelease(cryssa, emerson, A.id);
  assert.equal(revised.moa.submissions.filter(s => s.delivery).at(-1).version, 3, 'the released revision is internal version 3 (v2 was returned)');
  await open(A.id); await page.reload(); await page.getByRole('heading', { name: 'Proposal', exact: true }).waitFor();
  await card().getByText(new RegExp('^Released ' + DATE.source + ' · Revision 1$')).waitFor();
  const done = card().getByRole('list', { name: 'MOA revision requests' }).locator('li').filter({ hasText: 'Please update the address' });
  await done.getByText(new RegExp('^Asked ' + DATE.source + ' · Released as revision 1 on ' + DATE.source + '$')).waitFor();
  await noInternalVersion(card(), 'carried-out revision');
  const v2 = await soa.request.get(base + `/api/operations/my-clients/${A.id}/moa?download=1`);
  assert.match(v2.headers()['content-disposition'], / - REV001\.pdf"/, 'Download MOA serves the revised MOA (REV001)');
  for (const [width, height, label] of [[1280, 900, '1280'], [390, 844, '390']]) {
    await page.setViewportSize({ width, height });
    await noOverflow(page, 'card history ' + label); await shot(page, 'card-history-' + label, card());
  }
  pass('A carried-out revision: the card reads "Released <date> · Revision 1", history "Released as revision 1", no "version N" anywhere on the card, Download MOA serves REV001');

  assert.deepEqual(errors, [], 'no page errors: ' + errors.join('; '));
  pass('No page errors');
} finally {
  await browser.close();
}
console.log(`\n${checks.length} checks passed.`);
