// Revision requests from the owner (PO 2026-12-10). Run against the isolated QA server on 5190 started with
// RMC2_DATA_DIR=test-results/revision-requests/qa-data RMC2_SEED_DEMO=1 RMC2_STAFF_IMPORT=on and RMC2_PROPOSAL_EMAIL unset (off). Fixtures are [TEST] records only.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import ExcelJS from 'exceljs';
const base=process.env.RMC2_TEST_URL||'http://127.0.0.1:5190';
if(!/^http:\/\/(127\.0\.0\.1|localhost):(5190|5194|5195)$/.test(base))throw new Error('Use an isolated localhost QA instance on port 5190, 5194 or 5195.');
const data=path.resolve(process.env.RMC2_DATA_DIR||'test-results/revision-requests/qa-data');
const sessions={},checks=[],tabs={};
const ok=(name,test=true)=>{assert.ok(test,name);checks.push(name);process.stdout.write('PASS '+name+'\n');};
async function call(user,route,body,expected=200){const response=await fetch(base+'/api/operations/'+route,{method:body===undefined?'GET':'POST',headers:{...(sessions[user]?{Cookie:sessions[user]}:{}),...(body instanceof FormData||body===undefined?{}:{'Content-Type':'application/json'})},body:body===undefined?undefined:body instanceof FormData?body:JSON.stringify(body)});if(route==='login'&&response.ok)sessions[user]=response.headers.get('set-cookie').split(';')[0];const value=(response.headers.get('content-type')||'').includes('json')?await response.json():Buffer.from(await response.arrayBuffer());assert.equal(response.status,expected,route+': '+(Buffer.isBuffer(value)?'':JSON.stringify(value)));return value;}
const act=async(user,record,name,extra={},expected=200)=>(await call(user,'inquiries/'+record.id+'/'+name,{revision:record.revision,...extra},expected)).inquiry;
let db;
const row=id=>JSON.parse(db.prepare('SELECT data FROM inquiries WHERE id=?').get(id).data);
const edit=(id,change)=>{const rec=row(id);change(rec);db.prepare('UPDATE inquiries SET data=? WHERE id=?').run(JSON.stringify(rec),id);};
const ask=(user,id,body,expected=201)=>call(user,'my-clients/'+id+'/revision-request',body,expected);
const NOTE='Please correct the client name and the plan.';
const ALREADY='A revision request for this client is already open.';

const logins={cryssa:'cryssa@rmc2.local',emerson:'emerson@rmc2.local',zeo:'zeo@rmc2.local',soa:'soa@rmc2.local','division-head':'divisionhead@rmc2.local'};
for(const [id,email] of Object.entries(logins))await call(id,'login',{email,password:'Rmc2Local!2026'});
db=new DatabaseSync(path.join(data,'rmc2.sqlite'));db.exec('PRAGMA busy_timeout=5000');
const sample=await call('cryssa','sample-form');
async function submitted(label,ownerId='soa'){
  const book=new ExcelJS.Workbook();await book.xlsx.load(sample);const company='[TEST] Revision '+label+' '+randomUUID();
  for(const cell of ['B10','D14','B21'])book.worksheets[0].getCell(cell).value=company;
  const form=new FormData();form.append('file',new File([await book.xlsx.writeBuffer()],'revision-form.xlsx'));form.append('sender',label+'.agent@example.com');form.append('ownerId',ownerId);
  let record=(await call('cryssa','intake',form,201)).inquiry;
  await call('cryssa','inquiries/'+record.id+'/activity',{tab:tabs.cryssa??=randomUUID(),action:'start'});
  record=(await call('cryssa','inquiries/'+record.id+'/save',{revision:record.revision,fields:{...record.fields,employeeAges:'25–58',dependents:'0',payment:'Annual'},templateId:'d024',notes:'',email:record.email,emailOverrides:[]})).inquiry;
  record=await act('cryssa',record,'generate');return await act('cryssa',record,'submit');
}
const released=async(label,ownerId)=>{const record=await submitted(label,ownerId);return await act('emerson',record,'decision',{version:1,action:'approve',note:'',flags:[]});};
const pdfOf=async(user,id)=>{const response=await fetch(base+'/api/operations/my-clients/'+id+'/proposal',{headers:{Cookie:sessions[user]}});return {status:response.status,bytes:Buffer.from(await response.arrayBuffer())};};
const archivesIds=async(filter)=>(await call('emerson','workspace?view=Archives'+(filter?'&filter='+encodeURIComponent(filter):''))).inquiries.map(item=>item.id);
const listIds=async(filter)=>(await call('emerson','workspace?view=Inquiries&filter='+encodeURIComponent(filter))).inquiries.map(item=>item.id);

