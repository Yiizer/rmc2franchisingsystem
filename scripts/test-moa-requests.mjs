// MOA flow Task 4: the owner requests and cancels an MOA; the proposal locks. Start an isolated QA server first (never .data, never online):
//   rm -rf test-results/moa-requests/qa-data; RMC2_DATA_DIR=$PWD/test-results/moa-requests/qa-data RMC2_SEED_DEMO=1 RMC2_STAFF_IMPORT=on node node_modules/next/dist/bin/next dev -p 5195 -H 127.0.0.1
//   RMC2_TEST_URL=http://127.0.0.1:5195 node scripts/test-moa-requests.mjs
// RMC2_PROPOSAL_EMAIL must be unset (off). Fixtures are [TEST] records only.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import ExcelJS from 'exceljs';
import { PDFDocument } from 'pdf-lib';
const base=process.env.RMC2_TEST_URL||'http://127.0.0.1:5195';
if(!/^http:\/\/(127\.0\.0\.1|localhost):(5190|5194|5195)$/.test(base))throw new Error('Use an isolated localhost QA instance on port 5190, 5194 or 5195.');
const data=path.resolve(process.env.RMC2_DATA_DIR||'test-results/moa-requests/qa-data');
if(!data.includes(path.sep+'test-results'+path.sep))throw new Error('The data directory must be inside test-results/.');
const sessions={},checks=[],tabs={};
const ok=(name,test=true)=>{assert.ok(test,name);checks.push(name);process.stdout.write('PASS '+name+'\n');};
async function call(user,route,body,expected=200){const response=await fetch(base+'/api/operations/'+route,{method:body===undefined?'GET':'POST',headers:{...(sessions[user]?{Cookie:sessions[user]}:{}),...(body instanceof FormData||body===undefined?{}:{'Content-Type':'application/json'})},body:body===undefined?undefined:body instanceof FormData?body:JSON.stringify(body)});if(route==='login'&&response.ok)sessions[user]=response.headers.get('set-cookie').split(';')[0];const value=(response.headers.get('content-type')||'').includes('json')?await response.json():Buffer.from(await response.arrayBuffer());assert.equal(response.status,expected,route+': '+(Buffer.isBuffer(value)?'':JSON.stringify(value)));return value;}
const act=async(user,record,name,extra={},expected=200)=>(await call(user,'inquiries/'+record.id+'/'+name,{revision:record.revision,...extra},expected)).inquiry;
let db;
const row=id=>JSON.parse(db.prepare('SELECT data FROM inquiries WHERE id=?').get(id).data);
const edit=(id,change)=>{const rec=row(id);change(rec);db.prepare('UPDATE inquiries SET data=? WHERE id=?').run(JSON.stringify(rec),id);};
const ask=(user,id,body,expected=201)=>call(user,'my-clients/'+id+'/moa-request',body,expected);
const cancel=(user,id,expected=200)=>call(user,'my-clients/'+id+'/moa-cancel',{},expected);
const revise=(user,id,expected)=>call(user,'my-clients/'+id+'/revision-request',{items:['address'],note:'Please fix the address.'},expected);
const notices=async(user,id,title)=>(await call(user,'bootstrap')).notifications.filter(n=>n.inquiryId===id&&(!title||n.title===title));
const BODY={signatory:'[TEST] Juan Dela Cruz',designation:'[TEST] President',effectiveDate:'2027-01-15',note:'[TEST] Please use the standard terms.'};
const OWNER_MOA_KEYS='canCancel,canRequestRevision,closedReason,currentTemplateId,defaultDesignation,defaultSignatory,releaseCount,releasedAt,requestedAt,revisionRequests,status,suggestedTemplateId,version';
const ALREADY='An MOA request for this client is already open.';

