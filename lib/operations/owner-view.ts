import { createHash } from 'node:crypto';
import { AppError, allUsers, audit, catalog, moaCatalog, db, inquiries, jsonParam, emitNotice, persist, transaction } from './database';
import { templateDescription } from './template-descriptions';
import { deliveredSubmission, hasPendingReport, lastActivityAt, protectionDaysLeft, protectionFor, protectionExpired, revisionBlocked } from './client-rules';
import { lockedInquiry, synchronizeInquiryIndex, stateFor } from './inquiry-index';
import { detailLabel, detailsRequestAnswerable, openDetailsRequest } from './detail-items';
import { isOwnerScoped } from './permissions';
import { recordServerError } from './problem-reports';
import { jsonText } from './sql-dialect';
import { getDivisionTable } from './division-table';
import { divisionBranches, listedBranch, visibleOwnerIds } from './owner-access';
import { MOA_REVISION_ITEMS, REVISION_ITEMS, openRevisionRequest, reportStatus } from './types';
import { hasActiveMoa, moaRequestBlocked, moaReleased, moaRevisionBlocked, prefillMoaFields, releasedMoa, suggestedMoaTemplate } from './moa-rules';
import type { CatalogTemplate, ClientState, InquiryRecord, MoaRevisionItem, Notice, RevisionItem, Staff } from './types';

// Everything a Division Head / SOA may see. Nothing here returns an InquiryRecord: each value is copied field by field into a small DTO, so a field
// added to the record later can never leak by accident. NOT in the DTO: notes, chat, history, other agents, client-review matches, other inquiries'
// ids, staff or internal fields, email bodies, customization, storage paths.

export type OwnerReport = { id:string; submittedAt:string; summary:string; reference:string; status:'pending'|'approved'|'rejected'; decidedAt:string|null; rejectReason:string|null; hasAttachment:boolean };
export type OwnerClient = {
  id:string; client:string; status:string; createdAt:string; lastActivityAt:string; division:string; branch:string;
  /** Who owns (submitted) the client, and whether that is the signed-in user. A Division Head also sees their SOAs' clients (PO, 2026-11-19). */
  submittedBy:string; mine:boolean;
  protection:{ startedAt:string; expiresAt:string; daysLeft:number; held:boolean }|null;
  /** A BOR for this client (sent by the owner or by Franchising): its status only, never the other agent or registration (PO 2026-12-13). */
  bor:{ status:'pending'|'approved'|'rejected'; at:string; reference:string; reason:string|null; decidedAt:string|null }|null;
  /** Held by another agent whose protection is still running, and no BOR is waiting: the owner may upload one. */ canUploadBor:boolean;
  /** The agent named on the inquiry (typed by the Division Head / SOA): who the client belongs to (PO 2026-12-13). */ agentName:string;
  progressReports:OwnerReport[]; hasSentProposal:boolean; sentAt:string|null; /** Template of the released proposal: marked "Current" and not selectable in a revision. */ currentTemplateId:string|null;
  /** The details franchising asked for in the app, still unanswered; null otherwise. `revision` is the inquiry revision `POST owner-details` expects. No staff name. */
  /** Newest first. */ revisionRequests:OwnerRevision[];
  /** True only while the proposal is released, protection is active and no request is open (the server re-checks on POST). */ canRequestRevision:boolean;
  /** The MOA card. Always present (status 'none' with defaults before any request) so the request dialog can pre-fill. */ moa:OwnerMoa;
  /** True only for a released proposal with active protection, no open proposal revision and no MOA request open (the server re-checks on POST). */ canRequestMoa:boolean;
  /** Only populated when the inquiry itself was declined/rejected (never for BOR transfers, which keep the new agent private). */
  rejection: { reason: string; at: string } | null;
  /** Timestamp when the owner manually moved a released-MOA client into Archives (never affects Franchising status). */
  ownerArchivedAt: string | null;
  /** True when the MOA is released with no open MOA revision and the client has not yet been archived by the owner. */
  canArchive: boolean;
  detailsRequest:null|{ revision:number; askedAt:string; note:string; items:{ key:string; label:string; value:string }[] };
};
/** One revision request as the owner sees it: labels, never staff names. */
export type OwnerRevision = { id:string; at:string; items:{ key:RevisionItem; label:string }[]; note:string; /** The template picked with "Different template / plan". */ template:string|null; status:'open'|'done'|'lapsed'|'closed'; /** Why franchising closed it without changes. */ closedReason:string|null; doneAt:string|null; fromVersion:number; doneVersion:number|null };
/** One MOA revision request as the owner sees it: labels, never staff names. */
export type OwnerMoaRevision = { id:string; at:string; items:{ key:MoaRevisionItem; label:string }[]; note:string; template:string|null; status:'open'|'done'|'lapsed'|'closed'; closedReason:string|null; doneAt:string|null; fromVersion:number; doneVersion:number|null; doneRelease:number|null };
/** The MOA as the owner sees it. 'released' once any MOA is released (also while a revision is open); 'requested' only before the first release. */
export type OwnerMoa = { status:'none'|'requested'|'released'|'closed'|'cancelled'; requestedAt:string|null; releasedAt:string|null; version:number|null; releaseCount:number|null; closedReason:string|null; revisionRequests:OwnerMoaRevision[]; canCancel:boolean; canRequestRevision:boolean; defaultSignatory:string; defaultDesignation:string; suggestedTemplateId:string|null; currentTemplateId:string|null };
export type OwnerNotice = { id:string; inquiryId:string; title:string; message:string; at:string; read:boolean };
export type OwnerUser = Pick<Staff,'id'|'name'|'email'|'role'|'position'|'division'|'phone'|'username'|'mustChangePassword'> & { /** SOA: their branch when listed today. */ branch?:string; /** Division Head: the branches they pick from when submitting. */ branches?:string[] };

