import { canApproveProposal, canPrepareProposal, canTakeOver } from './permissions';
export { canPrepareProposal, canTakeOver };
export type StaffRole = 'Head' | 'Supervisor' | 'Employee' | 'DivisionHead' | 'SOA' | 'Admin';
export type Staff = { id: string; name: string; email: string; role: StaffRole; position: string; active: boolean; canApprove: boolean; username?:string; mustChangePassword?:boolean; division?:string; /** SOA only: their one branch of `division` (PO, 2026-11-19). Not listed in today's table = "Branch not set". */ branch?:string; phone?:string };
export type WorkflowStatus = 'Declined' | 'Transferred' | 'Supervisor editing' | 'New inquiry' | 'Preparing proposal' | 'Waiting for agent details' | 'Awaiting approval' | 'Needs correction' | 'Revision requested' | 'Approved — sending' | 'Approved — email failed' | 'Sent';
export type FormFields = Record<string, string>;
export type CustomEdit = { text:string; bold?:boolean; italic?:boolean; underline?:boolean; fontSize?:number; color?:string; align?:'left'|'center'|'right'|'both' };
export type CustomChange = { id:string; label:string; before:string; after:string; formatting:string[] };
export type CustomizedProposal = { id:string; templateId:string; sourceHash:string; edits:Record<string,CustomEdit>; createdAt:string; createdBy:string; updatedAt:string; updatedBy:string };
export type CustomizedSnapshot = CustomizedProposal & {changes:CustomChange[]};
export type MailDraft = { to: string; subject: string; body: string };
export type SourceCell = { cell: string; value: string };
export type SourceForm = { filename: string; storage: string; sourceHash?:string; format?: 'xlsx' | 'pdf'; kind?:'sample'|'attachment'; sheet: string; cells: SourceCell[]; fields: FormFields; receivedAt: string; /** Address the inquiry came from (set at intake; item 9). */ sender?: string; /** How it arrived. Older records have none. */ origin?: 'email'|'upload'|'manual'; /** The email's From address, kept only when replies go to a different Reply-To address. */ replyToFrom?: string };
export type DuplicateClientMatch = { inquiryId:string; company:string; agentName:string; sameAgent:boolean; reasons:string[]; expiredSameAgent?:boolean; expired?:boolean; /** The match is another unit of the same organization (never declined automatically; a supervisor decides). */ related?:boolean };
export type ClientReview = { state:'clear'|'duplicate'|'identify'; identity:string; matches:DuplicateClientMatch[]; exceptions?:{inquiryId:string;identity:string}[]; reviewedBy?:string; reviewedAt?:string; note?:string; reassignedAt?:string; /** The account name is a listed organization's own name: the unit or office is missing. */ unit?:{organizationId:string;organization:string} };
export type ClientProtection = { startedAt:string; activityAt:string; expiresAt:string; agentName:string; agentEmail:string; agentPhone:string; activityKind:'proposal'|'details'|'progress-report'; ownerId?:string };
export type ProgressReportStatus = 'pending'|'approved'|'rejected';
/** Reports recorded before approval existed have no status and count as approved. */
export type AgentProgressReport = { id:string; sentAt:string; recordedAt:string; recordedBy:string; sender:string; summary:string; reference:string; attachment?:{storage:string;filename:string;mime:string}; status?:ProgressReportStatus; submittedBy?:string; decidedBy?:string; decidedAt?:string; rejectReason?:string };
export const reportStatus=(report:Pick<AgentProgressReport,'status'>):ProgressReportStatus=>report.status||'approved';
export type ClientState = { state:'clear'|'duplicate'|'identify'|'archived'; matches:DuplicateClientMatch[]; protection:ClientProtection|null; overlaps?:DuplicateClientMatch[]; held?:boolean; /** Unit not specified: staff cannot prepare the proposal until the unit is given. */ unit?:{organizationId:string;organization:string} };
export const isSampleForm=(source:SourceForm)=>source.kind==='sample'||(!source.storage&&source.filename==='Sample franchise form.xlsx');
/** 'attached': a finished PDF staff attached instead of generating from the template (PO 2026-12-10). */
export type ProposalRenderer='native-word'|'native-word-v2'|'native-word-legacy'|'browser-print'|'attached'|'unknown';
export type AuditEntry = { id: string; at: string; actorId: string; actor: string; action: string; changes?: { field: string; before: string; after: string }[] };
export type ChatEntry = { id: string; at: string; role: 'user' | 'assistant'; text: string; actorId: string; sources: string[] };
export type GeneratedPackage = { id: string; templateId: string; sourceHash: string; sourceDocx?: string; sourceName?: string; templateName?: string; renderer?:ProposalRenderer; pdf: string; docx: string; filename: string; generatedAt: string; preparedBy: string; fingerprint: string; fields: FormFields; pageCount: number; /** MOA packages only: the Manila month and year the document was generated for ("December 2026"). */ signingMonth?: string; customization?: CustomizedSnapshot; /** A finished PDF attached instead of the template (PO 2026-12-10): `docx` is '' and `pdf` holds the attached bytes unchanged. `text` says whether the PDF has readable text for the AI check; the text itself is never stored. */ attached?: AttachedProposal };
export type AttachedProposal = { filename: string; size: number; sha256: string; text: 'yes'|'none' };
export type Submission = { supervisorRevision?:{by:string;fromVersion:number}; supersededBy?:number; version: number; at: string; submittedBy: string; fields: FormFields; email: MailDraft; emailOverrides: string[]; generated: GeneratedPackage; notes: string; warnings: string[]; decision?: { action: 'approve' | 'return'; actorId: string; at: string; note: string; flags: string[]; customizationReviewed?: boolean }; delivery?: { id: string; at: string; mode: 'local-test'|'smtp-redirected'|'smtp-live'|'in-app'; file: string; sentBy?:string; redirectedTo?:string; confirmedManually?:boolean; dryRun?:true } };
export type AgentTransferRequest = {id:string;at:string;by:string;previousId:string;previousRevision:number;identity:string;previousIdentity:string;reference:string;note:string;kind?:'bor'|'expiry';/** 'owner': sent by the Division Head / SOA in their portal (PO 2026-12-13), not yet checked by Franchising. */source?:'owner'|'staff';attachment?:{storage:string;filename:string;mime:string};decision?:{by:string;at:string;action:'approve'|'reject';note:string}};
export type MailStatus = { mode:'local'|'smtp'; env:'local'|'staging'|'production'; label:string; redirectedTo?:string; dryRun:boolean; warning?:string; /** Reading new inquiries from the email inbox is on (env RMC2_INBOX_IMPORT=on). The UI hides Requests when false. */ inboxImport:boolean; /** Proposal email is on (env RMC2_PROPOSAL_EMAIL=on). When false, approval releases in the owner portal and the Retry / Confirm sent panels are hidden. */ proposalEmail:boolean; /** Staff inquiry imports are on (env RMC2_STAFF_IMPORT=on). When false, staff import routes answer 403 and staff UI hides import entry points. */ staffImport:boolean };
/** A request for missing details. Email entries (before 2026-12-10) have `to`, `body` and `file`. In-app entries have channel 'app', the requested
 *  form-field keys, and (once answered) who answered what; `to` and `file` are empty and `body` repeats the note. */
