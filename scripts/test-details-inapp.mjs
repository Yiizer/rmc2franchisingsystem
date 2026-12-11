// In-app "Request missing details" and the owner's answer (PO 2026-12-10), plus the inbox-off flag. Throwaway SQLite dir (feedback-harness);
// no mail transport is ever configured, and every outbox/mail row is counted to prove nothing is sent. Made-up companies only.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setup } from './feedback-harness.mjs';

const t = await setup('details-inapp');
const [service, forms, activity, ownerView, ownerDetails, guard, inbound, mailConfig, detailItems, accounts, clientService, inquiryIndex] = await Promise.all(['service', 'forms', 'activity', 'owner-view', 'owner-details', 'scope-guard', 'inbound', 'mail-config', 'detail-items', 'database', 'client-service', 'inquiry-index'].map(t.load));
const { db, database } = t, cryssa = t.user('cryssa'), jefferson = t.user('jefferson'), head = t.user('emerson'), dh = t.user('division-head'), soa = t.user('soa'), admin = t.user('admin');
// A second owner in another division: must never see or answer the SOA's client.
const stranger = { id: 'soa-two', name: 'Other SOA', email: 'other-soa@example.test', role: 'SOA', position: 'SOA', division: 'Division 2', active: true, canApprove: false };
await db.run('INSERT INTO users(id,data,password) VALUES (?,?,?)', stranger.id, JSON.stringify(stranger), database.passwordHash('Unused-Passw0rd!'));

let n = 0;
const values = (company, owner) => ({ company, sector: 'Private', industry: 'Services', address: 'Antipolo City', branch: 'Antipolo', requestDate: '2026-12-10', agentName: 'Agent', agentPhone: '0917000' + String(2000 + ++n), agentEmail: owner ? owner.email : 'agent' + n + '@example.test', contactName: 'Contact ' + n, addressee: 'Contact ' + n, addresseePosition: 'HR', payment: 'Annual', employees: '20', dependents: '0', employeeAges: '30' });
const intake = async (company, owner) => service.intake(cryssa, new File([new Uint8Array(await forms.sampleForm(values(company, owner)))], 'form-' + n + '.xlsx'), owner ? owner.email : 'agent' + n + '@example.test', owner ? { ownerId: owner.id } : {});
const start = async (id, who = cryssa) => activity.updateInquiryActivity(id, who, await t.session(who), { tab: randomUUID(), action: 'start' });
const get = t.get;
const mails = async () => (await db.get('SELECT COUNT(*) n FROM outbox')).n + (await db.get('SELECT COUNT(*) n FROM mail_sends')).n;
const notices = async (inquiryId, title) => (await db.all('SELECT data FROM notifications')).map(r => JSON.parse(r.data)).filter(x => x.inquiryId === inquiryId && x.title === title);
const ask = (id, who, over = {}) => service.requestDetails(id, who, { revision: undefined, items: ['employees'], note: 'Please confirm the headcount.', ...over });
const askNow = async (id, who, over = {}) => ask(id, who, { revision: (await get(id)).revision, ...over });
const mailsBefore = await mails();

