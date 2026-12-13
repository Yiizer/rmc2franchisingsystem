// Imports the PO's MOA Word templates into the separate MOA catalog (resources/private/moa-catalog.json).
//   node scripts/import-moa-masters.mjs <folder> [<folder> ...]
// A folder is either one "... MOA TEMPLATES" folder or a parent holding such folders. Only their top-level .docx files are read
// (OLD / DONE subfolders are ignored). The source folders are never written to. Each file is copied to
// resources/private/M<NNN>-<sha256>.docx with two blanks made into placeholders:
//   "IN WITNESS WHEREOF ... November 2026"  ->  "[Signing month]"
//   "shall take effect on ___________"       ->  "[Effective date]"
import PizZip from 'pizzip';
import ts from 'typescript';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync, existsSync, statSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const out = path.join(root, 'resources/private');
// replaceInParagraph is the app's own helper; load that single dependency-free file instead of copying it.
const helperSource = readFileSync(path.join(root, 'lib/operations/docx-paragraph.ts'), 'utf8');
const { paragraphText, replaceInParagraph } = await import('data:text/javascript;base64,' + Buffer.from(ts.transpileModule(helperSource, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 } }).outputText).toString('base64'));

const MONTH_YEAR = /\b(?:January|February|March|April|May|June|July|August|September|October|November|December) \d{4}\b/;
const FAMILIES = [
  { key: 'TOTAL CORPOHEALTHCHECK', family: 'Total CorpoHealthCheck', sector: 'All' },
  { key: 'TOTAL CORPOSHIELD', family: 'Total CorpoShield', sector: 'All' },
  { key: 'BUREAUHEALTH', family: 'BureauHealth', sector: 'Government' },
];
const VARIANTS = ['Standard', 'PEC + dreaded covered', 'PEC covered', 'DepEd semiannual OP limit'];
const FAMILY_ORDER = ['BureauHealth', 'Total CorpoHealthCheck', 'Total CorpoShield'];
// Initial pairing (PO): MOA template -> proposal templates it fits.
const PAIRING = {
  'BureauHealth|Standard': ['d024'], 'BureauHealth|PEC + dreaded covered': ['d025'], 'BureauHealth|PEC covered': ['d026'], 'BureauHealth|DepEd semiannual OP limit': ['d097'],
  'Total CorpoHealthCheck|Standard': ['d054'], 'Total CorpoHealthCheck|PEC + dreaded covered': ['d055'], 'Total CorpoHealthCheck|PEC covered': ['d056'],
  'Total CorpoShield|Standard': ['d094'], 'Total CorpoShield|PEC + dreaded covered': ['d095'], 'Total CorpoShield|PEC covered': ['d096'],
};
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const fail = message => { console.error('MOA import failed: ' + message); process.exit(1); };

function listFiles(folder) {
  const dir = path.resolve(folder);
  if (!existsSync(dir) || !statSync(dir).isDirectory()) fail('not a folder: ' + folder);
  const docx = d => readdirSync(d, { withFileTypes: true }).filter(e => e.isFile() && /\.docx$/i.test(e.name) && !e.name.startsWith('~$')).map(e => path.join(d, e.name));
  if (/MOA TEMPLATES$/i.test(path.basename(dir))) return docx(dir);
  return readdirSync(dir, { withFileTypes: true }).filter(e => e.isDirectory() && /MOA TEMPLATES$/i.test(e.name) && !/^(OLD|DONE)\b/i.test(e.name)).flatMap(e => docx(path.join(dir, e.name)));
}

function classify(file) {
  const name = path.basename(file).toUpperCase();
  const family = FAMILIES.find(f => name.includes(f.key));
  if (!family) fail('unrecognised plan family in file name: ' + path.basename(file));
  const variant = /SEMI ?ANNUAL|DEPED/.test(name) ? VARIANTS[3] : /DREADED/.test(name) ? VARIANTS[1] : /\bPEC\b/.test(name) ? VARIANTS[2] : VARIANTS[0];
  return { ...family, variant };
}

