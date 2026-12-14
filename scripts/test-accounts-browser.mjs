// Users & Roles (PO 2026-12-14): Active and Deactivated tabs, search, role filter, Edit / Deactivate / Reactivate dialogs, the
// IT console's status wording, desktop and phone width. Isolated localhost QA server only (never .data, never online):
//   rm -rf test-results/accounts-ui/qa-data; RMC2_DATA_DIR=$PWD/test-results/accounts-ui/qa-data RMC2_SEED_DEMO=1 RMC2_STAFF_IMPORT=on node node_modules/next/dist/bin/next dev -p 5190 -H 127.0.0.1
//   RMC2_TEST_URL=http://127.0.0.1:5190 node scripts/test-accounts-browser.mjs
// Changes only the seeded demo account `judy` (deactivated, then reactivated). Screenshots go to test-results/accounts-ui/.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync } from 'node:fs';
import { chromium } from 'playwright-core';

const base = (process.env.RMC2_TEST_URL || 'http://127.0.0.1:5190').replace(/\/$/, '');
assert.match(base, /^http:\/\/(?:127\.0\.0\.1|localhost):(5190|5194|5195)$/, 'Use an isolated localhost QA server on port 5190, 5194 or 5195.');
const executablePath = process.env.RMC2_BROWSER_EXECUTABLE || ['/Applications/Brave Browser.app/Contents/MacOS/Brave Browser', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(existsSync);
assert.ok(executablePath, 'No Chromium-based browser found. Set RMC2_BROWSER_EXECUTABLE.');
const shots = 'test-results/accounts-ui';
mkdirSync(shots, { recursive: true });
const PASSWORD = 'Rmc2Local!2026';
const pass = label => console.log('PASS ' + label);
let passed = 0; const ok = label => { passed++; pass(label); };

const browser = await chromium.launch({ executablePath, headless: true });
const errors = [];
async function session(email, viewport = { width: 1440, height: 900 }) {
  const ctx = await browser.newContext({ viewport });
  const res = await ctx.request.post(base + '/api/operations/login', { data: { email, password: PASSWORD } });
  assert.ok(res.ok(), 'login ' + email + ': ' + res.status());
  const page = await ctx.newPage();
  page.on('pageerror', e => errors.push(email + ': ' + e.message));
  page.on('console', m => { if (m.type() === 'error' && !/favicon|401|Failed to load resource/.test(m.text())) errors.push(email + ': ' + m.text()); });
  await page.goto(base + '/#users-&-roles');
  await page.getByRole('heading', { name: /Users & roles/i }).waitFor();
  return { ctx, page };
}
const row = (page, name) => page.locator('.ops-acct').filter({ has: page.getByText(name, { exact: true }) });
const tab = (page, name) => page.getByRole('tab', { name: new RegExp('^' + name) });

try {
  // 1. Head: the Active tab is selected and lists only active accounts, with a status pill each; no Admin account.
  const { ctx: hctx, page } = await session('emerson@rmc2.local');
  assert.equal(await tab(page, 'Active').getAttribute('aria-selected'), 'true');
  await row(page, 'Judy Villaruel').waitFor();
  assert.equal(await page.locator('.ops-acct.is-off').count(), 0, 'no deactivated row on the Active tab');
  assert.equal(await page.locator('.ops-acct').filter({ hasText: 'System Administrator' }).count(), 0, 'Admin accounts are not listed for the Head');
  assert.equal(await row(page, 'Judy Villaruel').locator('.ops-acct-status').innerText(), 'Active');
  assert.equal(await row(page, 'Emerson Dolf Fernandez').getByRole('button', { name: /Deactivate/ }).count(), 0, 'no Deactivate on your own account');
  await row(page, 'Emerson Dolf Fernandez').getByText('You', { exact: true }).waitFor();
  await page.screenshot({ path: shots + '/head-active.png', fullPage: true });
  ok('Head: Active tab, status pills, "You" on own row, no Deactivate on self, no Admin accounts');

  // 2. Search and role filter narrow the list; an empty result offers to clear them.
  await page.getByPlaceholder('Search name, email or username').fill('judy');
  assert.equal(await page.locator('.ops-acct').count(), 1);
  await page.getByPlaceholder('Search name, email or username').fill('nobody-here');
  await page.getByText('No active accounts match.').waitFor();
  await page.getByRole('button', { name: 'Clear search and filter' }).click();
  await page.getByLabel('Filter by role').selectOption('Supervisor');
  assert.deepEqual(await page.locator('.ops-acct-who b').allInnerTexts(), ['Zeo Enorasa']);
  await page.getByLabel('Filter by role').selectOption('');
  ok('Search and role filter narrow the list; "Clear search and filter" resets them');

  // 2b. Edit saves: a non-approving Supervisor stays non-approving after a position edit (review finding, 2026-12-14).
  const users = async () => (await (await hctx.request.get(base + '/api/operations/bootstrap')).json()).users;
  const zeo = (await users()).find(u => u.id === 'zeo');
  const flag = await hctx.request.post(base + '/api/operations/users', { data: { id: 'zeo', active: true, role: 'Supervisor', canApprove: false, currentPassword: PASSWORD } });
  assert.ok(flag.ok(), 'make zeo non-approving: ' + await flag.text());
  await page.reload(); await row(page, 'Zeo Enorasa').waitFor();
  await row(page, 'Zeo Enorasa').getByRole('button', { name: /Edit/ }).click();
  const zedit = page.getByRole('dialog', { name: 'Edit Zeo Enorasa' });
  await zedit.getByLabel('Position for Zeo Enorasa').fill('After-Sales Supervisor (test)');
  await zedit.getByRole('button', { name: 'Save changes' }).click();
  await zedit.waitFor({ state: 'detached' });
  await row(page, 'Zeo Enorasa').getByText('After-Sales Supervisor (test)').waitFor();
  let after = (await users()).find(u => u.id === 'zeo');
  assert.equal(after.position, 'After-Sales Supervisor (test)');
  assert.equal(after.canApprove, false, 'a position edit must not make a non-approving Supervisor an approver');
  ok('Edit saves the position; a non-approving Supervisor stays non-approving');

  // 3. Edit opens a dialog with labelled fields; the Division Head keeps the role options and the Division select.
  await row(page, 'Division Head').getByRole('button', { name: /Edit/ }).click();
  const edit = page.getByRole('dialog', { name: 'Edit Division Head' });
  assert.deepEqual(await edit.getByLabel('Role for Division Head').locator('option').allInnerTexts(), ['Head', 'Supervisor', 'Employee', 'Division Head', 'SOA']);
  await edit.getByLabel('Division for Division Head').waitFor();
  assert.equal(await edit.getByRole('button', { name: 'Save changes' }).isDisabled(), true, 'Save is off until something changes');
  await edit.getByLabel('Role for Division Head').selectOption('SOA');
  await edit.getByText('Your password, to confirm the role change').waitFor();
  await page.screenshot({ path: shots + '/head-edit.png' });
  await edit.getByRole('button', { name: 'Cancel' }).click();
  ok('Edit dialog: role options, Division select, Save off until a change, a role change asks for the password');

  // 4. Deactivate Judy: the dialog explains the effect, needs the password, and Judy moves to the Deactivated tab.
  await row(page, 'Judy Villaruel').getByRole('button', { name: /Deactivate/ }).click();
  const off = page.getByRole('dialog', { name: 'Deactivate Judy Villaruel?' });
  await off.getByText('They are signed out everywhere and can’t sign in.').waitFor();
  assert.equal(await off.getByRole('button', { name: 'Deactivate account' }).isDisabled(), true);
  await off.locator('input[type="password"]').fill('wrong-password-1');
  await off.getByRole('button', { name: 'Deactivate account' }).click();
  await off.getByRole('alert').waitFor();
  ok('Deactivate dialog: plain effects, password required, a wrong password shows the error in the dialog');
  await off.locator('input[type="password"]').fill(PASSWORD);
  await page.screenshot({ path: shots + '/head-deactivate.png' });
  await off.getByRole('button', { name: 'Deactivate account' }).click();
  await off.waitFor({ state: 'detached' });
  assert.equal(await row(page, 'Judy Villaruel').count(), 0, 'Judy left the Active tab');
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('role')), 'tab', 'focus lands on the tab, not the page');
  assert.match(await tab(page, 'Deactivated').innerText(), /1/);
  await tab(page, 'Deactivated').click();
  await row(page, 'Judy Villaruel').waitFor();
  assert.equal(await row(page, 'Judy Villaruel').locator('.ops-acct-status').innerText(), 'Deactivated');
  await page.getByText('These accounts can’t sign in.', { exact: false }).waitFor();
  assert.equal(await row(page, 'Judy Villaruel').getByRole('button', { name: /Reset password|Unlock|Edit/ }).count(), 0, 'a deactivated row offers only Reactivate');
  await page.screenshot({ path: shots + '/head-deactivated.png', fullPage: true });
  const judyLogin = await (await browser.newContext()).request.post(base + '/api/operations/login', { data: { email: 'judy@rmc2.local', password: PASSWORD } });
  assert.equal(judyLogin.ok(), false, 'a deactivated account cannot sign in');
  ok('Judy moves to the Deactivated tab (count 1, banner, Deactivated pill, only Reactivate) and cannot sign in');

  // 5. Keyboard: arrow keys move between the tabs.
  await tab(page, 'Deactivated').focus();
  await page.keyboard.press('ArrowLeft');
  assert.equal(await tab(page, 'Active').getAttribute('aria-selected'), 'true');
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('role')), 'tab');
  ok('Arrow keys switch the tabs and keep focus on the tab');

  // 6. Admin (the IT console's People > Reset a password table): Judy's status reads "Deactivated".
  const actx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  assert.ok((await actx.request.post(base + '/api/operations/login', { data: { email: 'admin@rmc2.local', password: PASSWORD } })).ok());
  const ap = await actx.newPage();
  await ap.goto(base + '/');
  await ap.getByRole('heading', { name: 'System health', exact: true }).waitFor();
  await ap.locator('.it-nav').filter({ hasText: /^People/ }).click();
  await ap.locator('.it-tabs a').filter({ hasText: /^Reset a password$/ }).click();
  await ap.locator('tr').filter({ hasText: 'Judy Villaruel' }).getByText('Deactivated', { exact: true }).waitFor();
  await ap.screenshot({ path: shots + '/admin-console.png', fullPage: true });
  await actx.close();
  ok('Admin IT console: the deactivated account reads "Deactivated"');

  // 7. Reactivate Judy, who returns to the Active tab and can sign in again.
  await tab(page, 'Deactivated').click();
  await row(page, 'Judy Villaruel').getByRole('button', { name: /Reactivate/ }).click();
  const on = page.getByRole('dialog', { name: 'Reactivate Judy Villaruel?' });
  await on.getByText('They can sign in again with their current password.').waitFor();
  await on.locator('input[type="password"]').fill(PASSWORD);
  await on.getByRole('button', { name: 'Reactivate account' }).click();
  await on.waitFor({ state: 'detached' });
  await page.getByText('No deactivated accounts.').waitFor();
  await tab(page, 'Active').click();
  await row(page, 'Judy Villaruel').waitFor();
  const back = await (await browser.newContext()).request.post(base + '/api/operations/login', { data: { email: 'judy@rmc2.local', password: PASSWORD } });
  assert.ok(back.ok(), 'Judy can sign in again');
  ok('Reactivate: Judy is back on the Active tab, the Deactivated tab is empty, and she can sign in');
  const restore = await hctx.request.post(base + '/api/operations/users', { data: { id: 'zeo', active: true, role: 'Supervisor', canApprove: zeo.canApprove, position: zeo.position, currentPassword: PASSWORD } });
  assert.ok(restore.ok(), 'restore zeo');
  after = (await users()).find(u => u.id === 'zeo');
  assert.equal(after.canApprove, zeo.canApprove);
  await hctx.close();

  // 7b. 1024px: four columns, actions on their own line under the name (no empty fifth column).
  const { ctx: tctx, page: tp } = await session('emerson@rmc2.local', { width: 1024, height: 768 });
  await row(tp, 'Judy Villaruel').waitFor();
  assert.equal(await tp.locator('.ops-acct-list').evaluate(el => getComputedStyle(el).gridTemplateColumns.split(' ').length), 4);
  const judy = row(tp, 'Judy Villaruel'), name = await judy.locator('.ops-acct-who').boundingBox(), actions = await judy.locator('.ops-acct-actions').boundingBox();
  assert.ok(actions.y > name.y + name.height - 1 && Math.abs(actions.x - name.x) < 2, 'actions sit under the name');
  assert.ok(await tp.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'no horizontal scroll at 1024px');
  await tp.screenshot({ path: shots + '/head-1024.png', fullPage: true });
  await tctx.close();
  ok('1024px: four columns, actions under the name, no sideways scroll');

  // 8. Phone width: no horizontal scroll, tabs and row actions are at least 44px tall.
  const { ctx: pctx, page: pp } = await session('emerson@rmc2.local', { width: 390, height: 844 });
  await row(pp, 'Judy Villaruel').waitFor();
  assert.ok(await pp.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'no horizontal scroll at 390px');
  for (const box of [await tab(pp, 'Active').boundingBox(), await row(pp, 'Judy Villaruel').getByRole('button', { name: /Deactivate/ }).boundingBox()]) assert.ok(box.height >= 44, 'touch target ' + box.height);
  await pp.screenshot({ path: shots + '/head-phone.png', fullPage: true });
  await pctx.close();
  ok('Phone (390px): no sideways scroll, 44px tabs and buttons');

  assert.deepEqual(errors, [], 'browser errors: ' + errors.join('\n'));
  ok('No page errors');
} finally { await browser.close(); }
console.log(`\n${passed} checks passed.`);
