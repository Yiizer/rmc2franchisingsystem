// Approval releases the proposal in the owner portal instead of emailing it (PO 2026-12-10). Run against the isolated QA server on 5190
// started with RMC2_DATA_DIR=test-results/release-in-app/qa-data RMC2_STAFF_IMPORT=on and RMC2_PROPOSAL_EMAIL unset (off). Fixtures are [TEST] records only.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import ExcelJS from 'exceljs';
const base=process.env.RMC2_TEST_URL||'http://127.0.0.1:5190';
if(!/^http:\/\/(127\.0\.0\.1|localhost):(5190|5194|5195)$/.test(base))throw new Error('Use an isolated localhost QA instance on port 5190, 5194 or 5195.');
const data=path.resolve(process.env.RMC2_DATA_DIR||'test-results/release-in-app/qa-data');
const sessions={},checks=[],tabs={};
const ok=(name,test=true)=>{assert.ok(test,name);checks.push(name);process.stdout.write('PASS '+name+'\n');};
async function call(user,route,body,expected=200){const response=await fetch(base+'/api/operations/'+route,{method:body===undefined?'GET':'POST',headers:{...(sessions[user]?{Cookie:sessions[user]}:{}),...(body instanceof FormData||body===undefined?{}:{'Content-Type':'application/json'})},body:body===undefined?undefined:body instanceof FormData?body:JSON.stringify(body)});if(route==='login'&&response.ok)sessions[user]=response.headers.get('set-cookie').split(';')[0];const value=(response.headers.get('content-type')||'').includes('json')?await response.json():Buffer.from(await response.arrayBuffer());assert.equal(response.status,expected,route+': '+(Buffer.isBuffer(value)?'':JSON.stringify(value)));return value;}
const act=async(user,record,name,extra={},expected=200)=>(await call(user,'inquiries/'+record.id+'/'+name,{revision:record.revision,...extra},expected)).inquiry;
let db;
const row=id=>JSON.parse(db.prepare('SELECT data FROM inquiries WHERE id=?').get(id).data);
const outboxKinds=id=>db.prepare('SELECT kind,status FROM outbox WHERE inquiry_id=?').all(id);
const NO_OWNER='Assign the Division Head or SOA first. Approved proposals are released in their portal.';

for(const id of ['cryssa','emerson','zeo','soa'])await call(id,'login',{email:id+'@rmc2.local',password:'Rmc2Local!2026'});
db=new DatabaseSync(path.join(data,'rmc2.sqlite'));db.exec('PRAGMA busy_timeout=5000'); // created by the first login
const sample=await call('cryssa','sample-form');
/** A submitted proposal awaiting approval; ownerId null leaves it unowned. */
async function submitted(label,ownerId){
  const book=new ExcelJS.Workbook();await book.xlsx.load(sample);const company='[TEST] Release '+label+' '+randomUUID();
  for(const cell of ['B10','D14','B21'])book.worksheets[0].getCell(cell).value=company;
  const form=new FormData();form.append('file',new File([await book.xlsx.writeBuffer()],'release-form.xlsx'));form.append('sender',label+'.agent@example.com');if(ownerId)form.append('ownerId',ownerId);
  let record=(await call('cryssa','intake',form,201)).inquiry;
  await call('cryssa','inquiries/'+record.id+'/activity',{tab:tabs.cryssa??=randomUUID(),action:'start'});
  record=(await call('cryssa','inquiries/'+record.id+'/save',{revision:record.revision,fields:{...record.fields,employeeAges:'25–58',dependents:'0',payment:'Annual'},templateId:'d024',notes:'',email:record.email,emailOverrides:[]})).inquiry;
  record=await act('cryssa',record,'generate');return await act('cryssa',record,'submit');
}

// 1. Approving releases at once.
let owned=await submitted('owned','soa');
const outboxBefore=outboxKinds(owned.id).length;
owned=await act('emerson',owned,'decision',{version:1,action:'approve',note:'',flags:[]});
ok('Approving releases at once',owned.status==='Sent'&&owned.submissions[0].delivery.mode==='in-app'&&owned.submissions[0].delivery.sentBy==='emerson'&&!!owned.protection);
ok('No proposal email is queued',outboxKinds(owned.id).length===outboxBefore&&!outboxKinds(owned.id).some(r=>r.kind==='proposal'));
ok('The audit trail says the proposal was released in the owner portal',owned.history.some(h=>/Released proposal v1 in the owner portal/.test(h.action)));