// ---------- 1. Request: server rules ----------
{
  const unowned = await intake('Details Unowned Co');
  await start(unowned.id);
  await assert.rejects(askNow(unowned.id, cryssa), e => e.status === 409 && e.message === 'Link this inquiry to a Division Head or SOA first.');
  t.pass('No owner: 409 "Link this inquiry to a Division Head or SOA first."');

  const owned = await intake('Details Owned Co', soa);
  assert.equal(await t.status(askNow(owned.id, cryssa)), 423, 'the preparer must be handling the inquiry');
  await start(owned.id);
  for (const [label, over, code] of [['old email body', { body: 'text' }, 400], ['no items', { items: [] }, 400], ['unknown item', { items: ['nope'] }, 400], ['agent email is not requestable', { items: ['agentEmail'] }, 400], ['division', { items: ['division'] }, 400], ['long note', { note: 'x'.repeat(2001) }, 400]])
    assert.equal(await t.status(askNow(owned.id, cryssa, over)), code, label);
  assert.equal(await t.status(ask(owned.id, cryssa, { revision: 1234 })), 409, 'stale revision');
  for (const who of [soa, dh, admin]) assert.equal(await t.status(askNow(owned.id, who)), 403, who.id);
  assert.deepEqual((await get(owned.id)).detailRequests, [], 'nothing was recorded by the refused calls');
  t.pass('Invalid items, the old email body, a stale revision and non-staff callers are refused and record nothing');

  const asked = await askNow(owned.id, cryssa, { items: ['employees', 'address', 'employees'], note: '  Please confirm the headcount.  ' });
  assert.equal(asked.status, 'Waiting for agent details');
  assert.equal(asked.protection.activityKind, 'details'); assert.equal(asked.protection.ownerId, soa.id);
  const entry = asked.detailRequests.at(-1);
  assert.deepEqual([entry.channel, entry.items, entry.note, entry.ownerId, entry.actorId, entry.to, entry.file], ['app', ['employees', 'address'], 'Please confirm the headcount.', soa.id, 'cryssa', '', '']);
  assert.ok(asked.history.at(-1).action.startsWith(`Requested missing details from ${soa.name} (SOA) in the app`));
  const toOwner = await notices(owned.id, 'Details needed');
  assert.equal(toOwner.length, 1); assert.deepEqual(toOwner[0].recipientIds, [soa.id]);
  assert.equal(await mails(), mailsBefore, 'no email, no outbox row, no send counted');
  t.pass('Request: status, 30-day protection, audit, in-app notice to the owner only; no email');

  // A second request replaces the open one (history keeps the first in the audit trail).
  const again = await askNow(owned.id, jefferson, { items: ['dependents'], note: 'Also the dependents.' }).catch(e => e);
  assert.equal(again.status, 423, 'another employee is not the handler');
  const replaced = await askNow(owned.id, cryssa, { items: ['dependents', 'contactName'], note: 'Also the dependents.' });
  assert.equal(replaced.detailRequests.length, 1); assert.deepEqual(replaced.detailRequests[0].items, ['dependents', 'contactName']);
  const change = replaced.history.at(-1).changes[0];
  assert.deepEqual([change.before, change.after], ['Regular employees, Address', 'Dependents, Client contact']);
  t.pass('One open request at a time: a new one replaces its items and the change is in the history');
}

