// MOA templates (Task 2, 2026-12-13): importer output, catalog split and filling. Runs against the real prepared files in
// resources/private; skips with a message when moa-catalog.json has not been imported on this machine.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import PizZip from 'pizzip';
import { setup } from './feedback-harness.mjs';

if (!existsSync('resources/private/moa-catalog.json')) { console.log('SKIP test-moa-documents: resources/private/moa-catalog.json is missing. Run node scripts/import-moa-masters.mjs <folders> first.'); process.exit(0); }
const t = await setup('moa-documents');
const [database, moa, renderer] = await Promise.all(['database', 'moa-documents', 'document-renderer'].map(t.load));

const paragraphs = buffer => new PizZip(buffer).file('word/document.xml').asText().match(/<w:p(?:\s[^>]*)?>[\s\S]*?<\/w:p>/g).map(p => [...p.matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g)].map(m => m[1]).join('').replace(/&amp;/g, '&')).join('\n');
const fields = { company: '[TEST] Acme', address: 'Cainta, Rizal', signatory: 'Engr. Ana Cruz', designation: 'President', effectiveDate: '' };

const moaTemplates = await database.moaCatalog();
const proposals = await database.catalog();
assert.equal(moaTemplates.length, 10); t.pass('moaCatalog() returns the 10 MOA templates');
assert.ok(proposals.length > 0 && proposals.every(x => x.kind !== 'moa')); t.pass('catalog() returns no MOA template');
const expectedPairs = { m001: 'd024', m002: 'd025', m003: 'd026', m004: 'd097', m005: 'd054', m006: 'd055', m007: 'd056', m008: 'd094', m009: 'd095', m010: 'd096' };
for (const template of moaTemplates) assert.deepEqual(template.proposalTemplateIds, [expectedPairs[template.id]], template.id);
assert.deepEqual(moaTemplates.map(x => x.id), Object.keys(expectedPairs)); assert.ok(moaTemplates.every(x => x.kind === 'moa' && x.active && /^M\d{3}$/.test(x.sourceId)));
t.pass('every MOA template is paired with its proposal template');
assert.deepEqual(moaTemplates.map(x => x.sector), [...Array(4).fill('Government'), ...Array(6).fill('All')]); t.pass('BureauHealth is Government, the others All');
const proposalIds = new Set(proposals.map(x => x.id));
assert.ok(moaTemplates.every(x => x.proposalTemplateIds.every(id => proposalIds.has(id)))); t.pass('every paired proposal template exists');

// An MOA override published by the Head joins moaCatalog() and stays out of catalog().
const override = { ...moaTemplates[0], id: 'm099', name: 'Override', sourceId: 'M099' };
await database.db.run('INSERT INTO template_overrides(id,data) VALUES (?,?)', 'm099', JSON.stringify(override));
assert.ok((await database.moaCatalog()).some(x => x.id === 'm099')); assert.ok(!(await database.catalog()).some(x => x.id === 'm099'));
await database.db.run('DELETE FROM template_overrides WHERE id=?', 'm099'); t.pass('an MOA override shows in moaCatalog() only');

for (const template of moaTemplates) {
  assert.ok(/\[Signing month\]/.test(template.text) && /\[Effective date\]/.test(template.text), template.id + ' prepared text');
  assert.ok(!/November 2026/.test(template.text), template.id + ' still has the month');
  const filled = paragraphs(await moa.fillMoaDocx(template, fields, 'December 2026'));
  for (const text of ['[TEST] Acme', 'Cainta, Rizal', 'Engr. Ana Cruz', 'President', 'December 2026', 'take effect on ___________', 'Doc. No. _____;']) assert.ok(filled.includes(text), template.id + ' missing ' + text);
  assert.ok(/___ ?DAY of/.test(filled), template.id + ' ___DAY of'); assert.ok(!filled.includes('November 2026'), template.id + ' November 2026');
  assert.ok(!/\[(account name|address|signatory|designation|effective date|signing month)\]/i.test(filled), template.id + ' placeholder left');
  assert.ok(filled.includes('WITNESS MY HAND AND SEAL, this ___ day of _______'), template.id + ' notary block');
  const dated = paragraphs(await moa.fillMoaDocx(template, { ...fields, effectiveDate: '2027-01-15' }, 'December 2026'));
  assert.ok(dated.includes('January 15, 2027') && !dated.includes('take effect on ___'), template.id + ' effective date');
}
t.pass('all 10 templates fill the six blanks and leave signatures, ___DAY, witness and notary blank');