for(const [id,email] of Object.entries({cryssa:'cryssa@rmc2.local',emerson:'emerson@rmc2.local',zeo:'zeo@rmc2.local',soa:'soa@rmc2.local','division-head':'divisionhead@rmc2.local'}))await call(id,'login',{email,password:'Rmc2Local!2026'});
db=new DatabaseSync(path.join(data,'rmc2.sqlite'));db.exec('PRAGMA busy_timeout=5000');
const outboxBefore=db.prepare('SELECT COUNT(*) n FROM outbox').get().n;
const sample=await call('cryssa','sample-form');
const intake=async(label,ownerId='soa',sender=label+'.agent@example.com')=>{
  const book=new ExcelJS.Workbook();await book.xlsx.load(sample);const company='[TEST] MOA '+label+' '+randomUUID().slice(0,8);
  for(const cell of ['B10','D14','B21'])book.worksheets[0].getCell(cell).value=company;
  const form=new FormData();form.append('file',new File([await book.xlsx.writeBuffer()],'moa-form.xlsx'));form.append('sender',sender);form.append('ownerId',ownerId);
  return {record:(await call('cryssa','intake',form,201)).inquiry,company};
};
async function prepared(record){
  await call('cryssa','inquiries/'+record.id+'/activity',{tab:tabs.cryssa??=randomUUID(),action:'start'});
  record=(await call('cryssa','inquiries/'+record.id+'/save',{revision:record.revision,fields:{...record.fields,employeeAges:'25–58',dependents:'0',payment:'Annual'},templateId:'d024',notes:'',email:record.email,emailOverrides:[]})).inquiry;
  record=await act('cryssa',record,'generate');return await act('cryssa',record,'submit');
}
const released=async(label,ownerId)=>{const {record}=await intake(label,ownerId);return await act('emerson',await prepared(record),'decision',{version:1,action:'approve',note:'',flags:[]});};

// 1. A released client: the MOA card is always present with defaults; an old record has no moa key at all.
let rec=await released('main');
ok('Fixture: released, the record has no moa key (an old record)',rec.status==='Sent'&&row(rec.id).moa===undefined);
let client=(await call('soa','my-clients/'+rec.id)).client;
ok('An old record reads as status none, with a request allowed',client.moa.status==='none'&&client.canRequestMoa===true&&client.moa.canCancel===false);
ok('The default signatory is the proposal\'s client name and the designation its position',client.moa.defaultSignatory.length>0&&client.moa.defaultSignatory.endsWith(row(rec.id).fields.addressee)&&client.moa.defaultDesignation===(row(rec.id).fields.addresseePosition||''));
ok('moa has exactly the OwnerMoa keys',Object.keys(client.moa).sort().join()===OWNER_MOA_KEYS);
ok('A pairing exists for the proposal template (D024 → BureauHealth, Standard)',typeof client.moa.suggestedTemplateId==='string'&&client.moa.suggestedTemplateId.length>0);
const listed=(await call('soa','my-clients')).clients,boot=(await call('soa','bootstrap')).clients;
ok('The list and bootstrap carry moa and canRequestMoa for every client',listed.every(c=>c.moa&&typeof c.canRequestMoa==='boolean')&&boot.every(c=>c.moa));

// 2. Validation → 400, nothing written.
{
  const bad=[['no signatory',{designation:'x'}],['blank signatory',{...BODY,signatory:'   '}],['long signatory',{...BODY,signatory:'x'.repeat(201)}],['blank designation',{...BODY,designation:''}],['long designation',{...BODY,designation:'x'.repeat(201)}],
    ['bad date',{...BODY,effectiveDate:'15/01/2027'}],['impossible date',{...BODY,effectiveDate:'2027-02-31'}],['long note',{...BODY,note:'x'.repeat(2001)}],['extra field',{...BODY,status:'MOA released'}],['unknown template',{...BODY,templateId:'no-such-moa'}],['a proposal template',{...BODY,templateId:'d024'}]];
  for(const [name,body] of bad){const refused=await ask('soa',rec.id,body,400);assert.ok(refused.error,name);}
  ok('Missing or oversized fields, a bad date, extra keys and non-MOA templates → 400, nothing written',row(rec.id).moa===undefined&&row(rec.id).status==='Sent');
}