// 2. Owner gets the notice and the PDF.
const ownerView=await call('soa','bootstrap');
ok('Owner gets the Proposal released notice',ownerView.notifications.some(n=>n.inquiryId===owned.id&&n.title==='Proposal released'));
const pdf=await fetch(base+'/api/operations/my-clients/'+owned.id+'/proposal',{headers:{Cookie:sessions.soa}});
ok('Owner opens the released proposal as a PDF',pdf.status===200&&(pdf.headers.get('content-type')||'').includes('application/pdf')&&(await pdf.arrayBuffer()).byteLength>1000);
ok('The submitter gets the notice too',(await call('cryssa','bootstrap')).notifications.some(n=>n.inquiryId===owned.id&&n.title==='Proposal released'));

// 3. No owner, no approval.
const unowned=await submitted('unowned',null);
const refused=await call('emerson','inquiries/'+unowned.id+'/decision',{revision:unowned.revision,version:1,action:'approve',note:'',flags:[]},400);
ok('No owner, no approval',refused.error===NO_OWNER||JSON.stringify(refused).includes(NO_OWNER));
const still=row(unowned.id);ok('The refused approval changed nothing',still.status==='Awaiting approval'&&!still.submissions[0].decision&&still.revision===unowned.revision);
const returned=await act('emerson',unowned,'decision',{version:1,action:'return',note:'Needs an owner first.',flags:[]});ok('An unowned proposal can still be returned',returned.status==='Needs correction');

// 4. Stuck records release (fixture: forced into Approved — email failed, never through real mail).
let stuck=await submitted('stuck','soa');
{const rec=row(stuck.id);rec.status='Approved — email failed';rec.mailFailure={code:'BLOCKED',safeReason:'[TEST] fixture',at:new Date().toISOString()};rec.submissions[0].decision={action:'approve',actorId:'emerson',at:new Date().toISOString(),note:'',flags:[]};rec.revision++;
 db.prepare('UPDATE inquiries SET revision=?,data=? WHERE id=?').run(rec.revision,JSON.stringify(rec),rec.id);
 db.prepare('INSERT INTO outbox (id,inquiry_id,version,kind,status,data) VALUES (?,?,?,?,?,?)').run(randomUUID(),rec.id,1,'proposal','failed',JSON.stringify({createdAt:new Date().toISOString(),error:'[TEST] fixture'}));}
stuck=row(stuck.id);
for(const [who,name] of [['cryssa','retry'],['emerson','retry'],['emerson','confirm-sent'],['emerson','confirm-not-sent']])await act(who,stuck,name,name==='retry'?{}:{reason:'[TEST] sent from the fixture'},409);
ok('Retry, Confirm sent and Not received are refused while proposal email is off',row(stuck.id).status==='Approved — email failed'&&!row(stuck.id).submissions[0].delivery);
await act('cryssa',stuck,'release',{},403);await act('zeo',stuck,'release',{},403);
ok('Release is refused for staff who are not the Head',row(stuck.id).status==='Approved — email failed');
const staleRelease=await call('emerson','inquiries/'+stuck.id+'/release',{revision:stuck.revision-1},409);ok('A stale revision cannot release',!!staleRelease.error);
stuck=await act('emerson',stuck,'release');
ok('Stuck records release',stuck.status==='Sent'&&stuck.submissions[0].delivery.mode==='in-app'&&!stuck.mailFailure&&!!stuck.protection);
ok('The stuck outbox row is closed, not left to send',outboxKinds(stuck.id).every(r=>r.status==='released'));
ok('Owner is told about the released stuck proposal',(await call('soa','bootstrap')).notifications.some(n=>n.inquiryId===stuck.id&&n.title==='Proposal released'));
await act('emerson',stuck,'release',{},409);ok('A released proposal cannot be released twice');
await act('emerson',await submitted('awaiting','soa'),'release',{},409);ok('Only approved records stuck on email can be released');

