import { reviewClientRegistration, updateClientReview } from './client-service';
import { colleagueHolding } from './activity';
import { lockedInquiry, lockRegistry, matchingInquiries, reviewFor, stateFor } from './inquiry-index';

import { createHash, randomUUID } from 'node:crypto';

import path from 'node:path';

import { z } from 'zod';

import { allUsers, AppError, audit, db, inquiry, lockInquiryRows, notify, persist, transaction } from './database';

import { deleteQuietly, files } from './file-store';

import { applyOwner, clientIdentity, isRegistered, protectionFor, sameRegisteredAgent } from './client-rules';
import { canApproveProposal, canFileProgressReport, canPrepareProposal } from './permissions';
import { visibleOwnerIds } from './owner-access';
import { replyRecipient } from './reply-recipient';
import { getOrganizationList } from './organization-list';
import { getDivisionTable } from './division-table';
import { checkRate } from './accounts';
import { parseForm, sampleForm } from './forms';
import { mailConfig } from './mail-config';
import { mailTransport } from './mail-transport';
import type { SendResult } from './mail-transport';
import { jsonMerge, jsonText } from './sql-dialect';
import { DECLINE_EMAIL_OFF, proposalEmailOn } from './delivery-mode';
import { deliveryText, failureStatus, mailSchema, nextInquiryNumber, ownBranch, recoverStuckMail, reserveSend, storeEml, toFailure } from './service';

import { defaultEmail, openRevisionRequest } from './types';
import type { InquiryRecord, Staff } from './types';



function transferIdentity(record:InquiryRecord){return JSON.stringify([clientIdentity(record),record.fields.agentName,record.fields.agentEmail,record.fields.agentPhone]);}
async function available(id:string,user:Staff){

  await db.lock('lease:'+id); // a colleague starting to handle this inquiry must wait for this decision to commit
  const owner=await colleagueHolding(id,user);

  if(owner)throw new AppError('A colleague is handling this inquiry. Ask them to finish before changing the client registration.',423);

}

async function blocksOthers(record:InquiryRecord){const orgs=await getOrganizationList();for(const other of await matchingInquiries(record,true,orgs))if(other.id!==record.id&&(await stateFor(other,false,undefined,orgs)).matches.some(match=>match.inquiryId===record.id))return true;return false;} // the index was synchronised by the line above; the list is read once
/** Everything that must hold before a request can be declined (after the "already declined" shortcut). Throws; the caller holds the row and lease locks. */
async function declineGuards(record:InquiryRecord,user:Staff,id:string){
  if((await stateFor(record)).state==='archived')throw new AppError('This expired registration already belongs in Archives. Review a new incoming request instead.',409);
  if(['Sent','Approved — sending','Approved — email failed'].includes(record.status)||openRevisionRequest(record))throw new AppError('An approved or sent proposal cannot be declined as a new request.',409);
  if(['Awaiting approval','Supervisor editing'].includes(record.status)&&!canApproveProposal(user))throw new AppError('An approving supervisor must decide a submitted request.',403);
  if(!canApproveProposal(user)&&(isRegistered(record)||protectionFor(record)||await blocksOthers(record)))throw new AppError('An approving supervisor must decline a request that holds, or is blocking, a client registration.',403);
  await available(id,user);
}
async function applyDecline(record:InquiryRecord,user:Staff,reason:string,expected:number,email?:{at:string;to:string;file:string;audit:string}){
  record.closure={kind:'declined',at:new Date().toISOString(),by:user.id,reason,relatedId:record.clientReview?.matches[0]?.inquiryId,...(email?{email:{at:email.at,to:email.to,file:email.file}}:{})};
  delete record.mailDryRun;record.status='Declined';audit(record,user,'Declined request and moved to Archives: '+reason+(email?' — decline email: '+email.audit:''));await persist(record,expected);
  await db.run('DELETE FROM inquiry_activity WHERE inquiry_id=?',record.id);await db.run("DELETE FROM inquiry_handover WHERE inquiry_id=?",record.id);
  // toOwner: the Division Head / SOA who filed it is told in the app, with the reason (PO 2026-12-10: no decline email by default).
  await notify(record,'Request declined',reason,(await allUsers()).filter(person=>person.active).map(person=>person.id),true);return record;
}
const declineSchema=z.object({revision:z.number().int(),reason:z.string().trim().min(10).max(3000),email:z.object({send:z.boolean(),body:z.string().max(20000)}).strict().optional()}).strict();
/**
 * Decline a request. With email.send the agent is told first, the way requestDetails works (mail I/O outside transactions):
 * claim an outbox row, send to replyRecipient(record) through the same caps / staging redirect / dry-run, and only then record the decline.
 * If the send fails nothing is declined and the error is returned, so staff can retry or untick the box.
 */
