// Browser + HTTP API check (Brave) for PO 2026-12-14: Supervisors see Monitoring totals without "Time per employee",
// while the Head keeps the full Monitoring dashboard, employee drill-down, and PDF timing table.
// Start the isolated QA server on 5194 first:
//   rm -rf test-results/monitoring-sup/qa-data
//   RMC2_DATA_DIR=$PWD/test-results/monitoring-sup/qa-data RMC2_SEED_DEMO=1 RMC2_STAFF_IMPORT=on \
//     node node_modules/next/dist/bin/next dev -p 5194 -H 127.0.0.1
// Then run:
//   RMC2_TEST_URL=http://127.0.0.1:5194 node scripts/test-monitoring-supervisor-browser.mjs
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { inflateSync } from 'node:zlib';
import path from 'node:path';
import ExcelJS from 'exceljs';
import { chromium } from 'playwright-core';

const base = process.env.RMC2_TEST_URL || 'http://127.0.0.1:5194';
if (!/^http:\/\/(127\.0\.0\.1|localhost):(5190|5194|5195)$/.test(base)) {
  throw new Error('Use an isolated localhost QA instance on port 5190, 5194 or 5195.');
}
const executablePath = process.env.RMC2_BROWSER_EXECUTABLE || '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser';
const out = path.resolve('test-results/monitoring-sup');
mkdirSync(out, { recursive: true });
const checks = [];
const pass = msg => { checks.push(msg); console.log('PASS ' + msg); };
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

function pdfText(filePath) {
  const raw = readFileSync(filePath), shown = [];
  for (let at = raw.indexOf('stream'); at >= 0; at = raw.indexOf('stream', at + 6)) {
    const start = raw[at + 6] === 13 ? at + 8 : at + 7, end = raw.indexOf('endstream', start);
    if (end < 0) break;
    let body; try { body = inflateSync(raw.subarray(start, end)).toString('latin1'); } catch { continue; }
    for (const m of body.matchAll(/<([0-9A-Fa-f]+)>\s*Tj|\(((?:\\.|[^\\)])*)\)\s*Tj/g)) {
      shown.push(m[1] ? Buffer.from(m[1], 'hex').toString('latin1') : m[2]);
    }
  }
  return shown;
}

const act = async (user, record, name, extra = {}) => (await call(user, 'inquiries/' + record.id + '/' + name, { revision: record.revision, ...extra })).inquiry;
const logins = { cryssa: 'cryssa@rmc2.local', zeo: 'zeo@rmc2.local', emerson: 'emerson@rmc2.local' };
for (const [id, email] of Object.entries(logins)) await call(id, 'login', { email, password: 'Rmc2Local!2026' });

// Seed one released [TEST] proposal so the current month has live timing data for Head.
const sample = await call('cryssa', 'sample-form');
{
  const book = new ExcelJS.Workbook(); await book.xlsx.load(sample);
  const company = '[TEST] Monitoring Sup ' + randomUUID().slice(0, 8);
  for (const cell of ['B10', 'D14', 'B21']) book.worksheets[0].getCell(cell).value = company;
  const form = new FormData();
  form.append('file', new File([await book.xlsx.writeBuffer()], 'monitoring-sup.xlsx'));
  form.append('sender', 'monitoring-sup.agent@example.com'); form.append('ownerId', 'soa');
  let record = (await call('cryssa', 'intake', form, 201)).inquiry;
  await call('cryssa', 'inquiries/' + record.id + '/activity', { tab: randomUUID(), action: 'start' });
  record = (await call('cryssa', 'inquiries/' + record.id + '/save', { revision: record.revision, fields: { ...record.fields, employeeAges: '25–58', dependents: '0', payment: 'Annual' }, templateId: 'd024', notes: '', email: record.email, emailOverrides: [] })).inquiry;
  record = await act('cryssa', record, 'generate'); record = await act('cryssa', record, 'submit');
  await act('emerson', record, 'decision', { version: 1, action: 'approve', note: '', flags: [] });
  pass('Seeded a released [TEST] proposal for Cryssa so live timing rows exist');
}