// 1. The owner requests a revision.
let rec=await released('main');
ok('Fixture: released, owner can request a revision',rec.status==='Sent'&&(await call('soa','my-clients/'+rec.id)).client.canRequestRevision===true);
ok('Fixture: the released proposal is in Archives › Released',(await archivesIds('Released')).includes(rec.id));
const pdf1=await pdfOf('soa',rec.id);ok('Fixture: the owner opens the released PDF',pdf1.status===200&&pdf1.bytes.length>1000);
const expiresBefore=rec.protection.expiresAt;
const otherTemplate=(await call('soa','my-templates')).templates.find(t=>t.id!=='d024'); // "Different template / plan" needs a pick other than the released one (D024)
assert.ok(otherTemplate,'another active template exists');
const asked=await ask('soa',rec.id,{items:['company','content','template'],note:NOTE,templateId:otherTemplate.id});
let after=row(rec.id);
ok('Owner requests a revision: status Revision requested, one open request with the ticked items',after.status==='Revision requested'&&after.revisionRequests.length===1&&after.revisionRequests[0].status==='open'&&JSON.stringify(after.revisionRequests[0].items)==='["company","content","template"]'&&after.revisionRequests[0].note===NOTE&&after.revisionRequests[0].fromVersion===1&&after.revisionRequests[0].by==='soa');
ok('The response is the owner client: status label, request listed with labels, no new request allowed',asked.client.status==='Revision requested'&&asked.client.canRequestRevision===false&&asked.client.revisionRequests[0].items.map(i=>i.label).join('|')==='Account name|Proposal content|Different template / plan'&&!('by' in asked.client.revisionRequests[0]));
ok('The audit trail lists the ticked labels',after.history.some(h=>/Revision requested on v1: Account name, Proposal content, Different template \/ plan/.test(h.action)&&h.actorId==='soa'));
ok('Protection is untouched: same expiresAt, same start',after.protection.expiresAt===expiresBefore&&after.protection.startedAt===rec.protection.startedAt);
const staffNotice=n=>n.inquiryId===rec.id&&n.title==='Revision requested'&&n.message.includes('Account name, Proposal content, Different template / plan')&&n.message.includes(NOTE);
ok('The preparer is notified (labels and note)',(await call('cryssa','bootstrap')).notifications.some(staffNotice));
ok('The handler who approved is notified too',(await call('emerson','bootstrap')).notifications.some(staffNotice));
ok('The owner gets no notice of their own request',!(await call('soa','bootstrap')).notifications.some(n=>n.inquiryId===rec.id&&n.title==='Revision requested'));
ok('The owner list shows Revision requested',(await call('soa','my-clients')).clients.find(c=>c.id===rec.id).status==='Revision requested');

// 2. Not in Archives while open; counts as to-prepare.
ok('Not in Archives while open',!(await archivesIds()).includes(rec.id)&&!(await archivesIds('Released')).includes(rec.id));
ok('Back in the active lists, counted as to-prepare',(await listIds('To prepare')).includes(rec.id));
const counts=(await call('emerson','workspace?view=Inquiries')).tabCounts;
const preparingNow=(await call('emerson','workspace?view=Inquiries&filter=To%20prepare')).inquiries.length;
ok('The To prepare tab count includes it',counts.toPrepare>=1&&counts.toPrepare===(await call('emerson','workspace?view=Inquiries&filter=To%20prepare')).pagination.total&&preparingNow>=1);

const declined=await call('emerson','inquiries/'+rec.id+'/decline',{revision:row(rec.id).revision,reason:'[TEST] decline attempt on a revision'},409);
ok('A client with an open revision request cannot be declined as a new request',/cannot be declined/.test(JSON.stringify(declined))&&row(rec.id).status==='Revision requested');

// 3. A second open request is refused; nothing changed.
const second=await ask('soa',rec.id,{items:['address'],note:NOTE},409);
ok('Second open request → 409 A revision request for this client is already open.',second.error===ALREADY||JSON.stringify(second).includes(ALREADY));
ok('The refused request changed nothing',row(rec.id).revisionRequests.length===1);

