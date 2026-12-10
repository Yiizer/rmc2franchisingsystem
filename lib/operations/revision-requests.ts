import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { AppError, allUsers, audit, inquiry, notify, persist, transaction } from './database';
import { visibleOwnerIds } from './owner-access';
import { lockedInquiry } from './inquiry-index';
import { assertClientReady } from './client-service';
import { deliveredSubmission, revisionBlocked } from './client-rules';
import { canFileProgressReport, canPrepareProposal } from './permissions';
import { ownerClient } from './owner-view';
import type { OwnerClient } from './owner-view';
import { REVISION_ITEMS, REVISION_NOTE_MAX, REVISION_NOTE_MIN } from './types';
import type { InquiryRecord, RevisionItem, RevisionRequest, Staff } from './types';

export { REVISION_ITEMS };

const keys = REVISION_ITEMS.map(item => item.key) as [RevisionItem, ...RevisionItem[]];
const inputSchema = z.object({
  items: z.array(z.enum(keys)).min(1, 'Tick at least one thing to change.').max(REVISION_ITEMS.length).refine(list => new Set(list).size === list.length, 'Each item can be ticked once.'),
  note: z.string().trim().min(REVISION_NOTE_MIN, `Write at least ${REVISION_NOTE_MIN} characters about what to change.`).max(REVISION_NOTE_MAX, `The note must be ${REVISION_NOTE_MAX} characters or fewer.`),
}).strict();
const notFound = () => new AppError('Not found', 404);
const labelOf = (key: RevisionItem) => REVISION_ITEMS.find(item => item.key === key)?.label || key;

/**
 * The owning Division Head / SOA asks for a revision of a released proposal. Same ownership rule as a progress report: the owner, or the Division Head of the
 * owning SOA's division (404 for anyone else's client, 403 for staff roles). The inquiry returns to the preparer as "Revision requested"; protection and
 * its end date are untouched, and the owner keeps the released PDF until a new version is released (releaseInApp closes the request).
 */
export async function requestRevision(id: string, user: Staff, input: unknown): Promise<OwnerClient> {
  if (!canFileProgressReport(user)) throw new AppError('Only the Division Head or SOA who owns this client can request a revision.', 403);
  const body = inputSchema.parse(input);
  const early = await inquiry(id).catch(() => { throw notFound(); });
  if (!early.ownerId || !(await visibleOwnerIds(user)).has(early.ownerId)) throw notFound();
  const saved = await transaction(async () => {
    const record = await lockedInquiry(id);
    if (!record.ownerId || !(await visibleOwnerIds(user)).has(record.ownerId)) throw notFound();
    const blocked = revisionBlocked(record);
    if (blocked) throw new AppError(blocked, 409);
    await assertClientReady(record, false, false, 'a revision can be requested');
    const latest = deliveredSubmission(record)!, at = new Date().toISOString(), revision = record.revision, handled = [...record.handledBy];
    const request: RevisionRequest = { id: randomUUID(), at, by: user.id, items: body.items, note: body.note, fromVersion: latest.version, status: 'open' };
    record.revisionRequests = [...(record.revisionRequests || []), request];
    record.status = 'Revision requested';
    const labels = body.items.map(labelOf).join(', ');
    const onBehalf = record.ownerId !== user.id ? ' on behalf of ' + (record.ownerAgent?.name || 'the SOA') : '';
    audit(record, user, `Revision requested${onBehalf} on v${latest.version}: ${labels}. Note: ${body.note}`);
    record.handledBy = handled; // an owner never becomes one of the staff who handled the client
    await persist(record, revision);
    const staff = new Set((await allUsers()).filter(person => person.active && canPrepareProposal(person)).map(person => person.id));
    const recipients = [...new Set([latest.submittedBy, ...record.handledBy.filter(person => staff.has(person))])];
    await notify(record, 'Revision requested', `${record.fields.company || record.id} · ${onBehalf ? user.name + ' asked' + onBehalf : 'the agent asked'} to change: ${labels}. Note: ${body.note}`, recipients);
    return record;
  });
  return ownerClient(user, saved.id);
}
