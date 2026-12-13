// Browser check (Brave) for the Monitoring employee view: plain wording, tiles with "?" help, phone width, PDF columns (PO 2026-12-13).
// Start the isolated QA server on 5194, then run the check (delete test-results/employee-view/qa-data first: login rate limit):
//   RMC2_DATA_DIR=test-results/employee-view/qa-data RMC2_SEED_DEMO=1 RMC2_STAFF_IMPORT=on npx next dev --hostname 127.0.0.1 --port 5194
//   RMC2_BROWSER_EXECUTABLE="/Applications/Brave Browser.app/Contents/MacOS/Brave Browser" \
//   RMC2_DATA_DIR=test-results/employee-view/qa-data RMC2_TEST_URL=http://127.0.0.1:5194 node scripts/test-employee-view-browser.mjs
// Seeds [TEST] proposals through the API (released by the Head), then moves zeo's into the previous month in SQLite.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { inflateSync } from 'node:zlib';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import ExcelJS from 'exceljs';
import { chromium } from 'playwright-core';

const base = process.env.RMC2_TEST_URL || 'http://127.0.0.1:5194';
if (!/^http:\/\/(127\.0\.0\.1|localhost):(5190|5194|5195)$/.test(base)) {
  throw new Error('Use an isolated localhost QA instance on port 5190, 5194 or 5195.');
}
const executablePath = process.env.RMC2_BROWSER_EXECUTABLE || '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser';
const data = path.resolve(process.env.RMC2_DATA_DIR || 'test-results/employee-view/qa-data');
const rel = path.relative(path.resolve('test-results'), data);
if (rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('RMC2_DATA_DIR must be inside test-results/ (this script rewrites inquiry data): ' + data);
const out = path.resolve('test-results/employee-view');
mkdirSync(out, { recursive: true });
const pass = msg => console.log('PASS ' + msg);
const errors = [];
const sessions = {};

async function call(user, route, body, expected = 200) {
  const response = await fetch(base + '/api/operations/' + route, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { ...(sessions[user] ? { Cookie: sessions[user] } : {}), ...(body instanceof FormData || body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    body: body === undefined ? undefined : body instanceof FormData ? body : JSON.stringify(body),
  });
  if (route === 'login' && response.ok) sessions[user] = response.headers.get('set-cookie').split(';')[0];
  const value = (response.headers.get('content-type') || '').includes('json') ? await response.json() : Buffer.from(await response.arrayBuffer());
  assert.equal(response.status, expected, route + ': ' + (Buffer.isBuffer(value) ? '' : JSON.stringify(value)));
  return value;
}
const act = async (user, record, name, extra = {}) => (await call(user, 'inquiries/' + record.id + '/' + name, { revision: record.revision, ...extra })).inquiry;
const logins = { cryssa: 'cryssa@rmc2.local', zeo: 'zeo@rmc2.local', emerson: 'emerson@rmc2.local' };
for (const [id, email] of Object.entries(logins)) await call(id, 'login', { email, password: 'Rmc2Local!2026' });
const sample = await call('cryssa', 'sample-form');
const tabs = {};

async function released(user, label) {
  const book = new ExcelJS.Workbook(); await book.xlsx.load(sample);
  const company = '[TEST] Employee view ' + label + ' ' + randomUUID();
  for (const cell of ['B10', 'D14', 'B21']) book.worksheets[0].getCell(cell).value = company;
  const form = new FormData();
  form.append('file', new File([await book.xlsx.writeBuffer()], 'employee-view.xlsx'));
  form.append('sender', label + '.agent@example.com'); form.append('ownerId', 'soa');
  let record = (await call('cryssa', 'intake', form, 201)).inquiry;
  if (!db.prepare('SELECT 1 FROM inquiries WHERE id=?').get(record.id)) throw new Error('QA server is not using ' + data + ' (start it with RMC2_DATA_DIR set)');
  await call(user, 'inquiries/' + record.id + '/activity', { tab: tabs[user] ??= randomUUID(), action: 'start' });
  record = (await call(user, 'inquiries/' + record.id + '/save', { revision: record.revision, fields: { ...record.fields, employeeAges: '25–58', dependents: '0', payment: 'Annual' }, templateId: 'd024', notes: '', email: record.email, emailOverrides: [] })).inquiry;
  record = await act(user, record, 'generate'); record = await act(user, record, 'submit');
  return act('emerson', record, 'decision', { version: 1, action: 'approve', note: '', flags: [] });
}
const db = new DatabaseSync(path.join(data, 'rmc2.sqlite')); db.exec('PRAGMA busy_timeout=5000');
const edit = (id, change) => { const rec = JSON.parse(db.prepare('SELECT data FROM inquiries WHERE id=?').get(id).data); change(rec); db.prepare('UPDATE inquiries SET data=? WHERE id=?').run(JSON.stringify(rec), id); };
const shiftDates = (value, ms) => typeof value === 'string' && /^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(value) ? new Date(Date.parse(value) - ms).toISOString()
  : Array.isArray(value) ? value.map(v => shiftDates(v, ms)) : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, shiftDates(v, ms)])) : value;

