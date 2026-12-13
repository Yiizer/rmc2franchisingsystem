// Pure MOA rules (types, request/revision gates, template pairing, file name, prefill). No server, no network.   node scripts/test-moa-rules.mjs
import assert from 'node:assert/strict';
import { setup } from './feedback-harness.mjs';

const t = await setup('moa-rules');
const r = await t.load('moa-rules');
const NOW = Date.parse('2026-12-13T00:00:00Z'), DAY = 86400000;
const iso = ms => new Date(ms).toISOString();
const fields = { company: 'Benguet State University', address: 'La Trinidad, Benguet', addressee: 'Dr. Maria Cruz', addresseePosition: 'University President', division: 'Division 4', branch: 'Antipolo' };
const released = { version: 1, at: iso(NOW - 5 * DAY), fields, delivery: { id: 'd1', at: iso(NOW - 5 * DAY), mode: 'in-app', file: 'x.pdf' } };
const rec = (over = {}) => ({ id: 'r1', status: 'Sent', fields, source: { fields }, detailRequests: [], submissions: [released], revisionRequests: [], progressReports: [], ...over });

// status and locks
assert.equal(r.moaStatus({}), 'Not requested');
assert.equal(r.moaStatus({ moa: { status: 'MOA released' } }), 'MOA released');
assert.equal(r.proposalLockedByMoa({ moa: { status: 'Preparing MOA', submissions: [] } }), true);
assert.equal(r.proposalLockedByMoa({ moa: { status: 'Not requested', submissions: [] } }), false);
assert.equal(r.proposalLockedByMoa({}), false);
assert.equal(r.proposalLockedByMoa({ moa: { status: 'Not requested', requests: [{ status: 'cancelled' }], submissions: [{ delivery: { id: 'x' } }] } }), true);
assert.equal(r.hasActiveMoa({ moa: { status: 'MOA released' } }), false);
assert.equal(r.hasActiveMoa({ moa: { status: 'MOA revision requested' } }), true);
assert.equal(r.moaWorkable({ moa: { status: 'MOA requested' } }), true);
assert.equal(r.moaWorkable({ moa: { status: 'Preparing MOA' } }), true);
assert.equal(r.moaWorkable({ moa: { status: 'MOA needs correction' } }), true);
assert.equal(r.moaWorkable({ moa: { status: 'MOA revision requested' } }), true);
assert.equal(r.moaWorkable({ moa: { status: 'MOA awaiting approval' } }), false);
assert.equal(r.moaWorkable({ moa: { status: 'MOA released' } }), false);
assert.equal(r.moaWorkable({ moaStatus: 'Preparing MOA' }), true);
assert.equal(r.moaWorkable({ moaStatus: 'MOA awaiting approval' }), false);
assert.equal(r.moaReleased({ moa: { submissions: [{}] } }), false);
assert.equal(typeof r.manilaMonthYear, 'function');
assert.equal(r.manilaMonthYear(new Date('2026-12-31T16:30:00Z')), 'January 2027');
assert.equal(r.manilaMonthYear('2026-12-13T04:00:00Z'), 'December 2026');
assert.equal(r.longDate('2027-01-15'), 'January 15, 2027');
assert.equal(r.longDate(''), '');
assert.equal(r.longDate('not-a-date'), '');
const types = await t.load('types');
assert.deepEqual(types.MOA_FIELD_LABELS, {
  company: 'Account name',
  address: 'Address',
  signatory: 'Signatory',
  designation: 'Designation',
  effectiveDate: 'Effective date',
  content: 'MOA content (terms)',
  template: 'MOA template',
});
assert.equal(types.MOA_REVISION_ITEMS.find(i => i.key === 'template')?.label, 'Different template / plan');
assert.equal(types.MOA_REVISION_ITEMS.find(i => i.key === 'content')?.label, 'MOA content (terms)');
const checks = await t.load('release-checks');
assert.equal(checks.MOA_COMPARE.length, 4);
assert.equal(checks.MOA_COMPARE.find(c => c.key === 'signatory')?.fromProposal(fields), 'Dr. Maria Cruz');
t.pass('status, release, proposal lock and shared contract helpers');