export type DetailRequest = { at: string; actorId: string; body: string; to: string; file: string; dryRun?: true; channel?:'app'; items?:string[]; note?:string; ownerId?:string; updatedAt?:string; answeredAt?:string; answeredBy?:string; answers?:Record<string,string>; /** An open app request that was withdrawn because the proposal moved on or the request was closed. */ cancelledAt?:string; cancelledReason?:string };
/** What a Division Head / SOA may ask to have changed on a released proposal (PO 2026-12-10). Client-safe. */
export type RevisionItem = 'proposalDate'|'addresseeTitle'|'addressee'|'addresseePosition'|'company'|'address'|'agentName'|'agentPhone'|'content'|'template';
export const REVISION_ITEMS: { key: RevisionItem; label: string }[] = [
  { key: 'proposalDate', label: 'Proposal date' }, { key: 'addresseeTitle', label: 'Title' }, { key: 'addressee', label: 'Client name' }, { key: 'addresseePosition', label: 'Position' },
  { key: 'company', label: 'Account name' }, { key: 'address', label: 'Address' }, { key: 'agentName', label: 'Agent name' }, { key: 'agentPhone', label: 'Agent phone' },
  { key: 'content', label: 'Proposal content' }, { key: 'template', label: 'Different template / plan' },
];
export const REVISION_NOTE_MIN = 10, REVISION_NOTE_MAX = 2000;
export type RevisionRequest = { id: string; at: string; by: string; items: RevisionItem[]; note: string; /** With the 'template' item: the template the owner picked (PO 2026-12-11); the name is kept as it was then. */ templateId?: string; templateName?: string; fromVersion: number; status: 'open'|'done'|'cancelled'|'closed'; /** 'closed': a Head / approving Supervisor closed it without changes (PO 2026-12-12); the reason is shown to the owner. */ closedAt?: string; closedBy?: string; closedReason?: string; doneAt?: string; doneVersion?: number; cancelledAt?: string; cancelledReason?: string };
/** The revision request still waiting for a new released version, if any. */
export const openRevisionRequest = (record: Pick<InquiryRecord, 'revisionRequests'>): RevisionRequest | undefined => record.revisionRequests?.find(item => item.status === 'open');
/** A closed client can no longer be revised: withdraws the open request (persist() calls it on every save, like cancelStaleDetailsRequest). Idempotent. */
export function cancelStaleRevisionRequest(record: Pick<InquiryRecord, 'revisionRequests' | 'closure'>, at = new Date().toISOString()) {
  const asked = openRevisionRequest(record);
  if (asked && record.closure) Object.assign(asked, { status: 'cancelled' as const, cancelledAt: at, cancelledReason: 'The request was closed.' });
}
/** A new version was released (or delivered): the open request, if any, is done. Returns it so the caller can say so in the audit line. */
export function closeRevisionRequest(record: Pick<InquiryRecord, 'revisionRequests'>, at: string, version: number): RevisionRequest | undefined {
  const asked = openRevisionRequest(record);
  if (asked) Object.assign(asked, { status: 'done' as const, doneAt: at, doneVersion: version });
  return asked;
}
export type MoaStatus = 'Not requested'|'MOA requested'|'Preparing MOA'|'MOA awaiting approval'|'MOA needs correction'|'MOA revision requested'|'MOA released';
export type MoaFields = { company:string; address:string; signatory:string; designation:string; effectiveDate:string /* YYYY-MM-DD or '' */ };
export type MoaRequest = { id:string; at:string; by:string; fields:Pick<MoaFields,'signatory'|'designation'|'effectiveDate'>; templateId?:string; templateName?:string; note:string; status:'open'|'cancelled'|'closed'|'done'; cancelledAt?:string; cancelledReason?:string; closedAt?:string; closedBy?:string; closedReason?:string; doneAt?:string };
export type MoaRevisionItem = 'company'|'address'|'signatory'|'designation'|'effectiveDate'|'content'|'template';
export type MoaRevisionRequest = Omit<RevisionRequest,'items'> & { items: MoaRevisionItem[] };
export type MoaSubmission = { version:number; at:string; submittedBy:string; fields:MoaFields; generated:GeneratedPackage; notes:string; warnings:string[]; supervisorRevision?:{by:string;fromVersion:number}; decision?:Submission['decision']; delivery?:{ id:string; at:string; mode:'in-app'; sentBy:string; filename:string } };
export type MoaTrack = { status:MoaStatus; requests:MoaRequest[]; fields:MoaFields; templateId:string; notes?:string; generated?:GeneratedPackage; submissions:MoaSubmission[]; revisionRequests:MoaRevisionRequest[]; handledBy:string[]; preparedBy?:string; number?:number; returnNote:string; returnFlags:string[] };
export const MOA_ACTIVE: MoaStatus[] = ['MOA requested','Preparing MOA','MOA awaiting approval','MOA needs correction','MOA revision requested'];
export const MOA_FIELD_LABELS: Record<keyof MoaFields | 'content' | 'template', string> = {
  company: 'Account name',
  address: 'Address',
  signatory: 'Signatory',
  designation: 'Designation',
  effectiveDate: 'Effective date',
  content: 'MOA content (terms)',
  template: 'MOA template',
};
export const MOA_REVISION_ITEMS: { key: MoaRevisionItem; label: string }[] = [
  { key: 'company', label: MOA_FIELD_LABELS.company },
  { key: 'address', label: MOA_FIELD_LABELS.address },
  { key: 'signatory', label: MOA_FIELD_LABELS.signatory },
  { key: 'designation', label: MOA_FIELD_LABELS.designation },
  { key: 'effectiveDate', label: MOA_FIELD_LABELS.effectiveDate },
  { key: 'content', label: MOA_FIELD_LABELS.content },
  { key: 'template', label: 'Different template / plan' },
];
export type InquiryRecord = { mailFailure?:{code:string;safeReason:string;at:string}; mailUncertain?:boolean; mailDryRun?:{at:string;kind:'reply'|'details'|'decline';file:string}; historicalAgentChangeBlocked?:boolean; agentTransferRequest?:AgentTransferRequest; id: string; revision: number; status: WorkflowStatus; createdAt: string; updatedAt: string; fields: FormFields; /** Field keys the Division Head / SOA answered with "N/A" at Submit inquiry (PO 2026-12-13). Stored as '' in fields so proposals, checks and matching never see raw "N/A". */ notApplicable?: string[]; source: SourceForm; closure?:{kind:'declined'|'transferred';at:string;by:string;reason:string;relatedId?:string;/** The decline email sent to the agent, when staff chose to send one. */ email?:{at:string;to:string;file:string}}; /** Owner-portal manual archive after MOA release (never affects Franchising status or protection). */ ownerArchivedAt?: string; ownerArchivedBy?: string; bor?:{fromInquiryId:string;at:string;by:string;reference:string;note:string;attachment:{storage:string;filename:string;mime:string}}; supervisorEdit?:{by:string;at:string;version:number}; clientReview?:ClientReview; protection?:ClientProtection; progressReports?:AgentProgressReport[]; revisionRequests?:RevisionRequest[]; ownerId?:string; ownerAgent?:{name:string;email:string;phone:string}; /** Character reference given by the Division Head / SOA on Submit inquiry (PO, 2026-12-10). Staff-only: never in `fields`, so never on the proposal, in a details request or in client matching, and never in the owner DTO. `phone` is the national mobile number (9xxxxxxxxx). */ reference?:{name:string;phone:string;at:string;by:string}; /** The template the owner preferred on Submit inquiry. It pre-selects `templateId`; staff still choose. Cleared once staff save the draft. */ preferredTemplateId?:string; email: MailDraft; emailOverrides: string[]; templateId: string; customization?: CustomizedProposal; customizationArchive?: CustomizedProposal[]; generated?: GeneratedPackage; submissions: Submission[]; handledBy: string[]; workProgress?: Record<string,{step:number;at:string;paused:boolean}>; history: AuditEntry[]; chat: ChatEntry[]; notes: string; returnNote: string; returnFlags: string[]; detailRequests: DetailRequest[]; /** The Memorandum of Agreement track, requested after the proposal is released. Absent = Not requested. */ moa?: MoaTrack };
export type CatalogTemplate = { id: string; name: string; family: string; variant: string; sector: 'Government' | 'All'; sourceName: string; sourceId: string; sourceHash: string; file: string; text: string; placeholders: string[]; warnings: string[]; annualOnly: boolean; active: boolean; storage?:string; updatedAt?:string; updatedBy?:string; /** 'moa' templates are Memoranda of Agreement; absent or 'proposal' means a proposal template. */ kind?:'proposal'|'moa'; /** MOA templates only: the proposal templates this MOA is paired with. */ proposalTemplateIds?:string[]; description?:string };
export type Notice = { id: string; inquiryId: string; title: string; message: string; at: string; recipientIds: string[]; readBy: string[] };
export type InquiryActivity = { inquiryId:string; userId:string; startedAt:string; seenAt:string; reserved?:boolean; reservedBy?:string };
export type HandoverRequest = { id:string; requesterId:string; at:string };
export type WorkspaceData = { mail?: MailStatus; organizationsPage?: boolean; clientStates:Record<string,ClientState>; packageRenderers:Record<string,ProposalRenderer>; user: Staff; users: Staff[]; inquiries: InquiryRecord[]; activity:InquiryActivity[]; templates: CatalogTemplate[]; notifications: Notice[]; integrations: { database: string; gmail: string; documents: string } };
export type InquirySummary = Pick<InquiryRecord,'id'|'revision'|'status'|'createdAt'|'updatedAt'|'fields'|'templateId'|'handledBy'|'workProgress'|'ownerId'> & {moaStatus?:MoaStatus; /** Submitter while the MOA awaits approval, else who is preparing it now. */ moaPreparedBy?:string; moaSubmittedAt?:string; pendingReportCount?:number;lastActivityAt?:string;historicalMatchCount?:number;preparedBy?:string;approvedBy?:string;sentBy?:string;customized:boolean; submittedAt?:string; deliveredAt?:string; nextAction?:string; /** Client mobile equals the agent mobile (warning only, never blocks). */ sharedMobile?:true; /** Reason recorded when the inquiry was declined or transferred (Archives list & preview). */ closureReason?:string; closureKind?:'declined'|'transferred'};
export type PageInfo = {page:number; pageSize:number; total:number; pages:number};
/** A progress report waiting for the Head or a Supervisor (Approval Queue → Progress reports). */
export type PendingProgressReport = { inquiryId:string; company:string; ownerId?:string; ownerName:string; division:string; reportId:string; submittedAt:string; summary:string; reference:string; sentAt:string; hasAttachment:boolean; protectionExpiresAt?:string };
export type WorkspaceView = Omit<WorkspaceData,'inquiries'> & {pendingProgressReports?:PendingProgressReport[];
  inquiries:InquirySummary[]; current?:InquiryRecord; cursor:string; metadataVersion:string;
  pagination:PageInfo; noticePagination:PageInfo; unreadCount:number; pendingCount:number;
  divisions:string[]; stats:Record<string,number>; attention:InquirySummary[]; attentionCount:number; resume:InquirySummary[];
  tabCounts?:{mine:number;all:number;toPrepare:number;awaiting:number;onHold:number;moa:number;archived:number;released:number;declined:number;expired:number;transferred:number;waiting:number;returned:number};
};
export type WorkspaceUpdate = Omit<WorkspaceView,'users'|'templates'|'integrations'> & Partial<Pick<WorkspaceView,'users'|'templates'|'integrations'>>;

