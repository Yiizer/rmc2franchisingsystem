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

const released = await create('Released'), releasedExpired = await create('Released then expired'), declined = await create('Declined'), transferred = await create('Transferred'), active = await create('Active'), held = await create('Held past end');
await edit(released.id, r => { r.status = 'Sent'; r.protection = protection(20, 'Released'); });
await edit(releasedExpired.id, r => { r.status = 'Sent'; r.protection = protection(-2, 'Released then expired'); });
await edit(declined.id, r => { r.status = 'Declined'; r.closure = closure('declined'); });
await edit(transferred.id, r => { r.status = 'Transferred'; r.closure = closure('transferred'); });
await edit(held.id, r => { r.status = 'Sent'; r.protection = protection(-2, 'Held past end'); r.progressReports = [{ id: 'rep-held', status: 'pending', recordedAt: iso(-1), summary: '[TEST] pending report', reference: 'x', sentAt: iso(-1) }]; });
await inquiryIndex.synchronizeInquiryIndex();

const list = async (view, filter) => queries.workspaceView(head, new URLSearchParams({ view, ...(filter ? { filter } : {}) }));
const ids = async (view, filter) => (await list(view, filter)).inquiries.map(row => row.id).sort();
const only = (...rows) => rows.map(row => row.id).sort();