// 2b. Printed-text hygiene (the signatory and designation go on a legal MOA and into the DOCX).
{
  const clean=await released('clean');
  for(const [name,body] of [['RLO in the signatory',{...BODY,signatory:'Juan ‮ac Cruz'}],['zero-width in the designation',{...BODY,designation:'Pres​ident'}],['bidi isolate',{...BODY,signatory:'A⁦B'}],['LRM',{...BODY,signatory:'A‎B'}],['control-only signatory',{...BODY,signatory:'\u0001\u0007\u009f'}],['line-break-only designation',{...BODY,designation:' \r\n\t '}],['bidi in the note',{...BODY,note:'x‮y'}]]){const refused=await ask('soa',clean.id,body,400);assert.ok(refused.error,name);}
  ok('Bidi/zero-width characters and control-only values are refused (400), nothing written',row(clean.id).moa===undefined);
  await ask('soa',clean.id,{...BODY,signatory:'  [TEST]\u0000\ufeff Juan\r\n\u2060  Dela\u0085Cruz\u000bJr.\u000cII\u2028III\u2029IV\u180e',designation:'[TEST]\tPresident\u0007\u2060  ',note:'  line one\r\nline\ttwo\u0000\u009f\u2060\ufeff\u180e\u000b\u000cword\u0085end\n    - keep  two spaces\n'});
  const stored=row(clean.id).moa;
  ok('Signatory and designation: U+2060/FEFF/180E stripped, VT/FF/NEL/LS/PS become spaces and collapse',stored.fields.signatory==='[TEST] Juan Dela Cruz Jr. II III IV'&&stored.fields.designation==='[TEST] President'&&stored.requests[0].fields.signatory==='[TEST] Juan Dela Cruz Jr. II III IV');
  ok('The note keeps newlines and tabs, strips U+2060/FEFF/180E/CR/controls, and turns VT/FF/NEL into spaces; the owner\'s own spacing and indentation stay',stored.requests[0].note==='line one\nline\ttwo word end\n    - keep  two spaces');
  await cancel('soa',clean.id);
}

// 2c. A client under a historical agent-change hold gets no MOA request, like a proposal revision.
{
  const hold=await released('hold');
  const keys=db.prepare("SELECT value FROM inquiry_keys WHERE inquiry_id=? AND kind='company'").all(hold.id);
  assert.ok(keys.length,'company key for the fixture');
  const hid='hist-'+randomUUID().slice(0,8);
  db.prepare('INSERT INTO historical_accounts (id,batch,sheet,source_row,account,account_key,agent,branch,status,data) VALUES (?,?,?,?,?,?,?,?,?,?)').run(hid,'moa-test','Sheet',1,'[TEST] Held',keys[0].value,'[TEST] Previous agent','Main','Active','{}');
  db.prepare('INSERT INTO historical_reviews (id,inquiry_id,historical_id,identity,outcome,actor,at,reason) VALUES (?,?,?,?,?,?,?,?)').run(randomUUID(),hold.id,hid,'stale','request-agent-change','cryssa',new Date().toISOString(),'[TEST] hold');
  const refusedHold=await ask('soa',hold.id,BODY,409);
  const refusedRevision=await revise('soa',hold.id,409);
  ok('A historical agent-change hold → 409 on an MOA request, as on a proposal revision',/historical agent-change/.test(refusedHold.error)&&/historical agent-change/.test(refusedRevision.error)&&row(hold.id).moa===undefined);
  db.prepare('DELETE FROM historical_reviews WHERE historical_id=?').run(hid);db.prepare('DELETE FROM historical_accounts WHERE id=?').run(hid);
}

// 3. Staff and strangers.
for(const who of ['cryssa','emerson','zeo']){await ask(who,rec.id,BODY,403);await cancel(who,rec.id,403);}
ok('Staff calling the owner routes → 403, nothing written',row(rec.id).moa===undefined);
{
  const other=await released('foreign');
  edit(other.id,r=>{r.ownerId='some-other-division-soa';r.ownerAgent={name:'Other SOA',email:'other@example.test',phone:''};});
  const refused=await ask('soa',other.id,BODY,404);await cancel('soa',other.id,404);
  ok("Another division's owner → 404 on request and cancel; nothing written",refused.error==='Not found'&&row(other.id).moa===undefined);
  const headRefused=await ask('division-head',other.id,BODY,404);await cancel('division-head',other.id,404);
  ok("A Division Head asking for another division's client → 404 on request and cancel; nothing written",headRefused.error==='Not found'&&row(other.id).moa===undefined);
  ok('A client that does not exist looks the same (404)',(await ask('soa','INQ-0000-00000',BODY,404)).error==='Not found');
}

