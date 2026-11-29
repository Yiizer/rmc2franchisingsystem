// IT console shell, System health overview and detail screens with search (plan 2026-11-29, Tasks 5 and 6). Needs the dev server (npm run dev) and a Chromium-based
// browser: set RMC2_BROWSER_EXECUTABLE to its path. Screenshots go to test-results/it-console-*.png.
import { chromium } from 'playwright-core';
import { mkdir, writeFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
const base = process.env.RMC2_TEST_URL || 'http://127.0.0.1:5173';
const executablePath = process.env.RMC2_BROWSER_EXECUTABLE || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const browser = await chromium.launch({ executablePath, headless: true });
const errors = [], checks = []; await mkdir('test-results', { recursive: true });
const pass = name => { checks.push(name); process.stdout.write('PASS ' + name + '\n'); };
async function account(name, heading, viewport = { width: 1440, height: 860 }) {
  const context = await browser.newContext({ viewport }); const page = await context.newPage();
  page.on('pageerror', e => errors.push(name + ': ' + e.message));
  await page.goto(base); await page.getByRole('heading', { name: 'Welcome back' }).waitFor();
  await page.getByLabel('Username or email').fill(name); await page.getByLabel('Password', { exact: true }).fill('Rmc2Local!2026');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await page.getByRole('heading', { name: heading, exact: true }).waitFor();
  return { context, page };
}
const loaded = page => page.locator('.it-overview[aria-busy="false"]').waitFor();
const starts = (text, end = '') => new RegExp('^' + text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + end);
const named = (page, name) => page.getByRole('link', { name, exact: true }).or(page.getByRole('button', { name, exact: true }));
try {
  const admin = await account('admin', 'System health'); const page = admin.page;
  await loaded(page);
  pass('The IT Admin signs in to the IT console and sees System health');
  await page.getByRole('link', { name: /^Errors/ }).waitFor();
  for (const name of ['Inquiries', 'Dashboard', 'Client Directory']) assert.equal(await named(page, name).count(), 0, name + ' must not be in the console');
  pass('The sidebar has Errors and no franchising screens');
  for (const title of ['Services', 'Errors, last 24 hours', 'Latest errors', 'Needs attention', 'Today', 'Activity']) await page.getByRole('heading', { name: title, exact: true }).waitFor();
  assert.equal(await page.locator('.it-svc tbody tr').count(), 6); assert.equal(await page.locator('.it-svc tbody tr').first().locator('.it-strip i').count(), 24);
  pass('Every overview block renders; six services with a 24-hour strip each');
  const fits = await page.evaluate(() => { const sheet = document.querySelector('.it-sheet'); return { scroll: sheet.scrollHeight, client: sheet.clientHeight }; });
  assert.ok(fits.scroll <= fits.client, `overview must fit one screen at 1440x860 (${fits.scroll} > ${fits.client})`);
  pass('At 1440x860 the overview fits the sheet without scrolling');
  await page.screenshot({ path: 'test-results/it-console-1440.png' });
  await page.getByRole('button', { name: 'Refresh', exact: true }).click(); await page.getByText(/^Checked \d\d:\d\d$/).waitFor();
  pass('Refresh reloads the overview');
  await page.getByRole('link', { name: /^Errors/ }).click(); await page.getByRole('heading', { name: 'Errors', exact: true }).waitFor();
  await page.getByRole('link', { name: 'System health', exact: true }).click(); await loaded(page);
  // Task 6: every sidebar item opens a screen whose h1 is its label, and each list screen finishes loading without an error.
  const screens = ['Errors', 'Problem reports', 'Emails', 'Inbox check', 'Sign-ins & security', 'Who is signed in', 'Storage & files', 'Activity log', 'Accounts', 'Integrations'];
  for (const label of screens) {
    await page.locator('.it-nav').filter({ hasText: starts(label) }).click();
    await page.locator('.it-sheet h1').filter({ hasText: starts(label, '$') }).waitFor();
    await page.waitForFunction(() => !document.querySelector('.it-sheet [aria-busy="true"]'));
    assert.equal(await page.locator('.it-sheet .it-load-error').count(), 0, label + ' must load without an error');
    await page.screenshot({ path: 'test-results/it-console-' + label.toLowerCase().replace(/[^a-z]+/g, '-') + '.png' });
  }
  pass('Each sidebar item opens a screen whose heading is its label');
  await page.locator('.it-nav').filter({ hasText: /^Emails/ }).click(); await page.locator('.it-emails[aria-busy="false"]').waitFor();
  assert.ok(!(await page.locator('.it-sheet').innerText()).includes('@'), 'Emails must show no email address');
  pass('Emails shows no email address');
  // An app error logged the way the crash reporter does, then found with Cmd/Ctrl+K by its ID.
  const message = 'Browser test error ' + Date.now();
  const errorId = await page.evaluate(async text => {
    const sent = await fetch('/api/operations/problem-reports', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind: 'error', source: 'error', message: text, stack: 'Error: ' + text + '\n    at test (it-console-browser.mjs:1:1)', page: 'IT console · test' }) });
    if (!sent.ok) throw new Error('could not log a test error: ' + sent.status);
    const { reports } = await (await fetch('/api/operations/problem-reports', { cache: 'no-store' })).json();
    return reports.find(report => report.description === text)?.id;
  }, message);
  assert.match(errorId || '', /^err-/);
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+K' : 'Control+K');
  await page.getByRole('combobox', { name: /^Search/ }).pressSequentially(errorId.slice(0, 16));
  await page.getByRole('option').first().waitFor();
  await page.keyboard.press('Enter');
  await page.locator('.it-sheet h1').filter({ hasText: /^Errors$/ }).waitFor();
  await page.locator('.it-sheet tr.is-focus').filter({ hasText: errorId }).waitFor();
  pass('Cmd/Ctrl+K, an error ID and Enter open Errors on that error');
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+K' : 'Control+K'); await page.keyboard.type('zz');
  await page.keyboard.press('Escape'); assert.equal(await page.locator('.it-search-pop').count(), 0, 'Escape closes the search');
  pass('Escape closes the search');
  await page.locator('.it-nav').filter({ hasText: /^Inbox check/ }).click(); await page.locator('.it-inbox[aria-busy="false"]').waitFor();
  await page.getByRole('button', { name: 'Check now', exact: true }).click();
  await page.locator('.it-inbox-result').waitFor();
  assert.equal(await page.locator('.it-inbox-result.is-bad').count(), 0, 'Check now must return without an error');
  pass('Inbox check: Check now returns without an error');
  await page.getByRole('button', { name: /^Account menu/ }).click(); await page.getByRole('menuitem', { name: 'Settings' }).click();
  await page.getByRole('heading', { name: 'Settings', exact: true }).waitFor();
  pass('Sidebar navigation and the account menu open their screens');
  await page.setViewportSize({ width: 768, height: 1024 }); await page.getByRole('link', { name: 'System health', exact: true }).click(); await loaded(page);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
  await page.screenshot({ path: 'test-results/it-console-768.png', fullPage: true });
  pass('Tablet width: no horizontal page scroll');
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
  assert.equal(await page.locator('.it-top').evaluate(el => Math.round(el.getBoundingClientRect().height)), 48);
  await page.screenshot({ path: 'test-results/it-console-390.png', fullPage: true });
  await page.getByRole('button', { name: 'Open menu', exact: true }).click(); await page.getByRole('link', { name: /^Errors/ }).waitFor();
  await page.keyboard.press('Escape'); await page.getByRole('link', { name: /^Errors/ }).waitFor({ state: 'hidden' });
  pass('Phone: a 48px top bar with a menu sheet, no horizontal scroll');
  await admin.context.close();

  const staff = await account('cryssa', 'Dashboard'); await named(staff.page, 'Inquiries').first().waitFor();
  assert.equal(await staff.page.locator('.it-app').count(), 0);
  pass('Staff still get the franchising app with Inquiries');
  await staff.context.close();

  assert.deepEqual(errors, []); pass('No client JavaScript errors');
  await writeFile('test-results/it-console-browser.json', JSON.stringify({ at: new Date().toISOString(), checks, errors }, null, 2));
} finally { await browser.close(); }
