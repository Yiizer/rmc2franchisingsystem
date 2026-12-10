// Organization groups (PO 2026-12-10), service level on a throwaway SQLite dir (feedback-harness). Related units of one organization are held
// like duplicates and a supervisor decides; an account name with no unit blocks the proposal; the list, its re-index and hand-made links.
// Made-up companies and @example.test addresses only; no mail is sent.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setup } from './feedback-harness.mjs';

const t = await setup('organization-groups');
const [service, forms, activity, clientService, store, inquiryIndex, orgs] = await Promise.all(['service', 'forms', 'activity', 'client-service', 'organization-store', 'inquiry-index', 'organizations'].map(t.load));
const { db, database } = t, cryssa = t.user('cryssa'), head = t.user('emerson'), zeo = t.user('zeo'), admin = t.user('admin'), dh = t.user('division-head'), soa = t.user('soa');
const DAY = 86400000;

let n = 0;
const values = (company, agent) => ({ company, sector: 'Private', industry: 'Services', address: 'Antipolo City', branch: 'Antipolo', requestDate: '2026-12-10', agentName: 'Agent ' + agent, agentPhone: '0917000' + String(1000 + ++n), contactName: 'Contact ' + n, addressee: 'Contact ' + n, addresseePosition: 'HR', payment: 'Annual', employees: '20', dependents: '0', employeeAges: '30' });
/** An inquiry staff imported for an owner (soa or division-head), so the owner is the registered agent. */
const intake = async (company, owner = soa) => service.intake(cryssa, new File([new Uint8Array(await forms.sampleForm({ ...values(company, owner.id), agentEmail: owner.email }))], 'form-' + n + '.xlsx'), owner.email, { ownerId: owner.id });
const get = t.get;
const patch = async (id, change) => { const r = await get(id); const was = r.revision; change(r); r.revision = was + 1; await database.persist(r, was); return r; };
const protect = id => patch(id, r => { const p = { startedAt: new Date(Date.now() - 5 * DAY).toISOString(), activityAt: new Date(Date.now() - 5 * DAY).toISOString(), expiresAt: new Date(Date.now() + 25 * DAY).toISOString(), agentName: r.ownerAgent.name, agentEmail: r.ownerAgent.email, agentPhone: '', activityKind: 'proposal', ownerId: r.ownerId }; r.protection = p; });
const review = (id, who, input) => clientService.reviewClientRegistration(id, who, input);
const notices = async (inquiryId, title) => (await db.all('SELECT data FROM notifications')).map(r => JSON.parse(r.data)).filter(x => x.inquiryId === inquiryId && (!title || x.title === title));
const outboxRows = async () => (await db.get('SELECT COUNT(*) n FROM outbox')).n;

// ---------- 1. Holds in every order; never an automatic decline ----------
{
  const head1 = await intake('DOST Central Office'), unit1 = await intake('Department of Science and Technology Region IV-A', dh);
  assert.equal(head1.clientReview.state, 'clear');
  assert.equal(unit1.clientReview.state, 'duplicate');
  const match = unit1.clientReview.matches[0];
  assert.ok(match.related === true && match.inquiryId === head1.id && match.reasons.includes('Same organization: DOST') && !match.reasons.includes('Same account / company'), JSON.stringify(match));
  assert.equal(unit1.closure, undefined);
  t.pass('Head office first, then a unit from another agent: held, reason "Same organization: DOST", related flag');

  const regional = await intake('DOH Region 4A'), office = await intake('DOH', dh);
  assert.equal(office.clientReview.state, 'duplicate'); assert.equal(office.clientReview.matches[0].inquiryId, regional.id);
  assert.equal(office.clientReview.unit?.organizationId, 'org-doh');
  t.pass('Unit first, then the unit-less parent name: held (and flagged as missing its unit)');

  const a = await intake('DOLE Region 1'), b = await intake('DOLE Region 2', dh), c = await intake('DOLE Region 3');
  assert.equal(b.clientReview.state, 'duplicate'); assert.equal(c.clientReview.state, 'duplicate');
  assert.deepEqual(c.clientReview.matches.map(m => m.inquiryId), [a.id], 'a held request does not block a later one; the first registration does');
  t.pass('Two units of one organization: the first one holds the rest');

  const unrelated = await intake('Harbor Logistics Corporation');
  assert.equal(unrelated.clientReview.state, 'clear'); assert.equal(unrelated.clientReview.unit, undefined);
  t.pass('A company that is on no list is untouched');

  // Same agent, previous registration expired: a related unit is never declined by itself.
  const old = await intake('DTI Region 5'); await protect(old.id);
  await patch(old.id, r => { r.protection.expiresAt = new Date(Date.now() - 1000).toISOString(); r.protection.startedAt = new Date(Date.now() - 31 * DAY).toISOString(); r.protection.activityAt = r.protection.startedAt; });
  const repeat = await intake('DTI Region 6');
  assert.equal(repeat.closure, undefined, 'not declined automatically'); assert.equal(repeat.status, 'New inquiry');
  const m = repeat.clientReview.matches.find(x => x.inquiryId === old.id);
  assert.ok(m && m.related && m.expired && !m.expiredSameAgent && m.sameAgent, JSON.stringify(m));
  const sameCompany = await intake('DTI Region 5');
  assert.equal(sameCompany.status, 'Declined', 'the exact same company by the same agent after expiry still declines automatically');
  t.pass('A related unit from the same agent after expiry waits for the supervisor; an exact repeat is still declined automatically');
}