// ---------- 2. The owner's view and answer ----------
{
  const client = await intake('Details Answer Co', soa);
  await start(client.id);
  await askNow(client.id, cryssa, { items: ['employees', 'address'], note: 'Needed for the quote.' });
  const view = (await ownerView.listOwnerClients(soa)).find(c => c.id === client.id);
  const request = view.detailsRequest;
  assert.deepEqual(Object.keys(request).sort(), ['askedAt', 'items', 'note', 'revision']);
  assert.deepEqual(request.items, [{ key: 'employees', label: 'Regular employees', value: '20' }, { key: 'address', label: 'Address', value: 'Antipolo City' }]);
  assert.equal(request.note, 'Needed for the quote.'); assert.equal(request.revision, (await get(client.id)).revision);
  assert.equal(view.status, 'Waiting for your details');
  assert.ok(!JSON.stringify(view).includes('Cryssa') && !JSON.stringify(view).includes('cryssa'), 'no staff name');
  assert.equal((await ownerView.listOwnerClients(dh)).find(c => c.id === client.id).detailsRequest.items.length, 2, 'the Division Head sees their SOA client');
  assert.equal((await ownerView.listOwnerClients(stranger)).find(c => c.id === client.id), undefined);
  t.pass('The owner client view carries the open request: items with labels and current values, the note, the revision, no staff name');

  const body = (over = {}) => ({ inquiryId: client.id, revision: request.revision, answers: { employees: '35', address: 'Lipa City, Batangas' }, ...over });
  const status = (who, input) => t.status(ownerDetails.answerDetails(who, input));
  assert.equal(await status(stranger, body()), 404, 'another owner: 404');
  assert.equal(await status(cryssa, body()), 403, 'staff use the staff screens');
  assert.equal(await status(soa, body({ inquiryId: 'INQ-2026-99999' })), 404);
  assert.equal(await status(soa, body({ answers: { employees: '35' } })), 400, 'a requested detail is missing');
  assert.equal(await status(soa, body({ answers: { employees: '35', address: 'x', contactName: 'y' } })), 400, 'an extra key');
  assert.equal(await status(soa, body({ answers: { employees: '35', address: '   ' } })), 400, 'blank');
  assert.equal(await status(soa, body({ answers: { employees: '35', address: 'x'.repeat(501) } })), 400, 'over 500 characters');
  assert.equal(await status(soa, body({ answers: { employees: 'many', address: 'Lipa' } })), 400, 'headcount must be a number');
  assert.equal(await status(soa, body({ revision: 1 })), 409, 'stale revision');
  assert.equal(await status(soa, { ...body(), extra: 1 }), 400);
  assert.equal((await get(client.id)).fields.employees, '20', 'nothing changed');
  t.pass('Wrong owner 404, staff 403, missing/extra/blank/over-long/invalid answers 400, stale revision 409, nothing saved');

  const handledBefore = (await get(client.id)).handledBy;
  const done = await ownerDetails.answerDetails(dh, body({ answers: { employees: ' 35 ', address: 'Lipa City,\nBatangas' } })); // the Division Head answers for their SOA
  assert.equal(done.fields.employees, '35'); assert.equal(done.fields.address, 'Lipa City, Batangas');
  assert.equal(done.status, 'Preparing proposal');
  const answered = done.detailRequests.at(-1);
  assert.deepEqual([answered.answeredBy, answered.answers], [dh.id, { employees: '35', address: 'Lipa City, Batangas' }]); assert.ok(answered.answeredAt);
  const last = done.history.at(-1);
  assert.ok(/answered the details request in the app on behalf of /.test(last.action)); assert.deepEqual(last.changes.map(c => [c.field, c.before, c.after]), [['Regular employees', '20', '35'], ['Address', 'Antipolo City', 'Lipa City, Batangas']]);
  assert.deepEqual(done.handledBy, handledBefore, 'an owner is not added to the staff who handled the client');
  const told = await notices(client.id, 'Details received');
  assert.equal(told.length, 1); assert.deepEqual(told[0].recipientIds, ['cryssa']);
  const after = (await ownerView.listOwnerClients(soa)).find(c => c.id === client.id);
  assert.equal(after.detailsRequest, null); assert.equal(after.status, 'Preparing proposal');
  assert.equal(await status(soa, body({ revision: done.revision })), 409, 'a second answer has nothing to answer');
  assert.equal(await mails(), mailsBefore);
  t.pass('The answer updates the fields (history keeps before/after), closes the request, returns it to staff, tells the asker; a second answer is refused');
}

