// Customized proposals after Attach proposal replaced Customize (PO 2026-12-10). Server rules over HTTP; the old browser walk-through
// (Windows Edge, inline document editing) is gone with the editor. Run against the isolated QA server on 5190, e.g. started with
// RMC2_DATA_DIR=test-results/custom-proposals/qa-data RMC2_SEED_DEMO=1 RMC2_STAFF_IMPORT=on and RMC2_PROPOSAL_EMAIL unset (off); pass the same RMC2_DATA_DIR
// here. An open customized draft can no longer be created through the app, so the fixture writes one into the QA database ([TEST] only).
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import ExcelJS from 'exceljs';
import PizZip from 'pizzip';
const base=process.env.RMC2_TEST_URL||'http://127.0.0.1:5190';
if(!/^http:\/\/(127\.0\.0\.1|localhost):(5190|5194|5195)$/.test(base))throw new Error('Use an isolated localhost QA instance on port 5190, 5194 or 5195.');
const data=path.resolve(process.env.RMC2_DATA_DIR||'test-results/custom-proposals/qa-data');
if(data===path.resolve('.data'))throw new Error('Never run this against the working .data directory.');
const sessions={},checks=[],tabs={};
const pass=(name,test=true)=>{assert.ok(test,name);checks.push(name);process.stdout.write('PASS '+name+'\n');};
async function call(user,route,body,expected=200){const response=await fetch(base+'/api/operations/'+route,{method:body===undefined?'GET':'POST',headers:{...(sessions[user]?{Cookie:sessions[user]}:{}),...(body instanceof FormData||body===undefined?{}:{'Content-Type':'application/json'})},body:body===undefined?undefined:body instanceof FormData?body:JSON.stringify(body)});if(route==='login'&&response.ok)sessions[user]=response.headers.get('set-cookie').split(';')[0];const value=(response.headers.get('content-type')||'').includes('json')?await response.json():Buffer.from(await response.arrayBuffer());assert.equal(response.status,expected,route+': '+(Buffer.isBuffer(value)?'(bytes)':JSON.stringify(value).slice(0,300)));return value;}
const act=async(user,record,name,extra={},expected=200)=>{const value=await call(user,'inquiries/'+record.id+'/'+name,{revision:record.revision,...extra},expected);return expected===200?value.inquiry:value;};
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const NO_CUSTOMIZE='Customizing is no longer available. Use the template as is or attach a PDF.';
const payload=(r,edits=r.customization?.edits)=>({revision:r.revision,fields:r.fields,templateId:r.templateId,customization:r.customization?{id:r.customization.id,edits}:null,notes:r.notes,email:r.email,emailOverrides:r.emailOverrides});

for(const id of ['cryssa','zeo','admin','soa'])await call(id,'login',{email:id+'@rmc2.local',password:'Rmc2Local!2026'});
const db=new DatabaseSync(path.join(data,'rmc2.sqlite'));db.exec('PRAGMA busy_timeout=5000');
const row=id=>JSON.parse(db.prepare('SELECT data FROM inquiries WHERE id=?').get(id).data);
const edit=(id,change)=>{const rec=row(id);change(rec);rec.revision++;db.prepare('UPDATE inquiries SET revision=?,data=? WHERE id=?').run(rec.revision,JSON.stringify(rec),id);return rec;};

const book=new ExcelJS.Workbook();await book.xlsx.load(await call('cryssa','sample-form'));const identity='[TEST] Customized verification '+randomUUID();
for(const cell of ['B10','D14','B21'])book.worksheets[0].getCell(cell).value=identity;
const form=new FormData();form.append('file',new File([await book.xlsx.writeBuffer()],'custom-form.xlsx'));form.append('sender','custom.agent@example.com');form.append('ownerId','soa');
let r=(await call('cryssa','intake',form,201)).inquiry;
await call('cryssa','inquiries/'+r.id+'/activity',{tab:tabs.cryssa??=randomUUID(),action:'start'});
r=(await call('cryssa','inquiries/'+r.id+'/save',{...payload(r),fields:{...r.fields,employeeAges:'25–58',dependents:'0',payment:'Annual'},templateId:'d023'})).inquiry;

// Creating a customized copy is gone.
await act('admin',r,'customize',{templateId:'d023'},403);
const gone=await act('cryssa',r,'customize',{templateId:'d023'},410);
await call('cryssa','custom-document',{inquiryId:r.id,templateId:'d023',fields:r.fields,edits:{}},409);
pass('Only preparers reach Customize, which now answers 410; standard inquiries cannot use custom editing',gone.error===NO_CUSTOMIZE&&!row(r.id).customization);

// Fixture: an open customized draft saved before the change, with a rate and a benefit-cell edit.
const template=(await call('cryssa','bootstrap')).templates.find(item=>item.id==='d023'),at=new Date().toISOString();
r=edit(r.id,rec=>{rec.customization={id:randomUUID(),templateId:'d023',sourceHash:template.sourceHash,edits:{},createdAt:at,createdBy:'cryssa',updatedAt:at,updatedBy:'cryssa'};});
const model=await call('cryssa','custom-document',{inquiryId:r.id,templateId:'d023',fields:r.fields,edits:{}});
const rate=model.blocks.find(b=>b.original.includes('ANNUAL PREMIUM FOR PRINCIPAL')),benefit=model.blocks.find(b=>b.label.startsWith('Table cell')&&/120,\s*000/.test(b.original));
assert.ok(rate&&benefit,'the d023 rate paragraph and benefit cell');
const rateText='ANNUAL PREMIUM FOR PRINCIPAL: PHP 4,500.00',benefitText='Php 125,000.00';
r=edit(r.id,rec=>{rec.customization.edits={[rate.id]:{text:rateText,bold:true},[benefit.id]:{text:benefitText}};});
const saved=structuredClone(r.customization.edits);

