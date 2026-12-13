// MOA flow Task 3: the Head manages MOA templates; staff use them; owners see names only.
// Start an isolated QA server first (never .data, never online):
//   rm -rf test-results/moa-templates/qa-data; RMC2_DATA_DIR=$PWD/test-results/moa-templates/qa-data RMC2_SEED_DEMO=1 RMC2_STAFF_IMPORT=on node node_modules/next/dist/bin/next dev -p 5194 -H 127.0.0.1
//   RMC2_TEST_URL=http://127.0.0.1:5194 node scripts/test-moa-templates.mjs
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import PizZip from 'pizzip';

const origin = process.env.RMC2_TEST_URL || 'http://127.0.0.1:5194';
assert.match(origin, /^http:\/\/(?:127\.0\.0\.1|localhost):(5190|5194|5195)$/, 'Use an isolated localhost QA server on port 5190, 5194 or 5195.');
const base = origin + '/api/operations/', out = 'test-results/moa-templates';
await mkdir(out, { recursive: true });
const dataDir = process.env.RMC2_DATA_DIR || '';
assert.ok(!dataDir || dataDir.includes('test-results/'), 'The data directory must be inside test-results/.');
const password = 'Rmc2Local!2026', checks = [];
async function login(name) {
  const response = await fetch(base + 'login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: name + '@rmc2.local', password }) });
  assert.equal(response.status, 200, 'login ' + name);
  const cookie = response.headers.get('set-cookie').split(';')[0];
  return async (route, body, expected = 200) => {
    const r = await fetch(base + route, { method: body === undefined ? 'GET' : 'POST', headers: { Cookie: cookie, ...(body === undefined || body instanceof FormData ? {} : { 'Content-Type': 'application/json' }) }, body: body === undefined ? undefined : body instanceof FormData ? body : JSON.stringify(body) });
    const data = r.headers.get('content-type')?.includes('json') ? await r.json() : Buffer.from(await r.arrayBuffer());
    assert.equal(r.status, expected, name + ' ' + route + ': ' + (Buffer.isBuffer(data) ? 'binary' : JSON.stringify(data).slice(0, 300)));
    return data;
  };
}
const pass = name => { checks.push(name); console.log('PASS ' + name); };
const catalog = JSON.parse(await readFile('resources/private/moa-catalog.json', 'utf8'));
const sample = catalog[0];
assert.ok(sample?.file, 'resources/private/moa-catalog.json lists the prepared MOA files');
// A copy of a prepared MOA (the original stays untouched) and a variant carrying an unsupported [Agent name] placeholder.
const prepared = await readFile(sample.file);
await writeFile(out + '/moa-copy.docx', prepared);
const bad = new PizZip(prepared), xml = bad.file('word/document.xml').asText(), at = xml.lastIndexOf('<w:sectPr');
bad.file('word/document.xml', xml.slice(0, at) + '<w:p><w:r><w:t>[Agent name]</w:t></w:r></w:p>' + xml.slice(at));
await writeFile(out + '/moa-agent-name.docx', bad.generate({ type: 'nodebuffer' }));
const form = (file, extra = {}) => {
  const f = new FormData();
  for (const [k, v] of Object.entries({ family: '[TEST] MOA Plan', variant: 'Standard', sector: 'All', annualOnly: 'false', kind: 'moa', proposalTemplateIds: 'd094', description: '[TEST] Fictional MOA description.', ...extra })) f.set(k, v);
  f.set('file', new File([file], 'moa.docx'));
  return f;
};

const head = await login('emerson'), employee = await login('cryssa'), owner = await login('divisionhead'), soa = await login('soa');

// Employees cannot stage; unknown proposal ids are refused; [Agent name] is refused.
await employee('template-upload', form(prepared), 403);
pass('An Employee staging an MOA template gets 403');
await head('template-upload', form(prepared, { proposalTemplateIds: 'd094,nope' }), 400);
pass('An unknown proposal template id is refused');
const refused = await head('template-upload', form(await readFile(out + '/moa-agent-name.docx')), 400);
assert.match(refused.error, /unsupported placeholders.*\[Agent name\]/i);
pass('An MOA with [Agent name] is refused as unsupported');

// Stage and publish.
const before = await head('moa-templates');
assert.equal(before.templates.length, 10);
for (const t of before.templates) for (const key of ['text', 'file', 'storage']) assert.ok(!(key in t), 'moa-templates strips ' + key);
const staged = await head('template-upload', form(prepared), 201);
assert.equal(staged.template.kind, 'moa');
assert.deepEqual(staged.template.proposalTemplateIds, ['d094']);
await head('template-publish', { id: staged.id, reviewed: true, kind: 'proposal' }, 409);
await head('template-publish', { id: staged.id, reviewed: true, kind: 'moa' });
const after = (await head('moa-templates')).templates;
assert.equal(after.length, 11);
const mine = after.find(t => t.id === staged.template.id);
assert.ok(mine && mine.active && mine.kind === 'moa');
pass('The Head stages and publishes an MOA template; it appears in moa-templates');
const bootstrap = await head('bootstrap');
assert.ok(!bootstrap.templates.some(t => t.id === mine.id || t.kind === 'moa'), 'bootstrap proposal templates exclude MOAs');
const workspace = await head('workspace');
assert.ok(Array.isArray(workspace.templates), 'GET workspace carries a templates list');
assert.ok(workspace.templates.length > 0 && !workspace.templates.some(t => t.kind === 'moa' || after.some(m => m.id === t.id)), 'workspace proposal templates exclude MOAs');
assert.ok(!(await employee('bootstrap')).templates.some(t => t.kind === 'moa'));
pass('MOA templates never appear in the proposal templates of bootstrap');
const word = await head('source/' + mine.id);
assert.equal(word.subarray(0, 2).toString(), 'PK');
pass('The Head downloads the MOA Word file');
// Employees see only active MOAs; the Head sees retired ones too.
await head('template-active', { id: mine.id, kind: 'moa', expectedHash: mine.sourceHash, active: false });
assert.ok((await head('moa-templates')).templates.some(t => t.id === mine.id && !t.active));
assert.ok(!(await employee('moa-templates')).templates.some(t => t.id === mine.id));
await head('template-active', { id: mine.id, kind: 'moa', expectedHash: mine.sourceHash, active: true });
assert.ok((await employee('moa-templates')).templates.some(t => t.id === mine.id));
pass('Deactivating with kind=moa works; staff see only active MOAs, the Head sees retired ones');

// Owners: names only.
await owner('moa-templates', undefined, 403);
await soa('moa-templates', undefined, 403);
const names = (await owner('my-moa-templates')).templates;
assert.ok(names.length >= 11 && names.every(t => JSON.stringify(Object.keys(t).sort()) === JSON.stringify(['description', 'family', 'id', 'name', 'variant']) && t.description));
assert.ok(names.some(t => t.id === mine.id && t.description === '[TEST] Fictional MOA description.'));
const bare = await head('template-upload', form(prepared, { variant: 'Bare', description: '' }), 201);
await head('template-publish', { id: bare.id, reviewed: true, kind: 'moa' });
const plain = (await owner('my-moa-templates')).templates.find(t => t.id === bare.template.id);
assert.ok(plain && !/benefits and rates/i.test(plain.description) && /MOA/.test(plain.description) && !/e-?mail|reply|inbox|mailbox/i.test(plain.description), 'An MOA without a description gets its own wording: ' + plain?.description);
assert.ok(!JSON.stringify(names).match(/sourceHash|placeholders|storage|"text"|"file"/));
assert.equal((await soa('my-moa-templates')).templates.length, (await owner('my-moa-templates')).templates.length);
const mineOwner = await owner('my-templates');
assert.ok(!mineOwner.templates.some(t => t.id === mine.id || names.some(n => n.id === t.id)));
await head('my-moa-templates', undefined, 403);
await employee('my-moa-templates', undefined, 403);
pass('Owners get 403 on moa-templates and names/descriptions only on my-moa-templates; staff get 403 there; my-templates excludes MOAs');
console.log(checks.length + ' checks passed');