// file name
assert.equal(r.MOA_FILENAME_PREFIX, 'RMC2 - MOA - ');
const base = { division: 'Division 4', branch: 'Antipolo', family: 'Total CorpoShield', company: 'Benguet State University', number: 1, revision: 0 };
assert.equal(r.moaFileName(base), 'RMC2 - MOA - DIV4 - ANTIPOLO - TOTAL CORPOSHIELD - BENGUET STATE UNIVERSITY - 0001.pdf');
assert.ok(r.moaFileName({ ...base, revision: 2 }).endsWith(' - 0001 - REV002.pdf'));
assert.equal(r.moaFileName({ ...base, branch: '' }), 'RMC2 - MOA - DIV4 - TOTAL CORPOSHIELD - BENGUET STATE UNIVERSITY - 0001.pdf');
for (const division of ['Unconfirmed', 'Unassigned', '', undefined]) assert.ok(!r.moaFileName({ ...base, division }).includes('DIV'), String(division));
assert.equal(r.moaDivisionCode('Division 4'), 'DIV4');
assert.equal(r.moaDivisionCode('Unconfirmed'), '');
const longFull = r.moaFileName({ ...base, company: 'x'.repeat(90) });
assert.ok(longFull.length <= 100, 'whole MOA file name stays <= 100 chars: ' + longFull.length);
assert.ok(longFull.startsWith('RMC2 - MOA - DIV4 - ANTIPOLO - TOTAL CORPOSHIELD - '));
assert.ok(longFull.endsWith(' - 0001.pdf'));
assert.equal(longFull.split(' - ')[5], 'X'.repeat(38));
const longRev = r.moaFileName({ ...base, company: 'x'.repeat(90), revision: 2 });
assert.ok(longRev.length <= 100 && longRev.startsWith('RMC2 - MOA - ') && longRev.endsWith(' - 0001 - REV002.pdf'));
const longNoDivBranch = r.moaFileName({ division: '', branch: '', family: 'BureauHealth', company: 'x'.repeat(90), number: 1, revision: 0 });
assert.ok(longNoDivBranch.length <= 100);
assert.equal(longNoDivBranch.split(' - ')[3], 'X'.repeat(60), '60-char account cap stays an upper bound when room allows');
const longestReal = r.moaFileName({ division: 'Division 1', branch: 'Cebu APM Centrale', family: 'Total CorpoHealthCheck', company: 'x'.repeat(90), number: 12, revision: 1 });
assert.ok(longestReal.length <= 100 && longestReal.startsWith('RMC2 - MOA - DIV1 - CEBU APM CENTRALE - TOTAL CORPOHEALTHCHECK - ') && longestReal.endsWith(' - 0012 - REV001.pdf'));
assert.equal(r.moaFileName({ ...base, company: 'A/B: "C"' }).split(' - ')[5], 'AB C');
t.pass('file name');

// template pairing
const moas = [
  { id: 'm1', kind: 'moa', active: false, proposalTemplateIds: ['d094'] },
  { id: 'm2', kind: 'moa', name: 'CorpoShield PEC & dreaded MOA', active: true, proposalTemplateIds: ['d095'] },
];
assert.equal(r.suggestedMoaTemplate('d095', moas).id, 'm2');
assert.equal(r.suggestedMoaTemplate('d023', moas), undefined);
assert.equal(r.suggestedMoaTemplate('d094', moas), undefined);
t.pass('suggested template');

