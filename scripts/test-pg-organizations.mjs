// Postgres check for the organization group locks (2026-12-10): saving the list, linking and excluding accounts, and unlinking run at the same
// time with the documented lock order ck: -> lease: -> rows -> organizations -> idx-sync. No deadlock, no 500, a consistent list afterwards.
// Runs against the throwaway local database: node scripts/pg-local.mjs --pg-dir <dir> -- node scripts/test-pg-organizations.mjs
// Made-up companies only; no mail is sent.
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { register } from 'tsx/esm/api';
import { createChecks, databaseUrl, root, uniq } from './db-parity/lib.mjs';

const url = databaseUrl();
assert.match(new URL(url).hostname, /^(127\.0\.0\.1|localhost)$/, 'Only the throwaway local database (scripts/pg-local.mjs).');
Object.assign(process.env, { RMC2_DB: 'postgres', RMC2_DATABASE_URL: url, RMC2_SEED_DEMO: '1', RMC2_STORAGE: 'local', RMC2_DATA_DIR: path.join(root, 'test-results', 'pg-organizations', 'data') });
process.env.RMC2_STAFF_IMPORT ||= 'on'; // legacy staff-intake fixtures (PO 2026-12-11)
for (const key of Object.keys(process.env)) if (/^RMC2_(MAIL_|SMTP_)/.test(key) || key === 'VERCEL') delete process.env[key];
register();
const imp = file => import(pathToFileURL(path.join(root, 'lib', 'operations', file)).href);
const [database, service, forms, store, inquiryIndex, orgs] = await Promise.all(['database.ts', 'service.ts', 'forms.ts', 'organization-store.ts', 'inquiry-index.ts', 'organizations.ts'].map(imp));
await database.ensureReady();
const { db } = database;
const { check, finish } = createChecks();
const run = uniq();
const users = await database.allUsers(), user = id => users.find(u => u.id === id), cryssa = user('cryssa'), head = user('emerson'), zeo = user('zeo'), dh = user('division-head'), soa = user('soa');
let n = 0;
const intake = async (company, owner) => service.intake(cryssa, new File([new Uint8Array(await forms.sampleForm({ company, sector: 'Private', industry: 'Services', address: 'Antipolo City', branch: 'Antipolo', requestDate: '2026-12-10', agentName: 'Agent ' + owner.id, agentPhone: '0917' + run.replace(/\D/g, '').slice(-4).padStart(4, '0') + String(100 + ++n), agentEmail: owner.email, contactName: 'Contact ' + run + n, addressee: 'Contact ' + run + n, addresseePosition: 'HR', payment: 'Annual', employees: '20', dependents: '0', employeeAges: '30' }))], 'form.xlsx'), owner.email, { ownerId: owner.id });
const outcome = p => p.then(() => 'ok', e => e.status ?? 'ERR ' + e.message);
const safe = r => r === 'ok' || [404, 409, 422, 423, 503].includes(r);

await check('PG link / exclude / unlink / list save in parallel: no deadlock, no 500, a consistent list', async () => {
  const id = 'org-pg-' + run.replace(/\W/g, '').toLowerCase().slice(0, 12);
  const list = await store.readOrganizations(head);
  await store.saveOrganizations(head, { organizations: [...list.organizations, { id, name: 'Pgtest Holdings ' + run, sector: 'Private', names: [], members: [], excludes: [] }], updatedAt: list.updatedAt });
  const records = [];
  for (let i = 0; i < 6; i++) records.push(await intake(`Pgtest Branch ${run} ${i}`, i % 2 ? dh : soa));
  const jobs = [];
  records.forEach((r, i) => jobs.push(outcome((i % 3 === 2 ? store.excludeOrganization : store.linkOrganization)(i % 2 ? head : zeo, { inquiryId: r.id, revision: r.revision, organizationId: id, note: 'Parallel check of the group locks.' }))));
  for (let i = 0; i < 3; i++) jobs.push(outcome((async () => { const cur = await store.readOrganizations(head); return store.saveOrganizations(zeo, { organizations: cur.organizations, updatedAt: cur.updatedAt }); })()));
  jobs.push(outcome(store.unlinkOrganization(head, { organizationId: id, member: 'nobody', note: 'Does not exist, only takes the locks.' })));
  const results = await Promise.all(jobs);
  assert.ok(results.every(safe), 'no 500 or deadlock: ' + JSON.stringify(results));
  const final = await store.readOrganizations(head), org = final.organizations.find(o => o.id === id);
  assert.ok(org, 'the organization survived');
  const keys = [...org.members, ...org.excludes].map(m => m.key);
  assert.equal(new Set(keys).size, keys.length, 'no key twice');
  assert.ok(org.members.every(m => m.linkedBy && m.linkedAt));
  await inquiryIndex.synchronizeInquiryIndex();
  assert.equal(Number((await db.get('SELECT COUNT(*) AS n FROM inquiry_index_pending')).n), 0);
  return JSON.stringify(results.reduce((m, r) => (m[r] = (m[r] || 0) + 1, m), {}));
});

await check('PG lockedInquiry takes ck:group:<id> with the client keys (sorted, one statement set) and a second request waits for it', async () => {
  const a = await intake(`Pgtest Lock ${run}`, soa);
  const hold = db.transaction(async () => {
    await inquiryIndex.lockedInquiry(a.id, undefined, ['ck:group:org-pg-lock']);
    await new Promise(r => setTimeout(r, 1500));
    return Date.now();
  });
  await new Promise(r => setTimeout(r, 300));
  const waited = await db.transaction(async () => { const start = Date.now(); await db.lock('ck:group:org-pg-lock'); return Date.now() - start; });
  const released = await hold;
  assert.ok(waited > 800, 'the group lock was held by the first transaction: waited ' + waited + ' ms');
  assert.ok(released > 0);
  return `second locker waited ${waited} ms`;
});

await check('PG matchOrganization on the stored list: capital rule and memoised list object', async () => {
  const { getOrganizationList } = await imp('organization-list.ts');
  const one = await getOrganizationList(), two = await getOrganizationList();
  assert.equal(one, two);
  assert.equal(orgs.matchOrganization('Dole Philippines Inc', one), null);
  assert.equal(orgs.matchOrganization('DOLE Region IV', one)?.organization.id, 'org-dole');
});

process.exit(finish('Postgres organization group locks') ? 0 : 1);
