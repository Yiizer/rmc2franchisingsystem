// Review fixes for organization groups / unit block / in-app details (2026-12-10): supervisor paths with a missing unit, who decides related
// units, releasing holds when a group link goes, the stored list (normalisation, caps, server stamps, memo), the SQLite projection version and the
// owner wording. Throwaway SQLite dir (feedback-harness); nothing is sent. Made-up companies only.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setup } from './feedback-harness.mjs';

const t = await setup('review-fixes');
const [service, forms, clientService, store, inquiryIndex, orgs, registration, orgList, supervisorEdit] = await Promise.all(['service', 'forms', 'client-service', 'organization-store', 'inquiry-index', 'organizations', 'registration-actions', 'organization-list', 'supervisor-edit'].map(t.load));
const { db, database } = t, cryssa = t.user('cryssa'), head = t.user('emerson'), zeo = t.user('zeo'), dh = t.user('division-head'), soa = t.user('soa');
const DAY = 86400000;
let n = 0;
const values = (company, owner) => ({ company, sector: 'Private', industry: 'Services', address: 'Antipolo City', branch: 'Antipolo', requestDate: '2026-12-10', agentName: 'Agent ' + owner.id, agentPhone: '0917000' + String(3000 + ++n), contactName: 'Contact ' + n, addressee: 'Contact ' + n, addresseePosition: 'HR', payment: 'Annual', employees: '20', dependents: '0', employeeAges: '30', agentEmail: owner.email });
const intake = async (company, owner = soa) => service.intake(cryssa, new File([new Uint8Array(await forms.sampleForm(values(company, owner)))], 'form-' + n + '.xlsx'), owner.email, { ownerId: owner.id });
const get = t.get;
const patch = async (id, change) => { const r = await get(id); const was = r.revision; change(r); r.revision = was + 1; await database.persist(r, was); return r; };
const protect = (id, expired = false) => patch(id, r => { const at = Date.now() - (expired ? 40 : 5) * DAY; r.protection = { startedAt: new Date(at).toISOString(), activityAt: new Date(at).toISOString(), expiresAt: new Date(at + 30 * DAY).toISOString(), agentName: r.ownerAgent.name, agentEmail: r.ownerAgent.email, agentPhone: '', activityKind: 'proposal', ownerId: r.ownerId }; });
const state = async id => inquiryIndex.stateFor(await get(id));
const reason = (e, status, text) => e.status === status && (text instanceof RegExp ? text.test(e.message) : e.message === text);
const security = async () => (await db.all('SELECT action FROM security_events')).map(r => r.action);
const asList = async () => store.readOrganizations(head);
const saveWith = async (extra, who = head, map = o => o) => { const list = await asList(); return store.saveOrganizations(who, { organizations: [...list.organizations.map(map), ...extra], updatedAt: list.updatedAt }); };

// ---------- B2: a supervisor can return or open for edit a proposal whose unit is missing; approving stays strict ----------
{
  const template = (await database.catalog())[0];
  const submitted = async company => {
    const rec = await intake(company);
    return patch(rec.id, r => { r.status = 'Awaiting approval'; r.submissions = [{ version: 1, at: new Date().toISOString(), submittedBy: 'cryssa', fields: { ...r.fields }, email: { ...r.email }, emailOverrides: [], generated: { templateId: template.id, sourceDocx: 'x', sourceHash: 'h', pdf: 'p', docx: 'd', filename: 'f', fingerprint: 'f' }, notes: '', warnings: [] }]; });
  };
  const toApprove = await submitted('DOST'), toReturn = await submitted('DOLE'), toEdit = await submitted('DTI');
  for (const rec of [toApprove, toReturn, toEdit]) assert.ok((await state(rec.id)).unit, 'the unit is missing');
  const decision = (rec, action) => service.decide(rec.id, head, { revision: rec.revision, version: 1, action, note: action === 'return' ? 'Please ask the agent which unit.' : '', flags: [] });
  await assert.rejects(decision(toApprove, 'approve'), e => reason(e, 409, /^Which unit or office of DOST\?/));
  assert.equal((await get(toApprove.id)).status, 'Awaiting approval', 'approving is still blocked');
  const returned = await decision(toReturn, 'return');
  assert.equal(returned.status, 'Needs correction');
  const editing = await supervisorEdit.beginSupervisorEdit(toEdit.id, head, { revision: toEdit.revision, version: 1 });
  assert.equal(editing.status, 'Supervisor editing');
  await assert.rejects(clientService.assertClientReady(await get(toEdit.id)), e => reason(e, 409, /^Which unit or office of DTI\?/)); // submit, approve and send call it this way
  t.pass('Awaiting approval with a bare "DOST": return and supervisor edit work, approve (and any later submit) stay refused with the unit question');
}

