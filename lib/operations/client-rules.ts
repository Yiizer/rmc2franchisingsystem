import { proposalLockedByMoa } from './moa-state';
import { isSampleForm, openRevisionRequest, reportStatus } from './types';
import { companyName, normalizeClient } from './company-names';
import { matchOrganization } from './organizations';
import type { OrganizationList } from './organizations';
import type { ClientProtection, ClientReview, ClientState, DuplicateClientMatch, FormFields, InquiryRecord, Staff } from './types';

export const CLIENT_PROTECTION_DAYS=30;
export const CLIENT_PROTECTION_MS=CLIENT_PROTECTION_DAYS*24*60*60*1000;
export { normalizeClient };
function person(value:string=''){return normalizeClient(value).replace(/^(?:(?:dr|doctor|engr|engineer|atty|attorney|prof|professor|mr|mrs|ms|miss|hon)\s+)+/,'');}
const company=companyName;
function companyKeys(record:Pick<InquiryRecord,'fields'|'source'>){return [...new Set([company(record.fields.company),company(record.source.fields.company)].filter(Boolean))].sort();}
function personKeys(record:Pick<InquiryRecord,'fields'|'source'>){return [...new Set([person(record.fields.contactName),person(record.fields.addressee),person(record.source.fields.contactName),person(record.source.fields.addressee)].filter(Boolean))].sort();}
export function clientIdentity(record:Pick<InquiryRecord,'fields'|'source'>){return JSON.stringify({companies:companyKeys(record),people:personKeys(record),file:record.source.sourceHash||''});}
/** Organizations (PO 2026-12-10) the record's account names belong to, from the working and the original company. */
function groupIds(record:Pick<InquiryRecord,'fields'|'source'>,orgs?:OrganizationList):string[]{
  if(!orgs)return [];
  return [...new Set([record.fields.company,record.source.fields.company].map(name=>matchOrganization(name||'',orgs)?.organization.id).filter((id):id is string=>!!id))].sort();
}
export function clientIdentityKeys(record:Pick<InquiryRecord,'fields'|'source'>,orgs?:OrganizationList):[string,string][]{
  return [...companyKeys(record).map(value=>['company',value] as [string,string]),...groupIds(record,orgs).map(id=>['group',id] as [string,string]),...personKeys(record).map(value=>['person',value] as [string,string]),...(record.source.sourceHash?[['file',record.source.sourceHash] as [string,string]]:[])];
}
// The protected agent is the one on the original submitted form; working fields are only a fallback (e.g. PDF intake).
// When an inquiry belongs to a Division Head / SOA account, that account is the protected agent (ownerAgent is its snapshot).
export function protectedAgent(record:Pick<InquiryRecord,'source'|'ownerId'|'ownerAgent'>,fields:FormFields):{agentName:string;agentEmail:string;agentPhone:string;ownerId?:string}{if(record.ownerId&&record.ownerAgent)return {agentName:record.ownerAgent.name,agentEmail:record.ownerAgent.email,agentPhone:record.ownerAgent.phone,ownerId:record.ownerId};const src=record.source.fields;return {agentName:src.agentName?.trim()||fields.agentName||'Agent',agentEmail:src.agentEmail?.trim()||fields.agentEmail||'',agentPhone:src.agentPhone?.trim()||fields.agentPhone||''};}
/** A progress report waiting for a decision holds protection: the client is not expired or archived meanwhile. */
export const hasPendingReport=(record:Pick<InquiryRecord,'progressReports'>)=>!!record.progressReports?.some(report=>reportStatus(report)==='pending');
/** A pending report holds protection past its date, but at most this long, so an undecided report cannot keep a client forever. */
export const REPORT_HOLD_MAX_MS=7*24*60*60*1000;
/** Rejected reports allowed in one protection window (since the last renewal) before the owner must ask franchising. */
export const MAX_REJECTED_REPORTS=2;
const heldBy=(record:Pick<InquiryRecord,'progressReports'>,protection:Pick<ClientProtection,'expiresAt'>,now:number)=>hasPendingReport(record)&&now<Date.parse(protection.expiresAt)+REPORT_HOLD_MAX_MS;
export const protectionExpired=(record:Pick<InquiryRecord,'progressReports'>,protection:Pick<ClientProtection,'expiresAt'>,now=Date.now())=>Date.parse(protection.expiresAt)<=now&&!heldBy(record,protection,now);
export function protectionFor(record:InquiryRecord):ClientProtection|null {
  if(record.protection)return record.protection;
  // In-app details requests (channel 'app') set record.protection themselves, and not at all while the unit is missing: they never imply a registration.
  const contacts=[...record.detailRequests.filter(item=>item.channel!=='app').map(item=>({at:item.at,fields:record.fields,kind:'details' as const})),...record.submissions.filter(item=>item.delivery).map(item=>({at:item.delivery!.at,fields:item.fields,kind:'proposal' as const}))].filter(item=>Number.isFinite(Date.parse(item.at))).sort((a,b)=>a.at.localeCompare(b.at));
  const first=contacts[0];
  return first?{startedAt:first.at,activityAt:first.at,expiresAt:new Date(Date.parse(first.at)+CLIENT_PROTECTION_MS).toISOString(),...protectedAgent(record,first.fields),activityKind:first.kind}:null;
}
/** The proposal delivered to the owner (not a draft or a submission waiting for approval). */
export const deliveredSubmission=(record:Pick<InquiryRecord,'submissions'>)=>record.submissions.filter(item=>item.delivery&&!item.delivery.dryRun).at(-1);
export const REVISION_ALREADY_OPEN='A revision request for this client is already open.';
/** Why the owner cannot ask for a revision now (the 409 text), or undefined when they can: released, protection active (not closed, past its end or archived), none open yet. */
export function revisionBlocked(record:InquiryRecord,now=Date.now()):string|undefined{
  if(openRevisionRequest(record))return REVISION_ALREADY_OPEN;
  if(proposalLockedByMoa(record))return 'The proposal is final once an MOA is requested.';
  if(record.status!=='Sent'||!deliveredSubmission(record))return 'Only a released proposal can be revised.';
  if(!protectionFor(record)||isClientArchived(record,now))return 'Protection for this client has ended, so a revision cannot be requested.';
  return undefined;
}
export function isClientArchived(record:InquiryRecord,now=Date.now()){const protection=protectionFor(record);return !!record.closure||!!protection&&protectionExpired(record,protection,now);}
// Capped: a "now" taken a little before protection started (page opened earlier, or a client clock behind the server) must never show 31.
/** Calendar days in Manila (UTC+8, no daylight saving) until the end date, so two clients ending on the same date always
 *  show the same number whatever the hour. Never below 1 while protection still runs; 0 once it has ended. */
