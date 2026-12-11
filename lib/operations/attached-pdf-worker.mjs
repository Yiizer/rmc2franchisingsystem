// Inspects one attached proposal PDF in a worker thread with its own memory limits, so a hostile or huge file
// (a decompression bomb, a parser loop) cannot stall or exhaust the server: the caller terminates this worker on a hard timeout.
// The build (Turbopack) replaces the `new Worker(path)` call in attached-proposal.ts with a bundled worker chunk built from this
// file, so in production this file is not read from disk; `next dev` and plain Node run it as is. The TEST deploy is the check
// that the bundled worker starts (an attach gives text 'yes' for a text PDF; a worker that cannot start answers 503).
// Messages, in order: {stage:'ready'} once pdf-lib is loaded; {stage:'load', pages} or {stage:'load', error};
// then {stage:'text', text:'yes'|'none', reason}.
// It never posts the file's text or an error message (either can carry file content): only names and codes.
// resourceLimits bound the JavaScript heap but not decoded buffers, so decoding is capped here as well: pdf-lib's decoder refuses a
// stream over 64 MB decoded (it only decodes object and cross-reference streams while loading), and pdf.js only runs after every
// stream it may read has been decoded under that cap, 256 MB in all. pdf.js is then given pdf-lib's re-save of the file, not the
// original bytes, so it parses exactly the objects that were measured: with duplicate object numbers pdf-lib keeps the last
// definition while pdf.js would follow the original cross-reference table.
import { parentPort, workerData } from 'node:worker_threads';
// Static imports so the build bundles pdf-lib into the worker; pdf.js stays external (serverExternalPackages). Both pdf-lib imports
// name the CommonJS build: the bundler would otherwise pick the ES build for 'pdf-lib' and the size cap would patch an unused copy.
// CommonJS interop differs between Node (the namespace's default is module.exports) and the bundler (named exports), hence the fallbacks.
import * as pdfLibModule from 'pdf-lib/cjs/index.js'; // the CommonJS build, so the decoder patched below is the one it uses
import * as decodeStreamModule from 'pdf-lib/cjs/core/streams/DecodeStream.js';

const TEXT_PAGES = 50, MAX_STREAM = 64 * 1024 * 1024, MAX_DECODED = 256 * 1024 * 1024;
// Image filters: pdf.js treats a stream whose last filter is one of these as an image (its text check does not decode it), and
// pdf-lib cannot decode them.
const IMAGE_FILTERS = new Set(['DCTDecode', 'JPXDecode', 'JBIG2Decode', 'CCITTFaxDecode']);
class DecodeLimit extends Error { name = 'DecodeLimit'; }
const DecodeStream = [decodeStreamModule.default, decodeStreamModule.default?.default].find(value => typeof value?.prototype?.ensureBuffer === 'function');
if (!DecodeStream) throw new Error('pdf-lib decoder not found'); // never inspect without the cap (the caller answers 503)
const ensureBuffer = DecodeStream.prototype.ensureBuffer;
DecodeStream.prototype.ensureBuffer = function (requested) {
  if (requested > MAX_STREAM) throw new DecodeLimit();
  return ensureBuffer.call(this, requested);
};
const pdfLib = pdfLibModule.PDFDocument ? pdfLibModule : pdfLibModule.default;
const post = message => parentPort.postMessage(message);
const errorName = error => (error && typeof error === 'object' && typeof error.name === 'string' ? error.name : 'Error').slice(0, 60);

/** The streams used as page content. pdf.js reads /Contents whatever the stream's /Subtype says. */
function pageContentRefs(doc) {
  const { PDFArray, PDFName, PDFRef } = pdfLib, refs = new Set();
  for (const page of doc.getPages()) {
    const raw = page.node.get(PDFName.of('Contents'));
    const list = raw instanceof PDFRef ? doc.context.lookup(raw) : raw;
    if (raw instanceof PDFRef && !(list instanceof PDFArray)) refs.add(raw.toString());
    if (list instanceof PDFArray) for (const item of list.asArray()) if (item instanceof PDFRef) refs.add(item.toString());
  }
  return refs;
}

