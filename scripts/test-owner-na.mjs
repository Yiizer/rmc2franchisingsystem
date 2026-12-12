// Owner Submit inquiry: every field is answered; "N/A" means answered with nothing to fill (PO 2026-12-13).
// In-process tests (feedback-harness), throwaway SQLite dir, [TEST] fixtures, no mail.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import PizZip from 'pizzip';
import { setup } from './feedback-harness.mjs';

const t = await setup('owner-na');
const [service, detailItems, proposalFieldsMod, documents, ownerDetails, activity, database] = await Promise.all([
  'service', 'detail-items', 'proposal-fields', 'documents', 'owner-details', 'activity', 'database',
].map(t.load));

const cryssa = t.user('cryssa'), dh = t.user('division-head'), soa = t.user('soa');
const active = (await database.catalog()).filter(x => x.active);
assert.ok(active.length >= 1, 'catalog has an active template');
const REF = { referenceName: '[TEST] Maria Reference', referencePhone: '0917 555 7788' };

let seq = 0;
const fullOwnerFields = (company, extra = {}) => ({
  company,
  sector: 'Private',
  industry: 'Services',
  branch: 'Antipolo',
  address: '123 Ortigas Ave, Antipolo City',
  requestDate: '2026-12-13',
  agentName: '[TEST] Agent ' + (++seq),
  agentPhone: '0917' + String(3000000 + seq * 7919).slice(-7),
  contactName: 'Contact ' + company,
  contactEmail: 'contact' + seq + '@example.test',
  contactPhone: '0998' + String(4000000 + seq * 7919).slice(-7),
  contactPosition: 'HR Manager',
  addressee: 'Ms. Elena Cruz',
  addresseePosition: 'HR Director',
  requestedPlan: 'Group Plan',
  existingProvider: 'None yet',
  payment: 'Annual',
  employees: '25',
  dependents: '0',
  employeeAges: '22-55',
  dependentAges: 'N/A',
  hospitals: 'St. Luke’s',
  dental: 'Smile Dental',
  ...extra,
});

const submitOwner = (who, company, extraFields = {}, over = {}) =>
  service.intakeFields(who, { fields: fullOwnerFields(company, extraFields), idempotencyKey: randomUUID(), ...REF, ...over });
const fail400 = async (promise, label) => {
  try {
    await promise;
    assert.fail(`${label}: expected 400, got 200`);
  } catch (err) {
    if (err.code === 'ERR_ASSERTION') throw err;
    assert.equal(err.name === 'ZodError' ? 400 : err.status, 400, `${label}: expected 400, got ${err.status ?? err.name} (${err.message})`);
    return err;
  }
};

// ---------- 1. Blank field on owner submit -> 400 naming the field ----------
{
  const cases = [
    ['industry', 'Nature of business'],
    ['address', 'Address'],
    ['agentPhone', 'Agent mobile'],
    ['contactName', 'Client contact'],
    ['contactEmail', 'Client email'],
    ['contactPhone', 'Client mobile'],
    ['contactPosition', 'Client position'],
    ['addressee', 'Proposal addressee'],
    ['addresseePosition', 'Addressee position'],
    ['requestedPlan', 'Requested plan'],
    ['existingProvider', 'Existing provider'],
    ['payment', 'Payment schedule'],
    ['employees', 'Regular employees'],
    ['dependents', 'Dependents'],
    ['employeeAges', 'Employee age range'],
    ['dependentAges', 'Dependent age range'],
    ['hospitals', 'Preferred hospitals / clinics'],
    ['dental', 'Preferred dental clinics'],
    ['sector', 'Sector'],
    ['branch', 'Branch'],
    ['requestDate', 'Request date'],
  ];
  for (const [key, label] of cases) {
    const err = await fail400(submitOwner(soa, '[TEST] Missing ' + key, { [key]: '' }), key + ' blank');
    assert.ok(err.message.toLowerCase().includes(label.toLowerCase()), `${key} error "${err.message}" should name "${label}"`);
  }
  // Ambiguous non-N/A tokens are rejected on typed fields (only exact N/A in any case is accepted).
  for (const bad of ['na', 'n.a.', 'none']) {
    assert.equal(await t.status(submitOwner(soa, '[TEST] Bad Email ' + bad, { contactEmail: bad })), 400, `contactEmail="${bad}" -> 400`);
    assert.equal(await t.status(submitOwner(soa, '[TEST] Bad Phone ' + bad, { contactPhone: bad })), 400, `contactPhone="${bad}" -> 400`);
    assert.equal(await t.status(submitOwner(soa, '[TEST] Bad Num ' + bad, { dependents: bad })), 400, `dependents="${bad}" -> 400`);
    assert.equal(await t.status(submitOwner(soa, '[TEST] Bad Pay ' + bad, { payment: bad })), 400, `payment="${bad}" -> 400`);
  }
  t.pass('Owner submit with any blank field returns 400 naming the field; only exact N/A (any case) counts as N/A');
}