// ---------- 2. The three supervisor decisions ----------
{
  const first = await intake('DPWH Region 1'); await protect(first.id);
  const mk = async () => intake('DPWH Region ' + (++n), dh);
  const held = await mk();
  assert.equal(held.clientReview.state, 'duplicate'); const matchId = first.id;
  const fresh = async () => (await get(held.id)).revision;
  // permissions and validation
  assert.equal(await t.status(review(held.id, cryssa, { revision: await fresh(), action: 'related-separate', matchId, note: 'The two regional offices buy separately.' })), 403);
  assert.equal(await t.status(review(held.id, head, { revision: await fresh(), action: 'related-separate', matchId, note: 'short' })), 400);
  assert.equal(await t.status(review(held.id, head, { revision: await fresh(), action: 'related-separate', note: 'A long enough reason.' })), 400);
  assert.equal(await t.status(review(held.id, head, { revision: await fresh(), action: 'related-separate', matchId: 'INQ-NONE', note: 'A long enough reason.' })), 409);
  assert.equal(await t.status(review(held.id, head, { revision: 0, action: 'related-separate', matchId, note: 'A long enough reason.' })), 409, 'stale revision');
  t.pass('Decisions need an approving supervisor, a match id, a note of 10+ characters, and a current revision');

  // an exact duplicate is not a related match
  const dup = await intake('DPWH Region 1', dh); const dupMatch = dup.clientReview.matches[0];
  assert.ok(!dupMatch.related);
  assert.equal(await t.status(review(dup.id, head, { revision: dup.revision, action: 'related-separate', matchId: dupMatch.inquiryId, note: 'A long enough reason.' })), 409);
  t.pass('A related decision on an exact duplicate is refused');

  // separate
  const sep = await review(held.id, zeo, { revision: await fresh(), action: 'related-separate', matchId, note: 'The two regional offices buy separately.' });
  assert.equal(sep.clientReview.state, 'clear'); assert.ok(sep.clientReview.exceptions.some(e => e.inquiryId === first.id));
  assert.equal((await get(first.id)).closure, undefined);
  t.pass('related-separate: both continue, the exception is saved');

  // keep existing
  const base = await intake('DICT Region 1'); await protect(base.id);
  const loser = await intake('DICT Region 2', dh), mailBefore = await outboxRows();
  const kept = await review(loser.id, head, { revision: (await get(loser.id)).revision, action: 'related-keep-existing', matchId: base.id, note: 'Keep the first agent.' });
  assert.equal(kept.status, 'Declined'); assert.equal(kept.closure.kind, 'declined'); assert.equal(kept.closure.relatedId, base.id);
  assert.match(kept.closure.reason, /^Same organization: kept by .+ in INQ-.+: Keep the first agent\.$/);
  assert.equal(await outboxRows(), mailBefore, 'no email');
  const told = await notices(loser.id, 'Request closed — same organization');
  assert.equal(told.length, 1); assert.deepEqual(told[0].recipientIds, [dh.id]);
  assert.ok(!/INQ-|Agent/.test(told[0].message), 'the owner is not told who the other agent is');
  assert.equal(await t.status(review(loser.id, head, { revision: kept.revision, action: 'related-keep-existing', matchId: base.id, note: 'Again, with a reason.' })), 409, 'already closed');
  t.pass('related-keep-existing: this request is declined with the reason, no email, the owner is told without names');

  // give to the new agent, while the old protection runs
  const oldOne = await intake('DENR Region 1', soa); await protect(oldOne.id);
  const newOne = await intake('DENR Region 2', dh);
  assert.equal(newOne.clientReview.state, 'duplicate');
  assert.equal(await t.status(review(newOne.id, cryssa, { revision: newOne.revision, action: 'related-give-new', matchId: oldOne.id, note: 'Give it to the new agent.' })), 403);
  const given = await review(newOne.id, head, { revision: (await get(newOne.id)).revision, action: 'related-give-new', matchId: oldOne.id, note: 'The new agent holds the contract.' });
  assert.equal(given.clientReview.state, 'clear'); assert.equal(given.closure, undefined);
  const gone = await get(oldOne.id);
  assert.equal(gone.closure.kind, 'transferred'); assert.equal(gone.closure.relatedId, newOne.id); assert.equal(gone.status, 'Transferred');
  assert.ok(Date.parse(gone.protection.expiresAt) > Date.now(), 'its protection was still running');
  const lost = await notices(oldOne.id, 'Client given to another agent');
  assert.equal(lost.length, 1); assert.deepEqual(lost[0].recipientIds, [soa.id]);
  t.pass('related-give-new: the existing registration closes as transferred even while protected, the new request continues, the old owner is told');

  // a colleague handling the existing inquiry blocks the give-new decision
  const e1 = await intake('DOF Region 1', soa), e2 = await intake('DOF Region 2', dh);
  await activity.updateInquiryActivity(e1.id, cryssa, await t.session(cryssa), { tab: randomUUID(), action: 'start' });
  assert.equal(await t.status(review(e2.id, head, { revision: (await get(e2.id)).revision, action: 'related-give-new', matchId: e1.id, note: 'Give it to the new agent.' })), 423);
  t.pass('A colleague handling the existing inquiry blocks give-new (423)');
}

