import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { AppError, allUsers, audit, catalog, db, inquiry, lockInquiryRows, moaCatalog, notify, persist, transaction } from './database';
import { lockedInquiry } from './inquiry-index';
import { colleagueHolding, requireInquiryHandler } from './activity';
import { assertClientReady } from './client-service';
import { deliveredSubmission } from './client-rules';
import { NO_OWNER_MESSAGE } from './delivery-mode';
import { MIME, deleteQuietly, files } from './file-store';
import { canApproveProposal, canPrepareProposal } from './permissions';
import { ATTACH_COPY, ATTACH_MAX_BYTES, attachedBaseName, attachedFingerprint, inspectAttachedPdf, isAttached } from './attached-proposal';
import { fillMoaDocx, generateMoaPackage, manilaMonthYear, moaFingerprint } from './moa-documents';
import { moaEffectiveDate, moaLine, moaNote } from './moa-requests';
import { moaFileName } from './moa-rules';
import { discardOpenMoaAttempt, hasActiveMoa, moaReleased, moaStatus, moaWorkable } from './moa-state';
import { moaReleaseChecks } from './release-checks';
import { checkRevision } from './service';
import { REVISION_NOTE_MAX, REVISION_NOTE_MIN } from './types';
import type { FormFields, GeneratedPackage, InquiryRecord, MoaFields, MoaSubmission, MoaTrack, Staff } from './types';

// Staff side of the MOA track. Nobody is emailed: every step is an in-app notice.

const ATTACHED_IN_USE = 'A PDF is attached. Choose “Use the template instead” before preparing from the template.';
const NO_TEMPLATE = 'Choose an MOA template, or attach a PDF.';
const MONTH_CHANGED = 'The month changed since this MOA was generated. Generate it again before approving.';
const MOA_FIELD_LABELS: Record<keyof MoaFields, string> = {
  company: 'Account name',
  address: 'Address',
  signatory: 'Signatory',
  designation: 'Designation',
  effectiveDate: 'Effective date',
};
const MOA_REQUIRED: [keyof MoaFields, string][] = (Object.entries(MOA_FIELD_LABELS) as [keyof MoaFields, string][]).filter(([key]) => key !== 'effectiveDate');

function canPrepare(user: Staff) {
  if (!canPrepareProposal(user)) throw new AppError('Use an Employee or Supervisor account to prepare and submit MOAs.', 403);
}
function canReview(user: Staff) {
  if (!canApproveProposal(user)) throw new AppError('This account does not have approval permission.', 403);
}
function assertMoaEditable(record: InquiryRecord, lockedMessage = 'This MOA version is locked for review.'): MoaTrack {
  if (record.status !== 'Sent' || !record.moa) throw new AppError('There is no open MOA request to prepare.', 409);
  if (moaStatus(record) === 'MOA awaiting approval') throw new AppError(lockedMessage, 409);
  if (!moaWorkable(record)) throw new AppError(moaStatus(record) === 'MOA released' ? 'This MOA has already been released.' : 'There is no open MOA request to prepare.', 409);
  return record.moa;
}
function moaFieldIssues(fields: MoaFields): string[] {
  const issues = MOA_REQUIRED.filter(([key]) => !fields[key]?.trim()).map(([, label]) => label);
  if (fields.effectiveDate && !/^\d{4}-\d{2}-\d{2}$/.test(fields.effectiveDate)) issues.push('Valid effective date');
  return issues;
}
const droppableMoa = (moa: MoaTrack, previous?: GeneratedPackage) =>
  isAttached(previous) && previous.pdf && !moa.submissions.some(item => item.generated.pdf === previous.pdf) && moa.generated?.pdf !== previous.pdf ? previous.pdf : '';
const colleaguePreparer = (moa: Pick<MoaTrack, 'preparedBy'>, generated: Pick<GeneratedPackage, 'preparedBy'> | undefined, releaserId: string) =>
  generated?.preparedBy && generated.preparedBy !== releaserId ? generated.preparedBy
  : moa.preparedBy && moa.preparedBy !== releaserId ? moa.preparedBy
  : undefined;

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
    discardOpenMoaAttempt(record.moa); // preserves delivered submissions, drops any unreleased draft/submission/return note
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