// ---------- 2. N/A forbidden for agentName, company, sector, branch, requestDate ----------
{
  for (const [key, val] of [['agentName', 'N/A'], ['agentName', 'n/a'], ['company', 'N/A'], ['sector', 'N/A'], ['branch', 'N/A'], ['requestDate', 'N/A']]) {
    await fail400(submitOwner(dh, '[TEST] NoNA ' + key + ' ' + val, { [key]: val }), `${key}="${val}"`);
  }
  const agentErr = await fail400(submitOwner(soa, '[TEST] Agent NA', { agentName: '  n/a  ' }), 'agentName="  n/a  "');
  assert.equal(agentErr.message, service.AGENT_NAME_MESSAGE);
  t.pass('N/A is refused (400) for agentName, company, sector, branch and requestDate');
}

// ---------- 3. N/A accepted in text, phone, email, number and payment; stored as '' + notApplicable ----------
let naRec;
{
  const created = await submitOwner(dh, '[TEST] NA Fields Co', {
    industry: 'n/a',
    agentPhone: '  N/A  ',
    contactEmail: 'n/A',
    contactPhone: 'N/a',
    payment: 'N/A',
    dependents: 'N/A',
    dependentAges: 'n/a',
    hospitals: 'N/A',
    dental: 'N/A',
  });
  naRec = await t.get(created.id);
  const expectedKeys = ['industry', 'agentPhone', 'contactEmail', 'contactPhone', 'payment', 'dependents', 'dependentAges', 'hospitals', 'dental'];
  assert.deepEqual([...(naRec.notApplicable || [])].sort(), [...expectedKeys].sort(), 'notApplicable lists exactly the N/A keys');
  for (const key of expectedKeys) {
    assert.equal(naRec.fields[key], '', `record.fields.${key} is blank`);
    assert.equal(naRec.source.fields[key], '', `source.fields.${key} is blank`);
  }
  assert.ok(!Object.values(naRec.fields).some(v => /^n\/a$/i.test((v || '').trim())), 'no raw N/A in record.fields');
  assert.ok(!Object.values(naRec.source.fields).some(v => /^n\/a$/i.test((v || '').trim())), 'no raw N/A in source.fields');
  assert.ok(!(naRec.source.cells || []).some(c => /^n\/a$/i.test((c.value || '').trim())), 'no raw N/A in source.cells');
  t.pass('N/A accepted in text, phone, email, number and payment; stored as "" in fields/source and tracked in notApplicable');
}

// ---------- 4. Two inquiries with contactPhone (and other contact fields) N/A and different companies do not match ----------
{
  const a = await submitOwner(soa, '[TEST] Distinct Alpha Corp', {
    contactPhone: 'N/A',
    contactEmail: 'N/A',
    contactName: 'N/A',
    addressee: 'N/A',
    addresseePosition: 'N/A',
    agentPhone: 'N/A',
  });
  const b = await submitOwner(dh, '[TEST] Distinct Beta Corp', {
    contactPhone: 'N/A',
    contactEmail: 'N/A',
    contactName: 'N/A',
    addressee: 'N/A',
    addresseePosition: 'N/A',
    agentPhone: 'N/A',
  });
  const recA = await t.get(a.id), recB = await t.get(b.id);
  assert.equal(recA.clientReview.state, 'clear', 'first inquiry is clear');
  assert.equal(recB.clientReview.state, 'clear', 'second inquiry with N/A contact fields does not match first');
  assert.deepEqual(recB.clientReview.matches || [], []);
  t.pass('Two inquiries with N/A contactPhone/contactEmail/contactName/addressee and different companies do not match');
}

// ---------- 5. proposalChecks raises no phone error for an N/A phone ----------
{
  const checks = proposalFieldsMod.proposalChecks(naRec.fields, naRec.source.fields, active[0]);
  const phoneErrors = checks.filter(c => c.kind === 'error' && (c.field === 'agentPhone' || c.field === 'contactPhone'));
  assert.deepEqual(phoneErrors, [], 'proposalChecks raises no phone error for N/A phones');
  t.pass('proposalChecks raises no phone error for N/A agentPhone and contactPhone');
}

// ---------- 6. Generated proposal text has no "N/A" ----------
{
  const template = active[0];
  const bytes = await documents.fillDocx(template, naRec.fields, true);
  const xml = new PizZip(bytes).file('word/document.xml').asText();
  assert.ok(!/\bN\/A\b/i.test(xml), 'generated proposal XML contains no N/A');
  t.pass('Generated proposal text contains no "N/A"');
}

