import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import { totalmem } from 'node:os';
import { Worker } from 'node:worker_threads';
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

const LOAD_MS = 10000, TEXT_MS = 10000;
const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

/** An attached package is current while the same PDF is attached for the same template. The inquiry fields are not part of the PDF. */
export function attachedFingerprint(sha: string, templateId: string) {
  return createHash('sha256').update(JSON.stringify({ attached: sha, templateId })).digest('hex');
}
/** Shown to the approver when the inquiry details were edited after the PDF was attached: the PDF itself does not follow them. */
export const ATTACHED_FIELDS_CHANGED = 'Details changed after the PDF was attached: check the PDF matches them';
/** Whether the inquiry details differ from those recorded when the PDF was attached (a blank and a missing value are the same). */
export function attachedFieldsChanged(current: Record<string, unknown>, attachedWith: Record<string, unknown>) {
  return [...new Set([...Object.keys(current), ...Object.keys(attachedWith)])].some(key => JSON.stringify(current[key] ?? '') !== JSON.stringify(attachedWith[key] ?? ''));
}
export const isAttached = (generated?: GeneratedPackage): generated is GeneratedPackage & { attached: NonNullable<GeneratedPackage['attached']> } => !!generated?.attached;

/** File name without folders, controls, accents or quotes; letters, digits, space, dot, dash and underscore only; at most 100 characters; no extension. */
export function attachedBaseName(name: string) {
  // NFKD then dropping the combining marks keeps accented letters readable (Café → Cafe) before the allow-list.
  const base = name.replace(/^.*[\\/]/, '').replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, '').normalize('NFKD').replace(/\p{M}+/gu, '').replace(/\.pdf$/i, '')
    .replace(/[^A-Za-z0-9 ._-]+/g, '_').replace(/_+/g, '_').replace(/\s+/g, ' ').slice(0, 100).replace(/^[\s._-]+|[\s._-]+$/g, '');
  return base || 'Attached proposal';
}

// The inspection runs in a worker thread (lib/operations/attached-pdf-worker.mjs) with its own heap limits and a hard timeout that
// terminates it, so a hostile PDF cannot stall or exhaust the server. The build (Turbopack) replaces this `new Worker(path)` with a
// bundled worker chunk, so production does not read the path below from disk; `next dev` and plain Node do. The TEST deploy is the
// check that the bundled worker starts: a text PDF attaches with text 'yes', and a worker that cannot start answers 503.
const WORKER_FILE = path.join(process.cwd(), 'lib/operations/attached-pdf-worker.mjs');
const WORKER_LIMITS = { maxOldGenerationSizeMb: 256, maxYoungGenerationSizeMb: 64 };
const MAX_WORKERS = 2, MAX_WAITING = 8;
const CHECK_UNAVAILABLE = 'The PDF could not be checked right now. Try again in a minute.';
type WorkerMessage = { stage: 'ready' } | { stage: 'load'; pages?: number; error?: string } | { stage: 'text'; text: 'yes' | 'none'; reason: string; error?: string };
// Log codes only, never file content or error messages. attach-text-lib-failed (pdf.js did not load) is a deploy problem;
// attach-text-none is a file without readable text (a scan).
const TEXT_LOG: Record<string, [code: string, level: 'info' | 'warn' | 'error']> = {
  found: ['', 'info'], 'no-text': ['attach-text-none', 'info'], 'lib-failed': ['attach-text-lib-failed', 'error'],
  'read-failed': ['attach-text-read-failed', 'warn'], 'too-large': ['attach-text-too-large', 'warn'], undecodable: ['attach-text-undecodable', 'warn'], 'resave-failed': ['attach-text-resave-failed', 'warn'], ambiguous: ['attach-text-ambiguous', 'warn'],
};
const log = (level: 'info' | 'warn' | 'error', code: string, detail?: string) => console[level]('[attached-proposal] ' + code + (detail ? ' ' + detail.replace(/[^\w.-]/g, '').slice(0, 60) : ''));

const CANCELLED = 'The request was cancelled.';
let running = 0;
const queue: { start: () => void }[] = [];
/** At most 2 inspections at a time and 8 waiting; more waiters answer 503. A waiter whose request is aborted leaves the queue. */
async function withWorkerSlot<T>(work: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  if (signal?.aborted) throw new AppError(CANCELLED, 400);
  if (running >= MAX_WORKERS) {
    if (queue.length >= MAX_WAITING) { log('warn', 'attach-queue-full'); throw new AppError(CHECK_UNAVAILABLE, 503); }
    await new Promise<void>((resolve, reject) => {
      const waiter = { start: () => { signal?.removeEventListener('abort', leave); resolve(); } };
      const leave = () => { const at = queue.indexOf(waiter); if (at >= 0) queue.splice(at, 1); reject(new AppError(CANCELLED, 400)); };
      signal?.addEventListener('abort', leave, { once: true });
      queue.push(waiter);
    });
  }
  running++;
  try { return await work(); } finally { running--; queue.shift()?.start(); }
}

