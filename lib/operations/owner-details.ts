import { z } from 'zod';
import { AppError, audit, inquiry, notify, persist, transaction } from './database';
import { visibleOwnerIds } from './owner-access';
import { lockedInquiry, reviewFor } from './inquiry-index';
import { getOrganizationList } from './organization-list';
import { clientIdentity, isRegistered, missingUnit } from './client-rules';
import { updateClientReview } from './client-service';
import { detailsRequestAnswerable, openDetailsRequest, DETAIL_ITEM_KEYS } from './detail-items';
import { isOwnerScoped } from './permissions';
import { LABELS, isStrictEmail } from './types';
import type { InquiryRecord, Staff } from './types';

const notFound = () => new AppError('Not found', 404);
// The answers' wording is part of the contract the owner screen relies on.
const STALE = 'This client was updated while you were typing. Your answers are still here. Send again.';
const NO_LONGER_OPEN = 'This request is no longer open.';
const TAKEN = 'That name matches a client another agent holds. Contact franchising.';
const NEED_UNIT = 'Add the unit or office, for example DOST Region IV-A.';
const answerSchema = z.object({ inquiryId: z.string().min(1).max(100), revision: z.number().int(), answers: z.record(z.string(), z.string().max(2000)) }).strict();
const clean = (value: string) => value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u0085]/g, '').replace(/[\r\n\t\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim();

/** Trimmed answers for exactly the requested keys: none missing, none extra, none blank, at most 500 characters. */
function validAnswers(items: string[], raw: Record<string, string>): Record<string, string> {
  const given = Object.keys(raw);
  if (given.length !== items.length || !items.every(key => Object.hasOwn(raw, key))) throw new AppError('Answer exactly the details that were requested.', 400);
  const answers: Record<string, string> = {};
  for (const key of items) {
    const value = clean(raw[key]), label = LABELS[key] || key;
    if (!value) throw new AppError(`Fill in: ${label}.`, 400);
    if (value.length > 500) throw new AppError(`${label} must be 500 characters or fewer.`, 400);
    if (key === 'employees' && (!/^\d+$/.test(value) || Number(value) < 1)) throw new AppError('Regular employees must be a whole number greater than zero.', 400);
    if (key === 'dependents' && !/^\d+$/.test(value)) throw new AppError('Dependents must be a whole number, including zero.', 400);
    if (key === 'contactEmail' && !isStrictEmail(value)) throw new AppError('Enter a valid client contact email.', 400);
    if (key === 'sector' && !['Private', 'DepEd', 'Government'].includes(value)) throw new AppError('Sector must be Private, DepEd or Government.', 400);
    answers[key] = value;
  }
  return answers;
}

/**
 * The owning Division Head / SOA (or, for an SOA's client, their Division Head) answers an open in-app details request. Anything that is not
 * theirs is 404 without telling which. Checks run in this order, so the screen can tell "send again" from "fix your answer":
 * 404 (scope) -> 409 request no longer open -> 409 stale revision -> 400 answers. Updates the form fields (the audit history keeps before and
 * after), closes the request, returns the inquiry to staff and re-runs the client review (duplicates, organization group, unit).
 * A registered client is never retitled into a client another agent holds (409, nothing written); an unregistered one is held as usual.
 */
export async function answerDetails(user: Staff, input: unknown) {
  if (!isOwnerScoped(user)) throw new AppError('Not allowed.', 403);
  const body = answerSchema.parse(input);
  const early = await inquiry(body.inquiryId).catch(() => { throw notFound(); });
  if (!early.ownerId || !(await visibleOwnerIds(user)).has(early.ownerId)) throw notFound();
  const earlyAnswers = await checkedAnswers(early, body);
  return await transaction(async () => {
    const record = await lockedInquiry(body.inquiryId, current => ({ source: current.source, fields: { ...current.fields, ...earlyAnswers } }));
    if (!record.ownerId || !(await visibleOwnerIds(user)).has(record.ownerId)) throw notFound();
    const answers = await checkedAnswers(record, body);
    const open = openDetailsRequest(record)!;
    const items = (open.items || []).filter(key => DETAIL_ITEM_KEYS.includes(key));
    const next = { ...record, fields: { ...record.fields, ...answers } };
    if (isRegistered(record) && clientIdentity(next) !== clientIdentity(record)) {
      // Registered work is never held, so the review would only list the other agent's client as an overlap. A new name must not walk into it.
      const review = await reviewFor(next);
      if (review.matches.some(match => !match.expired && !match.sameAgent)) throw new AppError(TAKEN, 409);
    }
    const at = new Date().toISOString(), revision = record.revision, handled = [...record.handledBy];
    const changes = items.map(key => ({ field: LABELS[key] || key, before: record.fields[key] || '', after: answers[key] }));
    record.fields = { ...record.fields, ...answers };
    if (record.notApplicable?.length) {
      const remaining = record.notApplicable.filter(key => !(key in answers) && !(record.fields[key] || '').trim());
      if (remaining.length) record.notApplicable = remaining;
      else delete record.notApplicable;
    }
    Object.assign(open, { answeredAt: at, answeredBy: user.id, answers });
    if (record.status === 'Waiting for agent details') record.status = 'Preparing proposal';
    const onBehalf = record.ownerId !== user.id ? ' on behalf of ' + (record.ownerAgent?.name || 'the SOA') : '';
    await updateClientReview(record, user);
    audit(record, user, `${user.name} answered the details request in the app${onBehalf}`, changes);
    record.handledBy = handled; // an owner never becomes one of the staff who handled the client
    await persist(record, revision);
    await notify(record, 'Details received', `${record.fields.company || record.id} · ${user.name} answered the details request.`, [open.actorId]);
    return record;
  });
}
/** The checks that need only the record, in contract order: open request (409), revision (409), answer keys and values (400), unit still missing (400). */
async function checkedAnswers(record: InquiryRecord, body: z.infer<typeof answerSchema>): Promise<Record<string, string>> {
  const open = detailsRequestAnswerable(record) ? openDetailsRequest(record) : undefined;
  if (!open) throw new AppError(NO_LONGER_OPEN, 409);
  if (record.revision !== body.revision) throw new AppError(STALE, 409);
  const answers = validAnswers((open.items || []).filter(key => DETAIL_ITEM_KEYS.includes(key)), body.answers);
  if ('company' in answers && missingUnit({ fields: { ...record.fields, ...answers } }, await getOrganizationList())) throw new AppError(NEED_UNIT, 400);
  return answers;
}
