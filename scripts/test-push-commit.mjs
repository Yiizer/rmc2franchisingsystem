// L1: Phone pushes must only send if their notification row actually committed (never after a rolled-back transaction).
// Local only (harness, isolated SQLite, local ephemeral VAPID keys, stubbed web-push — zero network).
//   node scripts/test-push-commit.mjs
import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { register } from 'tsx/esm/api';
import webpush from 'web-push';
import { setup } from './feedback-harness.mjs';

register();
const t = await setup('push-commit');
const vapid = webpush.generateVAPIDKeys();
process.env.RMC2_VAPID_PUBLIC_KEY = vapid.publicKey;
process.env.RMC2_VAPID_PRIVATE_KEY = vapid.privateKey;
process.env.RMC2_VAPID_SUBJECT = 'mailto:test@rmc2.local';

const sent = [];
const originalSend = webpush.sendNotification;
webpush.sendNotification = async (sub, payload) => {
  sent.push({ endpoint: sub.endpoint, payload: JSON.parse(payload) });
  return { statusCode: 201 };
};

const push = await t.load('push');
const moaStaff = await t.load('moa-staff');
const pg = await t.load('store-postgres');

const emerson = t.user('emerson'), cryssa = t.user('cryssa'), soa = t.user('soa');
const now = new Date().toISOString();
const subSql = 'INSERT INTO push_subscriptions(id,user_id,endpoint,p256dh,auth,label,created_at,last_used_at) VALUES (?,?,?,?,?,?,?,?)';
await t.db.run(subSql, 'sub-soa', soa.id, 'https://fcm.googleapis.com/fcm/send/test-soa', 'B'.repeat(40), 'A'.repeat(16), 'SOA phone', now, '');
await t.db.run(subSql, 'sub-cryssa', cryssa.id, 'https://fcm.googleapis.com/fcm/send/test-cryssa', 'C'.repeat(40), 'D'.repeat(16), 'Cryssa phone', now, '');

async function seedAwaitingMoa(tag) {
  const id = 'INQ-2026-' + tag;
  const fields = {
    company: '[TEST] Push Commit ' + tag, sector: 'Private', industry: 'Services', address: 'Antipolo City, Rizal',
    division: 'Division 4', branch: 'Antipolo', requestDate: '2026-12-13', agentName: 'Andrea Mendoza',
    agentEmail: 'agent@example.test', agentPhone: '09171234567', contactName: 'Ariana Santos',
    contactEmail: 'contact@example.test', contactPhone: '09981234567', contactPosition: 'HR Manager',
    addressee: 'Ariana Santos', addresseePosition: 'HR Manager', requestedPlan: 'Group healthcare',
    existingProvider: 'None', payment: 'Annual', employees: '20', dependents: '0',
    employeeAges: '25–50', dependentAges: '', hospitals: '', dental: '',
  };
  const moaFields = { company: fields.company, address: fields.address, signatory: '[TEST] Juan Dela Cruz', designation: 'President', effectiveDate: '' };
  const gen = {
    id: randomUUID(), renderer: 'attached', templateId: 'm001', sourceHash: 'hash-' + tag,
    pdf: 'generated/' + randomUUID() + '.pdf', docx: '', filename: 'MOA', generatedAt: now,
    preparedBy: cryssa.id, fingerprint: 'fp-' + tag, fields: moaFields, pageCount: 2,
    attached: { filename: 'moa.pdf', size: 1234, sha256: 'hash-' + tag, text: 'yes' },
  };
  const record = {
    id, revision: 3, status: 'Sent', createdAt: now, updatedAt: now, ownerId: soa.id,
    fields, source: { filename: 'sample.xlsx', storage: '', sheet: 'Sheet1', cells: [], fields, receivedAt: now },
    email: { to: 'agent@example.test', subject: 'Proposal', body: '' }, emailOverrides: [], templateId: 'd024',
    submissions: [{ version: 1, at: now, submittedBy: cryssa.id, fields, email: { to: '', subject: '', body: '' }, emailOverrides: [], generated: gen, notes: '', warnings: [], delivery: { id: 'del-' + tag, at: now, mode: 'in-app', file: '' } }],
    handledBy: [cryssa.id], history: [], chat: [], notes: '', returnNote: '', returnFlags: [], detailRequests: [],
    moa: {
      status: 'MOA awaiting approval',
      requests: [{ id: 'req-' + tag, at: now, by: soa.id, fields: { signatory: moaFields.signatory, designation: moaFields.designation, effectiveDate: '' }, note: '', status: 'open' }],
      fields: moaFields, templateId: 'm001', generated: gen,
      submissions: [{ version: 1, at: now, submittedBy: cryssa.id, fields: moaFields, generated: gen, notes: '', warnings: [] }],
      revisionRequests: [], handledBy: [cryssa.id], preparedBy: cryssa.id, returnNote: '', returnFlags: [],
    },
  };
  await t.db.run('INSERT INTO inquiries(id,revision,data) VALUES (?,?,?)', id, record.revision, JSON.stringify(record));
  return record;
}