// ---------- S3: a supervisor decides related units ----------
{
  const holder = await intake('DOH Region 7', dh), unit = await intake('DOH Region 8', soa);
  await protect(holder.id, true); // the holder's protection has expired: only the expired path used to let an employee through
  const m = (await get(unit.id)).clientReview.matches[0];
  const fresh = async () => { const r = await get(unit.id); return clientService.reviewClientRegistration(unit.id, cryssa, { revision: r.revision, action: 'recheck' }); };
  const checked = await fresh();
  assert.ok(checked.clientReview.matches.some(x => x.related && x.expired), 'an expired related unit');
  const r1 = await get(unit.id);
  await assert.rejects(clientService.reviewClientRegistration(unit.id, cryssa, { revision: r1.revision, action: 'distinct', matchId: holder.id, note: 'They are different clients.' }), e => reason(e, 403, 'A related unit is decided by an approving supervisor.'));
  await assert.rejects(registration.requestExpiredTransfer(unit.id, cryssa, { revision: r1.revision, note: 'Expired, new agent please.' }), e => reason(e, 409, 'A related unit is decided by an approving supervisor.'));
  const form = new FormData();
  Object.entries({ revision: String(r1.revision), previousId: holder.id, previousRevision: String((await get(holder.id)).revision), reference: 'BOR-1', note: 'Verified BOR on file.', verified: 'true' }).forEach(([k, v]) => form.set(k, v));
  form.set('file', new File([new TextEncoder().encode('%PDF-1.4\n%%EOF')], 'bor.pdf', { type: 'application/pdf' }));
  await assert.rejects(registration.transferWithBor(unit.id, head, form), e => reason(e, 409, 'A related unit is decided by an approving supervisor.'));
  assert.equal((await get(unit.id)).agentTransferRequest, undefined, 'no agent-change request was recorded');
  assert.equal((await get(holder.id)).closure, undefined, 'the existing registration is untouched');
  const ok = await clientService.reviewClientRegistration(unit.id, head, { revision: r1.revision, action: 'distinct', matchId: holder.id, note: 'They are different clients.' });
  assert.ok(ok.clientReview.exceptions.some(x => x.inquiryId === holder.id));
  t.pass('A related unit: "distinct" by an employee 403 (expired or not), expired-transfer request and BOR transfer 409, a supervisor still decides');
}

