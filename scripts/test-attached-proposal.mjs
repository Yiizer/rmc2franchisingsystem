// Attach proposal replaces Customize (PO 2026-12-10). Staff use the template as is or attach a finished PDF; customizing is gone.
// Run against the isolated QA server on 5190 started with RMC2_DATA_DIR=test-results/attached-proposal/qa-data RMC2_SEED_DEMO=1 RMC2_STAFF_IMPORT=on and
// RMC2_PROPOSAL_EMAIL unset (off), its output written to a file named by RMC2_SERVER_LOG. Fixtures are [TEST] records only; every PDF is generated here with pdf-lib (never a real proposal).
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import http from 'node:http';
import { execFile } from 'node:child_process';
import path from 'node:path';
import zlib from 'node:zlib';
import { DatabaseSync } from 'node:sqlite';
import ExcelJS from 'exceljs';
import PizZip from 'pizzip';
import { PDFArray, PDFDocument, PDFName, PDFRawStream, PDFRef, PDFString, StandardFonts, beginText, drawObject, endText, moveText, popGraphicsState, pushGraphicsState, setFontAndSize, showText } from 'pdf-lib';
const base=process.env.RMC2_TEST_URL||'http://127.0.0.1:5190';
if(!/^http:\/\/(127\.0\.0\.1|localhost):(5190|5194|5195)$/.test(base))throw new Error('Use an isolated localhost QA instance on port 5190, 5194 or 5195.');
const data=path.resolve(process.env.RMC2_DATA_DIR||'test-results/attached-proposal/qa-data');
if(data===path.resolve('.data'))throw new Error('Never run this against the working .data directory.');
// Optional: RMC2_SERVER_LOG (the QA server's output file) lets the bypass checks read the worker's reason codes (codes only, no
// content); RMC2_SERVER_PID lets them sample the server's memory. Without them those parts are skipped and the run says so.
const serverLog=process.env.RMC2_SERVER_LOG&&existsSync(process.env.RMC2_SERVER_LOG)?process.env.RMC2_SERVER_LOG:'';
const serverPid=/^\d+$/.test(process.env.RMC2_SERVER_PID||'')?process.env.RMC2_SERVER_PID:'';
const skipped=new Set();
const logCount=code=>serverLog?readFileSync(serverLog,'utf8').split('\n').filter(line=>line.includes('[attached-proposal] '+code)).length:(skipped.add('reason codes (set RMC2_SERVER_LOG)'),0);
/** The server's resident memory in MB, or 0 when RMC2_SERVER_PID is not set. */
const serverRss=()=>serverPid?new Promise(resolve=>execFile('ps',['-o','rss=','-p',serverPid],(error,out)=>resolve(error?0:Math.round(Number(out.trim())/1024)))):Promise.resolve(0);
const sessions={},checks=[],tabs={};
const ok=(name,test=true)=>{assert.ok(test,name);checks.push(name);process.stdout.write('PASS '+name+'\n');};
async function call(user,route,body,expected=200){const response=await fetch(base+'/api/operations/'+route,{method:body===undefined?'GET':'POST',headers:{...(sessions[user]?{Cookie:sessions[user]}:{}),...(body instanceof FormData||body===undefined?{}:{'Content-Type':'application/json'})},body:body===undefined?undefined:body instanceof FormData?body:JSON.stringify(body)});if(route==='login'&&response.ok)sessions[user]=response.headers.get('set-cookie').split(';')[0];const value=(response.headers.get('content-type')||'').includes('json')?await response.json():Buffer.from(await response.arrayBuffer());assert.equal(response.status,expected,route+': '+(Buffer.isBuffer(value)?'(bytes)':JSON.stringify(value).slice(0,400)));return value;}
const act=async(user,record,name,extra={},expected=200)=>(await call(user,'inquiries/'+record.id+'/'+name,{revision:record.revision,...extra},expected)).inquiry;
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
let db;
const row=id=>JSON.parse(db.prepare('SELECT data FROM inquiries WHERE id=?').get(id).data);
const edit=(id,change)=>{const rec=row(id);change(rec);rec.revision++;db.prepare('UPDATE inquiries SET revision=?,data=? WHERE id=?').run(rec.revision,JSON.stringify(rec),id);return rec;};
const stored=key=>existsSync(path.join(data,...key.split('/')));
const CANNOT_OPEN="This PDF can't be opened. Save it again as a normal PDF.";
const NO_CUSTOMIZE='Customizing is no longer available. Use the template as is or attach a PDF.';
const MAX=15*1024*1024;

