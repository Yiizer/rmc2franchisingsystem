import { requireInquiryHandler } from './activity';
import { divisionBranches, listedBranch } from './owner-access';
import { classifyBranch, UNASSIGNED, type DivisionTable } from './divisions';
import { getDivisionTable } from './division-store';
import { randomUUID, createHash } from 'node:crypto';
import { assertClientReady, startClientProtection, updateClientReview } from './client-service';
import { protectionFor } from './client-rules';
import { NO_OWNER_MESSAGE, proposalEmailOn } from './delivery-mode';
import { STAFF_IMPORT_OFF, staffImportOn } from './staff-import';
import { isSafeEmail, mailConfig, maskEmail } from './mail-config';
import type { MailConfig } from './mail-config';
import { MAIL_REASONS, MailSendError, mailTransport } from './mail-transport';
import type { DeliveryMode, SendResult } from './mail-transport';
import { z } from 'zod';
import { AppError, allUsers, audit, catalog, db, inquiry, notify, persist, transaction } from './database';
import { forUpdate, jsonMerge, jsonText } from './sql-dialect';
import { lockRegistry, lockedInquiry, matchingInquiries, reviewFor } from './inquiry-index';
import { DETAIL_ITEM_KEYS, detailLabel, openDetailsRequest, waitingForDetails } from './detail-items';
import { isAppError } from './errors';
import { MIME, deleteQuietly, files } from './file-store';
import { templateBytes } from './template-source';
import { canEditInquiry, canPrepareProposal, documentIssues, defaultEmail, isStrictEmail, LABELS, closeRevisionRequest } from './types';
import { canApproveProposal, canConfirmDelivery, canImportInquiry, isOwnerScoped } from './permissions';
import { applyOwner } from './client-rules';
import type { CatalogTemplate, InquiryRecord, MailDraft, Notice, Staff, Submission } from './types';
import { philippinePhone, proposalChecks, proposalFields } from './proposal-fields';
import { nextWorkAction } from './work-progress';
import { customDocument, customEditsSchema } from './custom-documents';
import { fingerprint, generatePackage } from './documents';
import { MANUAL_FIELD_KEYS, parseForm, preservePdfForm, sampleForm } from './forms';
import { replyRecipient, replyRecipientOrNull } from './reply-recipient';
import { fillPlaceholders, loadMyEmailTemplates } from './email-templates';
import { cachedRenderer, packageRenderer } from './package-rendering';
import { suggestTemplates } from './suggestions';
import { sameProposalEdits } from './proposal-state';
import { ATTACHED_FIELDS_CHANGED, NO_CUSTOMIZE, NO_TEXT_WARNING, attachedFieldsChanged, attachedFingerprint, isAttached } from './attached-proposal';

export function checkRevision(record:InquiryRecord,revision:unknown) { if(record.revision!==revision)throw new AppError('This inquiry changed in another session. Reload before continuing.',409); }
function canPrepare(user:Staff) { if(!canPrepareProposal(user))throw new AppError('Use an Employee or Supervisor account to prepare and submit proposals.',403); }
function canReview(user:Staff) { if(!canApproveProposal(user))throw new AppError('This account does not have proposal approval permission.',403); }
export async function chosen(record:InquiryRecord):Promise<CatalogTemplate|undefined> {
  const template=(await catalog()).find(t=>t.id===record.templateId&&(t.active||!!record.supervisorEdit));
  const snapshot=record.supervisorEdit?record.submissions.find(item=>item.version===record.supervisorEdit!.version)?.generated:undefined;
  return template&&snapshot?.sourceDocx?{...template,sourceHash:snapshot.sourceHash,storage:snapshot.sourceDocx,sourceName:snapshot.sourceName||template.sourceName,active:true}:template;
}
const draftSchema=z.object({customization:z.object({id:z.string().uuid(),edits:customEditsSchema}).strict().nullable().optional(),revision:z.number().int(),fields:z.record(z.string(),z.string().max(3000)),templateId:z.string().max(100),notes:z.string().max(10000),email:z.object({to:z.string().max(254),subject:z.string().max(250),body:z.string().max(20000)}),emailOverrides:z.array(z.enum(['to','subject','body'])).max(3),checkpoint:z.object({step:z.number().int().min(0).max(2),paused:z.boolean()}).optional()});
export const mailSchema=z.object({to:z.string().max(254).refine(isSafeEmail,'Enter one valid recipient email address'),subject:z.string().min(1).max(250).refine(v=>!/[\r\n\u2028\u2029\0]/.test(v),'Email subject must be one line'),body:z.string().min(1).max(20000)});

/** The automatic agent email for a record: the preparer's saved proposal template when they have one (item 10), the built-in wording otherwise. The To line is always the resolved original sender (item 9). */
async function draftEmail(record:InquiryRecord,template:CatalogTemplate|undefined,user:Staff):Promise<MailDraft>{
  const mine=(await loadMyEmailTemplates(user.id)).proposal,values={agentName:record.fields.agentName||'Agent',company:record.fields.company||'your account',proposalName:template?.name||'healthcare',myName:user.name};
  return {...defaultEmail(record.fields,template,user.name,mine?{subject:fillPlaceholders(mine.subject,values),body:fillPlaceholders(mine.body,values)}:undefined),to:replyRecipientOrNull(record)??''};
}
/** Applies the automatic draft; `to` is never an override (the recipient is always the original sender). */
function applyAutomatic(email:MailDraft,overrides:string[],automatic:MailDraft){for(const key of ['to','subject','body'] as const)if(key==='to'||!overrides.includes(key))email[key]=automatic[key];}
async function workReminder(record:InquiryRecord,user:Staff,paused:boolean){
  const rows=await db.all(`SELECT id,data FROM notifications WHERE ${jsonText(db,'data','inquiryId')}=? AND ${jsonText(db,'data','title')}='Pick up where you left off' ORDER BY id${forUpdate(db)}`,record.id) as {id:string;data:string}[];
  const existing=rows.filter(row=>{const n=JSON.parse(row.data) as Notice;return n.inquiryId===record.id&&n.title==='Pick up where you left off'&&n.recipientIds.includes(user.id);});
  if(!paused){for(const row of existing)await db.run('DELETE FROM notifications WHERE id=?',row.id);return;}
  const message=`${record.fields.company||record.id} · ${nextWorkAction(record,await chosen(record))}. Your draft is saved.`;
  if(existing.length){const n=JSON.parse(existing[0].data) as Notice;n.message=message;n.at=new Date().toISOString();n.readBy=[];await db.run('UPDATE notifications SET data=? WHERE id=?',JSON.stringify(n),n.id);}
  else await notify(record,'Pick up where you left off',message,[user.id]);
}
/** Template rules (annual-only rates, dependent rates) do not apply to customized content or to an attached PDF; the inquiry fields still do. */
function preparationIssues(record:InquiryRecord,template?:CatalogTemplate){const loose=!!record.customization||isAttached(record.generated);return [...documentIssues(record.fields,template,loose),...proposalChecks(record.fields,record.source.fields,loose?undefined:template).filter(check=>check.kind==='error').map(check=>(LABELS[check.field]||'Proposal')+': '+check.message)];}

export async function customize(id:string,user:Staff,input:unknown){
  canPrepare(user);const body=z.object({revision:z.number().int(),templateId:z.string().max(100)}).parse(input);
  return await transaction(async()=>{const record=await inquiry(id);checkRevision(record,body.revision);await assertClientReady(record);if(record.supervisorEdit)throw new AppError('Edit the supervisor copy already opened for this submission.',409);if(!canEditInquiry(user,record))throw new AppError('Return this proposal for correction before customizing it.',409);await requireInquiryHandler(id,user);
    // Customize was removed (PO 2026-12-10): staff use the template as is or attach a PDF. An existing copy of this template still opens (no change).
    const template=(await catalog()).find(t=>t.id===body.templateId&&t.active);
    if(template&&record.customization?.templateId===template.id&&record.customization.sourceHash===template.sourceHash)return record;
    throw new AppError(NO_CUSTOMIZE,410);
  });
}