// ---------- S6: a hold ends when its group link goes ----------
{
  const north = { id: 'org-north', name: 'North Star Holdings', sector: 'Private', names: ['North Star Holdings Corporation'], members: [{ key: 'fresh mart lipa', name: 'Fresh Mart Lipa' }], excludes: [] };
  await saveWith([north]);
  const parent = await intake('North Star Holdings Corporation', dh);
  await protect(parent.id);
  const branch = await intake('Fresh Mart Lipa', soa);
  assert.equal(branch.clientReview.state, 'duplicate'); assert.ok(branch.clientReview.matches[0].related);
  assert.equal((await state(branch.id)).state, 'duplicate');
  await store.unlinkOrganization(head, { organizationId: 'org-north', member: 'fresh mart lipa', note: 'Linked by mistake, not part of it.' });
  const released = await state(branch.id);
  assert.equal(released.state, 'clear'); assert.deepEqual(released.matches, []);
  const events = (await security()).filter(a => a.includes('unlinked from North Star Holdings'));
  assert.equal(events.length, 1); assert.ok(!/mistake|Fresh Mart|fresh mart/i.test(events[0]), 'the security event (read by the IT Admin) has neither the reason nor the company');
  const logged = (await asList()).log;
  assert.equal(logged.length, 1);
  assert.deepEqual({ ...logged[0], at: undefined }, { at: undefined, by: 'emerson', action: 'unlink', organizationId: 'org-north', member: 'fresh mart lipa', name: 'Fresh Mart Lipa', note: 'Linked by mistake, not part of it.' });
  assert.ok(logged[0].at);
  // a later list save keeps the trail, and a log the editor sends back (or invents) is ignored
  const kept = await saveWith([], zeo);
  assert.deepEqual(kept.log, logged);
  const cur = await asList();
  const forged = await store.saveOrganizations(zeo, { organizations: cur.organizations, updatedAt: cur.updatedAt, log: [{ at: 'x', note: 'forged' }] });
  assert.deepEqual(forged.log, logged);
  t.pass('Unlinking a member releases the related hold it caused (state recomputed from the current group keys); the reason goes to the staff-only list log, never to the security event; saves keep the log');

  // Removing the organization (a list save) releases it too; an exclusion does as well.
  const zen = { id: 'org-zen', name: 'Zenith Group', sector: 'Private', names: ['Zenith'], members: [], excludes: [] };
  await saveWith([zen]);
  const first = await intake('Zenith Foods Lipa', dh); await protect(first.id);
  const second = await intake('Zenith Hardware Batangas', soa);
  assert.equal((await state(second.id)).state, 'duplicate');
  const list = await asList();
  await store.saveOrganizations(head, { organizations: list.organizations.filter(o => o.id !== 'org-zen'), updatedAt: list.updatedAt });
  assert.equal((await state(second.id)).state, 'clear', 'the organization is gone');
  await saveWith([zen]);
  assert.equal((await state(second.id)).state, 'duplicate', 'and back');
  await store.excludeOrganization(head, { inquiryId: first.id, revision: (await get(first.id)).revision, organizationId: 'org-zen', note: 'Zenith Foods is a separate company.' });
  assert.equal((await state(second.id)).state, 'clear', 'excluding the other side releases the hold too');
  t.pass('Removing the organization, or excluding the holder, releases the held unit');
}

// ---------- M5, L3, S4: the stored list ----------
{
  const base = { sector: 'Private', members: [], excludes: [] };
  const attempt = (extra, over) => t.status(saveWith(extra, head, over));
  assert.equal(await attempt([{ ...base, id: 'org-p1', name: 'Pacific Trading', names: ['Pacific Trading Philippines'] }, { ...base, id: 'org-p2', name: 'Pacific Trading Co', names: ['The Pacific Trading'] }]), 422, 'names equal after filler words are dropped');
  assert.equal(await attempt([{ ...base, id: 'org-p3', name: 'The Philippines', names: [] }]), 422, 'nothing left after stripping');
  assert.equal(await attempt([{ ...base, id: 'org-p4', name: 'Pacific Corp', names: ['The PH', 'Republic of the Philippines Philippines'] }]), 422, 'under 3 characters once stripped');
  assert.equal(await attempt([{ ...base, id: 'org-p5', name: 'DOST Philippines', names: [] }]), 422, 'DOST Philippines is DOST');
  const ok = await saveWith([{ ...base, id: 'org-p6', name: 'Pacific Trading', names: ['Pacific Trading Philippines', 'The Pacific Trading'] }]);
  assert.deepEqual(ok.organizations.find(o => o.id === 'org-p6').names, [], 'one name once filler words are dropped');
  t.pass('Names are compared the way the matcher compares them (filler words dropped); names that become shorter than 3 characters are refused');

  // L3: server-stamped link records
  const key = { key: 'sample trading lipa', name: 'Sample Trading Lipa', linkedBy: 'attacker', linkedAt: '1999-01-01T00:00:00.000Z' };
  const first = await saveWith([], head, o => o.id === 'org-dost' ? { ...o, members: [key], excludes: [{ key: 'sample ex', name: 'Sample Ex', linkedBy: 'attacker', linkedAt: '1999-01-01T00:00:00.000Z' }] } : o);
  const dost = first.organizations.find(o => o.id === 'org-dost');
  for (const entry of [dost.members[0], dost.excludes[0]]) { assert.equal(entry.linkedBy, 'emerson'); assert.ok(entry.linkedAt > '2026-12-01', entry.linkedAt); }
  const stored = dost.members[0].linkedAt;
  const second = await store.saveOrganizations(zeo, { organizations: first.organizations.map(o => o.id === 'org-dost' ? { ...o, members: [{ ...o.members[0], name: 'Tampered', linkedBy: 'someone', linkedAt: '2000-01-01T00:00:00.000Z' }, { key: 'new member', name: 'New Member' }] } : o), updatedAt: first.updatedAt });
  const again = second.organizations.find(o => o.id === 'org-dost').members;
  assert.deepEqual([again[0].name, again[0].linkedBy, again[0].linkedAt], ['Sample Trading Lipa', 'emerson', stored], 'an existing link keeps its stored values');
  assert.deepEqual([again[1].linkedBy], ['zeo'], 'a new link is stamped with the saver');
  t.pass('New members and exclusions are stamped with the saver and the time on the server; existing ones keep their stored values; supplied values are ignored');

  // S4: memo and the cap
  const a = await orgList.getOrganizationList(), b = await orgList.getOrganizationList();
  assert.equal(a, b, 'the parsed list is reused while the stored list is unchanged');
  const c = await saveWith([]);
  assert.notEqual(await orgList.getOrganizationList(), a, 'a save is seen at once'); assert.equal((await orgList.getOrganizationList()).updatedAt, c.updatedAt);
  assert.equal(orgs.matchOrganization('DOST Region 1', a)?.organization.id, 'org-dost');
  const many = (prefix, count) => Array.from({ length: count }, (_, i) => ({ key: prefix + ' ' + i, name: prefix + ' ' + i }));
  assert.equal(await t.status(saveWith([], head, o => o.id === 'org-doh' ? { ...o, members: many('member', 3000), excludes: many('exclude', 2001) } : o)), 422, 'members plus exclusions over 5000');
  await saveWith([], head, o => o.id === 'org-doh' ? { ...o, members: many('member', 3000), excludes: many('exclude', 2000) } : o);
  const full = await intake('Capacity Check Lipa');
  await assert.rejects(store.linkOrganization(head, { inquiryId: full.id, revision: full.revision, organizationId: 'org-doh', note: 'One more link than it can hold.' }), e => reason(e, 422, /already has 5000/));
  t.pass('The parsed list is memoised until it changes; members plus exclusions per organization are capped at 5000 (422), on save and on link');
}

