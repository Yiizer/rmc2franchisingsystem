// Inspects one attached proposal PDF in a worker thread with its own memory limits, so a hostile or huge file
// (a decompression bomb, a parser loop) cannot stall or exhaust the server: the caller terminates this worker on a hard timeout.
// The build (Turbopack) replaces the `new Worker(path)` call in attached-proposal.ts with a bundled worker chunk built from this
// file, so in production this file is not read from disk; `next dev` and plain Node run it as is. The TEST deploy is the check
// that the bundled worker starts (an attach gives text 'yes' for a text PDF; a worker that cannot start answers 503).
// Messages, in order: {stage:'ready'} once pdf-lib is loaded; {stage:'load', pages} or {stage:'load', error};
// then {stage:'text', text:'yes'|'none', reason}.
// It never posts the file's text or an error message (either can carry file content): only names and codes.
// resourceLimits bound the JavaScript heap but not decoded buffers, so decoding is capped here as well: pdf-lib's decoder refuses a
// stream over 64 MB decoded (it only decodes object and cross-reference streams while loading).
// The text check is protected in three layers:
// 1. THE MEASURED-OR-EMPTIED COPY. pdf.js reads only a measured copy of the file, in which every stream is either (1) decoded here
// under the cap and counted toward 256 MB in all, whatever its /Subtype or its role (page content, Form XObject, font file,
// ToUnicode, CharProcs, image), or (2) emptied: a stream with any image filter (DCT, JPX, JBIG2, CCITT, alone or in a chain) keeps
// its dictionary, so references still resolve, but gets a zero-byte body; text extraction needs no pixels. A stream that can be
// neither (a filter pdf-lib cannot decode) abandons the text check ('none'). Nothing pdf.js can reach is unmeasured.
// The copy is pdf-lib's re-save (raw stream bytes, fresh cross-reference table), so pdf.js parses exactly the objects measured:
// with duplicate object numbers pdf-lib keeps the last definition while pdf.js would follow the original table. In the copy each
// measured stream's raw bytes are written as hex under an added first /ASCIIHexDecode filter, so no stream body can carry text.
// 2. STRUCTURAL CHECKS, so pdf.js cannot reach objects other than those measured: a stream written inline inside a dictionary or
// array (not an indirect object) abandons the check, as does a page-tree kid that does not resolve to a page or page tree (it would
// send pdf.js into recovery, which re-indexes the file by scanning it). After the re-save, the copy must contain exactly one
// "N G obj" and one "endobj" per written object (no other "obj") and one trailer, else 'none' (reason 'ambiguous'): text in a
// measured stream that looks like an object could otherwise be indexed by that recovery scan.
// 3. THE MEMORY WATCHDOG (attached-proposal.ts), the backstop for any parser trick not foreseen here: the main thread samples the
// process rss every 25 ms and terminates the inspections when it rises 384 MB or passes a hard ceiling.
// The stored proposal is always the original bytes; only this copy differs. A later AI check must read this same copy here.
import { parentPort, workerData } from 'node:worker_threads';
// Static imports so the build bundles pdf-lib into the worker; pdf.js stays external (serverExternalPackages). Both pdf-lib imports
// name the CommonJS build: the bundler would otherwise pick the ES build for 'pdf-lib' and the size cap would patch an unused copy.
// CommonJS interop differs between Node (the namespace's default is module.exports) and the bundler (named exports), hence the fallbacks.
import * as pdfLibModule from 'pdf-lib/cjs/index.js'; // the CommonJS build, so the decoder patched below is the one it uses
import * as decodeStreamModule from 'pdf-lib/cjs/core/streams/DecodeStream.js';