// ---------- 3. Unit not specified blocks the proposal ----------
{
  const bare = await intake('DMW');
  assert.equal(bare.clientReview.unit.organization, 'DMW'); assert.equal(bare.clientReview.state, 'clear');
  const state = await inquiryIndex.stateFor(bare);
  assert.equal(state.state, 'clear'); assert.deepEqual(state.unit, { organizationId: 'org-dmw', organization: 'DMW' });
  await assert.rejects(clientService.assertClientReady(bare), e => e.status === 409 && /^Which unit or office of DMW\? Correct the account name or request it from the agent\.$/.test(e.message));
  await assert.rejects(clientService.assertClientReady(bare, true), e => e.status === 409 && /Which unit or office/.test(e.message), 'the identify exception does not lift it');
  await clientService.assertClientReady(bare, true, true); // editing the details is how the unit gets fixed
  await activity.updateInquiryActivity(bare.id, cryssa, await t.session(cryssa), { tab: randomUUID(), action: 'start' });
  for (const [name, run] of [['generate', () => service.generate(bare.id, cryssa, bare.revision)], ['submit', () => service.submit(bare.id, cryssa, bare.revision)], ['customize', () => service.customize(bare.id, cryssa, { revision: bare.revision, templateId: 'x' })]])
    assert.equal(await t.status(run()), 409, name);
  t.pass('"DMW" alone: the proposal steps are refused with the unit question, editing the details is not');

  const saved = await service.saveDraft(bare.id, cryssa, { revision: bare.revision, fields: { ...bare.fields, company: 'DMW Region IV-A' }, templateId: '', notes: '', email: bare.email, emailOverrides: [] });
  assert.equal(saved.clientReview.unit, undefined); assert.equal(saved.fields.company, 'DMW Region IV-A');
  await clientService.assertClientReady(saved);
  t.pass('Saving a corrected account name re-runs the check and lifts the block');

  const kept = await intake('Department of Migrant Workers', dh);
  assert.equal(kept.clientReview.unit.organization, 'DMW'); assert.equal(kept.clientReview.state, 'duplicate', 'also held by the related unit that came first');
  await assert.rejects(clientService.assertClientReady(kept), e => /Duplicate client/.test(e.message), 'the hold is reported first');
  t.pass('Unit-less name that is also held: the hold is reported first, the unit flag stays');
}