/** Decodes every stream pdf.js may read under the caps, so it never inflates more than 256 MB. '' when within; otherwise why not.
 * Skipped: a stream whose last filter is an image filter (pdf.js handles it as an image), and an image XObject that is not page
 * content (/Subtype /Image is only honoured where pdf.js reads it as an XObject). */
function overBudget(doc) {
  const { PDFArray, PDFName, PDFRawStream, decodePDFRawStream } = pdfLib;
  const contents = pageContentRefs(doc);
  let total = 0;
  for (const [ref, object] of doc.context.enumerateIndirectObjects()) {
    if (!(object instanceof PDFRawStream)) continue;
    const filter = object.dict.lookup(PDFName.of('Filter'));
    const filters = filter instanceof PDFArray ? filter.asArray() : filter ? [filter] : [];
    const last = filters.at(-1);
    if (last instanceof PDFName && IMAGE_FILTERS.has(last.decodeText())) continue;
    if (object.dict.lookup(PDFName.of('Subtype')) === PDFName.of('Image') && !contents.has(ref.toString())) continue;
    try { total += filters.length ? decodePDFRawStream(object).decode().length : object.contents.length; } catch (error) { return error instanceof DecodeLimit ? 'too-large' : 'undecodable'; }
    if (total > MAX_DECODED) return 'too-large';
  }
  return '';
}

async function inspect(bytes) {
  let pages = 0, doc;
  try {
    // Strict: an invalid object (a truncated or damaged file) is refused rather than silently repaired.
    // ignoreEncryption stays off, so an encrypted PDF is refused too.
    doc = await pdfLib.PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: true, parseSpeed: pdfLib.ParseSpeeds.Fastest });
    pages = doc.getPageCount();
  } catch (error) {
    post({ stage: 'load', error: errorName(error) });
    return;
  }
  if (pages < 1) { post({ stage: 'load', error: 'NoPages' }); return; }
  post({ stage: 'load', pages });
  const over = overBudget(doc);
  if (over) { post({ stage: 'text', text: 'none', reason: over }); return; }
  // pdf.js reads only what was measured: pdf-lib's re-save copies each stream's raw bytes unchanged (no decoding) and writes a
  // fresh cross-reference table. The stored file is still the original bytes; this copy is only for the text check.
  let measured;
  try {
    measured = await doc.save({ useObjectStreams: false, addDefaultPage: false, updateFieldAppearances: false, objectsPerTick: Infinity });
  } catch (error) {
    post({ stage: 'text', text: 'none', reason: 'resave-failed', error: errorName(error) });
    return;
  }
  doc = undefined;

  let lib;
  try {
    globalThis.pdfjsWorker = await import('pdfjs-dist/legacy/build/pdf.worker.mjs'); // the fake worker runs pdf.js's handler in this thread
    lib = await import('pdfjs-dist/legacy/build/pdf.mjs');
  } catch (error) {
    post({ stage: 'text', text: 'none', reason: 'lib-failed', error: errorName(error) });
    return;
  }
  let task;
  try {
    task = lib.getDocument({ data: measured, disableFontFace: true, useSystemFonts: false, stopAtErrors: false, disableAutoFetch: true, disableStream: true, verbosity: 0 });
    const doc = await task.promise;
    for (let number = 1; number <= Math.min(doc.numPages, TEXT_PAGES); number++) {
      const page = await doc.getPage(number);
      const content = await page.getTextContent();
      page.cleanup();
      if (content.items.some(item => typeof item.str === 'string' && item.str.trim())) { post({ stage: 'text', text: 'yes', reason: 'found' }); return; }
    }
    post({ stage: 'text', text: 'none', reason: 'no-text' });
  } catch (error) {
    post({ stage: 'text', text: 'none', reason: 'read-failed', error: errorName(error) });
  } finally {
    await task?.destroy().catch(() => {});
  }
}

post({ stage: 'ready' });
await inspect(new Uint8Array(workerData.bytes));
