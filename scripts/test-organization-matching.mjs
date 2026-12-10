// Organization list (PO 2026-12-10): which organization an account name belongs to, and when its unit is missing. Pure rules, nothing
// touches a database beyond the harness's throwaway one. Made-up companies only.
import assert from 'node:assert/strict';
import { setup } from './feedback-harness.mjs';

const t = await setup('organization-matching');
const [orgs, rules, store] = await Promise.all(['organizations', 'client-rules', 'organization-store'].map(t.load));
const list = orgs.DEFAULT_ORGANIZATIONS;
const match = (name, l = list) => orgs.matchOrganization(name, l);
const idOf = (name, l = list) => match(name, l)?.organization.id ?? null;

// ---- the default list: public department names only ----
assert.equal(list.organizations.length, 22);
assert.ok(list.organizations.every(o => o.members.length === 0 && o.id.startsWith('org-') && o.names.length >= 1));
assert.ok(list.organizations.every(o => /^(?:[A-Za-z]{2,6}|Department of Agriculture)$/.test(o.name)), 'names are acronyms or the one full name');
assert.equal(list.organizations.find(o => o.id === 'org-deped').sector, 'DepEd');
for (const key of ['dost', 'deped', 'doh', 'dpwh', 'dilg', 'denr', 'dole', 'dti', 'dswd', 'dict', 'dof', 'dbm', 'dotr', 'doe', 'dfa', 'dnd', 'doj', 'dot', 'dhsud', 'dar', 'dmw', 'da']) assert.ok(list.organizations.some(o => o.id === 'org-' + key), key);
t.pass('The default list holds the 22 public department names, no members');

// ---- names and units ----
assert.deepEqual([match('DOST').organization.id, match('DOST').unitMissing], ['org-dost', true]);
assert.equal(match('  DOST.  ').unitMissing, true);
assert.equal(match('Department of Science and Technology').unitMissing, true);
assert.equal(match('The DOST Philippines').unitMissing, true, 'filler words are dropped');
assert.equal(match('Republic of the Philippines Department of Science and Technology').unitMissing, true);
for (const unit of ['DOST Region IV-A', 'DOST Central Office', 'Department of Science and Technology Region III', 'DOST PAGASA']) { assert.equal(idOf(unit), 'org-dost', unit); assert.equal(match(unit).unitMissing, false, unit); }
assert.equal(idOf('DepEd Division of Batangas'), 'org-deped');
assert.equal(match('Department of Education').unitMissing, true);
assert.equal(match('Department of Agriculture').unitMissing, true);
assert.equal(match('Department of the Interior and Local Government').unitMissing, true);
assert.equal(match('Department of Interior and Local Government').organization.id, 'org-dilg', 'the "the" is optional');
assert.equal(idOf('Dostoevsky Foods Inc'), null, 'whole words only');
assert.equal(idOf('Da Vinci Studio'), null, 'a 2-letter name never matches');
assert.equal(idOf('Harbor Logistics Corporation'), null);
assert.equal(match(''), null); assert.equal(match('   '), null); assert.equal(match('N/A'), null);
t.pass('Names match as whole words; only the bare name (filler words aside) is "unit missing"; anything more is a unit');

// ---- members, longest name, short names ----
const custom = { organizations: [
  { id: 'org-health', name: 'Made Up Health', sector: 'Private', names: ['Made Up Health Group'], members: [] },
  { id: 'org-health-services', name: 'Made Up Health Services', sector: 'Private', names: [], members: [] },
  { id: 'org-acme', name: 'Acme', sector: 'Private', names: ['Acme Holdings'], members: [{ key: 'north star supermarket lipa', name: 'North Star Supermarket Lipa', linkedBy: 'emerson', linkedAt: '2026-12-10T00:00:00.000Z' }] },
  { id: 'org-short', name: 'AB', sector: 'Private', names: ['AB'], members: [] },
] };
assert.equal(idOf('Made Up Health Services Lipa', custom), 'org-health-services', 'the longest matching name wins');
assert.equal(idOf('Made Up Health Lipa', custom), 'org-health');
assert.deepEqual([match('North Star Supermarket Lipa', custom).organization.id, match('North Star Supermarket Lipa', custom).unitMissing], ['org-acme', false], 'a linked member matches and never lacks a unit');
assert.equal(match('NORTH STAR  supermarket, Lipa', custom).organization.id, 'org-acme', 'members match on the normalized key');
assert.equal(idOf('AB Trading', custom), null, 'names under 3 characters never match');
assert.equal(match('Acme Holdings Inc.', custom).unitMissing, false);
assert.equal(match('Acme', custom).unitMissing, true);
assert.equal(match('Anything', undefined), null);
t.pass('Members beat names, the longest name wins, short names never match');