const closeRevisionSchema = z.object({
  revision: z.number().int(),
  reason: moaNote(REVISION_NOTE_MAX).pipe(z.string().min(REVISION_NOTE_MIN, `Write at least ${REVISION_NOTE_MIN} characters on why no change is needed.`).max(REVISION_NOTE_MAX, `The reason must be ${REVISION_NOTE_MAX} characters or fewer.`)),
}).strict();

/**
 * A Head or approving Supervisor closes an open MOA revision request without changes (mirrors closeRevisionWithoutChanges).
 * The MOA returns to 'MOA released' with the previous released version, fields and template restored; the owner sees the reason
 * in the portal and may request another revision. Refused while a revised version is waiting for approval or was returned, and
 * while a colleague holds the handling lease (423).
 */
export async function closeMoaRevision(id: string, user: Staff, input: unknown): Promise<InquiryRecord> {
  if (!canApproveProposal(user)) throw new AppError('Only the Head or an approving supervisor can close an MOA revision request without changes.', 403);
  const body = closeRevisionSchema.parse(input);
  return await transaction(async () => {
    const record = await lockedInquiry(id);
    await lockInquiryRows([id]); // row before lease:, the order start-handling uses
    await db.lock('lease:' + id);
    if (record.revision !== body.revision) throw new AppError('Reload this inquiry before closing the MOA revision request.', 409);
    const moa = record.moa;
    const open = moa?.revisionRequests?.find(item => item.status === 'open');
    const delivered = moa?.submissions?.filter(item => item.delivery).at(-1);
    if (!moa || !hasActiveMoa(record) || !open || !delivered) throw new AppError('There is no open MOA revision request to close.', 409);
    if (moaStatus(record) === 'MOA awaiting approval') throw new AppError('A revised MOA for this request is waiting for approval. Approve or return it first.', 409);
    if (moa.submissions.at(-1) !== delivered) throw new AppError('A revised MOA version was already submitted for this request. Approve it, or correct and resubmit it, first.', 409);
    const holder = await colleagueHolding(id, user);
    if (holder) throw new AppError('A colleague is handling this inquiry. Ask them to release it first.', 423);
    const at = new Date().toISOString();
    Object.assign(open, { status: 'closed' as const, closedAt: at, closedBy: user.id, closedReason: body.reason });
    discardOpenMoaAttempt(moa); // preserves delivered submissions, drops any draft/return note
    moa.status = 'MOA released';
    moa.templateId = delivered.generated.templateId;
    moa.fields = { ...delivered.fields };
    moa.preparedBy = delivered.generated.preparedBy || delivered.submittedBy;
    audit(record, user, `Closed the MOA revision request without changes (v${delivered.version} stays released): ${body.reason}`);
    await persist(record, body.revision);
    await db.run('DELETE FROM inquiry_activity WHERE inquiry_id=?', id);
    await db.run('DELETE FROM inquiry_handover WHERE inquiry_id=?', id);
    const company = record.fields.company || record.id;
    await notify(record, 'MOA revision closed', `${company} · ${user.name} closed your MOA revision request without changes: ${body.reason}`, [...(record.ownerId ? [record.ownerId] : []), ...(open.by !== record.ownerId ? [open.by] : [])], true);
    const staff = new Set((await allUsers()).filter(person => person.active && canPrepareProposal(person)).map(person => person.id));
    const staffRecipients = [...new Set([...(moa.handledBy || []), ...(moa.preparedBy ? [moa.preparedBy] : []), delivered.submittedBy])].filter(person => person !== user.id && staff.has(person));
    await notify(record, 'MOA revision closed', `${company} · ${user.name} closed the MOA revision request without changes.`, staffRecipients);
    return record;
  });
}

const saveMoaSchema = z.object({
  revision: z.number().int(),
  fields: z.object({
    company: moaLine(500, 0),
    address: moaLine(500, 0),
    signatory: moaLine(200, 0),
    designation: moaLine(200, 0),
    effectiveDate: moaEffectiveDate,
  }).strict(),
  templateId: z.string().trim().max(100),
  notes: moaNote(10000).optional(),
}).strict();