export async function declineInquiry(id:string,user:Staff,input:unknown){
  // Franchising staff only, with or without the decline email (security review 2026-11-13: the no-email path let the IT Admin decline).
  if(!canPrepareProposal(user))throw new AppError('Use an Employee, Supervisor or Head account to decline a request.',403);
  const body=declineSchema.parse(input);
  if(body.email?.send&&!proposalEmailOn())throw new AppError(DECLINE_EMAIL_OFF,400);
  if(!body.email?.send)return await transaction(async()=>{
    const record=await lockedInquiry(id);if(record.revision!==body.revision)throw new AppError('Reload this inquiry before declining it.',409);
    await db.lock('lease:'+id); // lock order: ck: → lease: → rows → idx-sync (matchingInquiries below takes idx-sync)
    if(record.closure)return record;
    await declineGuards(record,user,id);
    return await applyDecline(record,user,body.reason,body.revision);
  });
  if(!canPrepareProposal(user))throw new AppError('Use a Head, Supervisor or Employee account to email the agent.',403);
  const message=z.string().trim().min(1).max(20000).parse(body.email.body);
  await recoverStuckMail();
  const outboxId=randomUUID(),file='outbox/'+outboxId+'.eml';
  const draft=await transaction(async()=>{
    const record=await lockedInquiry(id);if(record.revision!==body.revision)throw new AppError('Reload this inquiry before declining it.',409);
    await db.lock('lease:'+id);
    if(record.closure)throw new AppError('This request was already declined.',409); // never email twice
    await declineGuards(record,user,id);
    const email=mailSchema.parse({to:replyRecipient(record),subject:'Request declined — '+(record.fields.company||'your request').replace(/[\r\n\u2028\u2029\0]+/g,' '),body:message});
    await db.run("UPDATE outbox SET status='failed' WHERE inquiry_id=? AND kind='decline' AND status='ready'",id);
    if(await db.get("SELECT 1 FROM outbox WHERE inquiry_id=? AND kind='decline' AND status='sending'",id))throw new AppError('A decline email is already being sent for this inquiry.',409);
    const version=((await db.get("SELECT MAX(version) AS v FROM outbox WHERE inquiry_id=? AND kind='decline'",id) as {v:number|null}).v||0)+1;
    const now=new Date().toISOString();
    await db.run('INSERT INTO outbox (id,inquiry_id,version,kind,status,data) VALUES (?,?,?,?,?,?)',outboxId,id,version,'decline','sending',JSON.stringify({id:outboxId,createdAt:now,sendingAt:now,email,error:''}));
    return email;
  });
  const config=mailConfig();
  const settle=(status:string,error:string)=>db.run(`UPDATE outbox SET status=?,data=${jsonMerge(db,'data',['error'])} WHERE id=?`,status,error,outboxId);
  let result:SendResult;
  try{
    await reserveSend(config,'decline',outboxId);
    result=await mailTransport(config).send({messageId:outboxId,to:draft.to,subject:draft.subject,body:draft.body,attachments:[],kind:'decline'});
  }catch(error){
    const failure=toFailure(error);await settle(failure.uncertain?'uncertain':'failed',failure.safeReason);
    throw new AppError(failure.uncertain?failure.safeReason+' The message may have been delivered; check the mailbox before sending again. The request was not declined.':failure.safeReason+' The email was not sent and the request was not declined.',failureStatus(failure));
  }
  try{
    const text=deliveryText(config,result);
    if(result.dryRun){
      // Dry run: nothing is declined. Only a marker so the UI can offer the built message.
      const stored=await storeEml('outbox/'+outboxId+'.dry-run.eml',result.eml);
      return await transaction(async()=>{const record=await inquiry(id),revision=record.revision;record.mailDryRun={at:result.at,kind:'decline',file:stored};audit(record,user,'Decline email: '+text.audit);await persist(record,revision);await settle('dryrun','');return record;});
    }
    const stored=await storeEml(file,result.eml);
    return await transaction(async()=>{
      const record=await lockedInquiry(id);await db.lock('lease:'+id);
      // The email is already out: record the decline on whatever revision is current, but every guard still applies.
      if(record.closure){await settle('sent','');return record;}
      await declineGuards(record,user,id);
      const declined=await applyDecline(record,user,body.reason,record.revision,{at:result.at,to:draft.to,file:stored,audit:text.audit});
      await settle('sent','');return declined;
    });
  }catch{
    await settle('uncertain','The email was sent but the decline could not be recorded.');
    throw new AppError(result.dryRun?'The dry run could not be recorded.':'The decline email was sent but the decline could not be recorded. Check the mailbox, then decline this request again without the email.',409);
  }
}
/** The BOR file from a form: a real PDF, PNG or JPEG (checked by its bytes, not its name), up to 7 MB. Shared by the staff transfer and the owner upload. */
async function readBorFile(form:FormData){
  const file=form.get('file');if(!(file instanceof File)||!file.size||file.size>7*1024*1024)throw new AppError('Attach the BOR as a PDF or image up to 7 MB.');
  const bytes=Buffer.from(await file.arrayBuffer()),ext=path.extname(file.name).toLowerCase();
  const pdf=ext==='.pdf'&&bytes.subarray(0,5).toString()==='%PDF-'&&bytes.subarray(-4096).toString('latin1').includes('%%EOF');
  const png=ext==='.png'&&bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]));
  const jpg=['.jpg','.jpeg'].includes(ext)&&bytes[0]===255&&bytes[1]===216&&bytes[2]===255;
  if(!pdf&&!png&&!jpg)throw new AppError('The BOR must be a valid PDF, PNG or JPEG.');
  return {bytes,ext,filename:path.basename(file.name),mime:pdf?'application/pdf':png?'image/png':'image/jpeg'};
}
export async function transferWithBor(id:string,user:Staff,form:FormData){

  const body=z.object({revision:z.coerce.number().int(),previousId:z.string().min(1),previousRevision:z.coerce.number().int(),reference:z.string().trim().min(3).max(300),note:z.string().trim().min(10).max(3000),verified:z.literal('true')}).parse(Object.fromEntries(form));

  const bor=await readBorFile(form),{bytes,ext}=bor;

  // Cheap read-only pre-check so a stale request uploads nothing; the transaction re-checks everything.
  const early=await inquiry(id),earlyPrevious=await inquiry(body.previousId);
  if(early.revision!==body.revision||earlyPrevious.revision!==body.previousRevision)throw new AppError('The registration changed. Reload both inquiries before transferring.',409);

  const storage='bor/'+randomUUID()+ext,mime=bor.mime;let written=false,used=false;

  // File first (never inside transaction()), then the row; every committed path below references this key.
  try{await files().put(storage,bytes,{contentType:mime});written=true;const saved=await transaction(async()=>{

    const record=await lockedInquiry(id);await db.lock('lease:'+id,'lease:'+body.previousId);await lockInquiryRows([id,body.previousId]);const previous=await inquiry(body.previousId);

    if(record.revision!==body.revision||previous.revision!==body.previousRevision)throw new AppError('The registration changed. Reload both inquiries before transferring.',409);

    if(record.closure||(await stateFor(record)).state==='archived')throw new AppError('Use an open request from the new agent for the BOR transfer.',409);

    const review=await reviewFor(record);

    if(review.matches.some(match=>match.related))throw new AppError('A related unit is decided by an approving supervisor.',409);

    if(review.matches.length!==1||review.matches[0].inquiryId!==previous.id)throw new AppError('Review all matching clients first. A BOR transfer must identify one existing registration.',409);

    if(sameRegisteredAgent(record,previous)||review.matches[0].expiredSameAgent)throw new AppError('A BOR transfer requires a different incoming agent.',409);

    await available(id,user);await available(previous.id,user);

    const at=new Date().toISOString();

    if(!canApproveProposal(user)){

      if(record.agentTransferRequest&&!record.agentTransferRequest.decision)throw new AppError('An agent change is already awaiting supervisor approval.',409);

      record.agentTransferRequest={id:randomUUID(),at,by:user.id,previousId:previous.id,previousRevision:previous.revision,identity:transferIdentity(record),previousIdentity:transferIdentity(previous),reference:body.reference,note:body.note,attachment:{storage,filename:bor.filename,mime:bor.mime}};

      audit(record,user,'Requested supervisor approval for agent change with BOR '+body.reference);await persist(record,body.revision);

      await notify(record,'Agent change awaiting approval',record.fields.company+' · '+body.reference,(await allUsers()).filter(person=>person.active&&canApproveProposal(person)).map(person=>person.id));return record;

    }



    previous.closure={kind:'transferred',at,by:user.id,reason:'Verified BOR '+body.reference+' — transferred to '+record.fields.agentName,relatedId:id};

    previous.status='Transferred';audit(previous,user,'Client transferred by verified BOR to '+id);await persist(previous,body.previousRevision);

    if(record.agentTransferRequest&&!record.agentTransferRequest.decision)record.agentTransferRequest.decision={by:user.id,at,action:'approve',note:body.note};

    record.bor={fromInquiryId:previous.id,at,by:user.id,reference:body.reference,note:body.note,attachment:{storage,filename:bor.filename,mime:bor.mime}};

    record.clientReview=await reviewFor(record);

    if(record.clientReview.state!=='clear')throw new AppError('Another matching registration needs review before this transfer.',409);

    audit(record,user,'Accepted verified BOR '+body.reference+'; client transferred from '+previous.id+'. '+body.note);await persist(record,body.revision);

    await db.run('DELETE FROM inquiry_activity WHERE inquiry_id IN (?,?)',id,previous.id);await db.run("DELETE FROM inquiry_handover WHERE inquiry_id IN (?,?)",id,previous.id);

    await notify(record,'Client transferred by BOR',record.fields.agentName+' now holds the client registration. Verified by '+user.name+'.',(await allUsers()).filter(person=>person.active).map(person=>person.id));
    // Both Division Heads / SOAs are told in the app (PO 2026-12-13); the previous one is not told who the new agent is.
    const company=record.fields.company||record.id;
    if(record.ownerId)await notify(record,'BOR accepted: client transferred to you',`${company} is now registered to your agent${record.fields.agentName?' '+record.fields.agentName:''}. Franchising verified the BOR.`,[record.ownerId],true);
    if(previous.ownerId&&previous.ownerId!==record.ownerId)await notify(previous,'Client transferred to another agent',`${company} moved to another agent after a verified BOR. Its protection for your agent has ended.`,[previous.ownerId],true);
    return record;

  });used=true;return saved;}finally{if(written&&!used)await deleteQuietly(storage);}

}



