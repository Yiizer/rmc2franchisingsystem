// Heads and approving Supervisors release their own work without a second approval, and can close a revision request without changes
// (PO 2026-12-12). Run against the isolated QA server on 5190 started with RMC2_DATA_DIR=test-results/self-release/qa-data RMC2_SEED_DEMO=1
// RMC2_STAFF_IMPORT=on (fixtures are imported by staff) and RMC2_PROPOSAL_EMAIL unset (off). Fixtures are [TEST] records only.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import ExcelJS from 'exceljs';
const base=process.env.RMC2_TEST_URL||'http://127.0.0.1:5190';
if(!/^http:\/\/(127\.0\.0\.1|localhost):(5190|5194|5195)$/.test(base))throw new Error('Use an isolated localhost QA instance on port 5190, 5194 or 5195.');
const data=path.resolve(process.env.RMC2_DATA_DIR||'test-results/self-release/qa-data');
const sessions={},checks=[],tabs={};
const ok=(name,test=true)=>{assert.ok(test,name);checks.push(name);process.stdout.write('PASS '+name+'\n');};
async function call(user,route,body,expected=200){const response=await fetch(base+'/api/operations/'+route,{method:body===undefined?'GET':'POST',headers:{...(sessions[user]?{Cookie:sessions[user]}:{}),...(body instanceof FormData||body===undefined?{}:{'Content-Type':'application/json'})},body:body===undefined?undefined:body instanceof FormData?body:JSON.stringify(body)});if(route==='login'&&response.ok)sessions[user]=response.headers.get('set-cookie').split(';')[0];const value=(response.headers.get('content-type')||'').includes('json')?await response.json():Buffer.from(await response.arrayBuffer());assert.equal(response.status,expected,route+': '+(Buffer.isBuffer(value)?'':JSON.stringify(value)));return value;}
const act=async(user,record,name,extra={},expected=200)=>(await call(user,'inquiries/'+record.id+'/'+name,{revision:record.revision,...extra},expected)).inquiry;
for(const [id,email] of [['cryssa','cryssa@rmc2.local'],['emerson','emerson@rmc2.local'],['zeo','zeo@rmc2.local'],['soa','soa@rmc2.local']])await call(id,'login',{email,password:'Rmc2Local!2026'});
const db=new DatabaseSync(path.join(data,'rmc2.sqlite'));db.exec('PRAGMA busy_timeout=5000');
const row=id=>JSON.parse(db.prepare('SELECT data FROM inquiries WHERE id=?').get(id).data);
const notices=async(user,id,title)=>(await call(user,'bootstrap')).notifications.filter(n=>n.inquiryId===id&&(!title||n.title===title));
const sample=await call('cryssa','sample-form');
const NOTE='[TEST] Please change the plan for the client.';

/** A new inquiry, imported by staff; `ownerId` null leaves it unlinked. */
async function imported(label,ownerId='soa'){
  const book=new ExcelJS.Workbook();await book.xlsx.load(sample);const company='[TEST] Self '+label+' '+randomUUID().slice(0,8);
  for(const cell of ['B10','D14','B21'])book.worksheets[0].getCell(cell).value=company;
  const form=new FormData();form.append('file',new File([await book.xlsx.writeBuffer()],'self-form.xlsx'));form.append('sender',label+'.agent@example.com');if(ownerId)form.append('ownerId',ownerId);
  return (await call('cryssa','intake',form,201)).inquiry;
}
/** `who` handles the inquiry and prepares a template proposal, ready to submit or release. */
async function prepared(who,record){
  await call(who,'inquiries/'+record.id+'/activity',{tab:tabs[who]??=randomUUID(),action:'start'});
  record=(await call(who,'inquiries/'+record.id+'/save',{revision:record.revision,fields:{...record.fields,employeeAges:'25–58',dependents:'0',payment:'Annual'},templateId:'d024',customization:record.customization?{id:record.customization.id,edits:record.customization.edits}:null,notes:'',email:record.email,emailOverrides:[]})).inquiry;
  return await act(who,record,'generate');
}