export const ownerUser=(user:Staff):OwnerUser=>({id:user.id,name:user.name,email:user.email,role:user.role,position:user.position,division:user.division,phone:user.phone,username:user.username,mustChangePassword:user.mustChangePassword});
async function ownerUserWithBranch(user:Staff):Promise<OwnerUser>{
  const table=await getDivisionTable(),branch=user.role==='SOA'?listedBranch(table,user.division,user.branch):undefined;
  return {...ownerUser(user),...(branch?{branch}:{}),...(user.role==='DivisionHead'?{branches:divisionBranches(table,user.division)}:{})};
}
const notFound=()=>new AppError('Not found',404);
const sentSubmission=deliveredSubmission; // the latest DELIVERED version: a revision in preparation or awaiting approval never replaces what the owner holds

/** Short, owner-facing label for the internal status. */
export function ownerStatusLabel(record:InquiryRecord,state:ClientState):string{
  if(state.state==='duplicate'&&!record.closure)return 'Already protected';
  if(record.closure)return record.closure.kind==='transferred'?'Transferred':'Rejected';
  if(state.state==='archived')return 'Protection expired';
  if(state.state==='identify')return 'Received';
  if(openRevisionRequest(record))return 'Revision requested'; // until the new version is released, whatever the staff step is
  switch(record.status){
    case 'New inquiry':return 'Received';
    case 'Preparing proposal':case 'Needs correction':return 'Preparing proposal';
    case 'Waiting for agent details':return 'Waiting for your details';
    case 'Revision requested':return 'Revision requested';
    case 'Awaiting approval':case 'Supervisor editing':return 'Proposal under review';
    case 'Approved — sending':case 'Approved — email failed':return 'Proposal approved';
    case 'Sent':return 'Released';
    case 'Declined':return 'Rejected';
    case 'Transferred':return 'Transferred';
    default:return 'Received';
  }
}
/** Built by an explicit allow-list: no staff names or ids, notes, warnings, return notes, storage keys, hashes or template content. */
export function ownerMoaDto(record:InquiryRecord,now=Date.now(),moas:CatalogTemplate[]=[]):OwnerMoa{
  const track=record.moa,released=moaReleased(record),delivered=(track?.submissions||[]).filter(item=>item.delivery),lastDelivered=releasedMoa(track),lastRequest=track?.requests?.at(-1),fill=prefillMoaFields(record);
  const status:OwnerMoa['status']=released?'released':hasActiveMoa(record)?'requested':lastRequest?.status==='closed'?'closed':lastRequest?.status==='cancelled'?'cancelled':'none';
  const proposalTemplate=sentSubmission(record)?.generated.templateId||record.templateId;
  return {
    status,requestedAt:lastRequest?.at||null,releasedAt:lastDelivered?.delivery?.at||null,version:lastDelivered?.version??null,releaseCount:delivered.length||null,closedReason:status==='closed'?lastRequest?.closedReason||null:null,
    revisionRequests:[...(track?.revisionRequests||[])].reverse().map(item=>{
      const idx=item.doneVersion==null?-1:delivered.findIndex(sub=>sub.version===item.doneVersion);
      return {id:item.id,at:item.at,items:item.items.map(key=>({key,label:MOA_REVISION_ITEMS.find(entry=>entry.key===key)?.label||key})),note:item.note,template:item.templateName||null,status:item.status==='open'?(record.closure?'lapsed' as const:'open' as const):item.status==='cancelled'?'lapsed' as const:item.status==='closed'?'closed' as const:'done' as const,closedReason:item.status==='closed'?item.closedReason||null:null,doneAt:item.doneAt||(item.status==='closed'?item.closedAt:undefined)||null,fromVersion:item.fromVersion,doneVersion:item.doneVersion??null,doneRelease:idx>=0?idx+1:null};
    }),
    canCancel:hasActiveMoa(record)&&!released,canRequestRevision:!moaRevisionBlocked(record,now),
    defaultSignatory:fill.signatory,defaultDesignation:fill.designation,
    suggestedTemplateId:suggestedMoaTemplate(proposalTemplate,moas)?.id||null,currentTemplateId:released?lastDelivered?.generated.templateId||null:null
  };
}
export function ownerClientDto(record:InquiryRecord,state:ClientState,now=Date.now(),viewer?:string,moas:CatalogTemplate[]=[]):OwnerClient{
  const protection=protectionFor(record),sent=sentSubmission(record),open=detailsRequestAnswerable(record)?openDetailsRequest(record):undefined;
  const moa=ownerMoaDto(record,now,moas);
  const canArchive=moa.status==='released'&&!record.closure&&state.state!=='archived'&&!moa.revisionRequests.some(r=>r.status==='open')&&!record.ownerArchivedAt;
  return {
    id:record.id,client:record.fields.company||'Client details pending',status:ownerStatusLabel(record,state),createdAt:record.createdAt,lastActivityAt:lastActivityAt(record),
    division:record.fields.division||'',branch:record.fields.branch||'',
    // The owner's name only on someone else's client (a Division Head viewing an SOA's); never on the viewer's own.
    submittedBy:viewer&&record.ownerId!==viewer?record.ownerAgent?.name||'':'',mine:!!viewer&&record.ownerId===viewer,
    protection:protection?{startedAt:protection.startedAt,expiresAt:protection.expiresAt,daysLeft:protectionDaysLeft(protection,now),held:hasPendingReport(record)}:null,
    progressReports:(record.progressReports||[]).map(report=>({id:report.id,submittedAt:report.recordedAt,summary:report.summary,reference:report.reference,status:reportStatus(report),decidedAt:report.decidedAt||null,rejectReason:reportStatus(report)==='rejected'?report.rejectReason||null:null,hasAttachment:!!report.attachment})).sort((a,b)=>b.submittedAt.localeCompare(a.submittedAt)),
    bor:ownerBor(record),canUploadBor:canUploadBor(record,state),agentName:record.fields.agentName||'',
    hasSentProposal:!!sent,sentAt:sent?.delivery?.at||null,currentTemplateId:sent?.generated.templateId||null,
    revisionRequests:(record.revisionRequests||[]).map(item=>({id:item.id,at:item.at,items:item.items.map(key=>({key,label:REVISION_ITEMS.find(entry=>entry.key===key)?.label||key})),note:item.note,template:item.templateName||null,status:item.status==='open'?(state.state==='archived'||record.closure?'lapsed' as const:'open' as const):item.status==='cancelled'?'lapsed' as const:item.status==='closed'?'closed' as const:'done' as const,closedReason:item.status==='closed'?item.closedReason||null:null,doneAt:item.doneAt||(item.status==='closed'?item.closedAt:undefined)||null,fromVersion:item.fromVersion,doneVersion:item.doneVersion??null})).sort((a,b)=>b.at.localeCompare(a.at)),
    canRequestRevision:!revisionBlocked(record,now),
    moa,canRequestMoa:!moaRequestBlocked(record,now),
    rejection:record.closure?.kind==='declined'?{reason:record.closure.reason,at:record.closure.at}:null,
    ownerArchivedAt:record.ownerArchivedAt||null,
    canArchive,
    detailsRequest:open?{revision:record.revision,askedAt:open.updatedAt||open.at,note:open.note||'',items:(open.items||[]).map(key=>({key,label:detailLabel(key,!!state.unit),value:record.fields[key]||''}))}:null,
  };
}
function ownerBor(record:InquiryRecord):OwnerClient['bor']{
  const request=record.agentTransferRequest;
  if(request&&request.kind!=='expiry')return {status:!request.decision?'pending':request.decision.action==='approve'?'approved':'rejected',at:request.at,reference:request.reference,reason:request.decision?.action==='reject'?request.decision.note:null,decidedAt:request.decision?.at||null};
  if(record.bor)return {status:'approved',at:record.bor.at,reference:record.bor.reference,reason:null,decidedAt:record.bor.at}; // transferred directly by a Head / Supervisor
  return null;
}
function canUploadBor(record:InquiryRecord,state:ClientState){
  const match=state.matches.length===1?state.matches[0]:undefined;
  return state.state==='duplicate'&&!record.closure&&!!match&&!match.related&&!match.sameAgent&&!match.expired&&!(record.agentTransferRequest&&!record.agentTransferRequest.decision);
}
/** The clients this Division Head / SOA may see: their own, plus (Division Head) their division's SOAs' clients. */
async function owned(user:Staff):Promise<InquiryRecord[]>{
  if(!isOwnerScoped(user))throw new AppError('Not allowed.',403);
  const ids=[...await visibleOwnerIds(user)];
  if(!ids.length)return [];
  const rows=await db.all<{data:string}>(`SELECT data FROM inquiries WHERE ${jsonText(db,'data','ownerId')} IN (${ids.map(()=>'?').join(',')})`,...ids);
  return rows.map(row=>JSON.parse(row.data) as InquiryRecord).filter(record=>!!record.ownerId&&ids.includes(record.ownerId));
}
async function dtos(records:InquiryRecord[],viewer?:string):Promise<OwnerClient[]>{
  await synchronizeInquiryIndex(); // a write: before the reads below
  const now=Date.now(),result:OwnerClient[]=[],moas=await moaCatalog();
  for(const record of records)result.push(ownerClientDto(record,await stateFor(record,false,now),now,viewer,moas));
  return result.sort((a,b)=>b.lastActivityAt.localeCompare(a.lastActivityAt)||a.id.localeCompare(b.id));
}
/**
 * At most one in-app reminder per client per threshold (7 and 2 days left). The notification id is derived from client + expiry + threshold and
 * inserted with ON CONFLICT DO NOTHING, so loading the app any number of times (or from two devices) creates it once, and it comes back only after
 * an approved report moves the expiry. When first seen already inside 2 days, only the 2-day reminder is created.
 */
