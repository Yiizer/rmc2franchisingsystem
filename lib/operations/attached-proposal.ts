import { createHash, randomUUID } from 'node:crypto';
import { PDFDocument } from 'pdf-lib';
import { z } from 'zod';
import { requireInquiryHandler } from './activity';
import { assertClientReady } from './client-service';
import { AppError, audit, catalog, inquiry, notify, persist, transaction } from './database';
import { MIME, deleteQuietly, files } from './file-store';
import { MAX_UPLOAD_BYTES } from './large-files';
import { canEditInquiry, canPrepareProposal } from './types';
import type { GeneratedPackage, InquiryRecord, Staff } from './types';

// Attach proposal (PO 2026-12-10) replaces Customize: staff either fill the template as is or attach a finished PDF. The attached
// bytes are stored unchanged under a fresh key and go through approval and release like a generated proposal. The PDF's text is
// never stored: only whether it has readable text ('yes' | 'none'), so the later AI check can say it did not run.

/** The largest attached proposal (15 MB, inclusive). Files over the 4.5 MB request limit arrive through uploads/start. */
export const ATTACH_MAX_BYTES = MAX_UPLOAD_BYTES;
export const ATTACH_COPY = {
  choose: 'Choose the finished proposal PDF.',
  empty: 'The PDF is empty. Choose the finished proposal again.',
  tooLarge: 'The PDF must be 15 MB or smaller.',
  notPdf: 'Attach the finished proposal as a PDF file.',
  cannotOpen: "This PDF can't be opened. Save it again as a normal PDF.",
} as const;
export const NO_CUSTOMIZE = 'Customizing is no longer available. Use the template as is or attach a PDF.';
/** Shown to the approver when the PDF has no readable text (a scan): the AI check cannot read it. */
export const NO_TEXT_WARNING = 'AI check did not run: no readable text';

const LOAD_MS = 10000, TEXT_MS = 10000, TEXT_PAGES = 50;
const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

/** An attached package is current while the same PDF is attached for the same template. The inquiry fields are not part of the PDF. */
export function attachedFingerprint(sha: string, templateId: string) {
  return createHash('sha256').update(JSON.stringify({ attached: sha, templateId })).digest('hex');
}
export const isAttached = (generated?: GeneratedPackage): generated is GeneratedPackage & { attached: NonNullable<GeneratedPackage['attached']> } => !!generated?.attached;

/** File name without folders, controls or quotes; letters, digits, space, dot, dash and underscore only; at most 100 characters; no extension. */
export function attachedBaseName(name: string) {
  const base = name.replace(/^.*[\\/]/, '').replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, '').replace(/\.pdf$/i, '')
    .replace(/[^A-Za-z0-9 ._-]+/g, '_').replace(/_+/g, '_').replace(/\s+/g, ' ').slice(0, 100).replace(/^[\s._-]+|[\s._-]+$/g, '');
  return base || 'Attached proposal';
}

/** Resolves with the work, or rejects after `ms`. The work itself is not cancelled (pdf-lib cannot be); its late failure is swallowed. */
function within<T>(work: Promise<T>, ms: number): Promise<T> {
  work.catch(() => {});
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([work, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), ms); })]).finally(() => clearTimeout(timer));
}

/** pdf-lib refuses encrypted PDFs (ignoreEncryption is left off) and broken ones; either answers the save-again copy. */
async function pageCountOf(bytes: Buffer): Promise<number> {
  let pages = 0;
  try {
    // parseSpeed (objects per tick) makes the parser yield, so the timeout can fire on a huge or hostile file.
    const doc = await within(PDFDocument.load(bytes, { updateMetadata: false, parseSpeed: 500 }), LOAD_MS);
    pages = doc.getPageCount();
  } catch { throw new AppError(ATTACH_COPY.cannotOpen, 400); }
  if (pages < 1) throw new AppError(ATTACH_COPY.cannotOpen, 400);
  return pages;
}