await released('cryssa', 'cryssa-a'); await released('cryssa', 'cryssa-b');
const old = await released('zeo', 'zeo-a');
edit(old.id, rec => { Object.assign(rec, shiftDates(rec, 35 * 86400000)); });
pass('Seeded released [TEST] proposals for cryssa (this month) and zeo (moved to the previous month)');

const browser = await chromium.launch({ executablePath, headless: true });
try {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
  await ctx.request.post(base + '/api/operations/login', { data: { email: logins.emerson, password: 'Rmc2Local!2026' } });
  const page = await ctx.newPage(); page.setDefaultTimeout(20000);
  page.on('pageerror', e => errors.push('pageerror: ' + e.message));
  await page.goto(base + '/');
  await page.locator('.ops-shell-sidebar').getByRole('button', { name: 'Monitoring', exact: true }).click();
  await page.getByRole('heading', { name: 'Time per employee', level: 2 }).first().waitFor().catch(() => {});
  const headers = await page.locator('.pd-timing thead').first().textContent();
  assert.match(headers, /Avg to prepare/); assert.match(headers, /Avg total time/);
  assert.ok(!/Avg to create|Avg handling/.test(headers), 'old headers gone: ' + headers);
  pass('Time per employee headers read Avg to prepare / Avg total time');
  const tableText = await page.locator('.pd-timing').first().textContent();
  assert.ok(!/<1m|\d[dhm]\b/.test(tableText.replace(/\d{4}/g, '')), 'no single-letter units in the table: ' + tableText);

  await page.locator('.pd-timing').first().getByRole('button', { name: /^Cryssa|cryssa/i }).first().click();
  const dialog = page.locator('.pd-dialog');
  await dialog.locator('.pd-tl-events li').first().waitFor().catch(async e => { throw new Error(e.message.split('\n')[0] + ' :: ' + (await dialog.textContent()).slice(0, 400)); });
  const text = await dialog.textContent();
  for (const bad of ['+<1m', '<1m', 'time to create', 'handling ']) assert.ok(!text.includes(bad), 'page text must not contain ' + bad + '\n' + text);
  assert.ok(text.includes('Avg time to prepare') && text.includes('Avg total time (start to sent)'), 'tile labels: ' + text.slice(0, 600));
  const rows = dialog.locator('.pd-tl-events li');
  assert.ok(await rows.count() > 2, 'timeline rows');
  const gap = /(Under a minute|\d+ (min|hr|days?)( \d+ (min|hr))?) later/;
  let submitted = 0, sent = 0;
  for (const li of await rows.all()) {
    const t = await li.textContent(), idx = await li.evaluate(el => [...el.parentElement.children].indexOf(el));
    if (idx > 0) assert.match(t, gap, 'step gap: ' + t);
    if (/Submitted for approval/.test(t)) { submitted++; assert.match(t, /to prepare/, 'submitted row: ' + t); }
    if (/Proposal sent/.test(t)) { sent++; assert.match(t, /from start to sent/, 'sent row: ' + t); }
  }
  assert.ok(submitted && sent, 'saw submitted and sent rows');
  pass('Timeline rows use plain gaps, "to prepare" and "from start to sent"');

  const help = dialog.getByRole('button', { name: 'What is Avg time to prepare?' });
  await help.focus(); await page.keyboard.press('Enter');
  assert.equal((await dialog.getByRole('note').innerText()).trim(), 'From starting the inquiry to submitting it for approval.');
  assert.equal(await help.getAttribute('aria-expanded'), 'true');
  const noteId = await dialog.getByRole('note').getAttribute('id');
  assert.ok(noteId && await help.getAttribute('aria-controls') === noteId, 'the "?" button points at its note');
  assert.equal(await dialog.getByRole('note').evaluate(el => el.parentElement.tagName), 'DD', 'the note sits inside the <dd>');
  await page.keyboard.press('Space');
  assert.equal(await dialog.getByRole('note').count(), 0);
  await dialog.getByRole('button', { name: 'What is Avg total time (start to sent)?' }).focus(); await page.keyboard.press('Enter');
  assert.equal((await dialog.getByRole('note').innerText()).trim(), 'From starting the inquiry to the proposal being released.');
  pass('The "?" help opens from the keyboard with an accessible name');
  await page.screenshot({ path: path.join(out, 'employee-view-desktop.png') });

  // Phone width: no horizontal scroll, with and without the dialog.
  await page.setViewportSize({ width: 390, height: 800 });
  // Scoped to the employee view: the dialog and everything inside it stays within the dialog and the screen.
  const o = await page.evaluate(() => { const d = document.querySelector('.pd-dialog'), r = d.getBoundingClientRect();
    return { right: Math.round(r.right), vw: innerWidth, dlg: d.scrollWidth - d.clientWidth, scroll: (() => { const s = d.querySelector('.pd-scroll'); return s.scrollWidth - s.clientWidth; })(),
      wide: [...d.querySelectorAll('*')].filter(e => e.getBoundingClientRect().right > r.right + 1).slice(0, 6).map(e => e.tagName + '.' + e.className) }; });
  assert.ok(o.right <= o.vw && o.dlg <= 0 && o.scroll <= 0 && !o.wide.length, 'no horizontal scroll in the employee view at 390px: ' + JSON.stringify(o));
  await page.screenshot({ path: path.join(out, 'employee-view-phone.png') });
  const nameWidth = scope => page.evaluate(sel => Math.round(document.querySelector(sel + ' .pd-timing tbody tr th').getBoundingClientRect().width), scope);
  // The all-employees list inside the dialog (the "All employees" back button), then the card behind it.
  await dialog.getByRole('button', { name: 'All employees' }).click();
  await dialog.locator('.pd-timing tbody tr th').first().waitFor();
  const dlgW = await nameWidth('.pd-dialog');
  assert.ok(dlgW >= 80, 'Employee cell is readable in the dialog at 390px: ' + dlgW);
  await dialog.getByRole('button', { name: 'Close' }).click();
  const cardW = await nameWidth('.pd-scroll:not(.pd-detail)');
  assert.ok(cardW >= 80, 'Employee cell is readable in the card at 390px: ' + cardW);
  const clipped = scope => page.evaluate(sel => [...document.querySelectorAll(sel + ' .pd-timing tbody td')].filter(c => c.scrollWidth > c.clientWidth).map(c => c.textContent), scope);
  assert.deepEqual(await clipped('.pd-dialog'), [], 'no duration cell spills out of the dialog list at 390px');
  assert.deepEqual(await clipped('.pd-scroll:not(.pd-detail)'), [], 'no duration cell spills out of the card at 390px');
  console.log('name cell widths at 390px: card ' + cardW + ', dialog ' + dlgW);
  pass('No horizontal scroll in the employee view at 390px');

  // PDF: the two columns are not cut.
  await page.setViewportSize({ width: 1440, height: 900 });
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: /PDF/ }).first().click()]);
  const file = path.join(out, 'monitoring.pdf'); await download.saveAs(file);
  const raw = readFileSync(file), shown = [];
  for (let at = raw.indexOf('stream'); at >= 0; at = raw.indexOf('stream', at + 6)) {
    const start = raw[at + 6] === 13 ? at + 8 : at + 7, end = raw.indexOf('endstream', start);
    if (end < 0) break;
    let body; try { body = inflateSync(raw.subarray(start, end)).toString('latin1'); } catch { continue; }
    for (const m of body.matchAll(/<([0-9A-Fa-f]+)>\s*Tj|\(((?:\\.|[^\\)])*)\)\s*Tj/g)) shown.push(m[1] ? Buffer.from(m[1], 'hex').toString('latin1') : m[2]);
  }
  assert.ok(shown.includes('Avg to prepare') && shown.includes('Avg total time'), 'PDF column labels are whole: ' + shown.slice(0, 60).join(' | '));
  assert.ok(!shown.some(t => t.includes('\x85') || t.includes('…')), 'no truncated (…) text in the PDF');
  pass('PDF columns are not truncated');

  // Employee view's own period controls (PO 2026-12-13): independent of the dashboard behind it.
  await page.reload();
  await page.locator('.ops-shell-sidebar').getByRole('button', { name: 'Monitoring', exact: true }).click();
  const heading = page.locator('.pd-title p b'), ranges = page.locator('.pd-actions').getByRole('group', { name: 'Range' });
  await ranges.getByRole('button', { name: 'Monthly' }).click();
  await page.locator('.pd-actions').getByRole('button', { name: 'Previous month' }).click();
  await page.waitForFunction(() => /Monthly · /.test(document.querySelector('.pd-title p b')?.textContent || '') && !/Loading/.test(document.querySelector('.pd-title')?.textContent || ''));
  const before = (await heading.textContent()).trim(), beforeUrl = new URL(page.url()).searchParams.get('period');
  assert.ok(beforeUrl, 'dashboard URL carries the past period: ' + page.url());
  const view = page.locator('.pd-dialog'), viewHead = view.locator('.pd-detail-title p'), viewRanges = view.getByRole('group', { name: 'Range' });
  const openPerson = async name => { await page.locator('.pd-timing').first().getByRole('button', { name }).first().click(); await view.locator('.pd-detail-title').waitFor(); };
  const settled = async () => { await view.locator('.pd-detail[aria-busy="false"]').waitFor(); };
  await openPerson(/zeo/i); await settled();
  const monthLabel = before.replace(/^Monthly · /, '');
  assert.equal((await viewHead.textContent()).trim(), 'Month · ' + monthLabel, 'view opens on the dashboard month');
  assert.deepEqual(await viewRanges.getByRole('button').allTextContents(), ['Today', 'Week', 'Month', 'Year']);
  assert.equal(await viewRanges.getByRole('button', { name: 'Month' }).getAttribute('aria-pressed'), 'true');
  assert.ok(await view.getByRole('button', { name: 'Back to current' }).count(), 'Back to current is offered on a past month');
  pass('Employee view opens on the dashboard\'s past month with Today/Week/Month/Year and Back to current');

  await viewRanges.getByRole('button', { name: 'Week' }).click();
  await settled();
  const weekText = (await viewHead.textContent()).trim();
  assert.match(weekText, /^Week · /); assert.notEqual(weekText, 'Month · ' + monthLabel);
  assert.equal(await view.getByRole('button', { name: 'Back to current' }).count(), 0, 'Week jumps to the current week');
  await view.getByRole('button', { name: 'Previous week' }).click(); await settled();
  const prevWeek = (await viewHead.textContent()).trim();
  assert.match(prevWeek, /^Week · /); assert.notEqual(prevWeek, weekText);
  await view.locator('.pd-period-label').click();
  const day = await view.locator('.pd-jump input[type=date]').inputValue();
  const target = new Date(Date.parse(day + 'T00:00:00Z') - 21 * 86400000).toISOString().slice(0, 10);
  await view.locator('.pd-jump input[type=date]').fill(target);
  await view.getByRole('button', { name: 'Go', exact: true }).click(); await settled();
  const jumped = (await viewHead.textContent()).trim();
  assert.notEqual(jumped, prevWeek);
  await view.getByRole('button', { name: 'Back to current' }).click(); await settled();
  assert.equal((await viewHead.textContent()).trim(), weekText, 'Back to current returns to this week');
  pass('Week / previous / Jump to / Back to current work inside the view');

  // Only the latest selection's answer is shown, even if an older request answers last.
  // zeo worked on 3 proposals in the previous month (so in Year) and on none today: the two answers differ in the tiles and the list.
  await viewRanges.getByRole('button', { name: 'Today' }).click(); await settled();
  const empty = /did not work on any proposal in this period/, listCount = view.locator('.pd-detail-h');
  await view.getByText(empty).waitFor();
  let release; const gate = new Promise(r => { release = r; });
  const yearRoute = /monitoring\/proposals\/employee\?.*range=year/;
  await page.route(yearRoute, async route => { const response = await route.fetch(); await gate;  await route.fulfill({ status: response.status(), contentType: 'application/json', body: await response.text() }); });
  await viewRanges.getByRole('button', { name: 'Year' }).click();
  const todayAnswer = page.waitForResponse(r => /employee\?.*range=day/.test(r.url()));
  await viewRanges.getByRole('button', { name: 'Today' }).click(); await todayAnswer; await page.waitForTimeout(300); await settled();
  await view.getByText(empty).waitFor();
  assert.match((await viewHead.textContent()).trim(), /^Today · /);
  release(); await page.waitForTimeout(1000);
  assert.match((await viewHead.textContent()).trim(), /^Today · /, 'late year answer is ignored');
  assert.equal(await viewRanges.getByRole('button', { name: 'Today' }).getAttribute('aria-pressed'), 'true');
  assert.match(await listCount.textContent(), /\(0\)/, 'the late Year answer must not fill the list: ' + await listCount.textContent());
  assert.ok(await view.getByText(empty).count(), 'Today answer still shown');
  assert.equal((await view.locator('.pd-detail-kpis dd').first().textContent()).trim(), '0', 'tiles still match the Today answer');
  await page.unroute(yearRoute);
  await viewRanges.getByRole('button', { name: 'Year' }).click(); await settled();
  assert.match(await listCount.textContent(), /\([1-9]/, 'Year alone does show zeo proposals (the late answer would have differed)');
  pass('A slower earlier request never replaces the latest selection');

  await view.getByRole('button', { name: 'Close' }).click();
  assert.equal((await heading.textContent()).trim(), before, 'dashboard header unchanged');
  assert.equal(new URL(page.url()).searchParams.get('period'), beforeUrl, 'dashboard URL unchanged');
  await openPerson(/zeo/i); await settled(); // only zeo worked in the previous month
  assert.equal((await viewHead.textContent()).trim(), 'Month · ' + monthLabel, 'reopening resets to the dashboard period');
  await view.getByRole('button', { name: 'Close' }).click();
  pass('Dashboard unchanged after closing; reopening resets to its period');

  await page.setViewportSize({ width: 1280, height: 900 });
  await openPerson(/zeo/i); await settled();
  const inset = await page.evaluate(() => { const d = document.querySelector('.pd-dialog').getBoundingClientRect(), c = document.querySelector('.pd-detail-controls'), r = c.firstElementChild.getBoundingClientRect(); return { left: Math.round(r.left - d.left), pad: parseFloat(getComputedStyle(c).paddingLeft) }; });
  assert.ok(inset.pad >= 12 && inset.left >= 12, 'controls are inset from the dialog edge at 1280px: ' + JSON.stringify(inset));
  await view.locator('.pd-period-label').click();
  await page.waitForTimeout(400);
  const jp = await page.evaluate(() => { const j = document.querySelector('.pd-dialog .pd-jump').getBoundingClientRect(), l = document.querySelector('.pd-dialog .pd-jump-wrap').getBoundingClientRect(), d = document.querySelector('.pd-dialog').getBoundingClientRect(); return { dx: Math.round(j.left - l.left), inDlg: j.left >= d.left && j.right <= d.right }; });
  assert.ok(Math.abs(jp.dx) <= 2 && jp.inDlg, 'Jump to panel anchors under the period label: ' + JSON.stringify(jp));
  await page.keyboard.press('Escape');
  // A period with nothing in it makes a short dialog: the Month Jump to panel (with Go) must not be clipped.
  await viewRanges.getByRole('button', { name: 'Month' }).click(); await settled();
  await viewRanges.getByRole('button', { name: 'Today' }).click(); await settled();
  await viewRanges.getByRole('button', { name: 'Month' }).click(); await settled();
  await view.getByText(/did not work on any proposal in this period/).waitFor();
  await view.locator('.pd-period-label').click();
  await page.waitForTimeout(400);
  const go = await view.getByRole('button', { name: 'Go', exact: true }).evaluate(el => {
    const r = el.getBoundingClientRect(), d = el.closest('dialog').getBoundingClientRect(), mid = document.elementFromPoint(r.left + r.width / 2, r.bottom - 2);
    return { inViewport: r.top >= 0 && r.bottom <= innerHeight, inDialog: r.bottom <= d.bottom, hit: el.contains(mid) };
  });
  assert.ok(go.inViewport && go.hit, 'Jump to (Month) Go button is fully visible in a short dialog: ' + JSON.stringify(go));
  await page.keyboard.press('Escape'); await view.getByRole('button', { name: 'Close' }).click();
  pass('Controls row is inset at 1280px and the Jump panel anchors');

  await page.setViewportSize({ width: 390, height: 800 });
  await openPerson(/zeo/i); await settled();
  await view.locator('.pd-period-label').click();
  const phone = await page.evaluate(() => ({ doc: document.documentElement.scrollWidth, dlg: (d => d.scrollWidth - d.clientWidth)(document.querySelector('.pd-dialog')) }));
  assert.ok(phone.doc <= 390 && phone.dlg <= 0, 'no horizontal scroll with the controls at 390px: ' + JSON.stringify(phone));
  await page.screenshot({ path: path.join(out, 'employee-view-controls-phone.png') });
  pass('Controls fit at 390px');
  assert.deepEqual(errors, []);
} finally { await browser.close(); }