// ---- short acronyms (3-4 letters, one word) match only in capitals (PO 2026-12-10) ----
for (const [text, id] of [['DOLE Region IV', 'org-dole'], ['DOLE', 'org-dole'], ['Region IV - DOLE Office', 'org-dole'], ['DOTr Region 3', 'org-dotr'], ['DOTR Region 3', 'org-dotr'], ['DOH Region 7', 'org-doh'], ['DOT Region 2', 'org-dot'], ['DepEd Division of Batangas', 'org-deped'], ['DEPED Division of Batangas', 'org-deped'], ['Department of Labor and Employment Region 4', 'org-dole'], ['department of science and technology region 4', 'org-dost'], ['Dole-DOLE Hybrid', 'org-dole']])
  assert.equal(idOf(text), id, text);
for (const text of ['Dole Philippines Inc', 'dole philippines', 'Polka Dot Corp', 'John Doe Trading', 'Doe Farms', 'Dot Matrix Printing', 'Doh! Bakery', 'Dost Trading'])
  assert.equal(idOf(text), null, text);
assert.equal(match('DOLE Philippines').unitMissing, true, 'filler words aside the capitalised name is the whole account');
assert.equal(match('Dole Philippines'), null);
for (const text of ['  dost.  ', 'dost', 'Dole', 'deped']) assert.deepEqual([match(text)?.organization.id, match(text)?.unitMissing], [text.trim().toLowerCase().startsWith('dost') ? 'org-dost' : text.toLowerCase() === 'dole' ? 'org-dole' : 'org-deped', true], 'the whole account name in any case is the organization with no unit: ' + text);
// the listed spelling counts too (a mixed-case acronym is written the way the list has it), and a non-acronym name keeps matching in any case
assert.equal(idOf('DOTr'), 'org-dotr'); assert.equal(idOf('Dotr Logistics'), null);
assert.equal(idOf('depED Batangas'), 'org-deped', '5-letter names are not acronyms under this rule');
assert.equal(idOf('John DOE Trading'), 'org-doe', 'a capitalised DOE is taken as the department: supervisors can exclude the company');
t.pass('A 3-4 letter acronym matches only when typed in capitals (DOLE Region IV yes; Dole Philippines Inc, Polka Dot Corp, John Doe Trading no); longer names are unchanged');

// ---- identity keys ----
const record = (company, source = company) => ({ fields: { company }, source: { fields: { company, contactName: '', addressee: '' }, sourceHash: '' } });
assert.deepEqual(rules.clientIdentityKeys(record('DOST Region IV-A'), list), [['company', 'dost region iv a'], ['group', 'org-dost']]);
assert.deepEqual(rules.clientIdentityKeys(record('DOST Region IV-A')), [['company', 'dost region iv a']], 'without the list there are no group keys');
assert.deepEqual(rules.clientIdentityKeys(record('Harbor Logistics'), list), [['company', 'harbor logistics']]);
const renamed = { fields: { company: 'DOST Region IV-A' }, source: { fields: { company: 'DOST' }, sourceHash: '' } };
assert.deepEqual(rules.clientIdentityKeys(renamed, list).filter(k => k[0] === 'group'), [['group', 'org-dost']], 'one group key, however many names point at it');
assert.equal(rules.missingUnit({ fields: { company: 'DOST' } }, list).organization, 'DOST');
assert.equal(rules.missingUnit({ fields: { company: 'DOST Region IV-A' } }, list), undefined);
assert.equal(rules.missingUnit({ fields: { company: 'DOST' } }), undefined);
t.pass('Group keys and the missing-unit flag follow the working account name');

// ---- suggestions (pure) ----
const names = ['Zenith Foods Lipa', 'Zenith Foods Batangas', 'Zenith Hardware', 'Zenith Hardware', 'DOST Region IV-A', 'DOST Region III', 'DOST Central Office', 'City of Lipa Hospital', 'City of Lipa Treasurer', 'City of Lipa Library', 'Lone Company', 'Pair One', 'Pair Two'];
const groups = store.suggestGroups(names, list);
assert.deepEqual(groups.map(g => [g.key, g.count]), [['city of lipa', 3], ['zenith', 3]]);
assert.ok(groups.every(g => g.examples.length <= 5 && g.examples.length === g.count));
assert.deepEqual(store.suggestGroups(names, { organizations: [...list.organizations, { id: 'org-z', name: 'Zenith', sector: 'Private', names: [], members: [] }] }).map(g => g.key), ['city of lipa'], 'names the list already covers are not suggested');
t.pass('Suggestions: groups of 3+ distinct names not covered by the list, with up to 5 examples');

console.log(t.checks.length + ' checks passed');