// request gates, every message
assert.equal(r.moaRequestBlocked(rec(), NOW), undefined);
assert.equal(r.moaRequestBlocked(rec({ moa: { status: 'MOA requested', submissions: [] } }), NOW), 'An MOA request for this client is already open.');
assert.equal(r.moaRequestBlocked(rec({ status: 'Preparing proposal' }), NOW), 'Only a released proposal can have an MOA.');
assert.equal(r.moaRequestBlocked(rec({ submissions: [{ ...released, delivery: undefined }] }), NOW), 'Only a released proposal can have an MOA.');
assert.equal(r.moaRequestBlocked(rec(), NOW + 40 * DAY), 'Protection for this client has ended, so an MOA cannot be requested.');
assert.equal(r.moaRequestBlocked(rec({ closure: { kind: 'declined' } }), NOW), 'Protection for this client has ended, so an MOA cannot be requested.');
assert.equal(r.moaRequestBlocked(rec({ revisionRequests: [{ status: 'open' }] }), NOW), 'Finish or cancel the open proposal revision first.');
assert.equal(r.moaRequestBlocked(rec({ revisionRequests: [{ status: 'cancelled' }] }), NOW), undefined);
assert.equal(r.moaRequestBlocked(rec({ moa: { status: 'MOA released', submissions: [{ delivery: { id: 'm' } }], revisionRequests: [] } }), NOW), 'An MOA was already released. Request an MOA revision instead.');
assert.equal(r.moaRequestBlocked(rec({ moa: { status: 'Not requested', submissions: [{ delivery: { id: 'm' } }] } }), NOW), 'An MOA was already released. Request an MOA revision instead.');
t.pass('moaRequestBlocked messages');

// revision gates
const out = over => rec({ moa: { status: 'MOA released', submissions: [{ delivery: { id: 'm' } }], revisionRequests: [], ...over } });
assert.equal(r.moaRevisionBlocked(out(), NOW), undefined);
assert.equal(r.moaRevisionBlocked(rec(), NOW), 'Only a released MOA can be revised.');
assert.equal(r.moaRevisionBlocked(out(), NOW + 40 * DAY), 'Protection for this client has ended, so an MOA revision cannot be requested.');
assert.equal(r.moaRevisionBlocked(out({ revisionRequests: [{ status: 'open' }] }), NOW), 'An MOA revision request for this client is already open.');
assert.equal(r.moaRevisionBlocked(out({ status: 'MOA revision requested', revisionRequests: [{ status: 'open' }] }), NOW), 'An MOA revision request for this client is already open.');
assert.equal(r.moaRevisionBlocked(out({ status: 'Preparing MOA', revisionRequests: [{ status: 'open' }] }), NOW), 'An MOA revision request for this client is already open.');
assert.equal(r.moaRevisionBlocked(out({ revisionRequests: [{ status: 'done' }] }), NOW), undefined);
t.pass('moaRevisionBlocked');

// prefill from the delivered proposal, not the working fields
const draft = rec({ fields: { ...fields, company: 'Edited Later', addressee: 'Someone Else' } });
assert.deepEqual(r.prefillMoaFields(draft), { company: 'Benguet State University', address: 'La Trinidad, Benguet', signatory: 'Dr. Maria Cruz', designation: 'University President', effectiveDate: '' });
t.pass('prefill');

