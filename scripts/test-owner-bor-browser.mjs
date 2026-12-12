// Browser QA for Division Head / SOA BOR letter upload in the owner portal (PO 2026-12-13).
//
// Two modes:
//   1. Mock mode (default — for UI verification before the BOR server endpoint is merged):
//      Logs into a real local QA server on port 5194, then uses Playwright `page.route` to mock
//      `bootstrap` (client list), `my-clients`, `my-clients/:id`, `POST my-clients/:id/bor`, and
//      `POST intake-fields` so modal validation, every card state (held / pending / rejected / approved),
//      the Submit-inquiry result flow, and the My Clients "BOR under review" badge are exercised end to end.
//
//   2. Live mode (`RMC2_BOR_LIVE=1` — run after the BOR server endpoint is merged):
//      Skips all `page.route` mocks and runs against the real server with real fixtures:
//      seeds a released client owned by Division Head, submits the duplicate as SOA, uploads a real BOR PDF,
//      checks the list badge and pending card, has Emerson reject it, verifies the rejected card and re-upload,
//      then has Emerson approve it and verifies the approved state.
//
// Run against an isolated localhost QA server on port 5194 started with:
//   RMC2_STAFF_IMPORT=on RMC2_RESOURCES_DIR=/Users/rein/Documents/Projects/rmc2franchisingsystem/resources/private \
//     RMC2_OFFICE_EXECUTABLE=/Applications/LibreOffice.app/Contents/MacOS/soffice RMC2_SEED_DEMO=1 \
//     RMC2_DATA_DIR=$PWD/test-results/owner-bor/qa-data node node_modules/next/dist/bin/next start -p 5194 -H 127.0.0.1
//
// Mock mode:
//   RMC2_BROWSER_EXECUTABLE="/Applications/Brave Browser.app/Contents/MacOS/Brave Browser" node scripts/test-owner-bor-browser.mjs
//
// Live mode:
//   RMC2_BOR_LIVE=1 RMC2_BROWSER_EXECUTABLE="/Applications/Brave Browser.app/Contents/MacOS/Brave Browser" node scripts/test-owner-bor-browser.mjs
//
// Optional screenshots:
//   RMC2_SCREENSHOT_DIR=$PWD/test-results/owner-bor/screenshots node scripts/test-owner-bor-browser.mjs

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import ExcelJS from 'exceljs';
import { chromium } from 'playwright-core';

const base = (process.env.RMC2_TEST_URL || 'http://127.0.0.1:5194').replace(/\/$/, '');
assert.match(base, /^http:\/\/(?:127\.0\.0\.1|localhost):(5190|5194|5195)$/, 'Use an isolated localhost QA server on port 5190, 5194 or 5195.');

const executablePath = process.env.RMC2_BROWSER_EXECUTABLE || [
  '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
].find(existsSync);
assert.ok(executablePath, 'No Chromium-based browser found. Set RMC2_BROWSER_EXECUTABLE.');

const live = process.env.RMC2_BOR_LIVE === '1';
const screenshotDir = process.env.RMC2_SCREENSHOT_DIR || '';
if (screenshotDir) mkdirSync(screenshotDir, { recursive: true });

const PASSWORD = 'Rmc2Local!2026';
const checks = [];
const errors = [];
const pass = label => { checks.push(label); console.log('PASS ' + label); };

const TINY_PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n', 'utf8');
const OVERSIZED_PDF = Buffer.alloc(7 * 1024 * 1024 + 256 * 1024, 0x25); // 7.25 MB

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

const setTheme = (page, theme) => page.evaluate(t => {
  if (t === 'dark') document.documentElement.setAttribute('data-theme', 'dark');
  else document.documentElement.removeAttribute('data-theme');
}, theme);

const assertNoPageOverflow = async (page, label) => {
  const { scrollWidth, innerWidth } = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  assert.ok(scrollWidth <= innerWidth + 1, `${label}: horizontal page overflow (${scrollWidth} > ${innerWidth})`);
};