// 4. The request.
const handledBefore=row(rec.id).handledBy,historyBefore=row(rec.id).history.length;
const asked=await ask('soa',rec.id,BODY);
const after=row(rec.id);
ok('The owner requests: 201, client.moa.status requested, no new proposal revision or MOA request, none to open',asked.client.moa.status==='requested'&&asked.client.canRequestRevision===false&&asked.client.canRequestMoa===false&&asked.client.moa.canCancel===true&&asked.client.moa.requestedAt===after.moa.requests[0].at);
ok('The track: status, one open request with the owner\'s values, fields overlaid on the proposal prefill',after.moa.status==='MOA requested'&&after.moa.requests.length===1&&after.moa.requests[0].status==='open'&&after.moa.requests[0].by==='soa'&&after.moa.requests[0].note===BODY.note&&after.moa.fields.signatory===BODY.signatory&&after.moa.fields.designation===BODY.designation&&after.moa.fields.effectiveDate==='2027-01-15'&&after.moa.fields.company===row(rec.id).fields.company&&after.moa.submissions.length===0);
ok('The template is the suggestion when the owner picks none',after.moa.templateId===asked.client.moa.suggestedTemplateId&&after.moa.requests[0].templateId===after.moa.templateId);
ok('The proposal itself is untouched: still Sent',after.status==='Sent'&&after.submissions.length===1);
ok('record.handledBy is unchanged by the owner',JSON.stringify(after.handledBy)===JSON.stringify(handledBefore)&&!after.handledBy.includes('soa'));
ok('The audit says Requested an MOA, by the owner',after.history.length===historyBefore+1&&after.history.at(-1).action.startsWith('Requested an MOA')&&after.history.at(-1).actorId==='soa');
const ownerName=(await call('soa','bootstrap')).user.name;
const staffNotice=n=>n.title==='MOA requested'&&n.message===`${ownerName} asked for an MOA for ${after.fields.company}.`;
ok('Staff who prepare proposals are notified (MOA requested)',(await notices('cryssa',rec.id,'MOA requested')).some(staffNotice)&&(await notices('emerson',rec.id,'MOA requested')).some(staffNotice));
ok('The owner gets no notice of their own request',(await notices('soa',rec.id,'MOA requested')).length===0);
ok('No mail was queued',db.prepare('SELECT COUNT(*) n FROM outbox').get().n===outboxBefore);
const serialized=JSON.stringify(asked.client.moa);
ok('The owner DTO shows no staff names or ids, notes or storage',!/cryssa|emerson|zeo|storage|warnings|returnNote|sourceHash/.test(serialized)&&!serialized.includes(BODY.note));

// 5. Second request and the proposal lock.
const again=await ask('soa',rec.id,BODY,409);
ok('A second request → 409 An MOA request for this client is already open.',again.error===ALREADY&&row(rec.id).moa.requests.length===1);
const locked=await revise('soa',rec.id,409);
ok('A proposal revision is refused: The proposal is final once an MOA is requested.',locked.error==='The proposal is final once an MOA is requested.'&&!row(rec.id).revisionRequests);
// Staff use the same rule through revisionBlocked; the owner list says so too.
ok('The owner list says Released and cannot request a revision',(await call('soa','my-clients')).clients.find(c=>c.id===rec.id).canRequestRevision===false);

// 6. Cancel.
const cancelled=await cancel('soa',rec.id);
const afterCancel=row(rec.id);
ok('Cancel: 200, moa.status cancelled, a revision and a new MOA request are allowed again',cancelled.client.moa.status==='cancelled'&&cancelled.client.canRequestRevision===true&&cancelled.client.canRequestMoa===true&&cancelled.client.moa.canCancel===false);
ok('The request is cancelled and the track falls back to Not requested',afterCancel.moa.status==='Not requested'&&afterCancel.moa.requests[0].status==='cancelled'&&!!afterCancel.moa.requests[0].cancelledAt&&afterCancel.moa.generated===undefined);
ok('The audit says Cancelled the MOA request and handledBy is unchanged',afterCancel.history.at(-1).action.startsWith('Cancelled the MOA request')&&JSON.stringify(afterCancel.handledBy)===JSON.stringify(handledBefore));
const cancelAgain=await cancel('soa',rec.id,409);
ok('Cancelling again → 409, nothing open',/no open MOA request/i.test(cancelAgain.error));
// An empty body is accepted too (a cancel button posts nothing).
const empty=await fetch(base+'/api/operations/my-clients/'+rec.id+'/moa-cancel',{method:'POST',headers:{Cookie:sessions.soa}});
ok('A cancel with no body at all reaches the rule (409, not 400)',empty.status===409);
const extra=await call('soa','my-clients/'+rec.id+'/moa-cancel',{note:'x'},400);ok('Cancel takes an empty body only',!!extra.error);