const TEXT_PAGES = 50, MAX_STREAM = 64 * 1024 * 1024, MAX_DECODED = 256 * 1024 * 1024;
// Image filters (with pdf.js's abbreviations): pdf-lib cannot decode them, so a stream using any of them is emptied in the copy.
const IMAGE_FILTERS = new Set(['DCTDecode', 'DCT', 'JPXDecode', 'JBIG2Decode', 'CCITTFaxDecode', 'CCF']);
class DecodeLimit extends Error { name = 'DecodeLimit'; }
const DecodeStream = [decodeStreamModule.default, decodeStreamModule.default?.default].find(value => typeof value?.prototype?.ensureBuffer === 'function');
if (!DecodeStream) throw new Error('pdf-lib decoder not found'); // never inspect without the cap (the caller answers 503)
const ensureBuffer = DecodeStream.prototype.ensureBuffer;
// RMC2_TEST_NO_DECODE_CAP=1 (set only by a local QA server; ignored on Vercel or Lambda) removes this cap so the test can show that
// the memory watchdog alone stops a bomb. The server logs attach-test-no-decode-cap once when it is active.
const noCapForTest = process.env.RMC2_TEST_NO_DECODE_CAP === '1' && !process.env.VERCEL && !process.env.VERCEL_ENV && !process.env.AWS_LAMBDA_FUNCTION_NAME;
if (!noCapForTest) DecodeStream.prototype.ensureBuffer = function (requested) {
  if (requested > MAX_STREAM) throw new DecodeLimit();
  return ensureBuffer.call(this, requested);
};
const pdfLib = pdfLibModule.PDFDocument ? pdfLibModule : pdfLibModule.default;
const post = message => parentPort.postMessage(message);
const errorName = error => (error && typeof error === 'object' && typeof error.name === 'string' ? error.name : 'Error').slice(0, 60);

/** Layer 2: whether pdf.js could reach anything the copy does not define as measured. '' when not; otherwise 'undecodable'. */
function structureIssue(doc) {
  const { PDFArray, PDFDict, PDFRawStream, PDFPageTree, PDFPageLeaf, PDFRef, PDFName } = pdfLib;
  // A stream nested as a value (written inline) is never one of the indirect objects measured below.
  const nested = (value, depth) => {
    if (depth > 64) return true;
    if (value instanceof PDFRawStream) return true;
    if (value instanceof PDFArray) return value.asArray().some(item => nested(item, depth + 1));
    if (value instanceof PDFDict) return [...value.entries()].some(([, item]) => nested(item, depth + 1));
    return false;
  };
  for (const [, object] of doc.context.enumerateIndirectObjects()) {
    const values = object instanceof PDFRawStream ? [...object.dict.entries()].map(([, item]) => item) : object instanceof PDFArray ? object.asArray() : object instanceof PDFDict ? [...object.entries()].map(([, item]) => item) : [];
    if (values.some(item => nested(item, 1))) return 'undecodable';
  }
  if (Object.values(doc.context.trailerInfo).some(item => item && nested(item, 1))) return 'undecodable';
  // Every page-tree kid must resolve to a page or a page tree; an unresolved kid sends pdf.js into recovery.
  const seen = new Set();
  const tree = (node, depth) => {
    if (depth > 64 || !(node instanceof PDFPageTree)) return false;
    const kids = node.lookup(PDFName.of('Kids'));
    if (!(kids instanceof PDFArray)) return false;
    return kids.asArray().every(kid => {
      if (!(kid instanceof PDFRef) || seen.has(kid.toString())) return false;
      seen.add(kid.toString());
      const child = doc.context.lookup(kid);
      return child instanceof PDFPageLeaf || (child instanceof PDFPageTree && tree(child, depth + 1));
    });
  };
  if (!tree(doc.catalog.lookup(PDFName.of('Pages')), 1)) return 'undecodable';
  return '';
}

/** Layer 2, after the re-save: one "N G obj" and one "endobj" per written object, nothing else matching obj\b, and one trailer,
 * so recovery would find nothing else. Stream bodies are hex in the copy (hexWrap), so only dictionaries and strings can add a match. */
function ambiguous(copy, objects) {
  const text = Buffer.from(copy.buffer, copy.byteOffset, copy.byteLength).toString('latin1');
  // Each written object has one "N G obj" and one "endobj"; any other "obj" (e.g. inside a measured stream) is ambiguous.
  // (?<!\d) makes each digit run one attempt: without it a long run of digits backtracks quadratically.
  const headers = (text.match(/(?<!\d)\d+\s+\d+\s+obj\b/g) || []).length;
  return headers !== objects || (text.match(/obj\b/g) || []).length !== 2 * objects || (text.match(/trailer/g) || []).length !== 1;
}