export const FORM_GROUPS = [
  { title: 'Account', fields: [['company','Account name'],['sector','Sector'],['industry','Nature of business'],['address','Address'],['division','Division'],['branch','Branch'],['requestDate','Request date']] },
  { title: 'Agent and contact', fields: [['agentName','Agent name'],['agentEmail','Agent email'],['agentPhone','Agent phone'],['contactName','Client contact'],['contactEmail','Client contact email'],['contactPhone','Client phone'],['contactPosition','Client position'],['addressee','Proposal addressee'],['addresseePosition','Addressee position']] },
  { title: 'Requested coverage', fields: [['requestedPlan','Requested plan'],['existingProvider','Existing provider'],['payment','Payment schedule'],['employees','Regular employees'],['dependents','Dependents'],['employeeAges','Employee age range'],['dependentAges','Dependent age range'],['hospitals','Preferred hospitals / clinics'],['dental','Preferred dental clinics']] },
] as const;
export const LABELS: Record<string,string> = {...Object.fromEntries(FORM_GROUPS.flatMap(g=>g.fields.map(([key,label])=>[key,label]))),proposalDate:'Proposal date',addresseeTitle:'Addressee title'};
export const editableStatus = (status: WorkflowStatus) => ['New inquiry','Preparing proposal','Waiting for agent details','Needs correction','Revision requested'].includes(status);
export const canEditInquiry=(user:Pick<Staff,'role'|'canApprove'>,record:Pick<InquiryRecord,'status'>)=>editableStatus(record.status)&&canPrepareProposal(user)||record.status==='Supervisor editing'&&canApproveProposal(user);
/** Same rules as mail-config isSafeEmail (copied: types.ts is shared with client code and must not import server config). */
export function isStrictEmail(value: string) {
  if (value.length > 254 || !/^[!-~]+$/.test(value)) return false;
  const v = value.toLowerCase();
  if (!/^[a-z0-9._+-]+@[a-z0-9.-]+$/.test(v)) return false;
  const [local, domain] = v.split('@');
  return !!local && !local.startsWith('.') && !local.endsWith('.') && !v.includes('..') && domain.includes('.') && !domain.startsWith('.') && !domain.endsWith('.') && !domain.startsWith('-');
}
/** `custom` (the preparer's saved template, already filled in) replaces the automatic subject and body (feedback round 2026-11-07, item 10). */
export function defaultEmail(fields: FormFields, template?: Pick<CatalogTemplate,'name'>, preparer = 'Franchising team', custom?: Pick<MailDraft,'subject'|'body'>): MailDraft {
  if (custom) return { to: fields.agentEmail || '', subject: custom.subject, body: custom.body };
  return { to: fields.agentEmail || '', subject: `Proposal — ${fields.company || 'Account'}${template ? ' — '+template.name : ''}`, body: `Dear ${fields.agentName || 'Agent'},\n\nPlease find attached the ${template?.name || 'healthcare'} proposal for ${fields.company || 'your account'}, prepared from the submitted franchise form.\n\nPlease review the attached proposal for the complete rates, benefits and coverage conditions. Let us know if you need any clarification.\n\nBest regards,\n${preparer}\nFranchising Operations\nRMC2 — Rose Managed Care` };
}
export function missingFields(fields: FormFields): string[] {
  const required = ['company','address','agentName','agentEmail','agentPhone','addressee','addresseePosition','requestDate','sector','payment','employees','dependents','employeeAges'];
  if (Number(fields.dependents)>0) required.push('dependentAges');
  return required.filter(key => !fields[key]?.trim()).map(key=>LABELS[key]||key);
}
export function documentIssues(fields: FormFields, template?: CatalogTemplate, customized=false): string[] {
  const problems=missingFields(fields);
  if(!template) problems.push('Choose a proposal template');
  if(fields.agentEmail && !isStrictEmail(fields.agentEmail)) problems.push('Valid agent email');
  if(fields.employees && (!/^\d+$/.test(fields.employees)||Number(fields.employees)<1)) problems.push('Employee count must be a whole number greater than zero');
  if(fields.dependents && !/^\d+$/.test(fields.dependents)) problems.push('Dependent count must be a whole number, including zero');
  if(fields.requestDate && !/^\d{4}-\d{2}-\d{2}$/.test(fields.requestDate)) problems.push('Valid request date');
  if(fields.proposalDate && !/^\d{4}-\d{2}-\d{2}$/.test(fields.proposalDate)) problems.push('Valid proposal date');
  if('proposalDate' in fields&&!fields.proposalDate?.trim())problems.push('Proposal date');
  if(!customized && template?.annualOnly && fields.payment!=='Annual') problems.push('Selected proposal supplies annual rates only — select another template or clarify the payment schedule');
  if(!customized && template?.sourceId==='D023' && Number(fields.dependents)>0) problems.push('BureauHealth 4,250 does not supply dependent rates');
  return [...new Set(problems)];
}
/** Date, time and year in Manila time, e.g. "Nov 5, 2026, 2:14 PM". Used everywhere a moment is shown. */
export const manilaTime = (value: string) => new Intl.DateTimeFormat('en-US',{month:'short',day:'numeric',year:'numeric',hour:'numeric',minute:'2-digit',hour12:true,timeZone:'Asia/Manila'}).format(new Date(value));
export function ageLabel(value: string, now=Date.now()) { const mins=Math.max(0,Math.floor((now-Date.parse(value))/60000)); return mins<1?'Just now':mins<60?`${mins}m ago`:mins<1440?`${Math.floor(mins/60)}h ${mins%60}m ago`:`${Math.floor(mins/1440)}d ${Math.floor(mins%1440/60)}h ago`; }