/** Saves MOA preparation fields, template pick ('' or an active MOA template) and optional notes. First save moves MOA requested / MOA revision requested -> Preparing MOA. */
export async function saveMoa(id: string, user: Staff, input: unknown): Promise<InquiryRecord> {
  canPrepare(user);
  const body = saveMoaSchema.parse(input);
  if (body.templateId && !(await moaCatalog()).some(t => t.id === body.templateId && t.active)) {
    throw new AppError('Choose an available MOA template.', 400);
  }
  return await transaction(async () => {
    const record = await lockedInquiry(id);
    await lockInquiryRows([id]);
    checkRevision(record, body.revision);
    await assertClientReady(record, true, true, false, true);
    const moa = assertMoaEditable(record);
    await requireInquiryHandler(id, user, true);
    const changes: { field: string; before: string; after: string }[] = [];
    for (const key of Object.keys(MOA_FIELD_LABELS) as (keyof MoaFields)[]) {
      if ((moa.fields[key] || '') !== body.fields[key]) {
        changes.push({ field: 'MOA ' + MOA_FIELD_LABELS[key], before: moa.fields[key] || '', after: body.fields[key] });
      }
    }
    if (moa.templateId !== body.templateId) changes.push({ field: 'MOA template', before: moa.templateId, after: body.templateId });
    if (body.notes !== undefined && (moa.notes || '') !== body.notes) changes.push({ field: 'MOA notes', before: moa.notes || '', after: body.notes });
    moa.fields = { ...body.fields };
    moa.templateId = body.templateId;
    if (body.notes !== undefined) moa.notes = body.notes;
    if (moa.status === 'MOA requested' || moa.status === 'MOA revision requested') moa.status = 'Preparing MOA';
    moa.handledBy = [...new Set([...(moa.handledBy || []), user.id])];
    moa.preparedBy = user.id;
    audit(record, user, changes.length ? 'Updated MOA details' : 'Saved MOA preparation', changes.length ? changes : undefined);
    await persist(record, body.revision);
    return record;
  });
}

/** Generates the MOA DOCX + PDF draft from the selected active MOA template, recording the current Manila signing month. */
export async function generateMoa(id: string, user: Staff, revision: number): Promise<InquiryRecord> {
  canPrepare(user);
  if (!Number.isInteger(revision)) throw new AppError('The request could not be read.', 400);
  const record = await inquiry(id);
  checkRevision(record, revision);
  await assertClientReady(record, false, false, false, true);
  const moa = assertMoaEditable(record, 'The submitted MOA version cannot be regenerated.');
  await requireInquiryHandler(id, user, true);
  if (isAttached(moa.generated)) throw new AppError(ATTACHED_IN_USE, 409);
  const template = moa.templateId ? (await moaCatalog()).find(t => t.id === moa.templateId && t.active) : undefined;
  if (!template) throw new AppError(NO_TEMPLATE, 400);
  const issues = moaFieldIssues(moa.fields);
  if (issues.length) throw new AppError('Complete these before generating: ' + issues.join('; '), 400);
  const signingMonth = manilaMonthYear(new Date());
  const generated = await generateMoaPackage(id, template, moa.fields, user.id, signingMonth);
  try {
    return await transaction(async () => {
      const fresh = await lockedInquiry(id);
      await lockInquiryRows([id]);
      checkRevision(fresh, revision);
      await assertClientReady(fresh, false, false, false, true);
      const freshMoa = assertMoaEditable(fresh, 'This MOA was submitted while generation was running.');
      await requireInquiryHandler(id, user, true);
      if (isAttached(freshMoa.generated)) throw new AppError(ATTACHED_IN_USE, 409);
      const current = freshMoa.templateId ? (await moaCatalog()).find(t => t.id === freshMoa.templateId && t.active) : undefined;
      if (!current || current.id !== template.id || current.sourceHash !== template.sourceHash) {
        throw new AppError('The MOA template changed while generating. Generate the MOA again.', 409);
      }
      freshMoa.generated = generated;
      if (freshMoa.status === 'MOA requested' || freshMoa.status === 'MOA revision requested') freshMoa.status = 'Preparing MOA';
      freshMoa.handledBy = [...new Set([...(freshMoa.handledBy || []), user.id])];
      freshMoa.preparedBy = user.id;
      audit(fresh, user, 'Generated MOA PDF and Word document from ' + template.sourceId);
      await persist(fresh, revision);
      return fresh;
    });
  } catch (error) {
    await deleteQuietly(generated.docx, generated.pdf);
    throw error;
  }
}

