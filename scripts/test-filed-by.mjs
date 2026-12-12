// Show who filed the inquiry, and where requests go (PO 2026-12-11, portal round Task 9). Run against the isolated QA server on 5190 started with
// RMC2_DATA_DIR=test-results/filed-by/qa-data RMC2_SEED_DEMO=1 RMC2_STAFF_IMPORT=on and RMC2_PROPOSAL_EMAIL unset (off). Fixtures are [TEST] records only.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import ExcelJS from 'exceljs';
const base=process.env.RMC2_TEST_URL||'http://127.0.0.1:5190';
if(!/^http:\/\/(127\.0\.0\.1|localhost):(5190|5194|5195)$/.test(base))throw new Error('Use an isolated localhost QA instance on port 5190, 5194 or 5195.');
const data=path.resolve(process.env.RMC2_DATA_DIR||'test-results/filed-by/qa-data');
const sessions={},checks=[],tabs={};
const ok=(name,test=true)=>{assert.ok(test,name);checks.push(name);process.stdout.write('PASS '+name+'\n');};
async function call(user,route,body,expected=200){const response=await fetch(base+'/api/operations/'+route,{method:body===undefined?'GET':'POST',headers:{...(sessions[user]?{Cookie:sessions[user]}:{}),...(body instanceof FormData||body===undefined?{}:{'Content-Type':'application/json'})},body:body===undefined?undefined:body instanceof FormData?body:JSON.stringify(body)});if(route==='login'&&response.ok)sessions[user]=response.headers.get('set-cookie').split(';')[0];const value=(response.headers.get('content-type')||'').includes('json')?await response.json():Buffer.from(await response.arrayBuffer());assert.equal(response.status,expected,route+': '+(Buffer.isBuffer(value)?'':JSON.stringify(value)));return value;}
const source=file=>readFileSync(path.resolve(file),'utf8');
const AGENT_NAME='Enter the name of the agent who found this client.';
const REF={referenceName:'[TEST] Filed-by Reference',referencePhone:'0917 555 7788'};
let n=0;
const fields=(company,extra={})=>({company,sector:'Private',industry:'Services',address:'Antipolo City',branch:'Antipolo',requestDate:'2026-12-11',agentName:'[TEST] Agent Finder',agentPhone:'0917'+String(4000000+ ++n*7919).slice(-7),contactName:'Contact '+company,contactEmail:'contact@example.test',contactPhone:'09985550001',contactPosition:'HR',addressee:'Addressee '+company,addresseePosition:'HR',requestedPlan:'Group Plan',existingProvider:'None',payment:'Annual',employees:'20',dependents:'0',employeeAges:'22-55',dependentAges:'N/A',hospitals:'St. Luke’s',dental:'Smile Dental',...extra});

for(const [id,email] of [['cryssa','cryssa@rmc2.local'],['emerson','emerson@rmc2.local'],['soa','soa@rmc2.local'],['division-head','divisionhead@rmc2.local']])await call(id,'login',{email,password:'Rmc2Local!2026'});
const db=new DatabaseSync(path.join(data,'rmc2.sqlite'));db.exec('PRAGMA busy_timeout=5000');
const row=id=>JSON.parse(db.prepare('SELECT data FROM inquiries WHERE id=?').get(id).data);
const notices=async(user,id,title)=>(await call(user,'bootstrap')).notifications.filter(item=>item.inquiryId===id&&(!title||item.title===title));

// 1. Owner Submit inquiry: the agent name is required (mobile optional).
for(const [label,agentName] of [['missing',undefined],['blank','   ']]){
  const body={fields:fields('[TEST] Filed-by no agent '+label+' '+randomUUID()),idempotencyKey:randomUUID(),...REF};
  if(agentName===undefined)delete body.fields.agentName;else body.fields.agentName=agentName;
  const refused=await call('soa','intake-fields',body,400);
  ok('Owner submit without agent name → 400 ('+label+')',refused.error===AGENT_NAME);
}
{
  const body={fields:fields('[TEST] Filed-by no mobile '+randomUUID(),{agentPhone:'N/A'}),idempotencyKey:randomUUID(),...REF};
  const created=await call('soa','intake-fields',body,201);
  const rec=row(created.client.id);
  ok('Agent mobile accepts N/A for owners (stored blank + notApplicable)',!!created.client?.id&&rec.ownerId==='soa'&&rec.fields.agentPhone===''&&rec.notApplicable?.includes('agentPhone'));
}
// Staff import keeps its own rules (agent name not newly enforced server side for staff).
const staffIntake=await call('cryssa','intake-fields',{fields:fields('[TEST] Filed-by staff '+randomUUID(),{agentEmail:'staff.agent@example.com'}),idempotencyKey:randomUUID()},201);
ok('Staff typed import still works',!!staffIntake.inquiry?.id);
const entry=source('app/operations-inquiry-entry.tsx');
ok('The owner form marks Agent name required',/const required = \(spec: Spec\) => spec\.key === 'company' \|\| spec\.key === 'agentName'/.test(entry));