/** The 7/2-day rule shared by the owner and the staff reminders: null when no reminder is due for this record now. */
export function reminderDue(record:InquiryRecord,now=Date.now()):{threshold:2|7;days:number;expiresAt:string}|null{
  const protection=protectionFor(record);
  if(!protection||record.closure||hasPendingReport(record)||protectionExpired(record,protection,now))return null;
  const days=protectionDaysLeft(protection,now),threshold=days<=2?2:days<=7?7:0;
  return threshold?{threshold,days,expiresAt:protection.expiresAt}:null;
}
const reminderId=(prefix:string,record:InquiryRecord,due:{threshold:number;expiresAt:string})=>prefix+createHash('sha256').update([record.id,due.expiresAt,due.threshold].join('|')).digest('hex').slice(0,40);
export async function ownerReminders(user:Staff,records:InquiryRecord[],now=Date.now()){
  for(const record of records){
    if(record.ownerArchivedAt)continue;
    const due=reminderDue(record,now);
    if(!due)continue;
    const {days}=due,id=reminderId('reminder-',record,due);
    const notice:Notice={id,inquiryId:record.id,title:'Protection ending soon',message:`${record.fields.company||'Your client'} · protection ends in ${days} day${days===1?'':'s'}. File a progress report to renew it.`,at:new Date(now).toISOString(),recipientIds:[user.id],readBy:[]};
    const inserted=await db.run('INSERT INTO notifications(id,data) VALUES (?,?) ON CONFLICT (id) DO NOTHING',id,jsonParam(notice));
    if(inserted.changes)await emitNotice(notice,record.fields.company||'');
  }
}
const manilaDay=(value:string)=>new Intl.DateTimeFormat('en-US',{month:'short',day:'numeric',year:'numeric',timeZone:'Asia/Manila'}).format(new Date(value));
/**
 * Staff reminders (feedback round 2026-11-08, PO Q1): the employees who handled the client (handledBy plus the preparer of the sent version) and
 * every active Head and Supervisor, at 7 and 2 days left. Same rule (reminderDue) and the same dedupe as the owner reminders: one notice per client
 * per threshold per protection period, keyed by record + expiry + threshold and inserted with ON CONFLICT DO NOTHING, so re-runs, reloads and
 * parallel instances create it once and only the inserting call pushes. Owner-scoped users are never recipients here (their own owner reminder covers
 * their own client; another owner's client must never reach them). Returns the number of notices created.
 */