/** Staff-only Word download: fills the selected active MOA template with the current MOA fields (effective date may be blank). */
export async function moaWordFile(id: string, user: Staff): Promise<{ bytes: Buffer; filename: string }> {
  canPrepare(user);
  const record = await inquiry(id);
  if (!record.moa || !hasActiveMoa(record)) throw new AppError('There is no active MOA for this client.', 409);
  const template = record.moa.templateId ? (await moaCatalog()).find(t => t.id === record.moa!.templateId && t.active) : undefined;
  if (!template) throw new AppError(NO_TEMPLATE, 400);
  const issues = moaFieldIssues(record.moa.fields);
  if (issues.length) throw new AppError('Complete these before downloading the MOA draft: ' + issues.join('; '), 400);
  const bytes = await fillMoaDocx(template, record.moa.fields, manilaMonthYear(new Date()), false);
  const company = (record.moa.fields.company || record.fields.company || record.id).trim();
  return { bytes, filename: `${company} - MOA draft.docx` };
}

/** Attaches a finished MOA PDF (<= 15 MB, PDF only, readable-text detection). Checks permissions, revision, state and lease before inspecting the PDF. Works with templateId ''. */
export async function attachMoa(id: string, user: Staff, input: { revision: number; file: File; signal?: AbortSignal }): Promise<InquiryRecord> {
  canPrepare(user);
  if (!Number.isInteger(input.revision)) throw new AppError('The request could not be read.', 400);
  if (!(input.file instanceof File)) throw new AppError('Choose the finished MOA PDF.', 400);
  if (input.file.size > ATTACH_MAX_BYTES) throw new AppError(ATTACH_COPY.tooLarge, 400);
  const early = await inquiry(id);
  checkRevision(early, input.revision);
  await assertClientReady(early, false, false, false, true);
  assertMoaEditable(early);
  await requireInquiryHandler(id, user, true);
  const pdf = await inspectAttachedPdf(input.file, input.signal);
  const key = 'generated/' + randomUUID() + '.pdf';
  const base = attachedBaseName(input.file.name, 'Attached MOA');
  await files().put(key, pdf.bytes, { contentType: MIME.pdf, mode: 'create' });
  let drop = '', record: InquiryRecord;
  try {
    record = await transaction(async () => {
      const fresh = await lockedInquiry(id);
      await lockInquiryRows([id]);
      checkRevision(fresh, input.revision);
      await assertClientReady(fresh, false, false, false, true);
      const moa = assertMoaEditable(fresh);
      await requireInquiryHandler(id, user, true);
      const previous = moa.generated;
      const template = moa.templateId ? (await moaCatalog()).find(item => item.id === moa.templateId) : undefined;
      const at = new Date().toISOString();
      const before = isAttached(previous) ? 'Attached MOA' : previous ? 'Standard template' : 'Not prepared';
      moa.generated = {
        id: randomUUID(), renderer: 'attached', templateId: moa.templateId, sourceHash: pdf.sha,
        ...(template ? { templateName: template.name } : {}),
        pdf: key, docx: '', filename: base, generatedAt: at, preparedBy: user.id,
        fingerprint: attachedFingerprint(pdf.sha, moa.templateId),
        fields: { ...moa.fields } as FormFields, pageCount: pdf.pageCount,
        attached: { filename: base + '.pdf', size: pdf.bytes.length, sha256: pdf.sha, text: pdf.text },
      };
      if (moa.status === 'MOA requested' || moa.status === 'MOA revision requested') moa.status = 'Preparing MOA';
      moa.handledBy = [...new Set([...(moa.handledBy || []), user.id])];
      moa.preparedBy = user.id;
      drop = droppableMoa(moa, previous);
      const summary = base + '.pdf · ' + pdf.pageCount + (pdf.pageCount === 1 ? ' page' : ' pages') + (pdf.text === 'none' ? ' · no readable text' : '');
      audit(fresh, user, 'Attached MOA PDF ' + summary, [{ field: 'MOA mode', before, after: 'Attached MOA' }]);
      await persist(fresh, input.revision);
      return fresh;
    });
  } catch (error) {
    await deleteQuietly(key);
    throw error;
  }
  if (drop) await deleteQuietly(drop);
  return record;
}