const manilaDay=(ms:number)=>Math.floor((ms+8*3600000)/86400000);
export function protectionDaysLeft(protection:ClientProtection,now=Date.now()){const end=Date.parse(protection.expiresAt);if(!(end>now))return 0;return Math.min(CLIENT_PROTECTION_DAYS,Math.max(1,manilaDay(end)-manilaDay(now)));}
/** The agent identity a record is registered under: its owner account when linked, otherwise the form's agent. */
function agentIdentity(record:Pick<InquiryRecord,'source'|'ownerId'|'ownerAgent'>):FormFields{return record.ownerId&&record.ownerAgent?{agentName:record.ownerAgent.name,agentEmail:record.ownerAgent.email,agentPhone:record.ownerAgent.phone}:record.source.fields;}
/** Two owner-linked records compare by owner account; otherwise by registered agent details. */
export function sameRegisteredAgent(a:Pick<InquiryRecord,'source'|'ownerId'|'ownerAgent'>,b:Pick<InquiryRecord,'source'|'ownerId'|'ownerAgent'>){if(a.ownerId&&b.ownerId)return a.ownerId===b.ownerId;return sameAgent(agentIdentity(a),agentIdentity(b));}
export function sameAgent(a:FormFields,b:FormFields){
  if(a.agentEmail?.trim()&&b.agentEmail?.trim())return a.agentEmail.trim().toLowerCase()===b.agentEmail.trim().toLowerCase();
  const phone=(value:string='')=>value.replace(/\D/g,'').replace(/^(?:0063|63|0)/,'');
  return !!phone(a.agentPhone)&&phone(a.agentPhone)===phone(b.agentPhone)&&!!person(a.agentName)&&person(a.agentName)===person(b.agentName);
}
/** A registration a supervisor approved for a new agent after the previous protection expired, still open. */
const approvedSuccessor=(other:InquiryRecord)=>!!other.clientReview?.reassignedAt&&other.clientReview.identity===clientIdentity(other)&&!other.closure;
function precedes(a:InquiryRecord,b:InquiryRecord){return a.createdAt<b.createdAt||(a.createdAt===b.createdAt&&a.id<b.id);}
export function duplicateClients(record:InquiryRecord,records:InquiryRecord[],now=Date.now(),orgs?:OrganizationList):DuplicateClientMatch[]{
  if(isSampleForm(record.source))return [];
  const identity=clientIdentity(record),exceptions=record.clientReview?.identity===identity?record.clientReview.exceptions||[]:[];
  const ownCompanies=companyKeys(record),people=personKeys(record),ownGroups=groupIds(record,orgs);
  return records.filter(other=>{
    if(other.id===record.id||isSampleForm(other.source))return false;
    // A completed handover must not block later transfers to new agents. Keep
    // an expired former agent's registration as evidence for their own repeats.
    // A declined request whose protection is still active keeps its claim; only expiry releases it.
    if(other.closure){const oldProtection=protectionFor(other);if(other.closure.kind==='declined'&&oldProtection&&!protectionExpired(other,oldProtection,now)){/* still protected: remains a blocker */}else if(other.closure.kind!=='transferred'||!oldProtection||!protectionExpired(other,oldProtection,now)||!sameRegisteredAgent(record,other))return false;}
    if(other.clientReview?.state==='duplicate'&&!isRegistered(other))return false;
    if(other.clientReview?.state==='identify'&&record.source.sourceHash!==other.source.sourceHash&&!protectionFor(other))return false;
    // New registrations reserve a client atomically. For legacy rows without a
    // check, the oldest inquiry wins instead of two rows blocking each other.
    // PO decision 2026-11-06 (rule a): once a supervisor approved a new owner after expiry, that registration blocks every
    // other request for the client, including older ones that were held during the previous protection. Otherwise the
    // oldest request wins.
    if(!precedes(other,record)&&!approvedSuccessor(other))return false;
    if(exceptions.some(item=>item.inquiryId===other.id&&item.identity===clientIdentity(other)))return false;
    // A supervisor's different-client decision applies to both sides, while
    // remaining invalid if either client's identifying details later change.
    return !(other.clientReview?.identity===clientIdentity(other)&&other.clientReview.exceptions?.some(item=>item.inquiryId===record.id&&item.identity===identity));
  }).sort((a,b)=>Number(!!protectionFor(b))-Number(!!protectionFor(a))||a.createdAt.localeCompare(b.createdAt)||a.id.localeCompare(b.id)).flatMap(other=>{
    // PO decision 2026-11-08 (F5): a hold needs the same company or the same submitted file. A shared contact /
    // addressee name alone no longer holds a different company; it is only listed as an extra reason.
    const reasons:string[]=[];
    const sameCompany=ownCompanies.some(value=>companyKeys(other).includes(value)),sameFile=!!record.source.sourceHash&&record.source.sourceHash===other.source.sourceHash;
    // Related units of one organization (PO 2026-12-10) are held like duplicates, but a supervisor decides: never automatic.
    const related=!sameCompany&&!sameFile&&ownGroups.some(id=>groupIds(other,orgs).includes(id));
    if(!sameCompany&&!sameFile&&!related)return [];
    if(related)reasons.push('Same organization: '+(orgs?.organizations.find(item=>item.id===ownGroups.find(id=>groupIds(other,orgs).includes(id)))?.name||'organization'));
    if(sameCompany)reasons.push('Same account / company');
    if(people.some(name=>personKeys(other).includes(name)))reasons.push('Same client / addressee name');
    if(sameFile)reasons.push('Same submitted file');
    const otherProtection=protectionFor(other),expired=otherProtection?protectionExpired(other,otherProtection,now):isClientArchived(other,now),agentMatches=sameRegisteredAgent(record,other),expiredSameAgent=!related&&expired&&agentMatches;
    if(reasons.length&&expired)reasons.push(expiredSameAgent?'Same agent’s previous registration expired':'Expired registration — supervisor approval required');
    return reasons.length?[{expired,expiredSameAgent,inquiryId:other.id,company:other.fields.company||'Client details pending',agentName:protectionFor(other)?.agentName||other.fields.agentName||'Agent',sameAgent:agentMatches,reasons,...(related?{related:true as const}:{})}]:[];
  });
}
/** "DOST" alone: the account is a listed organization's own name, so the unit or office is still unknown. */
export function missingUnit(record:Pick<InquiryRecord,'fields'>,orgs?:OrganizationList):{organizationId:string;organization:string}|undefined{
  const match=orgs?matchOrganization(record.fields.company||'',orgs):null;
  return match?.unitMissing?{organizationId:match.organization.id,organization:match.organization.name}:undefined;
}
export function reviewClient(record:InquiryRecord,records:InquiryRecord[],now=Date.now(),orgs?:OrganizationList):ClientReview {
  const identity=clientIdentity(record),previous=record.clientReview?.identity===identity?record.clientReview:undefined;
  const matches=duplicateClients(record,records,now,orgs),unit=missingUnit(record,orgs);
  const {unit:_old,...kept}=previous||{} as Partial<ClientReview>;void _old;
  return {...kept,...(unit?{unit}:{}),identity,matches,state:matches.length?'duplicate':!normalizeClient(record.fields.company)&&!person(record.fields.contactName)&&!person(record.fields.addressee)?'identify':'clear'};
}
// Completed work: an outbound reply started protection, or a supervisor approved a submission
// (Approved — sending / email failed / Sent). Such a record has already claimed its client.
export function isRegistered(record:InquiryRecord):boolean{return protectionFor(record)!=null||record.submissions.some(item=>item.decision?.action==='approve');}
export function clientState(record:InquiryRecord,records:InquiryRecord[],now=Date.now(),orgs?:OrganizationList):ClientState {
  const protection=protectionFor(record);
  if(isClientArchived(record,now))return {state:'archived',matches:record.clientReview?.matches||[],protection};
  const held=!!protection&&Date.parse(protection.expiresAt)<=now&&!protectionExpired(record,protection,now);
  // A registered record is never held; any remaining matches are informational overlaps only.
  if(isRegistered(record)){
    const review=reviewClient(record,records,now,orgs),overlaps=review.matches;
    // A missing unit is not a hold but a block on the proposal: it stays until the unit is given, even after a details request started protection.
    // Work an approver already approved (or that was sent) is never blocked by it.
    const unit=review.unit&&!record.submissions.some(item=>item.decision?.action==='approve')?{unit:review.unit}:{};
    return {state:'clear',matches:[],protection,...unit,...(held?{held}:{}),...(overlaps.length?{overlaps}:{})};
  }
  const fresh=reviewClient(record,records,now,orgs),unit=fresh.unit?{unit:fresh.unit}:{};
  // A flagged import remains held until an explicit recheck/review; expiry
  // must not silently activate previously rejected agents' submissions.
  // A retained related match lives only while the group link does: an unlink, an exclusion or a removed name releases the hold it caused.
  const ownGroups=groupIds(record,orgs);
  const retained=record.clientReview?.matches.filter(match=>{const other=records.find(item=>item.id===match.inquiryId);if(match.related)return !!other&&precedes(other,record)&&ownGroups.some(id=>groupIds(other,orgs).includes(id));return !other||precedes(other,record);})||[];
  if(record.clientReview?.state==='duplicate'&&record.clientReview.identity===clientIdentity(record)&&retained.length)return {state:'duplicate',matches:fresh.matches.length?fresh.matches:retained,protection,...unit,...(held?{held}:{})};
  return {state:fresh.state,matches:fresh.matches,protection,...unit,...(held?{held}:{})};
}
export function clientStates(records:InquiryRecord[],now=Date.now(),orgs?:OrganizationList){
  const index=new Map<string,InquiryRecord[]>();
  for(const record of records)if(!isSampleForm(record.source))for(const key of clientIdentityKeys(record,orgs)){
    const encoded=JSON.stringify(key),matches=index.get(encoded)||[];matches.push(record);index.set(encoded,matches);
  }
  return Object.fromEntries(records.map(record=>{
    const candidates=new Map<string,InquiryRecord>();
    for(const key of clientIdentityKeys(record,orgs))for(const match of index.get(JSON.stringify(key))||[])candidates.set(match.id,match);
    return [record.id,clientState(record,[...candidates.values()],now,orgs)];
  }));
}