// ---------- 3. Unit question and the re-run client review ----------
{
  const first = await intake('DOH Region 7', dh);                        // another agent already holds a DOH unit
  const bare = await intake('DOH', soa);                                  // "DOH" alone: held and missing its unit
  assert.equal(bare.clientReview.unit.organization, 'DOH');
  const owner2 = await intake('DOST', soa);                               // missing its unit, nothing else holds it
  await start(owner2.id);
  const asked = await askNow(owner2.id, cryssa, { items: ['employees'], note: 'Which unit?' }); // company is added by the server
  assert.deepEqual(asked.detailRequests.at(-1).items, ['company', 'employees']);
  assert.equal(asked.protection, undefined, 'a request for a missing unit does not start protection yet');
  await assert.rejects(clientService.assertClientReady(asked), e => /Which unit or office of DOST/.test(e.message), 'the block stays until the unit is given');
  const label = (await ownerView.listOwnerClients(soa)).find(c => c.id === owner2.id).detailsRequest.items;
  assert.equal(label[0].label, 'Account name with unit or office (e.g. DOST Region IV-A)'); assert.equal(label[0].value, 'DOST'); assert.equal(label[1].label, 'Regular employees');
  const request = (await ownerView.listOwnerClients(soa)).find(c => c.id === owner2.id).detailsRequest;
  const done = await ownerDetails.answerDetails(soa, { inquiryId: owner2.id, revision: request.revision, answers: { company: 'DOST Region IV-A', employees: '12' } });
  assert.equal(done.clientReview.unit, undefined); assert.equal(done.clientReview.state, 'clear');
  await clientService.assertClientReady(done);
  t.pass('A missing unit is asked for automatically (company pre-added, unit wording); answering it lifts the block');

  // The answer can put the inquiry on hold: the client review re-runs (duplicates and groups).
  const plain = await intake('Details Plain Co', soa);
  await start(plain.id);
  await askNow(plain.id, cryssa, { items: ['company'], note: 'Confirm the account name.' });
  const rev = (await ownerView.listOwnerClients(soa)).find(c => c.id === plain.id).detailsRequest;
  // B1: registered work (this request started protection) must not be retitled into a client another agent holds: refused, nothing written.
  const before = await get(plain.id);
  for (const [label, company] of [['a related unit', 'DOH Region 8'], ['the same company', 'DOH Region 7']])
    await assert.rejects(ownerDetails.answerDetails(soa, { inquiryId: plain.id, revision: rev.revision, answers: { company } }), e => e.status === 409 && e.message === 'That name matches a client another agent holds. Contact franchising.', label);
  const untouched = await get(plain.id);
  assert.deepEqual([untouched.revision, untouched.fields.company, untouched.status, untouched.history.length, untouched.detailRequests.at(-1).answeredAt], [before.revision, 'Details Plain Co', 'Waiting for agent details', before.history.length, undefined]);
  assert.equal((await ownerView.listOwnerClients(soa)).find(c => c.id === plain.id).detailsRequest.revision, before.revision, 'the request stays open');
  const held = await ownerDetails.answerDetails(soa, { inquiryId: plain.id, revision: rev.revision, answers: { company: 'Details Plain Renamed Co' } });
  assert.equal(held.clientReview.state, 'clear'); assert.deepEqual(held.clientReview.matches, []); assert.equal(held.fields.company, 'Details Plain Renamed Co');
  t.pass('Registered work answered into a related unit or the same company another agent holds: 409 "Contact franchising", nothing written; an unrelated name is accepted');

  // A unit-less inquiry: the request starts no protection, so the answer is checked like a new request and held when another agent has the client.
  for (const [bare, answer, kind] of [['DICT', 'DOH Region 7', 'same company'], ['DFA', 'DOH Region 8', 'related unit']]) {
    const unitless = await intake(bare, soa);
    assert.equal(unitless.clientReview.unit.organization, bare);
    await start(unitless.id);
    const asked2 = await askNow(unitless.id, cryssa, { items: ['employees'], note: 'Which unit?' });
    assert.equal(asked2.protection, undefined); assert.equal(asked2.status, 'Waiting for agent details');
    const open = (await ownerView.listOwnerClients(soa)).find(c => c.id === unitless.id).detailsRequest;
    const answered = await ownerDetails.answerDetails(soa, { inquiryId: unitless.id, revision: open.revision, answers: { company: answer, employees: '9' } });
    assert.equal(answered.clientReview.state, 'duplicate', kind); assert.ok(answered.clientReview.matches.some(m => m.inquiryId === first.id), kind);
    assert.equal(answered.clientReview.matches.find(m => m.inquiryId === first.id).related === true, kind === 'related unit');
    assert.equal((await inquiryIndex.stateFor(answered)).state, 'duplicate'); assert.equal((await ownerView.listOwnerClients(soa)).find(c => c.id === unitless.id).status, 'Already protected');
  }
  t.pass('Unit-less inquiry: the request starts no protection; the owner\'s answer is held when another agent holds that client (exact or related unit)');
}