export async function saveDraft(id:string,user:Staff,input:unknown) {
  canPrepare(user);const body=draftSchema.parse(input);
  const toOverride=body.emailOverrides.includes('to');
  body.emailOverrides=body.emailOverrides.filter(key=>key!=='to'); // the recipient is not editable (item 9): a valid `to` override is ignored (a malformed one is still refused below)
  // The customized master is read and validated before the transaction (file I/O never runs inside one). Any error
  // is held and raised at the original position below so the order of checks, and their messages, do not change.
  // The held outcome is tied to the master hash it was computed from; if the master changed by the time the transaction
  // runs, it cannot be trusted (and no file I/O is allowed in there), so the user is asked to reload.
  let earlyHash:string|undefined,earlyError:unknown;
  if(body.customization){
    try{const early=await inquiry(id),master=await chosen(early);earlyHash=master?.sourceHash;if(master)customDocument(await templateBytes(master),body.customization.edits);}
    catch(error){earlyError=error;}
  }
  return await transaction(async()=>{
    const record=await lockedInquiry(id,current=>{try{return {source:current.source,fields:proposalFields(body.fields,current.source.fields)};}catch{return undefined;}});checkRevision(record,body.revision);await assertClientReady(record,true,true);
    const registered=protectionFor(record);if(registered&&!record.ownerId&&body.fields.agentEmail?.trim().toLowerCase()!==registered.agentEmail.trim().toLowerCase())throw new AppError('The registered agent cannot be changed during the client protection period.',409);
    if(!canEditInquiry(user,record))throw new AppError('This version is locked for review or has already been approved.',409);await requireInquiryHandler(id,user);
    for(const [label,next,current] of [[proposalEmailOn()?'agent reply email':'agent email',body.fields.agentEmail,record.fields.agentEmail],...(toOverride?[[proposalEmailOn()?'reply recipient':'recipient address',body.email.to,record.email.to] as const]:[])] as const)if(next&&next!==current&&!isSafeEmail(next))throw new AppError('Enter one valid '+label+' (no commas, semicolons, spaces or brackets).',400);
    const unknown=Object.keys(body.fields).filter(key=>!(key in LABELS));if(unknown.length)throw new AppError('Unknown form fields: '+unknown.join(', '));
    if(record.supervisorEdit&&body.templateId!==record.templateId)throw new AppError('Keep the submitted template during supervisor edits. Return the proposal to change plans.',409);
    if(body.templateId&&!(await catalog()).some(t=>t.id===body.templateId&&(t.active||!!record.supervisorEdit)))throw new AppError('Choose an available proposal template.');
    const revision=record.revision;
    const customizationChanges:{field:string;before:string;after:string}[]=[];
    if(body.customization){
      const custom=record.customization,master=await chosen(record);
      if(!custom||custom.id!==body.customization.id||custom.templateId!==body.templateId||!master||custom.sourceHash!==master.sourceHash)throw new AppError("Reload the customized copy before saving edits.",409);
      // Customizing was removed (PO 2026-12-10): an open customized draft keeps its saved sections unchanged; only the other details save.
      if(!sameProposalEdits(custom.edits,body.customization.edits))throw new AppError(NO_CUSTOMIZE,410);
      if(earlyHash!==master.sourceHash)throw new AppError("Reload the customized copy before saving edits.",409);
      if(earlyError)throw earlyError;
    }else if(record.customization&&(body.customization===null||body.templateId!==record.templateId)){
      record.customizationArchive=[...(record.customizationArchive||[]),structuredClone(record.customization)];delete record.customization;customizationChanges.push({field:"Proposal mode",before:"Customized",after:"Standard template"});
    }
    const changes=Object.entries(body.fields).filter(([key,value])=>record.fields[key]!==value).map(([field,after])=>({field:LABELS[field]||field,before:record.fields[field]||'',after}));
    changes.push(...customizationChanges);
    if(record.templateId!==body.templateId)changes.push({field:'Proposal template',before:record.templateId,after:body.templateId});
    if(record.notes!==body.notes)changes.push({field:'Internal notes',before:record.notes,after:body.notes});
    for(const key of ['to','subject','body'] as const)if(record.email[key]!==body.email[key]&&body.emailOverrides.includes(key))changes.push({field:'Email '+key,before:record.email[key],after:body.email[key]});
    record.fields=proposalFields(body.fields,record.source.fields);
    if(record.notApplicable?.length){const remaining=record.notApplicable.filter(key=>!(record.fields[key]||'').trim());if(remaining.length)record.notApplicable=remaining;else delete record.notApplicable;}
    if(record.preferredTemplateId&&(body.templateId!==record.preferredTemplateId||(body.checkpoint?.step??0)>=2))delete record.preferredTemplateId; /* staff chose another template or moved on to preparing: the owner's preference is settled */record.templateId=body.templateId;record.notes=body.notes;record.emailOverrides=[...new Set(body.emailOverrides)];
    if(body.checkpoint)record.workProgress={...record.workProgress,[user.id]:{...body.checkpoint,at:new Date().toISOString()}};
    const automatic=await draftEmail(record,await chosen(record),user);
    record.email=Object.fromEntries((['to','subject','body'] as const).map(key=>[key,key!=='to'&&record.emailOverrides.includes(key)?body.email[key]:automatic[key]])) as MailDraft;
    if(record.status==='New inquiry'||(record.status==='Waiting for agent details'&&!waitingForDetails(record)))record.status='Preparing proposal';
    await updateClientReview(record,user);
    audit(record,user,body.checkpoint?.paused?'Paused preparation — draft saved':changes.length?'Updated inquiry details':'Started / saved proposal preparation',changes.length?changes:undefined);await persist(record,revision);await workReminder(record,user,!!body.checkpoint?.paused);return record;
  });
}
const ATTACHED_IN_USE='A PDF is attached. Choose “Use the template instead” before preparing from the template.';
export async function generate(id:string,user:Staff,revision:number) {
  canPrepare(user);const record=await inquiry(id);checkRevision(record,revision);await assertClientReady(record);
  if(!canEditInquiry(user,record))throw new AppError('The submitted version cannot be regenerated.',409);await requireInquiryHandler(id,user);
  if(isAttached(record.generated))throw new AppError(ATTACHED_IN_USE,409);
  const template=await chosen(record);const issues=preparationIssues(record,template);if(issues.length)throw new AppError('Complete these before generating: '+issues.join('; '));
  const generated=await generatePackage(id,template!,record.fields,user.id,record.customization);
  // The package files are already stored under fresh keys; if the row cannot be committed they are removed again.
  try{return await transaction(async()=>{const fresh=await inquiry(id);checkRevision(fresh,revision);await assertClientReady(fresh);if(!canEditInquiry(user,fresh))throw new AppError('This proposal was submitted while generation was running.',409);await requireInquiryHandler(id,user);if(isAttached(fresh.generated))throw new AppError(ATTACHED_IN_USE,409);fresh.generated=generated;if(!fresh.supervisorEdit&&!waitingForDetails(fresh))fresh.status='Preparing proposal';applyAutomatic(fresh.email,fresh.emailOverrides,await draftEmail(fresh,template,user));audit(fresh,user,'Generated '+(fresh.customization?'CUSTOMIZED ':'')+(proposalEmailOn()?'proposal PDF, Word document and agent email from ':'proposal PDF and Word document from ')+template!.sourceId);await persist(fresh,revision);return fresh;});}catch(error){await deleteQuietly(generated.docx,generated.pdf);throw error;}
}
/** `selfRelease`: a Head / approving Supervisor releasing their own work right after (selfRelease below): no "awaiting approval" notice to the approvers. */
export async function submit(id:string,user:Staff,revision:number,options:{selfRelease?:boolean}={}) {
  canPrepare(user);
  // A legacy package's renderer is found by reading its PDF; do that (file I/O) before the transaction, which then
  // uses the cached answer. A cache miss inside the transaction asks the user to retry.
  const early=await inquiry(id);if(early.generated)await packageRenderer(early.generated,{rethrowTransient:true});
  return await transaction(async()=>{const record=await inquiry(id);checkRevision(record,revision);await assertClientReady(record);if(!canEditInquiry(user,record))throw new AppError('This proposal has already been submitted.',409);await requireInquiryHandler(id,user);const template=await chosen(record),issues=preparationIssues(record,template);if(issues.length)throw new AppError('Resolve these before submission: '+issues.join('; '));if(!record.generated)throw new AppError('Generate an updated proposal before submitting.');const attached=isAttached(record.generated)?record.generated.attached:undefined;if(attached){if(record.generated.fingerprint!==attachedFingerprint(attached.sha256,record.templateId)||record.generated.templateId!==record.templateId)throw new AppError('The template changed after the PDF was attached. Attach the PDF again or use the template.');}else if(record.generated.fingerprint!==fingerprint(record.fields,template!,record.customization))throw new AppError('Generate an updated proposal before submitting.');const renderer=cachedRenderer(record.generated);if(!renderer)throw new AppError('The proposal files changed. Reload the inquiry and submit again.',409);if(['browser-print','native-word-legacy'].includes(renderer))throw new AppError(proposalEmailOn()?'Update the PDF & email before submitting this earlier layout.':'Update the PDF before submitting this earlier layout.');if(proposalEmailOn()){mailSchema.parse(record.email);if(record.email.to!==replyRecipientOrNull(record))throw new AppError('Confirm the agent reply recipient.');} /* with email off nothing is sent: the draft email is not checked */const warnings=[...(attached?['Attached proposal — review the attached PDF itself; template checks do not apply to it',...(attached.text==='none'?[NO_TEXT_WARNING]:[]),...(attachedFieldsChanged(record.fields,record.generated.fields)?[ATTACHED_FIELDS_CHANGED]:[])]:[]),...(record.customization?["CUSTOMIZED proposal — review all content edits against the original template"]:[]),...(attached?[]:template!.warnings),...(record.customization?documentIssues(record.fields,template).filter(issue=>!documentIssues(record.fields,template,true).includes(issue)):[]),...proposalChecks(record.fields,record.source.fields,template).filter(check=>check.kind==='changed').map(check=>'Verify '+(LABELS[check.field]||check.field)+': '+(check.original||'(blank)')+' → '+(check.current||'(blank)')),...record.emailOverrides.map(key=>'Edited email '+key)];const version=record.submissions.length+1,reviewEdit=record.supervisorEdit,originalSubmitter=reviewEdit?record.submissions.at(-1)!.submittedBy:user.id;if(reviewEdit)record.submissions.at(-1)!.supersededBy=version;record.submissions.push({... (reviewEdit?{supervisorRevision:{by:user.id,fromVersion:reviewEdit.version}}:{}),version,at:new Date().toISOString(),submittedBy:originalSubmitter,fields:{...record.fields},email:{...record.email},emailOverrides:[...record.emailOverrides],generated:{...record.generated},notes:record.notes,warnings});delete record.supervisorEdit;record.status='Awaiting approval';for(const staff of await allUsers())await workReminder(record,staff,false);record.returnNote='';record.returnFlags=[];audit(record,user,options.selfRelease?'Saved proposal v'+version+' for release without a second approval':'Submitted proposal v'+version+' to Emerson and Zeo');await persist(record,revision);await db.run('DELETE FROM inquiry_activity WHERE inquiry_id=?',id);await db.run("DELETE FROM inquiry_handover WHERE inquiry_id=?",id);if(!options.selfRelease)await notify(record,attached?'Attached proposal awaiting approval':record.customization?'Customized proposal awaiting approval':'Proposal awaiting approval',`${user.name} submitted ${record.fields.company} · v${version}.`,(await allUsers()).filter(u=>u.active&&canApproveProposal(u)).map(u=>u.id));return record;});
}
export async function decide(id:string,user:Staff,input:unknown) {
  canReview(user);const body=z.object({revision:z.number().int(),version:z.number().int(),action:z.enum(['approve','return']),note:z.string().max(10000),flags:z.array(z.string().max(150)).max(30),failSend:z.boolean().optional(),customizationReviewed:z.boolean().optional()}).parse(input);
  const emailOn=proposalEmailOn(); // read once: the same answer decides whether to release in the portal here and whether to deliver below
  const result=await transaction(async()=>{
    const record=await lockedInquiry(id);checkRevision(record,body.revision);await assertClientReady(record,false,body.action==='return');const latest=record.submissions.at(-1); // a return only sends it back: a missing unit must not trap the proposal in review; approving stays strict
    if(record.status!=='Awaiting approval'||!latest||latest.version!==body.version||latest.decision)throw new AppError('Another reviewer has already decided this proposal. Refresh the queue.',409);
    if(body.action==='approve'&&latest.generated.customization&&!body.customizationReviewed)throw new AppError('Review and acknowledge the customized content before approving.');
    if(body.action==='approve'&&latest.generated.customization&&body.flags.some(flag=>flag.startsWith('Custom edit ')))throw new AppError('Return flagged customized edits for correction before approving.');
    if(body.action==='return'&&!body.note.trim())throw new AppError('Add a correction note before returning the proposal.');
    if(body.action==='approve'&&!emailOn&&!record.ownerId)throw new AppError(NO_OWNER_MESSAGE,400);
    // Own work (PO 2026-12-12): the approver prepared this version, or edited it as the reviewer. Allowed for the Head and approving Supervisors, said plainly in the audit, and the other approvers are told.
    const editedBy=latest.supervisorRevision?.by,own=body.action==='approve'&&(latest.submittedBy===user.id||editedBy===user.id);
    const ownAudit=own?(editedBy===user.id&&latest.submittedBy!==user.id?'Edited and released proposal v':'Prepared and released proposal v')+latest.version+' — no second approval':'';
    latest.decision={action:body.action,actorId:user.id,at:new Date().toISOString(),note:body.note,flags:body.flags,...(latest.generated.customization?{customizationReviewed:body.action==='approve'&&!!body.customizationReviewed}:{})};
    if(body.action==='return'){record.status='Needs correction';record.returnNote=body.note;record.returnFlags=body.flags;audit(record,user,'Returned proposal v'+latest.version+' for correction: '+body.note);await notify(record,'Proposal needs correction',body.note,[latest.submittedBy]);}
    else if(!emailOn){audit(record,user,ownAudit||'Approved proposal v'+latest.version);await releaseInApp(record,latest,user,latest.decision.at);}
    else{record.status='Approved — sending';audit(record,user,(ownAudit||'Approved proposal v'+latest.version)+' — automatic agent reply queued');await notify(record,'Proposal approved',`${user.name} approved v${latest.version}. The agent reply is being prepared.`,[latest.submittedBy]);const outboxId=randomUUID();latest.email={...latest.email,to:replyRecipient(record)};await db.run('INSERT INTO outbox (id,inquiry_id,version,kind,status,data) VALUES (?,?,?,?,?,?)',outboxId,id,latest.version,'proposal','ready',JSON.stringify({id:outboxId,createdAt:new Date().toISOString(),email:latest.email,pdf:latest.generated.pdf,filename:latest.generated.filename,error:''}));}
    if(own){
      const company=record.fields.company||record.id,others=(await allUsers()).filter(person=>person.active&&person.id!==user.id&&canApproveProposal(person)).map(person=>person.id);
      await notify(record,'Released without a second approval',`${user.name} released ${company} v${latest.version} without a second approval.`,others);
      if(editedBy===user.id&&latest.submittedBy!==user.id)await notify(record,'Your proposal was edited and released',`${user.name} edited ${company} and released it as v${latest.version}.`,[latest.submittedBy]);
    }
    await persist(record,body.revision);return record;
  });
  if(body.action==='approve'&&emailOn)await deliver(id,result.submissions.at(-1)!.version,user,!!body.failSend);
  return await inquiry(id);
}
/**
 * A Head or approving Supervisor releases their own work in one step (PO 2026-12-12): what they prepared, or a submitted proposal they edited as the
 * reviewer. It is submit() then decide() as the same person: the version is saved exactly as any other, and decide() records it as released with no
 * second approval. If the release step fails after the version was saved, the approvers are told it is waiting, as for any submission.
 */