// ---- Generated PDF fixtures (pdf-lib) ----
async function textPdf(label,pages=2){const doc=await PDFDocument.create(),font=await doc.embedFont(StandardFonts.Helvetica);for(let i=0;i<pages;i++)doc.addPage().drawText('[TEST] Attached proposal '+label+' page '+(i+1),{x:50,y:700,size:14,font});return Buffer.from(await doc.save());}
async function encryptedPdf(){const doc=await PDFDocument.create();doc.addPage().drawText('[TEST] locked');doc.context.trailerInfo.Encrypt=doc.context.register(doc.context.obj({Filter:'Standard',V:1,R:2,P:-4}));return Buffer.from(await doc.save({useObjectStreams:false}));}
function png(){const chunk=(type,body)=>{const length=Buffer.alloc(4);length.writeUInt32BE(body.length);const typed=Buffer.concat([Buffer.from(type),body]),crc=Buffer.alloc(4);crc.writeUInt32BE(zlib.crc32(typed));return Buffer.concat([length,typed,crc]);};
  const width=16,height=16,raw=Buffer.alloc((width*3+1)*height,0x90);for(let y=0;y<height;y++)raw[y*(width*3+1)]=0;const header=Buffer.alloc(13);header.writeUInt32BE(width,0);header.writeUInt32BE(height,4);header[8]=8;header[9]=2;
  return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',header),chunk('IDAT',zlib.deflateSync(raw)),chunk('IEND',Buffer.alloc(0))]);}
async function scannedPdf(){const doc=await PDFDocument.create(),image=await doc.embedPng(png());for(let i=0;i<2;i++)doc.addPage([595,842]).drawImage(image,{x:0,y:0,width:595,height:842});return Buffer.from(await doc.save());}
function renamedDocx(){const zip=new PizZip();zip.file('[Content_Types].xml','<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>');zip.file('word/document.xml','<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>[TEST]</w:t></w:r></w:p></w:body></w:document>');return zip.generate({type:'nodebuffer'});}
const oversized=()=>{const bytes=Buffer.alloc(MAX+1,0x20);bytes.write('%PDF-1.7\n',0,'latin1');return bytes;};

for(const id of ['cryssa','emerson','zeo','soa','admin'])await call(id,'login',{email:id+'@rmc2.local',password:'Rmc2Local!2026'});
db=new DatabaseSync(path.join(data,'rmc2.sqlite'));db.exec('PRAGMA busy_timeout=5000');
const sample=await call('cryssa','sample-form');
const templates=(await call('cryssa','bootstrap')).templates;
/** A [TEST] inquiry being prepared by cryssa on template d024, linked to the SOA unless ownerId is null. */
async function prepared(label,ownerId='soa',fields={}){
  const book=new ExcelJS.Workbook();await book.xlsx.load(sample);const company='[TEST] Attached '+label+' '+randomUUID();
  for(const cell of ['B10','D14','B21'])book.worksheets[0].getCell(cell).value=company;
  const form=new FormData();form.append('file',new File([await book.xlsx.writeBuffer()],'attached-form.xlsx'));form.append('sender',label.replace(/\W+/g,'-')+'.agent@example.com');if(ownerId)form.append('ownerId',ownerId);
  const record=(await call('cryssa','intake',form,201)).inquiry;
  await call('cryssa','inquiries/'+record.id+'/activity',{tab:tabs.cryssa??=randomUUID(),action:'start'});
  return (await call('cryssa','inquiries/'+record.id+'/save',{revision:record.revision,fields:{...record.fields,employeeAges:'25–58',dependents:'0',payment:'Annual',...fields},templateId:'d024',notes:'',email:record.email,emailOverrides:[]})).inquiry;
}
function attachForm(record,bytes,name='[TEST] proposal.pdf'){const form=new FormData();form.append('revision',String(record.revision));form.append('file',new File([bytes],name,{type:'application/pdf'}));return form;}
const attach=async(user,record,bytes,name,expected=200)=>{const value=await call(user,'inquiries/'+record.id+'/attach-proposal',attachForm(record,bytes,name),expected);return expected===200?value.inquiry:value;};
const ownerPdf=async id=>{const response=await fetch(base+'/api/operations/my-clients/'+id+'/proposal?download=1',{headers:{Cookie:sessions.soa}});return {status:response.status,type:response.headers.get('content-type')||'',disposition:response.headers.get('content-disposition')||'',bytes:Buffer.from(await response.arrayBuffer())};};
const staffPdf=async(id,version)=>call('cryssa','file/'+id+'/pdf'+(version?'?version='+version:''));

// Watchdog mode: against a QA server started with RMC2_TEST_NO_DECODE_CAP=1 (the worker's decode cap is off), run only the memory
// watchdog check and stop. Set RMC2_TEST_NO_DECODE_CAP=1 here too; RMC2_SERVER_LOG and RMC2_SERVER_PID make it check the reason and
// the server's peak memory.
if(process.env.RMC2_TEST_NO_DECODE_CAP==='1'){
  // Four 1000 MB content bombs at once (2 inspect, 2 wait): each is stopped by the watchdog, a waiting one starts only after the
  // killed workers have exited, and the server's memory stays within about 1 GB of where it started.
  const record=await prepared('watchdog'),pdf=await bombPdf('content',1000),memoryCodes=logCount('attach-text-memory'),before=await serverRss();
  let peak=before,sampling=!!serverPid;const sampler=(async()=>{while(sampling){peak=Math.max(peak,await serverRss());await new Promise(resolve=>setTimeout(resolve,10));}})();
  const started=Date.now(),attaching=Promise.all(Array.from({length:4},async()=>{const response=await fetch(base+'/api/operations/inquiries/'+record.id+'/attach-proposal',{method:'POST',headers:{Cookie:sessions.cryssa},body:attachForm(record,pdf,'[TEST] watchdog.pdf')});return {status:response.status,body:await response.json()};}));
  await new Promise(resolve=>setTimeout(resolve,20));const meanwhile=await call('emerson','bootstrap'),answeredAt=Date.now();
  const results=await attaching,took=Date.now()-started;sampling=false;await sampler;
  const attached=results.filter(result=>result.status===200),stale=results.filter(result=>result.status===409);
  ok(`With the decode cap off, the memory watchdog stops 4 concurrent 1000 MB content bombs in ${took} ms${serverPid?`, server RSS ${before} → peak ${peak} MB`:''}${serverLog?`, ${logCount('attach-text-memory')-memoryCodes} × attach-text-memory`:''}`,
    attached.length===1&&stale.length===3&&attached[0].body.inquiry.generated.attached.text==='none'&&took<30000&&(!serverLog||logCount('attach-text-memory')===memoryCodes+4)&&(!serverPid||peak<before+1024));
  ok('The server kept answering while the watchdog ran ('+(answeredAt-started)+' ms)',Array.isArray(meanwhile.templates)&&answeredAt-started<5000);
  if(serverLog)ok('The test switch is logged once',logCount('attach-test-no-decode-cap')===1);
  if(!serverLog||!serverPid)process.stdout.write('SKIPPED '+[!serverLog&&'reason codes (set RMC2_SERVER_LOG)',!serverPid&&'server memory (set RMC2_SERVER_PID)'].filter(Boolean).join('; ')+'\n');
  process.stdout.write(`\n${checks.length} checks passed (watchdog mode).\n`);process.exit(0);
}

// 1. Attach a PDF, submit, approve, release: the owner downloads the exact bytes.
{
  let record=await prepared('release');const pdf=await textPdf('release '+randomUUID());
  record=await attach('cryssa',record,pdf,'[TEST] Final "proposal"/../v2.pdf');
  const generated=record.generated;
  ok('Attaching stores the PDF as the prepared proposal',!!generated&&generated.docx===''&&generated.templateId==='d024'&&generated.pageCount===2&&generated.renderer==='attached'&&generated.attached?.sha256===sha(pdf)&&generated.attached.size===pdf.length&&generated.attached.text==='yes');
  ok('The stored file name is sanitized',/^[A-Za-z0-9 ._-]+\.pdf$/.test(generated.attached.filename)&&!generated.attached.filename.includes('/')&&!generated.filename.includes('/')&&!generated.filename.includes('"'));
  ok('The stored key is a fresh generated/ key, not the file name',/^generated\/[0-9a-f-]{36}\.pdf$/.test(generated.pdf)&&stored(generated.pdf));
  ok('Attaching is audited',record.history.some(entry=>/Attached proposal PDF/.test(entry.action)));
  ok('Staff open the attached PDF unchanged',sha(await staffPdf(record.id))===sha(pdf));
  await call('cryssa','file/'+record.id+'/docx',undefined,404);ok('An attached proposal has no Word file');
  record=await act('cryssa',record,'submit');
  ok('An attached proposal submits for approval',record.status==='Awaiting approval'&&record.submissions[0].generated.attached?.sha256===sha(pdf));
  ok('The owner cannot download it before release',(await ownerPdf(record.id)).status===404);
  // 2. Approver sees Attached proposal.
  const emerson=await call('emerson','bootstrap');
  ok('Approver sees Attached proposal in the notice',emerson.notifications.some(n=>n.inquiryId===record.id&&n.title==='Attached proposal awaiting approval'));
  ok('Approver sees Attached proposal in the version warnings',record.submissions[0].warnings.some(w=>w.startsWith('Attached proposal')));
  record=await act('emerson',record,'decision',{version:1,action:'approve',note:'',flags:[]});
  ok('Approving releases the attached proposal in the portal',record.status==='Sent'&&record.submissions[0].delivery?.mode==='in-app');
  const owner=await ownerPdf(record.id);
  ok('The owner downloads the exact attached bytes (sha256 equal)',owner.status===200&&sha(owner.bytes)===sha(pdf));
  ok('The download is a PDF attachment with a safe file name',owner.type.includes('application/pdf')&&/^attachment; filename="[A-Za-z0-9_. -]+"$/.test(owner.disposition));
}

// 3-6. Refused files leave the inquiry unchanged.
{
  const record=await prepared('refused');
  const refusals=[['Renamed .docx → 400',renamedDocx(),'[TEST] proposal.pdf'],['0 bytes → 400',Buffer.alloc(0),'[TEST] empty.pdf'],['15 MB + 1 byte → 400',oversized(),'[TEST] large.pdf'],['Encrypted PDF → 400',await encryptedPdf(),'[TEST] locked.pdf']];
  for(const [name,bytes,file] of refusals){
    const refused=await attach('cryssa',record,bytes,file,400);
    const after=row(record.id);
    ok(name,!!refused.error&&after.revision===record.revision&&!after.generated);
    if(name.startsWith('Encrypted'))ok('Encrypted PDFs get the save-again copy',refused.error===CANNOT_OPEN);
  }
  const broken=Buffer.concat([Buffer.from('%PDF-1.7\n'),Buffer.from('[TEST] not really a pdf '.repeat(40))]);
  ok('A broken PDF gets the save-again copy',(await attach('cryssa',record,broken,'[TEST] broken.pdf',400)).error===CANNOT_OPEN);
  await attach('cryssa',{...record,revision:record.revision-1},await textPdf('stale'),'[TEST] stale.pdf',409);ok('A stale revision cannot attach');
  await attach('admin',record,await textPdf('admin'),'[TEST] admin.pdf',403);ok('The IT Admin cannot attach');
  await attach('zeo',record,await textPdf('not handling'),'[TEST] zeo.pdf',423);ok('Only the person handling the inquiry can attach');
  ok('No refused attach stored a file',!row(record.id).generated);
}

// 7. Scanned PDF (no text) is accepted with text:'none'.
{
  let record=await prepared('scanned');const pdf=await scannedPdf();
  record=await attach('cryssa',record,pdf,'[TEST] scanned.pdf');
  ok("Scanned PDF (no text) is accepted with text:'none'",record.generated.attached.text==='none'&&record.generated.pageCount===2);
  ok('The scanned PDF text is never stored',!JSON.stringify(row(record.id)).includes('"text":"[TEST]'));
  record=await act('cryssa',record,'submit');
  ok('The approver is told the AI check did not run',record.submissions[0].warnings.includes('AI check did not run: no readable text'));
}

// Inquiry fields stay required for attached proposals.
{
  let record=await prepared('fields',undefined,{employeeAges:''});
  record=await attach('cryssa',record,await textPdf('fields'),'[TEST] fields.pdf');
  const refused=await call('cryssa','inquiries/'+record.id+'/submit',{revision:record.revision},400);
  ok('Inquiry fields stay required for attached proposals',/^Resolve these before submission: .*Employee age range/.test(refused.error)&&row(record.id).status!=='Awaiting approval');
}

// 8. New Customize → 410 with the copy.
{
  const record=await prepared('customize');
  const refused=await call('cryssa','inquiries/'+record.id+'/customize',{revision:record.revision,templateId:'d024'},410);
  ok('New Customize → 410 with the copy',refused.error===NO_CUSTOMIZE&&!row(record.id).customization&&row(record.id).revision===record.revision);
  await call('cryssa','custom-document',{inquiryId:record.id,templateId:'d024',fields:record.fields,edits:{}},409);
  ok('A standard inquiry still cannot open the custom editor');
}

// 9-10. Existing customized drafts: submitted and approved unchanged, sections locked, still downloadable once released.
{
  let record=await prepared('customized');
  const template=templates.find(item=>item.id==='d024');
  const at=new Date().toISOString();
  record=edit(record.id,rec=>{rec.customization={id:randomUUID(),templateId:'d024',sourceHash:template.sourceHash,edits:{},createdAt:at,createdBy:'cryssa',updatedAt:at,updatedBy:'cryssa'};});
  const model=await call('cryssa','custom-document',{inquiryId:record.id,templateId:'d024',fields:record.fields,edits:{}});
  const block=model.blocks.find(item=>item.original.trim().length>20);assert.ok(block,'a customizable block');
  const editOf={text:block.original+' [TEST] earlier edit'};
  record=edit(record.id,rec=>{rec.customization.edits={[block.id]:editOf};});
  const payload=(r,edits)=>({revision:r.revision,fields:r.fields,templateId:r.templateId,customization:{id:r.customization.id,edits},notes:r.notes,email:r.email,emailOverrides:r.emailOverrides});
  const changed=await call('cryssa','inquiries/'+record.id+'/save',payload(record,{[block.id]:{text:block.original+' [TEST] new edit'}}),410);
  ok('Customized sections can no longer be edited (save → 410)',changed.error===NO_CUSTOMIZE&&row(record.id).revision===record.revision);
  await call('cryssa','inquiries/'+record.id+'/save',payload(record,{}),410);ok('Customized sections cannot be cleared one by one either');
  await call('cryssa','custom-document',{inquiryId:record.id,templateId:'d024',fields:record.fields,edits:{[block.id]:{text:'[TEST] other'}}},410);
  await call('cryssa','proposal-preview',{templateId:'d024',fields:record.fields,inquiryId:record.id,customEdits:{[block.id]:{text:'[TEST] other'}}},410);
  ok('The custom editor and preview refuse edits that differ from the saved copy');
  ok('The saved copy still opens for viewing',(await call('cryssa','custom-document',{inquiryId:record.id,templateId:'d024',fields:record.fields,edits:{[block.id]:editOf}})).blocks.length>0);
  record=(await call('cryssa','inquiries/'+record.id+'/save',{...payload(record,{[block.id]:editOf}),notes:'[TEST] notes still save'})).inquiry;
  ok('Other details of a customized draft still save',record.notes==='[TEST] notes still save'&&record.customization.edits[block.id].text===editOf.text);
  record=await act('cryssa',record,'generate');
  ok('An existing customized draft still generates',!!record.generated.customization);
  record=await act('cryssa',record,'submit');
  ok('An existing customized draft can be submitted',record.status==='Awaiting approval');
  await act('emerson',record,'decision',{version:1,action:'approve',note:'',flags:[]},400);
  record=await act('emerson',record,'decision',{version:1,action:'approve',note:'Reviewed [TEST]',flags:[],customizationReviewed:true});
  ok('An existing customized draft can be approved',record.status==='Sent');
  const owner=await ownerPdf(record.id);
  ok('Released customized proposals still download',owner.status===200&&sha(owner.bytes)===sha(await staffPdf(record.id,1)));
}

// 11. Remove attachment, then generate from template works.
{
  let record=await prepared('remove');const pdf=await textPdf('remove');
  record=await attach('cryssa',record,pdf,'[TEST] remove.pdf');const key=record.generated.pdf;
  await act('cryssa',record,'generate',{},409);ok('The template path waits until the attachment is removed');
  record=await act('cryssa',record,'remove-attachment');
  ok('Removing the attachment clears the prepared proposal',!record.generated&&record.history.some(entry=>/Removed the attached proposal/.test(entry.action)));
  ok('An unreferenced attached file is deleted',!stored(key));
  await act('cryssa',record,'remove-attachment',{},409);ok('Nothing to remove twice');
  record=await act('cryssa',record,'generate');
  ok('Remove attachment, then generate from template works',!!record.generated&&!!record.generated.docx&&!record.generated.attached);
  record=await act('cryssa',record,'submit');ok('...and the template proposal submits',record.status==='Awaiting approval');
}

// Replacing an attachment before submission removes the earlier unreferenced file.
{
  let record=await prepared('replace');
  record=await attach('cryssa',record,await textPdf('first'),'[TEST] first.pdf');const first=record.generated.pdf;
  record=await attach('cryssa',record,await textPdf('second'),'[TEST] second.pdf');
  ok('Replacing an attachment uses a fresh key and drops the unreferenced one',record.generated.pdf!==first&&!stored(first)&&stored(record.generated.pdf));
}

// 12. Supervisor edit of an attached proposal follows the same rules.
{
  let record=await prepared('supervisor');const original=await textPdf('original '+randomUUID()),replacement=await textPdf('replacement '+randomUUID(),3);
  record=await attach('cryssa',record,original,'[TEST] original.pdf');record=await act('cryssa',record,'submit');const v1=record.submissions[0].generated.pdf;
  record=await act('zeo',record,'begin-review-edit',{version:1});
  ok('A supervisor opens an attached proposal for editing',record.status==='Supervisor editing'&&!!record.generated.attached&&!record.customization);
  await attach('cryssa',record,replacement,'[TEST] replacement.pdf',409);ok('The preparer cannot replace it during supervisor editing');
  await call('zeo','inquiries/'+record.id+'/activity',{tab:tabs.zeo??=randomUUID(),action:'start'});
  record=await act('zeo',record,'remove-attachment');
  ok('The supervisor may remove the attachment; the submitted version keeps its file',!record.generated&&stored(v1)&&sha(await staffPdf(record.id,1))===sha(original));
  record=await attach('zeo',record,replacement,'[TEST] replacement.pdf');
  ok('The supervisor may attach a replacement',record.generated.attached.sha256===sha(replacement)&&record.generated.pageCount===3);
  record=await act('zeo',record,'submit');
  ok('The reviewed attached version is submitted as v2',record.submissions.length===2&&record.submissions[0].supersededBy===2&&record.submissions[1].supervisorRevision?.by==='zeo'&&record.submissions[1].generated.attached.sha256===sha(replacement));
  record=await act('emerson',record,'decision',{version:2,action:'approve',note:'',flags:[]});
  const owner=await ownerPdf(record.id);
  ok('Supervisor edit of an attached proposal: the owner gets the reviewed PDF',record.status==='Sent'&&owner.status===200&&sha(owner.bytes)===sha(replacement));
  ok('Version 1 keeps its original bytes',sha(await staffPdf(record.id,1))===sha(original));
}

// ---- Fix round 1: strict loading, bounded inspection, file names, request length, changed details ----
/** Deflates `mb` MB of spaces between head and tail without holding the inflated bytes: a small decompression bomb. */
function bomb(head,mb,tail){const deflate=zlib.createDeflate({level:9}),out=[],chunk=Buffer.alloc(1<<20,' ');deflate.on('data',c=>out.push(c));
  return new Promise((resolve,reject)=>{deflate.on('error',reject);deflate.on('end',()=>resolve(Buffer.concat(out)));deflate.write(head);let i=0;const more=()=>{while(i<mb){i++;if(!deflate.write(chunk)){deflate.once('drain',more);return;}}deflate.end(tail);};more();});}
/** A one-page PDF whose page content inflates to `mb` MB (the text check must give up), or whose object stream does (loading must);
 * 'heavy' is four pages of `mb` MB each, under the caps, so the worker really inflates and parses them. */
async function bombPdf(kind,mb){
  const doc=await PDFDocument.create(),page=doc.addPage();page.drawText('[TEST] bomb',{x:50,y:700,size:14,font:await doc.embedFont(StandardFonts.Helvetica)});
  if(kind==='content'){const data=await bomb('',mb,'');page.node.set(PDFName.of('Contents'),doc.context.register(PDFRawStream.of(doc.context.obj({Filter:'FlateDecode',Length:data.length}),data)));}
  else if(kind==='heavy'){const data=await bomb('',mb,'');for(let i=0;i<4;i++){const next=i?doc.addPage():page;next.node.set(PDFName.of('Contents'),doc.context.register(PDFRawStream.of(doc.context.obj({Filter:'FlateDecode',Length:data.length}),data)));}}
  else{const data=await bomb('900 0 ',mb,'<< >>');doc.context.register(PDFRawStream.of(doc.context.obj({Type:'ObjStm',N:1,First:6,Filter:'FlateDecode',Length:data.length}),data));}
  return Buffer.from(await doc.save({useObjectStreams:false}));
}
/** Posts the attach form chunked, with no Content-Length. */
async function chunkedAttach(record,form){
  const request=new Request('http://x/',{method:'POST',body:form}),bytes=Buffer.from(await request.arrayBuffer()),url=new URL(base+'/api/operations/inquiries/'+record.id+'/attach-proposal');
  return await new Promise((resolve,reject)=>{const sent=http.request({host:url.hostname,port:url.port,path:url.pathname,method:'POST',headers:{Cookie:sessions.cryssa,'Content-Type':request.headers.get('content-type'),'Transfer-Encoding':'chunked'}},response=>{const parts=[];response.on('data',c=>parts.push(c));response.on('end',()=>resolve({status:response.statusCode,body:JSON.parse(Buffer.concat(parts).toString('utf8')||'{}')}));});
    sent.on('error',reject);for(let at=0;at<bytes.length;at+=16384)sent.write(bytes.subarray(at,at+16384));sent.end();});
}
{
  const record=await prepared('strict');const full=await textPdf('truncated',3);
  const truncated=await attach('cryssa',record,full.subarray(0,Math.floor(full.length*0.6)),'[TEST] truncated.pdf',400);
  ok('A PDF truncated to 60% is refused with the save-again copy',truncated.error===CANNOT_OPEN&&!row(record.id).generated&&row(record.id).revision===record.revision);
  const unsized=await chunkedAttach(record,attachForm(record,await textPdf('unsized')));
  ok('An attach without a Content-Length (not an upload reference) is refused with 411',unsized.status===411&&!!unsized.body.error&&!row(record.id).generated);
  const accented=await attach('cryssa',record,await textPdf('accents'),'[TEST] Café Propuesta Niño.pdf');
  ok('Accented file names are transliterated, not replaced',accented.generated.attached.filename==='TEST_ Cafe Propuesta Nino.pdf'&&accented.generated.filename==='TEST_ Cafe Propuesta Nino');
}
{
  let record=await prepared('details');
  record=await attach('cryssa',record,await textPdf('details'),'[TEST] details.pdf');
  record=(await call('cryssa','inquiries/'+record.id+'/save',{revision:record.revision,fields:{...record.fields,contactPosition:'[TEST] changed after attaching'},templateId:record.templateId,notes:record.notes,email:record.email,emailOverrides:record.emailOverrides})).inquiry;
  record=await act('cryssa',record,'submit');
  ok('Details changed after attaching are flagged to the approver',record.submissions[0].warnings.includes('Details changed after the PDF was attached: check the PDF matches them'));
  let same=await prepared('details unchanged');same=await attach('cryssa',same,await textPdf('unchanged'),'[TEST] unchanged.pdf');same=await act('cryssa',same,'submit');
  ok('Unchanged details are not flagged',!same.submissions[0].warnings.some(w=>w.startsWith('Details changed')));
}
{
  for(const [kind,expected,MB] of [['content',200,400],['objstm',400,400],['heavy',200,60]]){
    const record=await prepared('bomb '+kind),pdf=await bombPdf(kind,MB);
    const started=Date.now();let answeredAt=0;
    const attaching=attach('cryssa',record,pdf,'[TEST] bomb.pdf',expected).then(value=>({value,at:Date.now()}));
    await new Promise(resolve=>setTimeout(resolve,150));
    const meanwhile=await call('emerson','bootstrap');answeredAt=Date.now();
    const {value,at}=await attaching;
    const label={content:`A ${pdf.length}-byte PDF whose page inflates to ${MB} MB attaches with text 'none'`,objstm:`A ${pdf.length}-byte PDF whose object stream inflates to ${MB} MB is refused`,heavy:`A ${pdf.length}-byte PDF of four ${MB} MB pages (under the caps) attaches`}[kind];
    ok(label+' within the timeout ('+(at-started)+' ms)',at-started<25000&&(kind==='objstm'?value.error===CANNOT_OPEN:['none','yes'].includes(value.generated.attached.text)));
    ok('The server kept answering during the '+kind+' PDF ('+(answeredAt-started)+' ms)',Array.isArray(meanwhile.templates)&&answeredAt-started<5000);
    if(kind==='heavy')ok(`Another request was answered while the worker was still inspecting (${answeredAt-started} ms < ${at-started} ms)`,answeredAt<at);
  }
}

// ---- Fix round 2: pdf.js reads only what the size check measured ----
/** (a) A page /Contents Flate bomb that claims /Subtype /Image: pdf.js reads page content whatever its Subtype says. */
async function imageContentPdf(mb){
  const doc=await PDFDocument.create(),page=doc.addPage();page.drawText('[TEST] image content',{x:50,y:700,size:14,font:await doc.embedFont(StandardFonts.Helvetica)});
  const data=await bomb('',mb,'');page.node.set(PDFName.of('Contents'),doc.context.register(PDFRawStream.of(doc.context.obj({Type:'XObject',Subtype:'Image',Width:1,Height:1,ColorSpace:'DeviceGray',BitsPerComponent:8,Filter:'FlateDecode',Length:data.length}),data)));
  return Buffer.from(await doc.save({useObjectStreams:false}));
}
/** (b) Duplicate object numbers: a bomb defines the page content's object number first, the real (text) stream defines it again
 * later, and the cross-reference table points at the bomb. pdf-lib keeps the last definition; pdf.js on these bytes would read the bomb. */
async function duplicatePdf(mb){
  const doc=await PDFDocument.create();doc.addPage().drawText('[TEST] measured copy',{x:50,y:700,size:14,font:await doc.embedFont(StandardFonts.Helvetica)});
  const bytes=Buffer.from(await doc.save({useObjectStreams:false}));
  const contents=(await PDFDocument.load(bytes)).getPage(0).node.get(PDFName.of('Contents')),number=(contents instanceof PDFArray?contents.get(0):contents).objectNumber;
  const data=await bomb('',mb,''),first=bytes.indexOf('\n1 0 obj')+1;
  const object=Buffer.concat([Buffer.from(`${number} 0 obj\n<< /Length ${data.length} /Filter /FlateDecode >>\nstream\n`,'latin1'),data,Buffer.from('\nendstream\nendobj\n','latin1')]),shift=object.length;
  const out=Buffer.concat([bytes.subarray(0,first),object,bytes.subarray(first)]);
  const xref=out.lastIndexOf('\nxref\n')+6,size=Number(/^0 (\d+)\n/.exec(out.subarray(xref,xref+20).toString('latin1'))[1]),entries=out.indexOf('\n',xref)+1;
  for(let n=0;n<size;n++){const at=entries+n*20;if(out[at+17]!==0x6e)continue;out.write(String(n===number?first:Number(out.subarray(at,at+10).toString('latin1'))+shift).padStart(10,'0'),at,'latin1');}
  const sx=out.lastIndexOf('startxref\n')+10,end=out.indexOf('\n',sx);
  return Buffer.concat([out.subarray(0,sx),Buffer.from(String(Number(out.subarray(sx,end).toString('latin1'))+shift),'latin1'),out.subarray(end)]);
}
{
  for(const [kind,make] of [['image-content',imageContentPdf],['duplicate',duplicatePdf]]){
    const record=await prepared('bypass '+kind),pdf=await make(400),tooLarge=logCount('attach-text-too-large');
    const started=Date.now();
    const attaching=attach('cryssa',record,pdf,'[TEST] bypass.pdf').then(value=>({value,at:Date.now()}));
    await new Promise(resolve=>setTimeout(resolve,20));
    const meanwhile=await call('emerson','bootstrap'),answeredAt=Date.now();
    const {value,at}=await attaching;
    ok('The server kept answering during the '+kind+' bypass PDF ('+(answeredAt-started)+' ms)',Array.isArray(meanwhile.templates)&&answeredAt-started<5000);
    if(kind==='image-content')ok(`A page-content bomb marked /Subtype /Image is measured: text 'none'${serverLog?', reason too-large':''}, ${at-started} ms`,value.generated.attached.text==='none'&&(!serverLog||logCount('attach-text-too-large')===tooLarge+1)&&at-started<5000);
    // The bomb holds only spaces; 'yes' shows pdf.js read the measured (last, text) definition, never the bomb the xref points at.
    else ok(`With duplicate object numbers pdf.js reads only the measured copy: text 'yes', no bomb decoded, ${at-started} ms`,value.generated.attached.text==='yes'&&(!serverLog||logCount('attach-text-too-large')===tooLarge)&&at-started<5000);
    ok('The stored '+kind+' file is the original bytes',sha(await staffPdf(value.id))===sha(pdf));
  }
}

// At most 2 inspections run and 8 wait; further attaches are turned away with 503 (the route shows its generic 5xx copy). One person handles an inquiry at a time, so the
// 13 concurrent attaches go to one inquiry: the first to commit wins, the other inspected ones meet the revision check (409).
{
  const pdf=await bombPdf('heavy',60),record=await prepared('queue');
  const results=await Promise.all(Array.from({length:13},async()=>{const response=await fetch(base+'/api/operations/inquiries/'+record.id+'/attach-proposal',{method:'POST',headers:{Cookie:sessions.cryssa},body:attachForm(record,pdf,'[TEST] queue.pdf')});return {status:response.status,body:await response.json()};}));
  const count=status=>results.filter(result=>result.status===status).length;
  ok(`A full inspection queue answers 503 (${count(503)} turned away, ${count(200)} attached, ${count(409)} stale of 13)`,count(503)>=1&&count(200)===1&&count(503)+count(200)+count(409)===13&&results.filter(result=>result.status===503).every(result=>/^We could not complete this request/.test(result.body.error)));
}

// ---- Fix round 3: pdf.js only sees measured or emptied streams ----
// A real 8x8 JPEG (generated for this test, no content): text PDFs with photos must still give 'yes'.
const JPEG=Buffer.from('/9j/4AAQSkZJRgABAQAASABIAAD/4QBMRXhpZgAATU0AKgAAAAgAAYdpAAQAAAABAAAAGgAAAAAAA6ABAAMAAAABAAEAAKACAAQAAAABAAAACKADAAQAAAABAAAACAAAAAD/7QA4UGhvdG9zaG9wIDMuMAA4QklNBAQAAAAAAAA4QklNBCUAAAAAABDUHYzZjwCyBOmACZjs+EJ+/8AAEQgACAAIAwEiAAIRAQMRAf/EAB8AAAEFAQEBAQEBAAAAAAAAAAABAgMEBQYHCAkKC//EALUQAAIBAwMCBAMFBQQEAAABfQECAwAEEQUSITFBBhNRYQcicRQygZGhCCNCscEVUtHwJDNicoIJChYXGBkaJSYnKCkqNDU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6g4SFhoeIiYqSk5SVlpeYmZqio6Slpqeoqaqys7S1tre4ubrCw8TFxsfIycrS09TV1tfY2drh4uPk5ebn6Onq8fLz9PX29/j5+v/EAB8BAAMBAQEBAQEBAQEAAAAAAAABAgMEBQYHCAkKC//EALURAAIBAgQEAwQHBQQEAAECdwABAgMRBAUhMQYSQVEHYXETIjKBCBRCkaGxwQkjM1LwFWJy0QoWJDThJfEXGBkaJicoKSo1Njc4OTpDREVGR0hJSlNUVVZXWFlaY2RlZmdoaWpzdHV2d3h5eoKDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uLj5OXm5+jp6vLz9PX29/j5+v/bAEMABgYGBgYGCgYGCg4KCgoOEg4ODg4SFxISEhISFxwXFxcXFxccHBwcHBwcHCIiIiIiIicnJycnLCwsLCwsLCwsLP/bAEMBBwcHCwoLEwoKEy4fGh8uLi4uLi4uLi4uLi4uLi4uLi4uLi4uLi4uLi4uLi4uLi4uLi4uLi4uLi4uLi4uLi4uLv/dAAQAAf/aAAwDAQACEQMRAD8A1aKKKAP/2Q==','base64');
async function startedPdf(label){const doc=await PDFDocument.create(),page=doc.addPage();page.drawText('[TEST] '+label,{x:50,y:700,size:14,font:await doc.embedFont(StandardFonts.Helvetica)});return {doc,page};}
/** (c1) A Form XObject drawn with Do whose stream is [/FlateDecode /DCTDecode] with a bomb body: pdf.js would inflate it all. */
async function formChainPdf(mb){
  const {doc,page}=await startedPdf('form chain'),data=await bomb('',mb,'');
  page.node.setXObject(PDFName.of('Fx0'),doc.context.register(PDFRawStream.of(doc.context.obj({Type:'XObject',Subtype:'Form',BBox:[0,0,100,100],Filter:['FlateDecode','DCTDecode'],Length:data.length}),data)));
  page.pushOperators(pushGraphicsState(),drawObject('Fx0'),popGraphicsState());
  return Buffer.from(await doc.save({useObjectStreams:false}));
}
/** (c2) A TrueType font whose FontFile2 is a Flate bomb marked /Subtype /Image, used to show text. */
async function fontImagePdf(mb){
  const doc=await PDFDocument.create(),page=doc.addPage(),data=await bomb('',mb,'');
  const file=doc.context.register(PDFRawStream.of(doc.context.obj({Subtype:'Image',Filter:'FlateDecode',Length:data.length}),data));
  const descriptor=doc.context.register(doc.context.obj({Type:'FontDescriptor',FontName:'TestBomb',Flags:32,FontBBox:[0,0,1000,1000],ItalicAngle:0,Ascent:800,Descent:-200,CapHeight:700,StemV:80,FontFile2:file}));
  page.node.setFontDictionary(PDFName.of('F9'),doc.context.register(doc.context.obj({Type:'Font',Subtype:'TrueType',BaseFont:'TestBomb',FirstChar:32,LastChar:126,Widths:Array(95).fill(500),FontDescriptor:descriptor})));
  page.pushOperators(beginText(),setFontAndSize('F9',12),moveText(50,650),showText(PDFString.of('[TEST] font bomb')),endText());
  return Buffer.from(await doc.save({useObjectStreams:false}));
}
async function textWithPhotoPdf(){const {doc,page}=await startedPdf('text with a photo');page.drawImage(await doc.embedJpg(new Uint8Array(JPEG)),{x:50,y:400,width:80,height:80});return Buffer.from(await doc.save());}
{
  for(const [kind,make,expect] of [['form-chain',()=>formChainPdf(400),['yes','none']],['font-image',()=>fontImagePdf(400),['none']],['text-with-photo',textWithPhotoPdf,['yes']]]){
    const record=await prepared('measured '+kind),pdf=await make(),tooLarge=logCount('attach-text-too-large'),before=await serverRss();
    let peak=before,sampling=!!serverPid;
    const sampler=(async()=>{while(sampling){peak=Math.max(peak,await serverRss());await new Promise(resolve=>setTimeout(resolve,20));}})();
    const started=Date.now(),attaching=attach('cryssa',record,pdf,'[TEST] measured.pdf').then(value=>({value,at:Date.now()}));
    await new Promise(resolve=>setTimeout(resolve,20));
    const meanwhile=await call('emerson','bootstrap'),answeredAt=Date.now();
    const {value,at}=await attaching;sampling=false;await sampler;
    const text=value.generated.attached.text,memory=serverPid?`, server RSS ${before} → peak ${peak} MB`:'';
    if(!serverPid)skipped.add('server memory (set RMC2_SERVER_PID)');
    ok(`${kind}: text '${text}' in ${at-started} ms${memory}`,expect.includes(text)&&at-started<5000&&(!serverPid||peak-before<512)&&(kind!=='font-image'||!serverLog||logCount('attach-text-too-large')===tooLarge+1));
    ok('The server kept answering during the '+kind+' PDF ('+(answeredAt-started)+' ms)',Array.isArray(meanwhile.templates)&&answeredAt-started<5000);
    ok('The stored '+kind+' file is the original bytes',sha(await staffPdf(value.id))===sha(pdf));
  }
}

// ---- Fix round 4: structural checks ----
/** A Flate bomb written inline as the page's /Contents (a direct stream, not an indirect object). */
async function directContentPdf(mb){
  const {doc,page}=await startedPdf('direct content'),data=await bomb('',mb,'');
  page.node.set(PDFName.of('Contents'),PDFRawStream.of(doc.context.obj({Filter:'FlateDecode',Length:data.length}),data));
  return Buffer.from(await doc.save({useObjectStreams:false}));
}
/** A measured, unfiltered carrier stream whose bytes look like "7 0 obj … stream <bomb>"; with trigger, the page tree also has a
 * kid that does not resolve (9 5 R), which would send pdf.js into recovery, where it re-indexes the file and finds the fake. */
async function carrierPdf(mb,trigger,title){
  const {doc}=await startedPdf('carrier'),data=await bomb('',mb,'');
  if(title)doc.getInfoDict().set(PDFName.of('Title'),PDFString.of(title)); // a literal string, outside any stream
  doc.context.register(PDFRawStream.of(doc.context.obj({}),Buffer.concat([Buffer.from(`7 0 obj\n<< /Length ${data.length} /Filter /FlateDecode >>\nstream\n`,'latin1'),data,Buffer.from('\nendstream\nendobj\n','latin1')])));
  if(trigger)doc.catalog.Pages().Kids().push(PDFRef.of(9,5));
  return Buffer.from(await doc.save({useObjectStreams:false}));
}
{
  // carrier-only: the copy writes stream bodies as hex, so the fake object text is gone and pdf.js reads the page ('yes').
  // obj-in-title: an "N G obj" outside any stream body is still caught by the post-save count ('ambiguous').
  for(const [kind,make,reason,expect] of [['direct-content',()=>directContentPdf(400),'attach-text-undecodable','none'],['carrier-with-trigger',()=>carrierPdf(400,true),'attach-text-undecodable','none'],['carrier-only',()=>carrierPdf(400,false),'','yes'],['obj-in-title',()=>carrierPdf(1,false,'7 0 obj'),'attach-text-ambiguous','none']]){
    const record=await prepared('structure '+kind),pdf=await make(),codes=reason?logCount(reason):0,ambiguousCodes=logCount('attach-text-ambiguous');
    const started=Date.now(),attaching=call('cryssa','inquiries/'+record.id+'/attach-proposal',attachForm(record,pdf,'[TEST] structure.pdf'),undefined).catch(error=>({error}));
    await new Promise(resolve=>setTimeout(resolve,20));
    const meanwhile=await call('emerson','bootstrap'),answeredAt=Date.now();
    const value=await attaching,took=Date.now()-started;
    const text=value.inquiry?.generated?.attached?.text;
    ok(`${kind}: text '${text}'${serverLog&&reason?', reason '+reason:''} in ${took} ms`,text===expect&&took<5000&&(!serverLog||(reason?logCount(reason)===codes+1:logCount('attach-text-ambiguous')===ambiguousCodes)));
    ok('The server kept answering during the '+kind+' PDF ('+(answeredAt-started)+' ms)',Array.isArray(meanwhile.templates)&&answeredAt-started<5000);
  }
}
if(skipped.size)process.stdout.write('SKIPPED '+[...skipped].join('; ')+'\n');
process.stdout.write(`\n${checks.length} checks passed.\n`);