// ---- Feedback round 2026-11-07: response contracts shared by server and UI ----
/** GET monitoring/proposals?period=day|week|month (Head, Supervisor). Buckets are Manila time; weeks run Monday-Sunday. */
/** Bucket size. 'hour' is used by the Monitoring "Today" range only. */
export type ProposalStatsPeriod = 'hour'|'day'|'week'|'month';
/** Monitoring ranges (PO 2026-11-08b): calendar periods in Manila time. Today / Weekly / Monthly / Yearly. */
export type ProposalStatsRange = 'day'|'week'|'month'|'year';
/** Monitoring KPI change against the previous period. Neutral when the previous count is 0. Colour follows the meaning (PO Q5): for Declined and
 * Still new (upIsGood=false) a rise is 'bad'. */
export function kpiDelta(current:number,previous:number,upIsGood:boolean):{text:string;tone:'good'|'bad'|'neutral';direction:'up'|'down'|'flat'}{
  if(previous<=0)return {text:'—',tone:'neutral',direction:'flat'};
  const change=Math.round((current-previous)/previous*100);
  if(change===0)return {text:'0%',tone:'neutral',direction:'flat'};
  const up=change>0;
  return {text:Math.abs(change)+'%',tone:up===upIsGood?'good':'bad',direction:up?'up':'down'};
}
/** Counts over [from, to), except notSent ("Not yet sent" on screen, PO 2026-11-08c): the backlog of open inquiries with no delivered submission
 * and no closure (declined / transferred), whatever their received date, at the window's end (or now, while the window is still running). */
