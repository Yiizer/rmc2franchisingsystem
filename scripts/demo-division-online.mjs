// Presentation demo (PO 2026-11-23): fills the sample Division Head and SOA accounts (Division 4) on the ONLINE TEST
// version with fictional clients in every state they will show, so Division Heads and SOAs can present the app to users.
// Add-only: nothing is deleted, and a client whose company is already on TEST is skipped, so it is safe to run twice.
// Removal later: scripts/clear-test-inquiries-online.mjs (every record here uses @agents.example.test or @rmc2.local,
// which it and move-to-production.mjs treat as fictional). Production never gets these records.
//   node --env-file=.env.supabase.test scripts/demo-division-online.mjs --project-ref pgoiqwixaeqbxlwbmren            dry run
//   node --env-file=.env.supabase.test scripts/demo-division-online.mjs --project-ref pgoiqwixaeqbxlwbmren --apply    seed
// Seeding goes through the app's own API (vercel curl). The approvals send email through TEST's staging mail, which
// redirects every email to the test inbox. Passwords come from the git-ignored test-results/online-credentials/CREDENTIALS.txt.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import ExcelJS from 'exceljs';
import postgres from 'postgres';

const TEST_REF = 'pgoiqwixaeqbxlwbmren', deployment = 'https://rmc2-test-yiizer.vercel.app';
const arg = name => { const i = process.argv.indexOf(name); return i >= 0 ? process.argv[i + 1] : undefined; };
const apply = process.argv.includes('--apply'), url = (process.env.RMC2_DATABASE_URL || '').trim();
assert.equal(arg('--project-ref'), TEST_REF, 'Refusing: test project only (--project-ref ' + TEST_REF + ').');
assert.ok(url.includes(TEST_REF), 'Refusing: RMC2_DATABASE_URL is not the test project.');
assert.ok(process.env.VERCEL_ENV !== 'production' && process.env.RMC2_ENV !== 'production', 'Refusing: production.');
const tmp = path.join('test-results', 'demo-division', 'tmp'); await mkdir(tmp, { recursive: true });

const logins = Object.fromEntries((await readFile('test-results/online-credentials/CREDENTIALS.txt', 'utf8')).split(/\r?\n/)
  .map(l => l.match(/^(\S+@rmc2\.local)\s+username:\s*(\S+).*password:\s*(\S+)/)).filter(Boolean)
  .map(m => [m[2] === 'undefined' ? m[1].split('@')[0] : m[2], { email: m[1], password: m[3] }]));
const cli = process.env.VERCEL_CLI_JS || path.join(path.dirname(spawnSync(process.platform === 'win32' ? 'where' : 'which', ['vercel'], { encoding: 'utf8' }).stdout.split(/\r?\n/)[0]), 'node_modules/vercel/dist/vc.js');
const cookies = {}, tabs = {};
function vc(user, route, { json, form, expected = 200, binary = false } = {}) {
  const args = ['curl', '/api/operations/' + route, '--deployment', deployment, '--', '--silent', ...(binary ? ['--dump-header', '-'] : ['--include']), '--max-time', '180'];
  if (cookies[user]) args.push('--header', 'Cookie: ' + cookies[user]);
  if (json !== undefined) args.push('--request', 'POST', '--header', 'Content-Type: application/json', '--data-binary', '@-');
  if (form) for (const [k, v] of Object.entries(form)) args.push(k === 'file' ? '--form' : '--form-string', k + '=' + v);
  if (binary) args.push('--output', binary);
  const r = spawnSync(process.execPath, [cli, ...args], { input: json === undefined ? undefined : JSON.stringify(json), encoding: binary ? 'latin1' : 'utf8', maxBuffer: 64 << 20 });
  const text = r.stdout || '', split = text.search(/\r?\n\r?\n(?!HTTP\/)/), head = text.slice(0, split), body = text.slice(split).trim();
  const status = Number([...head.matchAll(/^HTTP\/[\d.]+ (\d+)/gm)].at(-1)?.[1]);
  const sc = head.match(/^set-cookie:\s*(rmc2_session=[^;]+)/im); if (sc) cookies[user] = sc[1];
  let value = body; try { value = JSON.parse(body); } catch {}
  assert.equal(status, expected, route + ' (' + user + '): ' + (typeof value === 'string' ? value.slice(0, 300) : JSON.stringify(value).slice(0, 300)));
  return value;
}
const login = user => { assert.ok(logins[user], 'No test password for ' + user); vc(user, 'login', { json: { email: logins[user].email, password: logins[user].password } }); };
const start = (user, record) => vc(user, 'inquiries/' + record.id + '/activity', { json: { tab: tabs[user] ??= randomUUID(), action: 'start' } });
const leave = (user, record) => vc(user, 'inquiries/' + record.id + '/activity', { json: { tab: tabs[user] ??= randomUUID(), action: 'leave' } });
const act = (user, record, name, extra = {}) => vc(user, 'inquiries/' + record.id + '/' + name, { json: { revision: record.revision, ...extra } }).inquiry;
const save = (user, record, changes = {}) => act(user, record, 'save', { fields: record.fields, templateId: record.templateId, notes: record.notes, email: record.email, emailOverrides: record.emailOverrides, ...changes });