// Failure modes and XML-1.0-invalid character stripping.
const xmlDirty = await moa.fillMoaDocx(moaTemplates[0], { ...fields, company: 'Acme\u0000\u0007\u000b\u000c\u001f\ufffe\uffff Corp' }, 'December 2026');
const xmlRaw = new PizZip(xmlDirty).file('word/document.xml').asText();
assert.ok(xmlRaw.includes('Acme Corp') && !/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/.test(xmlRaw), 'XML-1.0-invalid characters stripped');
await assert.rejects(moa.fillMoaDocx(moaTemplates[0], { ...fields, signatory: '\u0000\u0007\ufffe' }, 'December 2026'), /An MOA placeholder could not be filled\. The draft has not been generated\./);
t.pass('XML-1.0-invalid characters are stripped before writing DOCX XML');
await assert.rejects(moa.fillMoaDocx(moaTemplates[0], { ...fields, signatory: '' }, 'December 2026'), /An MOA placeholder could not be filled\. The draft has not been generated\./);
assert.ok(paragraphs(await moa.fillMoaDocx(moaTemplates[0], { ...fields, signatory: '' }, 'December 2026', true)).includes('[SIGNATORY]'));
await assert.rejects(moa.fillMoaDocx({ ...moaTemplates[0], sourceHash: '0'.repeat(64) }, fields, 'December 2026'), /MOA source changed/);
t.pass('a blank required value refuses a draft but shows in preview; a changed source is refused');

// Leftover placeholder check covers word/header*.xml and word/footer*.xml as well as word/document.xml.
{
  const makeZip = (partPath, partXml) => {
    const z = new PizZip();
    z.file('word/document.xml', '<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Body text</w:t></w:r></w:p></w:body></w:document>');
    z.file(partPath, `<?xml version="1.0" encoding="UTF-8"?><w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p><w:r><w:t>${partXml}</w:t></w:r></w:p></w:hdr>`);
    const buf = z.generate({ type: 'nodebuffer' });
    const tpl = { ...moaTemplates[0], sourceHash: createHash('sha256').update(buf).digest('hex') };
    return { buf, tpl };
  };
  const hdr = makeZip('word/header1.xml', 'Header [SIGNATORY]');
  await assert.rejects(moa.fillMoaDocx(hdr.tpl, { ...fields, signatory: '' }, 'December 2026', false, hdr.buf), /An MOA placeholder could not be filled\. The draft has not been generated\./);
  const hdrFilled = new PizZip(await moa.fillMoaDocx(hdr.tpl, fields, 'December 2026', false, hdr.buf)).file('word/header1.xml').asText();
  assert.ok(hdrFilled.includes('Header Engr. Ana Cruz'));
  const ftr = makeZip('word/footer1.xml', 'Footer [ACCOUNT NAME]');
  await assert.rejects(moa.fillMoaDocx(ftr.tpl, { ...fields, company: '' }, 'December 2026', false, ftr.buf), /An MOA placeholder could not be filled\. The draft has not been generated\./);
  t.pass('leftover-placeholder check inspects header* and footer* XML as well as document.xml');
}

assert.equal(moa.manilaMonthYear(new Date('2026-12-31T16:30:00Z')), 'January 2027'); assert.equal(moa.manilaMonthYear(new Date('2026-12-13T04:00:00Z')), 'December 2026');
t.pass('manilaMonthYear uses Manila time');

// Render check (needs LibreOffice: RMC2_OFFICE_EXECUTABLE on macOS).
if (!process.env.RMC2_OFFICE_EXECUTABLE && !process.env.RMC2_CONVERTER_URL) console.log('SKIP PDF check: set RMC2_OFFICE_EXECUTABLE to run it');
else {
  const pdf = await renderer.pdfFromDocx(await moa.fillMoaDocx(moaTemplates[4], fields, 'December 2026'));
  assert.ok(pdf.pageCount > 5, 'pages ' + pdf.pageCount); t.pass('a filled MOA renders to PDF (' + pdf.pageCount + ' pages)');
  const generated = await moa.generateMoaPackage('T-1', moaTemplates[4], fields, 'emerson', 'December 2026');
  assert.equal(generated.signingMonth, 'December 2026'); assert.equal(generated.filename, 'T-1-M005'); assert.ok(generated.docx.startsWith('generated/') && generated.pdf.endsWith('.pdf'));
  t.pass('generateMoaPackage stores the draft and records the signing month');
}
console.log('\n' + t.checks.length + ' checks passed');
