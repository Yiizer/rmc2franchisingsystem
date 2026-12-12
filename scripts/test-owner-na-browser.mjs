// Browser check (Brave) for owner Submit inquiry required-all + N/A behavior and staff N/A display (PO 2026-12-13).
// Run against the isolated QA server on 5194:
//   RMC2_BROWSER_EXECUTABLE="/Applications/Brave Browser.app/Contents/MacOS/Brave Browser" \
//   RMC2_TEST_URL=http://127.0.0.1:5194 node scripts/test-owner-na-browser.mjs
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';

const base = process.env.RMC2_TEST_URL || 'http://127.0.0.1:5194';
if (!/^http:\/\/(127\.0\.0\.1|localhost):(5190|5194|5195)$/.test(base)) {
  throw new Error('Use an isolated localhost QA instance on port 5190, 5194 or 5195.');
}
const executablePath = process.env.RMC2_BROWSER_EXECUTABLE || '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser';
const out = path.resolve('test-results/owner-na');
mkdirSync(out, { recursive: true });

const checks = [];
const pass = msg => { checks.push(msg); console.log('PASS ' + msg); };
const errors = [];

async function login(ctx, email) {
  const res = await ctx.request.post(base + '/api/operations/login', {
    data: { email, password: 'Rmc2Local!2026' },
  });
  assert.equal(res.status(), 200, 'login ' + email);
}

