import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { AppError, allUsers, audit, db, inquiry, lockInquiryRows, moaCatalog, notify, persist, transaction } from './database';
import { visibleOwnerIds } from './owner-access';
import { lockedInquiry } from './inquiry-index';
import { canFileProgressReport, canPrepareProposal } from './permissions';
import { ownerClient } from './owner-view';
import type { OwnerClient } from './owner-view';
import { moaRequestBlocked, prefillMoaFields, suggestedMoaTemplate } from './moa-rules';
import { deliveredSubmission } from './client-rules';
import { assertClientReady } from './client-service';
import { discardOpenMoaAttempt, hasActiveMoa, moaReleased } from './moa-state';
import type { InquiryRecord, MoaRequest, MoaTrack, Staff } from './types';

export { cancelStaleMoa } from './moa-state';

// Printed on a legal MOA and placed in the DOCX: bidi and zero-width characters are refused (a right-to-left override could make a name read differently),
// control characters, XML-1.0-invalid non-characters and line breaks are removed or turned into spaces, whitespace collapses. Shared with staff MOA saves.
export const HIDDEN = /[\u200b-\u200f\u202a-\u202e\u2066-\u2069]/;
export const cleanLine = (value: string) => value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\ufffe\uffff]/g, '').replace(/[\r\n\t\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim();
export const cleanNote = (value: string) => value.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\ufffe\uffff]/g, '').trim();
export const moaLine = (max: number, min = 1) => z.string().max(max * 4).refine(value => !HIDDEN.test(value), 'Remove hidden direction or zero-width characters.').transform(cleanLine).pipe(z.string().min(min).max(max));
export const moaNote = (max: number) => z.string().max(max * 4).refine(value => !HIDDEN.test(value), 'Remove hidden direction or zero-width characters.').transform(cleanNote).pipe(z.string().max(max));
export const moaEffectiveDate = z.union([z.literal(''), z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Enter the effective date as YYYY-MM-DD.')]).refine(value => !value || !Number.isNaN(Date.parse(value + 'T00:00:00Z')) && new Date(value + 'T00:00:00Z').toISOString().startsWith(value), 'Enter a real calendar date.');
const requestSchema = z.object({
  signatory: moaLine(200),
  designation: moaLine(200),
  templateId: z.string().trim().max(100).optional(),
  effectiveDate: moaEffectiveDate.optional(),
  note: moaNote(2000).optional(),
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
    await assertClientReady(record, false, false, 'an MOA can be requested'); // same hold rules as a proposal revision (historical agent change, duplicate review)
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
    await lockInquiryRows([id]); // row before lease:, the order start-handling uses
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