function prepare(file) {
  const zip = new PizZip(readFileSync(file));
  if (zip.file('word/vbaProject.bin')) fail('macro-enabled source is not supported: ' + path.basename(file));
  const xml = zip.file('word/document.xml').asText();
  let witness = 0, effective = 0;
  const next = xml.replace(/<w:p(?:\s[^>]*)?>[\s\S]*?<\/w:p>/g, paragraph => {
    const text = paragraphText(paragraph);
    if (/^\s*IN WITNESS WHEREOF/.test(text) && MONTH_YEAR.test(text)) { witness++; return replaceInParagraph(paragraph, MONTH_YEAR, '[Signing month]'); }
    if (/shall take effect on/.test(text) && /_{3,}/.test(text)) { effective++; return replaceInParagraph(paragraph, /_{3,}/, '[Effective date]'); }
    return paragraph;
  });
  if (witness !== 1) fail(`${path.basename(file)}: expected one "IN WITNESS WHEREOF ... <Month YYYY>" paragraph, found ${witness}`);
  if (effective !== 1) fail(`${path.basename(file)}: expected one "shall take effect on ___" paragraph, found ${effective}`);
  zip.file('word/document.xml', next, { date: zip.files['word/document.xml'].date });
  const bytes = zip.generate({ type: 'nodebuffer', compression: 'DEFLATE' });
  const text = next.match(/<w:p(?:\s[^>]*)?>[\s\S]*?<\/w:p>/g).map(paragraphText).join('\n');
  return { bytes, text };
}

const folders = process.argv.slice(2);
if (!folders.length) fail('usage: node scripts/import-moa-masters.mjs <folder> [<folder> ...]');
const paths = [...new Set(folders.flatMap(listFiles))];
if (paths.length !== 10) fail(`expected 10 MOA templates, found ${paths.length}:\n  ${paths.join('\n  ')}`);
const items = paths.map(file => ({ file, ...classify(file) }));
const keys = items.map(i => i.family + '|' + i.variant);
if (new Set(keys).size !== 10 || keys.some(k => !PAIRING[k])) fail('the files do not map to the 10 expected family/variant combinations: ' + keys.join(', '));
items.sort((a, b) => FAMILY_ORDER.indexOf(a.family) - FAMILY_ORDER.indexOf(b.family) || VARIANTS.indexOf(a.variant) - VARIANTS.indexOf(b.variant));

mkdirSync(out, { recursive: true });
const catalog = items.map((item, index) => {
  const sourceId = 'M' + String(index + 1).padStart(3, '0');
  const { bytes, text } = prepare(item.file);
  const digest = sha(bytes), filename = sourceId + '-' + digest + '.docx', target = path.join(out, filename);
  if (existsSync(target) && sha(readFileSync(target)) !== digest) fail('immutable prepared path holds different bytes: ' + filename);
  if (!existsSync(target)) writeFileSync(target, bytes, { flag: 'wx' });
  const proposalTemplateIds = PAIRING[item.family + '|' + item.variant];
  return {
    id: sourceId.toLowerCase(), kind: 'moa', name: item.family + ' · ' + item.variant, family: item.family, variant: item.variant, sector: item.sector,
    sourceName: path.basename(item.file), sourceId, sourceHash: digest, file: 'resources/private/' + filename, text,
    placeholders: [...new Set(text.match(/\[[^\[\]\n]{1,80}\]/g) || [])].sort(), warnings: [], annualOnly: false, active: true, proposalTemplateIds,
    description: `Memorandum of Agreement for ${item.family} (${item.variant}). Pairs with the matching proposal.`,
  };
});
const temporary = path.join(out, 'moa-catalog.json.tmp');
writeFileSync(temporary, JSON.stringify(catalog, null, 2) + '\n');
renameSync(temporary, path.join(out, 'moa-catalog.json'));
for (const t of catalog) console.log(`${t.id}  ${t.sourceId}  ${t.name}  ->  ${t.proposalTemplateIds.join(',')}   [${t.sourceName}]`);
