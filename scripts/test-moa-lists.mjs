// MOA flow Task 5: MOA work on the staff lists, and an approver closing a request without an MOA. Isolated QA server only (never .data, never online):
//   rm -rf test-results/moa-lists/qa-data; RMC2_DATA_DIR=$PWD/test-results/moa-lists/qa-data RMC2_SEED_DEMO=1 RMC2_STAFF_IMPORT=on node node_modules/next/dist/bin/next dev -p 5195 -H 127.0.0.1
//   RMC2_TEST_URL=http://127.0.0.1:5195 node scripts/test-moa-lists.mjs
// RMC2_PROPOSAL_EMAIL must be unset (off). Fixtures are [TEST] records only. Screenshots go to test-results/moa-lists/.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import ExcelJS from 'exceljs';
import { chromium } from 'playwright-core';
import { pathToFileURL } from 'node:url';
import { register } from 'tsx/esm/api';
const base=process.env.RMC2_TEST_URL||'http://127.0.0.1:5195';
if(!/^http:\/\/(127\.0\.0\.1|localhost):(5190|5194|5195)$/.test(base))throw new Error('Use an isolated localhost QA instance on port 5190, 5194 or 5195.');
const data=path.resolve(process.env.RMC2_DATA_DIR||'test-results/moa-lists/qa-data');
if(!data.includes(path.sep+'test-results'+path.sep))throw new Error('The data directory must be inside test-results/.');
const shots='test-results/moa-lists';mkdirSync(shots,{recursive:true});
const PASSWORD='Rmc2Local!2026';
const sessions={},checks=[],tabs={};
const ok=(name,test=true)=>{assert.ok(test,name);checks.push(name);process.stdout.write('PASS '+name+'\n');};
async function call(user,route,body,expected=200){const response=await fetch(base+'/api/operations/'+route,{method:body===undefined?'GET':'POST',headers:{...(sessions[user]?{Cookie:sessions[user]}:{}),...(body instanceof FormData||body===undefined?{}:{'Content-Type':'application/json'})},body:body===undefined?undefined:body instanceof FormData?body:JSON.stringify(body)});if(route==='login'&&response.ok)sessions[user]=response.headers.get('set-cookie').split(';')[0];const value=(response.headers.get('content-type')||'').includes('json')?await response.json():Buffer.from(await response.arrayBuffer());assert.equal(response.status,expected,route+': '+(Buffer.isBuffer(value)?'':JSON.stringify(value)));return value;}
const act=async(user,record,name,extra={},expected=200)=>(await call(user,'inquiries/'+record.id+'/'+name,{revision:record.revision,...extra},expected)).inquiry;
let db;
const row=id=>JSON.parse(db.prepare('SELECT data FROM inquiries WHERE id=?').get(id).data);
const edit=(id,change)=>{const rec=row(id);change(rec);db.prepare('UPDATE inquiries SET data=? WHERE id=?').run(JSON.stringify(rec),id);};
const ask=(user,id,expected=201)=>call(user,'my-clients/'+id+'/moa-request',BODY,expected);
const close=(user,id,body,expected=200)=>call(user,'inquiries/'+id+'/moa/close-request',body,expected);
const BODY={signatory:'[TEST] Juan Dela Cruz',designation:'[TEST] President',effectiveDate:'',note:''};
const REASON='Client is not ready yet';
const day=86400000,iso=offset=>new Date(Date.now()+offset).toISOString();
const view=(user,params)=>call(user,'workspace?'+new URLSearchParams(params));
const ids=async(user,params)=>(await view(user,params)).inquiries.map(item=>item.id);
const summaryOf=async(user,params,id)=>(await view(user,params)).inquiries.find(item=>item.id===id);
const partition=async()=>{const c=(await view('emerson',{view:'Archives'})).tabCounts;return c.released+c.declined+c.expired+c.transferred===c.archived;};
const notices=async(user,id,title)=>(await call(user,'bootstrap')).notifications.filter(n=>n.inquiryId===id&&(!title||n.title===title));
const login=user=>call(user,'login',{email:user==='division-head'?'divisionhead@rmc2.local':user+'@rmc2.local',password:PASSWORD});