// cancelStaleMoa & discardOpenMoaAttempt & releasedMoa & colleaguePreparer
const state = await t.load('moa-state');
assert.equal(state.releasedMoa(undefined), undefined);
assert.equal(state.releasedMoa({ submissions: [{ version: 1 }, { version: 2, delivery: { id: 'd2' } }, { version: 3 }] })?.version, 2);
assert.equal(state.colleaguePreparer({ preparedBy: 'cryssa' }, { preparedBy: 'jefferson' }, 'emerson'), 'jefferson');
assert.equal(state.colleaguePreparer({ preparedBy: 'cryssa' }, { preparedBy: 'emerson' }, 'emerson'), 'cryssa');
assert.equal(state.colleaguePreparer({ preparedBy: 'emerson' }, { preparedBy: 'emerson' }, 'emerson'), undefined);
assert.equal(state.colleaguePreparer(undefined, undefined, 'emerson'), undefined);
const open = { status: 'open' };
const a = { closure: { kind: 'declined' }, moa: { status: 'MOA requested', requests: [{ ...open }], revisionRequests: [], submissions: [], generated: {}, notes: 'stale note' } };
a.moa.handledBy = ['cryssa']; a.history = []; a.revision = 5;
const staleA = state.cancelStaleMoa(a);
assert.deepEqual(staleA, { notify: ['cryssa'], kind: 'declined', subject: 'request' });
assert.equal(state.cancelStaleMoa(a), undefined);
assert.deepEqual([a.history.length, a.history[0].action, a.history[0].actorId, a.revision], [1, 'MOA request cancelled automatically: the client was closed.', 'system', 5]);
assert.deepEqual([a.moa.status, a.moa.requests[0].status, a.moa.requests[0].cancelledReason, a.moa.generated, a.moa.notes], ['Not requested', 'cancelled', 'The client was closed.', undefined, undefined]);
const b = {
  closure: { kind: 'transferred' }, history: [], revision: 8,
  moa: {
    status: 'MOA revision requested', handledBy: ['cryssa'], templateId: 'm2', fields: { signatory: 'B' },
    requests: [{ status: 'done' }], revisionRequests: [{ ...open }],
    submissions: [{ delivery: { id: 'd' }, generated: { templateId: 'm1' }, fields: { signatory: 'A' } }, { version: 2 }],
    generated: { id: 'g' }, notes: 'abandoned revision note', returnNote: 'old', returnFlags: ['x'],
  },
};
const staleB = state.cancelStaleMoa(b);
assert.deepEqual(staleB, { notify: ['cryssa'], kind: 'transferred', subject: 'revision' });
assert.equal(state.cancelStaleMoa(b), undefined);
assert.deepEqual([b.history.length, b.history[0].action, b.history[0].actorId, b.revision], [1, 'MOA revision request cancelled automatically: the client was closed.', 'system', 8]);
assert.deepEqual([b.moa.status, b.moa.requests[0].status, b.moa.revisionRequests[0].status, b.moa.revisionRequests[0].cancelledReason, b.moa.submissions.length, b.moa.generated, b.moa.notes], ['MOA released', 'done', 'cancelled', 'The client was closed.', 1, undefined, undefined]);
assert.equal(b.moa.templateId, 'm1');
assert.deepEqual(b.moa.fields, { signatory: 'A' });
assert.notEqual(b.moa.fields, b.moa.submissions[0].fields);
const c = { moa: { status: 'MOA requested', requests: [{ ...open }], revisionRequests: [], submissions: [] } };
state.cancelStaleMoa(c); state.cancelStaleMoa({ closure: { kind: 'declined' } });
assert.equal(c.moa.status, 'MOA requested');
t.pass('cancelStaleMoa');

// sql-dialect nested jsonText (Postgres -> / ->> and SQLite json_extract)
const dialect = await t.load('sql-dialect');
assert.equal(dialect.jsonText('postgres', 'i.data', 'status'), "(i.data->>'status')");
assert.equal(dialect.jsonText('sqlite', 'i.data', 'status'), "json_extract(i.data,'$.status')");
assert.equal(dialect.jsonText('postgres', 'i.data', 'moa', 'status'), "(i.data->'moa'->>'status')");
assert.equal(dialect.jsonText('sqlite', 'i.data', 'moa', 'status'), "json_extract(i.data,'$.moa.status')");
assert.equal(dialect.jsonText('postgres', 'i.data', 'a', 'b', 'c'), "(i.data->'a'->'b'->>'c')");
assert.equal(dialect.jsonText('sqlite', 'i.data', 'a', 'b', 'c'), "json_extract(i.data,'$.a.b.c')");
t.pass('sql-dialect nested jsonText');
console.log(t.checks.length + ' checks passed');