/** Newest moment anything meaningful happened to a record: creation, history, submissions, approvals, deliveries and progress reports. Server-safe (pure). */
export function lastActivityAt(record:Pick<InquiryRecord,'createdAt'|'history'|'submissions'|'progressReports'|'closure'>):string{
  const times:(string|undefined)[]=[record.createdAt,...record.history.map(entry=>entry.at),...record.submissions.flatMap(item=>[item.at,item.decision?.at,item.delivery?.at]),...(record.progressReports||[]).flatMap(report=>[report.recordedAt,report.decidedAt]),record.closure?.at];
  return times.filter((value):value is string=>!!value&&Number.isFinite(Date.parse(value))).reduce((best,value)=>value>best?value:best,record.createdAt);
}
/** Link an inquiry to a Division Head / SOA account (or clear the link with null). Mutates the record; the caller audits and persists. */
export function applyOwner(record:InquiryRecord,owner:Pick<Staff,'id'|'name'|'email'|'phone'|'division'>|null){
  if(!owner){delete record.ownerId;delete record.ownerAgent;if(record.protection)delete record.protection.ownerId;return;}
  record.ownerId=owner.id;record.ownerAgent={name:owner.name,email:owner.email,phone:owner.phone||''};
  if(!record.fields.division?.trim()||record.fields.division==='Unconfirmed')if(owner.division)record.fields={...record.fields,division:owner.division};
  if(record.protection)record.protection={...record.protection,agentName:owner.name,agentEmail:owner.email,agentPhone:owner.phone||'',ownerId:owner.id};
}