export async function selfRelease(id:string,user:Staff,input:unknown){
  if(!canApproveProposal(user))throw new AppError('Only the Head or an approving supervisor can release without a second approval.',403);
  const body=z.object({revision:z.number().int()}).strict().parse(input);
  if(!proposalEmailOn()&&!(await inquiry(id)).ownerId)throw new AppError(NO_OWNER_MESSAGE,400); // checked before saving, so nothing is left half done
  const saved=await submit(id,user,body.revision,{selfRelease:true}),version=saved.submissions.at(-1)!;
  try{return await decide(id,user,{revision:saved.revision,version:version.version,action:'approve',note:'',flags:[],customizationReviewed:true});}
  catch(error){
    await notify(saved,'Proposal awaiting approval',`${user.name} saved ${saved.fields.company||saved.id} · v${version.version}, but the release did not finish. Review and approve it.`,(await allUsers()).filter(u=>u.active&&canApproveProposal(u)).map(u=>u.id));
    throw new AppError('Version '+version.version+' was saved but not released: '+((error as Error).message||'please try again')+' It is waiting in the Approval Queue.',(error as {status?:number}).status||409);
  }
}
/** Releases an approved proposal in the owner's portal (no email): the delivery record, client protection, the Sent status and the notices. Runs inside the caller's transaction; the caller persists. */
export async function releaseInApp(record:InquiryRecord,latest:Submission,user:Staff,at:string){
  latest.delivery={id:randomUUID(),at,mode:'in-app',file:'',sentBy:user.id};
  startClientProtection(record,at,'proposal',latest.fields);
  record.status='Sent';delete record.mailFailure;delete record.mailUncertain;delete record.mailDryRun;
  const asked=closeRevisionRequest(record,at,latest.version);
  audit(record,user,'Released proposal v'+latest.version+' in the owner portal'+(asked?' — revision request closed':''));
  await notify(record,'Proposal released',`${asked?'Revised proposal':'Proposal'} v${latest.version} for ${record.fields.company||'this client'} is ready in the portal.`,[...(latest.submittedBy!==user.id?[latest.submittedBy]:[]),...(record.ownerId?[record.ownerId]:[])],true); // whoever pressed release needs no notice of it
}
// ---- Outbound mail (outbox states: ready -> sending -> sent | failed | uncertain) ----
const STALE_SENDING_MS=120000;
type MailFailure={code:string;safeReason:string;uncertain:boolean};
export function toFailure(error:unknown):MailFailure{
  if(error instanceof MailSendError)return {code:error.code,safeReason:error.safeReason,uncertain:error.uncertain};
  if(isAppError(error)&&error.status<500)return {code:'BLOCKED',safeReason:error.message,uncertain:false};
  console.error('Mail delivery error',error instanceof Error?error.name:'unknown'); // never the message: it can carry addresses
  return {code:'UNKNOWN',safeReason:MAIL_REASONS.UNKNOWN,uncertain:false};
}
const DRY_RUN_TEXT='Dry run — email built and checked, not sent';
export function deliveryText(config:MailConfig,result:SendResult){
  if(result.dryRun)return {audit:DRY_RUN_TEXT,notice:DRY_RUN_TEXT,detail:'Dry run: nothing was sent. Retry to send it for real once dry run is turned off.'};
  if(result.mode==='local-test')return {audit:'delivered to the local test mailbox',notice:'Approved reply sent — local test',detail:'No real Gmail message was sent.'};
  if(result.mode==='smtp-live')return {audit:'sent by email to the agent',notice:'Approved reply sent',detail:'Sent to the agent.'};
  const to=config.redirectTo.map(maskEmail).join(', ');
  return {audit:'sent by email to the TEST inbox ('+to+') — redirected, the agent received nothing',notice:'Approved reply sent — test inbox',detail:'Redirected to '+to+'. The agent received nothing.'};
}
const attemptMode=(config:MailConfig):DeliveryMode=>config.mode==='smtp'?(config.env==='production'?'smtp-live':'smtp-redirected'):'local-test';
const maskedRedirect=(config:MailConfig)=>config.mode==='smtp'&&config.env!=='production'&&config.redirectTo.length?config.redirectTo.map(maskEmail).join(', '):'';
/** Caps are counted per attempt (including failures) in SQLite, so a restart cannot reset them. */
export async function reserveSend(config:MailConfig,kind:string,outboxId:string){
  if(config.mode!=='smtp'||config.dryRun)return;
  await transaction(async()=>{await db.lock('mail-cap'); // the cap check and the insert are one step, across instances
    const now=Date.now(),count=async(span:number)=>((await db.get('SELECT COUNT(*) AS n FROM mail_sends WHERE at>?',new Date(now-span).toISOString())) as {n:number}).n;
    await db.run('DELETE FROM mail_sends WHERE at<?',new Date(now-2*86400000).toISOString());
    // The reason names the limits actually configured (the test version runs with raised caps), not the defaults.
    if(await count(3600000)>=config.caps.perHour||await count(86400000)>=config.caps.perDay)throw new MailSendError('RATE_LIMITED',`The sending limit was reached (${config.caps.perHour} per hour, ${config.caps.perDay} per day). Try again later.`,true,false);
    await db.run('INSERT INTO mail_sends (id,at,kind,outbox_id) VALUES (?,?,?,?)',randomUUID(),new Date(now).toISOString(),kind,outboxId);});
}
/** In-app only (no phone push: 'Delivery unclear' has no push type). Every active Head, never the IT Admin. */
async function noticeDeliveryUnclear(record:InquiryRecord){
  await notify(record,'Delivery unclear','Check the Sent folder, then confirm.',(await allUsers()).filter(u=>u.active&&canConfirmDelivery(u)).map(u=>u.id));
}
/** Rows stuck in `sending` (crash, lost process) cannot be known to have sent: mark them uncertain, never retry automatically. */
export async function recoverStuckMail(){
  const cutoff=new Date(Date.now()-STALE_SENDING_MS).toISOString();
  const rows=await db.all(`SELECT id,inquiry_id,version,kind FROM outbox WHERE status='sending' AND COALESCE(${jsonText(db,'data','sendingAt')},'')<?`,cutoff) as {id:string;inquiry_id:string;version:number;kind:string}[];
  for(const row of rows)await transaction(async()=>{
    if(!(await db.run("UPDATE outbox SET status='uncertain' WHERE id=? AND status='sending'",row.id)).changes)return;
    if(row.kind!=='proposal')return;
    const record=await inquiry(row.inquiry_id),revision=record.revision;if(record.submissions.find(s=>s.version===row.version)?.delivery)return;
    const at=new Date().toISOString();record.mailUncertain=true;record.status='Approved — sending';delete record.mailFailure;record.updatedAt=at;record.revision++;
    record.history.push({id:randomUUID(),at,actorId:'system',actor:'System',action:'Approved email delivery was interrupted — outcome unknown. The Head must confirm it after checking the mailbox.'});await persist(record,revision);await noticeDeliveryUnclear(record);
  });
}
async function claimOutbox(rowId:string,config:MailConfig){
  if((await db.run(`UPDATE outbox SET status='sending',data=${jsonMerge(db,'data',['sendingAt','mode','redirectedTo'])} WHERE id=? AND status IN ('ready','failed')`,new Date().toISOString(),attemptMode(config),maskedRedirect(config),rowId)).changes===1)return;
  const status=(await db.get('SELECT status FROM outbox WHERE id=?',rowId) as {status:string}|undefined)?.status;
  if(status==='uncertain')throw new AppError('The outcome of this email is unknown. Check the mailbox, then ask the Head to confirm it. It is not retried automatically to avoid a duplicate.',409);
  if(status==='sent')throw new AppError('This approved reply was already sent.',409);
  throw new AppError('This approved reply is already being delivered.',409);
}
async function recordFailure(id:string,version:number,user:Staff,rowId:string,failure:MailFailure){
  await transaction(async()=>{
    const record=await inquiry(id),revision=record.revision,latest=record.submissions.find(s=>s.version===version);
    const row=await db.get('SELECT data FROM outbox WHERE id=?',rowId) as {data:string};
    if(latest?.delivery)return;
    const at=new Date().toISOString();
    if(failure.uncertain){record.mailUncertain=true;record.status='Approved — sending';delete record.mailFailure;audit(record,user,'Approved email outcome is unknown: '+failure.safeReason+' Not retried automatically; the Head must confirm after checking the mailbox.');}
    else{record.status='Approved — email failed';record.mailFailure={code:failure.code,safeReason:failure.safeReason,at};delete record.mailUncertain;audit(record,user,'Approved email could not be delivered: '+failure.safeReason);}
    await persist(record,revision);
    await db.run('UPDATE outbox SET status=?,data=? WHERE id=?',failure.uncertain?'uncertain':'failed',JSON.stringify({...JSON.parse(row.data),error:failure.safeReason}),rowId);
    if(failure.uncertain)await noticeDeliveryUnclear(record);
    if(latest)await notify(record,failure.uncertain?'Approved email outcome unknown':'Approved email needs attention',failure.safeReason,[latest.submittedBy]);
  });
}
// Storage calls around an SMTP send use a short timeout so a delivery stays well inside STALE_SENDING_MS.
const STORAGE_TIMEOUT_MS=15000;
export async function storeEml(relative:string,eml:Buffer){try{await files().put(relative,eml,{contentType:MIME.eml,mode:'replace',timeoutMs:STORAGE_TIMEOUT_MS});return relative;}catch{return '';}}
async function deliver(id:string,version:number,user:Staff,fail=false) {
  await recoverStuckMail();
  const row=await db.get("SELECT id,status,data FROM outbox WHERE inquiry_id=? AND version=? AND kind='proposal'",id,version) as {id:string;status:string;data:string}|undefined;
  if(!row)throw new AppError('Approved email package not found.',409);
  const config=mailConfig();
  await claimOutbox(row.id,config); // atomic: only one caller can move ready/failed -> sending
  let result:SendResult;
  try{
    await assertClientReady(await inquiry(id));
    const mail=JSON.parse(row.data);
    // failSend is a local-test aid only; with real email configured the request flag is ignored.
    if(fail&&config.mode==='local'&&config.env==='local')throw new MailSendError('SIMULATED',undefined,true,false);
    await reserveSend(config,'reply',row.id);
    result=await mailTransport(config).send({messageId:row.id,to:mail.email.to,subject:mail.email.subject,body:mail.email.body,attachments:[{filename:mail.filename+'.pdf',content:await files().get(mail.pdf,{timeoutMs:STORAGE_TIMEOUT_MS}),contentType:'application/pdf'}],kind:'reply'});
  }catch(error){await recordFailure(id,version,user,row.id,toFailure(error));return;}
  try{
    const text=deliveryText(config,result);
    if(result.dryRun){
      // A dry run proves the message can be built; it must never complete the workflow. Retry stays available.
      const file=await storeEml('outbox/'+row.id+'.dry-run.eml',result.eml);
      await transaction(async()=>{const record=await inquiry(id),revision=record.revision,latest=record.submissions.find(s=>s.version===version);if(!latest||latest.delivery)return;
        record.status='Approved — sending';delete record.mailFailure;delete record.mailUncertain;record.mailDryRun={at:result.at,kind:'reply',file};
        audit(record,user,'Approved proposal v'+version+': '+text.audit);await persist(record,revision);
        await db.run('UPDATE outbox SET status=?,data=? WHERE id=?','failed',JSON.stringify({...JSON.parse((await db.get('SELECT data FROM outbox WHERE id=?',row.id) as {data:string}).data),error:''}),row.id);
        await notify(record,text.notice,`Proposal v${version}. ${text.detail}`,[latest.submittedBy]);});
      return;
    }
    const file=await storeEml('outbox/'+row.id+'.eml',result.eml),masked=maskedRedirect(config);
    await transaction(async()=>{const record=await lockedInquiry(id),revision=record.revision,latest=record.submissions.find(s=>s.version===version);if(!latest||latest.decision?.action!=='approve')throw new AppError('No approval exists for this package.',409);if(latest.delivery)return;startClientProtection(record,new Date().toISOString(),'proposal',latest.fields);latest.delivery={id:row.id,at:result.at,mode:result.mode,file,sentBy:user.id,...(masked?{redirectedTo:masked}:{})};closeRevisionRequest(record,result.at,latest.version);record.status='Sent';delete record.mailFailure;delete record.mailUncertain;delete record.mailDryRun;audit(record,user,'Approved proposal v'+version+' '+text.audit);await persist(record,revision);await db.run('UPDATE outbox SET status=?,data=? WHERE id=?','sent',JSON.stringify({...JSON.parse((await db.get('SELECT data FROM outbox WHERE id=?',row.id) as {data:string}).data),file,error:''}),row.id);await notify(record,text.notice,`${config.mode==='local'?latest.email.to:'Agent'} · proposal v${version}. ${text.detail}`,[latest.submittedBy]);});
  }catch{
    // The message left (or was prepared) but we could not record it. Never auto-retry: that could send twice.
    await recordFailure(id,version,user,row.id,{code:'UNKNOWN',safeReason:'The email was sent but the result could not be saved. Check the mailbox, then ask the Head to confirm it.',uncertain:!result.dryRun});
  }
}
/** Retry / confirm-sent / confirm-not-sent all lead to (or record) a proposal email: refused while the switch is off. */
function needProposalEmail(){if(!proposalEmailOn())throw new AppError('Proposal email is off. The Head releases this proposal in the owner portal.',409);}
export async function retry(id:string,user:Staff,revision:number) {
  needProposalEmail();
  checkRevision(await inquiry(id),revision);
  await recoverStuckMail(); // after the revision check: recovery bumps the revision and must not cause a spurious conflict
  const record=await inquiry(id);
  if(!['Approved — email failed','Approved — sending'].includes(record.status))throw new AppError('There is no failed or unfinished approved reply to retry.',409);
  await assertClientReady(record);await deliver(id,record.submissions.at(-1)!.version,user);return await inquiry(id);
}
/** Head-only: releases an approved proposal that email could not deliver (or never finished) in the owner portal instead. */
export async function releaseStuck(id:string,user:Staff,input:unknown) {
  if(!canConfirmDelivery(user))throw new AppError('Only the Head can release a proposal in the portal.',403);
  const body=z.object({revision:z.number().int()}).parse(input);
  checkRevision(await inquiry(id),body.revision);
  await recoverStuckMail(); // after the revision check: recovery bumps the revision and must not cause a spurious conflict
  return await transaction(async()=>{
    const record=await lockedInquiry(id),revision=record.revision,latest=record.submissions.at(-1);
    if(!UNCERTAIN_STATUSES.includes(record.status)||!latest||latest.decision?.action!=='approve'||latest.delivery)throw new AppError(proposalEmailOn()?'Only an approved proposal whose email did not finish can be released here.':'Only an approved proposal that has not been released yet can be released here.',409);
    if(!record.ownerId)throw new AppError(NO_OWNER_MESSAGE,400);
    const live=await db.get("SELECT id FROM outbox WHERE inquiry_id=? AND version=? AND kind='proposal' AND status='sending'",id,latest.version);
    if(live)throw new AppError(proposalEmailOn()?'This approved reply is still being delivered. Try again in a few minutes.':'This approved proposal is still being processed. Try again in a few minutes.',409);
    await assertClientReady(record);
    await releaseInApp(record,latest,user,new Date().toISOString());
    await persist(record,revision);
    await db.run("UPDATE outbox SET status='released' WHERE inquiry_id=? AND version=? AND kind='proposal' AND status<>'sent'",id,latest.version);
    return record;
  });
}
const confirmInput=z.object({revision:z.number().int(),reason:z.string().trim().min(10).max(1000)});
const needDeliveryConfirmer=(user:Staff)=>{if(!canConfirmDelivery(user))throw new AppError('Only the Head can confirm a delivery.',403);};
const UNCERTAIN_STATUSES=['Approved — sending','Approved — email failed'];
async function uncertainRow(id:string,record:InquiryRecord){
  const latest=record.submissions.at(-1);
  const row=latest?await db.get("SELECT id,data FROM outbox WHERE inquiry_id=? AND version=? AND kind='proposal' AND status='uncertain'",id,latest.version) as {id:string;data:string}|undefined:undefined;
  if(!latest||!row||!record.mailUncertain||!UNCERTAIN_STATUSES.includes(record.status)||latest.delivery)throw new AppError('Only an approved reply with an unknown outcome can be confirmed.',409);
  return {latest,row};
}
/** Head-only: records that a message whose outcome was unknown did arrive. Not verified by SMTP. */
export async function confirmSent(id:string,user:Staff,input:unknown) {
  needDeliveryConfirmer(user);
  needProposalEmail();
  const body=confirmInput.parse(input);
  await recoverStuckMail();
  return await transaction(async()=>{
    const record=await lockedInquiry(id);checkRevision(record,body.revision);
    const {latest,row}=await uncertainRow(id,record);
    await assertClientReady(record);
    const data=JSON.parse(row.data) as {mode?:DeliveryMode;redirectedTo?:string},at=new Date().toISOString();
    const mode:DeliveryMode=data.mode==='local-test'||data.mode==='smtp-live'?data.mode:'smtp-redirected';
    startClientProtection(record,at,'proposal',latest.fields);
    latest.delivery={id:row.id,at,mode,file:'',sentBy:user.id,confirmedManually:true,...(data.redirectedTo?{redirectedTo:data.redirectedTo}:{})};
    closeRevisionRequest(record,at,latest.version);record.status='Sent';delete record.mailUncertain;delete record.mailFailure;delete record.mailDryRun;
    audit(record,user,'Manually confirmed — not verified by SMTP. Reason: '+body.reason);await persist(record,body.revision);
    await db.run('UPDATE outbox SET status=?,data=? WHERE id=?','sent',JSON.stringify({...data,error:''}),row.id);
    await notify(record,'Approved reply confirmed manually',`Proposal v${latest.version} was confirmed as sent by the Head (not verified by the mail server).`,[latest.submittedBy]);
    return record;
  });
}
/** Head-only: the unknown outcome turned out to be a non-delivery. Re-opens Retry; the duplicate risk is acknowledged in the audit. */
export async function confirmNotSent(id:string,user:Staff,input:unknown) {
  needDeliveryConfirmer(user);
  needProposalEmail();
  const body=confirmInput.parse(input);
  await recoverStuckMail();
  return await transaction(async()=>{
    const record=await inquiry(id);checkRevision(record,body.revision);
    const {latest,row}=await uncertainRow(id,record);
    const at=new Date().toISOString();
    record.mailUncertain=false;record.status='Approved — email failed';
    record.mailFailure={code:'NOT_RECEIVED',safeReason:'The Head confirmed the email was not received. It can be resent.',at};
    audit(record,user,'The Head confirmed the email was NOT received — resend allowed (duplicate risk acknowledged). Reason: '+body.reason);await persist(record,body.revision);
    await db.run('UPDATE outbox SET status=?,data=? WHERE id=?','failed',JSON.stringify({...JSON.parse(row.data),error:record.mailFailure.safeReason}),row.id);
    await notify(record,'Approved email can be resent',`Proposal v${latest.version}: the Head confirmed the email was not received.`,[latest.submittedBy]);
    return record;
  });
}
export const failureStatus=(failure:MailFailure)=>failure.code==='RATE_LIMITED'?429:422;
const detailsSchema=z.object({revision:z.number().int(),items:z.array(z.string().max(60)).min(1).max(30),note:z.string().trim().max(2000).default('')}).strict();
/**
 * In-app "Request missing details" (PO 2026-12-10), replacing the email. Staff tick what is missing; the owning Division Head / SOA gets an in-app
 * notice and a push and answers in My Clients (owner-details.ts). No email is sent. One request is open at a time: a new one replaces the open
 * one's items (the audit history keeps the earlier ones). Starts the client protection as before.
 */