export type ProposalWindowTotals = { from: string; to: string; received: number; sent: number; declined: number; notSent: number };
export type ProposalStats = {
  period: ProposalStatsPeriod; from: string; to: string; asOf: string;
  /** received = inquiries created in the bucket (added 2026-11-08 for the Monitoring trend). */
  /** future: the bucket starts after asOf (the current period's later hours/days/months), drawn empty. Only with ?range=. */
  buckets: { label: string; start: string; received: number; sent: number; declined: number; /** Backlog at the bucket's end (or now). */ notSent: number; future?: boolean }[];
  funnel: { step: 'Received'|'Started'|'Submitted'|'Approved'|'Sent'; count: number }[];
  /** Milliseconds. avg* are null when the matching count is 0. */
  timing: { userId: string; name: string; created: number; avgCreateMs: number|null; sent: number; avgHandlingMs: number|null }[];
  /** Only with ?range=. sentRate = funnel Sent ÷ Received (whole percent), null when nothing was received. weekdays = proposals sent, Mon..Sun.
   * period / label: the selected period (key as in ?period=); currentPeriod / earliestPeriod: the keys the page may step between.
   * toDate: the selected period is the current one, so `previous` ends at the same point of the previous period (like for like). */
  summary?: { range: ProposalStatsRange; period: string; label: string; currentPeriod: string; earliestPeriod: string; previousLabel: string; toDate: boolean;
    current: ProposalWindowTotals; previous: ProposalWindowTotals; weekdays: { day: 'Mon'|'Tue'|'Wed'|'Thu'|'Fri'|'Sat'|'Sun'; sent: number }[]; sentRate: number|null };
};
/** GET monitoring/proposals/employee?user=&range=&period= (Head only since 2026-12-14): one employee's work in the selected period.
 * summary.created / avgCreateMs / sent / avgHandlingMs are the same numbers as that employee's Time per employee row.
 * declined = inquiries this employee declined in the period. Events: the inquiry's received time, this employee's first start, their submitted
 * versions with the decisions on them, the send of a version they prepared, and a decline. inPeriod is false for events outside the period. */
