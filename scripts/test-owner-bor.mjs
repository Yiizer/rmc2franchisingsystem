// Division Heads / SOAs send a BOR in their portal; both owners are told about a transfer (PO 2026-12-13). Run against the isolated QA server on
// 5190 started with RMC2_DATA_DIR=test-results/owner-bor/qa-data RMC2_SEED_DEMO=1 RMC2_STAFF_IMPORT=on (the held client is imported by staff).
// Fixtures are [TEST] records only.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import ExcelJS from 'exceljs';
import { PDFDocument } from 'pdf-lib';
const base=process.env.RMC2_TEST_URL||'http://127.0.0.1:5190';
if(!/^http:\/\/(127\.0\.0\.1|localhost):(5190|5194|5195)$/.test(base))throw new Error('Use an isolated localhost QA instance on port 5190, 5194 or 5195.');
const data=path.resolve(process.env.RMC2_DATA_DIR||'test-results/owner-bor/qa-data');
const sessions={},checks=[];
const ok=(name,test=true)=>{assert.ok(test,name);checks.push(name);process.stdout.write('PASS '+name+'\n');};
async function call(user,route,body,expected=200){const response=await fetch(base+'/api/operations/'+route,{method:body===undefined?'GET':'POST',headers:{...(sessions[user]?{Cookie:sessions[user]}:{}),...(body instanceof FormData||body===undefined?{}:{'Content-Type':'application/json'})},body:body===undefined?undefined:body instanceof FormData?body:JSON.stringify(body)});if(route==='login'&&response.ok)sessions[user]=response.headers.get('set-cookie').split(';')[0];const value=(response.headers.get('content-type')||'').includes('json')?await response.json():Buffer.from(await response.arrayBuffer());assert.equal(response.status,expected,route+': '+(Buffer.isBuffer(value)?'':JSON.stringify(value)));return value;}
for(const [id,email] of [['cryssa','cryssa@rmc2.local'],['emerson','emerson@rmc2.local'],['zeo','zeo@rmc2.local'],['soa','soa@rmc2.local'],['dh','divisionhead@rmc2.local']])await call(id,'login',{email,password:'Rmc2Local!2026'});
const db=new DatabaseSync(path.join(data,'rmc2.sqlite'));db.exec('PRAGMA busy_timeout=5000');
const row=id=>JSON.parse(db.prepare('SELECT data FROM inquiries WHERE id=?').get(id).data);
const notices=async(user,id,title)=>(await call(user,'bootstrap')).notifications.filter(n=>n.inquiryId===id&&(!title||n.title===title));
const sample=await call('cryssa','sample-form');
const pdfBytes=Buffer.from(await (await PDFDocument.create()).save().then(async()=>{const d=await PDFDocument.create();d.addPage([300,200]);return d.save();}));
const borForm=(fields={},file={name:'bor.pdf',bytes:pdfBytes})=>{const form=new FormData();for(const [k,v] of Object.entries({reference:'[TEST] BOR dated Dec 10, 2026',...fields}))if(v!==undefined)form.set(k,v);if(file)form.set('file',new File([file.bytes],file.name));return form;};

/** A released client filed by the Division Head with agent "[TEST] Agent Alpha"; then the SOA submits the same client with another agent. */
async function heldPair(label){
  const company='[TEST] BOR '+label+' '+randomUUID().slice(0,6);
  const book=new ExcelJS.Workbook();await book.xlsx.load(sample);for(const cell of ['B10','D14','B21'])book.worksheets[0].getCell(cell).value=company;
  const form=new FormData();form.append('file',new File([await book.xlsx.writeBuffer()],'bor-form.xlsx'));form.append('sender','alpha.agent@example.com');form.append('ownerId','division-head');
  let held=(await call('cryssa','intake',form,201)).inquiry;
  // The released registration belongs to "[TEST] Agent Alpha".
  {const rec=row(held.id);rec.fields={...rec.fields,agentName:'[TEST] Agent Alpha',agentPhone:'09170000111'};rec.source.fields={...rec.source.fields,agentName:'[TEST] Agent Alpha',agentPhone:'09170000111'};rec.revision++;db.prepare('UPDATE inquiries SET revision=?,data=? WHERE id=?').run(rec.revision,JSON.stringify(rec),rec.id);held=rec;}
  await call('cryssa','inquiries/'+held.id+'/activity',{tab:randomUUID(),action:'start'});
  held=(await call('cryssa','inquiries/'+held.id+'/save',{revision:held.revision,fields:{...held.fields,employeeAges:'25–58',dependents:'0',payment:'Annual'},templateId:'d024',notes:'',email:held.email,emailOverrides:[]})).inquiry;
  held=(await call('cryssa','inquiries/'+held.id+'/generate',{revision:held.revision})).inquiry;held=(await call('cryssa','inquiries/'+held.id+'/submit',{revision:held.revision})).inquiry;
  held=(await call('emerson','inquiries/'+held.id+'/decision',{revision:held.revision,version:1,action:'approve',note:'',flags:[]})).inquiry;
  const submitted=await call('soa','intake-fields',{fields:{company,sector:'Private',industry:'Services',address:'Antipolo City',branch:'Antipolo',requestDate:'2026-12-13',agentName:'[TEST] Agent Beta',agentPhone:'09170000222',contactName:'Contact '+company,contactEmail:'contact@example.test',contactPhone:'09985550002',contactPosition:'HR',addressee:'Contact '+company,addresseePosition:'HR',requestedPlan:'Group Plan',existingProvider:'None',payment:'Annual',employees:'20',dependents:'0',employeeAges:'22-55',dependentAges:'N/A',hospitals:'St. Luke’s',dental:'Smile Dental'},idempotencyKey:randomUUID(),referenceName:'[TEST] Reference',referencePhone:'0917 555 7788'},201);
  return {held,incoming:submitted.client,result:submitted,company};
}

