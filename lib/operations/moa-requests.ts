import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { AppError, allUsers, audit, db, inquiry, moaCatalog, notify, persist, transaction } from './database';
import { visibleOwnerIds } from './owner-access';
import { lockedInquiry } from './inquiry-index';
import { canFileProgressReport, canPrepareProposal } from './permissions';
import { ownerClient } from './owner-view';
import type { OwnerClient } from './owner-view';
import { moaRequestBlocked, prefillMoaFields, suggestedMoaTemplate } from './moa-rules';
import { deliveredSubmission } from './client-rules';
import { discardOpenMoaAttempt, hasActiveMoa, moaReleased } from './moa-state';
import type { InquiryRecord, MoaRequest, MoaTrack, Staff } from './types';

export { cancelStaleMoa } from './moa-state';

const text = (max: number) => z.string().trim().min(1).max(max);
const requestSchema = z.object({
  signatory: text(200),
  designation: text(200),
  templateId: z.string().trim().max(100).optional(),
  effectiveDate: z.union([z.literal(''), z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Enter the effective date as YYYY-MM-DD.')]).refine(value => !value || !Number.isNaN(Date.parse(value + 'T00:00:00Z')) && new Date(value + 'T00:00:00Z').toISOString().startsWith(value), 'Enter a real calendar date.').optional(),
  note: z.string().trim().max(2000).optional(),
}).strict();
const notFound = () => new AppError('Not found', 404);

/** Same ownership rule as a revision request: the owner, or the Division Head of the owning SOA's division (404 for anyone else's client). */
async function ownedLocked(id: string, user: Staff): Promise<InquiryRecord> {
  const early = await inquiry(id).catch(() => { throw notFound(); });
  if (!early.ownerId || !(await visibleOwnerIds(user)).has(early.ownerId)) throw notFound();
  const record = await lockedInquiry(id);
  if (!record.ownerId || !(await visibleOwnerIds(user)).has(record.ownerId)) throw notFound();
  return record;
}
const onBehalf = (record: InquiryRecord, user: Staff) => record.ownerId !== user.id ? ' on behalf of ' + (record.ownerAgent?.name || 'the SOA') : '';

/**
 * The owning Division Head / SOA asks franchising for an MOA after the proposal is released. One open request per client; the proposal is final from
 * here on (revisionBlocked). The owner never joins handledBy, and nobody is emailed: staff who prepare proposals get an in-app notice.
 */
export async function requestMoa(id: string, user: Staff, input: unknown): Promise<OwnerClient> {
  if (!canFileProgressReport(user)) throw new AppError('Only the Division Head or SOA who owns this client can request an MOA.', 403);
  const body = requestSchema.parse(input);
  const moas = await moaCatalog();
  const picked = body.templateId ? moas.find(item => item.id === body.templateId && item.active) : undefined;
  if (body.templateId && !picked) throw new AppError('Choose one of the listed MOA templates.', 400);
  const saved = await transaction(async () => {
    const record = await ownedLocked(id, user);
    const blocked = moaRequestBlocked(record);
    if (blocked) throw new AppError(blocked, 409);
    const at = new Date().toISOString(), revision = record.revision, handled = [...record.handledBy];
    const proposalTemplate = deliveredSubmission(record)?.generated.templateId || record.templateId;
    const templateId = picked?.id ?? suggestedMoaTemplate(proposalTemplate, moas)?.id ?? '';
    const template = moas.find(item => item.id === templateId);
    const effectiveDate = body.effectiveDate || '';
    const request: MoaRequest = { id: randomUUID(), at, by: user.id, fields: { signatory: body.signatory, designation: body.designation, effectiveDate }, ...(template ? { templateId: template.id, templateName: template.name } : {}), note: body.note || '', status: 'open' };
    const fields = { ...prefillMoaFields(record), signatory: body.signatory, designation: body.designation, effectiveDate };
    const previous = record.moa;
    // Before any MOA was released, a new request starts clean: the earlier attempt's handlers, preparer and draft do not carry over.
    const fresh = previous && !moaReleased(record) ? { handledBy: [] as string[], preparedBy: undefined, returnNote: '', returnFlags: [] as string[] } : {};
    const track: MoaTrack = previous
      ? { ...previous, ...fresh, status: 'MOA requested', fields, templateId, requests: [...(previous.requests || []), request], returnNote: '', returnFlags: [] }
      : { status: 'MOA requested', requests: [request], fields, templateId, submissions: [], revisionRequests: [], handledBy: [], returnNote: '', returnFlags: [] };
    if (!previous || !moaReleased(record)) discardOpenMoaAttempt(track); // a cancelled request's draft package never carries into the next one
    else delete track.generated;
    if (track.preparedBy === undefined) delete track.preparedBy;
    record.moa = track;
    audit(record, user, `Requested an MOA${onBehalf(record, user)}${template ? ' (' + template.name + ')' : ''}: signatory ${body.signatory}, ${body.designation}.${body.note ? ' Note: ' + body.note : ''}`);
    record.handledBy = handled; // an owner never becomes one of the staff who handled the client
    await persist(record, revision);
    const staff = (await allUsers()).filter(person => person.active && canPrepareProposal(person)).map(person => person.id);
    await notify(record, 'MOA requested', `${user.name} asked for an MOA for ${record.fields.company || record.id}.`, staff);
    return record;
  });
  return ownerClient(user, saved.id);
}

const cancelSchema = z.object({}).strict();
/**
 * The owner withdraws the first MOA request while franchising has not released an MOA yet. Once an MOA is released there is nothing to cancel.
 * Files of a draft package are left for the file sweep; the draft reference is discarded.
 */
export async function cancelMoaRequest(id: string, user: Staff, input: unknown): Promise<OwnerClient> {
  if (!canFileProgressReport(user)) throw new AppError('Only the Division Head or SOA who owns this client can cancel an MOA request.', 403);
  cancelSchema.parse(input ?? {});
  const saved = await transaction(async () => {
    const record = await ownedLocked(id, user);
    await db.lock('lease:' + id);
    if (moaReleased(record)) throw new AppError('The MOA was already released.', 409);
    const open = record.moa?.requests?.find(item => item.status === 'open');
    if (!record.moa || !hasActiveMoa(record) || !open) throw new AppError('There is no open MOA request to cancel.', 409);
    const at = new Date().toISOString(), revision = record.revision, handled = [...record.handledBy], notified = [...(record.moa.handledBy || [])];
    Object.assign(open, { status: 'cancelled' as const, cancelledAt: at });
    record.moa.status = 'Not requested';
    discardOpenMoaAttempt(record.moa); // nothing was released, so any draft goes with the request
    audit(record, user, `Cancelled the MOA request${onBehalf(record, user)}`);
    record.handledBy = handled;
    await persist(record, revision);
    await db.run('DELETE FROM inquiry_activity WHERE inquiry_id=?', id); await db.run('DELETE FROM inquiry_handover WHERE inquiry_id=?', id);
    const staff = new Set((await allUsers()).filter(person => person.active && canPrepareProposal(person)).map(person => person.id));
    await notify(record, 'MOA request cancelled', `${user.name} cancelled the MOA request for ${record.fields.company || record.id}.`, notified.filter(person => staff.has(person)));
    return record;
  });
  return ownerClient(user, saved.id);
}