// ---------- 3b. Contract: order of the checks, request no longer open, unit still missing ----------
{
  const STALE = 'This client was updated while you were typing. Your answers are still here. Send again.', CLOSED = 'This request is no longer open.', NEED_UNIT = 'Add the unit or office, for example DOST Region IV-A.';
  const status = (who, input) => ownerDetails.answerDetails(who, input).then(() => null, e => [e.status, e.message]);
  const open = async company => { const c = await intake(company, soa); await start(c.id); await askNow(c.id, cryssa, { items: ['employees', 'address'], note: 'Needed.' }); return c; };

  // D1: stale revision beats a wrong key set; wrong keys with a current revision are 400.
  const one = await open('Details Order Co');
  const rev = (await get(one.id)).revision;
  assert.deepEqual(await status(soa, { inquiryId: one.id, revision: rev - 1, answers: { employees: '5' } }), [409, STALE], 'stale revision with the wrong key set is still a 409');
  assert.deepEqual(await status(soa, { inquiryId: one.id, revision: rev, answers: { employees: '5' } }), [400, 'Answer exactly the details that were requested.']);
  // staff replace the requested items: the owner's older answer is "send again", not a validation error
  await askNow(one.id, cryssa, { items: ['dependents'], note: 'Changed.' });
  assert.deepEqual(await status(soa, { inquiryId: one.id, revision: rev, answers: { employees: '5', address: 'x' } }), [409, STALE], 'items changed while typing');
  assert.equal((await get(one.id)).fields.employees, '20');
  t.pass('Stale revision or changed items: 409 "send again" before any check of the answer keys; 400 only for a current revision');

  // S2: no longer open after submit / approval / closure; the owner DTO drops the request.
  const closed = await open('Details Closed Co');
  const reqRev = (await get(closed.id)).revision;
  { const r = await get(closed.id); r.closure = { kind: 'declined', at: new Date().toISOString(), by: head.id, reason: 'Declined for the test run.' }; r.status = 'Declined'; r.revision += 1; await database.persist(r, reqRev); } // what every closure path ends in
  const afterClose = await get(closed.id);
  assert.ok(afterClose.detailRequests.at(-1).cancelledAt && afterClose.detailRequests.at(-1).cancelledReason, 'the open request is marked cancelled');
  assert.deepEqual(await status(soa, { inquiryId: closed.id, revision: afterClose.revision, answers: { employees: '5', address: 'x' } }), [409, CLOSED]);
  assert.equal((await ownerView.listOwnerClients(soa)).find(c => c.id === closed.id).detailsRequest, null);
  assert.equal((await get(closed.id)).fields.employees, '20', 'nothing written');
  // a request on a record that moved past the editable stages without a closure (approval queue): not answerable, DTO null
  const queued = await open('Details Queued Co');
  const q = await get(queued.id); q.status = 'Awaiting approval'; q.revision += 1; await database.persist(q, q.revision - 1);
  const queuedNow = await get(queued.id);
  assert.ok(queuedNow.detailRequests.at(-1).cancelledAt, 'persist cancels an open request on a record that left the editable stages');
  assert.deepEqual(await status(soa, { inquiryId: queued.id, revision: queuedNow.revision, answers: { employees: '5', address: 'x' } }), [409, CLOSED]);
  assert.equal((await ownerView.listOwnerClients(soa)).find(c => c.id === queued.id).detailsRequest, null);
  // the DTO also hides a request that is still open in storage but not answerable (belt and braces)
  const raw = { ...queuedNow, detailRequests: queuedNow.detailRequests.map(r => ({ ...r, cancelledAt: undefined, cancelledReason: undefined })) };
  assert.equal(ownerView.ownerClientDto(raw, { state: 'clear', matches: [], protection: null }).detailsRequest, null);
  t.pass('A request on a closed or submitted client is cancelled (reason and time), answering is 409 "no longer open", the owner DTO has detailsRequest null');

  // S8: the unit is still missing in the answer.
  const unit = await intake('DTI', soa); await start(unit.id);
  await askNow(unit.id, cryssa, { items: ['employees'], note: 'Which unit?' });
  const urev = (await get(unit.id)).revision;
  assert.deepEqual(await status(soa, { inquiryId: unit.id, revision: urev, answers: { company: 'DTI', employees: '9' } }), [400, NEED_UNIT]);
  assert.deepEqual(await status(soa, { inquiryId: unit.id, revision: urev, answers: { company: 'Department of Trade and Industry', employees: '9' } }), [400, NEED_UNIT]);
  const stillOpen = await get(unit.id);
  assert.deepEqual([stillOpen.revision, stillOpen.fields.company, stillOpen.detailRequests.at(-1).answeredAt], [urev, 'DTI', undefined]);
  assert.equal(await status(soa, { inquiryId: unit.id, revision: urev, answers: { company: 'DTI Region IV-A', employees: '9' } }), null);
  t.pass('A company answer that is still only the organization name: 400 "Add the unit or office ...", nothing written');
}