const SOA_BRANCH = 'Antipolo';
const today = new Date().toISOString().slice(0, 10);
// Fictional clients and agents only, all in Division 4 (Antipolo, Taytay, Lipa 1, Lipa 2, La Union).
// via 'staff': an agent's form imported by staff and linked to the owner; via 'owner': the Division Head / SOA submits it in the app.
const C = (key, company, person, position, sector, industry, plan, employees, dependents, ages, dependentAges, payment, agent, branch, address, extra) => ({ key, company, person, position, sector, industry, plan, employees, dependents, ages, dependentAges, payment, agent, branch, address, ...extra });
const clients = [
  // Division Head
  C('harbor', 'Harbor Point Hotel and Suites', 'Mr. Daniel Aquino', 'Human Resources Director', 'PRIVATE', 'Hospitality', 'Total CorpoShield', 95, 25, '20–58', '1–50', 'Annual', 'Carla Javier', 'Lipa 2', '88 Ayala Highway, Lipa City, Batangas',
    { owner: 'division-head', via: 'staff', template: 'D094', by: 'judy', submit: true, approve: 'emerson', report: 'approve', state: 'Sent · progress report approved' }),
  C('coastal', 'Rizal Coastal Foods Corporation', 'Ms. Andrea Lopez', 'HR Officer', 'PRIVATE', 'Food processing', 'Total CorpoHealthCheck', 60, 15, '21–55', '1–50', 'Annual', 'Joanna Reyes', 'Taytay', '45 Manila East Road, Taytay, Rizal',
    { owner: 'division-head', via: 'staff', template: 'D054', by: 'cryssa', submit: true, approve: 'zeo', state: 'Sent · 30 days of protection, file a progress report live' }),
  C('summit', 'Summit Ridge Academy', 'Dr. Paula Santiago', 'School Director', 'PRIVATE', 'Private education', 'Total CorpoHealthCheck', 45, 0, '24–60', '', 'Annual', 'Ramon Dizon', 'La Union', '15 Quezon Avenue, San Fernando, La Union',
    { owner: 'division-head', via: 'staff', template: 'D054', by: 'jefferson', submit: true, approve: 'zeo', daysLeft: 4, state: 'Sent · 4 days left (warning)' }),
  C('golden', 'Golden Harvest Agri Cooperative', 'Mr. Leo Santos', 'Chairman', 'PRIVATE', 'Agriculture', 'Total CorpoHealthCheck', 40, 10, '25–60', '3–50', 'Annual', 'Division Head', 'Antipolo', '7 Marcos Highway, Antipolo City',
    { owner: 'division-head', via: 'owner', state: 'New · submitted in the app by the Division Head' }),
  // SOA (branch Antipolo)
  C('pacific', 'Pacific Crest Builders Inc.', 'Engr. Victor Lim', 'HR and Admin Manager', 'PRIVATE', 'Construction', 'Total CorpoShield', 140, 40, '21–60', '1–55', 'Annual', 'Irene Santos', 'Lipa 1', '9 C.M. Recto Avenue, Lipa City',
    { owner: 'soa', via: 'staff', template: 'D095', by: 'jefferson', submit: true, approve: 'zeo', report: 'pending', state: 'Sent · progress report waiting for approval' }),
  C('meridian', 'Meridian Packaging Co.', 'Mr. Ramon Castillo', 'Plant Manager', 'PRIVATE', 'Packaging', 'Total CorpoShield', 50, 10, '22–58', '2–45', 'Annual', 'Paolo Garcia', 'La Union', '12 Quezon Avenue, San Fernando, La Union',
    { owner: 'soa', via: 'staff', template: 'D094', by: 'judy', submit: true, approve: 'emerson', daysLeft: 5, state: 'Sent · 5 days left (warning)' }),
  C('bluewater', 'Bluewater Fisheries Cooperative', 'Mr. Arnel Bautista', 'General Manager', 'PRIVATE', 'Fisheries', 'Group healthcare', 28, 8, '22–57', '2–48', 'Annual', 'SOA', SOA_BRANCH, '21 Circumferential Road, Antipolo City',
    { owner: 'soa', via: 'owner', template: 'D054', by: 'cryssa', state: 'Preparing proposal · franchising is working on it' }),
  C('evergreen', 'Evergreen Valley Resort', 'Ms. Celine Navarro', 'Resort Manager', 'PRIVATE', 'Hospitality', 'Total CorpoShield', 70, 20, '20–55', '1–45', 'Annual', 'SOA', SOA_BRANCH, '3 Sumulong Highway, Antipolo City',
    { owner: 'soa', via: 'owner', template: 'D054', by: 'cryssa', submit: true, state: 'Awaiting approval · submitted in the app by the SOA' }),
  C('sunrise', 'Sunrise Community Multi-Purpose Cooperative', 'Atty. Lucia Villanueva', 'General Manager', 'PRIVATE', 'Cooperative', 'Group healthcare', 32, 12, '25–58', '3–50', 'Annual', 'SOA', SOA_BRANCH, '500 Marcos Highway, Antipolo City',
    { owner: 'soa', via: 'owner', state: 'New · submitted in the app by the SOA' }),
];
// The SOA tries a client the Division Head already protects: the app answers "This client is already protected."
const duplicate = { ...clients.find(c => c.key === 'coastal'), key: 'coastal-soa', agent: 'SOA', branch: SOA_BRANCH, owner: 'soa', via: 'owner', state: 'SOA submits an already-protected client' };