// Memory watchdog (layer 3 of the text check, see attached-pdf-worker.mjs): resourceLimits do not bound ArrayBuffers, so while any
// inspection runs the main thread (which the worker cannot block) samples this process's rss every 25 ms. It trips when rss rises
// more than 384 MB above its value when the first running inspection started, or passes a hard ceiling of 70% of the memory this
// process may use (process.constrainedMemory(), else 2 GB). Tripping terminates every running inspection (the baseline is per
// instance: with 2 slots one bomb can stop the other inspection too, which then answers as its stage says). An inspection leaves
// the watch, and frees its slot, only once its worker has exited, so the next baseline never includes a killed worker's memory.
// Outcome by stage, as for a timeout: before ready 503, while loading 400 (can't be opened), text check 'none'.
const MIB = 1024 * 1024, MEMORY_RISE = 384 * MIB, MEMORY_EVERY_MS = 25;
const constrained = typeof process.constrainedMemory === 'function' ? process.constrainedMemory() : 0;
const MEMORY_CEILING = (constrained > 0 && constrained < totalmem() ? constrained : 2048 * MIB) * 0.7;
const watched = new Map<() => void, { stopped: boolean }>();
let watchdog: ReturnType<typeof setInterval> | undefined, baseline = 0;
function watchMemory(kill: () => void): () => void {
  if (!watched.size) {
    baseline = process.memoryUsage.rss();
    watchdog = setInterval(() => {
      const rss = process.memoryUsage.rss();
      if (rss - baseline <= MEMORY_RISE && rss <= MEMORY_CEILING) return;
      const live = [...watched].filter(([, state]) => !state.stopped);
      if (!live.length) return; // already stopping: waiting for the workers to exit
      log('warn', 'attach-memory-limit', Math.round((rss - baseline) / MIB) + 'MB-rise-' + Math.round(rss / MIB) + 'MB-rss');
      for (const [stop, state] of live) { state.stopped = true; stop(); }
    }, MEMORY_EVERY_MS);
    watchdog.unref();
  }
  watched.set(kill, { stopped: false });
  return () => {
    watched.delete(kill);
    if (!watched.size) { clearInterval(watchdog); watchdog = undefined; }
    if (![...watched.values()].some(state => state.stopped)) for (const resume of quietWaiters.splice(0)) resume();
  };
}
const quietWaiters: (() => void)[] = [];
/** Resolves once no stopped worker is still exiting: after a trip, the next inspection starts only when all of their memory is
 * released, so it never shares a baseline with, or is blamed for, a killed worker's memory. */
function memoryQuiet(): Promise<void> {
  if (![...watched.values()].some(state => state.stopped)) return Promise.resolve();
  return new Promise(resolve => quietWaiters.push(resolve));
}
let testSwitchLogged = false;

/** Page count (pdf-lib, strict) and whether any of the first 50 pages has readable text (pdf.js). A load-stage failure, timeout or
 * crash refuses the file (400); a text-stage one answers 'none'. A worker that cannot start at all is a server problem (503). */
async function inspectInWorker(bytes: Buffer): Promise<{ pageCount: number; text: 'yes' | 'none' }> {
  await memoryQuiet();
  return await new Promise((resolve, reject) => {
    let ready = false, pages = 0, settled = false, timer: ReturnType<typeof setTimeout> | undefined;
    // The worker also records its stage here synchronously ([0]: 1 ready, 2 loaded; [1]: pages), so a stop decided before its
    // messages are delivered (the watchdog, a timeout) still answers by the stage the worker really reached.
    const progress = new Int32Array(new SharedArrayBuffer(8));
    let worker: Worker;
    try {
      worker = new Worker(WORKER_FILE, { workerData: { bytes, progress }, resourceLimits: WORKER_LIMITS, stdout: true, stderr: true });
    } catch (error) {
      log('error', 'attach-worker-failed', (error as { code?: string })?.code);
      reject(new AppError(CHECK_UNAVAILABLE, 503)); return;
    }
    worker.stdout.resume(); worker.stderr.resume(); // library chatter is dropped: it can quote the file
    if (!testSwitchLogged && process.env.RMC2_TEST_NO_DECODE_CAP === '1' && !process.env.VERCEL && !process.env.VERCEL_ENV && !process.env.AWS_LAMBDA_FUNCTION_NAME) { testSwitchLogged = true; log('warn', 'attach-test-no-decode-cap'); }
    const settle = (finish: () => void) => {
      if (settled) return;
      // The answer (and the slot) waits for the worker to exit, so its memory is released before the next inspection's baseline.
      settled = true; clearTimeout(timer); void worker.terminate().catch(() => {}).finally(() => { unwatch(); finish(); });
    };
    const refuse = (code: string, detail?: string) => settle(() => {
      if (!ready) { log('error', 'attach-worker-failed', code); reject(new AppError(CHECK_UNAVAILABLE, 503)); return; }
      log('warn', code, detail); reject(new AppError(ATTACH_COPY.cannotOpen, 400));
    });
    const noText = (code: string, level: 'info' | 'warn' | 'error' = 'warn', detail?: string) => settle(() => { if (code) log(level, code, detail); resolve({ pageCount: pages, text: 'none' }); });
    const stageFailed = (code: string, detail?: string) => {
      if (Atomics.load(progress, 0) >= 1) ready = true;
      if (!pages && Atomics.load(progress, 0) >= 2) pages = Atomics.load(progress, 1);
      return pages ? noText('attach-text-' + code, 'warn', detail) : refuse('attach-load-' + code, detail);
    };
    const arm = (ms: number) => { clearTimeout(timer); timer = setTimeout(() => stageFailed('timeout'), ms); };
    const unwatch = watchMemory(() => stageFailed('memory'));
    arm(LOAD_MS);
    worker.on('message', (message: WorkerMessage) => {
      if (message.stage === 'ready') { ready = true; arm(LOAD_MS); return; }
      if (message.stage === 'load') {
        if (message.error || !message.pages || message.pages < 1) { refuse('attach-load-failed', message.error); return; }
        pages = message.pages; arm(TEXT_MS); return;
      }
      if (!pages) { refuse('attach-load-failed', 'order'); return; }
      const [code, level] = TEXT_LOG[message.reason] || ['attach-text-failed', 'warn'];
      if (message.text === 'yes') settle(() => resolve({ pageCount: pages, text: 'yes' }));
      else noText(code, level, message.error);
    });
    worker.on('error', error => stageFailed('worker-failed', (error as { code?: string })?.code || error?.name));
    worker.on('exit', () => stageFailed('worker-exited'));
  });
}

