import { db, inquiry, jsonParam } from './database';
import { clientIdentityKeys, clientState, lastActivityAt, protectionFor, reviewClient } from './client-rules';
import { getOrganizationList } from './organization-list';
import type { OrganizationList } from './organizations';
import { isSampleForm, reportStatus } from './types';
import { hasSharedMobile } from './phone';
import { moaStatus } from './moa-state';
import type { ClientReview, ClientState, InquiryRecord, InquirySummary } from './types';
import type { SqlParam } from './store';

export function inquirySummary(record: InquiryRecord): InquirySummary {
  return {
    id: record.id, revision: record.revision, status: record.status,
    createdAt: record.createdAt, updatedAt: record.updatedAt,
    fields: Object.fromEntries(['company', 'division', 'agentName', 'contactName', 'addressee'].map(key => [key, record.fields[key] || ''])),
    templateId: record.templateId, handledBy: record.handledBy,
    ownerId: record.ownerId, lastActivityAt: lastActivityAt(record),
    pendingReportCount: (record.progressReports || []).filter(report => reportStatus(report) === 'pending').length,
    workProgress: record.workProgress, customized: !!record.customization,
    submittedAt: record.submissions.at(-1)?.at,
    deliveredAt: record.submissions.at(-1)?.delivery?.at,
    preparedBy: record.submissions.at(-1)?.generated.preparedBy,
    approvedBy: record.submissions.at(-1)?.decision?.action==='approve'?record.submissions.at(-1)?.decision?.actorId:undefined,
    sentBy: record.submissions.at(-1)?.delivery?.sentBy,
    ...(hasSharedMobile(record) ? {sharedMobile: true as const} : {}),
    ...(record.closure ? {closureReason: record.closure.reason, closureKind: record.closure.kind} : {}),
    // The MOA track (lists, Approval Queue, Archives badge). moaPreparedBy: submitter while awaiting approval, else who is preparing it now.
    moaStatus: moaStatus(record),
    ...(record.moa ? {
      moaPreparedBy: moaStatus(record) === 'MOA awaiting approval'
        ? (record.moa.submissions.at(-1)?.submittedBy ?? record.moa.preparedBy ?? record.moa.handledBy?.at(-1))
        : (record.moa.preparedBy ?? record.moa.submissions.at(-1)?.submittedBy ?? record.moa.handledBy?.at(-1)),
      moaSubmittedAt: record.moa.submissions.at(-1)?.at,
    } : {}),
  };
}

// Only identifying data and registration rules belong in this projection.
// Full history, document versions, source cells, emails and edited content are
// read from the authoritative inquiry only when its workspace is opened.
// Keep only the approved decisions so isRegistered() also holds for approved-but-undelivered records.
function registeredSubmissions(record: InquiryRecord) {
  return record.submissions.filter(item => item.decision?.action === 'approve').map(item => ({version: item.version, decision: item.decision})) as unknown as InquiryRecord['submissions'];
}
function clientProjection(record: InquiryRecord): InquiryRecord {
  const keys = ['company', 'contactName', 'addressee', 'agentName', 'agentEmail', 'agentPhone'];
  const fields = (values: Record<string, string>) => Object.fromEntries(keys.map(key => [key, values[key] || '']));
  return {
    id: record.id, revision: record.revision, status: record.status,
    createdAt: record.createdAt, updatedAt: record.updatedAt,
    fields: fields(record.fields), source: {...record.source, cells: [], fields: fields(record.source.fields)},
    closure: record.closure, protection: protectionFor(record) || undefined, clientReview: record.clientReview,
    // Owner identity feeds same-agent checks; a pending report holds protection past its date (client-rules hasPendingReport).
    ownerId: record.ownerId, ownerAgent: record.ownerAgent,
    progressReports: (record.progressReports || []).filter(report => reportStatus(report) === 'pending'),
    email: {to: '', subject: '', body: ''}, emailOverrides: [], templateId: '',
    handledBy: [], submissions: registeredSubmissions(record), history: [], chat: [], detailRequests: [],
    notes: '', returnNote: '', returnFlags: [],
  };
}

/**
 * Projects every queued inquiry into inquiry_summaries / inquiry_keys. Claims first: with work pending it takes the
 * `idx-sync` lock, then DELETE ... RETURNING takes the ids, so two requests never project the same ids and an
 * inquiry changed meanwhile is simply queued again by its trigger (no lost enqueue). Runs inside a transaction
 * (joining the caller's); a failure rolls the claim back with it. Must not run inside snapshot(): call it first.
 */