export type ProposalTimelineEvent = { kind: 'received'|'started'|'submitted'|'returned'|'approved'|'sent'|'declined'; at: string; inPeriod: boolean; version?: number;
  /** submitted: this version's time to create, when it counts in the period's average. sent: the handling time, when it counts. */
  createMs?: number; handlingMs?: number };
export type ProposalEmployeeDetail = {
  user: { id: string; name: string }; range: ProposalStatsRange; period: string; label: string; from: string; to: string; asOf: string;
  summary: { created: number; sent: number; declined: number; avgCreateMs: number|null; avgHandlingMs: number|null };
  proposals: { inquiryId: string; company: string; status: WorkflowStatus; outcome: 'sent'|'declined'|'open'; events: ProposalTimelineEvent[] }[];
  /** More matched than the cap; only the first ones (oldest first) are listed. */
  truncated: boolean;
};
/** GET my-team (Division Head only). */
export type TeamMember = Pick<Staff,'id'|'name'|'email'|'username'|'position'|'phone'|'active'|'mustChangePassword'|'division'> & { /** Only when listed in today's division table. */ branch?:string };
/** GET/POST email-templates (own templates only). Placeholders: {agentName} {company} {proposalName} {myName}. */
export type EmailTemplateKind = 'proposal'|'details'|'decline';
export type MyEmailTemplates = { proposal?: { subject: string; body: string }; details?: { body: string }; decline?: { body: string }; updatedAt?: string };
export type EmailTemplatesResponse = { mine: MyEmailTemplates; defaults: Required<Omit<MyEmailTemplates,'updatedAt'>> };
export const EMAIL_PLACEHOLDERS = ['{agentName}','{company}','{proposalName}','{myName}'] as const;
export type ProblemReportStatus = 'new' | 'in-progress' | 'fixed';
/** A "Report a problem" entry (pilot plan 2026-11-16). Context is captured by the app; the description is the only free text. */
export type ProblemReport = { id: string; at: string; userId: string; status: ProblemReportStatus; description: string; page: string; role: StaffRole; inquiryId?: string; version: string; viewport?: string; browser: string; updatedAt?: string; updatedBy?: string; note?: string };
/** An app crash logged automatically (pilot plan item 6). Same table and list as reports; repeats of one crash add to `count`. */
export type CrashSource = 'error' | 'unhandledrejection' | 'render' | 'server';
export type CrashReport = ProblemReport & { kind: 'error'; source: CrashSource; stack?: string; count: number; lastAt: string; userIds: string[]; reopened?: boolean };

