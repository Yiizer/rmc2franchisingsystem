// PO, 2026-11-19: one branch per SOA, the inquiry branch from the account, and a Division Head who sees and acts on their division's SOA clients.
// SQLite, throwaway data dir (feedback-harness), no browser.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { setup } from './feedback-harness.mjs';

const t = await setup('soa-branch');
const [team, accounts, service, clientService, ownerView, rules, filesModule, guard] = await Promise.all(['division-team', 'accounts', 'service', 'client-service', 'owner-view', 'client-rules', 'file-store', 'scope-guard'].map(t.load));
const PW = t.PASSWORD, db = t.db, DAY = 86400000;
const head = t.user('emerson'), dhA = t.user('division-head'), soaSeed = t.user('soa');
const fresh = async id => (await t.database.allUsers()).find(u => u.id === id);
const patch = async (id, fn) => { const r = await t.get(id); fn(r); r.revision++; await db.run('UPDATE inquiries SET revision=?,data=? WHERE id=?', r.revision, JSON.stringify(r), id); return r; };
const typed = (company, branch = 'Taytay') => ({ fields: { company, sector: 'Private', industry: 'Services', branch, address: 'Antipolo City', requestDate: '2026-12-13', agentName: 'Typed Agent', agentPhone: '09175550001', contactName: 'Contact ' + company, contactEmail: 'c@example.test', contactPhone: '09175550002', contactPosition: 'HR', addressee: 'Contact ' + company, addresseePosition: 'HR', requestedPlan: 'Group Plan', existingProvider: 'None', payment: 'Annual', employees: '20', dependents: '0', employeeAges: '22-55', dependentAges: 'N/A', hospitals: 'St. Luke’s', dental: 'Smile Dental' }, idempotencyKey: randomUUID(), referenceName: '[TEST] Reference Person', referencePhone: '09175557788' });

// Another division: a Division Head and an SOA in Division 2.
const dhB = await fresh((await accounts.createAccount(head, { name: 'Division Head Two', username: 'dh.two', email: 'dh.two@rmc2.local', role: 'DivisionHead', position: 'Division Head', canApprove: false, division: 'Division 2', currentPassword: PW })).user.id);
const soaB = await fresh((await accounts.createAccount(head, { name: 'SOA Two', username: 'soa.two', email: 'soa.two@rmc2.local', role: 'SOA', position: 'SOA', canApprove: false, division: 'Division 2', currentPassword: PW })).user.id);

// ---------- 1. Branch on Add SOA ----------
let soaA;
{
  const base = { name: 'Branch SOA', username: 'branch.soa', email: 'branch.soa@rmc2.local', position: 'SOA', currentPassword: PW };
  assert.equal(await t.status(team.createSoa(dhA, base)), 400, 'a branch is required');
  assert.equal(await t.status(team.createSoa(dhA, { ...base, branch: 'Baguio' })), 400, 'another division’s branch is refused');
  assert.equal(await t.status(team.createSoa(dhA, { ...base, branch: 'Nowhere' })), 400, 'an unlisted branch is refused');
  const made = await team.createSoa(dhA, { ...base, branch: 'lipa 1' });
  assert.equal(made.user.branch, 'Lipa 1', 'stored as the listed name');
  soaA = await fresh(made.user.id);
  assert.equal(soaA.branch, 'Lipa 1'); assert.equal(soaA.division, 'Division 4');
  const list = await team.listTeam(dhA);
  assert.deepEqual(list.branches, ['Antipolo', 'Taytay', 'Lipa 1', 'Lipa 2', 'La Union']);
  assert.equal(list.members.find(m => m.id === soaA.id).branch, 'Lipa 1');
  assert.equal(list.members.find(m => m.id === soaSeed.id).branch, undefined, 'an SOA with no branch shows as not set');
  t.pass('Add SOA requires one branch of the Division Head’s own division; My team lists branches and shows “not set”');
}