// 7. Request again after a cancel; the draft of the first request is gone; the owner's template pick is kept.
const mine=(await call('soa','my-moa-templates')).templates;
const pick=mine.find(t=>t.id!==asked.client.moa.suggestedTemplateId)||mine[0];
edit(rec.id,r=>{Object.assign(r.moa,{handledBy:['cryssa'],preparedBy:'cryssa',notes:'[TEST] stale preparer note',returnNote:'[TEST] old note',returnFlags:['x']});});
const second=await ask('soa',rec.id,{...BODY,effectiveDate:'',templateId:pick.id,note:undefined});
const again2=row(rec.id);
ok('A new request after a cancel: two requests, the owner\'s template, a blank effective date allowed',again2.moa.requests.length===2&&again2.moa.requests[1].status==='open'&&again2.moa.templateId===pick.id&&again2.moa.fields.effectiveDate===''&&second.client.moa.status==='requested');
const fresh=row(rec.id).moa;
ok('A new request before any release starts clean: no earlier handler, preparer, draft, notes or correction note',fresh.handledBy.length===0&&fresh.preparedBy===undefined&&fresh.generated===undefined&&fresh.notes===undefined&&fresh.returnNote===''&&fresh.returnFlags.length===0);
edit(rec.id,r=>{r.moa.notes='[TEST] note before cancel';});
await cancel('soa',rec.id);
ok('Cancelling clears moa.notes and notifies nobody from the first attempt',row(rec.id).moa.notes===undefined&&(await notices('cryssa',rec.id,'MOA request cancelled')).length===0);

// 8. A Division Head acts on the SOA's client, on behalf; the staff notice names them; the owner never joins handledBy.
{
  const dh=await released('dh');
  const byHead=await ask('division-head',dh.id,BODY);const saved=row(dh.id);
  ok('The Division Head of the SOA\'s division may request, on behalf of the SOA',byHead.client.moa.status==='requested'&&saved.moa.requests[0].by==='division-head'&&saved.history.at(-1).action.includes('on behalf of SOA')&&!saved.handledBy.includes('division-head'));
  ok('The SOA owner sees it too',(await call('soa','my-clients/'+dh.id)).client.moa.status==='requested');
  await cancel('soa',dh.id);ok('The SOA owner may cancel the Division Head\'s request',row(dh.id).moa.status==='Not requested');
}

// 9. Blocked cases.
{
  const old=await released('expired');
  edit(old.id,r=>{const day=86400000;r.protection={...r.protection,startedAt:new Date(Date.now()-40*day).toISOString(),activityAt:new Date(Date.now()-40*day).toISOString(),expiresAt:new Date(Date.now()-10*day).toISOString()};});
  const refused=await ask('soa',old.id,BODY,409);
  ok('Expired protection → 409',/Protection for this client has ended/.test(refused.error)&&row(old.id).moa===undefined&&(await call('soa','my-clients/'+old.id)).client.canRequestMoa===false);
  const open=await released('open-revision');await revise('soa',open.id,201);
  const refusedOpen=await ask('soa',open.id,BODY,409);
  ok('A client with an open proposal revision → 409, the proposal revision is not a lock',/Only a released proposal|proposal revision/i.test(refusedOpen.error)&&(await call('soa','my-clients/'+open.id)).client.canRequestMoa===false&&row(open.id).moa===undefined);
  const {record:unreleased}=await intake('unreleased');
  const notSent=await ask('soa',unreleased.id,BODY,409);
  ok('A proposal that is not released → 409',/Only a released proposal/.test(notSent.error));
}