/** Inquiries per statement in an index sync (keeps SQLite and Postgres well under their parameter limits). */
const INDEX_BATCH = 200;
export async function synchronizeInquiryIndex() {
  if (!await db.get('SELECT id FROM inquiry_index_pending LIMIT 1')) return;
  await db.transaction(async () => {
    await db.lock('idx-sync');
    const orgs = await getOrganizationList(); // group keys come from the organization list as it is now
    const pending = (await db.all<{id: string}>('DELETE FROM inquiry_index_pending RETURNING id')).map(row => row.id);
    // Set-based, a batch at a time: a full reindex is a few statements per batch instead of four per inquiry, so the
    // idx-sync lock (and the request that runs this) is held for far less time. Same result as one inquiry at a time.
    for (let start = 0; start < pending.length; start += INDEX_BATCH) {
      const ids = pending.slice(start, start + INDEX_BATCH), marks = ids.map(() => '?').join(',');
      await db.run(`DELETE FROM inquiry_keys WHERE inquiry_id IN (${marks})`, ...ids);
      const rows = await db.all<{id: string; data: string}>(`SELECT id,data FROM inquiries WHERE id IN (${marks})`, ...ids);
      const found = new Set(rows.map(row => row.id)), gone = ids.filter(id => !found.has(id));
      if (gone.length) await db.run(`DELETE FROM inquiry_summaries WHERE id IN (${gone.map(() => '?').join(',')})`, ...gone);
      if (!rows.length) continue;
      const summaries: SqlParam[] = [], keys: SqlParam[] = [];
      for (const row of rows) {
        const record: InquiryRecord = JSON.parse(row.data);
        summaries.push(row.id, jsonParam(clientProjection(record)), jsonParam(inquirySummary(record)));
        if (!isSampleForm(record.source)) for (const [kind, value] of clientIdentityKeys(record, orgs)) keys.push(row.id, kind, value);
      }
      await db.run(`INSERT INTO inquiry_summaries (id,data,summary) VALUES ${rows.map(() => '(?,?,?)').join(',')} ON CONFLICT(id) DO UPDATE SET data=excluded.data,summary=excluded.summary`, ...summaries);
      if (keys.length) await db.run(`INSERT INTO inquiry_keys (inquiry_id,kind,value) VALUES ${Array.from({length: keys.length / 3}, () => '(?,?,?)').join(',')} ON CONFLICT DO NOTHING`, ...keys);
    }
  });
}

/** `sync:false` is for read-only contexts (snapshot): the caller ran synchronizeInquiryIndex() beforehand. */
export async function matchingInquiries(record: InquiryRecord, sync = true, orgs?: OrganizationList): Promise<InquiryRecord[]> {
  if (isSampleForm(record.source)) return [];
  if (sync) await synchronizeInquiryIndex();
  const keys = clientIdentityKeys(record, orgs ?? await getOrganizationList());
  if (!keys.length) return [];
  const where = keys.map(() => '(k.kind=? AND k.value=?)').join(' OR ');
  const rows = await db.all(`SELECT s.id,s.data FROM inquiry_summaries s WHERE s.id IN (SELECT k.inquiry_id FROM inquiry_keys k WHERE ${where})`,...keys.flat()) as {data: string}[];
  return rows.map(row => JSON.parse(row.data));
}

// ---- Duplicate-client registry locks (Postgres) -------------------------------------------------------------
// Two requests for the same client must not both pass the "no registration yet" check. Every registration-affecting
// transaction first takes a transaction-scoped advisory lock on each identity key of the record (`ck:<kind>:<value>`),
// in sorted order, and only then reads the matching registrations. For an edit, lock the union of the old and new keys.
// RMC2_PG_GLOBAL_REGISTRY_LOCK=1 swaps this for one global lock (fallback if per-key locking misbehaves in production).
export function registryLockKeys(...records: Pick<InquiryRecord, 'fields' | 'source'>[]): string[] { return registryLockKeysFor(undefined, ...records); }
/** With the organization list, a record of a listed organization also locks `ck:group:<id>`, so two requests for one organization cannot both pass the check at once. */
export function registryLockKeysFor(orgs: OrganizationList | undefined, ...records: Pick<InquiryRecord, 'fields' | 'source'>[]): string[] {
  const keys = new Set<string>();
  for (const record of records) if (!isSampleForm(record.source)) for (const [kind, value] of clientIdentityKeys(record, orgs)) keys.add(`ck:${kind}:${value}`);
  if (!keys.size) return [];
  return process.env.RMC2_PG_GLOBAL_REGISTRY_LOCK === '1' ? ['ck:global'] : [...keys].sort();
}
export async function lockRegistry(...records: Pick<InquiryRecord, 'fields' | 'source'>[]) { await lockRegistryWith([], ...records); }
/** `extra` are more `ck:` keys (for example `ck:group:<id>` of an organization about to change); they join the records' keys in one sorted set. */
async function lockRegistryWith(extra: string[], ...records: Pick<InquiryRecord, 'fields' | 'source'>[]) {
  if (db.dialect !== 'postgres') return;
  const keys = registryLockKeysFor(await getOrganizationList(), ...records);
  const all = keys[0] === 'ck:global' ? keys : [...new Set([...keys, ...extra])].sort();
  if (all.length) await db.lock(...all);
}
/**
 * Reads an inquiry, locks its client identity keys (plus those of any proposed new version), then reads it again so
 * everything after the lock sees what earlier lock holders committed. Call first inside the transaction.
 * SQLite: plain read (its global write lock already serialises).
 */
export async function lockedInquiry(id: string, proposed?: (current: InquiryRecord) => Pick<InquiryRecord, 'fields' | 'source'> | undefined, extraKeys: string[] = []): Promise<InquiryRecord> {
  const first = await inquiry(id);
  if (db.dialect !== 'postgres') return first;
  await lockRegistryWith(extraKeys, first, ...[proposed?.(first)].filter((item): item is Pick<InquiryRecord, 'fields' | 'source'> => !!item));
  return inquiry(id);
}
/** The client state of a record against its matching inquiries, with the organization list applied. */
export async function stateFor(record: InquiryRecord, sync = true, now?: number, list?: OrganizationList): Promise<ClientState> {
  const orgs = list ?? await getOrganizationList();
  return clientState(record, await matchingInquiries(record, sync, orgs), now, orgs);
}
/** The fresh client review of a record (duplicates, related units, missing unit), with the organization list applied. */
export async function reviewFor(record: InquiryRecord, sync = true): Promise<ClientReview> {
  const orgs = await getOrganizationList();
  return reviewClient(record, await matchingInquiries(record, sync, orgs), undefined, orgs);
}