/** Removes an attached MOA PDF so the team can generate from a template or attach another file. */
export async function removeMoaAttachment(id: string, user: Staff, input: unknown): Promise<InquiryRecord> {
  canPrepare(user);
  const body = z.object({ revision: z.number().int() }).strict().parse(input);
  let drop = '';
  const record = await transaction(async () => {
    const fresh = await lockedInquiry(id);
    await lockInquiryRows([id]);
    checkRevision(fresh, body.revision);
    await assertClientReady(fresh, false, false, false, true);
    const moa = assertMoaEditable(fresh);
    await requireInquiryHandler(id, user, true);
    const previous = moa.generated;
    if (!isAttached(previous)) throw new AppError('No PDF is attached to this MOA.', 409);
    delete moa.generated;
    drop = droppableMoa(moa, previous);
    audit(fresh, user, 'Removed the attached MOA PDF ' + previous.attached.filename + ' · the template is used again', [{ field: 'MOA mode', before: 'Attached MOA', after: 'Standard template' }]);
    await persist(fresh, body.revision);
    return fresh;
  });
  if (drop) await deleteQuietly(drop);
  return record;
}

/** Submits the prepared MOA for approval (or stages it for immediate self-release). Clears the handling lease on commit. */
export async function submitMoa(id: string, user: Staff, revision: number, options: { selfRelease?: boolean } = {}): Promise<InquiryRecord> {
  canPrepare(user);
  if (!Number.isInteger(revision)) throw new AppError('The request could not be read.', 400);
  return await transaction(async () => {
    const record = await lockedInquiry(id);
    await lockInquiryRows([id]);
    checkRevision(record, revision);
    await assertClientReady(record, false, false, false, true);
    const moa = assertMoaEditable(record, 'This MOA has already been submitted.');
    await requireInquiryHandler(id, user, true);
    const issues = moaFieldIssues(moa.fields);
    if (issues.length) throw new AppError('Resolve these before submission: ' + issues.join('; '), 400);
    if (!moa.generated) throw new AppError('Generate an updated MOA or attach a PDF before submitting.', 400);
    const moas = await moaCatalog();
    const template = moa.templateId ? moas.find(t => t.id === moa.templateId && t.active) : undefined;
    const attached = isAttached(moa.generated) ? moa.generated.attached : undefined;
    if (attached) {
      if (moa.templateId && !template) throw new AppError('Choose an available MOA template, or clear the template for an attached PDF.', 400);
      if (moa.generated.fingerprint !== attachedFingerprint(attached.sha256, moa.templateId) || moa.generated.templateId !== moa.templateId) {
        throw new AppError('The template changed after the PDF was attached. Attach the PDF again or use the template.', 400);
      }
    } else {
      if (!template) throw new AppError('The MOA template is no longer active. Choose another template and generate again.', 400);
      if (moa.generated.sourceHash !== template.sourceHash) {
        throw new AppError('The MOA template changed after this draft was generated. Generate the MOA again before submitting.', 400);
      }
      if (moa.generated.fingerprint !== moaFingerprint(moa.fields, template, moa.generated.signingMonth || '')) {
        throw new AppError('Generate an updated MOA before submitting.', 400);
      }
    }
    const delivered = deliveredSubmission(record);
    const proposalFields = delivered?.fields ?? record.fields;
    const proposalTemplateId = delivered?.generated.templateId || record.templateId;
    const proposalTemplate = proposalTemplateId ? (await catalog()).find(t => t.id === proposalTemplateId) : undefined;
    const warnings = moaReleaseChecks({
      fields: moa.fields,
      proposalFields,
      template,
      proposalTemplateId,
      proposalFamily: proposalTemplate?.family,
      generated: moa.generated,
    });
    const version = (moa.submissions.at(-1)?.version ?? 0) + 1;
    moa.submissions.push({
      version,
      at: new Date().toISOString(),
      submittedBy: user.id,
      fields: { ...moa.fields },
      generated: { ...moa.generated },
      notes: moa.notes || '',
      warnings,
    });
    moa.status = 'MOA awaiting approval';
    moa.returnNote = '';
    moa.returnFlags = [];
    moa.handledBy = [...new Set([...(moa.handledBy || []), user.id])];
    moa.preparedBy ||= user.id;
    audit(record, user, options.selfRelease ? 'Saved MOA v' + version + ' for release without a second approval' : 'Submitted MOA v' + version + ' for approval');
    await persist(record, revision);
    await db.run('DELETE FROM inquiry_activity WHERE inquiry_id=?', id);
    await db.run('DELETE FROM inquiry_handover WHERE inquiry_id=?', id);
    if (!options.selfRelease) {
      const company = moa.fields.company || record.fields.company || record.id;
      const approvers = (await allUsers()).filter(u => u.active && canApproveProposal(u)).map(u => u.id);
      await notify(record, 'MOA awaiting approval', `${user.name} submitted ${company} MOA · v${version}.`, approvers);
    }
    return record;
  });
}

