// Security review L2 (2026-11-13), done 2026-11-21: one inbox check downloads at most MAX_BYTES_PER_CHECK. Local only, no mailbox.
import assert from 'node:assert/strict';
import { setup } from './feedback-harness.mjs';

const t = await setup('inbound-budget');
const inbound = await t.load('inbound');
const MB = 1024 * 1024, cap = inbound.MAX_BYTES_PER_CHECK;
const mail = (uid, size) => ({ uid, size, subject: 's' + uid, from: 'a@example.com', messageId: 'm' + uid });

let r = inbound.budgetMessages([mail(3, 2 * MB), mail(1, 1 * MB), mail(2, 1 * MB)]);
assert.deepEqual(r.small, [1, 2, 3]); assert.equal(r.big.length, 0);
t.pass('Small emails are all read, oldest first, whatever order the server listed them in');

r = inbound.budgetMessages([mail(1, 14 * MB), mail(2, 14 * MB), mail(3, 14 * MB), mail(4, 1 * MB)]);
assert.deepEqual(r.small, [1, 2]);
assert.ok(r.small.length * 14 * MB <= cap);
t.pass('Reading stops at the ' + cap / MB + ' MB budget; the rest (including a later small email) waits for the next check');

r = inbound.budgetMessages([mail(1, 10 * MB), mail(2, 20 * MB), mail(3, 14 * MB), mail(4, 14 * MB), mail(5, 14 * MB), mail(6, 20 * MB)]);
assert.deepEqual([r.small, r.big.map(m => m.uid)], [[1, 3, 4], [2]]);
assert.ok(Math.max(...r.small, ...r.big.map(m => m.uid)) < 5);
t.pass('An oversized email before the stop is listed as too large; everything returned is older than everything left, so no email is skipped');

r = inbound.budgetMessages([mail(7, cap)]);
assert.deepEqual(r.small, []); assert.deepEqual(r.big.map(m => m.uid), [7]);
r = inbound.budgetMessages([mail(8, 15 * MB)]);
assert.deepEqual(r.small, [8]);
t.pass('A single email at the per-email limit is still read; one above it is listed as too large');

console.log(`\n${t.checks.length}/${t.checks.length} inbox budget checks passed`);
