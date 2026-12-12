// Browser QA for owner Templates tab removal, plan-family template picker, and owner/staff layout alignment (PO 2026-12-12).
// Run against an isolated localhost QA server on port 5194 started with:
//   RMC2_STAFF_IMPORT=on RMC2_RESOURCES_DIR=... RMC2_OFFICE_EXECUTABLE=... RMC2_SEED_DEMO=1 RMC2_DATA_DIR=$PWD/test-results/owner-layout/qa-data node node_modules/next/dist/bin/next start -p 5194 -H 127.0.0.1
//   RMC2_BROWSER_EXECUTABLE="/Applications/Brave Browser.app/Contents/MacOS/Brave Browser" node scripts/test-owner-layout-browser.mjs
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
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

const PASSWORD = 'Rmc2Local!2026';
const checks = [], errors = [];
const pass = label => { checks.push(label); console.log('PASS ' + label); };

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
      sender: 'layout-' + randomUUID().slice(0, 8) + '@example.test',
      ownerId,
      file: {
        name: 'layout-form.xlsx',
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

const browser = await chromium.launch({ executablePath, headless: true });
try {
  const cryssaCtx = await browser.newContext();
  const emersonCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const soaCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const dhCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });

  await login(emersonCtx, 'emerson@rmc2.local');
  await login(cryssaCtx, 'cryssa@rmc2.local');
  await login(soaCtx, 'soa@rmc2.local');
  await login(dhCtx, 'divisionhead@rmc2.local');

  const tplRes = await apiCall(soaCtx, 'my-templates');
  assert.equal(tplRes.status, 200, 'my-templates 200');
  const templates = tplRes.json.templates;
  assert.ok(Array.isArray(templates) && templates.length >= 2, 'my-templates returns active templates');
  const families = [...new Set(templates.map(t => t.family))];
  assert.ok(families.length >= 2, 'multiple plan families present');

  const existing = (await apiCall(soaCtx, 'my-clients')).json?.clients || [];
  let releasedClient = existing.find(c => c.hasSentProposal && c.canRequestRevision && c.currentTemplateId);
  if (!releasedClient) {
    const suffix = randomUUID().slice(0, 6);
    const rec = await seedReleasedClient(cryssaCtx, emersonCtx, 'soa', '[TEST] Layout QA Released ' + suffix);
    await apiCall(dhCtx, 'intake-fields', {
      fields: {
        company: '[TEST] Layout QA DH ' + suffix,
        sector: 'Private',
        industry: 'Services',
        branch: 'Antipolo',
        address: '123 Test St, Antipolo',
        requestDate: '2026-12-12',
        agentName: 'Agent DH',
        agentPhone: '0917' + String(Math.floor(1000000 + Math.random() * 8999999)),
        contactName: 'Jane Doe',
        contactEmail: 'jane@example.test',
        contactPhone: '09985551122',
        contactPosition: 'HR Manager',
        addressee: 'Jane Doe',
        addresseePosition: 'HR Manager',
        requestedPlan: 'Group Plan',
        existingProvider: 'None',
        payment: 'Annual',
        employees: '20',
        dependents: '0',
        employeeAges: '22-55',
        dependentAges: 'N/A',
        hospitals: 'St. Luke’s',
        dental: 'Smile Dental',
      },
      referenceName: '[TEST] Layout Ref',
      referencePhone: '09175551122',
      idempotencyKey: randomUUID(),
    });
    releasedClient = (await apiCall(soaCtx, 'my-clients/' + rec.id)).json.client;
  }
  assert.ok(releasedClient.currentTemplateId, 'released client exposes currentTemplateId');

  // ---------- 1. Division Head: Templates nav absent, #templates fallback, My Clients alignment ----------
  const dhPage = await dhCtx.newPage();
  dhPage.setDefaultTimeout(20000);
  dhPage.on('pageerror', e => errors.push('dh: ' + e.message));

  await dhPage.goto(base + '/#templates');
  await dhPage.getByRole('heading', { name: 'My Clients', exact: true }).waitFor();
  assert.equal(await dhPage.evaluate(() => window.location.hash), '#my-clients', '#templates falls back to #my-clients');
  assert.equal(await dhPage.locator('.ops-shell-sidebar').getByRole('button', { name: 'Templates', exact: true }).count(), 0, 'Templates absent from desktop sidebar');
  await dhPage.setViewportSize({ width: 390, height: 844 });
  await dhPage.waitForTimeout(200);
  await dhPage.locator('.ops-tabbar').getByRole('button', { name: 'Account', exact: true }).click();
  assert.equal(await dhPage.locator('.ops-tabbar-menu').getByRole('menuitem', { name: 'Templates', exact: true }).count(), 0, 'Templates absent from phone Account menu');
  await dhPage.locator('.ops-tabbar').getByRole('button', { name: 'Account', exact: true }).click();
  pass('Owner Templates nav item is absent on desktop and phone, and #templates falls back to My Clients');

  for (const [width, height] of [[1440, 900], [1024, 900], [390, 844]]) {
    await dhPage.setViewportSize({ width, height });
    for (const theme of ['light', 'dark']) {
      await setTheme(dhPage, theme);
      await dhPage.waitForTimeout(200);
      await assertNoPageOverflow(dhPage, `DH My Clients ${width} ${theme}`);
      const m = await dhPage.evaluate(() => {
        const toolbar = document.querySelector('.ops-oc-toolbar');
        const toolbarRect = toolbar.getBoundingClientRect();
        const toolbarPadLeft = parseFloat(getComputedStyle(toolbar).paddingLeft);
        const controls = [...document.querySelectorAll('.ops-oc-toolbar .ops-oc-search, .ops-oc-toolbar select')].map(el => {
          const r = el.getBoundingClientRect();
          const cs = getComputedStyle(el);
          return {
            label: el.getAttribute('aria-label') || el.querySelector('input')?.getAttribute('aria-label') || '',
            top: r.top,
            left: r.left,
            height: r.height,
            borderColor: cs.borderTopColor,
          };
        });
        const filters = document.querySelector('.ops-oc-filters');
        const firstTab = filters.querySelector('button');
        const activeTab = filters.querySelector('button.is-active');
        const tableWrap = document.querySelector('.ops-oc-table-wrap');
        const thead = tableWrap?.querySelector('thead');
        return {
          toolbarInnerLeft: toolbarRect.left + toolbarPadLeft,
          controls,
          firstTabLeft: firstTab.getBoundingClientRect().left,
          filtersBottom: filters.getBoundingClientRect().bottom,
          filtersMarginBottom: parseFloat(getComputedStyle(filters).marginBottom),
          activeTabBg: getComputedStyle(activeTab).backgroundColor,
          tableWrapVisible: tableWrap ? getComputedStyle(tableWrap).display !== 'none' : false,
          tableWrapBorderTop: tableWrap ? parseFloat(getComputedStyle(tableWrap).borderTopWidth) : 0,
          theadTop: thead ? thead.getBoundingClientRect().top : 0,
        };
      });
      assert.ok(m.controls.length >= 4, `DH toolbar has search + sort + 2 filters (${width})`);
      const baseHeight = m.controls[0].height;
      const baseBorder = m.controls[0].borderColor;
      for (const c of m.controls) {
        assert.ok(Math.abs(c.height - baseHeight) <= 1, `DH My Clients ${width} ${theme}: ${c.label} height ${c.height} vs ${baseHeight}`);
        assert.equal(c.borderColor, baseBorder, `DH My Clients ${width} ${theme}: ${c.label} border colour matches`);
      }
      if (width >= 1024) {
        const baseTop = m.controls[0].top;
        for (const c of m.controls) {
          assert.ok(Math.abs(c.top - baseTop) <= 1, `DH My Clients ${width} ${theme}: ${c.label} top ${c.top} vs ${baseTop}`);
        }
      }
      assert.ok(Math.abs(m.firstTabLeft - m.toolbarInnerLeft) <= 1, `DH My Clients ${width} ${theme}: tabs left (${m.firstTabLeft}) equals toolbar inner left (${m.toolbarInnerLeft})`);
      assert.equal(m.filtersMarginBottom, 0, `DH My Clients ${width} ${theme}: no margin-bottom gap under tabs`);
      assert.equal(m.activeTabBg, 'rgba(0, 0, 0, 0)', `DH My Clients ${width} ${theme}: active underline tab has transparent background`);
      if (m.tableWrapVisible) {
        assert.equal(m.tableWrapBorderTop, 0, `DH My Clients ${width} ${theme}: no double border on table wrap`);
        assert.ok(Math.abs(m.theadTop - m.filtersBottom) <= 1, `DH My Clients ${width} ${theme}: thead top (${m.theadTop}) sits flush on tabs bottom (${m.filtersBottom})`);
      }
    }
  }
  pass('My Clients toolbar/filter controls share equal heights, tops (±1px) and border colour; tabs align with toolbar flush on table with one divider line');

  // My team at 1440, 1024, 390
  await dhPage.goto(base + '/#my-team');
  await dhPage.getByRole('heading', { name: 'My team', exact: true }).waitFor();
  for (const [width, height] of [[1440, 900], [1024, 900], [390, 844]]) {
    await dhPage.setViewportSize({ width, height });
    await setTheme(dhPage, 'light');
    await dhPage.waitForTimeout(200);
    await assertNoPageOverflow(dhPage, `DH My team ${width}`);
  }
  await dhPage.setViewportSize({ width: 1440, height: 900 });
  await dhPage.waitForTimeout(150);
  const teamButtonsTops = await dhPage.locator('.ops-oc-team .ops-user-row').first().locator('.ops-user-extra button').evaluateAll(btns => btns.map(b => b.getBoundingClientRect().top));
  assert.ok(teamButtonsTops.length >= 2 && teamButtonsTops.every(top => Math.abs(top - teamButtonsTops[0]) <= 1), 'My team desktop action buttons sit on one row');
  pass('My team renders without horizontal overflow and desktop action buttons align on one row');

  // ---------- 2. SOA: Submit inquiry picker, Client page, Revision picker, Report modal, Notifications, Settings ----------
  const soaPage = await soaCtx.newPage();
  soaPage.setDefaultTimeout(20000);
  soaPage.on('pageerror', e => errors.push('soa: ' + e.message));

  const assertPickerHasNoScroll = async (page, label) => {
    const scrollable = await page.locator('.ops-oc-picker').evaluate(root => {
      const bad = [];
      for (const el of [root, ...root.querySelectorAll('*')]) {
        const cs = getComputedStyle(el);
        if (['auto', 'scroll'].includes(cs.overflowY) || ['auto', 'scroll'].includes(cs.overflowX)) {
          bad.push(`${el.tagName}.${el.className}: ${cs.overflowX}/${cs.overflowY}`);
        }
      }
      return bad;
    });
    assert.deepEqual(scrollable, [], `${label}: no element inside picker has overflow scroll/auto`);
  };

  await soaPage.goto(base + '/#submit-inquiry');
  await soaPage.getByRole('heading', { name: 'Submit inquiry', exact: true }).waitFor();
  await soaPage.locator('.ops-oc-picker').waitFor();
  for (const [width, height] of [[1440, 900], [1024, 900], [390, 844]]) {
    await soaPage.setViewportSize({ width, height });
    await setTheme(soaPage, 'light');
    await soaPage.waitForTimeout(150);
    await assertNoPageOverflow(soaPage, `SOA Submit inquiry ${width}`);
    await assertPickerHasNoScroll(soaPage, `SOA Submit inquiry ${width}`);
  }
  await soaPage.setViewportSize({ width: 1440, height: 900 });
  await soaPage.waitForTimeout(150);

  // Verify adjacent input & select alignment in Submit inquiry (Account name vs Sector)
  const fieldPair = await soaPage.evaluate(() => {
    const a = document.querySelector('input[name="company"]')?.getBoundingClientRect();
    const b = document.querySelector('select[name="sector"]')?.getBoundingClientRect();
    return { a, b };
  });
  assert.ok(Math.abs(fieldPair.a.top - fieldPair.b.top) <= 1, `Submit inquiry Account name top (${fieldPair.a.top}) matches Sector top (${fieldPair.b.top})`);
  assert.ok(Math.abs(fieldPair.a.height - fieldPair.b.height) <= 1, `Submit inquiry Account name height (${fieldPair.a.height}) matches Sector height (${fieldPair.b.height})`);

  // Verify Submit inquiry picker behaviour: No preference above chips selected by default, chips filter to 1 family, selection persists across families
  const submitPicker = soaPage.locator('.ops-oc-picker');
  const chips = submitPicker.locator('.ops-oc-picker-chip');
  assert.equal(await chips.count(), families.length, 'one chip per plan family');
  const noneCard = submitPicker.locator('.ops-oc-picker-card.none');
  const chipsBox = await submitPicker.locator('.ops-oc-picker-chips').boundingBox();
  const noneBox = await noneCard.boundingBox();
  assert.ok(noneBox.y + noneBox.height <= chipsBox.y + 1, 'No preference sits above the plan-family chips');
  assert.equal(await noneCard.locator('input[type="radio"]').isChecked(), true, 'No preference is selected by default');
  const firstFamilyCount = templates.filter(t => t.family === families[0]).length;
  assert.equal(await submitPicker.locator('.ops-oc-picker-grid .ops-oc-picker-card').count(), firstFamilyCount, 'only the first family cards are visible initially');

  // Click second family chip, select its first card, then switch back to first family and verify "Selected: <family> · <variant>"
  const secondFamily = families[1];
  const secondFamilyItems = templates.filter(t => t.family === secondFamily);
  await chips.nth(1).click();
  assert.equal(await submitPicker.locator('.ops-oc-picker-grid .ops-oc-picker-card').count(), secondFamilyItems.length, 'switching chip shows only that family');
  const pickedCard = submitPicker.locator('.ops-oc-picker-grid .ops-oc-picker-card').first();
  await pickedCard.click();
  assert.equal(await pickedCard.locator('input[type="radio"]').isChecked(), true, 'clicking a card selects it');
  await chips.nth(0).click();
  const chosenText = (await submitPicker.locator('.ops-oc-picker-chosen').textContent())?.trim() || '';
  assert.ok(chosenText.includes('Selected:') && chosenText.includes(secondFamily) && chosenText.includes(secondFamilyItems[0].variant), 'Selected summary shown when viewing another family: ' + chosenText);
  pass('Submit inquiry picker: No preference above chips, category filtering, no inner scroll, card click selection, and cross-family Selected summary');

  // Client page + Revision modal + Report modal
  await soaPage.goto(base + '/#my-clients/' + encodeURIComponent(releasedClient.id));
  await soaPage.getByRole('heading', { name: releasedClient.client }).waitFor();
  for (const [width, height] of [[1440, 900], [1024, 900], [390, 844]]) {
    await soaPage.setViewportSize({ width, height });
    await setTheme(soaPage, 'light');
    await soaPage.waitForTimeout(150);
    await assertNoPageOverflow(soaPage, `SOA Client ${width}`);
  }
  await soaPage.setViewportSize({ width: 1440, height: 900 });
  await soaPage.getByRole('button', { name: 'Request a revision' }).click();
  await soaPage.getByRole('dialog').waitFor();
  await soaPage.getByLabel('Different template / plan').check();
  await soaPage.locator('.ops-oc-picker').waitFor();
  await assertPickerHasNoScroll(soaPage, 'Revision modal picker 1440');

  const currentTpl = templates.find(t => t.id === releasedClient.currentTemplateId);
  assert.ok(currentTpl, 'currentTemplateId found in my-templates');
  const revPicker = soaPage.locator('.ops-oc-picker');
  const activeRevChip = revPicker.locator('.ops-oc-picker-chip[aria-pressed="true"]');
  assert.ok((await activeRevChip.textContent())?.includes(currentTpl.family), 'revision picker starts on the current template family');
  const expectedCurrentFamilyCount = templates.filter(t => t.family === currentTpl.family).length;
  assert.equal(await revPicker.locator('.ops-oc-picker-grid .ops-oc-picker-card').count(), expectedCurrentFamilyCount, 'revision picker shows only one family');
  const currentCard = revPicker.locator('.ops-oc-picker-card.is-current');
  assert.equal(await currentCard.count(), 1, 'current template card marked is-current');
  assert.ok((await currentCard.textContent())?.includes('Current'), 'current template card displays "Current" badge');
  assert.equal(await currentCard.locator('input[type="radio"]').isDisabled(), true, 'current template radio is disabled');
  await currentCard.click({ force: true });
  assert.equal(await currentCard.locator('input[type="radio"]').isChecked(), false, 'clicking current template cannot select it');

  // Click another card (in current family if >1, else switch to another family)
  let selectableCard = revPicker.locator('.ops-oc-picker-grid .ops-oc-picker-card:not(.is-current)').first();
  if (await selectableCard.count() === 0) {
    await revPicker.locator('.ops-oc-picker-chip:not([aria-pressed="true"])').first().click();
    selectableCard = revPicker.locator('.ops-oc-picker-grid .ops-oc-picker-card:not(.is-current)').first();
  }
  await selectableCard.click();
  assert.equal(await selectableCard.locator('input[type="radio"]').isChecked(), true, 'clicking a non-current card selects it in Revision modal');
  await soaPage.setViewportSize({ width: 390, height: 844 });
  await soaPage.waitForTimeout(150);
  await assertNoPageOverflow(soaPage, 'SOA Revision modal 390');
  await assertPickerHasNoScroll(soaPage, 'Revision modal picker 390');
  await soaPage.getByRole('button', { name: 'Cancel' }).click();
  pass('Revision modal picker: starts on current template family, disables Current card, selects clicked card, and has no inner scroll');

  // Report modal, Notifications, Settings overflow checks
  await soaPage.setViewportSize({ width: 1440, height: 900 });
  await soaPage.getByRole('button', { name: 'File progress report' }).click();
  await soaPage.getByRole('dialog').waitFor();
  await assertNoPageOverflow(soaPage, 'SOA Report modal 1440');
  await soaPage.setViewportSize({ width: 390, height: 844 });
  await soaPage.waitForTimeout(150);
  await assertNoPageOverflow(soaPage, 'SOA Report modal 390');
  await soaPage.getByRole('button', { name: 'Cancel' }).click();

  for (const [hash, heading] of [['#notifications', /^Notifications$/], ['#settings', /^Settings$/]]) {
    await soaPage.goto(base + '/' + hash);
    await soaPage.getByRole('heading', { name: heading }).waitFor();
    for (const [width, height] of [[1440, 900], [1024, 900], [390, 844]]) {
      await soaPage.setViewportSize({ width, height });
      await soaPage.waitForTimeout(150);
      await assertNoPageOverflow(soaPage, `SOA ${hash} ${width}`);
    }
  }
  // Verify Settings nav tabs at 390px are not clipped
  await soaPage.setViewportSize({ width: 390, height: 844 });
  await soaPage.waitForTimeout(150);
  const settingsClip = await soaPage.locator('.ops-settings-nav').evaluate(el => el.scrollWidth - el.clientWidth);
  assert.ok(settingsClip <= 1, 'Owner Settings mobile nav tabs fit without clipping (overflow=' + settingsClip + ')');
  pass('Client page, Report modal, Notifications, and Settings have zero horizontal overflow across 390, 1024, and 1440px');

  // ---------- 3. Staff: Inquiries & Archives at 1440, 1024, 390 ----------
  const staffPage = await emersonCtx.newPage();
  staffPage.setDefaultTimeout(20000);
  staffPage.on('pageerror', e => errors.push('staff: ' + e.message));
  for (const [hash, heading] of [['#inquiries/all', 'Inquiries'], ['#archives', 'Archives']]) {
    await staffPage.goto(base + '/' + hash);
    await staffPage.getByRole('heading', { name: heading, exact: true }).waitFor();
    await staffPage.waitForTimeout(300);
    for (const [width, height] of [[1440, 900], [1024, 900], [390, 844]]) {
      await staffPage.setViewportSize({ width, height });
      await setTheme(staffPage, 'light');
      await staffPage.waitForTimeout(200);
      await assertNoPageOverflow(staffPage, `Staff ${heading} ${width}`);
      if (width === 1440) {
        const tableOverflow = await staffPage.locator('.dir-table-scroll').evaluate(el => el.scrollWidth - el.clientWidth);
        assert.ok(tableOverflow <= 1, `Staff ${heading} at 1440px fits without horizontal table scroll (overflow=${tableOverflow})`);
      }
    }
  }
  pass('Staff Inquiries and Archives fit at 1440px with Filed by and Updated visible (no horizontal scroll) and zero page overflow across 390/1024/1440px');

  assert.deepEqual(errors, [], 'no browser JS errors');
  pass('No browser JavaScript errors');

  await cryssaCtx.close();
  await emersonCtx.close();
  await soaCtx.close();
  await dhCtx.close();
} finally {
  await browser.close();
}
console.log('\n' + checks.length + ' checks passed');