const decideMoaSchema = z.object({
  revision: z.number().int(),
  version: z.number().int().min(1),
  action: z.enum(['approve', 'return']),
  note: z.string().max(10000).default(''),
  flags: z.array(z.string().max(150)).max(30).default([]),
}).strict();

/**
 * Releases an approved MOA in the owner portal (no email). Runs inside the caller's transaction; the caller persists.
 * Assigns an atomic running number on first release, builds the release filename, marks open MoaRequest / MoaRevisionRequest done,
 * leaves record.protection and record.status untouched, audits, and notifies owner + submitter.
 */
export async function releaseMoa(record: InquiryRecord, latest: MoaSubmission, user: Staff, at: string): Promise<void> {
  const moa = record.moa!;
  if (moa.number === undefined) {
    const row = await db.get<{ n: number }>("INSERT INTO counters(name,n) VALUES ('moa',1) ON CONFLICT(name) DO UPDATE SET n=counters.n+1 RETURNING n");
    if (!row) throw new Error('The MOA counter could not be incremented.');
    moa.number = Number(row.n);
  }
  const revision = moa.submissions.filter(item => item.delivery && item.version !== latest.version).length;
  const moaTemplate = latest.generated.templateId ? (await moaCatalog()).find(item => item.id === latest.generated.templateId) : undefined;
  const delivered = deliveredSubmission(record);
  const proposalTemplateId = delivered?.generated.templateId || record.templateId;
  const proposalTemplate = !moaTemplate && proposalTemplateId ? (await catalog()).find(item => item.id === proposalTemplateId) : undefined;
  const family = moaTemplate?.family || proposalTemplate?.family || '';
  const company = latest.fields.company || moa.fields.company || record.fields.company || record.id;
  const filename = moaFileName({
    division: record.fields.division || delivered?.fields.division,
    branch: record.fields.branch || delivered?.fields.branch,
    family,
    company,
    number: moa.number,
    revision,
  });
  latest.delivery = { id: randomUUID(), at, mode: 'in-app', sentBy: user.id, filename };
  moa.status = 'MOA released';
  moa.returnNote = '';
  moa.returnFlags = [];
  for (const request of moa.requests || []) {
    if (request.status === 'open') Object.assign(request, { status: 'done' as const, doneAt: at });
  }
  for (const request of moa.revisionRequests || []) {
    if (request.status === 'open') Object.assign(request, { status: 'done' as const, doneAt: at, doneVersion: latest.version });
  }
  audit(record, user, 'Released MOA v' + latest.version + ' in the owner portal');
  const colleague = colleaguePreparer(moa, latest.generated, user.id);
  const recipients = [
    ...(latest.submittedBy !== user.id ? [latest.submittedBy] : []),
    ...(colleague ? [colleague] : []),
    ...(record.ownerId ? [record.ownerId] : []),
  ];
  await notify(record, 'MOA released', `The MOA for ${company} is ready to download.`, recipients, true);
}

