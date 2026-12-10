// "Released" label and one Archives tab (PO 2026-12-10). Throwaway SQLite dir (feedback-harness), no server, no mail; [TEST] fixtures only.
//   node scripts/test-archives-released.mjs
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { setup } from './feedback-harness.mjs';

const t = await setup('archives-released');
const [service, forms, queries, inquiryIndex] = await Promise.all(['service', 'forms', 'workspace-query', 'inquiry-index'].map(t.load));
const head = t.user('emerson'), cryssa = t.user('cryssa');
const src = async file => readFile(file, 'utf8');

let n = 0;
const create = async name => {
  const company = '[TEST] Archives ' + name;
  const bytes = await forms.sampleForm({ company, sector: 'Private', industry: 'Services', address: 'Antipolo City', branch: 'Antipolo', requestDate: '2026-12-10', agentName: 'Agent ' + name, agentPhone: '0917000' + String(4000 + ++n), agentEmail: 'agent-' + n + '@example.test', contactName: 'Contact ' + n, addressee: 'Contact ' + n });
  return service.intake(cryssa, new File([new Uint8Array(bytes)], 'form-' + n + '.xlsx'), 'agent-' + n + '@example.test');
};
const iso = days => new Date(Date.now() + days * 86400000).toISOString();
const protection = (days, who) => ({ startedAt: iso(days - 30), activityAt: iso(days - 30), expiresAt: iso(days), agentName: 'Agent ' + who, agentEmail: 'agent-' + who + '@example.test', agentPhone: '', activityKind: 'proposal' });
const edit = async (id, change) => { const record = await t.get(id); change(record); await t.db.run('UPDATE inquiries SET data=? WHERE id=?', JSON.stringify(record), id); };
const closure = kind => ({ kind, at: iso(-1), by: 'cryssa', reason: '[TEST] ' + kind });

const released = await create('Released'), releasedExpired = await create('Released then expired'), declined = await create('Declined'), transferred = await create('Transferred'), active = await create('Active');
await edit(released.id, r => { r.status = 'Sent'; r.protection = protection(20, 'Released'); });
await edit(releasedExpired.id, r => { r.status = 'Sent'; r.protection = protection(-2, 'Released then expired'); });
await edit(declined.id, r => { r.status = 'Declined'; r.closure = closure('declined'); });
await edit(transferred.id, r => { r.status = 'Transferred'; r.closure = closure('transferred'); });
await inquiryIndex.synchronizeInquiryIndex();

const list = async (view, filter) => queries.workspaceView(head, new URLSearchParams({ view, ...(filter ? { filter } : {}) }));
const ids = async (view, filter) => (await list(view, filter)).inquiries.map(row => row.id).sort();
const only = (...rows) => rows.map(row => row.id).sort();

await (async () => {
  assert.deepEqual(await ids('Archives', 'Released'), only(released));
  t.pass('Released filter = Sent and not archived');
})();
await (async () => {
  assert.deepEqual(await ids('Archives', 'Expired'), only(releasedExpired));
  assert.ok(!(await ids('Archives', 'Released')).includes(releasedExpired.id));
  t.pass('Expired filter = archived, not Declined or Transferred (a Sent record whose protection ended is Expired, not Released)');
})();
await (async () => {
  assert.deepEqual(await ids('Archives', 'Declined'), only(declined));
  assert.deepEqual(await ids('Archives', 'Transferred'), only(transferred));
  t.pass('Declined and Transferred filters');
})();
await (async () => {
  const all = await ids('Archives', 'All statuses'), expected = only(released, releasedExpired, declined, transferred);
  assert.deepEqual(all, expected);
  assert.equal(new Set(all).size, all.length, 'no duplicates');
  assert.ok(!all.includes(active.id));
  assert.deepEqual(await ids('Archives'), expected, 'the default filter is All statuses');
  t.pass('All statuses = union, no duplicates; open inquiries stay out');
})();
await (async () => {
  const view = await list('Archives');
  assert.equal(view.tabCounts.archived, 4, 'one tab count = archived + released');
  const old = await list('History');
  assert.deepEqual(old.inquiries.map(row => row.id), [released.id], 'view=History opens Archives filtered to Released');
  assert.equal(old.tabCounts.archived, 4);
  assert.deepEqual((await list('History', 'Declined')).inquiries.map(row => row.id), [declined.id], 'an explicit filter on an old URL is kept');
  t.pass('Tab count includes released; an old view=History opens Archives filtered to Released and never errors');
})();
await (async () => {
  const list_ = await src('app/operations-inquiry-list.tsx');
  assert.ok(!/label:'Enrolled'/.test(list_) && !/label:'Archived'/.test(list_), 'no separate Enrolled / Archived tabs');
  assert.equal((list_.match(/view:'Archives'/g) || []).length, 1, 'exactly one closed tab');
  assert.ok(/label:'Archives',view:'Archives'/.test(list_));
  assert.ok(!/view:'History'/.test(list_));
  assert.ok(list_.includes('Released, declined, expired and transferred requests will show here.'));
  for (const name of ['Released', 'Declined', 'Expired', 'Transferred']) assert.ok(list_.includes("'" + name + "'"), name);
  assert.ok(list_.includes('View released proposal') && !list_.includes('View sent proposal'));
  t.pass('Closed section shows one Archives tab with the Released / Declined / Expired / Transferred filters');
})();
await (async () => {
  const files = ['app/operations-common.tsx', 'lib/operations/owner-view.ts', 'app/operations-owner-clients.tsx', 'app/operations-owner-chip.tsx', 'app/operations-owner-client.tsx', 'app/operations-inquiry-list.tsx', 'app/operations-inquiry-table.tsx', 'app/operations-workspace.tsx'];
  for (const file of files) assert.ok(!/Enrolled/.test(await src(file)), file + ' still says Enrolled');
  const common = await src('app/operations-common.tsx');
  assert.ok(common.includes("value==='Sent'?'Released'") && common.includes("'Sent today'?'Released today'"));
  assert.ok((await src('lib/operations/owner-view.ts')).includes("case 'Sent':return 'Released'"));
  assert.ok((await src('app/operations-workspace.tsx')).includes('Released in the portal'));
  t.pass('No inquiry or owner screen says Enrolled; statusLabel and the owner status say Released');
})();
await (async () => {
  const model = await src('lib/operations/directory-model.ts');
  assert.ok(model.includes("won:{label:'Enrolled'"), 'the Client Directory keeps Enrolled');
  t.pass('Directory still says Enrolled (scripts/test-feedback-enrolled.mjs runs it end to end)');
})();

console.log('\n' + t.checks.length + ' checks passed');
process.exit(0);