const cells = { agentName: 'C7', requestDate: 'J7', branch: 'D8', agentPhone: 'J8', company: 'B10', industry: 'J11', address: 'C12', contactName: 'D14', contactEmail: 'B17', contactPhone: 'J16', contactPosition: 'C18', existingProvider: 'J18', addressee: 'B21', addresseePosition: 'G21', requestedPlan: 'D22', payment: 'G23', employees: 'D25', dependents: 'J24', employeeAges: 'C26', dependentAges: 'J26', hospitals: 'C29', dental: 'I29' };
const agentEmail = client => client.agent.toLowerCase().replace(/[^a-z]+/g, '.') + '@agents.example.test';
async function formFile(client, index, sample) {
  const book = new ExcelJS.Workbook(); await book.xlsx.load(sample); const sheet = book.worksheets[0];
  book.creator = 'RMC2 demo data (fictional)'; book.description = 'Fictional form for the presentation demo. No real client or agent.';
  const values = { agentName: client.agent, requestDate: today, branch: client.branch, agentPhone: '0917555' + String(3000 + index).slice(-4), company: client.company, industry: client.industry, address: client.address, contactName: client.person, contactEmail: 'hr.' + client.key.split('-')[0] + '@clients.example.test', contactPhone: '0998555' + String(4000 + index).slice(-4), contactPosition: client.position, existingProvider: 'None', addressee: client.person, addresseePosition: client.position, requestedPlan: client.plan, payment: client.payment, employees: client.employees, dependents: client.dependents, employeeAges: client.ages, dependentAges: client.dependentAges, hospitals: 'For confirmation', dental: 'For confirmation' };
  for (const [field, cell] of Object.entries(cells)) sheet.getCell(cell).value = values[field] ?? '';
  sheet.getCell('J10').value = client.sector;
  const file = path.join(tmp, 'Franchise-Form-' + client.key + '.xlsx');
  await writeFile(file, Buffer.from(await book.xlsx.writeBuffer()));
  return '@' + file + ';type=application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
}

const sql = postgres(url, { ssl: 'require', prepare: false, max: 1, onnotice: () => {} });
const report = [];
try {
  const present = new Set((await sql`select lower(data->'fields'->>'company') c from rmc2.inquiries`).map(r => r.c));
  const todo = clients.filter(c => !present.has(c.company.toLowerCase()));
  for (const c of clients) console.log((present.has(c.company.toLowerCase()) ? 'skip (on TEST already) ' : 'add                    ') + c.owner.padEnd(14) + c.company + ' · ' + c.state);
  console.log('Then: ' + (present.has(duplicate.company.toLowerCase()) && !todo.some(c => c.key === 'coastal') ? 'skip' : 'add') + ' the SOA duplicate attempt; set the SOA branch to ' + SOA_BRANCH + '.');
  if (!apply) console.log('Dry run: nothing created. Add --apply.');
  else await seed(todo);
} finally {
  for (const user of Object.keys(cookies)) try { vc(user, 'logout', { json: {} }); } catch {}
  await sql.end();
  await rm(tmp, { recursive: true, force: true });
}