/** Approver decides a submitted MOA: return with note (-> MOA needs correction) or approve (-> releaseMoa). */
export async function decideMoa(id: string, user: Staff, input: unknown): Promise<InquiryRecord> {
  canReview(user);
  const body = decideMoaSchema.parse(input);
  return await transaction(async () => {
    const record = await lockedInquiry(id);
    await lockInquiryRows([id]);
    checkRevision(record, body.revision);
    await assertClientReady(record, false, body.action === 'return', false, true);
    const moa = record.moa;
    const latest = moa?.submissions.at(-1);
    if (!moa || moa.status !== 'MOA awaiting approval' || !latest || latest.version !== body.version || latest.decision) {
      throw new AppError('Another reviewer has already decided this MOA. Refresh the queue.', 409);
    }
    if (body.action === 'return' && !body.note.trim()) {
      throw new AppError('Add a correction note before returning the MOA.', 400);
    }
    if (body.action === 'approve') {
      if (!record.ownerId) throw new AppError(NO_OWNER_MESSAGE, 400);
      if (!isAttached(latest.generated)) {
        if (latest.generated.signingMonth !== manilaMonthYear(new Date())) {
          throw new AppError(MONTH_CHANGED, 409);
        }
        const template = (await moaCatalog()).find(t => t.id === latest.generated.templateId && t.active);
        if (!template || template.sourceHash !== latest.generated.sourceHash) {
          throw new AppError('The MOA template changed after this version was generated. Return it and generate again before approving.', 409);
        }
      }
    }
    const editedBy = latest.supervisorRevision?.by;
    const own = body.action === 'approve' && (latest.submittedBy === user.id || editedBy === user.id);
    const colleague = own ? colleaguePreparer(moa, latest.generated, user.id) : undefined;
    const ownAudit = !own ? ''
      : colleague ? "Released a colleague's MOA without a second approval"
      : (editedBy === user.id && latest.submittedBy !== user.id ? 'Edited and released MOA v' : 'Prepared and released MOA v') + latest.version + ' — no second approval';
    const at = new Date().toISOString();
    latest.decision = { action: body.action, actorId: user.id, at, note: body.note, flags: body.flags };
    if (body.action === 'return') {
      moa.status = 'MOA needs correction';
      moa.returnNote = body.note;
      moa.returnFlags = body.flags;
      audit(record, user, 'Returned MOA v' + latest.version + ' for correction: ' + body.note);
      await notify(record, 'MOA needs correction', body.note, [latest.submittedBy]);
    } else {
      audit(record, user, ownAudit || 'Approved MOA v' + latest.version);
      await releaseMoa(record, latest, user, at);
      if (own) {
        const company = moa.fields.company || record.fields.company || record.id;
        const others = (await allUsers()).filter(person => person.active && person.id !== user.id && canApproveProposal(person)).map(person => person.id);
        await notify(record, 'Released without a second approval', `${user.name} released ${company} MOA v${latest.version} without a second approval.`, others);
      }
    }
    await persist(record, body.revision);
    return record;
  });
}

/** A Head or approving Supervisor releases their own MOA work in one step: submitMoa then decideMoa as the same person. */
export async function selfReleaseMoa(id: string, user: Staff, input: unknown): Promise<InquiryRecord> {
  if (!canApproveProposal(user)) throw new AppError('Only the Head or an approving supervisor can release without a second approval.', 403);
  const body = z.object({ revision: z.number().int() }).strict().parse(input);
  const early = await inquiry(id);
  if (!early.ownerId) throw new AppError(NO_OWNER_MESSAGE, 400);
  if (early.moa?.generated && !isAttached(early.moa.generated) && early.moa.generated.signingMonth !== manilaMonthYear(new Date())) {
    throw new AppError(MONTH_CHANGED, 409);
  }
  const saved = await submitMoa(id, user, body.revision, { selfRelease: true });
  const version = saved.moa!.submissions.at(-1)!;
  try {
    return await decideMoa(id, user, { revision: saved.revision, version: version.version, action: 'approve', note: '', flags: [] });
  } catch (error) {
    const company = saved.moa!.fields.company || saved.fields.company || saved.id;
    await notify(saved, 'MOA awaiting approval', `${user.name} saved ${company} MOA · v${version.version}, but the release did not finish. Review and approve it.`, (await allUsers()).filter(u => u.active && canApproveProposal(u)).map(u => u.id));
    throw new AppError('Version ' + version.version + ' was saved but not released: ' + ((error as Error).message || 'please try again') + ' It is waiting in the Approval Queue.', (error as { status?: number }).status || 409);
  }
}