// 4. The preparer handles it and re-submits; the owner keeps the old PDF the whole time.
await call('cryssa','inquiries/'+rec.id+'/activity',{tab:tabs.cryssa,action:'start'});
let work=row(rec.id);
ok('Fixture: a staff-imported record linked to an owner, form agentEmail differs from the registered owner email',work.fields.agentEmail!==work.protection.agentEmail&&work.protection.agentEmail==='soa@rmc2.local');
work=(await call('cryssa','inquiries/'+rec.id+'/save',{revision:work.revision,fields:{...work.fields,addressee:'[TEST] Revised Addressee',employeeAges:'25–58',dependents:'0',payment:'Annual'},templateId:'d024',notes:'',email:work.email,emailOverrides:[]})).inquiry;
ok('A revision on a staff-linked record saves (the owner account is the registered agent) and re-releases below; the preparer can start handling and edit it',work.status==='Revision requested'&&work.fields.addressee==='[TEST] Revised Addressee');
const details=await call('cryssa','inquiries/'+rec.id+'/request-details',{revision:work.revision,items:['contactEmail'],note:''},200);
ok('The staff details request still works on it, and stays open for the owner',!!details.inquiry&&(await call('soa','my-clients/'+rec.id)).client.detailsRequest!==null);
work=details.inquiry;
work=await act('cryssa',work,'generate');
ok('Generating keeps the open request and the Sent-era delivery',row(rec.id).revisionRequests[0].status==='open'&&row(rec.id).submissions.length===1);
work=await act('cryssa',work,'submit');
ok('Submitted for approval with a second, undelivered version',work.status==='Awaiting approval'&&work.submissions.length===2&&!work.submissions[1].delivery&&work.revisionRequests[0].status==='open');
ok('Still not in Archives while awaiting approval',!(await archivesIds()).includes(rec.id));
const pdfOpen=await pdfOf('soa',rec.id);
ok('Owner still downloads the old PDF while open',pdfOpen.status===200&&pdfOpen.bytes.equals(pdf1.bytes));
ok('The owner still sees Revision requested while it awaits approval',(await call('soa','my-clients/'+rec.id)).client.status==='Revision requested');

// 5. Re-release closes the request and keeps protection.
work=await act('emerson',work,'decision',{version:2,action:'approve',note:'',flags:[]});
after=row(rec.id);
ok('Re-release closes the request: done, doneVersion 2',work.status==='Sent'&&after.revisionRequests[0].status==='done'&&after.revisionRequests[0].doneVersion===2&&!!after.revisionRequests[0].doneAt);
ok('Re-release keeps protection.expiresAt',after.protection.expiresAt===expiresBefore);
ok('The re-release notice says Revised proposal',(await call('soa','bootstrap')).notifications.some(n=>n.inquiryId===rec.id&&n.title==='Proposal released'&&/^Revised proposal v2/.test(n.message)));
ok('The audit trail says the request was closed',after.history.some(h=>/Released proposal v2 in the owner portal — revision request closed/.test(h.action)));
ok('Back in Archives › Released after re-release',(await archivesIds('Released')).includes(rec.id)&&!(await listIds('To prepare')).includes(rec.id));
const pdf2=await pdfOf('soa',rec.id);
ok('The owner now gets the new PDF',pdf2.status===200&&!pdf2.bytes.equals(pdf1.bytes));
const view=(await call('soa','my-clients/'+rec.id)).client;
ok('Owner view: Released, history shows the done request, a new one is allowed',view.status==='Released'&&view.canRequestRevision===true&&view.revisionRequests.length===1&&view.revisionRequests[0].status==='done'&&view.revisionRequests[0].doneVersion===2);
await ask('soa',rec.id,{items:['address'],note:'Address is wrong, please fix it.'});
ok('A new request can follow a closed one',row(rec.id).revisionRequests.length===2&&row(rec.id).revisionRequests[1].status==='open');

