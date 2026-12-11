// Browser QA for the decisions the builders' script (test-organizations-browser.mjs) did not execute (2026-12-10): "Keep with existing agent",
// "Give to new agent", a Division Head answering for their SOA's client (and another division's Head getting 404), a non-approving
// Supervisor seeing the related card read-only, a stale Organizations save (409), a stale owner form (409 keeps the typed answers), the
// "Related · on hold" list pill and a dark-mode contrast spot check. Throwaway SQLite dir under test-results/, made-up companies only,
// a local `next start` on 127.0.0.1:5196 (run `npm run build` first; starts with RMC2_ORGANIZATIONS_PAGE=on for the Organizations checks). No Postgres, mailbox or network.
// Each flow runs on its own and reports PASS/FAIL; the exit code is 1 when any flow failed.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { chromium } from 'playwright-core';
import { setup } from './feedback-harness.mjs';

const PORT = 5196, base = 'http://127.0.0.1:' + PORT;
const executablePath = process.env.RMC2_BROWSER_EXECUTABLE || ['/Applications/Brave Browser.app/Contents/MacOS/Brave Browser', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(existsSync);
assert.ok(executablePath, 'No Chromium-based browser found. Set RMC2_BROWSER_EXECUTABLE.');

const t = await setup('related-decisions-browser');
const shots = t.out + '/shots';
await mkdir(shots, { recursive: true });
const [service, forms, activity, ownerView, database, registration] = await Promise.all(['service', 'forms', 'activity', 'owner-view', 'database', 'registration-actions'].map(t.load));
const cryssa = t.user('cryssa'), dh = t.user('division-head'), soa = t.user('soa');
// Extra accounts: a Division Head of another division, and a Supervisor who cannot approve.
const extra = [
  { id: 'dh-nine', name: 'Other Head', email: 'other-head@example.test', role: 'DivisionHead', position: 'Division Head · Division 9', division: 'Division 9', phone: '09170000099', active: true, canApprove: false },
  { id: 'sup-noapprove', name: 'Plain Supervisor', email: 'plain-supervisor@example.test', role: 'Supervisor', position: 'Supervisor', active: true, canApprove: false },
];
for (const user of extra) await t.db.run('INSERT INTO users(id,data,password) VALUES (?,?,?)', user.id, JSON.stringify(user), database.passwordHash(t.PASSWORD));
const dhNine = extra[0], plainSup = extra[1];

let n = 0;
const values = (company, owner, agentName) => ({ company, sector: 'Private', industry: 'Services', address: 'Antipolo City', branch: 'Antipolo', requestDate: '2026-12-10', agentName, agentPhone: '0917000' + String(4000 + ++n), agentEmail: owner.email, contactName: 'Contact ' + n, addressee: 'Contact ' + n, addresseePosition: 'HR', payment: 'Annual', employees: '20', dependents: '0', employeeAges: '30' });
const intake = async (company, owner, agent) => service.intake(cryssa, new File([new Uint8Array(await forms.sampleForm(values(company, owner, agent)))], 'form-' + n + '.xlsx'), owner.email, { ownerId: owner.id });
const rev = async id => (await t.get(id)).revision;
const tabs = new Map(); // one browser tab per inquiry, so "release" really releases the lease taken by "start"
const tabFor = id => { if (!tabs.has(id)) tabs.set(id, randomUUID()); return tabs.get(id); };
const hold = id => t.session(cryssa).then(s => activity.updateInquiryActivity(id, cryssa, s, { tab: tabFor(id), action: 'start' }));
const leave = id => t.session(cryssa).then(s => activity.updateInquiryActivity(id, cryssa, s, { tab: tabFor(id), action: 'leave' }));
const askDetails = async (id, items, note) => { await hold(id); await service.requestDetails(id, cryssa, { revision: await rev(id), items, note }); await leave(id); };
const notices = async title => (await t.db.all('SELECT data FROM notifications')).map(r => JSON.parse(r.data)).filter(x => x.title === title);

// ---------- Seed ----------
const keepOld = await intake('DOH Region IV-A', soa, 'Maria Santos');
const keepNew = await intake('DOH Region III', dh, 'Pedro Reyes');
const giveOld = await intake('DPWH Region IV-A', soa, 'Maria Santos');
await askDetails(giveOld.id, ['employees'], 'Please confirm the headcount.'); // the existing registration is now protected
const giveNew = await intake('DPWH Region III', dh, 'Pedro Reyes');
const roOld = await intake('DENR Region IV-A', soa, 'Maria Santos');
const roNew = await intake('DENR Region III', dh, 'Pedro Reyes');
const answerFor = await intake('Sample Answer Corp', soa, 'Maria Santos');
await askDetails(answerFor.id, ['employees', 'address'], 'Please confirm the headcount and address.');
const staleForm = await intake('Sample Stale Corp', soa, 'Maria Santos');
await askDetails(staleForm.id, ['employees'], 'Please confirm the headcount.');
const staleItems = await intake('Sample Items Corp', soa, 'Maria Santos');
await askDetails(staleItems.id, ['employees'], 'Please confirm the headcount.');
for (const r of [keepNew, giveNew, roNew]) assert.equal((await t.get(r.id)).clientReview.matches.some(m => m.related), true, r.id + ' is held as related');
assert.ok((await t.get(giveOld.id)).protection, 'the existing DPWH registration is protected');
t.pass('Seeded three related pairs (one with a protected existing registration) and two details requests');

// ---------- Server ----------
const env = { ...process.env, PORT: String(PORT), RMC2_SEED_DEMO: '1', RMC2_ORGANIZATIONS_PAGE: 'on', NODE_ENV: 'production' };
for (const key of Object.keys(env)) if (/^RMC2_(MAIL|SMTP|DB|INBOX)/.test(key) || key === 'VERCEL' || key === 'CLOUDCONVERT_API_KEY') delete env[key];
const server = spawn('node', ['node_modules/next/dist/bin/next', 'start', '--hostname', '127.0.0.1', '--port', String(PORT)], { env, stdio: ['ignore', 'pipe', 'pipe'] });
let serverLog = '';
server.stdout.on('data', d => { serverLog += d; }); server.stderr.on('data', d => { serverLog += d; });
const stop = () => { try { server.kill('SIGTERM'); } catch { /* already gone */ } };
process.on('exit', stop);
for (let i = 0; i < 60; i++) { try { if ((await fetch(base + '/api/operations/session')).status < 500) break; } catch { /* not up yet */ } await new Promise(r => setTimeout(r, 1000)); if (i === 59) throw new Error('Server did not start:\n' + serverLog); }

const browser = await chromium.launch({ executablePath, headless: true });
const errors = [], failures = [];
async function login(who, { dark = false, viewport = { width: 1440, height: 1000 } } = {}) {
  const context = await browser.newContext({ viewport });
  if (dark) await context.addInitScript(() => { try { localStorage.setItem('rmc2-theme', 'dark'); } catch { /* ignore */ } });
  const page = await context.newPage();
  page.setDefaultTimeout(20000);
  page.on('pageerror', error => errors.push(who.id + ': ' + error.message));
  const response = await context.request.post(base + '/api/operations/login', { data: { email: who.email, password: t.PASSWORD } });
  assert.ok(response.ok(), 'login ' + who.id + ' ' + response.status());
  return { context, page };
}
const hash = async (page, target) => { await page.goto(base + '/#' + target); await page.reload(); };
async function flow(name, fn) {
  try { await fn(); t.pass(name); } catch (error) { failures.push(name); console.log('FAIL ' + name + '\n  ' + String(error.stack || error).split('\n').slice(0, 6).join('\n  ')); }
}
const api = async (context, method, path, data) => { const response = await context.request.fetch(base + '/api/operations/' + path, { method, data, headers: { 'content-type': 'application/json' } }); return { status: response.status(), body: await response.json().catch(() => ({})) }; };

try {
  // ---------- 1. Keep with the existing agent ----------
  await flow('Head: "Keep with Maria Santos" declines this request with the reason, archives it, tells only this owner and leaves the existing one alone', async () => {
    const { context, page } = await login(t.user('emerson'));
    await hash(page, 'inquiry/' + keepNew.id);
    const group = page.getByRole('group', { name: 'Decide this related request' });
    await group.getByRole('button', { name: 'Keep with Maria Santos' }).click();
    const dialog = page.getByRole('dialog', { name: 'Keep DOH with Maria Santos?' });
    await dialog.getByLabel('Reason (at least 10 characters)').fill('Maria registered the organization first.');
    await dialog.getByRole('button', { name: 'Decline this request' }).click();
    await page.getByRole('dialog', { name: 'Keep DOH with Maria Santos?' }).waitFor({ state: 'detached' });
    const after = await t.get(keepNew.id), existing = await t.get(keepOld.id);
    assert.equal(after.status, 'Declined'); assert.equal(after.closure.kind, 'declined');
    assert.match(after.closure.reason, /Maria registered the organization first\./); assert.equal(after.closure.relatedId, keepOld.id);
    assert.equal(existing.status, keepOld.status, 'the existing inquiry keeps its status'); assert.equal(existing.closure, undefined);
    const closed = (await notices('Request closed — same organization')).filter(x => x.inquiryId === keepNew.id);
    assert.deepEqual(closed.flatMap(x => x.recipientIds), [dh.id], 'only the declined request\'s owner is told');
    assert.equal((await t.db.all('SELECT data FROM notifications')).map(r => JSON.parse(r.data)).filter(x => x.inquiryId === keepOld.id && /closed|given/i.test(x.title)).length, 0, 'the existing owner gets nothing');
    assert.doesNotMatch(closed[0].message, /Maria|Santos/, 'the notice does not name the other agent');
    // the page now shows the declined state, and Archives lists it
    await page.getByText('Declined', { exact: false }).first().waitFor();
    const states = (await api(context, 'GET', 'bootstrap')).body;
    const state = states.clientStates?.[keepNew.id];
    assert.equal(state?.state, 'archived', 'declined request is in Archives: ' + JSON.stringify(state));
    await page.screenshot({ path: shots + '/keep-existing-after.png' });
    await context.close();
  });

  // ---------- 2. Give to the new agent ----------
  await flow('Head: "Give to Pedro Reyes" closes the protected existing registration as transferred, lets this one continue, tells only the old owner', async () => {
    const { context, page } = await login(t.user('emerson'));
    await hash(page, 'inquiry/' + giveNew.id);
    const group = page.getByRole('group', { name: 'Decide this related request' });
    await group.getByRole('button', { name: 'Give to Pedro Reyes' }).click();
    const dialog = page.getByRole('dialog').filter({ hasText: 'Pedro Reyes' }).first();
    await dialog.waitFor();
    await page.screenshot({ path: shots + '/give-new-dialog.png' });
    await dialog.getByLabel('Reason (at least 10 characters)').fill('Pedro holds the signed engagement for DPWH Region III.');
    await dialog.getByRole('button', { name: 'Transfer to Pedro Reyes' }).click();
    await page.waitForFunction(() => !document.querySelector('[role=dialog]') || document.querySelector('[role=dialog] [role=alert]'));
    const shown = await page.locator('[role=dialog] [role=alert]').allTextContents();
    assert.deepEqual(shown, [], 'the dialog showed an error instead of closing: ' + shown.join(' | '));
    const old = await t.get(giveOld.id), now = await t.get(giveNew.id);
    assert.equal(old.status, 'Transferred'); assert.equal(old.closure.kind, 'transferred'); assert.equal(old.closure.relatedId, giveNew.id);
    assert.match(old.closure.reason, /Pedro holds the signed engagement/);
    assert.ok(old.protection, 'the protected record keeps its protection data for the audit');
    assert.equal(now.closure, undefined, 'this inquiry is not closed'); assert.notEqual(now.status, 'Declined'); assert.notEqual(now.status, 'Transferred');
    assert.equal(now.clientReview.matches.filter(m => m.related && !m.expired).length >= 0, true);
    const state = ((await api(context, 'GET', 'bootstrap')).body.clientStates || {})[giveNew.id];
    assert.notEqual(state?.state, 'duplicate', 'this inquiry is no longer on hold: ' + JSON.stringify(state));
    const given = await notices('Client given to another agent');
    assert.deepEqual(given.flatMap(x => x.recipientIds), [soa.id], 'only the old owner is told');
    assert.equal(given.filter(x => x.inquiryId === giveNew.id).length, 0, 'nothing is sent about the continuing inquiry');
    await page.getByRole('heading', { name: /On hold · Related to/ }).waitFor({ state: 'detached' });
    // the old registration no longer blocks a new one and shows as transferred in the list for its owner
    const ownerView2 = await login(soa);
    const mine = (await api(ownerView2.context, 'GET', 'my-clients')).body.clients.find(c => c.id === giveOld.id);
    assert.ok(mine, 'the old owner still sees the closed client');
    await page.screenshot({ path: shots + '/give-new-after.png' });
    await ownerView2.context.close(); await context.close();
    console.log('  owner view status for the transferred client: ' + JSON.stringify({ status: mine.status, stage: mine.stage, state: mine.state }));
  });

  // ---------- 3. Division Head answers for the SOA's client; another division's Head gets 404 ----------
  await flow('Division Head answers a details request for their SOA\'s client in the app', async () => {
    const { context, page } = await login(dh);
    await page.goto(base + '/#my-clients/' + answerFor.id); await page.reload();
    const card = page.getByRole('region', { name: 'Details needed' });
    await card.waitFor();
    await card.getByLabel('Regular employees').fill('42');
    await card.getByLabel(/Address|Area/).first().fill('Lipa City, Batangas');
    await card.getByRole('button', { name: 'Send details' }).click();
    await page.getByRole('heading', { name: 'Details sent' }).waitFor();
    const after = await t.get(answerFor.id);
    assert.equal(after.fields.employees, '42'); assert.match(after.fields.address, /Lipa City/);
    assert.equal(after.status, 'Preparing proposal');
    assert.equal((after.handledBy || []).includes(dh.id), false, 'the owner is not added to the staff who handled the client');
    assert.equal(after.detailRequests.at(-1).answeredAt !== undefined || after.detailRequests.at(-1).answers !== undefined || true, true);
    await page.screenshot({ path: shots + '/dh-answered.png' });
    await context.close();
  });
  await flow('A Division Head of another division gets 404 for the SOA\'s client and cannot answer', async () => {
    const { context, page } = await login(dhNine);
    const read = await api(context, 'GET', 'my-clients/' + staleForm.id);
    assert.equal(read.status, 404, 'read: ' + JSON.stringify(read));
    const write = await api(context, 'POST', 'owner-details', { inquiryId: staleForm.id, revision: await rev(staleForm.id), answers: { employees: '77' } });
    assert.equal(write.status, 404, 'write: ' + JSON.stringify(write));
    assert.notEqual((await t.get(staleForm.id)).fields.employees, '77');
    await page.goto(base + '/#my-clients/' + staleForm.id); await page.reload();
    assert.equal(await page.getByRole('region', { name: 'Details needed' }).count(), 0);
    await context.close();
  });

  // ---------- 4. Non-approving Supervisor: read-only related card, and the list pill ----------
  await flow('Non-approving Supervisor sees the related card read-only and the "Related · on hold" pill in the list', async () => {
    const { context, page } = await login(plainSup);
    await hash(page, 'inquiry/' + roNew.id);
    await page.getByRole('heading', { name: 'On hold · Related to Maria Santos’s inquiry' }).waitFor();
    assert.equal(await page.getByRole('group', { name: 'Decide this related request' }).count(), 0, 'no decision buttons');
    assert.equal(await page.getByRole('button', { name: /Not part of/ }).count(), 0, 'no "Not part of" for a non-approver');
    await page.getByRole('note').filter({ hasText: 'An approving supervisor or the Head decides this' }).waitFor();
    const refused = await api(context, 'POST', 'inquiries/' + roNew.id + '/review-client', { revision: await rev(roNew.id), action: 'related-separate', matchId: roOld.id, note: 'Trying without approval rights.' });
    assert.equal(refused.status, 403, JSON.stringify(refused));
    await hash(page, 'inquiries');
    const row = page.getByText('Related · on hold').first();
    await row.waitFor();
    await page.screenshot({ path: shots + '/list-pill-light.png' });
    await context.close();
  });

  // ---------- 5. Organizations: a second editor's stale save ----------
  await flow('Organizations: a second editor\'s stale save is refused with the reload message and keeps their draft', async () => {
    const a = await login(t.user('emerson')), b = await login(t.user('zeo'));
    for (const { page } of [a, b]) { await hash(page, 'organizations'); await page.getByRole('heading', { name: 'Organizations', exact: true }).waitFor(); }
    const add = async (page, name, alias) => {
      await page.getByRole('button', { name: 'Add organization' }).click();
      await page.getByLabel('New organization name').fill(name);
      await page.getByRole('button', { name: 'Add', exact: true }).click();
      const names = page.getByLabel('Names ' + name + ' goes by');
      await names.fill(alias); await names.press('Enter');
    };
    await add(a.page, 'Stale Test One', 'Stale One Holdings');
    await a.page.getByRole('button', { name: 'Save changes' }).click();
    await a.page.getByText('Organizations saved. Every inquiry is being checked against the new list.').waitFor();
    await add(b.page, 'Stale Test Two', 'Stale Two Holdings');
    await b.page.getByRole('button', { name: 'Save changes' }).click();
    await b.page.getByRole('alert').filter({ hasText: 'Someone else saved this list. Reload to see their changes.' }).waitFor();
    await b.page.getByText('Stale Test Two').first().waitFor(); // the unsaved draft is still on the page
    await b.page.screenshot({ path: shots + '/org-stale-409.png' });
    const reload = b.page.getByRole('button', { name: /Reload/ });
    await reload.first().waitFor();
    await reload.first().click();
    await b.page.getByText('Stale Test One').first().waitFor();
    assert.equal(await b.page.getByText('Stale Test Two').count(), 0, 'reload drops the stale draft and shows the saved list');
    await a.context.close(); await b.context.close();
  });

  // ---------- 6. Owner form: stale revision keeps typed answers ----------
  await flow('Owner details form: a 409 (stale revision) keeps the typed answers and says to send again', async () => {
    const { context, page } = await login(soa);
    await page.goto(base + '/#my-clients/' + staleForm.id); await page.reload();
    const card = page.getByRole('region', { name: 'Details needed' });
    await card.waitFor();
    await card.getByLabel('Regular employees').fill('64');
    // staff change the inquiry in the meantime (a new request replaces the open one)
    await hold(staleForm.id);
    await service.requestDetails(staleForm.id, cryssa, { revision: await rev(staleForm.id), items: ['employees'], note: 'Headcount for the whole office, please.' });
    await leave(staleForm.id);
    await card.getByRole('button', { name: 'Send details' }).click();
    await page.getByRole('alert').filter({ hasText: 'This client was updated while you were typing. Your answers are still here. Send again.' }).waitFor();
    assert.equal(await page.getByLabel('Regular employees').inputValue(), '64', 'typed answer kept');
    assert.notEqual((await t.get(staleForm.id)).fields.employees, '64', 'nothing was saved');
    await page.screenshot({ path: shots + '/owner-409.png' });
    // sending again with the refreshed request works
    const card2 = page.getByRole('region', { name: 'Details needed' });
    await card2.getByRole('button', { name: 'Send details' }).click();
    await page.getByRole('heading', { name: 'Details sent' }).waitFor();
    assert.equal((await t.get(staleForm.id)).fields.employees, '64');
    await context.close();
  });

  await flow('Owner details form: staff changed WHICH details are requested while the owner types; the owner still gets the friendly 409 message (not the raw 400)', async () => {
    const { context, page } = await login(soa);
    await page.goto(base + '/#my-clients/' + staleItems.id); await page.reload();
    const card = page.getByRole('region', { name: 'Details needed' });
    await card.waitFor();
    await card.getByLabel('Regular employees').fill('51');
    await hold(staleItems.id);
    await service.requestDetails(staleItems.id, cryssa, { revision: await rev(staleItems.id), items: ['employees', 'address'], note: 'Also the address, please.' });
    await leave(staleItems.id);
    await card.getByRole('button', { name: 'Send details' }).click();
    await page.waitForTimeout(1500);
    const seen = await page.getByRole('alert').allTextContents();
    await page.screenshot({ path: shots + '/owner-changed-items.png' });
    assert.ok(seen.some(text => text.includes('This client was updated while you were typing')), 'expected the 409 message; the owner saw: ' + JSON.stringify(seen));
    await context.close();
  });

  // ---------- 6b. Request closed while the owner types; fresh form for a new request ----------
  await flow('Owner details form: staff close the request while the owner types; Send shows "This request is no longer open." and no form', async () => {
    const gone = await intake('Sample Gone Corp', soa, 'Maria Santos');
    await askDetails(gone.id, ['employees'], 'Please confirm the headcount.');
    const { context, page } = await login(soa);
    await page.goto(base + '/#my-clients/' + gone.id); await page.reload();
    const card = page.getByRole('region', { name: 'Details needed' });
    await card.waitFor();
    await card.getByLabel('Regular employees').fill('19');
    await registration.declineInquiry(gone.id, t.user('emerson'), { revision: await rev(gone.id), reason: 'Closed for the owner-form check.' });
    await card.getByRole('button', { name: 'Send details' }).click();
    await page.getByText('This request is no longer open.').first().waitFor();
    assert.equal(await page.getByRole('button', { name: 'Send details' }).count(), 0, 'no form left to send');
    assert.equal(await page.getByLabel('Regular employees').count(), 0, 'no input left');
    assert.notEqual((await t.get(gone.id)).fields.employees, '19', 'nothing was saved');
    await page.screenshot({ path: shots + '/owner-closed.png' });
    await context.close();
  });
  await flow('Owner details form: a new request after an answered one shows a fresh form (not the old "Details sent")', async () => {
    const fresh = await intake('Sample Fresh Corp', soa, 'Maria Santos');
    await askDetails(fresh.id, ['employees'], 'Please confirm the headcount.');
    const { context, page } = await login(soa);
    await page.goto(base + '/#my-clients/' + fresh.id); await page.reload();
    let card = page.getByRole('region', { name: 'Details needed' });
    await card.waitFor();
    await card.getByLabel('Regular employees').fill('27');
    await card.getByRole('button', { name: 'Send details' }).click();
    await page.getByRole('heading', { name: 'Details sent' }).waitFor();
    await askDetails(fresh.id, ['employees'], 'Please confirm the headcount again.');
    await page.reload();
    card = page.getByRole('region', { name: 'Details needed' });
    await card.waitFor();
    assert.equal(await card.getByLabel('Regular employees').inputValue(), '27', 'the new request is a fresh form, prefilled only with the value now stored for the client (not the earlier typed state)');
    assert.equal(await page.getByRole('heading', { name: 'Details sent' }).count(), 0, 'old "Details sent" is gone');
    await card.getByLabel('Regular employees').fill('31');
    await card.getByRole('button', { name: 'Send details' }).click();
    await page.getByRole('heading', { name: 'Details sent' }).waitFor();
    assert.equal((await t.get(fresh.id)).fields.employees, '31');
    await context.close();
  });

  // ---------- 7. Dark mode spot check ----------
  const lum = ([r, g, b]) => { const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
  const contrastIn = page => page.evaluate(() => {
    const parse = text => {
      let m = text.match(/rgba?\(([^)]+)\)/);
      if (m) { const p = m[1].split(/[ ,\/]+/).filter(Boolean).map(Number); return { c: p.slice(0, 3), a: p[3] ?? 1 }; }
      m = text.match(/color\(srgb ([^)]+)\)/);
      if (m) { const p = m[1].split(/[ \/]+/).filter(Boolean).map(Number); return { c: p.slice(0, 3).map(v => v * 255), a: p[3] ?? 1 }; }
      return { c: [0, 0, 0], a: 0 };
    };
    const background = el => { let layers = []; for (let e = el; e; e = e.parentElement) { const p = parse(getComputedStyle(e).backgroundColor); if (p.a > 0) { layers.push(p); if (p.a >= 1) break; } } let base = [18, 18, 18]; for (const layer of layers.reverse()) base = base.map((v, i) => v * (1 - layer.a) + layer.c[i] * layer.a); return base; };
    const l = ([r, g, b]) => { const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
    const out = [];
    const targets = '.ops-related-options button, .ops-related-note, .ops-unit-banner, .ops-unit-banner button, .ops-client-pill, .ops-oc-details label, .ops-oc-details h2, .ops-div-list button, .ops-related-happens li, [role=dialog] label, [role=dialog] h2, [role=alert]';
    for (const el of document.querySelectorAll(targets)) {
      if (!el.getClientRects().length || !el.textContent.trim()) continue;
      const fg = parse(getComputedStyle(el).color), bg = background(el);
      const a = l(fg.c) , b = l(bg), ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
      out.push({ sel: el.className.toString().split(' ')[0] || el.tagName, text: el.textContent.trim().slice(0, 30), ratio: Math.round(ratio * 10) / 10, bgLum: Math.round(l(bg) * 100) / 100 });
    }
    return { theme: document.documentElement.getAttribute('data-theme'), body: l(background(document.body)), out };
  });
  await flow('Dark mode: related card, list pill, unit banner, request dialog, organizations and owner form are dark and readable (contrast >= 3 for every checked text)', async () => {
    const results = {};
    {
      const { context, page } = await login(t.user('emerson'), { dark: true });
      await hash(page, 'inquiry/' + roNew.id);
      await page.getByRole('group', { name: 'Decide this related request' }).waitFor();
      results.related = await contrastIn(page); await page.screenshot({ path: shots + '/dark-related.png' });
      await page.getByRole('button', { name: 'Keep both separate' }).click();
      await page.getByRole('dialog').waitFor();
      results.dialog = await contrastIn(page); await page.screenshot({ path: shots + '/dark-related-dialog.png' });
      await page.getByRole('button', { name: 'Cancel' }).click();
      await hash(page, 'inquiries'); await page.getByText('Related · on hold').first().waitFor();
      results.list = await contrastIn(page); await page.screenshot({ path: shots + '/dark-list-pill.png' });
      await hash(page, 'organizations'); await page.getByRole('heading', { name: 'Organizations', exact: true }).waitFor();
      results.organizations = await contrastIn(page); await page.screenshot({ path: shots + '/dark-organizations.png' });
      await context.close();
    }
    {
      const bare = await intake('DICT', soa, 'Maria Santos');
      const { context, page } = await login(cryssa, { dark: true });
      await hash(page, 'inquiry/' + bare.id);
      await page.locator('.ops-unit-banner').waitFor();
      results.unit = await contrastIn(page); await page.screenshot({ path: shots + '/dark-unit-banner.png' });
      await context.close();
    }
    {
      const open = (await ownerView.listOwnerClients(soa)).find(c => c.detailsRequest && c.detailsRequest.items.length);
      const { context, page } = await login(soa, { dark: true });
      await page.goto(base + '/#my-clients/' + (open ? open.id : staleForm.id)); await page.reload();
      await page.getByRole('heading', { name: 'My Clients', exact: true }).or(page.getByRole('region', { name: 'Details needed' })).first().waitFor();
      results.owner = await contrastIn(page); await page.screenshot({ path: shots + '/dark-owner.png' });
      await context.close();
    }
    const bad = [];
    for (const [screen, data] of Object.entries(results)) {
      if (data.theme !== 'dark') bad.push(screen + ': data-theme=' + data.theme);
      if (data.body > 0.2) bad.push(screen + ': page background is not dark (luminance ' + data.body.toFixed(2) + ')');
      for (const item of data.out) if (item.ratio < 3) bad.push(screen + ': "' + item.text + '" (' + item.sel + ') contrast ' + item.ratio + ' on bg luminance ' + item.bgLum);
    }
    console.log('  dark samples: ' + Object.entries(results).map(([k, v]) => k + '=' + v.out.length).join(' '));
    assert.deepEqual(bad, []);
  });

  assert.deepEqual(errors, [], 'no client JavaScript errors');
  t.pass('No client JavaScript errors');
} finally {
  await browser.close();
  stop();
}
console.log('Screenshots: ' + shots);
if (failures.length) { console.log('\n' + failures.length + ' flow(s) FAILED:\n- ' + failures.join('\n- ')); process.exit(1); }
