import { z } from 'zod';
import { AppError, allUsers, audit, db, lockInquiryRows, notify, persist, transaction } from './database';
import { lockedInquiry } from './inquiry-index';
import { colleagueHolding } from './activity';
import { canApproveProposal, canPrepareProposal } from './permissions';
import { discardOpenMoaAttempt, hasActiveMoa, moaReleased, moaStatus } from './moa-state';
import type { InquiryRecord, Staff } from './types';

// Staff side of the MOA track. Nobody is emailed: every step is an in-app notice.

const closeSchema = z.object({
  revision: z.number().int(),
  reason: z.string().trim().min(3, 'Write at least 3 characters on why no MOA is needed.').max(500, 'The reason must be 500 characters or fewer.'),
}).strict();

/**
 * A Head or approving Supervisor closes an open MOA request without an MOA. The owner sees the reason in the portal and may request again; the proposal
 * may be revised again (nothing was released). Refused while an MOA for the request is waiting for approval (approve or return it first) and while a
 * colleague is handling the inquiry. Mirrors closeRevisionWithoutChanges (lease check and clean-up) and cancelMoaRequest (lock order, draft discard).
 */
export async function closeMoaRequest(id: string, user: Staff, input: unknown): Promise<InquiryRecord> {
  if (!canApproveProposal(user)) throw new AppError('Only the Head or an approving supervisor can close an MOA request.', 403);
  const body = closeSchema.parse(input);
  return await transaction(async () => {
    const record = await lockedInquiry(id);
    await lockInquiryRows([id]); // row before lease:, the order start-handling uses
    await db.lock('lease:' + id);
    if (record.revision !== body.revision) throw new AppError('Reload this inquiry before closing the MOA request.', 409);
    const open = record.moa?.requests?.find(item => item.status === 'open');
    if (!record.moa || !hasActiveMoa(record) || !open) throw new AppError('There is no open MOA request to close.', 409);
    if (moaStatus(record) === 'MOA awaiting approval') throw new AppError('An MOA for this request is waiting for approval. Approve or return it first.', 409);
    const holder = await colleagueHolding(id, user);
    if (holder) throw new AppError('A colleague is handling this inquiry. Ask them to release it first.', 423);
    const at = new Date().toISOString(), handlers = [...(record.moa.handledBy || [])];
    Object.assign(open, { status: 'closed' as const, closedAt: at, closedBy: user.id, closedReason: body.reason });
    const released = moaReleased(record);
    if (!released) discardOpenMoaAttempt(record.moa); else delete record.moa.generated; // nothing of an unreleased attempt carries over
    record.moa.status = released ? 'MOA released' : 'Not requested';
    audit(record, user, `Closed the MOA request without an MOA: ${body.reason}`);
    await persist(record, body.revision);
    await db.run('DELETE FROM inquiry_activity WHERE inquiry_id=?', id); await db.run('DELETE FROM inquiry_handover WHERE inquiry_id=?', id);
    const company = record.fields.company || record.id;
    await notify(record, 'MOA request closed', `${company} · ${user.name} closed your MOA request: ${body.reason}`, [...(record.ownerId ? [record.ownerId] : []), ...(open.by !== record.ownerId ? [open.by] : [])], true);
    const staff = new Set((await allUsers()).filter(person => person.active && canPrepareProposal(person)).map(person => person.id));
    await notify(record, 'MOA request closed', `${company} · ${user.name} closed the MOA request without an MOA.`, handlers.filter(person => person !== user.id && staff.has(person)));
    return record;
  });
}
