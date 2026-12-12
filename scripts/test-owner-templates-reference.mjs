// Portal round task 5 (PO, 2026-12-10; updated 2026-12-12): owner template picker (no Templates tab), preferred template on Submit inquiry, and the
// staff-only character reference (name + Philippine mobile number). Throwaway SQLite dir (feedback-harness), [TEST] fixtures, no mail.
// Optional route checks need a server on an isolated QA data dir (never .data, never port 5173):
//   RMC2_DATA_DIR=$PWD/test-results/owner-templates/qa-data RMC2_SEED_DEMO=1 node node_modules/next/dist/bin/next start -p 5190 -H 127.0.0.1
//   RMC2_TEST_URL=http://127.0.0.1:5190 node scripts/test-owner-templates-reference.mjs
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import PizZip from 'pizzip';
import { setup } from './feedback-harness.mjs';

const t = await setup('owner-templates');
const [service, ownerView, guard, detailItems, rules, documents, activity, database, forms] = await Promise.all(['service', 'owner-view', 'scope-guard', 'detail-items', 'client-rules', 'documents', 'activity', 'database', 'forms'].map(t.load));
const { db } = t, cryssa = t.user('cryssa'), dh = t.user('division-head'), soa = t.user('soa'), admin = t.user('admin');
const active = (await database.catalog()).filter(x => x.active);
assert.ok(active.length >= 2, 'the catalog has templates to choose from');
const [first, second] = active;
const REF = { referenceName: '[TEST] Maria Reference', referencePhone: '0917 555 7788' };
let n = 0;
const values = (company, extra = {}) => ({ company, sector: 'Private', industry: 'Services', address: 'Antipolo City', branch: 'Antipolo', requestDate: '2026-12-10', agentName: 'Agent', agentPhone: '0917000' + String(3000 + ++n), contactName: 'Contact ' + company, contactEmail: 'c@example.test', contactPhone: '09175550002', contactPosition: 'Owner', addressee: 'Addressee ' + company, addresseePosition: 'Manager', requestedPlan: 'Group Plan', existingProvider: 'None', payment: 'Annual', employees: '20', dependents: '0', employeeAges: '22-55', dependentAges: 'N/A', hospitals: 'St. Luke’s', dental: 'Smile Dental', ...extra });
const submit = (who, company, over = {}, extra = {}) => service.intakeFields(who, { fields: values(company, extra), idempotencyKey: randomUUID(), ...REF, ...over });

// ---------- 1. Owner sees names and descriptions only ----------
{
  const list = await ownerView.ownerTemplates();
  assert.equal(list.length, active.length, 'every active template, nothing else');
  for (const item of list) {
    assert.deepEqual(Object.keys(item).sort(), ['description', 'family', 'id', 'name', 'variant'], 'exactly id, name, family, variant, description');
    assert.ok(item.name && item.description && typeof item.description === 'string');
  }
  assert.ok(!list.some(item => !active.some(x => x.id === item.id)), 'no inactive template');
  const json = JSON.stringify(list);
  for (const secret of ['sourceId', 'sourceHash', 'sourceName', 'docx', '"text"', 'placeholders', 'storage', '"file"']) assert.ok(!json.includes(secret), 'no ' + secret);
  for (const x of active) { assert.ok(!json.includes(x.sourceHash)); assert.ok(!json.includes(x.sourceName)); if (x.text) assert.ok(!json.includes(x.text.slice(0, 40))); }
  assert.ok(!list.some(item => /preview/i.test(item.description)), 'no description tells owners to preview');
  t.pass('Owner sees names and descriptions only (no sourceId, docx, text, hashes or paths)');
}

