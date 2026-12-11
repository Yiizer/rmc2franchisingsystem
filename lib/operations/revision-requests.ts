import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { AppError, allUsers, audit, catalog, db, inquiry, notify, persist, transaction } from './database';
import { visibleOwnerIds } from './owner-access';
import { lockedInquiry } from './inquiry-index';
import { assertClientReady } from './client-service';
import { deliveredSubmission, revisionBlocked } from './client-rules';
import { canApproveProposal, canFileProgressReport, canPrepareProposal } from './permissions';
import { colleagueHolding } from './activity';
import { ownerClient } from './owner-view';
import type { OwnerClient } from './owner-view';
import { REVISION_ITEMS, REVISION_NOTE_MAX, REVISION_NOTE_MIN, openRevisionRequest } from './types';
import type { InquiryRecord, RevisionItem, RevisionRequest, Staff } from './types';

export { REVISION_ITEMS };

const keys = REVISION_ITEMS.map(item => item.key) as [RevisionItem, ...RevisionItem[]];
const inputSchema = z.object({
  items: z.array(z.enum(keys)).min(1, 'Tick at least one thing to change.').max(REVISION_ITEMS.length).refine(list => new Set(list).size === list.length, 'Each item can be ticked once.'),
  note: z.string().trim().min(REVISION_NOTE_MIN, `Write at least ${REVISION_NOTE_MIN} characters about what to change.`).max(REVISION_NOTE_MAX, `The note must be ${REVISION_NOTE_MAX} characters or fewer.`),
  /** Required with "Different template / plan", refused without it. */
  templateId: z.string().trim().max(100).optional(),
}).strict()
  .refine(body => !body.items.includes('template') || !!body.templateId, { message: 'Choose the template you want.', path: ['templateId'] })
  .refine(body => body.items.includes('template') || !body.templateId, { message: 'Tick Different template / plan to choose a template.', path: ['templateId'] });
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
  // Same rule as the preferred template on Submit inquiry: one of the active templates the owner can see on their Templates page.
  const template = body.templateId ? (await catalog()).find(item => item.id === body.templateId && item.active) : undefined;
  if (body.templateId && !template) throw new AppError('Choose one of the listed templates.', 400);
  // Picking the template of the released proposal changes nothing (PO 2026-12-12: it is shown as "Current", not selectable). Checked again on the locked record below.
  const CURRENT_TEMPLATE = 'That is the template of the current proposal. Choose a different one, or untick Different template / plan.';
  const early = await inquiry(id).catch(() => { throw notFound(); });
  if (!early.ownerId || !(await visibleOwnerIds(user)).has(early.ownerId)) throw notFound();
  const saved = await transaction(async () => {
    const record = await lockedInquiry(id);
    if (!record.ownerId || !(await visibleOwnerIds(user)).has(record.ownerId)) throw notFound();
    const blocked = revisionBlocked(record);
    if (blocked) throw new AppError(blocked, 409);
    await assertClientReady(record, false, false, 'a revision can be requested');
    if (template && deliveredSubmission(record)?.generated.templateId === template.id) throw new AppError(CURRENT_TEMPLATE, 400);
    const latest = deliveredSubmission(record)!, at = new Date().toISOString(), revision = record.revision, handled = [...record.handledBy];
    const request: RevisionRequest = { id: randomUUID(), at, by: user.id, items: body.items, note: body.note, ...(template ? { templateId: template.id, templateName: template.name } : {}), fromVersion: latest.version, status: 'open' };
    // The picked template is preselected for staff, exactly like a preference on Submit inquiry: marked as the owner's choice, and staff can change it.
    if (template) record.templateId = record.preferredTemplateId = template.id;
    record.revisionRequests = [...(record.revisionRequests || []), request];
    record.status = 'Revision requested';
    const labels = body.items.map(key => key === 'template' && template ? labelOf(key) + ' (' + template.name + ')' : labelOf(key)).join(', ');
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

const closeSchema = z.object({ revision: z.number().int(), reason: z.string().trim().min(REVISION_NOTE_MIN, `Write at least ${REVISION_NOTE_MIN} characters on why no change is needed.`).max(REVISION_NOTE_MAX) }).strict();
/**
 * A Head or approving Supervisor closes an open revision request without changes (PO 2026-12-12). The client goes back to Released with the same
 * proposal and protection; the owner is told why in the app and may ask again. Refused while a revised version is waiting for approval or was returned
 * (that version must be finished first), and while a colleague is handling the inquiry.
 */
export async function closeRevisionWithoutChanges(id: string, user: Staff, input: unknown) {
  if (!canApproveProposal(user)) throw new AppError('Only the Head or an approving supervisor can close a revision request without changes.', 403);
  const body = closeSchema.parse(input);
  return await transaction(async () => {
    const record = await lockedInquiry(id);
    if (record.revision !== body.revision) throw new AppError('Reload this inquiry before closing the revision request.', 409);
    await db.lock('lease:' + id);
    const open = openRevisionRequest(record), delivered = deliveredSubmission(record);
    if (!open || !delivered) throw new AppError('There is no open revision request to close.', 409);
    if (record.submissions.at(-1) !== delivered) throw new AppError('A revised version was already submitted for this request. Approve it, or correct and resubmit it, first.', 409);
    if (record.status !== 'Revision requested') throw new AppError('There is no open revision request to close.', 409);
    const holder = await colleagueHolding(id, user);
    if (holder) throw new AppError('A colleague is handling this inquiry. Ask them to release it first.', 423);
    const at = new Date().toISOString();
    Object.assign(open, { status: 'closed' as const, closedAt: at, closedBy: user.id, closedReason: body.reason });
    record.status = 'Sent';
    // The template the owner asked for was only preselected for staff: put back the released one.
    if (open.templateId && record.preferredTemplateId === open.templateId) delete record.preferredTemplateId;
    record.templateId = delivered.generated.templateId;
    audit(record, user, `Closed the revision request without changes (v${delivered.version} stays released): ${body.reason}`);
    await persist(record, body.revision);
    await db.run('DELETE FROM inquiry_activity WHERE inquiry_id=?', id); await db.run('DELETE FROM inquiry_handover WHERE inquiry_id=?', id);
    const company = record.fields.company || record.id;
    await notify(record, 'Revision request closed', `${company} · ${user.name} closed your revision request without changes: ${body.reason}`, [...(record.ownerId ? [record.ownerId] : []), ...(open.by !== record.ownerId ? [open.by] : [])], true);
    await notify(record, 'Revision request closed', `${company} · ${user.name} closed the revision request without changes.`, [delivered.submittedBy].filter(person => person !== user.id));
    return record;
  });
}