// ---------- 4. The list: who may read and save it, validation, re-index ----------
{
  const read = async who => t.status(store.readOrganizations(who));
  assert.deepEqual([await read(cryssa), await read(head), await read(zeo), await read(admin), await read(dh), await read(soa)], [200, 200, 200, 403, 403, 403]);
  const list = await store.readOrganizations(head);
  assert.equal(list.organizations.length, 22); assert.equal(list.updatedAt, undefined);
  const next = (extra, over = {}) => ({ organizations: [...list.organizations.map(o => ({ ...o })), ...extra], ...over });
  const zenith = { id: 'org-zenith', name: 'Zenith Group', sector: 'Private', names: ['Zenith'], members: [] };
  assert.equal(await t.status(store.saveOrganizations(cryssa, next([zenith]))), 403);
  assert.equal(await t.status(store.saveOrganizations(admin, next([zenith]))), 403);
  assert.equal(await t.status(store.saveOrganizations(head, next([{ ...zenith, id: 'org-dost' }]))), 422, 'duplicate id');
  assert.equal(await t.status(store.saveOrganizations(head, next([{ ...zenith, id: 'org-other', names: ['DOST'] }]))), 422, 'a name used by two organizations');
  assert.equal(await t.status(store.saveOrganizations(head, next([{ ...zenith, names: ['ZG'] }]))), 422, 'name under 3 characters');
  assert.equal(await t.status(store.saveOrganizations(head, next([{ ...zenith, id: 'Bad Id' }]))), 400);
  assert.equal(await t.status(store.saveOrganizations(head, next([{ ...zenith, sector: 'Other' }]))), 400);
  assert.equal(await t.status(store.saveOrganizations(head, { organizations: 'x' })), 400);
  t.pass('Only an approving supervisor or the Head saves; duplicate ids, shared names and short names are refused');

  // Re-index: two unrelated clients become related when the list learns the organization.
  const one = await intake('Zenith Foods Lipa'), two = await intake('Zenith Hardware Batangas', dh);
  assert.equal(two.clientReview.state, 'clear');
  const saved = await store.saveOrganizations(zeo, next([zenith]));
  assert.ok(saved.updatedAt && saved.updatedBy === 'zeo' && saved.organizations.find(o => o.id === 'org-zenith').names.includes('Zenith'));
  assert.equal((await store.readOrganizations(cryssa)).updatedAt, saved.updatedAt);
  assert.equal((await db.get('SELECT COUNT(*) n FROM inquiry_index_pending')).n > 0, true, 'every inquiry was queued');
  const found = await inquiryIndex.matchingInquiries(await get(two.id));
  assert.ok(found.some(r => r.id === one.id), 'after the re-index the index finds the other unit');
  const rechecked = await clientService.reviewClientRegistration(two.id, head, { revision: (await get(two.id)).revision, action: 'recheck' });
  assert.equal(rechecked.clientReview.state, 'duplicate'); assert.ok(rechecked.clientReview.matches[0].related);
  assert.equal((await db.all("SELECT 1 FROM security_events WHERE action LIKE 'Updated the organization list%'")).length, 1);
  assert.ok((await db.all("SELECT 1 FROM health_events WHERE service='config' AND ref='organizations'")).length >= 1);
  t.pass('Saving the list audits it, logs it, re-queues every inquiry and the new group is matched');

  // Stale editor: the echoed updatedAt must match.
  assert.equal(await t.status(store.saveOrganizations(head, next([], { updatedAt: undefined }))), 409);
  assert.equal(await t.status(store.saveOrganizations(head, { organizations: saved.organizations, updatedAt: saved.updatedAt })), 200);
  t.pass('A stale editor gets 409 instead of overwriting the list');
}