// ---------- 14: owner wording for the unit block ----------
{
  const bare = await intake('DMW', soa);
  await assert.rejects(clientService.addProgressReport(bare.id, soa, { summary: 'Sent the proposal follow-up.', reference: 'REF-123' }), e => reason(e, 409, 'Franchising needs the unit or office for this client before a report can be added.'));
  await assert.rejects(clientService.assertClientReady(await get(bare.id)), e => reason(e, 409, /^Which unit or office of DMW\?/), 'staff keep their wording');
  t.pass('The unit block on the owner path uses owner wording; staff paths keep the question');
}

// ---------- S5: SQLite re-queues the projection when PROJECTION_VERSION changes ----------
{
  const version = async () => (await db.get("SELECT data FROM settings WHERE key='projection_version'"))?.data;
  await inquiryIndex.synchronizeInquiryIndex();
  assert.equal((await db.get('SELECT COUNT(*) n FROM inquiry_index_pending')).n, 0);
  await db.run("INSERT INTO settings(key,data) VALUES ('projection_version','\"2\"') ON CONFLICT(key) DO UPDATE SET data=excluded.data");
  globalThis.rmc2Ready = undefined; // a new process
  await database.ensureReady();
  assert.ok((await db.get('SELECT COUNT(*) n FROM inquiry_index_pending')).n > 0, 'every inquiry was queued');
  assert.equal(await version(), JSON.stringify(database.PROJECTION_VERSION));
  await inquiryIndex.synchronizeInquiryIndex();
  globalThis.rmc2Ready = undefined;
  await database.ensureReady();
  assert.equal((await db.get('SELECT COUNT(*) n FROM inquiry_index_pending')).n, 0, 'the same version queues nothing');
  await db.run("DELETE FROM settings WHERE key='projection_version'"); // a database from before the version was stored
  globalThis.rmc2Ready = undefined;
  await database.ensureReady();
  assert.ok((await db.get('SELECT COUNT(*) n FROM inquiry_index_pending')).n > 0);
  t.pass('SQLite stores the projection version and queues a full reindex at startup when it differs or is missing');
}

console.log(t.checks.length + ' checks passed');
