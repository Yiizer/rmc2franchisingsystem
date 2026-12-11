// Self-contained check for proposal generation, field freezing on submit, and supervisor approval/release.
// Run against an isolated localhost QA server on port 5190, 5194 or 5195 (e.g. RMC2_DATA_DIR=test-results/document-approval/qa-data RMC2_SEED_DEMO=1 RMC2_STAFF_IMPORT=on).
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import ExcelJS from 'exceljs';

const base=process.env.RMC2_TEST_URL||'http://127.0.0.1:5190';
if(!/^http:\/\/(127\.0\.0\.1|localhost):(5190|5194|5195)$/.test(base))throw new Error('Use an isolated localhost QA instance on port 5190, 5194 or 5195.');
const cookies={};
async function call(user,route,body,expected=200){
  const response=await fetch(base+'/api/operations/'+route,{
    method:body===undefined?'GET':'POST',
    headers:{...(cookies[user]?{Cookie:cookies[user]}:{}),...(body===undefined||body instanceof FormData?{}:{'Content-Type':'application/json'})},
    body:body===undefined?undefined:body instanceof FormData?body:JSON.stringify(body),
  });
  const value=(response.headers.get('content-type')||'').includes('json')?await response.json():Buffer.from(await response.arrayBuffer());
  assert.equal(response.status,expected,route+': '+(Buffer.isBuffer(value)?'(bytes)':JSON.stringify(value)));
  if(route==='login'&&response.ok)cookies[user]=response.headers.get('set-cookie').split(';')[0];
  return value;
}

for(const user of ['cryssa','zeo'])await call(user,'login',{email:user+'@rmc2.local',password:'Rmc2Local!2026'});
const state=await call('cryssa','bootstrap');
const emailOn=state.mail.proposalEmail===true; // proposal email is off by default (2026-12-10): approval releases in the owner portal, which needs an owner

// Create a self-contained [TEST] inquiry, save edited proposal fields, and generate the proposal package.
const sample=await call('cryssa','sample-form');
const book=new ExcelJS.Workbook();await book.xlsx.load(sample);
const company='[TEST] Document approval '+randomUUID();
for(const cell of ['B10','D14','B21'])book.worksheets[0].getCell(cell).value=company;
const form=new FormData();
form.append('sender','document-approval.agent@example.com');
form.append('file',new File([await book.xlsx.writeBuffer()],'document-approval-form.xlsx'));
let current=(await call('cryssa','intake',form,201)).inquiry;
await call('cryssa','inquiries/'+current.id+'/activity',{tab:randomUUID(),action:'start'});
current=(await call('cryssa','inquiries/'+current.id+'/save',{
  revision:current.revision,
  fields:{...current.fields,agentName:'Editor Test Agent',employeeAges:'25–58',dependents:'0',payment:'Annual'},
  templateId:'d024',
  notes:'[TEST] Document approval check',
  email:current.email,
  emailOverrides:[],
})).inquiry;
current=(await call('cryssa','inquiries/'+current.id+'/generate',{revision:current.revision})).inquiry;
assert.equal(current.status,'Preparing proposal');
assert.ok(current.generated);

const pdf=await call('cryssa','file/'+current.id+'/pdf'),word=await call('cryssa','file/'+current.id+'/docx');
assert.equal(pdf.subarray(0,5).toString(),'%PDF-');assert.ok(word.length>10000);
if(!emailOn&&!current.ownerId){current=(await call('cryssa','inquiries/'+current.id+'/owner',{revision:current.revision,ownerId:'soa'})).inquiry;}
let record=(await call('cryssa','inquiries/'+current.id+'/submit',{revision:current.revision})).inquiry;
assert.equal(record.status,'Awaiting approval');const version=record.submissions.at(-1);
assert.equal(version.fields.agentName,'Editor Test Agent');assert.deepEqual(version.fields,record.generated.fields);
assert.ok((await call('zeo','bootstrap')).notifications.some(notice=>notice.inquiryId===record.id&&notice.title.includes('approval')));
console.log('PASS Editor details and original-layout proposal are frozen for supervisor approval');
record=(await call('zeo','inquiries/'+record.id+'/decision',{revision:record.revision,version:version.version,action:'approve',note:'Document approval workflow verified.',flags:[]})).inquiry;
assert.equal(record.status,'Sent');assert.equal(record.submissions.at(-1).decision.actorId,'zeo');
assert.equal(createHash('sha256').update(await call('zeo','file/'+record.id+'/pdf?version='+version.version)).digest('hex'),createHash('sha256').update(pdf).digest('hex'));
if(!emailOn){assert.equal(record.submissions.at(-1).delivery.mode,'in-app');}
else{
  const eml=(await call('zeo','file/'+record.id+'/eml?version='+version.version)).toString();
  assert.ok(eml.includes('Content-Type: application/pdf'));const attachment=eml.split('Content-Type: application/pdf')[1].split('\r\n\r\n')[1].split('\r\n--')[0];
  assert.deepEqual(Buffer.from(attachment.replace(/\s/g,''),'base64'),pdf);
}
console.log(emailOn?'PASS Zeo approval automatically prepares the local reply with the exact edited proposal PDF':'PASS Zeo approval releases the exact edited proposal PDF in the owner portal');