// ---------- 5. Hand-made links ----------
{
  const list = await store.readOrganizations(head);
  await store.saveOrganizations(head, { organizations: [...list.organizations, { id: 'org-north', name: 'North Star Holdings', sector: 'Private', names: ['North Star Holdings Corporation'], members: [] }], updatedAt: list.updatedAt });
  const branch = await intake('Fresh Mart Lipa'), parent = await intake('North Star Holdings Corporation', dh);
  assert.equal(parent.clientReview.state, 'clear');
  const input = { inquiryId: branch.id, revision: branch.revision, organizationId: 'org-north', note: 'Fresh Mart is owned by North Star.' };
  assert.equal(await t.status(store.linkOrganization(cryssa, input)), 403);
  assert.equal(await t.status(store.linkOrganization(head, { ...input, note: 'short' })), 400);
  assert.equal(await t.status(store.linkOrganization(head, { ...input, organizationId: 'org-nope' })), 404);
  assert.equal(await t.status(store.linkOrganization(head, { ...input, revision: 99 })), 409);
  const done = await store.linkOrganization(head, input);
  const member = done.organizations.organizations.find(o => o.id === 'org-north').members[0];
  assert.deepEqual([member.key, member.name, member.linkedBy], ['fresh mart lipa', 'Fresh Mart Lipa', 'emerson']);
  assert.ok(member.linkedAt);
  assert.ok(done.inquiry.history.at(-1).action.includes('Linked this account to the organization North Star Holdings'));
  assert.equal(done.inquiry.clientReview.state, 'clear', 'the branch came first, so the parent (later) is the one held');
  assert.equal(await t.status(store.linkOrganization(head, { ...input, revision: done.inquiry.revision })), 409, 'already part of it');
  const later = await intake('Fresh Mart Batangas', soa); // a second branch is NOT linked: unrelated
  assert.equal(later.clientReview.state, 'clear');
  const heldParent = await clientService.reviewClientRegistration(parent.id, head, { revision: (await get(parent.id)).revision, action: 'recheck' });
  assert.equal(heldParent.clientReview.state, 'duplicate'); assert.ok(heldParent.clientReview.matches.some(m => m.inquiryId === branch.id && m.related));
  assert.ok(!JSON.stringify(await db.all("SELECT action FROM security_events")).includes('Fresh Mart'), 'no client name in the security log');
  t.pass('organization-link adds the account to the organization, audits it, rechecks the inquiry; the group then holds the parent');

  assert.equal(await t.status(store.unlinkOrganization(cryssa, { organizationId: 'org-north', member: 'fresh mart lipa', note: 'Linked by mistake.' })), 403);
  assert.equal(await t.status(store.unlinkOrganization(head, { organizationId: 'org-north', member: 'nobody', note: 'Linked by mistake.' })), 404);
  assert.equal(await t.status(store.unlinkOrganization(head, { organizationId: 'org-north', member: 'fresh mart lipa', note: 'short' })), 400);
  const after = await store.unlinkOrganization(head, { organizationId: 'org-north', member: 'fresh mart lipa', note: 'Linked by mistake.' });
  assert.deepEqual(after.organizations.find(o => o.id === 'org-north').members, []);
  t.pass('organization-unlink removes the member (by its key) with a reason');

  assert.equal(await t.status(store.organizationSuggestions(cryssa)), 403);
  const suggestions = await store.organizationSuggestions(head);
  assert.ok(Array.isArray(suggestions.groups));
  t.pass('Suggestions are for approving supervisors and the Head');
}