// ---- IT console (GET it/<view>, IT Admin only). No view carries an email address, an email subject or body, a client name or form content. ----
export type ItCell = 'ok' | 'warn' | 'bad' | 'none';
export type ItScreen = 'overview' | 'problems' | 'errors' | 'reports' | 'emails' | 'inbox' | 'signins' | 'sessions' | 'storage' | 'activity' | 'accounts' | 'integrations' | 'settings';
export type ItServiceName = 'inbox' | 'database' | 'storage' | 'pdf' | 'email' | 'push';
/** A service row (redesign 2026-11-30): `name` is the plain name ("Receiving forms"), `tech` the technical one ("inbox check"),
 * `now` the pill text, `say` one plain sentence of at most 70 characters on what the state means.
 * `counts` has 24 entries in the same order as `cells`: the service's health rows that hour (ok and failed). */
export type ItServiceRow = { service: ItServiceName; name: string; tech: string; state: 'ok' | 'warn' | 'bad' | 'unknown'; now: string; say: string; cells: ItCell[]; counts: ItHourCount[] };
export type ItHourCount = { ok: number; failed: number };
export type ItLatestError = { id: string; message: string; page: string; count: number; lastAt: string; status: ProblemReportStatus };
/** What "Copy details for the developer" copies. Codes and ids only, never client data. `when` is an ISO time. */
export type ItAttentionDetails = { what: string; when?: string; service?: string; code?: string; errorId?: string; version: string; page?: string };
/** One button per item: `run` runs a check here (the inbox check, or the full monitoring check); otherwise it opens `screen`. */
export type ItAttentionAction = { label: string; run?: 'inbox' | 'check'; screen?: ItScreen; ref?: string };
export type ItAttention = { tone: 'bad' | 'warn'; title: string; say: string; action: ItAttentionAction; details: ItAttentionDetails };
/** errors.perHour: 24 counts, oldest first, same hours as the cells. spike.hour is the index into perHour; spike.label is a
 * plain sentence ("The spike at 10:00 started right after …"). errors.problems: how many different errors. */
