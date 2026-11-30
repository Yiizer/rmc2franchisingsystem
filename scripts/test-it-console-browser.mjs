// IT console frame, System health overview and the bridged detail screens (plan 2026-11-29 Tasks 5-6, redesign 2026-11-30 R1). Needs the dev server (npm run dev) and a Chromium-based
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
  // Redesign 2026-11-30 (mockup v5): the franchising frame, six menu items, Settings behind the gear at the sidebar foot.
  const menu = ['System health', 'Problems', 'Email', 'People', 'Storage', 'Activity log'];
  assert.deepEqual(await page.locator('.it-side nav .it-nav > span:not(.it-count)').allInnerTexts(), menu);
  for (const name of ['Inquiries', 'Dashboard', 'Client Directory']) assert.equal(await named(page, name).count(), 0, name + ' must not be in the console');
  assert.equal(await page.locator('.it-side .it-brand img[src="/rmc2-logo.png"]').count(), 1, 'the RMC2 logo');
  assert.equal(await page.locator('.it-top').evaluate(el => Math.round(el.getBoundingClientRect().height)), 56);
  assert.equal(await page.locator('.it-top .it-search').count(), 0, 'no search in the top bar');
  pass('The sidebar has the six menu items, the RMC2 logo and no franchising screens; the top bar is 56px with no search');
  for (const title of ['Services', 'Needs your attention', 'Errors in the last 24 hours', 'Today', 'Recent activity']) await page.getByRole('heading', { name: title, exact: true }).waitFor();
  assert.equal(await page.locator('.it-svc tbody tr').count(), 6); assert.equal(await page.locator('.it-svc tbody tr').first().locator('.it-strip i').count(), 24);
  assert.deepEqual(await page.locator('.it-svc-name b').allInnerTexts(), ['Receiving forms', 'Saving data', 'Storing files', 'Making PDFs', 'Sending emails', 'Phone alerts']);
  for (const say of await page.locator('.it-svc-say').allInnerTexts()) assert.ok(say.length > 0 && say.length <= 70, 'plain sentence: ' + say);
  await page.locator('.it-legend').filter({ hasText: 'no activity (no one using the app)' }).waitFor();
  await page.locator('.it-verdict').filter({ hasText: /^(Everything is working|Waiting for the first check|\d+ problems? · .+)$/ }).waitFor();
  pass('Every overview card renders; six services in plain words with a 24-hour strip each, the legend and the verdict');
  const fits = await page.evaluate(() => { const main = document.querySelector('.it-main'); const box = main.querySelector('.it-services .it-scroll-x'); return { scroll: main.scrollHeight, client: main.clientHeight, wide: box.scrollWidth, room: box.clientWidth }; });
  assert.ok(fits.scroll <= fits.client, `overview must fit one screen at 1440x860 (${fits.scroll} > ${fits.client})`);
  assert.ok(fits.wide <= fits.room, `the services table must fit its card at 1440x860 (${fits.wide} > ${fits.room})`);
  pass('At 1440x860 the overview fits the canvas without scrolling');
  await page.screenshot({ path: 'test-results/it-console-1440.png' });
  await page.getByRole('button', { name: 'Check now', exact: true }).click(); await page.getByText(/^Last checked \d\d:\d\d · updates every minute$/).waitFor();
  await page.getByRole('button', { name: 'Check now', exact: true }).and(page.locator(':not([disabled])')).waitFor();
  pass('Check now runs the full check and reloads the overview');
  const copy = page.getByRole('button', { name: 'Copy details for the developer' }).first();
  if (await copy.count()) {
    await admin.context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: base });
    await copy.click(); await page.getByText('Details copied', { exact: true }).waitFor();
    const copied = await page.evaluate(() => navigator.clipboard.readText());
    assert.match(copied, /^What: .+/m); assert.match(copied, /^App version: .+/m); assert.ok(!copied.includes('@'), 'no address in the copied details');
    pass('Copy details for the developer copies a plain-text block and says so');
  } else { await page.getByText('Nothing needs your attention.', { exact: true }).waitFor(); pass('Needs your attention says when nothing needs attention'); }
  // Bridge until R2: each menu item holds the earlier screens as views; every old #it/<screen> address still opens inside it.
  const views = { Problems: ['Found by the app', 'Reported by staff'], Email: ['Sent emails', 'Receiving forms'], People: ['Sign-in problems', 'Signed in now', 'Reset a password'], Storage: [], 'Activity log': [] };
  for (const [item, list] of Object.entries(views)) {
    await page.locator('.it-nav').filter({ hasText: starts(item) }).click();
    await page.locator('.it-crumb').filter({ hasText: starts(item, '$') }).waitFor();
    assert.equal(await page.locator('.it-nav.is-on').filter({ hasText: starts(item) }).count(), 1, item + ' is the current item');
    for (const view of list.length ? list : [null]) {
      if (view) { await page.locator('.it-views a').filter({ hasText: starts(view, '$') }).click(); await page.locator('.it-views a[aria-current="page"]').filter({ hasText: starts(view, '$') }).waitFor(); }
      await page.locator('.it-panel h1').first().waitFor();
      await page.waitForFunction(() => !document.querySelector('.it-main [aria-busy="true"]'));
      assert.equal(await page.locator('.it-main .it-load-error').count(), 0, (view || item) + ' must load without an error');
      await page.screenshot({ path: 'test-results/it-console-' + (view || item).toLowerCase().replace(/[^a-z]+/g, '-') + '.png' });
    }
  }
  pass('Each menu item opens in the new frame, and each of its views loads without an error');
  for (const [hash, item] of [['#it/reports', 'Problems'], ['#problem-reports', 'Problems'], ['#it/inbox', 'Email'], ['#it/accounts', 'People'], ['#it/integrations', 'Settings']]) {
    await page.evaluate(h => { window.location.hash = h; }, hash);
    await page.locator('.it-crumb').filter({ hasText: starts(item, '$') }).waitFor();
  }
  pass('Old addresses (#it/reports, #problem-reports, #it/inbox, #it/accounts, #it/integrations) land in their new menu item');
  await page.locator('.it-nav').filter({ hasText: /^Email/ }).click(); await page.locator('.it-emails[aria-busy="false"]').waitFor();
  assert.ok(!(await page.locator('.it-main').innerText()).includes('@'), 'Email shows no email address');
  pass('Email shows no email address');
  // An app error logged the way the crash reporter does, then found with Cmd/Ctrl+K (the search sits on Problems now).
  const message = 'Browser test error ' + Date.now();
  const errorId = await page.evaluate(async text => {
    const sent = await fetch('/api/operations/problem-reports', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind: 'error', source: 'error', message: text, stack: 'Error: ' + text + '\n    at test (it-console-browser.mjs:1:1)', page: 'IT console · test' }) });
    if (!sent.ok) throw new Error('could not log a test error: ' + sent.status);
    const { reports } = await (await fetch('/api/operations/problem-reports', { cache: 'no-store' })).json();
    return reports.find(report => report.description === text)?.id;
  }, message);
  assert.match(errorId || '', /^err-/);
  await page.locator('.it-nav').filter({ hasText: /^Problems/ }).click(); await page.locator('.it-crumb').filter({ hasText: /^Problems$/ }).waitFor();
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+K' : 'Control+K');
  await page.getByRole('combobox', { name: /^Search/ }).pressSequentially(errorId.slice(0, 16));
  await page.getByRole('option').first().waitFor();
  await page.keyboard.press('Enter');
  await page.locator('.it-panel h1').filter({ hasText: /^Errors$/ }).waitFor();
  await page.locator('.it-main tr.is-focus').filter({ hasText: errorId }).waitFor();
  pass('On Problems, Cmd/Ctrl+K, an error ID and Enter open that error');
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+K' : 'Control+K'); await page.keyboard.type('zz');
  await page.keyboard.press('Escape'); assert.equal(await page.locator('.it-search-pop').count(), 0, 'Escape closes the search');
  pass('Escape closes the search');
  await page.locator('.it-nav').filter({ hasText: /^Email/ }).click(); await page.locator('.it-views a').filter({ hasText: /^Receiving forms$/ }).click();
  await page.locator('.it-inbox[aria-busy="false"]').waitFor();
  await page.locator('.it-panel').getByRole('button', { name: 'Check now', exact: true }).click();
  await page.locator('.it-inbox-result').waitFor();
  assert.equal(await page.locator('.it-inbox-result.is-bad').count(), 0, 'Check now must return without an error');
  pass('Receiving forms: Check now returns without an error');
  await page.locator('.it-account').click();
  await page.getByRole('heading', { name: 'Settings', exact: true }).waitFor();
  await page.locator('.it-views a').filter({ hasText: /^Email connection$/ }).waitFor();
  await page.getByRole('button', { name: 'Sign out', exact: true }).waitFor();
  pass('The gear at the sidebar foot opens Settings, with Email connection and Sign out');
  await page.setViewportSize({ width: 768, height: 1024 }); await page.locator('.it-nav').filter({ hasText: /^System health/ }).click(); await loaded(page);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
  await page.screenshot({ path: 'test-results/it-console-768.png', fullPage: true });
  pass('Tablet width: no horizontal page scroll');
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
  assert.equal(await page.locator('.it-top').evaluate(el => Math.round(el.getBoundingClientRect().height)), 56);
  await page.screenshot({ path: 'test-results/it-console-390.png', fullPage: true });
  await page.getByRole('button', { name: 'Open menu', exact: true }).click(); await page.getByRole('link', { name: /^Problems/ }).waitFor();
  await page.keyboard.press('Escape'); await page.getByRole('link', { name: /^Problems/ }).waitFor({ state: 'hidden' });
  pass('Phone: the menu button opens the sidebar as a sheet, Escape closes it, no horizontal scroll');
  await admin.context.close();

  const staff = await account('cryssa', 'Dashboard'); await named(staff.page, 'Inquiries').first().waitFor();
  assert.equal(await staff.page.locator('.it-app').count(), 0);
  pass('Staff still get the franchising app with Inquiries');
  await staff.context.close();

  assert.deepEqual(errors, []); pass('No client JavaScript errors');
  await writeFile('test-results/it-console-browser.json', JSON.stringify({ at: new Date().toISOString(), checks, errors }, null, 2));
} finally { await browser.close(); }
