// MOA flow Task 9a: owner MOA card and Request MOA dialog in a real browser. Isolated localhost QA server only:
//   rm -rf test-results/moa-owner/qa-data; RMC2_DATA_DIR=$PWD/test-results/moa-owner/qa-data RMC2_SEED_DEMO=1 RMC2_STAFF_IMPORT=on node node_modules/next/dist/bin/next dev -p 5195 -H 127.0.0.1
//   RMC2_TEST_URL=http://127.0.0.1:5195 node scripts/test-moa-owner-browser.mjs
// Fixtures are [TEST] records. Screenshots go to test-results/moa-owner/.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import ExcelJS from 'exceljs';
import { chromium } from 'playwright-core';

const base = (process.env.RMC2_TEST_URL || 'http://127.0.0.1:5195').replace(/\/$/, '');
assert.match(base, /^http:\/\/(?:127\.0\.0\.1|localhost):(5190|5194|5195)$/, 'Use an isolated localhost QA server on port 5190, 5194 or 5195.');
const executablePath = process.env.RMC2_BROWSER_EXECUTABLE || ['/Applications/Brave Browser.app/Contents/MacOS/Brave Browser', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(existsSync);
assert.ok(executablePath, 'No Chromium-based browser found. Set RMC2_BROWSER_EXECUTABLE.');
const shots = 'test-results/moa-owner';
mkdirSync(shots, { recursive: true });

const dataDir = path.resolve(process.env.RMC2_DATA_DIR || 'test-results/moa-owner/qa-data');
assert.ok(dataDir.includes(path.sep + 'test-results' + path.sep), 'The data directory must be inside test-results/.');
const qa = () => { const handle = new DatabaseSync(path.join(dataDir, 'rmc2.sqlite')); handle.exec('PRAGMA busy_timeout=5000'); return handle; };
const PASSWORD = 'Rmc2Local!2026';
const checks = [], errors = [];
const pass = label => { checks.push(label); console.log('PASS ' + label); };

async function apiCall(ctx, route, body) {
  const res = body === undefined
    ? await ctx.request.get(base + '/api/operations/' + route)
    : await ctx.request.post(base + '/api/operations/' + route, { data: body });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* non-json */ }
  return { status: res.status(), json, text };
}

async function login(ctx, email) {
  const res = await ctx.request.post(base + '/api/operations/login', { data: { email, password: PASSWORD } });
  assert.ok(res.ok(), 'login ' + email + ': ' + res.status());
}

async function seedReleasedClient(cryssaCtx, emersonCtx, ownerId, company) {
  const sampleRes = await cryssaCtx.request.get(base + '/api/operations/sample-form');
  assert.ok(sampleRes.ok(), 'sample-form');
  const sample = Buffer.from(await sampleRes.body());
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(sample);
  const sheet = book.worksheets[0];
  sheet.getCell('B10').value = company;
  sheet.getCell('D14').value = 'Contact ' + company;
  sheet.getCell('B21').value = 'Addressee ' + company;
  sheet.getCell('C7').value = 'Agent ' + ownerId;
  sheet.getCell('G7').value = '0917' + String(Math.floor(1000000 + Math.random() * 8999999));
  const intakeRes = await cryssaCtx.request.post(base + '/api/operations/intake', {
    multipart: {
      sender: 'layout-' + randomUUID().slice(0, 8) + '@example.test',
      ownerId,
      file: {
        name: 'layout-form.xlsx',
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        buffer: Buffer.from(await book.xlsx.writeBuffer()),
      },
    },
  });
  assert.equal(intakeRes.status(), 201, 'intake: ' + await intakeRes.text());
  let rec = (await intakeRes.json()).inquiry;
  await apiCall(cryssaCtx, `inquiries/${rec.id}/activity`, { tab: randomUUID(), action: 'start' });
  const saved = await apiCall(cryssaCtx, `inquiries/${rec.id}/save`, {
    revision: rec.revision,
    fields: { ...rec.fields, employeeAges: '25–58', dependents: '0', payment: 'Annual' },
    templateId: 'd024',
    notes: '',
    email: rec.email,
    emailOverrides: [],
  });
  assert.equal(saved.status, 200, 'save: ' + saved.text);
  rec = saved.json.inquiry;
  const gen = await apiCall(cryssaCtx, `inquiries/${rec.id}/generate`, { revision: rec.revision });
  assert.equal(gen.status, 200, 'generate: ' + gen.text);
  rec = gen.json.inquiry;
  const sub = await apiCall(cryssaCtx, `inquiries/${rec.id}/submit`, { revision: rec.revision });
  assert.equal(sub.status, 200, 'submit: ' + sub.text);
  rec = sub.json.inquiry;
  const approved = await apiCall(emersonCtx, `inquiries/${rec.id}/decision`, {
    revision: rec.revision,
    version: 1,
    action: 'approve',
    note: '',
    flags: [],
  });
  assert.equal(approved.status, 200, 'approve: ' + approved.text);
  return approved.json.inquiry;
}


