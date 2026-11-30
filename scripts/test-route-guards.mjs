// Request guards in the API route itself, called in-process (no server, no network; isolated SQLite under test-results/):
// a body that is not JSON or an Origin that is not a URL is the caller's mistake (400), and only POST login signs in.
//   node scripts/test-route-guards.mjs
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { register } from 'tsx/esm/api';

const dir = path.resolve('test-results', 'route-guards', String(Date.now()));
mkdirSync(dir, { recursive: true });
for (const key of Object.keys(process.env)) if (/^RMC2_(MAIL|SMTP|DB|DATABASE|VAPID)/.test(key) || key === 'VERCEL') delete process.env[key];
process.env.RMC2_DATA_DIR = path.join(dir, 'qa-data');
register();
const { NextRequest } = await import('next/server');
const route = await import(pathToFileURL(path.resolve('app/api/operations/[[...path]]/route.ts')).href);
const { db } = await import(pathToFileURL(path.resolve('lib/operations/database.ts')).href);
let passed = 0; const pass = name => { passed++; console.log('PASS ' + name); };

const BASE = 'http://127.0.0.1:5173/api/operations/';
const post = async (parts, body, headers = {}) => {
  const response = await route.POST(new NextRequest(BASE + parts.join('/'), { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body }), { params: Promise.resolve({ path: parts }) });
  return { status: response.status, body: await response.json().catch(() => null), cookie: response.headers.get('set-cookie') };
};
const login = JSON.stringify({ email: 'cryssa', password: 'Rmc2Local!2026' });
const failures = async () => Number((await db.get("SELECT COUNT(*) AS n FROM problem_reports WHERE id>='err-' AND id<'err.'")).n);

let r = await post(['login'], '{"email": "cryssa", ');
assert.deepEqual([r.status, r.body.error], [400, 'The request could not be read.']);
for (const origin of ['null', 'not a url', 'http://[broken']) assert.equal((await post(['login'], login, { origin })).status, 400, origin);
assert.equal((await post(['login'], login, { origin: 'https://unrelated.example.test' })).status, 403);
assert.equal((await post(['login'], login, { origin: 'http://127.0.0.1:5173' })).status, 200, 'same origin still signs in');
pass('Unparsable JSON and an Origin that is not a URL answer 400; another origin 403; the same origin works');

r = await post(['login', 'extra'], login);
assert.equal(r.status, 401); assert.equal(r.cookie, null);
r = await post(['login'], login);
assert.equal(r.status, 200); assert.ok(r.cookie?.startsWith('rmc2_session='));
pass('Only POST login (one path part) signs in; login/extra is an ordinary signed-out request');

const cookie = r.cookie.split(';')[0];
r = await post(['notifications'], 'nope', { cookie });
assert.deepEqual([r.status, r.body.error], [400, 'The request could not be read.']);
assert.equal((await post(['inquiries', 'INQ-2026-00129', 'save'], '{', { cookie })).status, 400);
assert.equal(await failures(), 0, 'no App errors entry, so no IT Admin alert');
pass('Signed in, a body that is not JSON also answers 400 and logs no server error');
console.log(passed + ' route guard checks passed');