for(const user of ['cryssa','emerson','zeo','soa'])await login(user);
db=new DatabaseSync(path.join(data,'rmc2.sqlite'));db.exec('PRAGMA busy_timeout=5000');
const outboxBefore=db.prepare('SELECT COUNT(*) n FROM outbox').get().n;
const sample=await call('cryssa','sample-form');
const intake=async label=>{
  const book=new ExcelJS.Workbook();await book.xlsx.load(sample);const company='[TEST] MOA lists '+label+' '+randomUUID().slice(0,6);
  for(const cell of ['B10','D14','B21'])book.worksheets[0].getCell(cell).value=company;
  book.worksheets[0].getCell('G7').value='0917'+String(Math.floor(1000000+Math.random()*8999999));
  const form=new FormData();form.append('file',new File([await book.xlsx.writeBuffer()],'moa-lists.xlsx'));form.append('sender',label.replace(/\W/g,'')+'.'+randomUUID().slice(0,6)+'@example.test');form.append('ownerId','soa');
  return (await call('cryssa','intake',form,201)).inquiry;
};
async function submitted(record){
  await call('cryssa','inquiries/'+record.id+'/activity',{tab:tabs.cryssa??=randomUUID(),action:'start'});
  record=(await call('cryssa','inquiries/'+record.id+'/save',{revision:record.revision,fields:{...record.fields,employeeAges:'25–58',dependents:'0',payment:'Annual'},templateId:'d024',notes:'',email:record.email,emailOverrides:[]})).inquiry;
  record=await act('cryssa',record,'generate');const done=await act('cryssa',record,'submit');
  await call('cryssa','inquiries/'+record.id+'/activity',{tab:tabs.cryssa,action:'leave'});
  return done;
}
const released=async label=>act('emerson',await submitted(await intake(label)),'decision',{version:1,action:'approve',note:'',flags:[]});
const startMoa=(user,id)=>call(user,'inquiries/'+id+'/activity',{tab:tabs[user]??=randomUUID(),action:'start'});
const leaveMoa=(user,id)=>call(user,'inquiries/'+id+'/activity',{tab:tabs[user]??=randomUUID(),action:'leave'});
const moaAct=(user,id,action,extra={},expected=200)=>call(user,'inquiries/'+id+'/moa/'+action,{revision:row(id).revision,...extra},expected);
async function submitMoaFlow(user,id){
  await startMoa(user,id);
  const current=row(id);
  await moaAct(user,id,'save',{fields:current.moa.fields,templateId:current.moa.templateId});
  await moaAct(user,id,'generate');
  return (await moaAct(user,id,'submit')).inquiry;
}

// 1. A released client sits in Archives › Released; after the owner's MOA request it is live work: Inquiries, To prepare, filter MOA; never Archives.
const main=await released('main');
ok('Fixture: a released client is in Archives › Released, with moaStatus Not requested on its summary',(await ids('emerson',{view:'Archives',filter:'Released'})).includes(main.id)&&(await summaryOf('emerson',{view:'Archives',filter:'Released'},main.id)).moaStatus==='Not requested');
const before=await view('emerson',{view:'Dashboard'}),tabsBefore=(await view('emerson',{view:'Inquiries'})).tabCounts;
await ask('soa',main.id);
const all=await view('emerson',{view:'Inquiries'});
const mainRow=all.inquiries.find(item=>item.id===main.id);
ok('After the request it is in Inquiries with summary moaStatus MOA requested (the proposal stays Sent)',!!mainRow&&mainRow.moaStatus==='MOA requested'&&mainRow.status==='Sent');
ok('It is no longer in Archives (All or Released)',!(await ids('emerson',{view:'Archives'})).includes(main.id)&&!(await ids('emerson',{view:'Archives',filter:'Released'})).includes(main.id));
ok('filter=MOA finds it',(await ids('emerson',{view:'Inquiries',filter:'MOA'})).includes(main.id));
ok('filter=To prepare finds it',(await ids('emerson',{view:'Inquiries',filter:'To prepare'})).includes(main.id));
ok('Tab counts: To prepare and MOA count it; MOA count = filter=MOA rows',all.tabCounts.toPrepare===tabsBefore.toPrepare+1&&all.tabCounts.moa===tabsBefore.moa+1&&all.tabCounts.moa===(await view('emerson',{view:'Inquiries',filter:'MOA'})).pagination.total);
const dash=await view('emerson',{view:'Dashboard'});
ok('Dashboard: the To prepare stat counts it and the queue needs attention for it',dash.stats['To prepare']===before.stats['To prepare']+1&&dash.attentionCount===before.attentionCount+1);
ok('The Archives partition still adds up',await partition());