export async function staffProtectionReminders(now=Date.now()):Promise<number>{
  const records=await inquiries(),people=await allUsers(),active=new Map(people.filter(p=>p.active&&!isOwnerScoped(p)&&p.role!=='Admin').map(p=>[p.id,p]));
  const leads=[...active.values()].filter(p=>p.role==='Head'||p.role==='Supervisor').map(p=>p.id);
  let created=0;
  for(const record of records){
    const due=reminderDue(record,now);
    if(!due)continue;
    const sender=record.submissions.filter(item=>item.delivery&&!item.delivery.dryRun).at(-1)?.submittedBy;
    const recipientIds=[...new Set([...record.handledBy,...(sender?[sender]:[]),...leads])].filter(id=>active.has(id));
    if(!recipientIds.length)continue;
    const id=reminderId('staff-reminder-',record,due),client=record.fields.company||'Client details pending';
    const notice:Notice={id,inquiryId:record.id,title:'Protection ending soon',message:`${client}: protection ends in ${due.days} day${due.days===1?'':'s'} (${manilaDay(due.expiresAt)}). Ask the agent for a progress report or the client will be released.`,at:new Date(now).toISOString(),recipientIds,readBy:[]};
    const inserted=await db.run('INSERT INTO notifications(id,data) VALUES (?,?) ON CONFLICT (id) DO NOTHING',id,jsonParam(notice));
    if(inserted.changes){created++;await emitNotice(notice,record.fields.company||'');}
  }
  return created;
}
const SLOT_MS=10*60000,SLOT_PREFIX='protection-reminder-slot:';
/** At most one sweep per 10-minute slot across all instances: the first INSERT of the slot's key wins. Old slot rows are removed by the winner. */
export async function claimReminderSlot(now=Date.now()):Promise<boolean>{
  const key=SLOT_PREFIX+String(Math.floor(now/SLOT_MS)).padStart(12,'0');
  try{
    if(await db.get('SELECT key FROM settings WHERE key=?',key))return false; // the usual case: a read, no write
    const claimed=await db.run('INSERT INTO settings(key,data) VALUES (?,?) ON CONFLICT (key) DO NOTHING',key,jsonParam({at:new Date(now).toISOString()}));
    // Older slots: every key between the prefix and this key starts with the prefix (keys compare byte by byte), so no LIKE.
    if(claimed.changes)await db.run('DELETE FROM settings WHERE key>=? AND key<?',SLOT_PREFIX,key);
    return !!claimed.changes;
  }catch(error){console.error('[reminders] slot claim failed:',(error as {code?:string})?.code||'error');return false;}
}
export async function runClaimedReminders(){try{await staffProtectionReminders();}catch(error){console.error('[reminders] sweep failed:',(error as {code?:string})?.code||'error');await recordServerError({method:'GET',route:['reminders','background-sweep'],status:500,error});}}
// Reminders go only to the owner of each client: the reminder id is per client and threshold, so a Division Head's load must never create
// (and so block) the SOA's own reminder.
const ownOnly=(user:Staff,records:InquiryRecord[])=>records.filter(record=>record.ownerId===user.id);
export async function listOwnerClients(user:Staff){
  const records=await owned(user);await ownerReminders(user,ownOnly(user,records));
  return dtos(records,user.id);
}
export async function ownedRecord(user:Staff,id:string){
  const row=await db.get<{data:string}>('SELECT data FROM inquiries WHERE id=?',id);
  const record=row?JSON.parse(row.data) as InquiryRecord:undefined;
  // Missing and not-yours look identical.
  if(!isOwnerScoped(user)||!record?.ownerId||!(await visibleOwnerIds(user)).has(record.ownerId))throw notFound();
  return record;
}
export async function ownerClient(user:Staff,id:string):Promise<OwnerClient>{
  return (await dtos([await ownedRecord(user,id)],user.id))[0];
}
/** Owner-portal archive / restore for MOA-released clients. Never alters Franchising status, protection, or MOA eligibility. */
export async function setOwnerArchive(id:string,user:Staff,archived:boolean):Promise<OwnerClient>{
  if(!isOwnerScoped(user))throw new AppError('Only the Division Head or SOA who owns this client can archive it.',403);
  const visible=await visibleOwnerIds(user);
  await transaction(async()=>{
    const record=await lockedInquiry(id).catch(()=>{throw notFound();});
    if(!record.ownerId||!visible.has(record.ownerId))throw notFound();
    const state=await stateFor(record);
    const revision=record.revision,handled=[...record.handledBy];
    if(archived){
      if(record.ownerArchivedAt)return;
      if(!moaReleased(record))throw new AppError('Only clients with a released MOA can be moved to Archives.',409);
      if(record.closure||state.state==='archived')throw new AppError('This client is already in Archives.',409);
      if((record.moa?.revisionRequests||[]).some(item=>item.status==='open'))throw new AppError('Finish or close the open MOA revision before archiving this client.',409);
      record.ownerArchivedAt=new Date().toISOString();
      record.ownerArchivedBy=user.id;
      audit(record,user,'Moved to owner portal Archives by '+user.name);
      record.handledBy=handled;
      await persist(record,revision);
      return;
    }
    if(!record.ownerArchivedAt)return;
    if(record.closure||state.state==='archived')throw new AppError('This client has ended and stays in Archives.',409);
    delete record.ownerArchivedAt;
    delete record.ownerArchivedBy;
    audit(record,user,'Restored from owner portal Archives by '+user.name);
    record.handledBy=handled;
    await persist(record,revision);
  });
  return await ownerClient(user,id);
}
/** The delivered proposal PDF only (never a draft or a submission waiting for approval). */
export async function ownerProposalFile(user:Staff,id:string){
  const record=await ownedRecord(user,id),sent=sentSubmission(record);
  if(!sent?.generated.pdf)throw notFound();
  return {record,storage:sent.generated.pdf,name:(sent.generated.filename||'Proposal')+'.pdf'};
}
/** The released MOA PDF only (never a draft or one awaiting approval). */
export async function ownerMoaFile(user:Staff,id:string){
  const record=await ownedRecord(user,id),sent=releasedMoa(record.moa);
  if(!sent?.generated.pdf)throw new AppError('No MOA has been released for this client.',404);
  return {record,storage:sent.generated.pdf,name:sent.delivery!.filename||'MOA.pdf'};
}
export async function ownerReportFile(user:Staff,id:string,reportId:string){
  const record=await ownedRecord(user,id),report=record.progressReports?.find(item=>item.id===reportId);
  if(!report?.attachment)throw notFound();
  return {record,attachment:report.attachment};
}
async function ownerNotices(user:Staff,owned:Set<string>):Promise<OwnerNotice[]>{
  const rows=await db.all<{data:string}>('SELECT n.data FROM notice_recipients r JOIN notifications n ON n.id=r.notice_id WHERE r.user_id=? ORDER BY r.at DESC,r.notice_id DESC LIMIT 100',user.id);
  return rows.map(row=>JSON.parse(row.data) as Notice).filter(notice=>notice.recipientIds.includes(user.id)&&owned.has(notice.inquiryId)).slice(0,50)
    .map(notice=>({id:notice.id,inquiryId:notice.inquiryId,title:notice.title,message:notice.message,at:notice.at,read:notice.readBy.includes(user.id)}));
}
/** The whole signed-in payload of a Division Head / SOA: themselves, their own clients and their own notifications. Nothing else. */
export async function ownerBootstrap(user:Staff){
  if(user.mustChangePassword)return {scoped:true as const,user:await ownerUserWithBranch(user),clients:[] as OwnerClient[],notifications:[] as OwnerNotice[],unreadCount:0};
  const records=await owned(user);await ownerReminders(user,ownOnly(user,records));
  const clients=await dtos(records,user.id),notifications=await ownerNotices(user,new Set(records.map(record=>record.id)));
  return {scoped:true as const,user:await ownerUserWithBranch(user),clients,notifications,unreadCount:notifications.filter(notice=>!notice.read).length};
}
/** Response to a Division Head / SOA's own submission. A duplicate reveals nothing about the other client or agent. */
export async function ownerIntakeResult(record:InquiryRecord){
  const client=(await dtos([record],record.ownerId))[0],alreadyProtected=client.status==='Already protected';
  return {client,alreadyProtected,...(alreadyProtected?{message:'This client is already protected.'}:{})};
}