async function checkViewportsAndCapture(page, slug, { fullPage = true, viewports = [[1440, 900], [390, 844]] } = {}) {
  for (const [width, height] of viewports) {
    await page.setViewportSize({ width, height });
    for (const theme of ['light', 'dark']) {
      await setTheme(page, theme);
      await page.waitForTimeout(150);
      await assertNoPageOverflow(page, `${slug} ${width} ${theme}`);
      if (screenshotDir) {
        await page.screenshot({ path: path.join(screenshotDir, `${slug}-${width}-${theme}.png`), fullPage });
      }
    }
  }
  await setTheme(page, 'light');
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.waitForTimeout(100);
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
      sender: 'bor-' + randomUUID().slice(0, 8) + '@example.test',
      ownerId,
      file: {
        name: 'bor-form.xlsx',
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

function makeMockClient(overrides) {
  return {
    id: 'mock-' + randomUUID().slice(0, 8),
    client: 'Mock Client',
    status: 'Already protected',
    createdAt: '2026-12-10T02:00:00.000Z',
    lastActivityAt: '2026-12-12T08:00:00.000Z',
    division: 'Division 1',
    branch: 'Antipolo',
    submittedBy: '',
    mine: true,
    protection: null,
    progressReports: [],
    hasSentProposal: false,
    sentAt: null,
    currentTemplateId: null,
    revisionRequests: [],
    canRequestRevision: false,
    detailsRequest: null,
    canUploadBor: false,
    bor: null,
    ...overrides,
  };
}

function parseMultipartField(raw, name) {
  const pattern = new RegExp(`name="${name}"\\r\\n\\r\\n([\\s\\S]*?)\\r\\n--`);
  const m = raw.match(pattern);
  return m ? m[1] : '';
}

async function exerciseModalValidation(page) {
  const dialog = page.getByRole('dialog', { name: 'Upload BOR letter' });
  await dialog.waitFor();
  await dialog.getByText("Franchising checks the BOR. A Head or Supervisor approves the agent change, and you'll see the result here.").waitFor();

  const submitBtn = dialog.getByRole('button', { name: 'Send BOR to Franchising' });
  assert.equal(await submitBtn.isDisabled(), true, 'submit disabled before file and reference');

  // 1. Invalid file type
  await dialog.locator('input[type="file"]').setInputFiles({
    name: 'notes.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('not a pdf'),
  });
  await dialog.getByRole('alert').filter({ hasText: 'Please choose a PDF, PNG or JPEG file.' }).waitFor();
  assert.equal(await submitBtn.isDisabled(), true, 'submit disabled after invalid file type');

  // 2. Oversized file (> 7 MB)
  await dialog.locator('input[type="file"]').setInputFiles({
    name: 'oversized.pdf',
    mimeType: 'application/pdf',
    buffer: OVERSIZED_PDF,
  });
  await dialog.getByRole('alert').filter({ hasText: 'The limit is 7 MB.' }).waitFor();
  assert.equal(await submitBtn.isDisabled(), true, 'submit disabled after oversized file');

  // 3. Valid PDF, missing / short reference
  await dialog.locator('input[type="file"]').setInputFiles({
    name: 'signed-bor.pdf',
    mimeType: 'application/pdf',
    buffer: TINY_PDF,
  });
  await dialog.getByText('signed-bor.pdf').waitFor();
  assert.equal(await submitBtn.isDisabled(), true, 'submit disabled when reference is empty');

  const refInput = dialog.getByLabel('BOR reference or date');
  await refInput.fill('AB');
  await dialog.getByText('at least 3 characters').waitFor();
  assert.equal(await submitBtn.isDisabled(), true, 'submit disabled when reference < 3 chars');

  // 4. Removing the file disables submit again even with a valid reference
  await refInput.fill('BOR dated Dec 10, 2026');
  assert.equal(await submitBtn.isDisabled(), false, 'submit enabled when file + valid reference are set');
  await dialog.getByRole('button', { name: 'Remove' }).click();
  assert.equal(await submitBtn.isDisabled(), true, 'submit disabled after removing file');

  // Re-attach valid PDF
  await dialog.locator('input[type="file"]').setInputFiles({
    name: 'signed-bor.pdf',
    mimeType: 'application/pdf',
    buffer: TINY_PDF,
  });
  await dialog.getByText('signed-bor.pdf').waitFor();
  assert.equal(await submitBtn.isDisabled(), false, 'submit re-enabled after re-attaching valid PDF');
}

async function fillOwnerSubmitForm(page, company) {
  const form = page.locator('.ops-entry-form');
  await form.locator('input[name="company"]').fill(company);
  await form.locator('select[name="sector"]').selectOption('Private');
  await form.locator('input[name="industry"]').fill('Services');
  const branchSelect = form.locator('select[name="branch"]');
  if (await branchSelect.count()) await branchSelect.selectOption({ index: 1 });
  else {
    const branchInput = form.locator('input[name="branch"]');
    if (!(await branchInput.getAttribute('readonly'))) await branchInput.fill('Antipolo');
  }
  await form.locator('input[name="address"]').fill('123 Test St, Antipolo City');
  await form.locator('input[name="agentName"]').fill('Agent BOR Test');
  await form.locator('input[name="agentPhone"]').fill('09175551111');
  await form.locator('input[name="contactName"]').fill('Contact ' + company);
  await form.locator('input[name="contactEmail"]').fill('contact@example.test');
  await form.locator('input[name="contactPhone"]').fill('09175552222');
  await form.locator('input[name="contactPosition"]').fill('HR Manager');
  await form.locator('input[name="addressee"]').fill('Contact ' + company);
  await form.locator('input[name="addresseePosition"]').fill('HR Manager');
  await form.locator('input[name="requestedPlan"]').fill('Group Plan');
  await form.locator('input[name="existingProvider"]').fill('None');
  await form.locator('select[name="payment"]').selectOption('Annual');
  await form.locator('input[name="employees"]').fill('20');
  await form.locator('input[name="dependents"]').fill('0');
  await form.locator('input[name="employeeAges"]').fill('22-55');
  await form.locator('input[name="dependentAges"]').fill('N/A');
  await form.locator('input[name="hospitals"]').fill('St. Luke’s');
  await form.locator('input[name="dental"]').fill('Smile Dental');
  await form.locator('input[name="referenceName"]').fill('Maria Santos');
  await form.locator('input[name="referencePhone"]').fill('09175551234');
  await form.getByRole('button', { name: 'Submit inquiry' }).click();
}

const browser = await chromium.launch({ executablePath, headless: true });
try {
  const soaCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await login(soaCtx, 'soa@rmc2.local');

  const page = await soaCtx.newPage();
  page.setDefaultTimeout(20000);
  page.on('pageerror', e => errors.push('pageerror: ' + e.message));

  if (!live) {
    console.log('Running in MOCK mode (set RMC2_BOR_LIVE=1 to run against live BOR endpoints).');

    const heldClient = makeMockClient({
      id: 'bor-held-1',
      client: 'Northstar Logistics Corp',
      status: 'Already protected',
      lastActivityAt: '2026-12-12T10:00:00.000Z',
      canUploadBor: true,
      bor: null,
    });
    const pendingClient = makeMockClient({
      id: 'bor-pending-1',
      client: 'Pacific Ridge Manufacturing',
      status: 'Already protected',
      lastActivityAt: '2026-12-12T09:00:00.000Z',
      canUploadBor: false,
      bor: {
        status: 'pending',
        at: '2026-12-12T02:00:00.000Z',
        reference: 'BOR dated Dec 10, 2026',
        reason: null,
        decidedAt: null,
      },
    });
    const rejectedClient = makeMockClient({
      id: 'bor-rejected-1',
      client: 'Harborview Logistics Inc',
      status: 'Already protected',
      lastActivityAt: '2026-12-12T08:00:00.000Z',
      canUploadBor: true,
      bor: {
        status: 'rejected',
        at: '2026-12-11T02:00:00.000Z',
        reference: 'BOR-2026-1201',
        reason: 'Missing client signatory title on page 1.',
        decidedAt: '2026-12-12T04:30:00.000Z',
      },
    });
    const approvedClient = makeMockClient({
      id: 'bor-approved-1',
      client: 'Summit Precision Medical',
      status: 'Received',
      lastActivityAt: '2026-12-12T07:00:00.000Z',
      canUploadBor: false,
      bor: {
        status: 'approved',
        at: '2026-12-10T02:00:00.000Z',
        reference: 'BOR dated Dec 9, 2026',
        reason: null,
        decidedAt: '2026-12-12T06:00:00.000Z',
      },
    });
    const noBorProtectedClient = makeMockClient({
      id: 'bor-nobor-1',
      client: 'Expired Protection Co (No BOR)',
      status: 'Already protected',
      lastActivityAt: '2026-12-12T06:00:00.000Z',
      canUploadBor: false,
      bor: null,
    });
    const submitProtectedClient = makeMockClient({
      id: 'bor-submit-1',
      client: 'Crescent Foods Corp',
      status: 'Already protected',
      lastActivityAt: '2026-12-12T11:00:00.000Z',
      canUploadBor: true,
      bor: null,
    });

    const clients = new Map([
      [heldClient.id, heldClient],
      [pendingClient.id, pendingClient],
      [rejectedClient.id, rejectedClient],
      [approvedClient.id, approvedClient],
    ]);

    const postedBors = [];

    await page.route('**/api/operations/**', async route => {
      const req = route.request();
      const url = new URL(req.url());
      const sub = url.pathname.replace(/^\/api\/operations\//, '');

      if (sub === 'bootstrap' && req.method() === 'GET') {
        const real = await route.fetch();
        const json = await real.json();
        json.clients = [...clients.values()];
        return route.fulfill({ status: real.status(), contentType: 'application/json', body: JSON.stringify(json) });
      }
      if (sub === 'my-clients' && req.method() === 'GET') {
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ clients: [...clients.values()] }) });
      }
      const borMatch = /^my-clients\/([^/]+)\/bor$/.exec(sub);
      if (borMatch && req.method() === 'POST') {
        const id = decodeURIComponent(borMatch[1]);
        const raw = (req.postDataBuffer() || Buffer.alloc(0)).toString('utf8');
        const reference = parseMultipartField(raw, 'reference');
        const note = parseMultipartField(raw, 'note');
        assert.ok(raw.includes('name="file"'), 'multipart POST includes file');
        assert.ok(reference.length >= 3, 'multipart POST includes reference');

        if (reference === 'TRIGGER_409') {
          return route.fulfill({
            status: 409,
            contentType: 'application/json',
            body: JSON.stringify({ error: 'A BOR is already waiting for Franchising.' }),
          });
        }
        const existing = clients.get(id);
        if (!existing) {
          return route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ error: 'Not found' }) });
        }
        const nowIso = '2026-12-13T03:15:00.000Z';
        const updated = {
          ...existing,
          lastActivityAt: nowIso,
          canUploadBor: false,
          bor: { status: 'pending', at: nowIso, reference, reason: null, decidedAt: null },
        };
        clients.set(id, updated);
        postedBors.push({ id, reference, note });
        return route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify({ client: updated }) });
      }
      const clientMatch = /^my-clients\/([^/]+)$/.exec(sub);
      if (clientMatch && req.method() === 'GET') {
        const id = decodeURIComponent(clientMatch[1]);
        const c = clients.get(id);
        if (!c) return route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ error: 'Not found' }) });
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ client: c }) });
      }
      if (sub === 'intake-fields' && req.method() === 'POST') {
        const body = req.postDataJSON();
        const company = body?.fields?.company || '';
        const chosen = company.includes('No BOR') ? noBorProtectedClient : { ...submitProtectedClient, client: company || submitProtectedClient.client };
        clients.set(chosen.id, chosen);
        return route.fulfill({
          status: 201,
          contentType: 'application/json',
          body: JSON.stringify({ client: chosen, alreadyProtected: true, message: 'This client is already protected.' }),
        });
      }
      return route.continue();
    });

    // 1. My Clients list badge ("BOR under review") on desktop + phone, light + dark
    await page.goto(base + '/#my-clients');
    await page.getByRole('heading', { name: 'My Clients', exact: true }).waitFor();
    const pendingRow = page.locator('tbody tr').filter({ hasText: 'Pacific Ridge Manufacturing' });
    await pendingRow.getByText('BOR under review').waitFor();
    const heldRow = page.locator('tbody tr').filter({ hasText: 'Northstar Logistics Corp' });
    assert.equal(await heldRow.getByText('BOR under review').count(), 0, 'non-pending row does not show BOR under review badge');

    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(150);
    const pendingCard = page.locator('.ops-oc-cards .ops-client-card').filter({ hasText: 'Pacific Ridge Manufacturing' });
    await pendingCard.getByText('BOR under review').waitFor();
    await checkViewportsAndCapture(page, 'my-clients-list');
    pass('My Clients shows "BOR under review" badge on pending rows/cards without sideways scroll');

    // 2. Client page — Held state + Modal validation + 409 error + Upload transition to pending
    await page.goto(base + '/#my-clients/' + heldClient.id);
    await page.getByRole('heading', { name: heldClient.client }).waitFor();
    await page.getByRole('heading', { name: 'Held by another agent' }).waitFor();
    await page.getByRole('button', { name: 'Upload BOR letter' }).waitFor();
    await checkViewportsAndCapture(page, 'client-held');
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(100);
    const mainWidth390 = await page.locator('.ops-oc-main').evaluate(el => el.getBoundingClientRect().width);
    assert.ok(mainWidth390 >= 320, `Client page main column uses full phone width at 390px (got ${mainWidth390}px)`);
    await page.setViewportSize({ width: 1440, height: 900 });

    await page.getByRole('button', { name: 'Upload BOR letter' }).click();
    await exerciseModalValidation(page);

    const dialog = page.getByRole('dialog', { name: 'Upload BOR letter' });
    // Verify 409 error is displayed verbatim
    await dialog.getByLabel('BOR reference or date').fill('TRIGGER_409');
    await dialog.getByRole('button', { name: 'Send BOR to Franchising' }).click();
    await dialog.getByRole('alert').filter({ hasText: 'A BOR is already waiting for Franchising.' }).waitFor();

    // Fill final valid reference + note, capture modal at 1440 and 390 light/dark
    await dialog.getByLabel('BOR reference or date').fill('BOR dated Dec 10, 2026');
    await dialog.getByLabel('Note (optional)').fill('Signed by client HR Director.');
    await checkViewportsAndCapture(page, 'bor-modal', { fullPage: false });

    await dialog.getByRole('button', { name: 'Send BOR to Franchising' }).click();
    await page.getByText('BOR sent. Franchising will check it.').waitFor();
    await page.getByRole('heading', { name: 'BOR sent · Franchising is checking it' }).waitFor();
    await page.getByText('BOR dated Dec 10, 2026').waitFor();
    assert.equal(await page.getByRole('button', { name: 'Upload BOR letter' }).count(), 0, 'Upload BOR button hidden once pending');
    assert.equal(postedBors.length, 1, 'POST my-clients/:id/bor was called once');
    assert.equal(postedBors[0].note, 'Signed by client HR Director.');
    pass('BorUploadModal validates file type/size and reference, surfaces 409 errors, uploads FormData, toasts, and transitions client to pending');

    // 3. Client page — Pending state
    await page.goto(base + '/#my-clients/' + pendingClient.id);
    await page.getByRole('heading', { name: pendingClient.client }).waitFor();
    await page.getByRole('heading', { name: 'BOR sent · Franchising is checking it' }).waitFor();
    await page.getByText('BOR dated Dec 10, 2026').waitFor();
    await page.getByText('Sent Dec 12, 2026').waitFor();
    assert.equal(await page.getByRole('button', { name: 'Upload BOR letter' }).count(), 0, 'no upload button on pending state');
    await checkViewportsAndCapture(page, 'client-pending');
    pass('Client page pending BOR state shows status, reference, and date cleanly');

    // 4. Client page — Rejected state (with reason + re-upload button)
    await page.goto(base + '/#my-clients/' + rejectedClient.id);
    await page.getByRole('heading', { name: rejectedClient.client }).waitFor();
    await page.getByRole('heading', { name: 'BOR not accepted' }).waitFor();
    await page.getByText('Missing client signatory title on page 1.').waitFor();
    assert.equal(await page.getByRole('heading', { name: 'Held by another agent' }).count(), 0, 'rejected state does not duplicate the held card');
    await page.getByRole('button', { name: 'Upload BOR letter' }).waitFor();
    await checkViewportsAndCapture(page, 'client-rejected');

    // Verify re-upload modal opens and closes cleanly
    await page.getByRole('button', { name: 'Upload BOR letter' }).click();
    await page.getByRole('dialog', { name: 'Upload BOR letter' }).waitFor();
    await page.keyboard.press('Escape');
    assert.equal(await page.getByRole('dialog', { name: 'Upload BOR letter' }).count(), 0, 'Escape closes BOR modal');
    pass('Client page rejected BOR state displays reason and re-upload button');

    // 5. Client page — Approved state
    await page.goto(base + '/#my-clients/' + approvedClient.id);
    await page.getByRole('heading', { name: approvedClient.client }).waitFor();
    await page.getByText('BOR accepted: this client is now yours').waitFor();
    assert.equal(await page.getByRole('button', { name: 'Upload BOR letter' }).count(), 0, 'no upload button when BOR approved');
    await checkViewportsAndCapture(page, 'client-approved');
    pass('Client page approved BOR state displays calm success line');

    // 6. Submit inquiry result — canUploadBor=false keeps today's box; canUploadBor=true offers Upload BOR letter -> green BOR sent box
    await page.goto(base + '/#submit-inquiry');
    await page.getByRole('heading', { name: 'Submit inquiry', exact: true }).waitFor();
    await fillOwnerSubmitForm(page, 'Expired Protection Co (No BOR)');
    await page.getByText('This client is already protected.').waitFor();
    assert.equal(await page.getByRole('button', { name: 'Upload BOR letter' }).count(), 0, 'Submit result hides Upload BOR button when canUploadBor is false');
    await page.getByRole('button', { name: 'Submit a different client' }).click();

    await fillOwnerSubmitForm(page, 'Crescent Foods Corp');
    await page.getByText('This client is already protected.').waitFor();
    await page.getByRole('button', { name: 'Upload BOR letter' }).waitFor();
    await checkViewportsAndCapture(page, 'submit-already-protected');

    await page.getByRole('button', { name: 'Upload BOR letter' }).click();
    const submitDialog = page.getByRole('dialog', { name: 'Upload BOR letter' });
    await submitDialog.waitFor();
    await submitDialog.locator('input[type="file"]').setInputFiles({
      name: 'crescent-bor.pdf',
      mimeType: 'application/pdf',
      buffer: TINY_PDF,
    });
    await submitDialog.getByLabel('BOR reference or date').fill('BOR dated Dec 13, 2026');
    await submitDialog.getByRole('button', { name: 'Send BOR to Franchising' }).click();
    await page.getByText('BOR sent. Franchising will check it.').waitFor();
    await page.getByText('BOR sent to Franchising').waitFor();
    await page.getByRole('button', { name: 'View client' }).waitFor();
    await checkViewportsAndCapture(page, 'submit-bor-sent');

    await page.getByRole('button', { name: 'View client' }).click();
    await page.getByRole('heading', { name: 'Crescent Foods Corp' }).waitFor();
    await page.getByRole('heading', { name: 'BOR sent · Franchising is checking it' }).waitFor();
    pass('Submit inquiry already-protected box respects canUploadBor, uploads BOR, shows green BOR sent box, and View client opens the client');
  } else {
    console.log('Running in LIVE mode (RMC2_BOR_LIVE=1).');
    const cryssaCtx = await browser.newContext();
    const emersonCtx = await browser.newContext();
    await login(cryssaCtx, 'cryssa@rmc2.local');
    await login(emersonCtx, 'emerson@rmc2.local');

    const company = '[TEST] BOR Live Client ' + randomUUID().slice(0, 6);
    await seedReleasedClient(cryssaCtx, emersonCtx, 'division-head', company);

    // 1. SOA submits the same client -> gets "This client is already protected." with Upload BOR letter
    await page.goto(base + '/#submit-inquiry');
    await page.getByRole('heading', { name: 'Submit inquiry', exact: true }).waitFor();
    await fillOwnerSubmitForm(page, company);
    await page.getByText('This client is already protected.').waitFor();
    await page.getByRole('button', { name: 'Upload BOR letter' }).waitFor();
    await checkViewportsAndCapture(page, 'live-submit-already-protected');

    await page.getByRole('button', { name: 'Upload BOR letter' }).click();
    await exerciseModalValidation(page);
    const dialog = page.getByRole('dialog', { name: 'Upload BOR letter' });
    await dialog.getByLabel('BOR reference or date').fill('BOR dated Dec 13, 2026');
    await dialog.getByLabel('Note (optional)').fill('Signed BOR from live QA.');
    await dialog.getByRole('button', { name: 'Send BOR to Franchising' }).click();
    await page.getByText('BOR sent. Franchising will check it.').waitFor();
    await page.getByText('BOR sent to Franchising').waitFor();
    await page.getByRole('button', { name: 'View client' }).click();
    await page.getByRole('heading', { name: company }).waitFor();
    await page.getByRole('heading', { name: 'BOR sent · Franchising is checking it' }).waitFor();
    const clientId = decodeURIComponent(await page.evaluate(() => window.location.hash.replace(/^#my-clients\//, '')));
    await checkViewportsAndCapture(page, 'live-client-pending');
    pass('Live Submit -> BOR upload -> pending client state');

    // 2. My Clients badge
    await page.goto(base + '/#my-clients');
    await page.getByRole('heading', { name: 'My Clients', exact: true }).waitFor();
    await page.locator('tbody tr').filter({ hasText: company }).getByText('BOR under review').waitFor();
    await checkViewportsAndCapture(page, 'live-my-clients');
    pass('Live My Clients shows "BOR under review" badge');

    // 3. Emerson rejects the BOR -> SOA sees rejected state + re-upload button
    let detail = (await apiCall(emersonCtx, 'inquiries/' + encodeURIComponent(clientId))).json.inquiry;
    const rejectRes = await apiCall(emersonCtx, `inquiries/${encodeURIComponent(clientId)}/agent-transfer-decision`, {
      revision: detail.revision,
      requestId: detail.agentTransferRequest.id,
      action: 'reject',
      note: 'Missing client stamp on the BOR document.',
    });
    assert.equal(rejectRes.status, 200, 'reject transfer: ' + rejectRes.text);

    await page.goto(base + '/#my-clients/' + encodeURIComponent(clientId));
    await page.getByRole('heading', { name: 'BOR not accepted' }).waitFor();
    await page.getByText('Missing client stamp on the BOR document.').waitFor();
    await page.getByRole('button', { name: 'Upload BOR letter' }).waitFor();
    await checkViewportsAndCapture(page, 'live-client-rejected');
    pass('Live rejected BOR state displays reason and re-upload button');

    // 4. SOA re-uploads -> Emerson approves -> SOA sees approved state
    await page.getByRole('button', { name: 'Upload BOR letter' }).click();
    const reDialog = page.getByRole('dialog', { name: 'Upload BOR letter' });
    await reDialog.waitFor();
    await reDialog.locator('input[type="file"]').setInputFiles({
      name: 'stamped-bor.pdf',
      mimeType: 'application/pdf',
      buffer: TINY_PDF,
    });
    await reDialog.getByLabel('BOR reference or date').fill('BOR dated Dec 13, 2026 (stamped)');
    await reDialog.getByRole('button', { name: 'Send BOR to Franchising' }).click();
    await page.getByText('BOR sent. Franchising will check it.').waitFor();
    await page.getByRole('heading', { name: 'BOR sent · Franchising is checking it' }).waitFor();

    detail = (await apiCall(emersonCtx, 'inquiries/' + encodeURIComponent(clientId))).json.inquiry;
    const approveRes = await apiCall(emersonCtx, `inquiries/${encodeURIComponent(clientId)}/agent-transfer-decision`, {
      revision: detail.revision,
      requestId: detail.agentTransferRequest.id,
      action: 'approve',
      note: 'Verified stamped BOR document and client authorization.',
    });
    assert.equal(approveRes.status, 200, 'approve transfer: ' + approveRes.text);

    await page.reload();
    await page.getByText('BOR accepted: this client is now yours').waitFor();
    await checkViewportsAndCapture(page, 'live-client-approved');
    pass('Live approved BOR state displays success line');

    await cryssaCtx.close();
    await emersonCtx.close();
  }

  assert.deepEqual(errors, [], 'no browser JS errors');
  pass('No browser JavaScript errors');
  await soaCtx.close();
} finally {
  await browser.close();
}

console.log('\n' + checks.length + ' checks passed');
