// Browser QA for the Archives rename, five Archives tabs with server counts, and hidden Organizations page (PO 2026-12-11).
// Run against an isolated localhost QA server on port 5194 started with:
//   RMC2_DATA_DIR=$PWD/test-results/archives-tabs/qa-data RMC2_SEED_DEMO=1 RMC2_STAFF_IMPORT=on (and RMC2_ORGANIZATIONS_PAGE unset = off)
// Uses Brave / Chromium via RMC2_BROWSER_EXECUTABLE. Fixtures are [TEST] records only.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import ExcelJS from 'exceljs';
import { chromium } from 'playwright-core';

const base = (process.env.RMC2_TEST_URL || 'http://127.0.0.1:5194').replace(/\/$/, '');
assert.match(base, /^http:\/\/(?:127\.0\.0\.1|localhost):(5190|5194|5195)$/, 'Use an isolated localhost QA server on port 5190, 5194 or 5195.');
const dataDir = path.resolve(process.env.RMC2_DATA_DIR || 'test-results/archives-tabs/qa-data');
const shots = path.resolve('test-results/archives-tabs/shots');
await mkdir(shots, { recursive: true });
const executablePath = process.env.RMC2_BROWSER_EXECUTABLE || [
  '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
].find(existsSync);
assert.ok(executablePath, 'No Chromium-based browser found. Set RMC2_BROWSER_EXECUTABLE.');

const PASSWORD = 'Rmc2Local!2026';
const checks = [], errors = [];
const pass = label => { checks.push(label); console.log('PASS ' + label); };
const iso = days => new Date(Date.now() + days * 86400000).toISOString();
const protection = (days, who) => ({
  startedAt: iso(days - 30), activityAt: iso(days - 30), expiresAt: iso(days),
  agentName: 'Agent ' + who, agentEmail: who.toLowerCase().replace(/[^a-z0-9]+/g, '-') + '@example.test',
  agentPhone: '', activityKind: 'proposal',
});
const closure = kind => ({ kind, at: iso(-1), by: 'cryssa', reason: '[TEST] Archives tabs ' + kind });