// ---------- 2. SOA inquiry branch is locked from the account ----------
let beforeMove;
{
  const rec = await service.intakeFields(soaA, typed('Locked Branch Co', 'Antipolo'));
  assert.equal(rec.fields.branch, 'Lipa 1', 'the typed branch is replaced by the account’s');
  assert.equal(rec.fields.division, 'Division 4');
  assert.equal(rec.source.fields.branch, 'Antipolo', 'the typed text is kept on the source');
  const free = await service.intakeFields(soaSeed, typed('Free Branch Co', 'Taytay'));
  assert.equal(free.fields.branch, 'Taytay', 'no branch on the account: the typed branch stays (today’s behaviour)');
  beforeMove = rec;
  t.pass('An SOA’s inquiry takes the branch of their account; without one the typed branch stays');
}

// ---------- 3. Changing an SOA's branch affects only new inquiries ----------
{
  assert.equal(await t.status(team.setSoaBranch(dhA, soaA.id, { branch: 'Baguio' })), 400, 'another division’s branch is refused');
  assert.equal(await t.status(team.setSoaBranch(dhB, soaA.id, { branch: 'Baguio' })), 403, 'another division’s Division Head cannot move this SOA');
  assert.equal(await t.status(team.setSoaBranch(soaA, soaA.id, { branch: 'Taytay' })), 403, 'an SOA cannot change their own branch');
  assert.equal((await team.setSoaBranch(dhA, soaA.id, { branch: 'Taytay' })).user.branch, 'Taytay');
  soaA = await fresh(soaA.id);
  assert.equal((await t.get(beforeMove.id)).fields.branch, 'Lipa 1', 'an existing client keeps its branch');
  assert.equal((await service.intakeFields(soaA, typed('After Move Co'))).fields.branch, 'Taytay', 'a new inquiry uses the new branch');
  assert.equal(guard.ownerRouteAllowed('POST', ['my-team', soaA.id, 'branch']), true, 'the route is whitelisted for owner roles');
  t.pass('A Division Head can change an SOA’s branch; only new inquiries use it');
}

// ---------- 4. Division Head's own inquiry: they pick a branch ----------
{
  assert.equal(await t.status(service.intakeFields(dhA, typed('No Pick Co', ''))), 400, 'a Division Head must pick a branch');
  assert.equal(await t.status(service.intakeFields(dhA, typed('Wrong Pick Co', 'Baguio'))), 400, 'only their own division’s branches');
  const own = await service.intakeFields(dhA, typed('Head Pick Co', 'la union'));
  assert.equal(own.ownerId, dhA.id, 'the Division Head owns it'); assert.equal(own.fields.branch, 'La Union');
  t.pass('A Division Head’s own inquiry is theirs and uses a branch they pick from their division');
}

// ---------- 5. Visibility: Division Head sees division SOAs, never another division ----------
const soaBClient = await service.intakeFields(soaB, typed('Other Division Co', 'Baguio'));
{
  const seen = (await ownerView.listOwnerClients(dhA)).map(c => c.id);
  for (const r of (await db.all('SELECT data FROM inquiries')).map(row => JSON.parse(row.data))) {
    const owner = await fresh(r.ownerId || '');
    const shouldSee = !!owner && (owner.id === dhA.id || (owner.role === 'SOA' && owner.division === 'Division 4'));
    assert.equal(seen.includes(r.id), shouldSee, r.id + ' owned by ' + (r.ownerId || 'nobody'));
  }
  assert.equal(seen.includes(soaBClient.id), false);
  assert.deepEqual((await ownerView.listOwnerClients(soaA)).map(c => c.id).sort(), (await db.all('SELECT data FROM inquiries')).map(row => JSON.parse(row.data)).filter(r => r.ownerId === soaA.id).map(r => r.id).sort(), 'an SOA sees only their own');
  const dto = (await ownerView.listOwnerClients(dhA)).find(c => c.id === beforeMove.id);
  assert.equal(dto.submittedBy, soaA.name); assert.equal(dto.branch, 'Lipa 1'); assert.equal(dto.mine, false);
  assert.equal(await t.status(ownerView.ownerClient(dhA, soaBClient.id)), 404, 'another division’s client is not found');
  assert.equal(await t.status(ownerView.ownerClient(soaA, (await service.intakeFields(soaSeed, typed('Peer Co'))).id)), 404, 'an SOA cannot open another SOA’s client');
  assert.equal((await ownerView.ownerClient(dhA, beforeMove.id)).id, beforeMove.id);
  const boot = await ownerView.ownerBootstrap(dhA);
  assert.deepEqual(boot.user.branches, ['Antipolo', 'Taytay', 'Lipa 1', 'Lipa 2', 'La Union']);
  assert.equal((await ownerView.ownerBootstrap(soaA)).user.branch, 'Taytay');
  t.pass('A Division Head sees their own and their SOAs’ clients (with submitter and branch); never another division; an SOA only their own');
}