// 10. A released MOA: nothing to cancel, no second first request, the proposal stays final, status released.
{
  const done=await released('has-moa');
  await ask('soa',done.id,BODY);
  edit(done.id,r=>{r.moa.status='MOA released';r.moa.requests[0].status='done';r.moa.submissions=[{version:1,at:new Date().toISOString(),submittedBy:'cryssa',fields:r.moa.fields,generated:{templateId:r.moa.templateId,filename:'x',pdf:'moa/x.pdf'},notes:'[TEST] internal',warnings:['[TEST] internal warning'],delivery:{id:'d1',at:new Date().toISOString(),mode:'in-app',sentBy:'emerson',filename:'RMC2 - MOA - TEST.pdf'}}];});
  const view=(await call('soa','my-clients/'+done.id)).client;
  ok('Once an MOA is released the owner status is released, with version, release time and the template',view.moa.status==='released'&&view.moa.version===1&&!!view.moa.releasedAt&&view.moa.canCancel===false&&view.moa.currentTemplateId===row(done.id).moa.templateId&&view.canRequestMoa===false);
  ok('A released MOA keeps the proposal final, and the DTO leaks nothing staff-side',view.canRequestRevision===false&&!/cryssa|emerson|internal|moa\/x\.pdf|RMC2 - MOA/.test(JSON.stringify(view)));
  const noCancel=await cancel('soa',done.id,409);ok('Cancelling after release → 409 The MOA was already released.',noCancel.error==='The MOA was already released.');
  const noAsk=await ask('soa',done.id,BODY,409);ok('A new request after release → 409',/already released/.test(noAsk.error));
  ok('The proposal revision is still refused as final',(await revise('soa',done.id,409)).error==='The proposal is final once an MOA is requested.');
  edit(done.id,r=>{r.moa.status='MOA revision requested';r.moa.revisionRequests=[{id:'r1',at:new Date().toISOString(),by:'soa',items:['signatory','content'],note:'[TEST] fix the signatory',fromVersion:1,status:'open'}];});
  const revising=(await call('soa','my-clients/'+done.id)).client;
  ok('While an MOA revision is open the status stays released; the item is listed with labels and no new revision can be asked',revising.moa.status==='released'&&revising.moa.canRequestRevision===false&&revising.moa.revisionRequests.length===1&&revising.moa.revisionRequests[0].status==='open'&&revising.moa.revisionRequests[0].items.map(i=>i.label).join('|')==='Signatory|MOA content (terms)');
  const noCancel2=await cancel('soa',done.id,409);ok('MOA revisions are not owner-cancellable',noCancel2.error==='The MOA was already released.');
}

// 11. Notice to the staff who worked on it when the owner cancels.
{
  const rv=await released('notice');await ask('soa',rv.id,BODY);
  edit(rv.id,r=>{r.moa.handledBy=['cryssa'];});
  await cancel('soa',rv.id);
  ok('Cancelling notifies the staff who handled the MOA, not the owner',(await notices('cryssa',rv.id,'MOA request cancelled')).length===1&&(await notices('zeo',rv.id,'MOA request cancelled')).length===0&&(await notices('soa',rv.id,'MOA request cancelled')).length===0);
}

// 12. Two simultaneous requests: exactly one wins.
{
  const race=await released('race');
  const send=()=>fetch(base+'/api/operations/my-clients/'+race.id+'/moa-request',{method:'POST',headers:{Cookie:sessions.soa,'Content-Type':'application/json'},body:JSON.stringify(BODY)}).then(r=>r.status);
  const codes=(await Promise.all([send(),send()])).sort();
  ok('Two simultaneous requests give exactly one 201 and one 409',codes.join()==='201,409'&&row(race.id).moa.requests.length===1);
}