// 2. Lists, preview and workspace say "Filed by".
const list=source('app/operations-inquiry-list.tsx');
for(const group of ['inquiries','closed','queue']){
  const set=list.match(new RegExp(' '+group+":\\{all:\\[(.*?)\\],defaults:\\[(.*?)\\]"));
  ok('Lists have a Filed by column after Agent ('+group+')',!!set&&set[1].includes("{key:'agent',label:'Agent'},{key:'filedBy',label:'Filed by'}")&&/'agent','filedBy'/.test(set[2]));
}
ok('The list cell shows name and division, or Not linked',/column==='filedBy'/.test(list)&&/filedByDetail\(person\)/.test(list)&&/>Not linked</.test(list));
ok('Saved column choices get Filed by once',/rmc2\.columns\.'\+group\+'\.filedBy'/.test(list));
ok('The preview says Filed by, not Owner',/<span>Filed by<\/span>/.test(list)&&!/<span>Owner<\/span>/.test(list));
const workspace=source('app/operations-workspace.tsx');
ok('Workspace says Filed by, not Owner',/<dt>Filed by<\/dt>/.test(workspace)&&!/<dt>Owner<\/dt>/.test(workspace)&&/'Filed by \(Division Head \/ SOA\)'/.test(workspace)&&!/'Owner \(Division Head \/ SOA\)'/.test(workspace));
ok('Agent sits next to Filed by in the rail',/<dt>Agent<\/dt>.*<\/div>\s*<div><dt>Filed by<\/dt>/s.test(workspace));
ok('The revision banner names who asked',/Revision requested by \{rev\.by\?staffName\(users,rev\.by\)/.test(workspace));
const details=source('app/operations-request-details.tsx');
ok('Details dialog names the recipient',/Goes to <b>\{owner\.name\}<\/b>.*in their portal\./.test(details));

// 3. A details request goes only to the Division Head / SOA who filed the inquiry.
const filed=(await call('soa','intake-fields',{fields:fields('[TEST] Filed-by details '+randomUUID()),idempotencyKey:randomUUID(),...REF},201)).client;
let record=row(filed.id);
ok('Owner submit is linked to the filer',record.ownerId==='soa'&&record.fields.agentName==='[TEST] Agent Finder');
await call('cryssa','inquiries/'+record.id+'/activity',{tab:tabs.cryssa??=randomUUID(),action:'start'});
record=(await call('cryssa','inquiries/'+record.id+'/request-details',{revision:row(record.id).revision,items:['contactEmail'],note:'[TEST] Please add the contact email.'})).inquiry;
ok('The request is recorded for the filer',record.status==='Waiting for agent details'&&record.detailRequests.at(-1).ownerId==='soa'&&record.detailRequests.at(-1).channel==='app');
ok('Details request notifies the filing Division Head / SOA',(await notices('soa',record.id,'Details needed')).length===1);
ok('…and nobody else: not another Division Head',(await notices('division-head',record.id,'Details needed')).length===0);
ok('…not staff',(await notices('emerson',record.id,'Details needed')).length===0&&(await notices('cryssa',record.id,'Details needed')).length===0);
ok('…and no email to the agent on the form',!db.prepare("SELECT 1 FROM outbox WHERE inquiry_id=?").get(record.id));
// Leaving the inquiry saves a paused draft; that must not move it back to "Preparing proposal" while the request is open (PO 2026-12-13).
record=(await call('cryssa','inquiries/'+record.id+'/save',{revision:record.revision,fields:record.fields,templateId:record.templateId||'',notes:record.notes||'',email:record.email,emailOverrides:[],checkpoint:{step:0,paused:true}})).inquiry;
ok('Saving or pausing the draft keeps "Waiting for agent details" while the request is open',record.status==='Waiting for agent details'&&row(record.id).status==='Waiting for agent details');

// 4. An unlinked import shows Not linked and the request is refused until linked.
const book=new ExcelJS.Workbook();await book.xlsx.load(await call('cryssa','sample-form'));const company='[TEST] Filed-by unlinked '+randomUUID();for(const cell of ['B10','D14','B21'])book.worksheets[0].getCell(cell).value=company;
const form=new FormData();form.append('file',new File([await book.xlsx.writeBuffer()],'unlinked-form.xlsx'));form.append('sender','unlinked.agent@example.com');
let unlinked=(await call('cryssa','intake',form,201)).inquiry;
ok('An unlinked import has no filer',!unlinked.ownerId);
await call('cryssa','inquiries/'+unlinked.id+'/activity',{tab:tabs.cryssa,action:'start'});
const refused=await call('cryssa','inquiries/'+unlinked.id+'/request-details',{revision:unlinked.revision,items:['contactEmail'],note:''},409);
ok('Unlinked: the request is refused until linked',refused.error==='Link this inquiry to a Division Head or SOA first.'&&row(unlinked.id).status!=='Waiting for agent details');
unlinked=(await call('cryssa','inquiries/'+unlinked.id+'/owner',{revision:row(unlinked.id).revision,ownerId:'division-head'})).inquiry;
unlinked=(await call('cryssa','inquiries/'+unlinked.id+'/request-details',{revision:unlinked.revision,items:['contactEmail'],note:''})).inquiry;
ok('Once linked, the request goes to the linked Division Head',(await notices('division-head',unlinked.id,'Details needed')).length===1&&(await notices('soa',unlinked.id,'Details needed')).length===0);
db.close();
process.stdout.write(`\n${checks.length} checks passed.\n`);