export async function requestDetails(id:string,user:Staff,input:unknown) {
  canPrepare(user);const body=detailsSchema.parse(input);
  const unknown=body.items.filter(key=>!DETAIL_ITEM_KEYS.includes(key));if(unknown.length)throw new AppError('These details cannot be requested: '+unknown.join(', '),400);
  return await transaction(async()=>{
    // Client keys, then the lease, before assertClientReady's duplicate check (idx-sync): lock order ck: → lease: → idx-sync.
    const record=await lockedInquiry(id);checkRevision(record,body.revision);await db.lock('lease:'+id);
    await assertClientReady(record,false,true); // a missing unit is exactly what this asks for
    if(record.supervisorEdit||!canEditInquiry(user,record))throw new AppError('The submitted proposal is locked.',409);await requireInquiryHandler(id,user);
    if(!record.ownerId)throw new AppError('Link this inquiry to a Division Head or SOA first.',409);
    const owner=(await allUsers()).find(person=>person.id===record.ownerId&&isOwnerScoped(person));
    if(!owner?.active)throw new AppError('The linked Division Head or SOA account is not active. Link another account first.',409);
    const unit=(await reviewFor(record)).unit;
    const items=[...new Set(unit&&!body.items.includes('company')?['company',...body.items]:body.items)];
    const labels=items.map(key=>detailLabel(key,!!unit)),at=new Date().toISOString(),revision=record.revision,open=openDetailsRequest(record);
    // While the unit is missing the inquiry stays unregistered, so the owner's answer is checked (and held) like any new request; protection starts on a later request or the proposal.
    if(!unit)startClientProtection(record,at,'details');
    const ownerLabel=`${owner.name} (${owner.role==='DivisionHead'?'Division Head':owner.role})`;
    if(open){const before=(open.items||[]).map(key=>detailLabel(key)).join(', ');Object.assign(open,{items,note:body.note,body:body.note,ownerId:record.ownerId,updatedAt:at});audit(record,user,'Changed the details request for '+ownerLabel+' in the app',[{field:'Details requested',before,after:labels.join(', ')}]);}
    else{record.detailRequests.push({at,actorId:user.id,to:'',body:body.note,file:'',channel:'app',items,note:body.note,ownerId:record.ownerId});audit(record,user,'Requested missing details from '+ownerLabel+' in the app: '+labels.join(', '));}
    record.status='Waiting for agent details';
    await persist(record,revision);
    await notify(record,'Details needed',`${record.fields.company||'Your client'} · franchising needs: ${labels.join(', ')}.`,[record.ownerId],true);
    return record;
  });
}
export type OwnerExtrasInput={referenceName?:string;referencePhone?:string;preferredTemplateId?:string};
/** Division Head / SOA submissions: the character reference is required (name 2-120 characters, Philippine MOBILE number) and a preferred template is optional
 *  (must be active). Staff may send neither. Shared by intake() so the typed form, the file upload and the large-file upload all enforce it. */