const ownerBorSchema=z.object({reference:z.string().trim().min(3,'Enter the BOR reference or date (at least 3 characters).').max(300),note:z.string().trim().max(1000).optional()});
const NOT_HELD='This client is not held by another agent.';
/**
 * A Division Head / SOA sends a BOR for a client another agent holds (PO 2026-12-13). Nothing is transferred: it becomes the same "agent change awaiting
 * supervisor approval" request staff create, which Franchising checks and a Head or approving Supervisor decides. Same ownership rule as progress reports.
 * The owner learns nothing about the other registration from any answer here.
 */
export async function requestBorFromOwner(id:string,user:Staff,form:FormData){
  if(!canFileProgressReport(user))throw new AppError('Only the Division Head or SOA who filed this client can send a BOR.',403);
  const text=(name:string)=>{const value=form.get(name);return typeof value==='string'&&value.trim()?value:undefined;};
  const body=ownerBorSchema.parse({reference:text('reference')??'',note:text('note')});
  const notFound=()=>new AppError('Not found',404);
  const early=await inquiry(id).catch(()=>{throw notFound();});
  if(!early.ownerId||!(await visibleOwnerIds(user)).has(early.ownerId))throw notFound();
  if(early.agentTransferRequest&&!early.agentTransferRequest.decision)throw new AppError('A BOR is already waiting for Franchising.',409);
  const bor=await readBorFile(form),storage='bor/'+randomUUID()+bor.ext;let written=false,used=false;
  try{await files().put(storage,bor.bytes,{contentType:bor.mime});written=true;const saved=await transaction(async()=>{
    const record=await lockedInquiry(id);
    if(!record.ownerId||!(await visibleOwnerIds(user)).has(record.ownerId))throw notFound();
    if(record.agentTransferRequest&&!record.agentTransferRequest.decision)throw new AppError('A BOR is already waiting for Franchising.',409);
    if(record.closure||(await stateFor(record)).state==='archived')throw new AppError(NOT_HELD,409);
    const matches=(await reviewFor(record)).matches;
    if(matches.length!==1||matches[0].related||matches[0].sameAgent)throw new AppError(NOT_HELD,409);
    if(matches[0].expired)throw new AppError('The other agent’s protection has ended, so no BOR is needed. Franchising will review the client.',409);
    const previous=await inquiry(matches[0].inquiryId);
    if(sameRegisteredAgent(record,previous))throw new AppError(NOT_HELD,409);
    const at=new Date().toISOString(),revision=record.revision,handled=[...record.handledBy];
    record.agentTransferRequest={id:randomUUID(),kind:'bor',source:'owner',at,by:user.id,previousId:previous.id,previousRevision:previous.revision,identity:transferIdentity(record),previousIdentity:transferIdentity(previous),reference:body.reference,note:body.note||'Sent by '+user.name+' in the portal.',attachment:{storage,filename:bor.filename,mime:bor.mime}};
    audit(record,user,'BOR '+body.reference+' sent in the portal by '+user.name+' for Franchising to check');
    record.handledBy=handled; // an owner never becomes one of the staff who handled the client
    await persist(record,revision);
    const company=record.fields.company||record.id;
    await notify(record,'Agent change awaiting approval',`${company} · BOR from ${user.name} in the portal · ${body.reference}`,(await allUsers()).filter(person=>person.active&&canApproveProposal(person)).map(person=>person.id));
    await notify(record,'BOR received',`${company} · Franchising will check the BOR and tell you the result here.`,[record.ownerId],true);
    return record;
  });used=true;return saved;}finally{if(written&&!used)await deleteQuietly(storage);}
}