// ---------- 1b. Owner Templates tab/page is gone (PO, 2026-12-12) ----------
{
  assert.equal(existsSync('app/operations-owner-templates.tsx'), false, 'operations-owner-templates.tsx is deleted');
  const ownerApp = readFileSync('app/operations-owner-app.tsx', 'utf8');
  assert.equal(ownerApp.includes('operations-owner-templates'), false, 'OwnerApp does not import OwnerTemplates');
  assert.equal(/['"]Templates['"]/.test(ownerApp), false, 'OwnerApp has no Templates route');
  assert.equal(/a\s*===\s*['"]templates['"]/.test(ownerApp), false, '#templates falls back to My Clients');
  const shell = readFileSync('app/operations-shell.tsx', 'utf8');
  assert.equal(/item\(\s*['"]Templates['"]/.test(shell), false, 'owner sidebar has no Templates nav item');
  assert.equal(/onGo\(\s*['"]Templates['"]\s*\)/.test(shell), false, 'phone Account menu has no Templates item');
  assert.equal(/['"]Templates['"]/.test(shell), false, 'shell has no owner Templates active check');
  t.pass('Owner Templates page, route, hash and nav entries are removed while GET my-templates remains');
}

// ---------- 2. Route whitelist: my-templates for owners; every template file/preview route refused for owners ----------
{
  assert.equal(guard.ownerRouteAllowed('GET', ['my-templates']), true);
  assert.equal(guard.ownerRouteAllowed('POST', ['my-templates']), false);
  assert.equal(guard.ownerRouteAllowed('GET', ['my-templates', 'x']), false);
  for (const [method, route] of [['GET', ['source', first.id]], ['GET', ['template-stage', 'x']], ['GET', ['template-history']], ['GET', ['email-templates']], ['POST', ['proposal-preview']], ['POST', ['custom-document']], ['POST', ['template-upload']], ['POST', ['template-publish']], ['POST', ['template-active']]])
    assert.equal(await t.status((async () => guard.assertOwnerScopedRoute(soa, method, route))()), 403, method + ' ' + route.join('/') + ' refused for owners');
  assert.equal(await t.status((async () => guard.assertItAdminRoute(admin, 'GET', ['my-templates']))()), 403, 'the IT Admin cannot reach my-templates');
  t.pass('my-templates is whitelisted for owners only; template source, stage, history, preview and upload routes answer 403 for owners; Admin 403');
}

// ---------- 3. Character reference: required, validated, stored apart from fields ----------
let owned;
{
  for (const [name, over] of [['no reference at all', { referenceName: undefined, referencePhone: undefined }], ['no name', { referenceName: undefined }], ['no phone', { referencePhone: undefined }], ['blank name', { referenceName: '  ' }], ['one-letter name', { referenceName: 'A' }], ['121-character name', { referenceName: 'x'.repeat(121) }]])
    assert.equal(await t.status(submit(soa, 'Ref Missing Co ' + name, over)), 400, name + ' -> 400');
  t.pass('Owner submit without a (valid) reference gives 400');
  for (const phone of ['9'.repeat(60), '12345', 'abc', '09ab5557788', '(02) 8123 4567', '02 8123 4567', '032 234 5678', '0917 555 77']) {
    const err = await submit(soa, 'Bad Phone Co ' + (++n), { referencePhone: phone }).catch(e => e);
    assert.equal(err.status ?? 400, 400, phone + ' -> 400'); assert.ok(err.message, phone);
    assert.equal(err.message, "Enter the reference's Philippine mobile number.", 'the ruled message for ' + phone);
  }
  t.pass('Bad phone and landline reference give 400 with "Enter the reference\'s Philippine mobile number."');
  const before = (await db.get('SELECT COUNT(*) n FROM inquiries')).n;
  assert.equal(await t.status(submit(soa, 'Extra Key Co', { referenceEmail: 'x@y.z' })), 400, 'unknown top-level key');
  assert.equal((await db.get('SELECT COUNT(*) n FROM inquiries')).n, before, 'refused submissions create nothing');

  owned = await submit(dh, 'Ref Stored Co', { referencePhone: '+63 917-555-7788', referenceName: '  [TEST] Maria   Reference  ' });
  const rec = await t.get(owned.id);
  assert.equal(rec.reference.phone, '9175557788', 'the national number is stored');
  assert.equal(rec.reference.name.replace(/\s+/g, ' ').trim(), rec.reference.name, 'name is tidied');
  assert.ok(rec.reference.name.startsWith('[TEST] Maria') && rec.reference.at && rec.reference.by === (rec.ownerId), 'name, time and who gave it');
  assert.ok(!('referenceName' in rec.fields) && !('referencePhone' in rec.fields), 'not in record.fields');
  assert.ok(!JSON.stringify(rec.source).includes('Maria') && !JSON.stringify(rec.source).includes('9175557788'), 'not in the source form');
  assert.ok(rec.history.some(h => /character reference/i.test(h.action)) && !rec.history.some(h => h.action.includes('Maria') || h.action.includes('9175557788')), 'audited without the personal data');
  t.pass('The reference is stored as record.reference {name, phone, at, by} (national number), audited, and kept out of fields and source');

  // Staff do not give a reference or a preference through the typed form.
  assert.equal(await t.status(service.intakeFields(cryssa, { fields: { ...values('Staff Ref Co'), agentEmail: 'a@example.com' }, idempotencyKey: randomUUID(), ...REF })), 400, 'staff cannot attach a reference');
  const plain = await service.intakeFields(cryssa, { fields: { ...values('Staff Plain Co'), agentEmail: 'a@example.com' }, idempotencyKey: randomUUID() });
  assert.equal((await t.get(plain.id)).reference, undefined, 'staff entries need no reference');
  t.pass('Staff entries need no reference and cannot attach one');
}

// ---------- 3b. Every owner path needs the reference: the file upload (intake) too ----------
{
  const xlsx = async company => new File([new Uint8Array(await forms.sampleForm(values(company)))], company + '.xlsx');
  const before = (await db.get('SELECT COUNT(*) n FROM inquiries')).n;
  assert.equal(await t.status(service.intake(soa, await xlsx('File No Ref Co'), '')), 400, 'owner file upload without a reference -> 400');
  assert.equal(await t.status(service.intake(soa, await xlsx('File Bad Ref Co'), '', { extras: { referenceName: 'Ana', referencePhone: '(02) 8123 4567' } })), 400, 'landline -> 400');
  assert.equal((await db.get('SELECT COUNT(*) n FROM inquiries')).n, before, 'nothing created');
  const ok = await service.intake(soa, await xlsx('File With Ref Co'), '', { extras: { referenceName: '[TEST] Ana Reference', referencePhone: '09175557788', preferredTemplateId: first.id } });
  const rec = await t.get(ok.id);
  assert.equal(rec.reference.phone, '9175557788'); assert.equal(rec.templateId, first.id); assert.ok(!('referenceName' in rec.fields));
  assert.equal(await t.status(service.intake(cryssa, await xlsx('Staff File Co'), 'a@example.com', { extras: { referenceName: 'Ana', referencePhone: '09175557788' } })), 400, 'staff cannot attach one');
  assert.equal((await t.get((await service.intake(cryssa, await xlsx('Staff File Plain Co'), 'a@example.com')).id)).reference, undefined, 'staff imports need none');
  t.pass('The file upload path enforces the reference for owners and is unchanged for staff');
}

// ---------- 4. Reference is staff-only: not in the owner DTO, the details request, the proposal or identity matching ----------
{
  const rec = await t.get(owned.id);
  const dto = JSON.stringify(await ownerView.ownerClient(t.user(rec.ownerId), owned.id)) + JSON.stringify(await ownerView.listOwnerClients(t.user(rec.ownerId))) + JSON.stringify(await ownerView.ownerBootstrap(t.user(rec.ownerId)));
  for (const secret of ['Maria', '9175557788', '917 555', 'reference']) assert.ok(!dto.toLowerCase().includes(secret.toLowerCase()), 'owner DTO has no ' + secret);
  t.pass('The reference is not in the owner DTO');

  for (const key of ['referenceName', 'referencePhone', 'reference']) assert.ok(!detailItems.DETAIL_ITEM_KEYS.includes(key), key + ' is not a requestable detail');
  assert.ok(!detailItems.DETAIL_ITEMS.some(item => /character|reference/i.test(item.key + ' ' + item.label)), 'no details-request item mentions it');
  await activity.updateInquiryActivity(owned.id, cryssa, await t.session(cryssa), { tab: randomUUID(), action: 'start' });
  assert.equal(await t.status(service.requestDetails(owned.id, cryssa, { revision: (await t.get(owned.id)).revision, items: ['referencePhone'], note: 'Please send it.' })), 400, 'staff cannot request it from the owner');
  t.pass('The reference is not offered in the details-request items and cannot be requested');

  const same = [rec].map(r => rules.clientIdentityKeys(r)).flat();
  assert.ok(!JSON.stringify(same).includes('Maria') && !JSON.stringify(same).includes('9175557788'), 'identity keys carry no reference');
  const a = await submit(soa, 'Alpha Shared Reference Co', {}, { contactName: 'Person One', addressee: 'Person One', contactEmail: 'one@example.test', agentPhone: '09171110001' });
  const b = await submit(soa, 'Omega Unrelated Trading', {}, { contactName: 'Somebody Else', addressee: 'Somebody Else', contactEmail: 'two@example.test', agentPhone: '09172220002' });
  assert.equal((await t.get(a.id)).clientReview.state, 'clear'); assert.equal((await t.get(b.id)).clientReview.state, 'clear', 'a shared reference number does not hold the second inquiry');
  assert.deepEqual((await t.get(b.id)).clientReview.matches || [], []);
  t.pass('Reference is not in clientIdentityKeys: two inquiries sharing only a reference are not held as duplicates');

  const template = active[0];
  const bytes = await documents.fillDocx(template, (await t.get(owned.id)).fields, true);
  const xml = new PizZip(bytes).file('word/document.xml').asText();
  assert.ok(!xml.includes('Maria') && !xml.includes('9175557788') && !xml.includes('917 555 7788'), 'the proposal text has no reference');
  t.pass('The reference is not in the generated proposal text');
}

// ---------- 5. Preferred template ----------
{
  for (const bad of ['nope', 'x'.repeat(101)]) assert.equal(await t.status(submit(soa, 'Bad Pref Co ' + (++n), { preferredTemplateId: bad })), 400, 'preferredTemplateId ' + JSON.stringify(bad).slice(0, 20));
  const err = await submit(soa, 'Bad Pref Co ' + (++n), { preferredTemplateId: 'nope' }).catch(e => e);
  assert.equal(err.message, 'Choose one of the listed templates.');
  const none = await submit(soa, 'No Pref Co'); assert.equal((await t.get(none.id)).templateId, '', 'no preference leaves the template empty');
  const blank = await submit(soa, 'Blank Pref Co', { preferredTemplateId: '' }); assert.equal((await t.get(blank.id)).templateId, '', 'an empty value means No preference');
  const picked = await submit(soa, 'Pref Co', { preferredTemplateId: first.id });
  const rec = await t.get(picked.id);
  assert.equal(rec.templateId, first.id, 'the preference pre-selects the template');
  assert.ok(rec.history.some(h => h.action === 'Owner prefers template ' + first.name), 'audited: Owner prefers template <name>');
  assert.equal(JSON.stringify(await ownerView.ownerClient(soa, picked.id)).includes(first.sourceId), false);
  t.pass('A valid preference pre-selects record.templateId and is audited; invalid ones give 400; "No preference" leaves it empty');

  // An inactive template cannot be preferred.
  const inactive = (await database.catalog()).find(x => !x.active);
  if (inactive) assert.equal(await t.status(submit(soa, 'Inactive Pref Co', { preferredTemplateId: inactive.id })), 400, 'inactive template refused');

  // Staff can change it with the usual control, and still see the owner's choice until they do.
  await activity.updateInquiryActivity(picked.id, cryssa, await t.session(cryssa), { tab: randomUUID(), action: 'start' });
  const current = await t.get(picked.id);
  const changed = await service.saveDraft(picked.id, cryssa, { revision: current.revision, fields: current.fields, templateId: second.id, notes: '', email: current.email, emailOverrides: [] });
  assert.equal(changed.templateId, second.id, 'staff change the template');
  assert.ok(changed.history.some(h => h.changes?.some(c => c.field === 'Proposal template' && c.before === first.id && c.after === second.id)));
  assert.equal(changed.preferredTemplateId, undefined, 'choosing another template settles the preference');
  t.pass('Staff can change the preferred template with the existing template control');

  // The preference stays (and the step reads "Choose a proposal") until staff change the template or move on to preparing.
  const workProgress = await import(new URL('work-progress.mjs', 'file://' + t.out + '/').href);
  const p2 = await submit(soa, 'Pref Keep Co', { preferredTemplateId: first.id });
  await activity.updateInquiryActivity(p2.id, cryssa, await t.session(cryssa), { tab: randomUUID(), action: 'start' });
  let cur = await t.get(p2.id);
  assert.equal(workProgress.nextWorkAction(cur), 'Choose a proposal', 'a preference alone is not a choice');
  const save = async (over = {}) => { cur = await t.get(p2.id); return service.saveDraft(p2.id, cryssa, { revision: cur.revision, fields: cur.fields, templateId: first.id, notes: 'n' + Math.random(), email: cur.email, emailOverrides: [], ...over }); };
  assert.equal((await save()).preferredTemplateId, first.id, 'a plain save of the same template keeps the preference');
  assert.equal((await save({ checkpoint: { step: 1, paused: false } })).preferredTemplateId, first.id, 'still on the template step');
  assert.equal((await save({ checkpoint: { step: 2, paused: false } })).preferredTemplateId, undefined, 'moving on to preparing settles it');
  t.pass('The preference is cleared only when staff change the template or move past the template step');
}

// ---------- 6. Route checks against a running QA server (optional) ----------
const base = process.env.RMC2_TEST_URL || '';
if (base) {
  assert.ok(!/:5173(\/|$)/.test(base), 'never the working server');
  const signIn = async email => { const r = await fetch(base + '/api/operations/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password: database.LOCAL_PASSWORD }) }); assert.equal(r.status, 200, 'sign in ' + email); return r.headers.get('set-cookie').split(';')[0]; };
  const get = async (cookie, route) => { const r = await fetch(base + '/api/operations/' + route, { headers: { cookie } }); let body; try { body = await r.clone().json(); } catch { body = null; } return { status: r.status, body }; };
  const owner = await signIn('soa@rmc2.local'), head = await signIn('divisionhead@rmc2.local'), staff = await signIn('cryssa@rmc2.local'), boss = await signIn('emerson@rmc2.local'), it = await signIn('admin@rmc2.local');
  for (const cookie of [owner, head]) {
    const r = await get(cookie, 'my-templates'); assert.equal(r.status, 200);
    const list = r.body.templates ?? r.body; assert.ok(Array.isArray(list) && list.length > 0);
    for (const item of list) assert.deepEqual(Object.keys(item).sort(), ['description', 'family', 'id', 'name', 'variant']);
  }
  for (const cookie of [staff, boss, it]) assert.equal((await get(cookie, 'my-templates')).status, 403, 'staff and Admin get 403 on my-templates');
  const id = ((await get(owner, 'my-templates')).body.templates ?? (await get(owner, 'my-templates')).body)[0].id;
  for (const route of ['source/' + id, 'template-stage/' + id, 'template-history']) assert.ok([403, 404].includes((await get(owner, route)).status), 'owner refused on ' + route);
  assert.equal((await get(staff, 'source/' + id)).status, 200, 'staff still download the template source');
  const send = async (cookie, extra) => { const f = new FormData(); f.set('file', new Blob([new Uint8Array(await forms.sampleForm(values('Http File Co ' + (++n))))]), 'form.xlsx'); for (const [k, v] of Object.entries(extra)) f.set(k, v); const r = await fetch(base + '/api/operations/intake', { method: 'POST', headers: { cookie }, body: f }); return r.status; };
  assert.equal(await send(owner, {}), 400, 'owner POST intake without a reference -> 400');
  assert.equal(await send(owner, { referenceName: '[TEST] Ana', referencePhone: '12345' }), 400);
  assert.equal(await send(owner, { referenceName: '[TEST] Ana Reference', referencePhone: '09175557788' }), 201, 'with a valid reference -> 201');
  assert.equal(await send(staff, { sender: 'agent@example.test' }), 201, 'staff upload needs no reference');
  t.pass('HTTP: my-templates 200 for owners with {id,name,family,variant,description} only; 403 for staff, Head and Admin; template file routes refuse owners');
} else console.log('SKIP route checks (set RMC2_TEST_URL to a QA server)');

console.log(t.checks.length + ' checks passed');
