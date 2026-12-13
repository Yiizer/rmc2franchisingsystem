// Monitoring employee view (2026-12-13 plan, task 1): plain-word durations and step copy. Pure, no database.
import assert from 'node:assert/strict';
import { setup } from './feedback-harness.mjs';

const t = await setup('employee-view');
const p = await t.load('proposal-periods');

// ---------- durations ----------
assert.equal(p.formatDurationWords(undefined), '—');
assert.equal(p.formatDurationWords(null), '—');
assert.equal(p.formatDurationWords(NaN), '—');
assert.equal(p.formatDurationWords(Infinity), '—');
assert.equal(p.formatDurationWords(0), 'Under a minute');
assert.equal(p.formatDurationWords(59_999), 'Under a minute');
assert.equal(p.formatDurationWords(60_000), '1 min');
assert.equal(p.formatDurationWords(2 * 60_000), '2 min');
assert.equal(p.formatDurationWords(60 * 60_000), '1 hr');
assert.equal(p.formatDurationWords(185 * 60_000), '3 hr 5 min');
assert.equal(p.formatDurationWords(1440 * 60_000), '1 day');
assert.equal(p.formatDurationWords((2 * 1440 + 240) * 60_000), '2 days 4 hr');
assert.equal(p.stepGapText(30_000), 'Under a minute later');
assert.equal(p.stepGapText(120_000), '2 min later');
assert.equal(p.prepareText(120_000), 'Took 2 min to prepare');
assert.equal(p.prepareText(10_000), 'Took under a minute to prepare');
assert.equal(p.startToSentText(120_000), '2 min from start to sent');
t.pass('durations');

console.log(t.checks.length + ' checks passed');