const quickBorSchema=z.object({
  company:z.string().trim().min(2,'Enter the account name.').max(200).refine(v=>!/^n\/a$/i.test(v),'Enter the account name.'),
  sector:z.enum(['Private','DepEd','Government']).default('Private'),
  agentName:z.string().trim().min(2,'Enter the name of the agent who found this client.').max(120).refine(v=>!/^n\/a$/i.test(v),'Enter the name of the agent who found this client.'),
  branch:z.string().trim().max(120).optional(),
  reference:z.string().trim().min(3,'Enter the BOR reference or date (at least 3 characters).').max(300),
  note:z.string().trim().max(1000).optional(),
});
const QUICK_BOR_NO_MATCH='No active protected account held by another agent matches that name. You can submit it as a normal inquiry instead.';
const manilaTodayStr=()=>new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Manila'}).format(new Date());
const manilaYearStr=()=>manilaTodayStr().slice(0,4);
const OWNER_DAILY_CAP=25;

/**
 * Quick BOR transfer from the owner portal: accepts only Company, Sector, Agent name, Branch, Reference, Note and the signed BOR file (no 16-field re-entry).
 * Checks privately server-side against active protected accounts without ever listing or revealing the current holder.
 * If this owner (or their visible division) already has a held inquiry for that client, attaches the BOR directly to it.
 */