// ---------- 4. Route whitelists ----------
{
  assert.equal(guard.ownerRouteAllowed('POST', ['owner-details']), true);
  assert.equal(guard.ownerRouteAllowed('GET', ['owner-details']), false);
  for (const route of [['organizations'], ['organization-link'], ['organization-unlink'], ['organization-suggestions'], ['inquiries', 'x', 'request-details']]) { assert.equal(guard.ownerRouteAllowed('POST', route), false, route.join('/')); assert.equal(guard.ownerRouteAllowed('GET', route), false, route.join('/')); }
  for (const route of [['owner-details'], ['organizations'], ['organization-link']]) assert.equal(guard.itRouteAllowed('POST', route), false, 'IT ' + route.join('/'));
  assert.equal(guard.itRouteAllowed('GET', ['organizations']), false);
  t.pass('Owners may POST owner-details only; the organization routes and request-details stay closed to them and to the IT Admin');
}

// ---------- 5. Inbox import is off unless RMC2_INBOX_IMPORT=on ----------
{
  const keep = { ...process.env };
  Object.assign(process.env, { RMC2_MAIL_MODE: 'smtp', RMC2_SMTP_USER: 'inbox@example.test', RMC2_SMTP_APP_PASSWORD: 'abcdabcdabcdabcd' });
  delete process.env.RMC2_INBOX_IMPORT;
  assert.equal(inbound.inboundConnected(), false); assert.equal(mailConfig.inboxImportOn(), false); assert.equal(mailConfig.mailStatus().inboxImport, false);
  assert.equal(await inbound.claimInboxCheck(), false, 'no automatic check');
  const checked = await inbound.checkInbox();
  assert.deepEqual([checked.added, checked.imported, checked.connected], [0, 0, false], 'the manual check reads nothing');
  assert.equal((await db.all("SELECT 1 FROM health_events WHERE service='inbox'")).length, 0, 'no inbox health row: off is not an error');
  for (const off of ['', 'off', '1', 'true', 'ON-ish']) { process.env.RMC2_INBOX_IMPORT = off; assert.equal(inbound.inboundConnected(), false, off); }
  process.env.RMC2_INBOX_IMPORT = ' On ';
  assert.equal(inbound.inboundConnected(), true); assert.equal(mailConfig.mailStatus().inboxImport, true);
  for (const key of Object.keys(process.env)) if (!(key in keep)) delete process.env[key];
  for (const key of ['RMC2_MAIL_MODE', 'RMC2_SMTP_USER', 'RMC2_SMTP_APP_PASSWORD', 'RMC2_INBOX_IMPORT']) { if (key in keep) process.env[key] = keep[key]; else delete process.env[key]; }
  assert.equal(mailConfig.mailStatus().inboxImport, false, 'local mail mode carries the flag too');
  t.pass('Inbox off by default: inboundConnected false, no check, no health row; only RMC2_INBOX_IMPORT=on turns it on; mail.inboxImport tells the UI');
}

console.log(t.checks.length + ' checks passed');