// 2. Protection expires mid-MOA: still live work (Inquiries, To prepare), still not Archives, partition holds.
const expire=id=>edit(id,r=>{r.protection={...r.protection,startedAt:iso(-40*day),activityAt:iso(-40*day),expiresAt:iso(-10*day)};});
expire(main.id);
const expiredView=await view('emerson',{view:'Inquiries'});
ok('Fixture: the backdated client is archived by its client state',expiredView.clientStates[main.id]?.state==='archived');
ok('An expired client with an active MOA is still in Inquiries and To prepare',expiredView.inquiries.some(item=>item.id===main.id)&&(await ids('emerson',{view:'Inquiries',filter:'To prepare'})).includes(main.id));
ok('…and not in Archives (All, Released or Expired)',!(await ids('emerson',{view:'Archives'})).includes(main.id)&&!(await ids('emerson',{view:'Archives',filter:'Expired'})).includes(main.id));
ok('The Archives partition still adds up with an expired active MOA',await partition());

// 3. MOA awaiting approval: the Approval Queue (approvers only), sorted by the MOA submission; filter Awaiting approval; pendingCount; dashboard stat.
const waiting=await released('awaiting');await ask('soa',waiting.id);
const fresh=await submitted(await intake('queue'));
const queueBefore=await view('emerson',{view:'Approval Queue'});
await submitMoaFlow('cryssa',waiting.id);
const queue=await view('emerson',{view:'Approval Queue'}),queueIds=queue.inquiries.map(item=>item.id);
const waitingRow=queue.inquiries.find(item=>item.id===waiting.id);
ok('MOA awaiting approval is in the Head\'s Approval Queue with moaSubmittedAt and moaPreparedBy',!!waitingRow&&waitingRow.moaStatus==='MOA awaiting approval'&&waitingRow.moaSubmittedAt===row(waiting.id).moa.submissions[0].at&&waitingRow.moaPreparedBy==='cryssa');
ok('The queue sorts it by its MOA submission (after a proposal submitted before it), not by its older proposal',queueIds.indexOf(fresh.id)>=0&&queueIds.indexOf(fresh.id)<queueIds.indexOf(waiting.id));
ok('Waiting tab and pendingCount count it',queue.tabCounts.waiting===queueBefore.tabCounts.waiting+1&&queue.pendingCount===queueBefore.pendingCount+1);
ok('An approving Supervisor sees it; an Employee\'s Approval Queue stays empty',(await ids('zeo',{view:'Approval Queue'})).includes(waiting.id)&&(await ids('cryssa',{view:'Approval Queue'})).length===0);
ok('filter=Awaiting approval finds it, To prepare does not; the stat counts it',(await ids('emerson',{view:'Inquiries',filter:'Awaiting approval'})).includes(waiting.id)&&!(await ids('emerson',{view:'Inquiries',filter:'To prepare'})).includes(waiting.id)&&(await view('emerson',{view:'Dashboard'})).stats['Awaiting approval']>=1);
const refusedWaiting=await close('emerson',waiting.id,{revision:row(waiting.id).revision,reason:REASON},409);
ok('Closing while an MOA is waiting for approval → 409, nothing changes',/waiting for approval/.test(refusedWaiting.error)&&row(waiting.id).moa.requests[0].status==='open'&&row(waiting.id).moa.status==='MOA awaiting approval');