// ---------- Live HTTP API checks ----------
{
  const headMonth = await call('emerson', 'monitoring/proposals?range=month');
  assert.ok(headMonth.timing.length > 0, 'Head range=month returns timing rows');
  const headPeriod = await call('emerson', 'monitoring/proposals?period=day');
  assert.ok(headPeriod.timing.length > 0, 'Head period=day returns timing rows');
  const headEmp = await call('emerson', 'monitoring/proposals/employee?user=cryssa&range=month');
  assert.equal(headEmp.user.id, 'cryssa');
  pass('HTTP API (Head): range=month & period=day return timing rows; employee drill-down returns 200');

  const supMonth = await call('zeo', 'monitoring/proposals?range=month');
  assert.deepEqual(supMonth.timing, [], 'Supervisor range=month returns timing: []');
  assert.deepEqual(supMonth.funnel, headMonth.funnel, 'Supervisor range=month keeps funnel totals');
  assert.deepEqual(supMonth.summary.current, headMonth.summary.current, 'Supervisor range=month keeps KPI totals');
  const supPeriod = await call('zeo', 'monitoring/proposals?period=day');
  assert.deepEqual(supPeriod.timing, [], 'Supervisor period=day returns timing: []');
  const supEmp = await call('zeo', 'monitoring/proposals/employee?user=cryssa&range=month', undefined, 403);
  assert.equal(supEmp.error, 'You do not have access to employee details.');
  const supEmpBad = await call('zeo', 'monitoring/proposals/employee?range=bad', undefined, 403);
  assert.equal(supEmpBad.error, 'You do not have access to employee details.');
  pass('HTTP API (Supervisor): range=month & period=day return timing: [] with totals intact; employee drill-down returns 403 before parsing');
}