type PdfJs = typeof import('pdfjs-dist/legacy/build/pdf.mjs');
let pdfjs: Promise<PdfJs> | undefined;
/** The legacy build with no worker: the worker's handler runs in this process (pdf.js uses globalThis.pdfjsWorker when it is set). */
function loadPdfJs(): Promise<PdfJs> {
  return pdfjs ??= (async () => {
    // @ts-expect-error -- pdfjs-dist ships no type declarations for the worker module
    const worker = await import('pdfjs-dist/legacy/build/pdf.worker.mjs');
    (globalThis as { pdfjsWorker?: unknown }).pdfjsWorker = worker;
    return await import('pdfjs-dist/legacy/build/pdf.mjs');
  })().catch(error => { pdfjs = undefined; throw error; });
}

/** Whether any of the first 50 pages has readable text, within about 10 seconds. Any failure, timeout or empty result is 'none'; it never refuses an attach. */
export async function readableText(bytes: Buffer): Promise<'yes' | 'none'> {
  let task: ReturnType<PdfJs['getDocument']> | undefined;
  const deadline = Date.now() + TEXT_MS;
  try {
    const lib = await within(loadPdfJs(), TEXT_MS);
    // A copy: pdf.js takes ownership of the buffer it is given.
    task = lib.getDocument({ data: new Uint8Array(bytes), disableFontFace: true, useSystemFonts: false, stopAtErrors: false, disableAutoFetch: true, disableStream: true, verbosity: 0 });
    const loading = task;
    return await within((async () => {
      const doc = await loading.promise;
      for (let number = 1; number <= Math.min(doc.numPages, TEXT_PAGES) && Date.now() < deadline; number++) {
        const page = await doc.getPage(number);
        const content = await page.getTextContent();
        page.cleanup();
        if (content.items.some(item => 'str' in item && item.str.trim())) return 'yes' as const;
      }
      return 'none' as const;
    })(), Math.max(1, deadline - Date.now()));
  } catch (error) {
    console.error('[attached-proposal] text check skipped:', error instanceof Error ? error.name : 'error'); // never the message: it can carry file content
    return 'none';
  } finally { void task?.destroy().catch(() => {}); }
}

/** Size, the %PDF- signature, pdf-lib (page count) and pdf.js (readable text). The file is read once, after the cheap size checks. */
export async function inspectAttachedPdf(file: File) {
  if (file.size === 0) throw new AppError(ATTACH_COPY.empty, 400);
  if (file.size > ATTACH_MAX_BYTES) throw new AppError(ATTACH_COPY.tooLarge, 400);
  const bytes = Buffer.from(await file.arrayBuffer());
  if (bytes.length === 0) throw new AppError(ATTACH_COPY.empty, 400);
  if (bytes.length > ATTACH_MAX_BYTES) throw new AppError(ATTACH_COPY.tooLarge, 400);
  if (bytes.subarray(0, 5).toString('latin1') !== '%PDF-') throw new AppError(ATTACH_COPY.notPdf, 400);
  const pageCount = await pageCountOf(bytes);
  return { bytes, pageCount, text: await readableText(bytes), sha: sha256(bytes) };
}

function canPrepare(user: Staff) { if (!canPrepareProposal(user)) throw new AppError('Use an Employee or Supervisor account to prepare and submit proposals.', 403); }
function checkRevision(record: InquiryRecord, revision: unknown) { if (record.revision !== revision) throw new AppError('This inquiry changed in another session. Reload before continuing.', 409); }
/** Who may change the prepared proposal: the same rule as generating (editable status or Supervisor editing, and the current handler). */
async function mayChange(record: InquiryRecord, user: Staff, revision: number) {
  checkRevision(record, revision); await assertClientReady(record);
  if (!canEditInquiry(user, record)) throw new AppError('This version is locked for review or has already been approved.', 409);
  await requireInquiryHandler(record.id, user);
}
/** The stored attached file to delete once the change is committed: only when no submitted version references it (they keep their bytes). */
const droppable = (record: InquiryRecord, previous?: GeneratedPackage) => isAttached(previous) && previous.pdf && !record.submissions.some(item => item.generated.pdf === previous.pdf) && record.generated?.pdf !== previous.pdf ? previous.pdf : '';
const supervisorNotice = async (record: InquiryRecord, user: Staff, message: string) => {
  const submitter = record.supervisorEdit ? record.submissions.find(item => item.version === record.supervisorEdit!.version)?.submittedBy : undefined;
  if (submitter && submitter !== user.id) await notify(record, 'Supervisor changed the attached proposal', message, [submitter]);
};