// 4b. With email off the draft email is not checked: a stale, invalid reply draft (email.to, empty subject) still submits and approve.
{
  let r;
  const book=new ExcelJS.Workbook();await book.xlsx.load(sample);const company='[TEST] Release stale '+randomUUID();for(const cell of ['B10','D14','B21'])book.worksheets[0].getCell(cell).value=company;
  const form=new FormData();form.append('file',new File([await book.xlsx.writeBuffer()],'stale-form.xlsx'));form.append('sender','stale.agent@example.com');form.append('ownerId','soa');
  r=(await call('cryssa','intake',form,201)).inquiry;
  await call('cryssa','inquiries/'+r.id+'/activity',{tab:tabs.cryssa??=randomUUID(),action:'start'});
  r=(await call('cryssa','inquiries/'+r.id+'/save',{revision:r.revision,fields:{...r.fields,employeeAges:'25–58',dependents:'0',payment:'Annual'},templateId:'d024',notes:'',email:r.email,emailOverrides:[]})).inquiry;
  r=await act('cryssa',r,'generate');
  const rec=row(r.id);rec.email={...rec.email,to:'not an address',subject:''}; // the draft email is stale and invalid; the form's agent email (a proposal field) is untouched
  rec.revision++;
  db.prepare('UPDATE inquiries SET revision=?,data=? WHERE id=?').run(rec.revision,JSON.stringify(rec),rec.id);
  r=await act('cryssa',row(r.id),'submit');
  ok('With email off an inquiry with a broken reply draft still submits',r.status==='Awaiting approval');
  r=await act('emerson',r,'decision',{version:1,action:'approve',note:'',flags:[]});
  ok('...and approves, because release does not depend on the email draft',r.status==='Sent'&&r.submissions[0].delivery.mode==='in-app');
}
// 6. Decline without email (Task 7): the owner is told in the app with the reason; asking for the decline email is refused while off.
{
  const DECLINE_OFF='Decline emails are switched off. The owner is told in the app.';
  async function filed(label){
    const book=new ExcelJS.Workbook();await book.xlsx.load(sample);const company='[TEST] Decline '+label+' '+randomUUID();for(const cell of ['B10','D14','B21'])book.worksheets[0].getCell(cell).value=company;
    const form=new FormData();form.append('file',new File([await book.xlsx.writeBuffer()],'decline-form.xlsx'));form.append('sender',label+'.agent@example.com');form.append('ownerId','soa');
    return (await call('cryssa','intake',form,201)).inquiry;
  }
  const asked=await filed('email');
  const refusedDecline=await call('cryssa','inquiries/'+asked.id+'/decline',{revision:asked.revision,reason:'[TEST] Duplicate of an existing request.',email:{send:true,body:'Dear agent, we cannot proceed.'}},400);
  ok('Email send refused when off',refusedDecline.error===DECLINE_OFF);
  ok('The refused decline changed nothing and queued no email',!row(asked.id).closure&&row(asked.id).revision===asked.revision&&!outboxKinds(asked.id).length);
  const reason='[TEST] The client already has a provider until next year.';
  const declined=await act('cryssa',asked,'decline',{reason,email:{send:false,body:''}});
  ok('Declining with the email box unticked still works',declined.status==='Declined'&&declined.closure?.kind==='declined'&&!declined.closure.email);
  const plain=await filed('plain');
  const declinedPlain=await act('cryssa',plain,'decline',{reason});
  ok('Declining without an email field works',declinedPlain.status==='Declined'&&!outboxKinds(plain.id).length);
  const soaNotices=(await call('soa','bootstrap')).notifications;
  ok('Owner gets Request declined with the reason',soaNotices.some(n=>n.inquiryId===declinedPlain.id&&n.title==='Request declined'&&n.message===reason));
  const headNotices=(await call('emerson','bootstrap')).notifications;
  ok('Staff still get the decline notice',headNotices.some(n=>n.inquiryId===declinedPlain.id&&n.title==='Request declined'));
  await call('division-head','login',{email:'divisionhead@rmc2.local',password:'Rmc2Local!2026'});
  ok('Only the filing Division Head / SOA is told, not other owners',!(await call('division-head','bootstrap')).notifications.some(n=>n.inquiryId===declinedPlain.id));
  const dialog=(await import('node:fs')).readFileSync(path.resolve('app/operations-registration-actions.tsx'),'utf8');
  ok('Decline dialog has no email option when off (source check)',/mode==='decline'&&emailOn&&<div className="ops-mail-form">/.test(dialog)&&/\.\.\.\(mode==='decline'&&emailOn\?\{email:/.test(dialog)&&!/mode==='decline'&&<div className="ops-mail-form">/.test(dialog));
}
// 5. The switch is exposed to the client for the UI.
ok('The workspace learns whether proposal email is on',typeof (await call('emerson','bootstrap')).mail.proposalEmail==='boolean');
process.stdout.write(`\n${checks.length} checks passed.\n`);