/** Layer 1: applies the invariant above to the loaded document: counts every decodable stream under the caps and empties every stream with
 * an image filter. '' when the copy may go to pdf.js; otherwise why not ('too-large' or 'undecodable'). */
function measure(doc) {
  const { PDFArray, PDFName, PDFRawStream, decodePDFRawStream } = pdfLib;
  let total = 0;
  for (const [ref, object] of doc.context.enumerateIndirectObjects()) {
    if (!(object instanceof PDFRawStream)) continue;
    const filter = object.dict.lookup(PDFName.of('Filter'));
    const filters = (filter instanceof PDFArray ? filter.asArray() : filter ? [filter] : []).map(item => doc.context.lookup(item));
    if (filters.some(name => !(name instanceof PDFName))) return 'undecodable';
    if (filters.some(name => IMAGE_FILTERS.has(name.decodeText()))) { doc.context.assign(ref, PDFRawStream.of(object.dict, new Uint8Array(0))); continue; }
    try { total += filters.length ? decodePDFRawStream(object).decode().length : object.contents.length; } catch (error) { return error instanceof DecodeLimit ? 'too-large' : 'undecodable'; }
    if (total > MAX_DECODED) return 'too-large';
    hexWrap(doc, object, filters);
  }
  return '';
}

const HEX = new TextEncoder().encode('0123456789abcdef');
/** In the copy, a measured stream's raw bytes are written as hex under an added first /ASCIIHexDecode filter (pdf.js undoes it, then
 * applies the original filters). Hex has no letters beyond a-f, so no stream body can hold text such as "obj", "endstream" or
 * "trailer" (stored deflate blocks could otherwise carry it verbatim), and random compressed bytes cannot trip the obj count below. */
function hexWrap(doc, object, filters) {
  const { PDFArray, PDFName, PDFNull } = pdfLib, raw = object.contents, hex = new Uint8Array(raw.length * 2 + 1);
  for (let i = 0; i < raw.length; i++) { hex[2 * i] = HEX[raw[i] >> 4]; hex[2 * i + 1] = HEX[raw[i] & 15]; }
  hex[raw.length * 2] = 0x3e; // '>' ends ASCIIHex data
  const params = object.dict.lookup(PDFName.of('DecodeParms'));
  object.dict.set(PDFName.of('Filter'), doc.context.obj([PDFName.of('ASCIIHexDecode'), ...filters]));
  if (params instanceof PDFArray) object.dict.set(PDFName.of('DecodeParms'), doc.context.obj([PDFNull, ...params.asArray()]));
  else if (params) object.dict.set(PDFName.of('DecodeParms'), doc.context.obj([PDFNull, params]));
  object.contents = hex;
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
  Atomics.store(progress, 1, pages); Atomics.store(progress, 0, 2);
  post({ stage: 'load', pages });
  const over = structureIssue(doc) || measure(doc);
  if (over) { post({ stage: 'text', text: 'none', reason: over }); return; }
  const objects = doc.context.enumerateIndirectObjects().length;
  // pdf.js reads only the measured copy: pdf-lib's re-save writes each stream's raw bytes unchanged (no decoding; emptied ones as
  // zero bytes with /Length 0) and a fresh cross-reference table. The stored file is still the original bytes.
  let measured;
  try {
    measured = await doc.save({ useObjectStreams: false, addDefaultPage: false, updateFieldAppearances: false, objectsPerTick: Infinity });
  } catch (error) {
    post({ stage: 'text', text: 'none', reason: 'resave-failed', error: errorName(error) });
    return;
  }
  doc = undefined;
  if (ambiguous(measured, objects)) { post({ stage: 'text', text: 'none', reason: 'ambiguous' }); return; }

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

// The stage, also written to shared memory so the server can answer by it even before these messages are delivered.
const progress = workerData.progress instanceof Int32Array ? workerData.progress : new Int32Array(2);
Atomics.store(progress, 0, 1);
post({ stage: 'ready' });
await inspect(new Uint8Array(workerData.bytes));