export async function ownerExtras(user:Staff,input:OwnerExtrasInput):Promise<{reference?:{name:string;phone:string};preferredTemplate?:{id:string;name:string}}>{
  if(!isOwnerScoped(user)){
    if(input.referenceName!==undefined||input.referencePhone!==undefined||input.preferredTemplateId!==undefined)throw new AppError('Only a Division Head or SOA gives a character reference or a preferred template.',400);
    return {};
  }
  const name=(input.referenceName||'').replace(/[\u0000-\u001f\u007f\u0085\u2028\u2029]+/g,' ').replace(/\s+/g,' ').trim();
  if(name.length<2||name.length>120)throw new AppError('Enter the character reference’s name (2 to 120 characters).',400);
  const phone=philippinePhone(input.referencePhone||'');
  if(!phone.valid||!phone.national.startsWith('9'))throw new AppError(REFERENCE_PHONE_MESSAGE,400);
  const wanted=(input.preferredTemplateId||'').trim();
  if(!wanted)return {reference:{name,phone:phone.national}};
  const template=(await catalog()).find(item=>item.id===wanted&&item.active);
  if(!template)throw new AppError('Choose one of the listed templates.',400);
  return {reference:{name,phone:phone.national},preferredTemplate:{id:template.id,name:template.name}};
}
/** Inquiries a Division Head / SOA may submit in 24 hours. */
const OWNER_DAILY_INTAKE=20;
/** `origin` says how the form arrived (stored on the source; item 9). `idempotencyKey` is a settings key: a repeat within 24 h returns the first inquiry (item 7). */
export async function intake(user:Staff,file:File,sender:string,options:{ownerId?:string|null;origin?:'email'|'upload'|'manual';idempotencyKey?:string;fromAddress?:string;extras?:OwnerExtrasInput;notApplicable?:string[]}={}) {
  // A Division Head / SOA submits their own client: it goes through the same intake and duplicate checks and is owned by them.
  const scoped=isOwnerScoped(user);
  if(!scoped&&!staffImportOn())throw new AppError(STAFF_IMPORT_OFF,403);
  if(!scoped&&!canImportInquiry(user))throw new AppError('Use an employee account to import an inquiry.',403);
  if(scoped)sender=user.email;
  // Every owner path (typed form, file upload, large-file upload) needs the character reference; staff cannot attach one.
  const {reference,preferredTemplate}=await ownerExtras(user,options.extras||{});
  const replay=options.idempotencyKey?await replayedIntake(options.idempotencyKey):undefined;if(replay)return replay;
  // Division Heads / SOAs reach the form parsers directly: cap their submissions per day. Checked early (cheap refusal) and again under a per-user lock in the creating transaction, so parallel requests cannot all pass.
  const checkCap=async()=>{
    const since=new Date(Date.now()-86400000).toISOString();
    const recent=await db.get<{n:number}>(`SELECT COUNT(*) AS n FROM inquiries WHERE ${jsonText(db,'data','ownerId')}=? AND ${jsonText(db,'data','createdAt')}>?`,user.id,since);
    if(Number(recent?.n||0)>=OWNER_DAILY_INTAKE)throw new AppError(`You can submit up to ${OWNER_DAILY_INTAKE} inquiries a day. Contact franchising if you need to send more.`,429);
  };
  if(scoped)await checkCap();
  const ownerId=scoped?user.id:options.ownerId||undefined;
  const owner=ownerId?(await allUsers()).find(person=>person.id===ownerId&&person.active&&isOwnerScoped(person)):undefined;
  if(ownerId&&!owner)throw new AppError('Choose an active Division Head or SOA as the owner.',422);
  if(!z.string().email().safeParse(sender).success)throw new AppError(proposalEmailOn()?'Enter the agent sender/reply email.':'Enter a valid agent email address.');
  const filename=file.name.toLowerCase(),bytes=Buffer.from(await file.arrayBuffer());
  if(!filename.endsWith('.xlsx')&&!filename.endsWith('.pdf'))throw new AppError('Upload the agent’s submitted form as an Excel (.xlsx) or PDF (.pdf) attachment.');
  const source=filename.endsWith('.pdf')?await preservePdfForm(bytes,file.name,sender):await parseForm(bytes,file.name,sender);
  source.sourceHash=createHash('sha256').update(bytes).digest('hex');
  source.sender=sender.trim();source.origin=options.origin||'upload';
  {const from=(options.fromAddress||'').trim().toLowerCase();if(!scoped&&from&&from!==source.sender.toLowerCase())source.replyToFrom=from;}
  const divisionTable=await getDivisionTable();
  // The original is already stored under a fresh key; if the row cannot be committed, remove it again.
  let reused:InquiryRecord|undefined;
  try{const created=await transaction(async()=>{
    if(options.idempotencyKey){await db.lock('intake-key:'+options.idempotencyKey);reused=await replayedIntake(options.idempotencyKey);if(reused)return reused;} // a double click that raced past the first check
    if(scoped){await db.lock('intake-cap:'+user.id);await checkCap();}
    // Every owner path (typed form, file upload, large-file upload): the parsed form must name the agent (never N/A). Inside the try, so the stored original is removed.
    if(scoped&&(!(source.fields.agentName||'').trim()||isNaValue(source.fields.agentName||'')))throw new AppError(AGENT_NAME_MESSAGE,400);
    const na=scoped&&options.notApplicable?.length?[...new Set(options.notApplicable.filter(key=>key in LABELS&&!(source.fields[key]||'').trim()))]:[];
    const at=new Date().toISOString();const record:InquiryRecord={id:'INQ-'+manilaYear()+'-'+'00000',revision:1,status:'New inquiry',createdAt:at,updatedAt:at,fields:{...source.fields},...(na.length?{notApplicable:na}:{}),source,email:defaultEmail(source.fields),emailOverrides:[],templateId:'',submissions:[],handledBy:[],history:[{id:randomUUID(),at,actorId:user.id,actor:user.name,action:scoped?'Submitted by '+user.name+' (own client). All active staff notified.':(proposalEmailOn()?'Imported agent email form. All active staff notified.':'Imported agent form. All active staff notified.')+(owner?' Linked to '+owner.name+'.':'')}],chat:[],notes:'',returnNote:'',returnFlags:[],detailRequests:[]};
    if(owner)applyOwner(record,owner);
    // Owner-only extras from Submit inquiry. The reference stays OUT of `fields` (staff-only: never on the proposal, in a details request or in client matching).
    if(preferredTemplate){record.templateId=record.preferredTemplateId=preferredTemplate.id;record.history.push({id:randomUUID(),at,actorId:user.id,actor:user.name,action:'Owner prefers template '+preferredTemplate.name});}
    if(reference){record.reference={name:reference.name,phone:reference.phone,at,by:user.id};record.history.push({id:randomUUID(),at,actorId:user.id,actor:user.name,action:'Character reference given by '+user.name});}
    if(scoped)ownBranch(record,user,divisionTable);
    // No Division Head / SOA linked: fill the division (and the proper branch name) from the branch on the form, using the
    // division table (PO, 2026-11-06). Unclear or unlisted branches stay "Unconfirmed" for staff; the original form text
    // is kept in source.fields.
    else fillDivisionFromBranch(record,divisionTable);
    await lockRegistry(record); // client identity keys first (Postgres), then the counter row, so two imports of one client are ordered
    // Which of two matching inquiries came first is decided by createdAt (client-rules precedes). `at` was taken before this
    // request waited for the client lock, so a request that started first but got the lock second would count as earlier
    // than the one that just committed, ignore it, and both would be "clear" (found by T2 on a local PostgreSQL, 2026-11-12).
    // Every match found under the lock was committed earlier, so this one is dated after all of them, whatever the clocks.
    const earlier=(await matchingInquiries(record)).map(other=>Date.parse(other.createdAt)+1).filter(Number.isFinite);
    record.createdAt=record.updatedAt=new Date(Math.max(Date.now(),Date.parse(at),...earlier)).toISOString();
    record.id='INQ-'+manilaYear()+'-'+String(await nextInquiryNumber()).padStart(5,'0');
    await updateClientReview(record,user);
    await persist(record);if(options.idempotencyKey){await pruneIntakeKeys(options.idempotencyKey);await db.run('INSERT INTO settings(key,data) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET data=excluded.data',options.idempotencyKey,JSON.stringify({inquiryId:record.id,at}));}await notify(record,record.closure?'Request declined — previous registration expired':record.clientReview?.state==='duplicate'?'Duplicate import received — on hold':record.clientReview?.state==='identify'?'Client details needed':'New inquiry',`${record.fields.company||'Agent request'} is ready for form review.`,(await allUsers()).filter(u=>u.active).map(u=>u.id));return record;});if(reused)await deleteQuietly(source.storage);return created;}catch(error){await deleteQuietly(source.storage);throw error;}
}
const INTAKE_KEY_LIFE_MS=24*3600000;
/** Drops this user's expired idempotency keys (the prefix up to the uuid) when a new one is written: a handful of rows at most. */
async function pruneIntakeKeys(settingsKey:string){
  const prefix=settingsKey.slice(0,settingsKey.lastIndexOf(':')+1);
  // Keys starting with the prefix, as a byte range (the prefix ends in ':', so the range ends at ';'). Unlike LIKE, a '_' or '%' in a user id is not a wildcard.
  for(const row of await db.all<{key:string;data:string}>('SELECT key,data FROM settings WHERE key>=? AND key<?',prefix,prefix.slice(0,-1)+String.fromCharCode(prefix.charCodeAt(prefix.length-1)+1))){
    let at=NaN;try{at=Date.parse((JSON.parse(row.data) as {at:string}).at);}catch{/* unreadable: expired */}
    if(!(Date.now()-at<INTAKE_KEY_LIFE_MS))await db.run('DELETE FROM settings WHERE key=?',row.key);
  }
}
/** The inquiry an earlier intake with this key created (within 24 hours), if any. The key is namespaced by user id, so one user can never replay another's. */
async function replayedIntake(settingsKey:string):Promise<InquiryRecord|undefined>{
  const row=await db.get<{data:string}>('SELECT data FROM settings WHERE key=?',settingsKey);if(!row)return undefined;
  try{const saved=JSON.parse(row.data) as {inquiryId:string;at:string};if(Date.now()-Date.parse(saved.at)<INTAKE_KEY_LIFE_MS)return await inquiry(saved.inquiryId);}catch{/* expired, unreadable or the inquiry is gone: treat as new */}
  return undefined;
}
const manualFieldsSchema=z.object({
  fields:z.record(z.string(),z.string().max(1000).transform(value=>value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u0085]/g,'').replace(/[\r\n\t\u2028\u2029]+/g,' '))).superRefine((values,ctx)=>{
    const unknown=Object.keys(values).filter(key=>!MANUAL_FIELD_KEYS.includes(key));if(unknown.length)ctx.addIssue({code:'custom',message:'Unknown fields: '+unknown.join(', ')});
    if(values.sector&&!['Private','DepEd','Government'].includes(values.sector))ctx.addIssue({code:'custom',message:'Sector must be Private, DepEd or Government.'});
    if(!values.company?.trim())ctx.addIssue({code:'custom',message:'Enter the account name.'});
  }),
  ownerId:z.string().max(100).optional(),
  idempotencyKey:z.string().uuid(),
  /** Division Head / SOA only (Submit inquiry): an optional preferred template and the required character reference. */
  preferredTemplateId:z.string().max(100).optional(),
  referenceName:z.string().max(2000).optional(),
  referencePhone:z.string().max(2000).optional(),
}).strict();
const REFERENCE_PHONE_MESSAGE="Enter the reference's Philippine mobile number.";
/** Owner Submit inquiry: the agent who found the client is required with a real name (PO 2026-12-11, 2026-12-13). */
export const AGENT_NAME_MESSAGE='Enter the name of the agent who found this client.';
/** Exact case-insensitive "N/A" (trimmed) means "answered: nothing to fill" on owner Submit inquiry (PO 2026-12-13). */
const isNaValue=(value:string)=>/^n\/a$/i.test(value.trim());
type OwnerFieldKind='company'|'sector'|'branch'|'date'|'agentName'|'payment'|'email'|'tel'|'numeric'|'text';
const OWNER_FORM_FIELDS:readonly {key:string;label:string;kind:OwnerFieldKind}[]=[
  {key:'company',label:'Account name',kind:'company'},{key:'sector',label:'Sector',kind:'sector'},
  {key:'industry',label:'Nature of business',kind:'text'},{key:'branch',label:'Branch',kind:'branch'},
  {key:'address',label:'Address',kind:'text'},{key:'requestDate',label:'Request date',kind:'date'},
  {key:'agentName',label:'Agent name',kind:'agentName'},{key:'agentPhone',label:'Agent mobile',kind:'tel'},
  {key:'contactName',label:'Client contact',kind:'text'},{key:'contactEmail',label:'Client email',kind:'email'},
  {key:'contactPhone',label:'Client mobile',kind:'tel'},{key:'contactPosition',label:'Client position',kind:'text'},
  {key:'addressee',label:'Proposal addressee',kind:'text'},{key:'addresseePosition',label:'Addressee position',kind:'text'},
  {key:'requestedPlan',label:'Requested plan',kind:'text'},{key:'existingProvider',label:'Existing provider',kind:'text'},
  {key:'payment',label:'Payment schedule',kind:'payment'},{key:'employees',label:'Regular employees',kind:'numeric'},
  {key:'dependents',label:'Dependents',kind:'numeric'},{key:'employeeAges',label:'Employee age range',kind:'text'},
  {key:'dependentAges',label:'Dependent age range',kind:'text'},{key:'hospitals',label:'Preferred hospitals / clinics',kind:'text'},
  {key:'dental',label:'Preferred dental clinics',kind:'text'},
];
/** Validates every field on the Division Head / SOA Submit inquiry form, replacing exact "N/A" with "" and listing those keys in notApplicable. */
function validateOwnerFields(cells:Record<string,string>):{cleaned:Record<string,string>;notApplicable:string[]}{
  const cleaned:Record<string,string>={},notApplicable:string[]=[];
  for(const spec of OWNER_FORM_FIELDS){
    const raw=(cells[spec.key]||'').trim();
    if(spec.kind==='company'){if(!raw||isNaValue(raw))throw new AppError('Enter the account name.',400);cleaned.company=raw;continue;}
    if(spec.kind==='sector'){if(!raw||!['Private','DepEd','Government'].includes(raw))throw new AppError('Choose Sector (Private, DepEd or Government).',400);cleaned.sector=raw;continue;}
    if(spec.kind==='branch'){if(!raw||isNaValue(raw))throw new AppError('Fill in Branch.',400);cleaned.branch=raw;continue;}
    if(spec.kind==='date'){if(!raw||isNaValue(raw)||!/^\d{4}-\d{2}-\d{2}$/.test(raw))throw new AppError('Enter a valid Request date.',400);cleaned.requestDate=raw;continue;}
    if(spec.kind==='agentName'){if(!raw||isNaValue(raw))throw new AppError(AGENT_NAME_MESSAGE,400);cleaned.agentName=raw;continue;}
    if(spec.kind==='payment'){
      if(!raw)throw new AppError('Choose a Payment schedule, or choose N/A if there is none.',400);
      if(isNaValue(raw)){cleaned.payment='';notApplicable.push('payment');continue;}
      if(!['Annual','Semiannual'].includes(raw))throw new AppError('Payment schedule must be Annual, Semiannual or N/A.',400);
      cleaned.payment=raw;continue;
    }
    if(!raw)throw new AppError(`Fill in ${spec.label}, or type N/A if there is none.`,400);
    if(isNaValue(raw)){cleaned[spec.key]='';notApplicable.push(spec.key);continue;}
    if(spec.kind==='email'&&!isStrictEmail(raw))throw new AppError(`Enter a full ${spec.label}, or type N/A if there is none.`,400);
    if(spec.kind==='tel'&&!philippinePhone(raw).valid)throw new AppError(`Check the Philippine mobile number for ${spec.label}, or type N/A if there is none.`,400);
    if(spec.kind==='numeric'&&!/^\d{1,6}$/.test(raw))throw new AppError(`Use digits only for ${spec.label}, or type N/A if there is none.`,400);
    cleaned[spec.key]=raw;
  }
  return {cleaned,notApplicable};
}
/**
 * Manual entry (item 7): typed fields become a real franchise-form workbook (sampleForm) that goes through the UNCHANGED intake(), so parsing,
 * duplicate checks, division fill, the owner daily cap and notifications are identical to an imported form. The reply address is fields.agentEmail
 * (owner-scoped users: their own account email, as intake forces).
 */