// 6. Expired protection and non-released records → 409.
{
  const old=await released('expired');
  edit(old.id,r=>{const day=86400000;r.protection={...r.protection,startedAt:new Date(Date.now()-40*day).toISOString(),activityAt:new Date(Date.now()-40*day).toISOString(),expiresAt:new Date(Date.now()-10*day).toISOString()};});
  const refused=await ask('soa',old.id,{items:['company'],note:NOTE},409);
  ok('Expired protection → 409',/Protection for this client has ended/.test(JSON.stringify(refused))&&row(old.id).status==='Sent'&&!row(old.id).revisionRequests);
  ok('canRequestRevision is false once protection has ended',(await call('soa','my-clients/'+old.id)).client.canRequestRevision===false);
  const awaiting=await submitted('awaiting');
  const notReleased=await ask('soa',awaiting.id,{items:['company'],note:NOTE},409);
  ok('A proposal that is not released cannot be revised → 409',/Only a released proposal/.test(JSON.stringify(notReleased)));
}

// 6b. A request open when protection lapses reads as lapsed to the owner.
{
  const lapsing=await released('lapsing');
  await ask('soa',lapsing.id,{items:['company'],note:NOTE});
  ok('Fixture: open request, owner status Revision requested',(await call('soa','my-clients/'+lapsing.id)).client.status==='Revision requested');
  edit(lapsing.id,r=>{const day=86400000;r.protection={...r.protection,expiresAt:new Date(Date.now()-day).toISOString()};});
  const lapsedView=(await call('soa','my-clients/'+lapsing.id)).client;
  ok('A request open when protection lapses shows as lapsed; status is Protection expired; no new request',lapsedView.revisionRequests[0].status==='lapsed'&&lapsedView.status==='Protection expired'&&lapsedView.canRequestRevision===false);
  const staffView=await call('emerson','workspace?view=Inquiry%20Workspace&selected='+lapsing.id);
  ok('Staff see the inquiry as archived (the banner is gated on that)',staffView.clientStates[lapsing.id].state==='archived');
}
// 6c. Two simultaneous requests: exactly one wins.
{
  const race=await released('race');
  const send=()=>fetch(base+'/api/operations/my-clients/'+race.id+'/revision-request',{method:'POST',headers:{Cookie:sessions.soa,'Content-Type':'application/json'},body:JSON.stringify({items:['address'],note:NOTE})}).then(r=>r.status);
  const codes=(await Promise.all([send(),send()])).sort();
  ok('Two simultaneous revision requests give exactly one 201 and one 409',codes.join()==='201,409'&&row(race.id).revisionRequests.length===1);
}

// 7. Ownership: another division's SOA → 404, staff → 403, Division Head of the SOA's division may act.
{
  const other=await released('foreign');
  edit(other.id,r=>{r.ownerId='some-other-division-soa';r.ownerAgent={name:'Other SOA',email:'other@example.test',phone:''};});
  const refused=await ask('soa',other.id,{items:['company'],note:NOTE},404);
  ok("Other division's SOA → 404",refused.error==='Not found'&&!row(other.id).revisionRequests&&row(other.id).status==='Sent');
  ok('A client that does not exist looks the same (404)',(await ask('soa','INQ-0000-00000',{items:['company'],note:NOTE},404)).error==='Not found');
  const mine=await released('staff-403');
  for(const who of ['cryssa','emerson','zeo'])await ask(who,mine.id,{items:['company'],note:NOTE},403);
  ok('Staff role → 403',row(mine.id).status==='Sent'&&!row(mine.id).revisionRequests);
  const dhClient=await released('division-head');
  const byHead=await ask('division-head',dhClient.id,{items:['agentName'],note:'The agent name is spelled wrong.'});
  const dhRow=row(dhClient.id);
  ok('The notice says the Division Head asked on behalf of the SOA',(await call('cryssa','bootstrap')).notifications.some(n=>n.inquiryId===dhClient.id&&n.title==='Revision requested'&&/on behalf of SOA/.test(n.message)));
  ok("The Division Head of the SOA's division may request, on behalf of the SOA",dhRow.status==='Revision requested'&&dhRow.revisionRequests[0].by==='division-head'&&dhRow.history.some(h=>/Revision requested on behalf of SOA on v1: Agent name/.test(h.action))&&byHead.client.status==='Revision requested');
  ok('The owner SOA sees it too',(await call('soa','my-clients/'+dhClient.id)).client.revisionRequests.length===1);
}