// 1. A Supervisor prepares and releases their own proposal.
{
  let r=await prepared('zeo',await imported('zeo-own'));
  r=await act('zeo',r,'self-release');
  const saved=row(r.id),v1=saved.submissions[0];
  ok('A Supervisor releases their own proposal in one step',r.status==='Sent'&&v1.delivery?.mode==='in-app'&&v1.decision.actorId==='zeo'&&v1.submittedBy==='zeo'&&!!saved.protection);
  ok('The audit says there was no second approval',saved.history.some(h=>h.action==='Prepared and released proposal v1 — no second approval'));
  ok('The other approver gets a heads-up',(await notices('emerson',r.id,'Released without a second approval')).some(n=>n.message.includes('Zeo Enorasa released')));
  ok('…and no stale "awaiting approval" notice',(await notices('emerson',r.id,'Proposal awaiting approval')).length===0);
  ok('The owner gets the release',(await notices('soa',r.id,'Proposal released')).length===1);
  ok('Whoever released it gets no notice about their own release',(await notices('zeo',r.id)).every(n=>!['Proposal released','Released without a second approval'].includes(n.title)));
}
// 2. Only the Head and approving Supervisors; nothing half done when refused.
{
  const r=await prepared('cryssa',await imported('employee'));
  await act('cryssa',r,'self-release',{},403);
  ok('An Employee cannot release without approval',row(r.id).submissions.length===0&&row(r.id).status!=='Sent');
  const unowned=await prepared('emerson',await imported('no-owner',null));
  const refused=await call('emerson','inquiries/'+unowned.id+'/self-release',{revision:unowned.revision},400);
  ok('No Division Head / SOA linked → refused before anything is saved',/Assign the Division Head or SOA first/.test(refused.error)&&row(unowned.id).submissions.length===0);
  const stale=await call('emerson','inquiries/'+r.id+'/self-release',{revision:r.revision-1},409);ok('A stale revision is refused',!!stale.error);
}
// 3. A Supervisor edits an Employee's submitted proposal and releases it.
let released;
{
  let r=await prepared('cryssa',await imported('edited'));
  r=await act('cryssa',r,'submit');
  await call('cryssa','inquiries/'+r.id+'/activity',{tab:tabs.cryssa,action:'leave'});
  r=await act('zeo',r,'begin-review-edit',{version:1});
  r=await prepared('zeo',{...r,fields:{...r.fields,addressee:'[TEST] Edited Addressee'}});
  r=await act('zeo',r,'self-release');
  const saved=row(r.id),v2=saved.submissions.at(-1);
  ok('Save & release: the edited version is released at once',r.status==='Sent'&&saved.submissions.length===2&&v2.supervisorRevision?.by==='zeo'&&v2.submittedBy==='cryssa'&&v2.decision.actorId==='zeo'&&v2.delivery?.mode==='in-app');
  ok('The audit says it was edited and released without a second approval',saved.history.some(h=>h.action==='Edited and released proposal v2 — no second approval'));
  ok('The preparer is told their proposal was edited and released',(await notices('cryssa',r.id,'Your proposal was edited and released')).length===1);
  ok('The Head gets the heads-up',(await notices('emerson',r.id,'Released without a second approval')).length===1);
  released=r;
}
// 4. An Employee's proposal approved by the Head is an ordinary approval.
{
  let r=await prepared('cryssa',await imported('ordinary'));r=await act('cryssa',r,'submit');
  r=await act('emerson',r,'decision',{version:1,action:'approve',note:'',flags:[]});
  ok('Approving someone else\'s proposal stays an ordinary approval',r.status==='Sent'&&row(r.id).history.some(h=>h.action==='Approved proposal v1')&&(await notices('zeo',r.id,'Released without a second approval')).length===0);
}
// 5. Closing a revision request without changes.
{
  const templates=(await call('soa','my-templates')).templates,wanted=templates.find(t=>t.id!=='d024');
  let asked=(await call('soa','my-clients/'+released.id+'/revision-request',{items:['template'],note:NOTE,templateId:wanted.id},201)).client;
  ok('Fixture: the owner asked for a different template',asked.status==='Revision requested'&&row(released.id).templateId===wanted.id);
  let r=row(released.id);
  await call('cryssa','inquiries/'+r.id+'/close-revision',{revision:r.revision,reason:'[TEST] The current plan already fits.'},403);
  await call('zeo','inquiries/'+r.id+'/close-revision',{revision:r.revision,reason:'short'},400);
  ok('Only the Head or an approving Supervisor, with a reason of 10+ characters',row(r.id).status==='Revision requested');
  await call('cryssa','inquiries/'+r.id+'/activity',{tab:tabs.cryssa,action:'start'});
  const held=await call('zeo','inquiries/'+r.id+'/close-revision',{revision:row(r.id).revision,reason:'[TEST] The current plan already fits.'},423);
  ok('Refused while a colleague is handling the inquiry',/colleague is handling/.test(held.error));
  await call('cryssa','inquiries/'+r.id+'/activity',{tab:tabs.cryssa,action:'leave'});
  const reason='[TEST] The current plan already fits the client’s budget.';
  r=(await call('emerson','inquiries/'+r.id+'/close-revision',{revision:row(r.id).revision,reason})).inquiry;
  const saved=row(r.id),closed=saved.revisionRequests.at(-1);
  ok('Closed: back to Released with the same proposal and protection',r.status==='Sent'&&closed.status==='closed'&&closed.closedBy==='emerson'&&closed.closedReason===reason&&saved.submissions.length===2&&saved.protection.expiresAt===row(released.id).protection.expiresAt);
  ok('The preselected template goes back to the released one',saved.templateId==='d024'&&!saved.preferredTemplateId);
  ok('The owner is told why',(await notices('soa',r.id,'Revision request closed')).some(n=>n.message.includes(reason)));
  const client=(await call('soa','my-clients/'+r.id)).client;
  ok('The owner sees it closed with the reason and Released again',client.status==='Released'&&client.revisionRequests[0].status==='closed'&&client.revisionRequests[0].closedReason===reason&&!!client.revisionRequests[0].doneAt&&client.canRequestRevision===true);
  ok('The audit records the close',saved.history.some(h=>h.action.startsWith('Closed the revision request without changes (v2 stays released)')));
  await call('soa','my-clients/'+r.id+'/revision-request',{items:['address'],note:NOTE},201);
  ok('The owner can ask again',row(r.id).status==='Revision requested');
  // A revised version already submitted → the close is refused.
  let w=row(r.id);w=await prepared('cryssa',w);w=await act('cryssa',w,'submit');
  const pending=await call('zeo','inquiries/'+w.id+'/close-revision',{revision:w.revision,reason:'[TEST] No change needed after all.'},409);
  ok('Refused while a revised version waits for approval',/already submitted/.test(pending.error)&&row(w.id).status==='Awaiting approval');
  await call('zeo','inquiries/'+w.id+'/close-revision',{revision:w.revision-1,reason:'[TEST] No change needed after all.'},409);
}
// 6. Screens (source checks).
{
  const ws=readFileSync('app/operations-workspace.tsx','utf8'),status=readFileSync('app/operations-submission-status.tsx','utf8'),settings=readFileSync('app/operations-settings.tsx','utf8');
  ok('Approvers see Release to Division Head / SOA and Save & release, behind a confirmation',/'Release to Division Head \/ SOA'/.test(ws)&&/'Save & release'/.test(ws)&&/selfReleaser\?setReleaseOpen\(true\):submit\(\)/.test(ws)&&/without a second approval/.test(ws));
  ok('Employees still send to a supervisor',/selfReleaser\?releaseLabel:'Send to supervisor'/.test(ws));
  ok('The revision banner offers Close without changes to approvers',/user\.canApprove&&record\.status==='Revision requested'&&[\s\S]*Close without changes/.test(ws));
  ok('The status panel shows Filed by while proposal email is off',/emailOn\?<div><dt>Agent email<\/dt>[\s\S]*<dt>Filed by<\/dt>/.test(status));
  ok('Settings shows email templates only while proposal email is on',/emailOn && canUseEmailTemplates\(user\)/.test(settings)&&!/Message templates/.test(settings));
}
db.close();
process.stdout.write(`\n${checks.length} checks passed.\n`);