// Its sections are locked; everything else still saves.
for(const [label,edits] of [['changed rate',{...saved,[rate.id]:{text:'ANNUAL PREMIUM FOR PRINCIPAL: PHP 4,350.00',bold:true}}],['added section',{...saved,'not-a-section':{text:'invalid'}}],['restored section',{[rate.id]:saved[rate.id]}],['formatting only',{...saved,[benefit.id]:{text:benefitText,italic:true}}]]){
  const refused=await call('cryssa','inquiries/'+r.id+'/save',payload(r,edits),410);
  assert.equal(refused.error,NO_CUSTOMIZE,label);
}
pass('Customized sections can no longer be edited, restored or extended, and nothing changes',row(r.id).revision===r.revision&&JSON.stringify(row(r.id).customization.edits)===JSON.stringify(saved));
await call('cryssa','custom-document',{inquiryId:r.id,templateId:'d023',fields:r.fields,edits:{[rate.id]:{text:'[TEST] other'}}},410);
await call('cryssa','proposal-preview',{templateId:'d023',fields:r.fields,inquiryId:r.id,customEdits:{[rate.id]:{text:'[TEST] other'}}},410);
const view=await call('cryssa','custom-document',{inquiryId:r.id,templateId:'d023',fields:r.fields,edits:saved});
const preview=await call('cryssa','proposal-preview',{templateId:'d023',fields:r.fields,inquiryId:r.id,customEdits:saved});
pass('The saved copy still opens and previews; different content is refused with 410',view.changes.length===2&&preview.subarray(0,5).toString()==='%PDF-');
r=(await call('cryssa','inquiries/'+r.id+'/save',{...payload(r),notes:'[TEST] internal note'})).inquiry;
pass('Other details of the customized draft still save',r.notes==='[TEST] internal note'&&JSON.stringify(r.customization.edits)===JSON.stringify(saved));

// It generates and submits unchanged.
r=await act('cryssa',r,'generate');
assert.ok(r.generated.customization);assert.equal(r.generated.customization.changes.length,2);assert.ok(r.generated.filename.includes('CUSTOMIZED'));
const master=await call('cryssa','file/'+r.id+'/master'),word=await call('cryssa','file/'+r.id+'/docx');
const originalZip=new PizZip(master),customZip=new PizZip(word);
for(const [name,entry] of Object.entries(originalZip.files))if(!entry.dir&&!/^word\/(document|header\d+|footer\d+|footnotes|endnotes)\.xml$/.test(name))assert.equal(sha(customZip.file(name).asNodeBuffer()),sha(entry.asNodeBuffer()),name);
const generatedText=customZip.file('word/document.xml').asText().replace(/<[^>]+>/g,'');
pass('Export contains the saved customized rates and benefits while the original artwork, styles and assets stay intact',generatedText.includes(rateText)&&generatedText.includes(benefitText)&&!generatedText.includes('rmc2_document'));
r=await act('cryssa',r,'submit');
await call('cryssa','inquiries/'+r.id+'/save',payload(r),409);
const noAck=await act('zeo',r,'decision',{version:1,action:'approve',note:'',flags:[]},400);
pass('Submitted content is locked, and the server requires explicit customized-content review',r.status==='Awaiting approval'&&/acknowledge the customized content/.test(noAck.error));

// The supervisor still reviews it: a flagged edit cannot be approved, only returned.
const flag='Custom edit '+rate.id+': premium';
await act('zeo',r,'decision',{version:1,action:'approve',note:'',flags:[flag],customizationReviewed:true},400);
r=await act('zeo',r,'decision',{version:1,action:'return',note:'[TEST] Please check the customized premium.',flags:[flag]});
pass('A supervisor flags a specific customized edit and returns it for correction',r.status==='Needs correction'&&r.returnFlags.includes(flag));
const frozen=JSON.stringify(r.submissions[0]); // the returned version, decision included, must never change again

// After the return the sections still cannot change; the same version is resubmitted and approved.
await call('cryssa','inquiries/'+r.id+'/activity',{tab:tabs.cryssa,action:'start'});
await call('cryssa','inquiries/'+r.id+'/save',payload(r,{...saved,[rate.id]:{text:'ANNUAL PREMIUM FOR PRINCIPAL: PHP 4,350.00',bold:true}}),410);
r=await act('cryssa',r,'generate');r=await act('cryssa',r,'submit');
pass('A returned customized draft keeps its sections and can be submitted again',r.submissions.length===2&&JSON.stringify(r.submissions[0])===frozen&&JSON.stringify(r.submissions[1].generated.customization.edits)===JSON.stringify(saved));
r=await act('zeo',r,'decision',{version:2,action:'approve',note:'[TEST] Reviewed the customized content.',flags:[],customizationReviewed:true});
pass('The customized version is approved and released while the first version stays frozen',r.status==='Sent'&&r.submissions[1].decision.customizationReviewed===true&&JSON.stringify(r.submissions[0])===frozen);
const owner=await fetch(base+'/api/operations/my-clients/'+r.id+'/proposal',{headers:{Cookie:sessions.soa}});
pass('Released customized proposals still download for the owner',owner.status===200&&sha(Buffer.from(await owner.arrayBuffer()))===sha(await call('cryssa','file/'+r.id+'/pdf?version=2')));
process.stdout.write(`\n${checks.length} checks passed.\n`);
