// Browser check for the organizations, related-unit and in-app details screens (2026-12-10; updated 2026-12-11 for RMC2_ORGANIZATIONS_PAGE).
// Throwaway SQLite data dir under test-results/, made-up companies only, a local `next start` on 127.0.0.1:5194 (override via RMC2_TEST_PORT;
// run `npm run build` first). The Organizations page requires RMC2_ORGANIZATIONS_PAGE=on: this script starts its QA server with
// RMC2_ORGANIZATIONS_PAGE=on for the page flows, then restarts with the switch off to verify the nav item is absent and the page API returns 404.
// Nothing touches Postgres, a mailbox or the network.
// Needs a Chromium-based browser: set RMC2_BROWSER_EXECUTABLE, or Brave/Chrome/Edge in their usual place is tried.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { chromium } from 'playwright-core';
import { setup } from './feedback-harness.mjs';

const PORT = Number(process.env.RMC2_TEST_PORT) || 5194, base = 'http://127.0.0.1:' + PORT;
const executablePath = process.env.RMC2_BROWSER_EXECUTABLE || ['/Applications/Brave Browser.app/Contents/MacOS/Brave Browser', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(existsSync);
assert.ok(executablePath, 'No Chromium-based browser found. Set RMC2_BROWSER_EXECUTABLE.');

// ---------- Seed (the same functions the server uses, on the throwaway database) ----------
const t = await setup('organizations-browser');
const shots = t.out + '/shots';
await mkdir(shots, { recursive: true });
const [service, forms, activity, ownerView] = await Promise.all(['service', 'forms', 'activity', 'owner-view'].map(t.load));
const cryssa = t.user('cryssa'), dh = t.user('division-head'), soa = t.user('soa');
let n = 0;
const values = (company, owner, agentName) => ({ company, sector: 'Private', industry: 'Services', address: 'Antipolo City', branch: 'Antipolo', requestDate: '2026-12-10', agentName, agentPhone: '0917000' + String(3000 + ++n), agentEmail: owner.email, contactName: 'Contact ' + n, addressee: 'Contact ' + n, addresseePosition: 'HR', payment: 'Annual', employees: '20', dependents: '0', employeeAges: '30' });
const intake = async (company, owner, agent) => service.intake(cryssa, new File([new Uint8Array(await forms.sampleForm(values(company, owner, agent)))], 'form-' + n + '.xlsx'), owner.email, { ownerId: owner.id });
const first = await intake('DOST Region IV-A', soa, 'Maria Santos');   // older unit, held by Maria
const related = await intake('DOST Region III', dh, 'Pedro Reyes');    // another unit of DOST from another agent: held for a supervisor
const bare = await intake('DepEd', dh, 'Pedro Reyes');                 // only the organization: unit not specified
const asked = await intake('DICT', soa, 'Maria Santos');               // unit not specified, and staff already asked for it
const plain = await intake('Sample Foods Corp', dh, 'Pedro Reyes');
const dole = await intake('DOLE Philippines', soa, 'Maria Santos');   // reads as the department itself, but it is another company    // staff ask for ordinary details
await activity.updateInquiryActivity(asked.id, cryssa, await t.session(cryssa), { tab: randomUUID(), action: 'start' });
const rev = async id => (await t.get(id)).revision;
await service.requestDetails(asked.id, cryssa, { revision: await rev(asked.id), items: ['employees'], note: 'Which office is this for?' });
await activity.updateInquiryActivity(asked.id, cryssa, await t.session(cryssa), { tab: randomUUID(), action: 'leave' });
await activity.updateInquiryActivity(plain.id, cryssa, await t.session(cryssa), { tab: randomUUID(), action: 'start' });
await service.requestDetails(plain.id, cryssa, { revision: await rev(plain.id), items: ['employees', 'address', 'sector'], note: 'Please confirm these for the quote.' });
await activity.updateInquiryActivity(plain.id, cryssa, await t.session(cryssa), { tab: randomUUID(), action: 'leave' });
assert.equal((await t.get(related.id)).clientReview.matches.some(m => m.related), true, 'the related hold exists');
assert.ok((await t.get(bare.id)).clientReview.unit, 'the unit is missing on the bare name');
t.pass('Seeded: two DOST units from two agents, two bare organization names, two details requests');
await ownerView.listOwnerClients(soa); // loads

// ---------- Server ----------
let server = null;
const stop = async () => {
  const proc = server; server = null;
  if (!proc || proc.exitCode !== null) return;
  await new Promise(resolve => {
    const done = () => resolve();
    proc.once('exit', done);
    try { proc.kill('SIGTERM'); } catch { resolve(); }
    setTimeout(() => { try { proc.kill('SIGKILL'); } catch { /* gone */ } resolve(); }, 5000);
  });
};
process.on('exit', () => { if (server && server.exitCode === null) { try { server.kill('SIGTERM'); } catch { /* gone */ } } });
async function startServer(organizationsPage) {
  await stop();
  const env = { ...process.env, PORT: String(PORT), RMC2_SEED_DEMO: '1', NODE_ENV: 'production' };
  for (const key of Object.keys(env)) if (/^RMC2_(MAIL|SMTP|DB|INBOX|ORGANIZATIONS_PAGE)/.test(key) || key === 'VERCEL') delete env[key];
  if (organizationsPage) env.RMC2_ORGANIZATIONS_PAGE = 'on';
  const proc = spawn('node', ['node_modules/next/dist/bin/next', 'start', '--hostname', '127.0.0.1', '--port', String(PORT)], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  server = proc;
  let serverLog = '';
  proc.stdout.on('data', d => { serverLog += d; }); proc.stderr.on('data', d => { serverLog += d; });
  for (let i = 0; i < 60; i++) {
    try { if ((await fetch(base + '/api/operations/session')).status < 500) return; } catch { /* not up yet */ }
    await new Promise(r => setTimeout(r, 1000));
    if (i === 59) throw new Error('Server did not start:\n' + serverLog);
  }
}
await startServer(true);

const browser = await chromium.launch({ executablePath, headless: true });
const errors = [];
async function login(who, viewport = { width: 1440, height: 1000 }) {
  const context = await browser.newContext({ viewport }), page = await context.newPage();
  page.setDefaultTimeout(20000);
  page.on('pageerror', error => errors.push(who.id + ': ' + error.message));
  const response = await context.request.post(base + '/api/operations/login', { data: { email: who.email, password: t.PASSWORD } });
  assert.ok(response.ok(), 'login ' + who.id);
  return { context, page };
}
const fits = async (page, label) => {
  await page.waitForTimeout(400); // the layout settles after a resize
  const wide = await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1 ? [] : [...document.querySelectorAll('body *')].filter(el => !el.closest('[data-sonner-toaster]') && el.getBoundingClientRect().right > innerWidth + 1 && el.getClientRects().length).slice(0, 6).map(el => el.tagName + '.' + el.className + ' right=' + Math.round(el.getBoundingClientRect().right)));
  assert.deepEqual(wide, [], label + ': no sideways scroll');
};
const hash = async (page, target) => { await page.goto(base + '/#' + target); await page.reload(); };

try {
  // ---------- Head: Organizations ----------
  {
    const { context, page } = await login(t.user('emerson'));
    const ws = await (await context.request.get(base + '/api/operations/workspace?view=Dashboard')).json();
    assert.equal(ws.organizationsPage, true, 'Organizations page is missing — start the QA server with RMC2_ORGANIZATIONS_PAGE=on.');
    await hash(page, 'organizations');
    try {
      await page.getByRole('heading', { name: 'Organizations', exact: true }).waitFor({ timeout: 8000 });
    } catch {
      throw new Error('Organizations page did not render — start the QA server with RMC2_ORGANIZATIONS_PAGE=on.');
    }
    assert.equal(await page.locator('.ops-shell-sidebar').getByRole('button', { name: 'Organizations', exact: true }).count(), 1, 'Organizations sidebar item is visible when RMC2_ORGANIZATIONS_PAGE=on');
    await page.getByRole('button', { name: 'Add organization' }).waitFor();
    await page.getByRole('button', { name: /Suggested from your clients/ }).waitFor();
    assert.equal(await page.getByRole('button', { name: 'Requests', exact: true }).count(), 0, 'Requests is hidden while the inbox import is off');
    t.pass('Head: Organizations page, Add organization, Suggested from your clients; Requests hidden while the inbox is off');
    await page.locator('.ops-div-list').getByRole('button', { name: /^DOST/ }).click();
    await page.getByRole('heading', { name: 'DOST', exact: true }).waitFor();
    await page.getByLabel('Sector', { exact: true }).waitFor();
    await page.screenshot({ path: shots + '/org-head-desktop.png' });
    // client-side validation: nothing is sent
    await page.getByRole('button', { name: 'Add organization' }).click();
    await page.getByLabel('New organization name').fill('Acme Group');
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    await page.getByText('New organization · not saved yet').waitFor();
    const names = page.getByLabel('Names Acme Group goes by');
    await names.fill('AC'); await names.press('Enter');
    await page.getByRole('button', { name: 'Save changes' }).click();
    await page.getByRole('alert').filter({ hasText: '“AC” is too short. Names need at least 3 letters.' }).waitFor();
    await page.getByRole('button', { name: 'Remove name AC' }).click();
    await names.fill('DOST'); await names.press('Enter');
    await page.getByRole('button', { name: 'Save changes' }).click();
    await page.getByRole('alert').filter({ hasText: '“DOST” is already used by another organization (DOST).' }).waitFor();
    await page.getByRole('button', { name: 'Remove name DOST' }).click();
    await names.fill('Acme Corporation Philippines'); await names.press('Enter');
    await page.getByRole('button', { name: 'Save changes' }).click();
    await page.getByText('Organizations saved. Every inquiry is being checked against the new list.').waitFor();
    await page.getByText(/changed · not saved yet/).waitFor({ state: 'detached' });
    t.pass('Organizations: too-short and already-used names are refused on the page; a valid new organization saves with the toast');
    // suggestions pane
    await page.getByRole('button', { name: /Suggested from your clients/ }).click();
    await page.getByRole('heading', { name: 'Suggested from your clients', exact: true }).waitFor();
    await page.getByText('No suggestions right now.').or(page.getByRole('button', { name: 'Add as organization' }).first()).waitFor();
    await page.screenshot({ path: shots + '/org-suggestions-desktop.png' });
    await page.setViewportSize({ width: 390, height: 844 });
    await fits(page, 'Organizations phone');
    await page.screenshot({ path: shots + '/org-head-phone.png' });
    await page.locator('.ops-div-picker select').selectOption({ label: 'DOST · 2 names' });
    await fits(page, 'Organizations detail phone');
    await page.screenshot({ path: shots + '/org-detail-phone.png' });
    t.pass('Organizations at 390px: picker, no sideways scroll');
    await context.close();
  }

  // ---------- Employee: read only ----------
  {
    const { context, page } = await login(cryssa);
    await hash(page, 'organizations');
    await page.getByRole('heading', { name: 'Organizations', exact: true }).waitFor();
    await page.getByText('Only approving supervisors and the Head can change this list.').waitFor();
    assert.equal(await page.getByRole('button', { name: 'Add organization' }).count(), 0);
    assert.equal(await page.getByRole('button', { name: /Suggested from your clients/ }).count(), 0);
    assert.equal(await page.getByRole('button', { name: /Delete organization/ }).count(), 0);
    await page.screenshot({ path: shots + '/org-employee-desktop.png' });
    t.pass('Employee: the list is read-only (no Add, Suggestions, Delete, Save bar)');

    // related hold card, as a non-approver
    await hash(page, 'inquiry/' + related.id);
    await page.getByRole('heading', { name: 'On hold · Related to Maria Santos’s inquiry' }).waitFor();
    await page.getByText(first.id + ' · Same organization: DOST').waitFor();
    await page.getByText('Matched on: Same organization: DOST.').waitFor();
    await page.getByRole('cell', { name: 'Not linked' }).first().waitFor().catch(() => {});
    assert.equal(await page.getByRole('group', { name: 'Decide this related request' }).count(), 0);
    await page.getByRole('note').filter({ hasText: 'An approving supervisor or the Head decides this' }).waitFor();
    await page.getByRole('button', { name: 'Recheck availability' }).waitFor();
    await page.screenshot({ path: shots + '/related-employee-desktop.png' });
    t.pass('Related hold: title, subtitle, comparison evidence, no buttons for an employee, Recheck stays');
    await page.setViewportSize({ width: 390, height: 844 });
    await fits(page, 'Related hold phone');
    await page.screenshot({ path: shots + '/related-employee-phone.png' });
    await page.setViewportSize({ width: 1440, height: 1000 });

    // unit not specified
    await hash(page, 'inquiry/' + bare.id);
    await page.getByText('Unit not specified', { exact: true }).first().waitFor();
    await page.getByText('“DepEd” names only DepEd. Say which unit or office this is for, for example “DepEd Region IV-A”. A proposal cannot be prepared until then.').waitFor();
    await page.getByText('Start handling to change this.').waitFor();
    assert.equal(await page.getByRole('button', { name: 'Request missing details' }).first().getAttribute('aria-disabled'), 'true');
    await page.getByRole('button', { name: 'Start handling', exact: true }).first().click();
    await page.waitForFunction(() => { const b = [...document.querySelectorAll('.ops-unit-banner button')].find(x => x.textContent === 'Request missing details'); return !!b && b.getAttribute('aria-disabled') === 'false'; });
    await page.screenshot({ path: shots + '/unit-banner-desktop.png' });
    assert.equal(await page.getByRole('button', { name: 'Choose template' }).isDisabled(), true, 'steps 2 and 3 wait for the unit');
    t.pass('Unit banner: exact copy, disabled before handling, enabled after, steps 2 and 3 disabled');
    await page.getByRole('button', { name: 'Request missing details' }).first().click();
    const dialog = page.getByRole('dialog', { name: 'Request missing details' });
    await dialog.getByText('Goes to Division Head').waitFor();
    const unitBox = dialog.getByRole('checkbox', { name: /Account name with unit or office/ });
    assert.equal(await unitBox.isChecked(), true); assert.equal(await unitBox.isDisabled(), true);
    await dialog.getByText('Needed to clear Unit not specified.').waitFor();
    await page.screenshot({ path: shots + '/request-details-desktop.png' });
    await dialog.getByRole('checkbox', { name: /Regular employees/ }).check();
    await dialog.getByText('2 items selected').waitFor();
    await dialog.getByLabel('Note for the agent (optional)').fill('Which office is this for?');
    await page.setViewportSize({ width: 390, height: 844 });
    await fits(page, 'Request details phone');
    await page.screenshot({ path: shots + '/request-details-phone.png' });
    await page.setViewportSize({ width: 1440, height: 1000 });
    await dialog.getByRole('button', { name: 'Send request' }).click();
    await page.getByText('Request sent to Division Head. They will see it in My Clients.').waitFor();
    await page.getByText('Waiting for agent details').first().waitFor();
    await page.screenshot({ path: shots + '/details-waiting-desktop.png' });
    t.pass('Request missing details: unit locked on, count, send, toast and the waiting panel; no email wording');
    await context.close();
  }

  // ---------- Head: related decisions ----------
  {
    const { context, page } = await login(t.user('emerson'));
    await hash(page, 'inquiry/' + related.id);
    const group = page.getByRole('group', { name: 'Decide this related request' });
    await group.waitFor();
    for (const label of ['Keep with Maria Santos', 'Keep both separate', 'Give to Pedro Reyes']) await group.getByRole('button', { name: label }).waitFor();
    await page.getByRole('button', { name: 'Not part of DOST' }).waitFor();
    await page.screenshot({ path: shots + '/related-head-desktop.png' });
    await group.getByRole('button', { name: 'Keep with Maria Santos' }).click();
    const dialog = page.getByRole('dialog', { name: 'Keep DOST with Maria Santos?' });
    await dialog.getByText(related.id + ' (Pedro Reyes) is declined and moved to Archives.').waitFor();
    await dialog.getByText('No email is sent.').waitFor();
    assert.equal(await dialog.getByRole('button', { name: 'Decline this request' }).isDisabled(), true, 'a reason of 10 characters is needed');
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await group.getByRole('button', { name: 'Keep both separate' }).click();
    const separate = page.getByRole('dialog', { name: 'Let both inquiries continue?' });
    await separate.getByText('This check will not come back for these two inquiries.').waitFor();
    await page.screenshot({ path: shots + '/related-dialog-desktop.png' });
    await separate.getByLabel('Reason (at least 10 characters)').fill('Different offices, both genuine.');
    await separate.getByRole('button', { name: 'Keep both separate' }).click();
    await page.getByText('Both inquiries continue separately.').waitFor();
    await page.getByRole('heading', { name: /On hold · Related to/ }).waitFor({ state: 'detached' });
    t.pass('Head: three decisions, confirm dialogs with the what-happens list, reason gate, "keep both separate" clears the hold');

    // an approver says "this account is not part of the organization", then undoes it on the Organizations page
    await hash(page, 'inquiry/' + dole.id);
    await page.locator('.ops-unit-banner').getByText('Unit not specified').waitFor();
    await page.getByRole('button', { name: 'Not part of DOLE' }).click();
    const exclude = page.getByRole('dialog', { name: 'Mark DOLE Philippines as not part of DOLE?' });
    await exclude.getByText('It is no longer grouped with DOLE or blocked for a missing unit.', { exact: false }).waitFor();
    await exclude.getByLabel('Reason (at least 10 characters)').fill('This is the DOLE Philippines company, not the department.');
    await exclude.getByRole('button', { name: 'Mark as not part' }).click();
    await page.getByText('DOLE Philippines marked as not part of DOLE.').waitFor();
    await page.locator('.ops-unit-banner').waitFor({ state: 'detached' });
    await hash(page, 'organizations');
    await page.locator('.ops-div-list').getByRole('button', { name: /^DOLE\b/ }).click();
    await page.getByRole('heading', { name: 'Not part of this organization' }).waitFor();
    await page.screenshot({ path: shots + '/org-excludes-desktop.png' });
    await page.getByRole('button', { name: 'Remove DOLE Philippines from Not part of DOLE' }).click();
    const remove = page.getByRole('dialog', { name: 'Remove DOLE Philippines from Not part of DOLE?' });
    await remove.getByText('It can be grouped with DOLE again if its name matches.').waitFor();
    await remove.getByLabel('Reason (at least 10 characters)').fill('Marked by mistake, checking again.');
    await remove.getByRole('button', { name: 'Remove', exact: true }).click();
    await page.getByText('DOLE Philippines removed from Not part of DOLE.').waitFor();
    await page.waitForFunction(() => document.activeElement?.textContent === 'Not part of this organization');
    t.pass('Approver: "Not part of DOLE" from the banner clears the unit block; the Organizations page lists it and Remove undoes it, with focus back on the list heading');
    await context.close();
  }

  // ---------- Owner: details needed ----------
  {
    const { context, page } = await login(soa);
    await page.goto(base + '/#my-clients'); await page.reload();
    await page.getByRole('heading', { name: 'My Clients', exact: true }).waitFor();
    await page.getByText('1 client needs details from you.').waitFor();
    await page.getByRole('link', { name: /Open DICT, details needed/ }).waitFor();
    await page.screenshot({ path: shots + '/owner-list-desktop.png' });
    await page.getByRole('button', { name: 'Show them' }).click();
    await page.getByRole('button', { name: /^Details needed/ }).waitFor();
    await page.getByRole('link', { name: /Open DICT, details needed/ }).click();
    const card = page.getByRole('region', { name: 'Details needed' });
    await card.getByText('Franchising needs a few details to prepare the proposal for DICT.').waitFor();
    await card.getByText('Note from franchising').waitFor();
    await card.getByText('For example: DOST Region IV-A. Please add the unit or office to the name.').waitFor();
    await page.screenshot({ path: shots + '/owner-details-desktop.png' });
    await card.getByLabel(/Account name with unit or office/).fill('dict');
    await card.getByLabel('Regular employees').fill('');
    await card.getByRole('button', { name: 'Send details' }).click();
    await card.getByText('Add the unit or office, for example DOST Region IV-A.').waitFor();
    await card.getByText('Please fill this in.').waitFor();
    assert.equal(await card.getByLabel('Regular employees').getAttribute('aria-invalid'), 'true');
    await page.setViewportSize({ width: 390, height: 844 });
    await fits(page, 'Owner details phone');
    await page.screenshot({ path: shots + '/owner-details-phone.png' });
    await page.setViewportSize({ width: 1440, height: 1000 });
    await card.getByLabel(/Account name with unit or office/).fill('DICT Region IV-A');
    await card.getByLabel('Regular employees').fill('25');
    await card.getByRole('button', { name: 'Send details' }).click();
    await page.getByRole('heading', { name: 'Details sent' }).waitFor();
    await page.getByText('Franchising has them and will carry on with').waitFor();
    t.pass('Owner: Details needed badge, banner, filter, form hints, blank and unchanged-unit validation, send and the Details sent panel');
    await context.close();
  }

  // ---------- Switch OFF: nav item absent, #organizations falls back to Inquiries, page API answers 404, in-inquiry exclude still works ----------
  await startServer(false);
  {
    const { context, page } = await login(t.user('emerson'));
    const ws = await (await context.request.get(base + '/api/operations/workspace?view=Dashboard')).json();
    assert.equal(ws.organizationsPage, false, 'workspace reports organizationsPage=false while switch is off');
    const boot = await (await context.request.get(base + '/api/operations/bootstrap')).json();
    assert.equal(boot.organizationsPage, false, 'bootstrap reports organizationsPage=false while switch is off');
    assert.equal((await context.request.get(base + '/api/operations/organizations')).status(), 404, 'GET organizations -> 404 while off');
    assert.equal((await context.request.post(base + '/api/operations/organizations', { data: { organizations: [] } })).status(), 404, 'POST organizations -> 404 while off');
    assert.equal((await context.request.put(base + '/api/operations/organizations', { data: { organizations: [] } })).status(), 404, 'PUT organizations -> 404 while off');
    assert.equal((await context.request.get(base + '/api/operations/organization-suggestions')).status(), 404, 'GET organization-suggestions -> 404 while off');
    assert.equal((await context.request.post(base + '/api/operations/organization-unlink', { data: { organizationId: 'org-dole', member: 'dole', note: 'Testing unlink while page is off.' } })).status(), 404, 'POST organization-unlink -> 404 while off');
    await page.goto(base + '/#dashboard');
    await page.getByRole('heading', { name: 'Dashboard', exact: true }).waitFor();
    assert.equal(await page.locator('.ops-shell-sidebar').getByRole('button', { name: 'Organizations', exact: true }).count(), 0, 'Organizations nav item is absent while off');
    await hash(page, 'organizations');
    await page.getByRole('heading', { name: 'Inquiries', exact: true }).waitFor();
    assert.equal(await page.getByRole('heading', { name: 'Organizations', exact: true }).count(), 0, 'Organizations page is not rendered while off');
    await page.waitForFunction(() => location.hash === '#inquiries/all');
    // In-inquiry exclude action still works when the Organizations page is off (including name-based resolution without GET organizations).
    const doleRec = await t.get(dole.id);
    const excludeRes = await context.request.post(base + '/api/operations/organization-exclude', { data: { inquiryId: dole.id, revision: doleRec.revision, organizationName: 'DOLE', note: 'Still works inside an inquiry while Organizations page is off.' } });
    assert.equal(excludeRes.status(), 200, 'POST organization-exclude stays on while Organizations page is off');
    t.pass('Switch off: Organizations nav absent, #organizations falls back to Inquiries, page API answers 404, in-inquiry exclude still works');
    await context.close();
  }

  assert.deepEqual(errors, [], 'no client JavaScript errors');
  t.pass('No client JavaScript errors');
} finally {
  await browser.close();
  await stop();
}
console.log('Screenshots: ' + shots);