// 4. MOA needs correction: Returned Proposals and To prepare; the request stays open.
await moaAct('emerson',waiting.id,'decision',{version:1,action:'return',note:'[TEST] fix the signatory',flags:[]});
const returned=await view('emerson',{view:'Returned Proposals'});
ok('MOA needs correction is in Returned Proposals (and its count) and in To prepare; the request stays open',returned.inquiries.some(item=>item.id===waiting.id)&&returned.tabCounts.returned===returned.pagination.total&&(await ids('emerson',{view:'Inquiries',filter:'To prepare'})).includes(waiting.id)&&row(waiting.id).moa.requests[0].status==='open');

// 5. The Employee preparing an MOA: My Inquiries and the dashboard drafts.
const prepping=await released('preparing');await ask('soa',prepping.id);
await startMoa('cryssa',prepping.id);
await moaAct('cryssa',prepping.id,'save',{fields:row(prepping.id).moa.fields,templateId:row(prepping.id).moa.templateId});
await leaveMoa('cryssa',prepping.id);
ok('The Employee preparing the MOA sees it under Mine',(await ids('cryssa',{view:'My Inquiries'})).includes(prepping.id));
const resume=(await view('cryssa',{view:'Dashboard'})).resume.find(item=>item.id===prepping.id);
ok('…and in the dashboard drafts, as Continue the MOA',resume?.nextAction==='Continue the MOA');

// 6. Who may close, and the body.
const target=await released('close');await ask('soa',target.id);
const fresh2=()=>row(target.id).revision;
const employee=await close('cryssa',target.id,{revision:fresh2(),reason:REASON},403);
ok('An Employee closing → 403',/Head or an approving supervisor/.test(employee.error));
const zeo=(await call('emerson','bootstrap')).users.find(person=>person.id==='zeo');
const account=changes=>({id:zeo.id,active:zeo.active,role:zeo.role,canApprove:zeo.canApprove,currentPassword:PASSWORD,...changes});
try{
  await call('emerson','users',account({canApprove:false}));await login('zeo');
  const supervisor=await close('zeo',target.id,{revision:fresh2(),reason:REASON},403);
  ok('A Supervisor without approval rights → 403',/Head or an approving supervisor/.test(supervisor.error));
}finally{await call('emerson','users',account({}));await login('zeo');}
ok('Fixture: the Supervisor\'s approval rights are restored',(await call('emerson','bootstrap')).users.find(person=>person.id==='zeo').canApprove===true);
await call('soa','inquiries/'+target.id+'/moa/close-request',{revision:fresh2(),reason:REASON},403);
ok('The owner calling the staff route → 403',row(target.id).moa.requests[0].status==='open');
for(const [name,body] of [['short reason',{revision:fresh2(),reason:'ab'}],['blank reason',{revision:fresh2(),reason:'   '}],['long reason',{revision:fresh2(),reason:'x'.repeat(501)}],['no revision',{reason:REASON}],['extra key',{revision:fresh2(),reason:REASON,status:'closed'}]])assert.ok((await close('emerson',target.id,body,400)).error,name);
ok('A reason under 3 or over 500 characters, a missing revision or extra keys → 400',row(target.id).moa.requests[0].status==='open');
const stale=await close('emerson',target.id,{revision:fresh2()-1,reason:REASON},409);
ok('A stale revision → 409 Reload',/Reload this inquiry/.test(stale.error));