await (async () => {
  assert.deepEqual(await ids('Archives', 'Released'), only(released));
  assert.ok(!(await ids('Archives', 'Released')).includes(held.id), 'held past its end date is not Released');
  t.pass('Released filter = Sent and not archived, protection not past its end');
})();
await (async () => {
  assert.deepEqual(await ids('Archives', 'Expired'), only(releasedExpired, held));
  assert.ok(!(await ids('Archives', 'Released')).includes(releasedExpired.id));
  const heldState = (await list('Archives', 'Expired')).clientStates[held.id];
  assert.notEqual(heldState.state, 'archived', 'fixture: the pending report keeps the client open');
  t.pass('Expired filter = archived, not Declined or Transferred (a Sent record whose protection ended is Expired, not Released)');
})();
await (async () => {
  assert.deepEqual(await ids('Archives', 'Declined'), only(declined));
  assert.deepEqual(await ids('Archives', 'Transferred'), only(transferred));
  t.pass('Declined and Transferred filters');
})();
await (async () => {
  const all = await ids('Archives', 'All statuses'), expected = only(released, releasedExpired, held, declined, transferred);
  assert.deepEqual(all, expected);
  assert.equal(new Set(all).size, all.length, 'no duplicates');
  assert.ok(!all.includes(active.id));
  assert.deepEqual(await ids('Archives'), expected, 'the default filter is All statuses');
  t.pass('All statuses = union, no duplicates; open inquiries stay out');
})();
await (async () => {
  const view = await list('Archives');
  assert.equal(view.tabCounts.archived, (await ids('Archives', 'All statuses')).length, 'All count = All statuses rows');
  assert.equal(view.tabCounts.released, (await ids('Archives', 'Released')).length, 'Released count = Released rows');
  assert.equal(view.tabCounts.declined, (await ids('Archives', 'Declined')).length, 'Declined count = Declined rows');
  assert.equal(view.tabCounts.expired, (await ids('Archives', 'Expired')).length, 'Expired count = Expired rows');
  assert.equal(view.tabCounts.transferred, (await ids('Archives', 'Transferred')).length, 'Transferred count = Transferred rows');
  assert.equal(view.tabCounts.archived, 5, 'All tab count = archived + released');
  assert.equal(view.tabCounts.released, 1, 'Released count excludes Sent records whose protection ended');
  assert.equal(view.tabCounts.expired, 2, 'Expired count includes Sent-but-protection-ended records (archived and held)');
  assert.equal(view.tabCounts.declined, 1);
  assert.equal(view.tabCounts.transferred, 1);
  assert.equal(view.tabCounts.released + view.tabCounts.declined + view.tabCounts.expired + view.tabCounts.transferred, view.tabCounts.archived, 'the four tab counts partition All');
  const old = await list('History');
  assert.deepEqual(old.inquiries.map(row => row.id), [released.id], 'view=History opens Archives filtered to Released');
  assert.equal(old.tabCounts.archived, 5);
  assert.equal(old.tabCounts.released, 1);
  assert.deepEqual((await list('History', 'Declined')).inquiries.map(row => row.id), [declined.id], 'an explicit filter on an old URL is kept');
  t.pass('Each Archives tab count equals the filter count (Sent-but-protection-ended under Expired only); view=History opens Archives filtered to Released');
})();
await (async () => {
  const list_ = await src('app/operations-inquiry-list.tsx');
  assert.ok(!/label:'Enrolled'/.test(list_) && !/label:'Archived'/.test(list_), 'no separate Enrolled / Archived tabs');
  assert.ok(!/title=group==='closed'\?'Closed'/.test(list_) && /title=group==='closed'\?'Archives'/.test(list_), 'page title is Archives, not Closed');
  assert.ok(!/view:'History'/.test(list_));
  const tabBlock = list_.match(/group==='closed'\?\[([^\]]+)\]/);
  assert.ok(tabBlock, 'Archives tab list exists');
  const labels = [...tabBlock[1].matchAll(/label:'([^']+)'/g)].map(m => m[1]);
  const filters = [...tabBlock[1].matchAll(/filter:'([^']+)'/g)].map(m => m[1]);
  const countKeys = [...tabBlock[1].matchAll(/counts\?\.(\w+)/g)].map(m => m[1]);
  assert.deepEqual(labels, ['All', 'Released', 'Declined', 'Expired', 'Transferred'], 'five tabs in exact order');
  assert.deepEqual(filters, ['All statuses', 'Released', 'Declined', 'Expired', 'Transferred'], 'each tab maps to its server filter');
  assert.deepEqual(countKeys, ['archived', 'released', 'declined', 'expired', 'transferred'], 'each tab shows its server count');
  assert.ok(/statusChoices=group==='closed'\|\|group==='queue'\?\[\]/.test(list_), 'redundant status choices removed from Archives Filters menu');
  assert.ok(list_.includes('Released, declined, expired and transferred requests will show here.'));
  assert.ok(list_.includes('No declined requests yet.'), 'per-tab empty-state copy for Declined');
  assert.ok(list_.includes('View released proposal') && !list_.includes('View sent proposal'));
  t.pass('Archives page has the five tabs (All, Released, Declined, Expired, Transferred) in order with counts and per-tab empty copy');
})();
await (async () => {
  const files = ['app/operations-common.tsx', 'lib/operations/owner-view.ts', 'app/operations-owner-clients.tsx', 'app/operations-owner-chip.tsx', 'app/operations-owner-client.tsx', 'app/operations-inquiry-list.tsx', 'app/operations-inquiry-table.tsx', 'app/operations-workspace.tsx', 'app/operations-app.tsx'];
  for (const file of files) assert.ok(!/Enrolled/.test(await src(file)), file + ' still says Enrolled');
  const common = await src('app/operations-common.tsx');
  assert.ok(common.includes("value==='Sent'?'Released'") && common.includes("'Sent today'?'Released today'"));
  assert.ok((await src('lib/operations/owner-view.ts')).includes("case 'Sent':return 'Released'"));
  assert.ok((await src('app/operations-workspace.tsx')).includes('Released in the portal'));
  t.pass('No inquiry or owner screen says Enrolled; statusLabel and the owner status say Released');
})();
await (async () => {
  // Every navigation target must be a page operations-app.tsx renders: a stale 'History' target gave a blank screen.
  const app = await src('app/operations-app.tsx') + await src('app/operations-owner-app.tsx'), shell = await src('app/operations-shell.tsx');
  assert.ok(!/item\('[^']*','History'/.test(shell), "no sidebar item targets 'History'");
  assert.ok(!/item\('Closed',/.test(shell), "sidebar no longer says 'Closed'");
  assert.ok(/item\('Archives','Archives'/.test(shell), "sidebar says 'Archives'");
  assert.ok(!/closed\?'Closed'/.test(shell) && /closed\?'Archives'/.test(shell), "breadcrumb says 'Archives', not 'Closed'");
  assert.ok(shell.includes("'closed/sent':'Archives'") && shell.includes("'closed/archived':'Archives'"), 'old closed/* hash links still open Archives');
  for (const file of ['app/operations-shell.tsx', 'app/operations-app.tsx', 'app/operations-inquiry-list.tsx']) assert.ok(!/\bgo\('History'|onGo\('History'|view:'History'/.test(await src(file)), file + " navigates to 'History'");
  const targets = [...shell.matchAll(/item\('[^']*','([^']+)'/g)].map(match => match[1]);
  assert.ok(targets.includes('Archives'));
  for (const target of targets) assert.ok(app.toLowerCase().includes("'" + target.toLowerCase() + "'"), 'nav target not rendered: ' + target); // case-insensitive: Problem Reports / Problem reports differ already (not this task)
  assert.ok(!/'History'/.test(shell) || /history:'Archives'/.test(shell), 'History only survives as an old-hash alias');
  t.pass('Every sidebar target is a page the app renders; Archives opens Archives and old closed/* hashes still work');
})();
await (async () => {
  const model = await src('lib/operations/directory-model.ts');
  assert.ok(model.includes("won:{label:'Enrolled'"), 'the Client Directory keeps Enrolled');
  t.pass('Directory still says Enrolled (scripts/test-feedback-enrolled.mjs runs it end to end)');
})();

console.log('\n' + t.checks.length + ' checks passed');
process.exit(0);