// ---------- Browser checks (Brave) ----------
const browser = await chromium.launch({ executablePath, headless: true });
try {
  // 1. Supervisor (zeo)
  {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
    await ctx.request.post(base + '/api/operations/login', { data: { email: logins.zeo, password: 'Rmc2Local!2026' } });
    const page = await ctx.newPage(); page.setDefaultTimeout(20000);
    page.on('pageerror', e => errors.push('zeo pageerror: ' + e.message));
    await page.goto(base + '/');
    await page.locator('.ops-shell-sidebar').getByRole('button', { name: 'Monitoring', exact: true }).click();
    await page.getByRole('heading', { name: 'Pipeline', level: 2 }).waitFor();

    assert.equal(await page.getByRole('heading', { name: 'Time per employee' }).count(), 0, 'zeo sees no Time per employee heading');
    assert.equal(await page.locator('.pd-timing').count(), 0, 'zeo sees no timing table');
    assert.equal(await page.locator('.pd-row-low > .pd-card').count(), 1, 'low row has only the Pipeline card');

    const measureDesktop = () => page.evaluate(() => {
      const row = document.querySelector('.pd-row-low');
      const card = row?.querySelector('.pd-card');
      const rowR = row.getBoundingClientRect(), cardR = card.getBoundingClientRect();
      return {
        hasSingle: row.classList.contains('is-single'),
        rowW: Math.round(rowR.width), cardW: Math.round(cardR.width),
        docScrollW: document.documentElement.scrollWidth, innerW: window.innerWidth,
        docScrollH: document.documentElement.scrollHeight, innerH: window.innerHeight,
      };
    });

    const d1440 = await measureDesktop();
    assert.equal(d1440.hasSingle, true, 'pd-row-low has is-single class');
    assert.ok(Math.abs(d1440.rowW - d1440.cardW) <= 2, 'Pipeline fills the entire low row at 1440px: ' + JSON.stringify(d1440));
    assert.ok(d1440.docScrollW <= d1440.innerW, 'no horizontal scroll at 1440px: ' + JSON.stringify(d1440));
    assert.ok(d1440.docScrollH <= d1440.innerH + 2, 'fits one screen at 1440x900: ' + JSON.stringify(d1440));
    await page.screenshot({ path: path.join(out, 'zeo-desktop-1440.png') });
    pass('Supervisor (1440x900): no Time per employee card; Pipeline fills low row; fits one desktop screen');

    // Also check Numbers view
    await page.locator('.pd-view').getByRole('button', { name: 'Numbers' }).click();
    assert.equal(await page.getByRole('heading', { name: 'Time per employee' }).count(), 0);
    const dNum = await measureDesktop();
    assert.ok(Math.abs(dNum.rowW - dNum.cardW) <= 2, 'Pipeline fills low row in Numbers view: ' + JSON.stringify(dNum));
    await page.locator('.pd-view').getByRole('button', { name: 'Charts' }).click();

    // PDF export for Supervisor: Pipeline present, no timing table and no "No employee activity" box
    const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: /Export PDF/ }).click()]);
    const supPdf = path.join(out, 'monitoring-supervisor.pdf');
    await download.saveAs(supPdf);
    const supShown = pdfText(supPdf);
    assert.ok(supShown.includes('Pipeline'), 'Supervisor PDF includes Pipeline');
    for (const forbidden of ['Time per employee', 'No employee activity in this period.', 'Avg to prepare', 'Avg total time']) {
      assert.ok(!supShown.includes(forbidden), 'Supervisor PDF omits ' + forbidden);
    }
    pass('Supervisor PDF: includes Pipeline, omits Time per employee and empty-activity box');

    // 1024px desktop boundary
    await page.setViewportSize({ width: 1024, height: 768 });
    await page.waitForTimeout(150);
    const d1024 = await measureDesktop();
    assert.ok(Math.abs(d1024.rowW - d1024.cardW) <= 2 && d1024.docScrollW <= 1024, '1024x768 layout clean: ' + JSON.stringify(d1024));
    await page.screenshot({ path: path.join(out, 'zeo-desktop-1024.png') });

    // Tablet (768px)
    await page.setViewportSize({ width: 768, height: 1024 });
    await page.waitForTimeout(150);
    const tab = await measureDesktop();
    assert.ok(Math.abs(tab.rowW - tab.cardW) <= 2 && tab.docScrollW <= 768, '768px tablet layout clean: ' + JSON.stringify(tab));
    await page.screenshot({ path: path.join(out, 'zeo-tablet-768.png') });

    // Phone (390px)
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(150);
    const phone = await measureDesktop();
    assert.ok(Math.abs(phone.rowW - phone.cardW) <= 2 && phone.docScrollW <= 390, '390px phone layout clean: ' + JSON.stringify(phone));
    assert.equal(await page.getByRole('heading', { name: 'Time per employee' }).count(), 0);
    await page.screenshot({ path: path.join(out, 'zeo-phone-390.png') });
    pass('Supervisor responsive checks passed at 1024px desktop, 768px tablet, and 390px phone');
    await ctx.close();
  }

  // 2. Head (emerson)
  {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
    await ctx.request.post(base + '/api/operations/login', { data: { email: logins.emerson, password: 'Rmc2Local!2026' } });
    const page = await ctx.newPage(); page.setDefaultTimeout(20000);
    page.on('pageerror', e => errors.push('emerson pageerror: ' + e.message));
    await page.goto(base + '/');
    await page.locator('.ops-shell-sidebar').getByRole('button', { name: 'Monitoring', exact: true }).click();
    await page.getByRole('heading', { name: 'Time per employee', level: 2 }).waitFor();

    assert.equal(await page.locator('.pd-row-low > .pd-card').count(), 2, 'Head sees both Pipeline and Time per employee cards');
    assert.equal(await page.locator('.pd-row-low').evaluate(el => el.classList.contains('is-single')), false);
    assert.ok(await page.locator('.pd-timing tbody tr').count() > 0, 'Head sees timing rows');
    await page.screenshot({ path: path.join(out, 'emerson-desktop-1440.png') });
    pass('Head (1440x900): still sees Pipeline and Time per employee side by side with employee rows');

    const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: /Export PDF/ }).click()]);
    const headPdf = path.join(out, 'monitoring-head.pdf');
    await download.saveAs(headPdf);
    const headShown = pdfText(headPdf);
    for (const expected of ['Pipeline', 'Time per employee', 'Avg to prepare', 'Avg total time']) {
      assert.ok(headShown.includes(expected), 'Head PDF includes ' + expected);
    }
    pass('Head PDF: unchanged (includes Pipeline and Time per employee table)');
    await ctx.close();
  }

  assert.deepEqual(errors, [], 'no page errors');
} finally {
  await browser.close();
}

console.log(checks.length + ' checks passed');
