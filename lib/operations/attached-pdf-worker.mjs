// Inspects one attached proposal PDF in a worker thread with its own memory limits, so a hostile or huge file
// (a decompression bomb, a parser loop) cannot stall or exhaust the server: the caller terminates this worker on a hard timeout.
// It is plain JavaScript on purpose: the server starts it from disk (next.config.ts traces it into the API function).
// Messages, in order: {stage:'ready'} once pdf-lib is loaded; {stage:'load', pages} or {stage:'load', error};
// then {stage:'text', text:'yes'|'none', reason}.
// It never posts the file's text or an error message (either can carry file content): only names and codes.
// resourceLimits bound the JavaScript heap but not decoded buffers, so decoding is capped here as well: pdf-lib's decoder refuses a
// stream over 64 MB decoded (it only decodes object and cross-reference streams while loading), and pdf.js only runs after every
// non-image stream it may read has been decoded under that cap, 256 MB in all.
import { parentPort, workerData } from 'node:worker_threads';
// Static imports so the build bundles pdf-lib into the worker; pdf.js stays external (serverExternalPackages). Both pdf-lib imports
// name the CommonJS build: the bundler would otherwise pick the ES build for 'pdf-lib' and the size cap would patch an unused copy.
// CommonJS interop differs between Node (the namespace's default is module.exports) and the bundler (named exports), hence the fallbacks.
import * as pdfLibModule from 'pdf-lib/cjs/index.js'; // the CommonJS build, so the decoder patched below is the one it uses
import * as decodeStreamModule from 'pdf-lib/cjs/core/streams/DecodeStream.js';

const TEXT_PAGES = 50, MAX_STREAM = 64 * 1024 * 1024, MAX_DECODED = 256 * 1024 * 1024;
// Image filters: pdf.js's text check does not decode images, and pdf-lib cannot decode these.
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

/** Decodes every non-image stream under the caps, so pdf.js never inflates more than 256 MB. '' when within; otherwise why not. */
function overBudget(doc) {
  const { PDFArray, PDFName, PDFRawStream, decodePDFRawStream } = pdfLib;
  let total = 0;
  for (const [, object] of doc.context.enumerateIndirectObjects()) {
    if (!(object instanceof PDFRawStream)) continue;
    if (object.dict.lookup(PDFName.of('Subtype')) === PDFName.of('Image')) continue;
    const filter = object.dict.lookup(PDFName.of('Filter'));
    const filters = filter instanceof PDFArray ? filter.asArray() : filter ? [filter] : [];
    if (filters.some(name => name instanceof PDFName && IMAGE_FILTERS.has(name.decodeText()))) continue;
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
    doc = await pdfLib.PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: true });
    pages = doc.getPageCount();
  } catch (error) {
    post({ stage: 'load', error: errorName(error) });
    return;
  }
  if (pages < 1) { post({ stage: 'load', error: 'NoPages' }); return; }
  post({ stage: 'load', pages });
  const over = overBudget(doc);
  if (over) { post({ stage: 'text', text: 'none', reason: over }); return; }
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
    // A copy: pdf.js takes ownership of the buffer it is given.
    task = lib.getDocument({ data: new Uint8Array(bytes), disableFontFace: true, useSystemFonts: false, stopAtErrors: false, disableAutoFetch: true, disableStream: true, verbosity: 0 });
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