// ---------- 6. Division Head files a progress report on an SOA's client ----------
{
  const key = 'generated/' + randomUUID() + '.pdf'; await filesModule.files().put(key, Buffer.from('%PDF-1.4\nproposal\n%%EOF'), { contentType: 'application/pdf' });
  const at = new Date().toISOString();
  await patch(beforeMove.id, r => {
    r.status = 'Sent'; r.clientReview = { state: 'clear', checkedAt: at, matches: [] };
    r.submissions = [{ version: 1, at, submittedBy: 'cryssa', fields: r.fields, email: r.email, emailOverrides: [], generated: { id: 'g1', templateId: 't', sourceHash: 'h', pdf: key, docx: 'x', filename: 'Proposal', generatedAt: at, preparedBy: 'cryssa', fingerprint: 'f', fields: r.fields, pageCount: 1 }, notes: '', warnings: [], decision: { action: 'approve', actorId: 'zeo', at, note: '', flags: [] }, delivery: { id: 'd1', at, mode: 'local-test', file: '' } }];
    r.protection = { startedAt: new Date(Date.now() - 10 * DAY).toISOString(), activityAt: new Date(Date.now() - 10 * DAY).toISOString(), expiresAt: new Date(Date.now() + 20 * DAY).toISOString(), ...rules.protectedAgent(r, r.fields), activityKind: 'proposal' };
  });
  const before = await t.get(beforeMove.id);
  assert.equal(await t.status(clientService.addProgressReport(beforeMove.id, dhB, { summary: 'Met the HR head with the SOA.', reference: 'Visit 11/18' })), 404, 'another division’s Division Head is refused');
  const filed = await clientService.addProgressReport(beforeMove.id, dhA, { summary: 'Met the HR head with the SOA.', reference: 'Visit 11/19' });
  assert.equal(filed.ownerId, soaA.id, 'ownerId unchanged'); assert.deepEqual(filed.protection, before.protection, 'protection unchanged');
  assert.deepEqual(filed.ownerAgent, before.ownerAgent, 'agent details unchanged');
  assert.equal(filed.progressReports.at(-1).submittedBy, dhA.id);
  assert.match(filed.history.at(-1).action, new RegExp('on behalf of ' + soaA.name));
  assert.equal((await ownerView.ownerProposalFile(dhA, beforeMove.id)).storage, key, 'the Division Head can open the sent proposal');
  t.pass('A Division Head can file a progress report on their SOA’s client; owner, agent and protection stay the SOA’s; history says “on behalf of”');
}

// ---------- 7. Light is the default theme ----------
{
  const script = await readFile('app/theme-script.ts', 'utf8');
  assert.match(script, /==='dark'\?'dark':'light'/, 'only a saved "dark" turns dark on');
  assert.doesNotMatch(script, /prefers-color-scheme/, 'the device setting is no longer followed');
  t.pass('Light is the default theme; dark only when chosen');
}

console.log('\n' + t.checks.length + ' checks passed');