const flush = () => new Promise(resolve => setTimeout(resolve, 40));

try {
  // 1. Direct queuePushForNotice inside a transaction where persist() fails with 409 after releaseMoa().
  {
    const rec = await seedAwaitingMoa('90001');
    sent.length = 0;
    const errors = [];
    const origErr = console.error;
    console.error = (...args) => errors.push(args.join(' '));
    t.database.setNoticeHook(push.queuePushForNotice);
    try {
      let caught;
      try {
        await t.database.transaction(async () => {
          const fresh = await t.database.inquiry(rec.id);
          await moaStaff.releaseMoa(fresh, fresh.moa.submissions[0], emerson, new Date().toISOString());
          // Force persist() to fail with 409 (stale revision, simulating concurrent write / owner cancel).
          await t.database.persist(fresh, fresh.revision - 99);
        });
      } catch (err) { caught = err; }
      assert.equal(caught?.status, 409, 'persist fails with 409 on stale revision');
      await flush();
      const rows = await t.db.all('SELECT id FROM notifications WHERE data LIKE ?', '%' + rec.id + '%');
      assert.equal(rows.length, 0, 'rolled-back notice row is absent');
      assert.equal(sent.length, 0, 'no phone push is sent when transaction rolls back');
      assert.deepEqual(errors, [], 'no push queue error logged on rollback');
    } finally { console.error = origErr; }
    t.pass('Rolled-back releaseMoa (409 on persist): direct queuePushForNotice sends 0 pushes and logs 0 errors');
  }

  // 2. Simulated Next.js after(): callback captured with AsyncLocalStorage.snapshot() inside the transaction,
  //    then executed after the transaction has rolled back (and also without snapshot).
  {
    const rec = await seedAwaitingMoa('90002');
    sent.length = 0;
    const deferred = [];
    const captured = [];
    t.database.setNoticeHook((notice, clientName, ownerIds) => {
      const snap = AsyncLocalStorage.snapshot();
      deferred.push(() => snap(() => push.queuePushForNotice(notice, clientName, ownerIds)));
      captured.push({ notice, clientName, ownerIds });
    });
    let caught;
    try {
      await t.database.transaction(async () => {
        const fresh = await t.database.inquiry(rec.id);
        await moaStaff.releaseMoa(fresh, fresh.moa.submissions[0], emerson, new Date().toISOString());
        await t.database.persist(fresh, fresh.revision - 99);
      });
    } catch (err) { caught = err; }
    assert.equal(caught?.status, 409);
    assert.equal(deferred.length, 1, 'releaseMoa invoked noticeHook once before persist failed');

    const errors = [];
    const origErr = console.error;
    console.error = (...args) => errors.push(args.join(' '));
    try {
      // Run inside the captured rolled-back transaction's ALS snapshot (exact Next.js after() behavior).
      for (const fn of deferred) fn();
      await flush();
      // Also run outside any ALS snapshot (e.g. notice id simply missing from DB).
      for (const item of captured) push.queuePushForNotice(item.notice, item.clientName, item.ownerIds);
      await flush();
      assert.equal(sent.length, 0, 'deferred after() callback sends 0 pushes for a rolled-back notice');
      assert.deepEqual(errors, [], 'no push queue error logged when running inside rolled-back ALS snapshot');
    } finally { console.error = origErr; }
    t.pass('Simulated Next.js after() after rolled-back releaseMoa: notice row re-check skips push cleanly with 0 errors');
  }

  // 3. Committed releaseMoa: persist succeeds -> notice row exists -> both owner and submitter receive the push.
  {
    const rec = await seedAwaitingMoa('90003');
    sent.length = 0;
    const deferred = [];
    t.database.setNoticeHook((notice, clientName, ownerIds) => {
      const snap = AsyncLocalStorage.snapshot();
      deferred.push(() => snap(() => push.queuePushForNotice(notice, clientName, ownerIds)));
    });
    await t.database.transaction(async () => {
      const fresh = await t.database.inquiry(rec.id);
      const expected = fresh.revision;
      await moaStaff.releaseMoa(fresh, fresh.moa.submissions[0], emerson, new Date().toISOString());
      await t.database.persist(fresh, expected);
    });
    for (const fn of deferred) fn();
    await flush();
    assert.equal(sent.length, 2, 'committed releaseMoa sends pushes to submitter and owner');
    assert.deepEqual(sent.map(s => s.endpoint).sort(), [
      'https://fcm.googleapis.com/fcm/send/test-cryssa',
      'https://fcm.googleapis.com/fcm/send/test-soa',
    ]);
    assert.ok(sent.every(s => s.payload.title === 'MOA released' && s.payload.body === rec.fields.company));
    t.pass('Committed releaseMoa: notice row exists and both owner and submitter receive the MOA released push');
  }

  // 4. Postgres store outsideTransaction exits an aborted transaction scope cleanly.
  {
    const queries = [];
    const makeTx = () => ({ unsafe: async sql => { queries.push('tx:' + sql); return []; } });
    const fakeSql = {
      unsafe: async sql => { queries.push('pool:' + sql); return []; },
      begin: async run => run(makeTx()),
      end: async () => {},
    };
    const store = pg.createPostgresStore('postgres://u:p@127.0.0.1:1/x', { sql: fakeSql, sleep: async () => {}, random: () => 0 });
    let snap;
    try {
      await store.transaction(async () => {
        snap = AsyncLocalStorage.snapshot();
        throw new Error('rollback');
      });
    } catch { /* expected */ }
    // Inside aborted ALS without outsideTransaction: throws ROLLED_BACK.
    await assert.rejects(() => snap(() => store.get('SELECT 1')), /rolled back/);
    // Inside aborted ALS with outsideTransaction: runs cleanly on the pool.
    await snap(() => store.outsideTransaction(() => store.get('SELECT id FROM notifications WHERE id=?', 'n1')));
    assert.ok(queries.some(q => q === 'pool:SELECT id FROM notifications WHERE id=$1'));
    t.pass('Postgres store outsideTransaction runs cleanly on the pool even from a rolled-back ALS snapshot');
  }

  // 5. Push titles for MOA notices: MOA revision closed -> decision; cancelled titles stay in-app only (matching proposals).
  {
    assert.equal(push.pushTypeForTitle('MOA requested'), 'inquiry');
    assert.equal(push.pushTypeForTitle('MOA revision requested'), 'inquiry');
    assert.equal(push.pushTypeForTitle('MOA awaiting approval'), 'approval');
    assert.equal(push.pushTypeForTitle('MOA needs correction'), 'decision');
    assert.equal(push.pushTypeForTitle('MOA released'), 'decision');
    assert.equal(push.pushTypeForTitle('MOA request closed'), 'decision');
    assert.equal(push.pushTypeForTitle('MOA revision closed'), 'decision');
    assert.equal(push.pushTypeForTitle('MOA request cancelled'), null);
    assert.equal(push.pushTypeForTitle('MOA revision cancelled'), null);
    t.pass('pushTypeForTitle maps MOA revision closed -> decision and leaves cancelled titles in-app only');
  }

  // 6. selfReleaseMoa failure catch: if owner cancels between submitMoa and decideMoa, do NOT notify approvers or say "waiting in the Approval Queue";
  //    if still MOA awaiting approval (e.g., decideMoa fails for another reason), DO notify approvers and say "waiting in the Approval Queue".
  {
    const { createHash } = await import('node:crypto');
    const makePreparingMoa = async (tag) => {
      const id = 'INQ-2026-' + tag;
      const fields = {
        company: '[TEST] SelfRelease Catch ' + tag, sector: 'Private', industry: 'Services', address: 'Antipolo City, Rizal',
        division: 'Division 4', branch: 'Antipolo', requestDate: '2026-12-13', agentName: 'Andrea Mendoza',
        agentEmail: 'agent@example.test', agentPhone: '09171234567', contactName: 'Ariana Santos',
        contactEmail: 'contact@example.test', contactPhone: '09981234567', contactPosition: 'HR Manager',
        addressee: 'Ariana Santos', addresseePosition: 'HR Manager', requestedPlan: 'Group healthcare',
        existingProvider: 'None', payment: 'Annual', employees: '20', dependents: '0',
        employeeAges: '25–50', dependentAges: '', hospitals: '', dental: '',
      };
      const moaFields = { company: fields.company, address: fields.address, signatory: '[TEST] Juan Dela Cruz', designation: 'President', effectiveDate: '' };
      const sha = createHash('sha256').update('pdf-' + tag).digest('hex');
      const fp = createHash('sha256').update(JSON.stringify({ attached: sha, templateId: '' })).digest('hex');
      const gen = {
        id: randomUUID(), renderer: 'attached', templateId: '', sourceHash: sha,
        pdf: 'generated/' + randomUUID() + '.pdf', docx: '', filename: 'MOA', generatedAt: now,
        preparedBy: emerson.id, fingerprint: fp, fields: moaFields, pageCount: 2,
        attached: { filename: 'moa.pdf', size: 1234, sha256: sha, text: 'yes' },
      };
      const record = {
        id, revision: 3, status: 'Sent', createdAt: now, updatedAt: now, ownerId: soa.id,
        fields, source: { filename: 'sample.xlsx', storage: '', sheet: 'Sheet1', cells: [], fields, receivedAt: now },
        email: { to: 'agent@example.test', subject: 'Proposal', body: '' }, emailOverrides: [], templateId: 'd024',
        submissions: [{ version: 1, at: now, submittedBy: emerson.id, fields, email: { to: '', subject: '', body: '' }, emailOverrides: [], generated: gen, notes: '', warnings: [], delivery: { id: 'del-' + tag, at: now, mode: 'in-app', file: '' } }],
        handledBy: [emerson.id], history: [], chat: [], notes: '', returnNote: '', returnFlags: [], detailRequests: [],
        moa: {
          status: 'Preparing MOA',
          requests: [{ id: 'req-' + tag, at: now, by: soa.id, fields: { signatory: moaFields.signatory, designation: moaFields.designation, effectiveDate: '' }, note: '', status: 'open' }],
          fields: moaFields, templateId: '', generated: gen,
          submissions: [], revisionRequests: [], handledBy: [emerson.id], preparedBy: emerson.id, returnNote: '', returnFlags: [],
        },
      };
      await t.db.run('INSERT INTO inquiries(id,revision,data) VALUES (?,?,?)', id, record.revision, JSON.stringify(record));
      const tok = await t.session(emerson);
      await t.db.run('INSERT INTO inquiry_activity(session,tab,inquiry_id,user_id,started_at,seen_at) VALUES (?,?,?,?,?,?)', tok, 'tab-' + tag, id, emerson.id, now, now);
      return record;
    };

    // Case A: owner cancels between submitMoa and decideMoa.
    const recA = await makePreparingMoa('90011');
    const origTx = t.db.transaction.bind(t.db);
    let txCount = 0;
    t.db.transaction = async (run, opts) => {
      const idx = ++txCount;
      const result = await origTx(run, opts);
      if (idx === 1) {
        // Simulate owner cancelling the MOA request right after submitMoa committed.
        const current = await t.get(recA.id);
        current.moa.status = 'Not requested';
        current.moa.requests[0].status = 'cancelled';
        current.moa.submissions = [];
        delete current.moa.generated;
        current.revision += 1;
        await t.db.run('UPDATE inquiries SET revision=?,data=? WHERE id=?', current.revision, JSON.stringify(current), recA.id);
      }
      return result;
    };
    let errA;
    try {
      await moaStaff.selfReleaseMoa(recA.id, emerson, { revision: recA.revision });
    } catch (e) { errA = e; } finally { t.db.transaction = origTx; }
    assert.ok(errA && errA.status === 409, 'selfReleaseMoa fails with 409 after concurrent cancel');
    assert.ok(!/Approval Queue/i.test(errA.message), 'must NOT claim waiting in the Approval Queue when cancelled: ' + errA.message);
    const noticesA = (await t.db.all('SELECT data FROM notifications')).map(r => JSON.parse(r.data)).filter(n => n.inquiryId === recA.id && n.title === 'MOA awaiting approval');
    assert.equal(noticesA.length, 0, 'must NOT notify approvers when MOA is no longer awaiting approval');
    t.pass('selfReleaseMoa catch: when cancelled mid-flight, rethrows plain message and sends 0 MOA awaiting approval notices');

    // Case B: still MOA awaiting approval when decideMoa fails (e.g., ownerId removed mid-flight).
    const recB = await makePreparingMoa('90012');
    txCount = 0;
    t.db.transaction = async (run, opts) => {
      const idx = ++txCount;
      const result = await origTx(run, opts);
      if (idx === 1) {
        const current = await t.get(recB.id);
        delete current.ownerId;
        await t.db.run('UPDATE inquiries SET data=? WHERE id=?', JSON.stringify(current), recB.id);
      }
      return result;
    };
    let errB;
    try {
      await moaStaff.selfReleaseMoa(recB.id, emerson, { revision: recB.revision });
    } catch (e) { errB = e; } finally { t.db.transaction = origTx; }
    assert.ok(errB && /waiting in the Approval Queue/i.test(errB.message), 'still awaiting approval -> mentions Approval Queue: ' + errB?.message);
    const noticesB = (await t.db.all('SELECT data FROM notifications')).map(r => JSON.parse(r.data)).filter(n => n.inquiryId === recB.id && n.title === 'MOA awaiting approval');
    assert.equal(noticesB.length, 1, 'still awaiting approval -> notifies approvers');
    t.pass('selfReleaseMoa catch: when still MOA awaiting approval, notifies approvers and mentions Approval Queue');
  }

  console.log(`\n${t.checks.length}/${t.checks.length} push commit checks passed.`);
} finally {
  webpush.sendNotification = originalSend;
}