/** Size, the %PDF- signature, then the worker: pdf-lib (page count) and pdf.js (readable text). The file is read once, after the cheap size checks. */
export async function inspectAttachedPdf(file: File, signal?: AbortSignal) {
  if (file.size === 0) throw new AppError(ATTACH_COPY.empty, 400);
  if (file.size > ATTACH_MAX_BYTES) throw new AppError(ATTACH_COPY.tooLarge, 400);
  const bytes = Buffer.from(await file.arrayBuffer());
  if (bytes.length === 0) throw new AppError(ATTACH_COPY.empty, 400);
  if (bytes.length > ATTACH_MAX_BYTES) throw new AppError(ATTACH_COPY.tooLarge, 400);
  if (bytes.subarray(0, 5).toString('latin1') !== '%PDF-') throw new AppError(ATTACH_COPY.notPdf, 400);
  const { pageCount, text } = await withWorkerSlot(() => inspectInWorker(bytes), signal);
  return { bytes, pageCount, text, sha: sha256(bytes) };
}

const UNREADABLE = 'The request could not be read.', NO_LENGTH = 'Send the PDF again: the request had no length.';
/** The largest form read without a Content-Length: an upload reference ("file__upload"), never the file itself. */
const UNSIZED_FORM_BYTES = 64 * 1024;
/** Reads the attach form with its size bounded before parsing. A request with a Content-Length over the limit is refused unread.
 * One without (a chunked body) is read only up to 64 KB and must refer to a finished upload (uploads/start), else 411. */
export async function readAttachForm(request: Request): Promise<FormData> {
  const length = request.headers.get('content-length');
  if (length !== null) {
    if (!/^\d{1,12}$/.test(length.trim())) throw new AppError(UNREADABLE, 400);
    if (Number(length) > ATTACH_MAX_BYTES + 256 * 1024) throw new AppError(ATTACH_COPY.tooLarge, 400);
    return await request.formData().catch(() => { throw new AppError(UNREADABLE, 400); });
  }
  const reader = request.body?.getReader();
  if (!reader) throw new AppError(NO_LENGTH, 411);
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read().catch(() => { throw new AppError(UNREADABLE, 400); });
    if (done) break;
    total += value.byteLength;
    if (total > UNSIZED_FORM_BYTES) { void reader.cancel().catch(() => {}); throw new AppError(NO_LENGTH, 411); }
    chunks.push(value);
  }
  const form = await new Response(Buffer.concat(chunks), { headers: { 'content-type': request.headers.get('content-type') || '' } }).formData().catch(() => { throw new AppError(UNREADABLE, 400); });
  if (!form.has('file__upload') || form.get('file') !== null) throw new AppError(NO_LENGTH, 411);
  return form;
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

export async function attachProposal(id: string, user: Staff, input: { revision: number; file: File; signal?: AbortSignal }): Promise<InquiryRecord> {
  canPrepare(user);
  if (!Number.isInteger(input.revision)) throw new AppError('The request could not be read.', 400);
  if (!(input.file instanceof File)) throw new AppError(ATTACH_COPY.choose, 400);
  if (input.file.size > ATTACH_MAX_BYTES) throw new AppError(ATTACH_COPY.tooLarge, 400);
  // Who may attach is checked before the file is read, so nobody else can make the server parse PDFs; the transaction checks again.
  await mayChange(await inquiry(id), user, input.revision);
  const pdf = await inspectAttachedPdf(input.file, input.signal);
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