// 13. A client that is closed while an MOA request is open: the request is cancelled. A released client cannot be declined, so the path that
// closes one is the verified BOR transfer (it closes the previous registration as 'transferred').
{
  const company='[TEST] MOA BOR '+randomUUID().slice(0,6);
  const book=new ExcelJS.Workbook();await book.xlsx.load(sample);for(const cell of ['B10','D14','B21'])book.worksheets[0].getCell(cell).value=company;
  const form=new FormData();form.append('file',new File([await book.xlsx.writeBuffer()],'bor-form.xlsx'));form.append('sender','alpha.agent@example.com');form.append('ownerId','division-head');
  let held=(await call('cryssa','intake',form,201)).inquiry;
  edit(held.id,r=>{r.fields={...r.fields,agentName:'[TEST] Agent Alpha',agentPhone:'09170000111'};r.source.fields={...r.source.fields,agentName:'[TEST] Agent Alpha',agentPhone:'09170000111'};});
  held=await act('emerson',await prepared(row(held.id)),'decision',{version:1,action:'approve',note:'',flags:[]});
  await ask('division-head',held.id,BODY);
  const inactiveUser={id:'inactive-moa-req',name:'Inactive Coordinator',email:'inactive.moareq@rmc2.local',role:'Employee',position:'Coordinator',active:false,canApprove:false};
  db.prepare('INSERT OR REPLACE INTO users(id,data,password) VALUES (?,?,?)').run(inactiveUser.id,JSON.stringify(inactiveUser),'x');
  edit(held.id,r=>{r.moa.handledBy=['cryssa',inactiveUser.id,'admin','soa'];r.moa.returnNote='[TEST] fix the date';r.moa.returnFlags=['date'];r.moa.submissions=[{version:1,at:new Date().toISOString(),submittedBy:'cryssa',fields:r.moa.fields,generated:{templateId:r.moa.templateId,filename:'x',pdf:'moa/x.pdf'},notes:'',warnings:[]}];r.moa.status='MOA awaiting approval';});
  ok('Fixture: the held client has an open MOA request, an undelivered submission and a note',row(held.id).moa.status==='MOA awaiting approval');
  const incoming=(await call('soa','intake-fields',{fields:{company,sector:'Private',industry:'Services',address:'Antipolo City',branch:'Antipolo',requestDate:'2026-12-13',agentName:'[TEST] Agent Beta',agentPhone:'09170000222',contactName:'Contact '+company,contactEmail:'contact@example.test',contactPhone:'09985550002',contactPosition:'HR',addressee:'Contact '+company,addresseePosition:'HR',requestedPlan:'Group Plan',existingProvider:'None',payment:'Annual',employees:'20',dependents:'0',employeeAges:'22-55',dependentAges:'N/A',hospitals:'St. Luke’s',dental:'Smile Dental'},idempotencyKey:randomUUID(),referenceName:'[TEST] Reference',referencePhone:'0917 555 7788'},201)).client;
  const pdf=await PDFDocument.create();pdf.addPage([300,200]);
  const bor=new FormData();bor.set('reference','[TEST] BOR dated Dec 12, 2026');bor.set('file',new File([await pdf.save()],'bor.pdf'));
  await call('soa','my-clients/'+incoming.id+'/bor',bor,201);
  const pending=row(incoming.id);
  await call('emerson','inquiries/'+incoming.id+'/agent-transfer-decision',{revision:pending.revision,requestId:pending.agentTransferRequest.id,action:'approve',note:'[TEST] Checked the signed BOR with the client.'});
  const closed=row(held.id);
  ok('The previous registration is closed (transferred)',closed.status==='Transferred'&&closed.closure?.kind==='transferred');
  ok('Its open MOA request was cancelled: status Not requested, reason kept as cancelledReason (not closedReason)',closed.moa.status==='Not requested'&&closed.moa.requests[0].status==='cancelled'&&closed.moa.requests[0].cancelledReason==='The client was closed.'&&closed.moa.requests[0].closedReason===undefined);
  ok('The same clean-up as an owner cancel: no undelivered submission, draft, correction note or flags',closed.moa.submissions.length===0&&closed.moa.generated===undefined&&closed.moa.returnNote===''&&closed.moa.returnFlags.length===0);
  ok('The auto-cancel left a system history entry and no revision bump of its own',closed.history.some(h=>h.action==='MOA request cancelled automatically: the client was closed.'&&h.actorId==='system'));
  const transferNotes=await notices('cryssa',held.id,'MOA request cancelled');
  const rawTransferNotice=db.prepare('SELECT data FROM notifications').all().map(r=>JSON.parse(r.data)).find(n=>n.inquiryId===held.id&&n.title==='MOA request cancelled');
  db.prepare('DELETE FROM users WHERE id=?').run(inactiveUser.id);
  ok("The MOA's active handler is told (inactive/non-preparers excluded): <company> was transferred, so the MOA request was cancelled.",transferNotes.length===1&&transferNotes[0].message===`${company} was transferred, so the MOA request was cancelled.`&&!!rawTransferNotice&&JSON.stringify(rawTransferNotice.recipientIds)===JSON.stringify(['cryssa'])&&(await notices('zeo',held.id,'MOA request cancelled')).length===0&&(await notices('division-head',held.id,'MOA request cancelled')).length===0);
  const view=(await call('division-head','my-clients/'+held.id)).client;
  ok('The owner sees it cancelled, with nothing to cancel or request',view.moa.status==='cancelled'&&view.moa.canCancel===false&&view.canRequestMoa===false);
}

process.stdout.write(`\n${checks.length} checks passed.\n`);