/** `fromEmail`: the details were typed from an agent email on Requests (inbound.createFromInbound); the inquiry records
 *  it came by email and from which address. */
export async function intakeFields(user:Staff,input:unknown,fromEmail?:{fromAddress:string}){
  const scoped=isOwnerScoped(user);
  if(!scoped&&!staffImportOn())throw new AppError(STAFF_IMPORT_OFF,403);
  const body=manualFieldsSchema.parse(input);
  const {agentEmail,...cells}=body.fields;
  if(!scoped&&!canImportInquiry(user))throw new AppError('Use an employee account to import an inquiry.',403);
  const extras={referenceName:body.referenceName,referencePhone:body.referencePhone,preferredTemplateId:body.preferredTemplateId};
  if(!scoped&&!isSafeEmail((agentEmail||'').trim()))throw new AppError(proposalEmailOn()?'Enter a valid agent email: replies go to this address.':'Enter a valid agent email address.',400);
  const {cleaned,notApplicable}=scoped?validateOwnerFields(cells):{cleaned:cells,notApplicable:[]};
  const company=cleaned.company.trim().replace(/[\\/:*?"<>|\r\n]+/g,' ').slice(0,80).replace(/[\s.]+$/,'').trim()||'Account';
  const bytes=await sampleForm({...cleaned,sector:cleaned.sector||'Private'});
  const file=new File([new Uint8Array(bytes)],'Manual entry – '+company+'.xlsx',{type:MIME.xlsx});
  return await intake(user,file,(agentEmail||'').trim(),{ownerId:body.ownerId,origin:fromEmail?'email':'manual',extras,...(notApplicable.length?{notApplicable}:{}),...(fromEmail?{fromAddress:fromEmail.fromAddress}:{}),idempotencyKey:'intake_key:'+user.id+':'+body.idempotencyKey});
}

/**
 * A Division Head / SOA's own submission (PO, 2026-11-19). An SOA's inquiry takes the branch (and division) of their account, whatever was typed;
 * without a listed branch on the account the typed text stays (today's behaviour). A Division Head picks one of their division's branches: anything
 * else is refused while the division lists branches. The typed text is always kept in source.fields.
 */
export function ownBranch(record:InquiryRecord,user:Staff,table:DivisionTable){
  if(!user.division)return;
  if(user.role==='SOA'){
    const branch=listedBranch(table,user.division,user.branch);
    if(branch)record.fields={...record.fields,division:user.division,branch};
    return;
  }
  if(user.role!=='DivisionHead'||!divisionBranches(table,user.division).length)return;
  const branch=listedBranch(table,user.division,record.fields.branch);
  if(!branch)throw new AppError('Choose one of the branches of '+user.division+'.',400);
  record.fields={...record.fields,division:user.division,branch};
}
/** Sets fields.division (and the canonical branch name) from the form's branch when the table settles it. */
export function fillDivisionFromBranch(record:InquiryRecord,table:DivisionTable){
  if(record.fields.division?.trim()&&record.fields.division!=='Unconfirmed')return;
  const place=classifyBranch(record.fields.branch||'',table);
  if(place.division===UNASSIGNED)return;
  const exact=!!place.branch&&!place.labelMismatch&&!place.unknownPlaces?.length;
  record.fields={...record.fields,division:place.division,...(exact?{branch:place.branch!}:{})};
}
// One atomic statement on both databases: the row lock makes concurrent imports take distinct numbers and a rollback gives the number back.
/** The year in an inquiry number is the Manila year (the server clock is UTC, so 1 January before 8 a.m. would otherwise get last year). */
export const manilaYear=(at=new Date())=>Number(new Intl.DateTimeFormat('en-US',{timeZone:'Asia/Manila',year:'numeric'}).format(at));
export async function nextInquiryNumber() { const row=await db.get<{n:number}>("UPDATE counters SET n=n+1 WHERE name='inquiry' RETURNING n");if(!row)throw new Error('The inquiry counter is missing.');return Number(row.n); }
export async function alternatives(record:InquiryRecord) { return suggestTemplates(record.fields,await catalog()).map(option=>option.template); }