// ---------- 6. "Not part of this organization" ----------
{
  const holder = await intake('DOLE Region 10', dh);
  const falseMatch = await intake('DOLE Philippines', soa); // a private company with the department's name
  assert.equal(falseMatch.clientReview.state, 'duplicate'); assert.ok(falseMatch.clientReview.matches.some(m => m.related));
  const bare = await intake('DOLE', soa); // unit-less and held
  assert.ok(bare.clientReview.unit);
  const input = { inquiryId: falseMatch.id, revision: falseMatch.revision, organizationId: 'org-dole', note: 'Private company, not the department.' };
  assert.equal(await t.status(store.excludeOrganization(cryssa, input)), 403);
  assert.equal(await t.status(store.excludeOrganization(head, { ...input, note: 'short' })), 400);
  assert.equal(await t.status(store.excludeOrganization(head, { ...input, organizationId: 'org-nope' })), 404);
  assert.equal(await t.status(store.excludeOrganization(head, { ...input, revision: 0 })), 409);
  const done = await store.excludeOrganization(head, input);
  const dole = done.organizations.organizations.find(o => o.id === 'org-dole');
  assert.deepEqual([dole.excludes[0].key, dole.excludes[0].name, dole.excludes[0].linkedBy], ['dole philippines', 'DOLE Philippines', 'emerson']);
  assert.equal(done.inquiry.clientReview.state, 'clear'); assert.equal(done.inquiry.clientReview.unit, undefined, 'no false unit block');
  assert.ok(done.inquiry.history.at(-1).action.startsWith('Marked this account as NOT part of the organization DOLE'));
  assert.equal(orgs.matchOrganization('DOLE Philippines', dole && done.organizations), null);
  assert.equal(orgs.matchOrganization('DOLE Region 3', done.organizations).organization.id, 'org-dole', 'other companies still match');
  assert.equal(await t.status(store.excludeOrganization(head, { ...input, revision: done.inquiry.revision })), 409, 'already excluded');
  assert.equal(await t.status(store.linkOrganization(head, { ...input, revision: done.inquiry.revision })), 409, 'cannot link an excluded account');
  await clientService.assertClientReady(done.inquiry);
  t.pass('organization-exclude: the company is no longer grouped or unit-blocked, others still match; link/duplicate exclude refused');

  // key can't be both member and exclude of one organization (list save)
  const list = await store.readOrganizations(head);
  const both = list.organizations.map(o => o.id === 'org-dole' ? { ...o, members: [{ key: 'dole philippines', name: 'DOLE Philippines' }] } : o);
  assert.equal(await t.status(store.saveOrganizations(head, { organizations: both, updatedAt: list.updatedAt })), 422);
  t.pass('A company cannot be both a member and an exclusion of one organization');

  // the next-best organization may still match
  const mixed = { organizations: [{ id: 'a', name: 'Alpha Group', sector: 'Private', names: ['Alpha Group Holdings'], members: [], excludes: [{ key: 'alpha group trading', name: 'x', linkedBy: 'e', linkedAt: 'now' }] }, { id: 'b', name: 'Group', sector: 'Private', names: [], members: [], excludes: [] }] };
  assert.equal(orgs.matchOrganization('Alpha Group Trading', mixed).organization.id, 'b');
  t.pass('When one organization excludes a company, the next-best organization may still match');

  const restored = await store.unlinkOrganization(head, { organizationId: 'org-dole', member: 'dole philippines', note: 'Excluded by mistake.', list: 'excludes' });
  assert.deepEqual(restored.organizations.find(o => o.id === 'org-dole').excludes, []);
  assert.equal(orgs.matchOrganization('DOLE Philippines', restored).organization.id, 'org-dole');
  assert.equal(await t.status(store.unlinkOrganization(head, { organizationId: 'org-dole', member: 'dole philippines', note: 'Excluded by mistake.', list: 'excludes' })), 404);
  assert.equal(await t.status(store.unlinkOrganization(head, { organizationId: 'org-dole', member: 'dole philippines', note: 'Excluded by mistake.' })), 404, 'default list is members');
  const back = await clientService.reviewClientRegistration(falseMatch.id, head, { revision: (await get(falseMatch.id)).revision, action: 'recheck' });
  assert.equal(back.clientReview.state, 'duplicate'); assert.ok(back.clientReview.matches[0].related);
  t.pass('Unlinking the exclusion (list: "excludes") restores the match');
}

console.log(t.checks.length + ' checks passed');