// 7. The Head closes it with a reason.
const handledBefore=row(target.id).moa.handledBy;
assert.deepEqual(handledBefore,[]);
await startMoa('cryssa',target.id);
await moaAct('cryssa',target.id,'save',{fields:row(target.id).moa.fields,templateId:row(target.id).moa.templateId});
await moaAct('cryssa',target.id,'generate');
await leaveMoa('cryssa',target.id);
const closed=(await close('emerson',target.id,{revision:fresh2(),reason:'  '+REASON+'  '})).inquiry;
const stored=row(target.id);
ok('Close: 200; the request is closed with who, when and the trimmed reason',closed.moa.requests[0].status==='closed'&&stored.moa.requests[0].closedBy==='emerson'&&stored.moa.requests[0].closedReason===REASON&&!!stored.moa.requests[0].closedAt);
ok('The MOA status falls back to Not requested and the unreleased draft is discarded',stored.moa.status==='Not requested'&&stored.moa.generated===undefined&&stored.moa.returnNote==='');
ok('The audit says Closed the MOA request without an MOA: <reason>',stored.history.at(-1).action===`Closed the MOA request without an MOA: ${REASON}`&&stored.history.at(-1).actorId==='emerson');
const ownerNotice=(await notices('soa',target.id,'MOA request closed'));
ok('The owner is told in the app, with the reason',ownerNotice.length===1&&ownerNotice[0].message.endsWith(REASON));
ok('The Employee who worked on it is told; other staff are not',(await notices('cryssa',target.id,'MOA request closed')).length===1&&(await notices('zeo',target.id,'MOA request closed')).length===0);
ok('No mail was queued',db.prepare('SELECT COUNT(*) n FROM outbox').get().n===outboxBefore);
const client=(await call('soa','my-clients/'+target.id)).client;
ok('The owner sees the closed state with closedReason, and may request again',client.moa.status==='closed'&&client.moa.closedReason===REASON&&client.canRequestMoa===true);
ok('Request a revision is available again on the proposal',client.canRequestRevision===true);
ok('Back in Archives › Released, out of filter=MOA',(await ids('emerson',{view:'Archives',filter:'Released'})).includes(target.id)&&!(await ids('emerson',{view:'Inquiries',filter:'MOA'})).includes(target.id));
ok('Closing again → 409 There is no open MOA request to close.',(await close('emerson',target.id,{revision:fresh2(),reason:REASON},409)).error==='There is no open MOA request to close.');
await ask('soa',target.id);
ok('The owner requests again: a second, open request',row(target.id).moa.requests.length===2&&row(target.id).moa.requests[1].status==='open'&&row(target.id).moa.status==='MOA requested');
await call('soa','my-clients/'+target.id+'/moa-cancel',{});
await call('soa','my-clients/'+target.id+'/revision-request',{items:['address'],note:'Please fix the address.'},201);
ok('After the MOA request is closed (and the new one cancelled) a proposal revision can be requested',row(target.id).status==='Revision requested');

// 8. An approving Supervisor closes the expired client's request: it leaves the live lists for Archives › Expired.
const closedExpired=(await close('zeo',main.id,{revision:row(main.id).revision,reason:'[TEST] Protection ended before signing'})).inquiry;
ok('An approving Supervisor may close; an expired client goes to Archives › Expired and leaves Inquiries',closedExpired.moa.status==='Not requested'&&(await ids('emerson',{view:'Archives',filter:'Expired'})).includes(main.id)&&!(await ids('emerson',{view:'Inquiries'})).includes(main.id)&&await partition());

// 9. A released MOA via real route transitions: Archives › Released carries moaStatus 'MOA released' and filter=MOA finds it.
const seeded=await released('released-moa');await ask('soa',seeded.id);
await submitMoaFlow('cryssa',seeded.id);
await moaAct('emerson',seeded.id,'decision',{version:1,action:'approve',note:'',flags:[]});
ok('Archives › Released summaries carry moaStatus MOA released',(await summaryOf('emerson',{view:'Archives',filter:'Released'},seeded.id))?.moaStatus==='MOA released'&&(await ids('emerson',{view:'Archives',filter:'MOA'})).includes(seeded.id)&&await partition());

// 9b. Phone notifications: staff MOA work is new work, approval waits are approvals, the owner's outcomes are decisions.
register();
const push=await import(pathToFileURL(path.resolve('lib/operations/push.ts')).href);
ok('Push types for the MOA notices',[['MOA requested','inquiry'],['MOA revision requested','inquiry'],['MOA awaiting approval','approval'],['MOA needs correction','decision'],['MOA released','decision'],['MOA request closed','decision'],['MOA revision closed','decision']].every(([title,type])=>push.pushTypeForTitle(title)===type));