export type ItOverview = {
  /** verdict.checked: the database and storage rows have a current sample; without it there is no "Everything is working".
   * verdict.first: the first problem in plain words ("new forms aren't coming in"). verdict.attention: the Needs your attention
   * items, so the pill never says everything works while one is listed. */
  checkedAt: string; verdict: { problems: number; attention: number; checked: boolean; first?: string }; services: ItServiceRow[];
  errors: { total: number; problems: number; perHour: number[]; kinds: { id: string; message: string; count: number }[]; spike?: { hour: number; label: string } };
  latestErrors: ItLatestError[]; attention: ItAttention[];
  /** Since midnight Manila, except emailsWaiting and lockedNow (right now). */
  today: { signedIn: number; activeAccounts: number; wrongPasswords: number; lockedNow: number; emailsSent: number; emailsWaiting: number; emailsFailed: number; pdfsMade: number; pdfsFailed: number };
  /** text: the event as a plain sentence ("You unlocked Jefferson."); action: the stored action (addresses masked), for events
   * the console cannot word yet. */
  activity: { at: string; actor: string; text: string; action: string }[];
};
export type ItEmailStatus = 'sent' | 'waiting' | 'failed' | 'unclear';
export type ItEmails = { rows: { id: string; kind: string; reference: string; status: ItEmailStatus; attempts: number; code: string | null; createdAt: string; updatedAt: string }[]; counts: Record<ItEmailStatus, number> };
export type ItInbox = { lastOk?: string; lastFailure?: { at: string; code: string }; perHour: { ok: number; failed: number }[]; addedPerDay: { day: string; added: number; imported: number }[] };
/** perHour: the last 24 hours; failures: failed sign-ins since midnight Manila, by account. */
export type ItSignins = { perHour: { ok: number; failed: number }[]; locked: { id: string; name: string; until: string }[]; failures: { id: string; name: string; count: number; lastAt: string }[] };
export type ItSessions = { rows: { id: string; name: string; role: StaffRole; sessions: number; lastSignIn?: string; expires: string }[] };
export type ItActivity = { rows: { at: string; actorId: string; actor: string; text: string; action: string }[] };
export type ItSearch = { results: { screen: ItScreen; ref: string; label: string }[] };
export type ItBootstrap = { user: Staff; users: Staff[]; notices: Notice[]; mail: MailStatus };