export async function attachProposal(id: string, user: Staff, input: { revision: number; file: File }): Promise<InquiryRecord> {
  canPrepare(user);
  if (!Number.isInteger(input.revision)) throw new AppError('The request could not be read.', 400);
  if (!(input.file instanceof File)) throw new AppError(ATTACH_COPY.choose, 400);
  if (input.file.size > ATTACH_MAX_BYTES) throw new AppError(ATTACH_COPY.tooLarge, 400);
  // Who may attach is checked before the file is read, so nobody else can make the server parse PDFs; the transaction checks again.
  await mayChange(await inquiry(id), user, input.revision);
  const pdf = await inspectAttachedPdf(input.file);
  const key = 'generated/' + randomUUID() + '.pdf', base = attachedBaseName(input.file.name);
  await files().put(key, pdf.bytes, { contentType: MIME.pdf, mode: 'create' }); // never inside the transaction
  let drop = '', record: InquiryRecord;
  try {
    record = await transaction(async () => {
      const fresh = await inquiry(id); await mayChange(fresh, user, input.revision);
      const previous = fresh.generated, template = (await catalog()).find(item => item.id === fresh.templateId), at = new Date().toISOString();
      const before = isAttached(previous) ? 'Attached proposal' : fresh.customization ? 'Customized' : previous ? 'Standard template' : 'Not prepared';
      // An open customized draft becomes an attached proposal: its copy is archived, as switching to the standard template does.
      if (fresh.customization) { fresh.customizationArchive = [...(fresh.customizationArchive || []), structuredClone(fresh.customization)]; delete fresh.customization; }
      fresh.generated = {
        id: randomUUID(), renderer: 'attached', templateId: fresh.templateId, sourceHash: pdf.sha, ...(template ? { templateName: template.name } : {}),
        pdf: key, docx: '', filename: base, generatedAt: at, preparedBy: user.id, fingerprint: attachedFingerprint(pdf.sha, fresh.templateId),
        fields: { ...fresh.fields }, pageCount: pdf.pageCount, attached: { filename: base + '.pdf', size: pdf.bytes.length, sha256: pdf.sha, text: pdf.text },
      };
      if (!fresh.supervisorEdit) fresh.status = 'Preparing proposal';
      drop = droppable(fresh, previous);
      const summary = base + '.pdf · ' + pdf.pageCount + (pdf.pageCount === 1 ? ' page' : ' pages') + (pdf.text === 'none' ? ' · no readable text' : '');
      audit(fresh, user, 'Attached proposal PDF ' + summary, [{ field: 'Proposal mode', before, after: 'Attached proposal' }]);
      await persist(fresh, input.revision);
      await supervisorNotice(fresh, user, user.name + ' attached ' + summary + ' for ' + (fresh.fields.company || fresh.id) + '.');
      return fresh;
    });
  } catch (error) { await deleteQuietly(key); throw error; } // the row was not committed: the new file is removed again
  if (drop) await deleteQuietly(drop); // after the commit, outside the try: the new file is referenced now
  return record;
}

export async function removeAttachment(id: string, user: Staff, input: unknown): Promise<InquiryRecord> {
  canPrepare(user);
  const body = z.object({ revision: z.number().int() }).strict().parse(input);
  let drop = '';
  const record = await transaction(async () => {
    const fresh = await inquiry(id); await mayChange(fresh, user, body.revision);
    const previous = fresh.generated;
    if (!isAttached(previous)) throw new AppError('No PDF is attached to this proposal.', 409);
    delete fresh.generated;
    drop = droppable(fresh, previous);
    audit(fresh, user, 'Removed the attached proposal PDF ' + previous.attached.filename + ' · the template is used again', [{ field: 'Proposal mode', before: 'Attached proposal', after: 'Standard template' }]);
    await persist(fresh, body.revision);
    await supervisorNotice(fresh, user, user.name + ' removed the attached PDF for ' + (fresh.fields.company || fresh.id) + '. The template is used again.');
    return fresh;
  });
  if (drop) await deleteQuietly(drop);
  return record;
}