// 10. The lists in a real browser: the MOA tab, the status label, the Approval Queue tag, 390px and 1280px.
await submitMoaFlow('cryssa',waiting.id);
const executablePath=process.env.RMC2_BROWSER_EXECUTABLE||['/Applications/Brave Browser.app/Contents/MacOS/Brave Browser','/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(existsSync);
assert.ok(executablePath,'No Chromium-based browser found. Set RMC2_BROWSER_EXECUTABLE.');
const browser=await chromium.launch({executablePath,headless:true});
const errors=[];
try{
  const context=await browser.newContext({viewport:{width:1280,height:900}});
  const [name,value]=sessions.emerson.split('=');
  await context.addCookies([{name,value,url:base}]);
  const page=await context.newPage();page.on('pageerror',error=>errors.push(error.message));
  const noOverflow=async label=>{const {scrollWidth,innerWidth}=await page.evaluate(()=>({scrollWidth:document.documentElement.scrollWidth,innerWidth:window.innerWidth}));assert.ok(scrollWidth<=innerWidth+1,`${label}: horizontal overflow (${scrollWidth} > ${innerWidth})`);};
  const company=row(waiting.id).fields.company;
  for(const [width,height,tag] of [[1280,900,'1280'],[390,844,'390']]){
    await page.setViewportSize({width,height});
    await page.goto(base+'/#inquiries/all');await page.getByRole('heading',{name:'Inquiries',exact:true}).waitFor();
    const tab=page.getByRole('navigation',{name:'Inquiries views'}).getByRole('button',{name:/^MOA \d+$/});
    await tab.click();await page.getByRole('link',{name:'Open '+company}).waitFor();
    ok(`Inquiries › MOA tab at ${tag}px: pressed, lists the MOA row with its MOA status, not Released`,await tab.getAttribute('aria-pressed')==='true'&&await page.getByRole('link',{name:'Open '+company}).getByText('MOA awaiting approval').count()===1);
    await noOverflow('inquiries moa '+tag);await page.screenshot({path:`${shots}/inquiries-moa-${tag}.png`});
    await page.getByRole('link',{name:'Open '+company}).focus();await page.keyboard.press(' '); // Space on a row opens its preview (the button sits under the sticky cell on phones)
    const preview=page.getByRole('dialog',{name:'Inquiry preview'});await preview.waitFor();
    ok(`Preview at ${tag}px: next step Review submitted MOA, button Review MOA`,await preview.getByText('Review submitted MOA').count()===1&&await preview.getByRole('button',{name:/Review MOA/}).count()===1);
    await page.screenshot({path:`${shots}/inquiries-moa-preview-${tag}.png`});await preview.getByRole('button',{name:'Close inquiry preview'}).click();
    await page.goto(base+'/#approval-queue');await page.getByRole('heading',{name:'Approval Queue',exact:true}).waitFor();
    const queueRow=page.getByRole('link',{name:'Open '+company});await queueRow.waitFor();
    ok(`Approval Queue at ${tag}px: the row carries the MOA tag`,await queueRow.locator('.ops-moa-chip',{hasText:/^MOA$/}).count()===1);
    await noOverflow('approval queue '+tag);await page.screenshot({path:`${shots}/approval-queue-moa-${tag}.png`});
  }
  await page.setViewportSize({width:1280,height:900});
  await page.getByRole('link',{name:'Open '+company}).click();
  await page.waitForURL(/#inquiry\//);
  ok('Opening the MOA from the Approval Queue goes to Supervisor Review',await page.getByText('Supervisor Review').count()>=1);
  await page.goto('about:blank');await page.goto(base+'/#archives');await page.getByRole('heading',{name:'Archives',exact:true}).waitFor(); // a fresh load: leave the open workspace
  await page.getByRole('navigation',{name:'Archives views'}).getByRole('button',{name:/^Released \d+$/}).click();
  const releasedRow=page.getByRole('link',{name:'Open '+row(seeded.id).fields.company});await releasedRow.waitFor();
  ok('Archives › Released shows the MOA released badge',await releasedRow.locator('.ops-moa-chip.released',{hasText:'MOA released'}).count()===1);
  await page.screenshot({path:`${shots}/archives-moa-released-1280.png`});
  assert.deepEqual(errors,[],'no page errors: '+errors.join('; '));ok('No page errors');
}finally{await browser.close();}

process.stdout.write(`\n${checks.length} checks passed.\n`);
