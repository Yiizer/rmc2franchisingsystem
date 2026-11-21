// A temporary-password session sees nothing but its own account until it sets a password (pre-go-live hardening, 2026-11-21).
// Local only (harness, isolated SQLite), no server.
import assert from 'node:assert/strict';
import { setup } from './feedback-harness.mjs';

const t = await setup('temporary-password');
const query = await t.load('workspace-query');
const cryssa = { ...t.user('cryssa'), mustChangePassword: true };

const view = await query.workspaceView(cryssa, new URLSearchParams());
assert.deepEqual([view.inquiries.length, view.users.map(u => u.id), view.notifications.length, view.templates.length, view.activity.length], [0, ['cryssa'], 0, 0, 0]);
assert.equal(view.pagination.total, 0);
t.pass('The workspace for a temporary-password session holds only the person themself: no inquiries, staff, notifications, templates or activity');

const normal = await query.workspaceView(t.user('cryssa'), new URLSearchParams());
assert.ok(normal.users.length > 1 && normal.attentionCount + normal.pagination.total + Object.values(normal.stats).reduce((a, b) => a + b, 0) > 0, JSON.stringify({ users: normal.users.length, stats: normal.stats, total: normal.pagination.total }));
t.pass('The same person with their own password gets the normal workspace');

console.log(`\n${t.checks.length}/${t.checks.length} temporary-password checks passed`);