const browser = await chromium.launch({ executablePath, headless: true });
try {
  // ---------- 1. Owner form (Division Head): all asterisks, hint, validation, N/A submit ----------
  const ownerCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await login(ownerCtx, 'divisionhead@rmc2.local');
  const page = await ownerCtx.newPage();
  page.setDefaultTimeout(20000);
  page.on('pageerror', e => errors.push('owner pageerror: ' + e.message));

  await page.goto(base + '/#submit-inquiry');
  await page.getByRole('heading', { name: 'Submit inquiry', exact: true }).waitFor();

  const form = page.locator('.ops-entry-form');
  const noteText = (await form.locator('.ops-entry-note').first().textContent()) || '';
  assert.match(noteText, /Fill in every field\. If something doesn['’]t apply or you don['’]t know it, type N\/A\./, 'top hint matches PO wording: ' + noteText);
  assert.ok(!/Only the fields marked with an asterisk/.test(noteText), 'old asterisk hint is replaced');

  // Every field in the 3 form groups + 2 reference fields shows a required asterisk.
  const expectedKeys = [
    'company', 'sector', 'industry', 'branch', 'address', 'requestDate',
    'agentName', 'agentPhone', 'contactName', 'contactEmail', 'contactPhone',
    'contactPosition', 'addressee', 'addresseePosition',
    'requestedPlan', 'existingProvider', 'payment', 'employees', 'dependents',
    'employeeAges', 'dependentAges', 'hospitals', 'dental',
    'referenceName', 'referencePhone',
  ];
  for (const key of expectedKeys) {
    const field = form.locator('.ops-entry-field').filter({ has: page.locator(`[name="${key}"]`) });
    assert.equal(await field.count(), 1, 'field present: ' + key);
    assert.equal(await field.locator('.ops-entry-req').count(), 1, 'required asterisk shown for ' + key);
  }
  assert.equal(await form.locator('[name="agentEmail"]').count(), 0, 'agentEmail stays hidden for owners');

  // Dropdown options: Sector has no N/A, Payment schedule has N/A.
  const sectorOpts = await form.locator('select[name="sector"] option').allTextContents();
  assert.ok(!sectorOpts.some(o => /^n\/a$/i.test(o.trim())), 'Sector has no N/A option: ' + sectorOpts.join(', '));
  const payOpts = await form.locator('select[name="payment"] option').allTextContents();
  assert.ok(payOpts.includes('N/A'), 'Payment schedule has N/A option: ' + payOpts.join(', '));

  // Agent name hint states N/A is not accepted.
  const agentField = form.locator('.ops-entry-field').filter({ has: page.locator('[name="agentName"]') });
  const agentHint = (await agentField.locator('small').first().textContent()) || '';
  assert.match(agentHint, /N\/A/i, 'Agent name hint mentions N/A rule: ' + agentHint);

  // Screenshots of the owner form at 1440 and 390.
  await page.screenshot({ path: path.join(out, 'owner-form-1440.png'), fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(150);
  const overflow390 = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  assert.ok(overflow390 <= 2, 'owner form has no horizontal overflow at 390px (got ' + overflow390 + ')');
  await page.screenshot({ path: path.join(out, 'owner-form-390.png'), fullPage: true });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.waitForTimeout(150);
  pass('Owner form shows all required asterisks, updated top hint, Payment N/A option, and clean 1440/390 layouts');

  // Fill every field, with N/A in Client email (and Payment schedule, Preferred dental clinics), leaving Dependents blank.
  const company = '[TEST] Browser NA Co ' + randomUUID().slice(0, 6);
  await form.locator('[name="company"]').fill(company);
  await form.locator('select[name="sector"]').selectOption('Private');
  await form.locator('[name="industry"]').fill('Services');
  const branchSelect = form.locator('select[name="branch"]');
  if (await branchSelect.count()) await branchSelect.selectOption('Antipolo');
  else await form.locator('input[name="branch"]').fill('Antipolo');
  await form.locator('[name="address"]').fill('123 Test Avenue, Antipolo City');
  await form.locator('[name="agentName"]').fill('[TEST] Agent Clara');
  await form.locator('[name="agentPhone"]').fill('09175551234');
  await form.locator('[name="contactName"]').fill('Juan Dela Cruz');
  await form.locator('[name="contactEmail"]').fill('N/A');
  await form.locator('[name="contactPhone"]').fill('09175559876');
  await form.locator('[name="contactPosition"]').fill('HR Manager');
  await form.locator('[name="addressee"]').fill('Juan Dela Cruz');
  await form.locator('[name="addresseePosition"]').fill('HR Manager');
  await form.locator('[name="requestedPlan"]').fill('Group Healthcare');
  await form.locator('[name="existingProvider"]').fill('None');
  await form.locator('select[name="payment"]').selectOption('N/A');
  await form.locator('[name="employees"]').fill('25');
  // Dependents intentionally left blank!
  await form.locator('[name="employeeAges"]').fill('23-55');
  await form.locator('[name="dependentAges"]').fill('N/A');
  await form.locator('[name="hospitals"]').fill('St. Luke’s');
  await form.locator('[name="dental"]').fill('N/A');
  await form.locator('[name="referenceName"]').fill('[TEST] Maria Reference');
  await form.locator('[name="referencePhone"]').fill('09175557788');

  await form.getByRole('button', { name: 'Submit inquiry' }).click();

  // Client email passes (no error); Dependents shows the error and receives focus.
  const emailField = form.locator('.ops-entry-field').filter({ has: page.locator('[name="contactEmail"]') });
  assert.equal(await emailField.locator('.ops-entry-error').count(), 0, 'Client email "N/A" passes validation');
  const depField = form.locator('.ops-entry-field').filter({ has: page.locator('[name="dependents"]') });
  await depField.locator('.ops-entry-error').waitFor();
  const depErr = (await depField.locator('.ops-entry-error').textContent()) || '';
  assert.match(depErr, /Dependents/i, 'Dependents error names the field: ' + depErr);
  const focusedName = await page.evaluate(() => document.activeElement?.getAttribute('name'));
  assert.equal(focusedName, 'dependents', 'first invalid field (dependents) is focused');
  pass('Submitting with N/A in Client email and blank Dependents passes Client email and shows/focuses Dependents error');

  // Fill Dependents and submit -> succeeds.
  await form.locator('[name="dependents"]').fill('0');
  await form.getByRole('button', { name: 'Submit inquiry' }).click();
  await page.getByText('Inquiry submitted').waitFor();
  pass('Submitting with all fields answered (including N/A values) succeeds');

  // ---------- 2. Staff (cryssa): workspace shows N/A, Edit details placeholder, Request missing details ----------
  const staffCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await login(staffCtx, 'cryssa@rmc2.local');
  const staffPage = await staffCtx.newPage();
  staffPage.setDefaultTimeout(20000);
  staffPage.on('pageerror', e => errors.push('staff pageerror: ' + e.message));

  await staffPage.goto(base + '/#inquiries/all');
  await staffPage.getByPlaceholder(/Search/i).fill(company);
  await staffPage.getByRole('link', { name: 'Open ' + company }).first().click();
  await staffPage.getByRole('heading', { name: company, level: 1 }).waitFor();

  // Key details card: Payment schedule shows "N/A" (not "Not set yet" / "Missing").
  const paymentRow = staffPage.locator('.ops-key-details > div').filter({ hasText: 'Payment schedule' });
  const paymentText = (await paymentRow.textContent()) || '';
  assert.match(paymentText, /N\/A/, 'Payment schedule shows N/A on review card: ' + paymentText);
  assert.equal(await paymentRow.locator('.ops-review-missing').count(), 0, 'Payment schedule has no Missing badge');
  await staffPage.screenshot({ path: path.join(out, 'staff-workspace-na-1440.png'), fullPage: true });

  // Open Edit details -> Agent and contact tab -> Client contact email input is empty with N/A placeholder.
  await staffPage.getByRole('button', { name: /View details|Edit details/ }).click();
  const editDialog = staffPage.getByRole('dialog');
  await editDialog.waitFor();
  await editDialog.getByRole('tab', { name: 'Agent and contact' }).click();
  const emailInput = editDialog.locator('input[aria-label="Client contact email"]');
  assert.equal(await emailInput.inputValue(), '', 'Client contact email input is empty (never raw "N/A")');
  assert.equal(
    await emailInput.getAttribute('placeholder'),
    'N/A (the Division Head or SOA had none)',
    'Client contact email placeholder explains N/A'
  );
  await staffPage.screenshot({ path: path.join(out, 'staff-edit-na-1440.png') });
  await editDialog.getByRole('button', { name: 'Close', exact: true }).click();
  pass('Staff workspace shows N/A on the review card and N/A placeholder in Edit details');

  // Start handling and open Request missing details.
  await staffPage.getByRole('button', { name: 'Start handling' }).first().click();
  const reqBtn = staffPage.getByRole('button', { name: 'Request missing details' });
  await reqBtn.waitFor();
  await staffPage.waitForFunction(() => {
    const btn = [...document.querySelectorAll('button')].find(b => b.textContent?.includes('Request missing details'));
    return !!btn && !btn.disabled;
  });
  await reqBtn.click();
  const reqDialog = staffPage.getByRole('dialog', { name: 'Request missing details' });
  await reqDialog.waitFor();

  const emailItem = reqDialog.locator('label.ops-reqd-item').filter({ hasText: 'Client contact email' });
  const emailItemText = (await emailItem.textContent()) || '';
  assert.match(emailItemText, /N\/A from the Division Head or SOA/, 'Request details shows N/A label for Client contact email: ' + emailItemText);
  assert.equal(await emailItem.locator('.ops-review-missing').count(), 0, 'Client contact email has no Missing badge in Request details');

  // "Tick all missing" either does not appear (when no non-N/A fields are blank) or does not tick Client contact email.
  const tickAll = reqDialog.getByRole('button', { name: 'Tick all missing' });
  if (await tickAll.count()) {
    await tickAll.click();
  }
  assert.equal(await emailItem.locator('input[type="checkbox"]').isChecked(), false, 'Client contact email is NOT ticked by Tick all missing');

  await staffPage.screenshot({ path: path.join(out, 'staff-request-details-na-1440.png') });

  // Staff can still tick Client contact email manually.
  await emailItem.locator('input[type="checkbox"]').check();
  assert.equal(await emailItem.locator('input[type="checkbox"]').isChecked(), true, 'Client contact email can still be ticked by hand');
  await reqDialog.getByRole('button', { name: 'Cancel' }).click();
  pass('Request missing details shows "N/A from the Division Head or SOA", excludes it from Tick all missing, and allows manual ticking');

  assert.deepEqual(errors, [], 'no page errors: ' + errors.join('; '));
  await ownerCtx.close();
  await staffCtx.close();
} finally {
  await browser.close();
}

console.log('\n' + checks.length + ' browser checks passed');
