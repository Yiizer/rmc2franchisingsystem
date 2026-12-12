// IT console frame, System health overview and the bridged detail screens (plan 2026-11-29 Tasks 5-6, redesign 2026-11-30 R1 and R2). Needs the dev server (npm run dev) and a Chromium-based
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
  assert.deepEqual(await page.locator('.it-card-link').evaluateAll(links => links.map(a => a.getAttribute('href'))), ['#it/problems', '#it/activity'], 'card links are real links');
  assert.deepEqual(await page.locator('.it-svc-name b').allInnerTexts(), ['Receiving forms', 'Saving data', 'Storing files', 'Making PDFs', 'Sending emails', 'Phone alerts']);
  for (const say of await page.locator('.it-svc-say').allInnerTexts()) assert.ok(say.length > 0 && say.length <= 70, 'plain sentence: ' + say);
  await page.locator('.it-legend').filter({ hasText: 'no activity (no one using the app)' }).waitFor();
  await page.locator('.it-verdict').filter({ hasText: /^(Everything is working|Waiting for the first check|\d+ problems? · .+|1 thing needs your attention|\d+ things need your attention)$/ }).waitFor();
  if (await page.locator('.it-attn .it-item').count()) assert.ok(!/^Everything is working$/.test(await page.locator('.it-verdict').innerText()), 'never green next to an attention item');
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
  // R2: every menu item is one screen with one heading; tabs and chips are addresses, so old #it/<screen> links still land.
  const screensByItem = { Problems: 'Problems', Email: 'Email', People: 'People', Storage: 'Storage', 'Activity log': 'Activity log' };
  for (const [item, heading] of Object.entries(screensByItem)) {
    await page.locator('.it-nav').filter({ hasText: starts(item) }).click();
    await page.locator('.it-crumb').filter({ hasText: starts(item, '$') }).waitFor();
    await page.locator('.it-main h1').filter({ hasText: starts(heading, '$') }).waitFor();
    await page.waitForFunction(() => !document.querySelector('.it-main [aria-busy="true"]'));
    assert.equal(await page.locator('.it-main h1:visible').count(), 1, item + ' has one heading');
    assert.equal(await page.locator('.it-main .it-load-error').count(), 0, item + ' must load without an error');
    await page.screenshot({ path: 'test-results/it-console-' + item.toLowerCase().replace(/[^a-z]+/g, '-') + '.png' });
  }
  pass('Each menu item opens one screen with one heading, and loads without an error');
  for (const chip of ['Found by the app', 'Reported by staff', 'All']) {
    await page.locator('.it-nav').filter({ hasText: /^Problems/ }).click();
    await page.locator('.it-chips a').filter({ hasText: starts(chip) }).click();
    await page.locator('.it-chips a[aria-current="true"]').filter({ hasText: starts(chip) }).waitFor();
  }
  for (const tab of ['Sign-in problems', 'Signed in now', 'Reset a password']) {
    await page.locator('.it-nav').filter({ hasText: /^People/ }).click();
    await page.locator('.it-tabs a').filter({ hasText: starts(tab, '$') }).click();
    await page.locator('.it-tabs a[aria-current="page"]').filter({ hasText: starts(tab, '$') }).waitFor();
    await page.waitForFunction(() => !document.querySelector('.it-main [aria-busy="true"]'));
  }
  await page.getByText('The Head is told about every password reset.', { exact: true }).waitFor();
  pass('Problems filter chips and People tabs open their own addresses; Reset a password says the Head is told');
  for (const [hash, item, mark] of [['#it/errors', 'Problems', 'Found by the app'], ['#it/reports', 'Problems', 'Reported by staff'], ['#problem-reports', 'Problems', 'Reported by staff'],
    ['#it/inbox', 'Email', null], ['#it/sessions', 'People', 'Signed in now'], ['#it/accounts', 'People', 'Reset a password'], ['#it/integrations', 'Settings', null]]) {
    await page.evaluate(h => { window.location.hash = h; }, hash);
    await page.locator('.it-crumb').filter({ hasText: starts(item, '$') }).waitFor();
    if (mark) await page.locator('.it-chips a[aria-current="true"], .it-tabs a[aria-current="page"]').filter({ hasText: starts(mark) }).waitFor();
  }
  await page.getByRole('heading', { name: 'Email connection', exact: true }).waitFor();
  pass('Old addresses (#it/errors, #it/reports, #problem-reports, #it/inbox, #it/sessions, #it/accounts, #it/integrations) land on the matching screen and tab');
  await page.locator('.it-nav').filter({ hasText: /^Email/ }).click(); await page.locator('.it-email[aria-busy="false"]').waitFor();
  await page.getByText('Receiving forms', { exact: true }).waitFor(); await page.getByText('Sending emails', { exact: true }).waitFor();
  assert.equal(await page.locator('#it-inbox .it-strip i').count(), 24, 'inbox checks per hour');
  assert.ok(!(await page.locator('.it-main').innerText()).includes('@'), 'Email shows no email address');
  pass('Email: the two status lines, the list without addresses, and the 24-hour inbox strip');
  // An app error logged the way the crash reporter does, then found with Cmd/Ctrl+K (the search sits on Problems).
  // Letters only: the app masks long digit runs in stored error text (they could be phone or account numbers), so a Date.now() marker would not match.
  const message = 'Browser test error ' + Math.random().toString(36).replace(/[^a-z]/g, '').slice(0, 10);
  const errorId = await page.evaluate(async text => {
    const sent = await fetch('/api/operations/problem-reports', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind: 'error', source: 'error', message: text, stack: 'Error: ' + text + '\n    at test (it-console-browser.mjs:1:1)', page: 'IT console · test?q=secret#x' }) });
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
  await page.locator('.it-chips a[aria-current="true"]').filter({ hasText: /^Found by the app/ }).waitFor();
  await page.locator('.it-main tr.is-focus').filter({ hasText: message }).waitFor();
  await page.locator('.it-main tr.it-detail').getByText(errorId, { exact: true }).waitFor();
  pass('On Problems, Cmd/Ctrl+K, an error ID and Enter open that error with its details');
  if (await page.locator('.it-main tr.it-detail .it-copy').count()) {
    await admin.context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: base });
    await page.locator('.it-main tr.it-detail .it-copy').click(); await page.getByText('Details copied', { exact: true }).waitFor();
    const copied = await page.evaluate(() => navigator.clipboard.readText());
    assert.match(copied, /^Page: IT console · test$/m, 'the page loses its query string and fragment'); assert.ok(!copied.includes('secret'));
    pass('Problems: Copy details for the developer copies a cleaned block');
  }
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+K' : 'Control+K'); await page.keyboard.type('zz');
  await page.keyboard.press('Escape'); assert.equal(await page.locator('.it-search-pop').count(), 0, 'Escape closes the search');
  pass('Escape closes the search');
  await page.locator('.it-nav').filter({ hasText: /^Email/ }).click(); await page.locator('.it-email[aria-busy="false"]').waitFor();
  await page.locator('.it-status-line').getByRole('button', { name: 'Check now', exact: true }).click();
  await page.locator('.it-email[aria-busy="false"] .it-status-line button:not([disabled])').first().waitFor();
  pass('Receiving forms: Check now runs the inbox check and returns');
  await page.locator('.it-account').click();
  await page.locator('.it-main h1').filter({ hasText: /^Settings$/ }).waitFor();
  await page.getByRole('heading', { name: 'Email connection', exact: true }).waitFor();
  await page.getByRole('button', { name: 'Sign out', exact: true }).waitFor();
  pass('The gear at the sidebar foot opens Settings: your account, Email connection and Sign out');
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