async function seed(todo) {
  for (const user of ['cryssa', 'jefferson', 'judy', 'emerson', 'zeo', 'division-head', 'soa']) login(user);
  // 1. The SOA's branch (so the SOA's own inquiries file under Antipolo, Division 4, and "Branch not set" goes away).
  const team = vc('division-head', 'my-team');
  const soaMember = (team.members || []).find(m => m.id === 'soa');
  if (soaMember?.branch !== SOA_BRANCH) vc('division-head', 'my-team/soa/branch', { json: { branch: SOA_BRANCH } });
  console.log('SOA branch: ' + SOA_BRANCH);

  const { templates } = vc('emerson', 'bootstrap');
  const templateId = sourceId => { const t = templates.find(t => t.sourceId === sourceId && t.active); assert.ok(t, 'Template ' + sourceId + ' is not active'); return t.id; };
  const sampleFile = path.join(tmp, 'sample-form.xlsx'); vc('cryssa', 'sample-form', { binary: sampleFile }); const sample = await readFile(sampleFile);
  const staffRecord = id => vc('cryssa', 'inquiries/' + id).inquiry;

  for (const [index, client] of clients.entries()) {
    if (!todo.includes(client)) continue;
    let record;
    if (client.via === 'owner') record = staffRecord(vc(client.owner, 'intake', { form: { file: await formFile(client, index, sample) }, expected: 201 }).client.id);
    else record = vc('cryssa', 'intake', { form: { sender: agentEmail(client), ownerId: client.owner, file: await formFile(client, index, sample) }, expected: 201 }).inquiry;
    const by = client.by;
    if (client.template) {
      start(by, record); record = save(by, record, { templateId: templateId(client.template) }); record = act(by, record, 'generate');
      if (client.submit) record = act(by, record, 'submit');
      leave(by, record);
    }
    if (client.approve) record = act(client.approve, record, 'decision', { version: 1, action: 'approve', note: 'Approved for the presentation demo.', flags: [] });
    if (client.report && record.status === 'Sent') {
      const filed = vc(client.owner, 'my-clients/' + record.id + '/progress-report', { form: { summary: 'Met the HR team; they are reviewing the proposal with finance and asked for a follow-up next week.', reference: 'Call with ' + client.person + ', ' + today, requestId: randomUUID() }, expected: 201 }).client;
      if (client.report === 'approve') vc('zeo', 'inquiries/' + record.id + '/progress-report/' + filed.progressReports.at(-1).id + '/decision', { json: { action: 'approve' } });
    }
    if (client.daysLeft && record.status === 'Sent') {
      const s = new Date(Date.now() - (30 - client.daysLeft) * 86400000).toISOString(), e = new Date(Date.now() + client.daysLeft * 86400000).toISOString();
      await sql`update rmc2.inquiries set revision = revision + 1, data = jsonb_set(jsonb_set(jsonb_set(data, '{protection,startedAt}', to_jsonb(${s}::text)), '{protection,activityAt}', to_jsonb(${s}::text)), '{protection,expiresAt}', to_jsonb(${e}::text)) where id = ${record.id}`;
      await sql`insert into rmc2.inquiry_index_pending (id) values (${record.id}) on conflict do nothing`;
    }
    report.push({ id: record.id, owner: client.owner, company: client.company, status: record.status, division: record.fields.division, branch: record.fields.branch, state: client.state });
    console.log(record.id + ' · ' + record.status.padEnd(22) + ' · ' + String(record.fields.division || '').padEnd(10) + ' · ' + String(record.fields.branch || '').padEnd(9) + ' · ' + client.owner.padEnd(13) + ' · ' + client.company);
  }
  if (todo.some(c => c.key === 'coastal')) {
    const dup = vc('soa', 'intake', { form: { file: await formFile(duplicate, 30, sample) }, expected: 201 });
    report.push({ id: dup.client.id, owner: 'soa', company: duplicate.company, status: dup.client.status, alreadyProtected: dup.alreadyProtected, state: duplicate.state });
    console.log(dup.client.id + ' · SOA duplicate attempt · alreadyProtected=' + dup.alreadyProtected);
  }
  for (const user of ['division-head', 'soa']) {
    const mine = vc(user, 'my-clients').clients || [];
    console.log(user + ' My Clients: ' + mine.length + ' · ' + mine.map(c => c.client + ' (' + c.status + (c.protection ? ', ' + c.protection.daysLeft + 'd' : '') + ')').join('; '));
  }
  console.log('Done: ' + report.length + ' demo records added.');
}
