// Browser check (Brave) for the Monitoring employee view: plain wording, tiles with "?" help, phone width, PDF columns (PO 2026-12-13).
// Start the isolated QA server on 5194, then run the check:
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
  assert.deepEqual(errors, []);
} finally { await browser.close(); }