const browser = await chromium.launch({ executablePath, headless: true });
try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  page.setDefaultTimeout(20000);
  page.on('pageerror', error => errors.push(error.message));

  // Sign in as Head (also triggers demo seed if this QA data dir is fresh) and as an Employee for intake fixtures.
  const loginRes = await context.request.post(base + '/api/operations/login', { data: { email: 'emerson@rmc2.local', password: PASSWORD } });
  assert.ok(loginRes.ok(), 'login emerson: ' + loginRes.status());
  const employeeCtx = await browser.newContext();
  const empLogin = await employeeCtx.request.post(base + '/api/operations/login', { data: { email: 'cryssa@rmc2.local', password: PASSWORD } });
  assert.ok(empLogin.ok(), 'login cryssa: ' + empLogin.status());

  const apiGet = async route => {
    const res = await context.request.get(base + '/api/operations/' + route);
    assert.ok(res.ok(), route + ' -> ' + res.status());
    return res.json();
  };

  // Seed controlled [TEST] fixtures (one per Archives tab + a Sent-but-held-past-end + one open Active inquiry).
  const sampleRes = await context.request.get(base + '/api/operations/sample-form');
  assert.ok(sampleRes.ok(), 'sample-form');
  const sample = Buffer.from(await sampleRes.body());
  let seq = 0;
  async function intake(label, division = 'Division 1') {
    seq++;
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(sample);
    const sheet = book.worksheets[0];
    const company = '[TEST] ArchivesTab ' + label + ' ' + seq;
    sheet.getCell('B10').value = company;
    sheet.getCell('D14').value = 'Contact ' + seq;
    sheet.getCell('B21').value = 'Contact ' + seq;
    sheet.getCell('C7').value = 'Agent ' + label;
    sheet.getCell('G7').value = '0917' + String(6100000 + seq * 131).slice(-7);
    sheet.getCell('J10').value = 'PRIVATE';
    sheet.getCell('J11').value = 'Services';
    const res = await employeeCtx.request.post(base + '/api/operations/intake', { multipart: { sender: 'tabs-' + seq + '@example.test', ownerId: 'soa', file: { name: 'tabs-' + seq + '.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: Buffer.from(await book.xlsx.writeBuffer()) } } });
    assert.equal(res.status(), 201, 'intake ' + label + ': ' + await res.text());
    const rec = (await res.json()).inquiry;
    if (division) {
      const db = new DatabaseSync(path.join(dataDir, 'rmc2.sqlite'));
      db.exec('PRAGMA busy_timeout=5000');
      const stored = JSON.parse(db.prepare('SELECT data FROM inquiries WHERE id=?').get(rec.id).data);
      stored.fields.division = division;
      db.prepare('UPDATE inquiries SET data=? WHERE id=?').run(JSON.stringify(stored), rec.id);
      db.close();
    }
    return rec;
  }

  // First check empty state on Declined / Transferred if currently 0 (before seeding them).
  const before = await apiGet('workspace?view=Archives');
  await page.goto(base + '/#archives');
  await page.getByRole('heading', { name: 'Archives', exact: true }).waitFor();
  if (before.tabCounts.declined === 0) {
    await page.locator('.dir-status-filters').getByRole('button', { name: /^Declined\b/ }).click();
    await page.getByText('No declined requests yet.', { exact: true }).waitFor();
    pass('Empty Declined tab shows "No declined requests yet."');
  }

  const released = await intake('Released', 'Division 1');
  const expired = await intake('Expired', 'Division 2');
  const held = await intake('HeldPastEnd', 'Division 1');
  const declined = await intake('Declined', 'Division 2');
  const transferred = await intake('Transferred', 'Division 1');
  const active = await intake('ActiveOpen', 'Division 1');

  const db = new DatabaseSync(path.join(dataDir, 'rmc2.sqlite'));
  db.exec('PRAGMA busy_timeout=5000');
  const edit = (id, fn) => {
    const rec = JSON.parse(db.prepare('SELECT data FROM inquiries WHERE id=?').get(id).data);
    fn(rec);
    db.prepare('UPDATE inquiries SET data=? WHERE id=?').run(JSON.stringify(rec), id);
  };
  edit(released.id, r => { r.status = 'Sent'; r.protection = protection(20, 'Released'); });
  edit(expired.id, r => { r.status = 'Sent'; r.protection = protection(-2, 'Expired'); });
  edit(held.id, r => { r.status = 'Sent'; r.protection = protection(-2, 'HeldPastEnd'); r.progressReports = [{ id: 'rep-held-tab', status: 'pending', recordedAt: iso(-1), summary: '[TEST] pending report', reference: 'ref', sentAt: iso(-1) }]; });
  edit(declined.id, r => { r.status = 'Declined'; r.closure = closure('declined'); });
  edit(transferred.id, r => { r.status = 'Transferred'; r.closure = closure('transferred'); });
  db.close();

  // Trigger index sync and read authoritative server responses per tab.
  const serverAll = await apiGet('workspace?view=Archives&filter=All+statuses');
  const serverReleased = await apiGet('workspace?view=Archives&filter=Released');
  const serverDeclined = await apiGet('workspace?view=Archives&filter=Declined');
  const serverExpired = await apiGet('workspace?view=Archives&filter=Expired');
  const serverTransferred = await apiGet('workspace?view=Archives&filter=Transferred');
  assert.equal(serverAll.tabCounts.archived, serverAll.pagination.total);
  assert.equal(serverAll.tabCounts.released, serverReleased.pagination.total);
  assert.equal(serverAll.tabCounts.declined, serverDeclined.pagination.total);
  assert.equal(serverAll.tabCounts.expired, serverExpired.pagination.total);
  assert.equal(serverAll.tabCounts.transferred, serverTransferred.pagination.total);
  assert.equal(
    serverAll.tabCounts.released + serverAll.tabCounts.declined + serverAll.tabCounts.expired + serverAll.tabCounts.transferred,
    serverAll.tabCounts.archived,
    'server tabCounts sum to All',
  );
  pass('Server tabCounts match each tab filter total (including Sent-but-protection-ended under Expired only)');

  // 1. Sidebar says Archives (not Closed), Organizations is absent, and page API returns 404.
  await page.goto(base + '/#dashboard');
  await page.reload();
  await page.getByRole('heading', { name: 'Dashboard', exact: true }).waitFor();
  const sidebar = page.locator('.ops-shell-sidebar');
  assert.equal(await sidebar.getByRole('button', { name: 'Archives', exact: true }).count(), 1, 'sidebar has Archives');
  assert.equal(await sidebar.getByRole('button', { name: 'Closed', exact: true }).count(), 0, 'sidebar does not say Closed');
  assert.equal(await sidebar.getByRole('button', { name: 'Organizations', exact: true }).count(), 0, 'Organizations is absent from sidebar');
  assert.equal((await context.request.get(base + '/api/operations/organizations')).status(), 404, 'GET organizations returns 404 while off');
  assert.equal((await context.request.get(base + '/api/operations/organization-suggestions')).status(), 404, 'GET organization-suggestions returns 404 while off');
  await page.goto(base + '/#organizations');
  await page.reload();
  await page.getByRole('heading', { name: 'Inquiries', exact: true }).waitFor();
  assert.equal(await page.getByRole('heading', { name: 'Organizations', exact: true }).count(), 0, '#organizations does not render Organizations while off');
  pass('Sidebar says Archives (not Closed); Organizations is hidden and its API returns 404');

  // 2. Old links (#closed/sent, #closed/archived, #history) open Archives; #closed/sent & #history select Released.
  for (const [legacy, expectedTab] of [['closed/sent', 'Released'], ['closed/archived', 'All'], ['history', 'Released']]) {
    await page.goto('about:blank');
    await page.goto(base + '/#' + legacy);
    await page.getByRole('heading', { name: 'Archives', exact: true }).waitFor();
    assert.equal((await page.locator('.ops-breadcrumb').textContent())?.trim(), 'Archives', 'breadcrumb says Archives for #' + legacy);
    const active = page.locator('.dir-status-filters button[aria-pressed="true"]');
    await active.waitFor();
    assert.match((await active.textContent())?.trim() || '', new RegExp('^' + expectedTab + '\\b'), '#' + legacy + ' activates ' + expectedTab);
  }
  pass('Old links (#closed/sent, #closed/archived, #history) open Archives with the expected active tab');

  // 3. Click Archives in sidebar; verify heading, breadcrumb, info banner, Filed by column, Filters menu, and 5 tabs in order.
  await sidebar.getByRole('button', { name: 'Archives', exact: true }).click();
  await page.getByRole('heading', { name: 'Archives', exact: true }).waitFor();
  assert.equal((await page.locator('.ops-breadcrumb').textContent())?.trim(), 'Archives');
  await page.locator('.ops-list-note').waitFor();
  await page.getByRole('columnheader', { name: 'Filed by', exact: true }).waitFor();
  assert.equal(await page.getByLabel('Filter status', { exact: true }).count(), 0, 'no Filter status in Archives');
  assert.equal(await page.getByLabel('Filter reason', { exact: true }).count(), 0, 'no redundant Filter reason in Archives');
  assert.ok(await page.locator('.dir-filter-menu summary').count() >= 1, 'Filters menu remains for Division');
  const tabTexts = await page.locator('.dir-status-filters button').evaluateAll(els => els.map(el => el.textContent.replace(/\s+/g, ' ').trim()));
  const expectedTabs = [
    'All ' + serverAll.tabCounts.archived,
    'Released ' + serverAll.tabCounts.released,
    'Declined ' + serverAll.tabCounts.declined,
    'Expired ' + serverAll.tabCounts.expired,
    'Transferred ' + serverAll.tabCounts.transferred,
  ];
  assert.deepEqual(tabTexts, expectedTabs, 'five tabs in order with server counts');
  pass('Archives shows the five tabs in order with counts, info banner, Filed by column, and Division-only Filters');

  // Light-mode screenshots at 1440px and 390px (verify no horizontal overflow).
  await page.evaluate(() => { document.documentElement.removeAttribute('data-theme'); });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.waitForTimeout(300);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'no sideways overflow at 1440px');
  await page.screenshot({ path: path.join(shots, 'archives-tabs-1440.png'), fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(300);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'no sideways overflow at 390px');
  await page.screenshot({ path: path.join(shots, 'archives-tabs-390.png'), fullPage: true });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.waitForTimeout(200);
  pass('Light-mode screenshots captured at 1440px and 390px with no sideways overflow');

  // 4. Clicking each tab shows only matching rows (use search="[TEST] ArchivesTab" to isolate our 5 fixtures cleanly, also testing keepSearch!).
  const searchInput = page.getByLabel('Search inquiries');
  await searchInput.fill('[TEST] ArchivesTab');
  await page.waitForTimeout(500);
  const visibleRowText = async () => page.locator('.ops-inq-table tbody tr[role="link"]').evaluateAll(rows => rows.map(row => row.textContent || ''));
  const expectRows = async (tabLabel, mustHave, mustNotHave) => {
    await page.locator('.dir-status-filters').getByRole('button', { name: new RegExp('^' + tabLabel + '\\b') }).click();
    await page.locator('.dir-status-filters button[aria-pressed="true"]').filter({ hasText: new RegExp('^' + tabLabel + '\\b') }).waitFor();
    await page.waitForFunction(expected => document.querySelectorAll('.ops-inq-table tbody tr[role="link"]').length === expected, mustHave.length);
    assert.equal(await searchInput.inputValue(), '[TEST] ArchivesTab', 'switching to ' + tabLabel + ' preserves search');
    const rows = await visibleRowText();
    assert.equal(rows.length, mustHave.length, tabLabel + ' row count');
    for (const id of mustHave) assert.ok(rows.some(text => text.includes(id)), tabLabel + ' includes ' + id);
    for (const id of mustNotHave) assert.ok(!rows.some(text => text.includes(id)), tabLabel + ' excludes ' + id);
  };
  await expectRows('All', [released.id, expired.id, held.id, declined.id, transferred.id], [active.id]);
  await expectRows('Released', [released.id], [expired.id, held.id, declined.id, transferred.id, active.id]);
  await expectRows('Declined', [declined.id], [released.id, expired.id, held.id, transferred.id, active.id]);
  await expectRows('Expired', [expired.id, held.id], [released.id, declined.id, transferred.id, active.id]);
  await expectRows('Transferred', [transferred.id], [released.id, expired.id, held.id, declined.id, active.id]);
  pass('Clicking each of the five tabs shows only matching rows and preserves search');
  // A released proposal whose protection ended reads "Expired", not "Released" (PO 2026-12-11); the one still under a held report stays Released.
  await expectRows('Expired', [expired.id, held.id], [released.id, declined.id, transferred.id, active.id]);
  const chipOf = async id => (await page.locator('.ops-inq-table tbody tr[role="link"]').filter({ hasText: id }).locator('.ops-badge').first().textContent())?.trim();
  assert.equal(await chipOf(expired.id), 'Expired', 'an expired released proposal is labelled Expired');
  assert.equal(await chipOf(held.id), 'Released', 'a held release past its end stays Released while the report is reviewed');
  await expectRows('Released', [released.id], [expired.id, held.id, declined.id, transferred.id, active.id]);
  assert.equal(await chipOf(released.id), 'Released');
  pass('Expired released proposals are labelled Expired; live ones stay Released');

  assert.deepEqual(errors, [], 'no browser JS errors');
  pass('No browser JavaScript errors');
  await employeeCtx.close();
  await context.close();
} finally {
  await browser.close();
}
console.log('\n' + checks.length + ' checks passed');
console.log('Screenshots: ' + shots);