export async function quickBorFromOwner(user:Staff,form:FormData):Promise<{matched:false;message:string}|{matched:true;inquiryId:string}>{
  if(!canFileProgressReport(user))throw new AppError('Only a Division Head or SOA can send a BOR transfer.',403);
  const text=(name:string)=>{const value=form.get(name);return typeof value==='string'?value.trim():'';};
  const body=quickBorSchema.parse({
    company:text('company'),
    sector:(text('sector')||'Private') as 'Private'|'DepEd'|'Government',
    agentName:text('agentName'),
    branch:text('branch')||undefined,
    reference:text('reference'),
    note:text('note')||undefined,
  });
  const bor=await readBorFile(form);
  await checkRate('bor-quick:'+user.id);
  const divisionTable=await getDivisionTable();
  const baseFields={company:body.company,sector:body.sector,agentName:body.agentName,branch:body.branch||'',requestDate:manilaTodayStr(),division:user.division||'Unconfirmed',agentEmail:user.email};
  const probeAt=new Date().toISOString();
  const probe:InquiryRecord={
    id:'PROBE-'+randomUUID(),revision:1,status:'New inquiry',createdAt:probeAt,updatedAt:probeAt,
    fields:{...baseFields},
    source:{filename:'Quick BOR.xlsx',storage:'',format:'xlsx',sheet:'',cells:[],fields:{...baseFields},receivedAt:probeAt,sender:user.email,origin:'manual'},
    email:defaultEmail(baseFields),emailOverrides:[],templateId:'',submissions:[],handledBy:[],history:[],chat:[],notes:'',returnNote:'',returnFlags:[],detailRequests:[],
  };
  applyOwner(probe,user);
  ownBranch(probe,user,divisionTable);

  // Check if the owner (or their division) already has a held inquiry matching this company ready for BOR upload.
  const visible=await visibleOwnerIds(user);
  const ownIds=[...visible];
  if(ownIds.length){
    const existingRows=await db.all<{data:string}>(`SELECT data FROM inquiries WHERE ${jsonText(db,'data','ownerId')} IN (${ownIds.map(()=>'?').join(',')})`,...ownIds);
    const probeReview=await reviewFor(probe);
    const targetMatch=probeReview.matches.length===1&&!probeReview.matches[0].related&&!probeReview.matches[0].sameAgent&&!probeReview.matches[0].expired?probeReview.matches[0]:undefined;
    if(!targetMatch)return {matched:false,message:QUICK_BOR_NO_MATCH};
    for(const row of existingRows){
      const existing=JSON.parse(row.data) as InquiryRecord;
      if(existing.closure)continue;
      if(existing.agentTransferRequest&&!existing.agentTransferRequest.decision)continue;
      const rev=await reviewFor(existing,false);
      if(rev.matches.length===1&&rev.matches[0].inquiryId===targetMatch.inquiryId&&!rev.matches[0].related&&!rev.matches[0].sameAgent&&!rev.matches[0].expired){
        await requestBorFromOwner(existing.id,user,form);
        return {matched:true,inquiryId:existing.id};
      }
    }
  }else{
    const probeReview=await reviewFor(probe);
    const targetMatch=probeReview.matches.length===1&&!probeReview.matches[0].related&&!probeReview.matches[0].sameAgent&&!probeReview.matches[0].expired?probeReview.matches[0]:undefined;
    if(!targetMatch)return {matched:false,message:QUICK_BOR_NO_MATCH};
  }

  // Verified active match held by another agent — store the BOR letter and minimal workbook, then commit atomically under registry lock.
  const safeName=body.company.replace(/[\\/:*?"<>|\r\n]+/g,' ').slice(0,80).replace(/[\s.]+$/,'').trim()||'Account';
  const formBytes=await sampleForm({...probe.fields,sector:body.sector});
  const source=await parseForm(formBytes,'BOR transfer – '+safeName+'.xlsx',user.email);
  source.sourceHash=createHash('sha256').update(formBytes).digest('hex');
  source.sender=user.email;source.origin='manual';
  const borStorage='bor/'+randomUUID()+bor.ext;
  let borWritten=false,committed=false;
  try{
    await files().put(borStorage,bor.bytes,{contentType:bor.mime});borWritten=true;
    const saved=await transaction(async()=>{
      await db.lock('intake-cap:'+user.id);
      const since=new Date(Date.now()-86400000).toISOString();
      const recent=await db.get<{n:number}>(`SELECT COUNT(*) AS n FROM inquiries WHERE ${jsonText(db,'data','ownerId')}=? AND ${jsonText(db,'data','createdAt')}>?`,user.id,since);
      if(Number(recent?.n||0)>=OWNER_DAILY_CAP)throw new AppError(`You can submit up to ${OWNER_DAILY_CAP} inquiries a day. Contact franchising if you need to send more.`,429);
      const at=new Date().toISOString();
      const record:InquiryRecord={
        id:'INQ-'+manilaYearStr()+'-00000',revision:1,status:'New inquiry',createdAt:at,updatedAt:at,
        fields:{...source.fields},source,email:defaultEmail(source.fields),emailOverrides:[],templateId:'',submissions:[],handledBy:[],
        history:[{id:randomUUID(),at,actorId:user.id,actor:user.name,action:'Submitted via BOR transfer by '+user.name+' with BOR '+body.reference}],
        chat:[],notes:'',returnNote:'',returnFlags:[],detailRequests:[],
      };
      applyOwner(record,user);
      ownBranch(record,user,divisionTable);
      await lockRegistry(record);
      const earlier=(await matchingInquiries(record)).map(other=>Date.parse(other.createdAt)+1).filter(Number.isFinite);
      record.createdAt=record.updatedAt=new Date(Math.max(Date.now(),Date.parse(at),...earlier)).toISOString();
      const review=await reviewFor(record);
      if(review.matches.length!==1||review.matches[0].related||review.matches[0].sameAgent||review.matches[0].expired){
        throw new AppError(QUICK_BOR_NO_MATCH,409);
      }
      const previous=await inquiry(review.matches[0].inquiryId);
      if(sameRegisteredAgent(record,previous))throw new AppError(QUICK_BOR_NO_MATCH,409);
      record.id='INQ-'+manilaYearStr()+'-'+String(await nextInquiryNumber()).padStart(5,'0');
      await updateClientReview(record,user);
      record.agentTransferRequest={
        id:randomUUID(),kind:'bor',source:'owner',at:record.createdAt,by:user.id,
        previousId:previous.id,previousRevision:previous.revision,
        identity:transferIdentity(record),previousIdentity:transferIdentity(previous),
        reference:body.reference,note:body.note||'Sent by '+user.name+' via BOR transfer.',
        attachment:{storage:borStorage,filename:bor.filename,mime:bor.mime},
      };
      record.handledBy=[];
      await persist(record);
      const company=record.fields.company||record.id;
      await notify(record,'Agent change awaiting approval',`${company} · BOR from ${user.name} in the portal · ${body.reference}`,(await allUsers()).filter(person=>person.active&&canApproveProposal(person)).map(person=>person.id));
      await notify(record,'BOR received',`${company} · Franchising will check the BOR and tell you the result here.`,[user.id],true);
      return record;
    });
    committed=true;
    return {matched:true,inquiryId:saved.id};
  }finally{
    if(!committed){
      await deleteQuietly(source.storage);
      if(borWritten)await deleteQuietly(borStorage);
    }
  }
}

export async function decideAgentTransfer(id:string,user:Staff,input:unknown){

  if(!canApproveProposal(user))throw new AppError('Supervisor approval is required for an agent change.',403);

  const body=z.object({revision:z.number().int(),requestId:z.string(),action:z.enum(['approve','reject']),note:z.string().trim().min(10).max(3000)}).strict().parse(input);

  const record=await inquiry(id),pending=record.agentTransferRequest;

  if(record.revision!==body.revision||!pending||pending.id!==body.requestId||pending.decision)throw new AppError('This agent-change request changed. Reload it.',409);

  const previous=await inquiry(pending.previousId);

  if(body.action==='reject')return await transaction(async()=>{const current=await inquiry(id);if(current.revision!==body.revision)throw new AppError('Reload this request.',409);await available(id,user);current.agentTransferRequest!.decision={by:user.id,at:new Date().toISOString(),action:'reject',note:body.note};audit(current,user,'Rejected agent change: '+body.note);await persist(current,body.revision);await notify(current,'Agent change rejected',body.note,[pending.by]);if(pending.kind!=='expiry'&&current.ownerId)await notify(current,'BOR not accepted',`${current.fields.company||current.id} · ${body.note}`,[current.ownerId],true);return current;});

  if(transferIdentity(record)!==pending.identity||transferIdentity(previous)!==pending.previousIdentity||previous.revision!==pending.previousRevision)throw new AppError('Client details or the previous registration changed. Submit a fresh agent-change request.',409);

  if(pending.kind==='expiry')return await reviewClientRegistration(id,user,{revision:record.revision,action:'reassign-expired',note:body.note});
  if(!pending.attachment)throw new AppError('BOR evidence is missing.',409);
  const form=new FormData();Object.entries({revision:String(record.revision),previousId:previous.id,previousRevision:String(previous.revision),reference:pending.reference,note:pending.note+'; Supervisor approval: '+body.note,verified:'true'}).forEach(([key,value])=>form.set(key,value));

  form.set('file',new File([new Uint8Array(await files().get(pending.attachment.storage))],pending.attachment.filename,{type:pending.attachment.mime}));

  return await transferWithBor(id,user,form);

}


export async function requestExpiredTransfer(id:string,user:Staff,input:unknown){
 const body=z.object({revision:z.number().int(),note:z.string().trim().min(10).max(3000)}).strict().parse(input);
 return await transaction(async()=>{const record=await lockedInquiry(id);if(record.revision!==body.revision)throw new AppError('Reload this inquiry.',409);await available(id,user);
 // The previous registration is only known after matching (idx-sync), so its lease comes later; a rare deadlock here is detected and retried (40P01).
 const matches=(await reviewFor(record)).matches;
 if(matches.some(match=>match.related))throw new AppError('A related unit is decided by an approving supervisor.',409);
 if(record.closure||matches.length!==1||!matches[0].expired||matches[0].sameAgent)throw new AppError('Review one expired registration for a different agent before requesting a change.',409);
 if(record.agentTransferRequest&&!record.agentTransferRequest.decision)throw new AppError('An agent change is already pending.',409);
 const previous=await inquiry(matches[0].inquiryId);await available(previous.id,user);
 record.agentTransferRequest={id:randomUUID(),kind:'expiry',at:new Date().toISOString(),by:user.id,previousId:previous.id,previousRevision:previous.revision,identity:transferIdentity(record),previousIdentity:transferIdentity(previous),reference:'Expired registration',note:body.note};
 audit(record,user,'Requested supervisor approval for new agent after expiry: '+body.note);await persist(record,body.revision);await notify(record,'Agent change awaiting approval',record.fields.company+' · previous registration expired',(await allUsers()).filter(p=>p.active&&canApproveProposal(p)).map(p=>p.id));return record;});
}