/** The Templates page of a Division Head / SOA (PO, 2026-12-10): the active proposal templates by name and description only. Never a file path, source id,
 *  hash, document or template text; the route answers 403 to anyone who is not owner-scoped. */
/** Owners cannot preview a template, so the staff fallback ("Preview this template…") is replaced by a neutral line. A reviewed description is kept as is. */
const ownerDescription=(template:CatalogTemplate)=>{const text=templateDescription(template);return text.endsWith('Preview this template for its benefits, rates and eligibility.')?`${template.family} · ${template.variant}. Franchising will confirm the benefits and rates in your proposal.`:text;};
/** Family and variant drive the picker's category chips and card titles (PO 2026-12-12); still no file, source id, hash or template text. */
export async function ownerMoaTemplates():Promise<{id:string;name:string;family:string;variant:string;description:string}[]>{
  return (await moaCatalog()).filter(template=>template.active).map(template=>({id:template.id,name:template.name,family:template.family,variant:template.variant,description:template.description||`${template.family} · ${template.variant}. Franchising prepares this MOA from your released proposal.`}));
}
export async function ownerTemplates():Promise<{id:string;name:string;family:string;variant:string;description:string}[]>{
  return (await catalog()).filter(template=>template.active).map(template=>({id:template.id,name:template.name,family:template.family,variant:template.variant,description:ownerDescription(template)}));
}