// 1. The SOA submits a client another agent holds: it is held, and a BOR may be sent; nothing reveals the other registration.
const pair=await heldPair('main');
ok('Submit inquiry says the client is already protected and a BOR can be sent',pair.result.alreadyProtected===true&&pair.incoming.canUploadBor===true&&pair.incoming.bor===null);
const json=JSON.stringify(await call('soa','my-clients/'+pair.incoming.id));
ok('The owner sees nothing about the other agent or registration',!json.includes(pair.held.id)&&!json.includes('Agent Alpha')&&!json.includes('09170000111'));

// 2. Validation and who may send.
const id=pair.incoming.id;
for(const [label,form,message] of [
  ['no file',borForm({},null),'Attach the BOR as a PDF or image up to 7 MB.'],
  ['a text file named .pdf',borForm({},{name:'bor.pdf',bytes:Buffer.from('not a pdf at all')}),'The BOR must be a valid PDF, PNG or JPEG.'],
  ['a short reference',borForm({reference:'ab'}),'Enter the BOR reference or date'],
]){const refused=await call('soa','my-clients/'+id+'/bor',form,400);ok('Refused: '+label,JSON.stringify(refused).includes(message)&&!row(id).agentTransferRequest);}
const staffTry=await fetch(base+'/api/operations/my-clients/'+id+'/bor',{method:'POST',headers:{Cookie:sessions.cryssa},body:borForm()});
ok('Staff cannot use the owner route',staffTry.status>=400&&!row(id).agentTransferRequest);
const releasedClient=await call('dh','my-clients/'+pair.held.id);
ok('A client that is not held cannot get a BOR',releasedClient.client.canUploadBor===false);
const notHeld=await call('dh','my-clients/'+pair.held.id+'/bor',borForm(),409);ok('…and the server refuses it',/not held by another agent/.test(notHeld.error));

// 3. Upload: it becomes a pending agent change for Franchising; nothing moves.
let client=(await call('soa','my-clients/'+id+'/bor',borForm({note:'[TEST] Signed by the HR head.'}),201)).client;
let rec=row(id);
ok('The BOR is waiting for Franchising',client.bor?.status==='pending'&&client.canUploadBor===false&&!rec.handledBy.includes('soa')&&rec.agentTransferRequest.source==='owner'&&rec.agentTransferRequest.by==='soa'&&rec.agentTransferRequest.attachment.mime==='application/pdf'&&row(pair.held.id).status==='Sent');
ok('Approvers are told, the owner gets "BOR received"',(await notices('zeo',id,'Agent change awaiting approval')).length===1&&(await notices('soa',id,'BOR received')).length===1);
const again=await call('soa','my-clients/'+id+'/bor',borForm(),409);ok('A second BOR while one waits is refused',/already waiting/.test(again.error));
const staffView=await fetch(base+'/api/operations/file/'+id+'/pending-bor',{headers:{Cookie:sessions.zeo}});ok('Staff can open the uploaded BOR',staffView.status===200&&(staffView.headers.get('content-type')||'').includes('application/pdf'));

// 4. Rejected: the owner sees the reason and may send another.
const reason='[TEST] The BOR is not signed by the client.';
await call('zeo','inquiries/'+id+'/agent-transfer-decision',{revision:rec.revision,requestId:rec.agentTransferRequest.id,action:'reject',note:reason});
client=(await call('soa','my-clients/'+id)).client;
ok('Rejected: the owner sees why and can send again',client.bor?.status==='rejected'&&client.bor.reason===reason&&client.canUploadBor===true&&(await notices('soa',id,'BOR not accepted')).some(n=>n.message.includes(reason)));

// 5. Approved: the client moves; both Division Head / SOA are told; the previous one is not told who took it.
client=(await call('soa','my-clients/'+id+'/bor',borForm({reference:'[TEST] BOR dated Dec 12, 2026'}),201)).client;rec=row(id);
await call('emerson','inquiries/'+id+'/agent-transfer-decision',{revision:rec.revision,requestId:rec.agentTransferRequest.id,action:'approve',note:'[TEST] Checked the signed BOR with the client.'});
client=(await call('soa','my-clients/'+id)).client;
ok('Approved: the client is now the SOA\'s',client.bor?.status==='approved'&&client.status!=='Already protected'&&row(pair.held.id).status==='Transferred'&&row(id).bor?.fromInquiryId===pair.held.id);
ok('The SOA is told the client is theirs',(await notices('soa',id,'BOR accepted: client transferred to you')).length===1);
const lost=await notices('dh',pair.held.id,'Client transferred to another agent');
ok('The previous Division Head is told, without the new agent\'s name',lost.length===1&&!lost[0].message.includes('Agent Beta'));

// 6. Protection already ended: no BOR is needed.
const expired=await heldPair('expired');
{const prev=row(expired.held.id);prev.protection={...prev.protection,expiresAt:new Date(Date.now()-86400000).toISOString()};prev.revision++;db.prepare('UPDATE inquiries SET revision=?,data=? WHERE id=?').run(prev.revision,JSON.stringify(prev),prev.id);}
const expiredClient=(await call('soa','my-clients/'+expired.incoming.id)).client;
const noNeed=await call('soa','my-clients/'+expired.incoming.id+'/bor',borForm(),409);
ok('When the other protection has ended, no BOR is offered or accepted',expiredClient.canUploadBor===false&&/no BOR is needed/.test(noNeed.error));
db.close();
process.stdout.write(`\n${checks.length} checks passed.\n`);