// ---------- 7. Details-request missing logic skips N/A keys, yet staff can still request them and owner answer drops them ----------
{
  assert.equal(detailItems.isNotApplicable(naRec, naRec.fields, 'contactEmail'), true, 'isNotApplicable true for N/A blank key');
  assert.equal(detailItems.isNotApplicable(naRec, naRec.fields, 'company'), false, 'isNotApplicable false for answered key');
  const missing = detailItems.missingDetailKeys(naRec, naRec.fields);
  assert.deepEqual(missing, [], 'N/A keys are not counted as missing in missingDetailKeys');

  // If a non-N/A field is blank, missingDetailKeys still includes it.
  const partialFields = { ...naRec.fields, hospitals: '', existingProvider: '' };
  const missingWithBlank = detailItems.missingDetailKeys(naRec, partialFields);
  assert.ok(missingWithBlank.includes('existingProvider'), 'non-N/A blank field IS counted as missing');
  assert.ok(!missingWithBlank.includes('hospitals'), 'N/A blank field is NOT counted as missing');
  assert.ok(!missingWithBlank.includes('contactEmail'), 'N/A contactEmail is NOT counted as missing');

  // Staff can still explicitly request an N/A key.
  await activity.updateInquiryActivity(naRec.id, cryssa, await t.session(cryssa), { tab: randomUUID(), action: 'start' });
  const asked = await service.requestDetails(naRec.id, cryssa, {
    revision: (await t.get(naRec.id)).revision,
    items: ['contactEmail', 'dental'],
    note: 'Please check if the client has an email and dental preference now.',
  });
  assert.equal(asked.status, 'Waiting for agent details');
  assert.deepEqual(asked.detailRequests.at(-1).items, ['contactEmail', 'dental']);

  // Owner answers the details request -> answered keys are removed from notApplicable.
  const answered = await ownerDetails.answerDetails(dh, {
    inquiryId: naRec.id,
    revision: asked.revision,
    answers: { contactEmail: 'new.client@example.test', dental: 'Metro Dental' },
  });
  assert.equal(answered.fields.contactEmail, 'new.client@example.test');
  assert.equal(answered.fields.dental, 'Metro Dental');
  assert.ok(!answered.notApplicable.includes('contactEmail'), 'answered contactEmail removed from notApplicable');
  assert.ok(!answered.notApplicable.includes('dental'), 'answered dental removed from notApplicable');
  assert.ok(answered.notApplicable.includes('hospitals'), 'unanswered N/A keys stay in notApplicable');
  t.pass('Details-request missing logic skips N/A keys, still allows explicit requests, and owner answers drop them from notApplicable');
}

// ---------- 8. Staff saving a value removes the key from notApplicable ----------
{
  const current = await t.get(naRec.id);
  const saved = await service.saveDraft(naRec.id, cryssa, {
    revision: current.revision,
    fields: { ...current.fields, hospitals: 'Makati Medical Center', payment: 'Annual' },
    templateId: current.templateId,
    notes: '',
    email: current.email,
    emailOverrides: [],
  });
  assert.ok(!saved.notApplicable.includes('hospitals'), 'staff-filled hospitals removed from notApplicable');
  assert.ok(!saved.notApplicable.includes('payment'), 'staff-filled payment removed from notApplicable');
  assert.ok(saved.notApplicable.includes('dependents'), 'still-blank N/A key remains in notApplicable');

  // Fill every remaining N/A key -> notApplicable is cleared completely.
  const filledAll = { ...saved.fields };
  for (const key of saved.notApplicable) {
    filledAll[key] = key === 'agentPhone' || key === 'contactPhone' ? '09171234567' : key === 'dependents' ? '0' : 'Filled';
  }
  const done = await service.saveDraft(naRec.id, cryssa, {
    revision: saved.revision,
    fields: filledAll,
    templateId: saved.templateId,
    notes: '',
    email: saved.email,
    emailOverrides: [],
  });
  assert.equal(done.notApplicable, undefined, 'notApplicable is cleared once every N/A key is filled');
  t.pass('Staff saving a value drops that key from notApplicable (and deletes notApplicable when empty)');
}

// ---------- 9. Staff intake is unchanged (no N/A handling, optional fields still optional) ----------
{
  const minimal = await service.intakeFields(cryssa, {
    fields: { company: '[TEST] Staff Minimal Co', agentEmail: 'staff.min@example.test' },
    idempotencyKey: randomUUID(),
  });
  assert.equal(minimal.fields.company, '[TEST] Staff Minimal Co');
  assert.equal(minimal.notApplicable, undefined, 'staff minimal intake has no notApplicable');

  const literal = await service.intakeFields(cryssa, {
    fields: { company: '[TEST] Staff Literal NA Co', agentEmail: 'staff.na@example.test', hospitals: 'N/A' },
    idempotencyKey: randomUUID(),
  });
  assert.equal(literal.fields.hospitals, 'N/A', 'staff intake keeps literal text unchanged');
  assert.equal(literal.notApplicable, undefined, 'staff intake sets no notApplicable');
  t.pass('Staff intake is unchanged: optional fields remain optional and no N/A stripping happens');
}

console.log('\n' + t.checks.length + ' checks passed');