const LOCK = 'The proposal is final once an MOA is requested.';
const noOverflow = async (page, label) => {
  const { scrollWidth, innerWidth } = await page.evaluate(() => ({ scrollWidth: document.documentElement.scrollWidth, innerWidth: window.innerWidth }));
  assert.ok(scrollWidth <= innerWidth + 1, `${label}: horizontal overflow (${scrollWidth} > ${innerWidth})`);
};
const calm = page => page.waitForFunction(() => !document.querySelector('[data-sonner-toast]'), null, { timeout: 15000 });
const shot = async (page, name) => { await calm(page); return page.screenshot({ path: `${shots}/${name}.png`, fullPage: false }); };

const browser = await chromium.launch({ executablePath, headless: true });
try {
  const cryssa = await browser.newContext(), emerson = await browser.newContext(), owner = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await login(cryssa, 'cryssa@rmc2.local'); await login(emerson, 'emerson@rmc2.local'); await login(owner, 'soa@rmc2.local');
  const company = '[TEST] MOA Browser ' + randomUUID().slice(0, 6);
  const rec = await seedReleasedClient(cryssa, emerson, 'soa', company);
  const closedRec = await seedReleasedClient(cryssa, emerson, 'soa', company + ' closed');
  const page = await owner.newPage();
  page.setDefaultTimeout(20000);
  page.on('pageerror', e => errors.push(e.message));
  const open = async id => { await page.goto(base + '/#my-clients/' + id); await page.getByRole('heading', { name: 'Proposal', exact: true }).waitFor(); };

  for (const [width, height, tag] of [[1280, 900, '1280'], [390, 844, '390']]) {
    await page.setViewportSize({ width, height });
    await open(rec.id);
    const card = page.getByRole('region', { name: 'MOA', exact: true });
    await card.waitFor();
    assert.equal(await card.getByRole('button', { name: 'Request MOA', exact: true }).count(), 1, 'Request MOA shown');
    assert.equal(await page.getByRole('button', { name: 'Request a revision', exact: true }).count(), 1, 'revision button present before the request');
    await noOverflow(page, 'card none ' + tag); await shot(page, 'card-none-' + tag);
    pass(`State none at ${tag}px: MOA card with Request MOA`);

    // Dialog: pre-filled, card picker, keyboard.
    const opener = card.getByRole('button', { name: 'Request MOA', exact: true });
    await opener.click();
    const dialog = page.getByRole('dialog', { name: 'Request MOA' });
    await dialog.waitFor();
    const client = (await apiCall(owner, 'my-clients/' + rec.id)).json.client;
    assert.equal(await dialog.getByLabel('Signatory name').inputValue(), client.moa.defaultSignatory);
    assert.equal(await dialog.getByLabel('Designation').inputValue(), client.moa.defaultDesignation);
    assert.equal(await dialog.locator('select').count(), 0, 'no <select> for the MOA template');
    await dialog.locator('.ops-oc-picker-card').first().waitFor();
    assert.ok(client.moa.suggestedTemplateId, 'a suggested template exists');
    assert.equal(await dialog.locator(`.ops-oc-picker-card.selected input[value="${client.moa.suggestedTemplateId}"]`).count(), 1, 'the suggested template is preselected');
    assert.equal(await dialog.getByText('No matching template — franchising will choose').count(), 1, 'none option copy');
    assert.equal(await dialog.getByLabel('Special terms (optional)').getAttribute('maxlength'), '2000');
    await noOverflow(page, 'dialog ' + tag); await shot(page, 'dialog-' + tag);
    // Required designation / signatory: clear and submit.
    await dialog.getByLabel('Signatory name').fill('');
    await dialog.getByRole('button', { name: 'Request MOA', exact: true }).click();
    await dialog.getByText('Enter the signatory’s name.').waitFor();
    assert.equal(await page.getByRole('region', { name: 'MOA', exact: true }).getByText('MOA requested').count(), 0, 'nothing sent while invalid');
    // Escape closes and focus returns to the opener.
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'detached' });
    assert.equal(await page.evaluate(() => document.activeElement?.textContent), 'Request MOA', 'focus returns to the opener');
    pass(`Dialog at ${tag}px: pre-filled, cards not a select, required fields, Escape closes and focus returns`);

    // Submit.
    await opener.click();
    await dialog.waitFor();
    await dialog.getByLabel('Signatory name').fill('[TEST] Juan Dela Cruz');
    await dialog.getByLabel('Designation').fill('[TEST] President');
    await dialog.getByLabel('Effective date (optional)').fill('2027-01-15');
    await dialog.getByLabel('Special terms (optional)').fill('[TEST] Standard terms please.');
    const boxes = await dialog.evaluate(el => ['Signatory name', 'Designation', 'Effective date (optional)', 'Special terms (optional)'].map(text => { const label = [...el.querySelectorAll('label')].find(l => l.textContent.startsWith(text)); const field = label.querySelector('input,textarea').getBoundingClientRect(), form = el.querySelector('form'), pad = parseFloat(getComputedStyle(form).paddingLeft) + parseFloat(getComputedStyle(form).paddingRight); return [text, Math.round(field.width), Math.round(form.clientWidth - pad)]; }));
    for (const [text, field, lab] of boxes) assert.ok(field >= lab - 2, `${text} spans the dialog width at ${tag}px (${field} < ${lab})`);
    // Held in flight: every input is locked while the request is sending.
    let letGo; const held = new Promise(resolve => { letGo = resolve; });
    const route = '**/api/operations/my-clients/*/moa-request';
    await page.route(route, async request => { await held; await request.continue(); });
    await dialog.getByRole('button', { name: 'Request MOA', exact: true }).click();
    await dialog.getByRole('button', { name: 'Sending…', exact: true }).waitFor();
    for (const text of ['Signatory name', 'Designation', 'Effective date (optional)', 'Special terms (optional)']) assert.equal(await dialog.getByLabel(text).isDisabled(), true, `${text} is locked while sending at ${tag}px`);
    assert.equal(await dialog.locator('.ops-oc-picker-card input:not([disabled])').count(), 0, `the template cards are locked while sending at ${tag}px`);
    letGo();
    await dialog.waitFor({ state: 'detached' });
    await page.unroute(route);
    pass(`Request MOA locks every input while sending at ${tag}px`);
    await card.getByText('MOA requested · Franchising is preparing it').waitFor();
    await page.waitForFunction(() => document.activeElement?.tagName === 'H2' && document.activeElement.textContent === 'MOA');
    pass(`Focus lands on the MOA card heading after the request at ${tag}px`);
    const stored = (await apiCall(owner, 'my-clients/' + rec.id)).json.client;
    const handle = qa(), storedRow = JSON.parse(handle.prepare('SELECT data FROM inquiries WHERE id=?').get(rec.id).data).moa.requests.at(-1); handle.close();
    assert.equal(storedRow.templateId, stored.moa.suggestedTemplateId, 'the preselected template was saved');
    assert.equal(storedRow.fields.effectiveDate, '2027-01-15', 'the effective date was saved');
    assert.equal(storedRow.note, '[TEST] Standard terms please.', 'the note was saved');
    assert.equal(storedRow.fields.signatory, '[TEST] Juan Dela Cruz'); assert.equal(storedRow.fields.designation, '[TEST] President');
    pass(`Server stored templateId, effectiveDate, note, signatory and designation at ${tag}px`);
    assert.equal(await page.getByRole('button', { name: 'Request a revision', exact: true }).count(), 0, 'revision button gone');
    await page.getByText(LOCK).waitFor();
    assert.equal(await card.getByRole('button', { name: 'Request MOA', exact: true }).count(), 0);
    assert.match(await card.innerText(), /Requested [A-Z][a-z]+ \d/, 'requested date shown');
    await noOverflow(page, 'card requested ' + tag); await shot(page, 'card-requested-' + tag);
    pass(`State requested at ${tag}px: waiting line, date, Cancel request, proposal locked with the muted line`);

    // Cancel with confirmation.
    await card.getByRole('button', { name: 'Cancel request', exact: true }).click();
    const confirm = page.getByRole('dialog', { name: 'Cancel MOA request' });
    await confirm.waitFor();
    await shot(page, 'cancel-dialog-' + tag);
    await page.keyboard.press('Escape');
    await confirm.waitFor({ state: 'detached' });
    await card.getByText('MOA requested · Franchising is preparing it').waitFor();
    assert.equal(await page.evaluate(() => document.activeElement?.textContent), 'Cancel request', 'focus returns to Cancel request');
    await card.getByRole('button', { name: 'Cancel request', exact: true }).click();
    await confirm.waitFor();
    await confirm.getByRole('button', { name: 'Cancel request', exact: true }).click();
    await confirm.waitFor({ state: 'detached' });
    await card.getByRole('button', { name: 'Request MOA', exact: true }).waitFor();
    await page.waitForFunction(() => document.activeElement?.tagName === 'H2' && document.activeElement.textContent === 'MOA');
    await page.getByRole('button', { name: 'Request a revision', exact: true }).waitFor();
    assert.equal(await page.getByText(LOCK).count(), 0, 'lock line gone');
    await shot(page, 'card-cancelled-' + tag);
    pass(`Cancel at ${tag}px: confirm, Escape keeps the request, confirming restores both buttons (state cancelled reads as none)`);
  }

  // State closed: staff close the request with a reason.
  await open(closedRec.id);
  await page.getByRole('region', { name: 'MOA', exact: true }).getByRole('button', { name: 'Request MOA', exact: true }).click();
  await page.getByRole('dialog', { name: 'Request MOA' }).getByRole('button', { name: 'Request MOA', exact: true }).click();
  await page.getByText('MOA requested · Franchising is preparing it').waitFor();
  // The Head closes the open request through the staff route (Task 5).
  const current = await apiCall(emerson, 'inquiries/' + closedRec.id);
  assert.equal(current.status, 200, 'read inquiry: ' + current.text);
  const closedRes = await apiCall(emerson, `inquiries/${closedRec.id}/moa/close-request`, { revision: current.json.inquiry.revision, reason: '[TEST] The template does not fit this client.' });
  assert.equal(closedRes.status, 200, 'close-request: ' + closedRes.text);
  // A request closed without any reason cannot come from the route (3–500 characters); the card must still read cleanly, so that edge stays a QA-database edit.
  const db = qa();
  const closeWith = reason => {
    const stored = JSON.parse(db.prepare('SELECT data FROM inquiries WHERE id=?').get(closedRec.id).data);
    Object.assign(stored.moa.requests.at(-1), { closedReason: reason });
    db.prepare('UPDATE inquiries SET data=? WHERE id=?').run(JSON.stringify(stored), closedRec.id);
  };
  for (const [width, height, tag] of [[1280, 900, '1280'], [390, 844, '390']]) {
    await page.setViewportSize({ width, height });
    await open(closedRec.id); await page.reload(); await page.getByRole('heading', { name: 'Proposal', exact: true }).waitFor();
    const card = page.getByRole('region', { name: 'MOA', exact: true });
    await card.getByText('MOA request closed by franchising: [TEST] The template does not fit this client.').waitFor();
    await card.getByRole('button', { name: 'Request MOA', exact: true }).waitFor();
    await noOverflow(page, 'card closed ' + tag); await shot(page, 'card-closed-' + tag);
  }
  pass('State closed: reason shown with Request MOA again, at 1280px and 390px');
  closeWith(null);
  await page.reload(); await page.getByRole('heading', { name: 'Proposal', exact: true }).waitFor();
  const bare = page.getByRole('region', { name: 'MOA', exact: true });
  await bare.getByText('MOA request closed by franchising.', { exact: true }).waitFor();
  assert.equal(await bare.getByText(/closed by franchising:/).count(), 0);
  pass('State closed without a reason: "MOA request closed by franchising." with no dangling colon');
  db.close();
  assert.deepEqual(errors, [], 'no page errors: ' + errors.join('; '));
  pass('No page errors');
} finally {
  await browser.close();
}
console.log(`\n${checks.length} checks passed.`);