// 8. Validation → 400, nothing written.
{
  const fresh=await released('validation'),bad=[
    ['no items',{items:[],note:NOTE}],['missing items',{note:NOTE}],['unknown item',{items:['salary'],note:NOTE}],['duplicate items',{items:['company','company'],note:NOTE}],
    ['short note',{items:['company'],note:'too short'}],['blank note',{items:['company'],note:'            '}],['missing note',{items:['company']}],['note over 2000',{items:['company'],note:'x'.repeat(2001)}],['extra field',{items:['company'],note:NOTE,status:'Sent'}],
  ];
  for(const [name,body] of bad){const refused=await ask('soa',fresh.id,body,400);assert.ok(refused.error,name);}
  ok('Empty items, bad items or a note outside 10–2000 characters → 400',row(fresh.id).status==='Sent'&&!row(fresh.id).revisionRequests);
  const anyTemplate=(await call('soa','my-templates')).templates.find(t=>t.id!=='d024');
  await ask('soa',fresh.id,{items:['proposalDate','addresseeTitle','addressee','addresseePosition','company','address','agentName','agentPhone','content','template'],note:'x'.repeat(2000),templateId:anyTemplate.id});
  ok('All ten items and a 2000-character note are accepted',row(fresh.id).revisionRequests[0].items.length===10&&row(fresh.id).revisionRequests[0].note.length===2000);
}

// 9. "Different template / plan": the owner picks a template by name and description (PO 2026-12-11).
{
  const listed=(await call('soa','my-templates')).templates;
  ok('The owner picks from names, families, variants and descriptions only',listed.length>=2&&listed.every(t=>Object.keys(t).sort().join()==='description,family,id,name,variant'));
  const wanted=listed.find(t=>t.id!=='d024')||listed[1];
  const pick=await released('template-pick');
  for(const [label,body,message] of [
    ['template ticked, none chosen',{items:['template'],note:NOTE},'Choose the template you want.'],
    ['a template without the box ticked',{items:['address'],note:NOTE,templateId:wanted.id},'Tick Different template / plan to choose a template.'],
    ['an unknown template',{items:['template'],note:NOTE,templateId:'no-such-template'},'Choose one of the listed templates.'],
    ['the template of the current proposal',{items:['template'],note:NOTE,templateId:'d024'},'That is the template of the current proposal.'],
  ]){const refused=await ask('soa',pick.id,body,400);ok('Different template refused: '+label,JSON.stringify(refused).includes(message)&&row(pick.id).status==='Sent'&&!row(pick.id).revisionRequests);}
  const inactive=(await call('emerson','bootstrap')).templates.find(t=>t.active===false);
  assert.ok(inactive,'the catalog has an inactive template to test with (D091-D093 are retired)');
  await ask('soa',pick.id,{items:['template'],note:NOTE,templateId:inactive.id},400);ok('An inactive template is refused',!row(pick.id).revisionRequests&&!listed.some(t=>t.id===inactive.id));
  ok('The owner learns which template is current',(await call('soa','my-clients/'+pick.id)).client.currentTemplateId==='d024');
  const client=(await ask('soa',pick.id,{items:['template','content'],note:NOTE,templateId:wanted.id})).client;
  const saved=row(pick.id),request=saved.revisionRequests.at(-1);
  ok('The request keeps the picked template',request.templateId===wanted.id&&request.templateName===wanted.name);
  ok('It is preselected for staff as the owner\'s choice',saved.templateId===wanted.id&&saved.preferredTemplateId===wanted.id);
  ok('The audit names the template',saved.history.some(h=>h.action.includes('Different template / plan ('+wanted.name+')')));
  ok('The owner sees the template in their request history',client.revisionRequests[0].template===wanted.name);
  ok('The preparer is told which template',(await call('cryssa','bootstrap')).notifications.some(n=>n.inquiryId===pick.id&&n.title==='Revision requested'&&n.message.includes(wanted.name)));
  ok('The released proposal is untouched until the new version is released',(await pdfOf('soa',pick.id)).status===200&&saved.submissions.at(-1).generated.templateId==='d024');
}
const sources={revision:readFileSync('app/operations-owner-revision.tsx','utf8'),entry:readFileSync('app/operations-inquiry-entry.tsx','utf8'),picker:readFileSync('app/operations-owner-template-picker.tsx','utf8')};
ok('Owners pick templates from cards, not a list: no preview, customize or file links',/OwnerTemplatePicker/.test(sources.revision)&&/OwnerTemplatePicker allowNone/.test(sources.entry)&&!/<select[^>]*preferred/i.test(sources.entry)&&!/Preview|Customize|href=/.test(sources.picker));
process.stdout.write(`\n${checks.length} checks passed.\n`);
