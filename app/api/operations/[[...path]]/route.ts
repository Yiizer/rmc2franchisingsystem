import {clientDirectory,directoryClient,directoryRecord,editDirectoryRecord} from '@/lib/operations/directory-clients';
import { directory, historicalDetail, historicalMatches, reviewHistorical, withHistoricalHold } from '@/lib/operations/historical';
import { authenticate, createAccount, resetPassword, unlockAccount, updateAccount, updateOwnAccount } from '@/lib/operations/accounts';
import { completePasswordReset, requestPasswordReset } from '@/lib/operations/password-reset';
import { assertItAdminRoute, assertOwnerScopedRoute } from '@/lib/operations/scope-guard';
import { canManageTemplates, canSeeItConsole, isOwnerScoped } from '@/lib/operations/permissions';
import { claimReminderSlot, runClaimedReminders, staffProtectionReminders, listOwnerClients, ownerBootstrap, ownerClient, ownerIntakeResult, ownerMoaFile, ownerProposalFile, ownerReportFile, ownerTemplates, ownerMoaTemplates, setOwnerArchive } from '@/lib/operations/owner-view';
import { setInquiryOwner } from '@/lib/operations/owners';
import { getOrganizationList } from '@/lib/operations/organization-list';
import { answerDetails } from '@/lib/operations/owner-details';
import { requestRevision, closeRevisionWithoutChanges } from '@/lib/operations/revision-requests';
import { requestMoa, cancelMoaRequest, requestMoaRevision } from '@/lib/operations/moa-requests';
import { attachMoa, closeMoaRequest, closeMoaRevision, decideMoa, generateMoa, moaWordFile, removeMoaAttachment, saveMoa, selfReleaseMoa, submitMoa } from '@/lib/operations/moa-staff';
import { excludeOrganization, linkOrganization, organizationSuggestions, readOrganizations, saveOrganizations, unlinkOrganization } from '@/lib/operations/organization-store';
import { declineInquiry, transferWithBor, decideAgentTransfer, requestExpiredTransfer, requestBorFromOwner, quickBorFromOwner } from '@/lib/operations/registration-actions';
import { beginSupervisorEdit, cancelSupervisorEdit } from '@/lib/operations/supervisor-edit';
import { stageTemplate, publishTemplate, setTemplateActive, templateStage } from '@/lib/operations/template-admin';
import { monitoring } from '@/lib/operations/monitoring';

import { deleteUnusedFiles, scanFiles, sweepStatus } from '@/lib/operations/file-sweep';
import { proposalEmployee, proposalStats } from '@/lib/operations/proposal-stats';
import { createSoa, deactivateSoa, listTeam, resetSoaPassword, setSoaBranch } from '@/lib/operations/division-team';
import { getEmailTemplates, saveEmailTemplates } from '@/lib/operations/email-templates';
import { claimHealthSample, runHealthSample } from '@/lib/operations/health-log';
import { itActivity, itBootstrap, itEmails, itInbox, itOverview, itSearch, itSessions, itSignins } from '@/lib/operations/it-console';
import { checkInbox, claimInboxCheck, runClaimedInboxCheck, cronAllowed, createFromInbound, dismissInbound, importInbound, inboundAttachment, listInbound } from '@/lib/operations/inbound';
import { chosen } from '@/lib/operations/service';
import { ATTACH_COPY, NO_CUSTOMIZE, attachProposal, readAttachForm, removeAttachment } from '@/lib/operations/attached-proposal';
import { sameProposalEdits } from '@/lib/operations/proposal-state';
import { NextRequest, NextResponse, after } from 'next/server';
import { clientStates } from '@/lib/operations/client-rules';
import { addProgressReport, decideProgressReport, reviewClientRegistration } from '@/lib/operations/client-service';
import { privateFile, logFileAccess } from '@/lib/operations/file-privacy';
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { z, ZodError } from 'zod';
import { AppError, allUsers, catalog, moaCatalog, databaseLabel, db, ensureReady, inquiries, inquiry, tokenHash, transaction } from '@/lib/operations/database';
import { forUpdate, jsonAppend, jsonArrayHas } from '@/lib/operations/sql-dialect';
import { templateBytes } from '@/lib/operations/template-source';
import { isAppError } from '@/lib/operations/errors';
import { isStorageError } from '@/lib/operations/file-store';
import { customDocument, customEditsSchema } from '@/lib/operations/custom-documents';
import { confirmNotSent, confirmSent, customize, decide, generate, intake, intakeFields, recoverStuckMail, releaseStuck, requestDetails, retry, saveDraft, selfRelease, submit } from '@/lib/operations/service';
import { inboxImportOn, mailStatus } from '@/lib/operations/mail-config';
import { organizationsPageOn } from '@/lib/operations/organizations-page';
import { STAFF_IMPORT_OFF, staffImportOn } from '@/lib/operations/staff-import';
import { sampleForm } from '@/lib/operations/forms';
import { previewWorkbook } from '@/lib/operations/form-preview';
import { fillDocx } from '@/lib/operations/documents';
import { conversionName, pdfFromDocx } from '@/lib/operations/document-renderer';
import { activeInquiryActivity, updateInquiryActivity } from '@/lib/operations/activity';
import { LABELS, isSampleForm } from '@/lib/operations/types';
import { packageRenderers } from '@/lib/operations/package-rendering';
import { inquiryDetails, workspaceView } from '@/lib/operations/workspace-query';
import path from 'node:path';
import type { Notice, Staff } from '@/lib/operations/types';
import { readDivisionTable, saveDivisionTable } from '@/lib/operations/division-store';
import { listProblemReports, recordServerError, submitProblemReport, updateProblemReport } from '@/lib/operations/problem-reports';
import { bytesOrLink, openPrivateFile, resolveUploads, startUpload, sweepTransfers } from '@/lib/operations/large-files';
import { pushSettings, queuePushForNotice, sendTestPush, removePushSubscription, savePushSubscription, sendPush, setPushMuted } from '@/lib/operations/push';
import { setNoticeHook } from '@/lib/operations/database';
import { setInboxHook } from '@/lib/operations/inbound';
import { canReviewInbound, canRunInboxCheck } from '@/lib/operations/permissions';
// Phone notifications: every saved in-app notice, and emails waiting on Requests, also go to subscribed phones.
setNoticeHook(queuePushForNotice);
setInboxHook(async waiting=>{const people=(await allUsers()).filter(person=>person.active&&canReviewInbound(person)).map(person=>person.id);await sendPush(people,{title:'New email on Requests',body:waiting+' email'+(waiting===1?'':'s')+' waiting',url:'/#requests',type:'inquiry'});});
export const runtime='nodejs';
export const dynamic='force-dynamic';
type Context={params:Promise<{path?:string[]}>};
async function staff(request:NextRequest):Promise<Staff> {
  const token=request.cookies.get('rmc2_session')?.value;if(!token)throw new AppError('Sign in to your workspace.',401);
  const session=await db.get('SELECT user_id,expires FROM sessions WHERE token=?',tokenHash(token)) as {user_id:string;expires:string}|undefined;
  if(!session||Date.parse(session.expires)<Date.now())throw new AppError('Your session expired. Sign in again.',401);
  const user=(await allUsers()).find(u=>u.id===session.user_id&&u.active);if(!user)throw new AppError('This staff account is inactive.',401);return user;
}
function response(data:unknown,status=200){return NextResponse.json(data,{status,headers:{'Cache-Control':'no-store'}});}
/** A body that is not JSON is the caller's mistake (400), not a server failure: no log entry, no alert. */
const json=(request:NextRequest):Promise<unknown>=>request.json().catch(()=>{throw new AppError('The request could not be read.',400);});
/** An empty body counts as {} (a cancel button posts nothing). */
const optionalJson=async(request:NextRequest):Promise<unknown>=>{const text=await request.text();if(!text.trim())return {};try{return JSON.parse(text);}catch{throw new AppError('The request could not be read.',400);}};
/** Which request failed, for the App errors log and the IT Admin's alert (filled in as the handler learns it). */
type Failing={method:'GET'|'POST';route:string[];user?:Staff};
/** 5xx responses are logged on Problem Reports (source "server") after the response is sent; the first of each kind alerts the IT Admin. */
function logServerFailure(error:unknown,status:number,ctx:Failing){if(status<500)return;const run=()=>recordServerError({...ctx,status,error});try{after(run);}catch{void run();}}
function errorResponse(error:unknown,ctx:Failing){if(error instanceof ZodError)return response({error:error.issues.map(i=>i.path.join('.')+': '+i.message).join('; ')},400);if(isStorageError(error)){logServerFailure(error,error.status,ctx);return response({error:error.message},error.status);}if(isAppError(error)){if(error.status>=500){logServerFailure(error,error.status,ctx);console.error('Operations service error',(error as {name?:string;code?:string})?.name||'Error',(error as {code?:string})?.code||'');return response({error:'We could not complete this request. Please try again. If it continues, contact your administrator.'},error.status);}return response({error:error.message},error.status);}logServerFailure(error,500,ctx);console.error('Operations error',(error as {name?:string;code?:string})?.name||'Error',(error as {code?:string})?.code||'') /* name and code only: library errors can carry user text (security review 2026-11-13) */;return response({error:'We could not complete this request. Please try again. If it continues, contact your administrator.'},500);}
/** Large files (phase 5): a 60-second signed storage link instead of the function body. The link is never cached or sent on as a referrer. */
function signedRedirect(url:string){return new NextResponse(null,{status:302,headers:{Location:url,'Cache-Control':'no-store','Referrer-Policy':'no-referrer'}});}
/** A private file after the route's permission check: bytes when small (or on this computer), a signed link when large. Logs the access either way. */
async function storedFile(user:Staff,inquiryId:string,kind:string,key:string,mime:string,name:string,attachment=true){const file=await openPrivateFile(user,inquiryId,kind,key,name,attachment);return 'url' in file?signedRedirect(file.url):fileResponse(file.bytes,mime,name,attachment);}
async function linkedBytes(bytes:Buffer,mime:string,name:string,attachment=true){const file=await bytesOrLink(bytes,mime,name,attachment);return 'url' in file?signedRedirect(file.url):fileResponse(file.bytes,mime,name,attachment);}
function fileResponse(bytes:Buffer,mime:string,name:string,attachment=true) {return new NextResponse(new Uint8Array(bytes),{headers:{'Content-Type':mime,'Content-Disposition':`${attachment?'attachment':'inline'}; filename="${name.replace(/[^a-zA-Z0-9_. -]/g,'_')}"`,'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','Cross-Origin-Resource-Policy':'same-origin'}});}
/** Division Head / SOA reads. The route was already checked against the whitelist; returns undefined for the two static routes the normal handler serves. */
async function ownerGet(request:NextRequest,route:string[],user:Staff):Promise<NextResponse|undefined>{
  if(route[0]==='bootstrap')return response(await ownerBootstrap(user));
  if(user.mustChangePassword)throw new AppError('Set your own password in Settings to activate your account.',403);
  if(route[0]==='my-templates'&&route.length===1)return response({templates:await ownerTemplates()});
  if(route[0]==='my-moa-templates'&&route.length===1)return response({templates:await ownerMoaTemplates()});
  if(route[0]!=='my-clients')return undefined;
  if(route.length===1)return response({clients:await listOwnerClients(user)});
  if(route.length===2)return response({client:await ownerClient(user,route[1])});
  if(route[2]==='proposal'){const file=await ownerProposalFile(user,route[1]);return await storedFile(user,route[1],'owner-proposal',file.storage,'application/pdf',file.name,request.nextUrl.searchParams.get('download')==='1');}
  if(route[2]==='moa'){const file=await ownerMoaFile(user,route[1]);return await storedFile(user,route[1],'owner-moa',file.storage,'application/pdf',file.name,request.nextUrl.searchParams.get('download')==='1');}
  const file=await ownerReportFile(user,route[1],route[3]);return await storedFile(user,route[1],'owner-progress-report',file.attachment.storage,file.attachment.mime,file.attachment.filename);
}
export async function GET(request:NextRequest,context:Context){const ctx:Failing={method:'GET',route:[]};try{
  await ensureReady();
  const route=(await context.params).path||[];ctx.route=route;
  if(route[0]==='login-options')return response({users:[]});
  if(route[0]==='inbound'&&route[1]==='cron'){if(!cronAllowed(request.headers.get('authorization')))throw new AppError('Not allowed.',401);await runHealthSample();const reminders=await staffProtectionReminders().catch(()=>-1);
    // Reading new inquiries from the inbox is off unless RMC2_INBOX_IMPORT=on; the health sample and the protection reminders still run.
    if(!inboxImportOn())return response({skipped:'off',reminders});
    const inbox=await checkInbox();return response({...inbox,reminders});}
  const user=await staff(request);ctx.user=user;
  // The IT Admin: whitelist first, before any lookup (session is on it, so it can still pick the console).
  assertItAdminRoute(user,'GET',route);
  // Which app this session needs (staff, Division Head / SOA, or the IT console). Reads nothing else, so it sits before the owner whitelist.
  if(route[0]==='session'&&route.length===1)return response({scoped:isOwnerScoped(user),console:canSeeItConsole(user)});
  // Division Heads / SOAs: whitelist first, before any lookup.
  if(isOwnerScoped(user)){assertOwnerScopedRoute(user,'GET',route);const scoped=await ownerGet(request,route,user);if(scoped)return scoped;}
  // A temporary-password session only needs its own Settings page; the workspace still loads, empty (the app reads the user from it).
  if(user.mustChangePassword&&route[0]==='inbound')throw new AppError('Set your own password in Settings to activate your account.',403);
  if(route[0]==='inbound'&&!route[1])return response(await listInbound(user));
  if(route[0]==='inbound'&&route[1]&&route[2]==='attachment'){const file=await inboundAttachment(user,route[1],Number(route[3]));return await linkedBytes(file.bytes,file.type,file.name);}
  // A temporary-password session gets an empty workspace (workspaceView) and starts no background work.
  if(route[0]==='workspace'){const checking=!user.mustChangePassword&&await claimInboxCheck();if(checking)after(runClaimedInboxCheck);if(await claimHealthSample())after(runHealthSample);if(!user.mustChangePassword){if(await claimReminderSlot())after(runClaimedReminders);after(sweepTransfers);}const view=await workspaceView(user,request.nextUrl.searchParams);return response(checking?{...view,inboxChecking:true}:view);}
  if(user.mustChangePassword){if(route[0]!=='bootstrap'&&!(route[0]==='it'&&route[1]==='bootstrap'&&route.length===2))throw new AppError('Set your own password in Settings to activate your account.',403);if(route[0]==='it'){if(!canSeeItConsole(user))throw new AppError('Only the IT Admin can use the IT console.',403);return response({user,users:[user],notices:[],mail:mailStatus()});}return response({user,users:[user],inquiries:[],clientStates:{},packageRenderers:{},activity:[],templates:[],notifications:[],integrations:{database:'',gmail:'',ai:'',documents:''},mail:mailStatus(),organizationsPage:organizationsPageOn()});}

  // IT console data (IT Admin only; each function answers 403 to anyone else). Opening the console also starts the 5-minute health sample, as the workspace does.
  if(route[0]==='it'&&route.length===2){
    const views:Record<string,()=>Promise<unknown>>={overview:()=>itOverview(user),emails:()=>itEmails(user),inbox:()=>itInbox(user),signins:()=>itSignins(user),sessions:()=>itSessions(user),activity:()=>itActivity(user),search:()=>itSearch(user,request.nextUrl.searchParams.get('q')||''),bootstrap:()=>itBootstrap(user)};
    const view=Object.hasOwn(views,route[1])?views[route[1]]:undefined;
    if(!view)throw new AppError('Not found',404);
    const data=await view();
    // Opening the console keeps the inbox checked and the health sampled, as the workspace does.
    const checking=await claimInboxCheck();if(checking)after(runClaimedInboxCheck);
    if(await claimHealthSample())after(runHealthSample);
    return response(data);
  }
  if(route[0]==='bootstrap'){await recoverStuckMail();const mail=mailStatus();const snap=await db.snapshot(async()=>{const notices=(await db.all('SELECT data FROM notifications') as {data:string}[]).map(r=>JSON.parse(r.data) as Notice).filter(n=>n.recipientIds.includes(user.id)).sort((a,b)=>b.at.localeCompare(a.at));return {notices,records:await inquiries(),users:await allUsers(),activity:await activeInquiryActivity(),templates:await catalog(),orgs:await getOrganizationList()};});const records=snap.records;return response({user,users:snap.users,inquiries:records,clientStates:clientStates(records,undefined,snap.orgs),packageRenderers:await packageRenderers(records),activity:snap.activity,templates:snap.templates.map(({file,text,...t})=>({...t,text,file:''})),notifications:snap.notices,integrations:{database:databaseLabel(),gmail:mail.mode==='local'?(mail.proposalEmail?'Local test mailbox · no real Gmail sends':'Local testing · password resets stay on this computer'):mail.label,documents:conversionName()},mail,organizationsPage:organizationsPageOn()});}
  if(route[0]==='divisions')return response(await readDivisionTable(user));
  if(organizationsPageOn()&&route[0]==='organizations'&&route.length===1)return response(await readOrganizations(user));
  if(organizationsPageOn()&&route[0]==='organization-suggestions'&&route.length===1)return response(await organizationSuggestions(user));
  if(route[0]==='problem-reports'&&route.length===1)return response(await listProblemReports(user));
  if(route[0]==='push'&&!route[1])return response(await pushSettings(user));
  if(route[0]==='directory')return response(route[1]==='client'&&route[2]?await directoryClient(route[2]):route[1]?{record:await directoryRecord(route[1])}:await clientDirectory(request.nextUrl.searchParams));
  if(route[0]==='inquiries'&&route[1]&&route[2]==='historical-matches')return response({matches:await historicalMatches(await inquiry(route[1]))});
  if(route[0]==='monitoring'&&route[1]==='proposals'&&route.length===2)return response(await proposalStats(user,request.nextUrl.searchParams));
  if(route[0]==='monitoring'&&route[1]==='proposals'&&route[2]==='employee'&&route.length===3)return response(await proposalEmployee(user,request.nextUrl.searchParams));
  // Templates page of a Division Head / SOA: reached only through ownerGet above (names and descriptions). Staff and the Admin never use it.
  // Keep this AFTER the ownerGet dispatch above: owners are answered there, so only non-owner roles can reach this 403.
  if(route[0]==='my-templates'||route[0]==='my-moa-templates')throw new AppError('Only a Division Head or SOA can use this page.',403);
  if(route[0]==='my-clients'&&route[2]==='moa'&&route.length===3)throw new AppError('Only the Division Head or SOA who owns this client can download this MOA.',403);
  if(route[0]==='moa-templates'&&route.length===1){if(isOwnerScoped(user))throw new AppError('Your account cannot use this part of the workspace.',403);return response({templates:(await moaCatalog()).filter(template=>template.active||canManageTemplates(user)).map(({id,name,family,variant,sector,sourceName,sourceId,sourceHash,placeholders,warnings,annualOnly,active,kind,proposalTemplateIds,description,updatedAt,updatedBy})=>({id,name,family,variant,sector,sourceName,sourceId,sourceHash,placeholders,warnings,annualOnly,active,kind,proposalTemplateIds,description,updatedAt,updatedBy}))});}
  if(route[0]==='my-team'&&route.length===1)return response(await listTeam(user)); // Division Head only; an SOA passes the whitelist and gets 403 here
  if(route[0]==='email-templates'&&route.length===1)return response(await getEmailTemplates(user));
  if(route[0]==='stored-files'&&route.length===1)return response(await sweepStatus(user));

  if(route[0]==='monitoring')return response(await monitoring(user));
  if(route[0]==='inquiries'&&route[1]&&route[2]==='moa'&&route[3]==='word'&&route.length===4){
    if(isOwnerScoped(user))throw new AppError('Your account cannot use this part of the workspace.',403);
    const file=await moaWordFile(route[1],user);
    await logFileAccess(user,route[1],'moa-word');
    return await linkedBytes(file.bytes,'application/vnd.openxmlformats-officedocument.wordprocessingml.document',file.filename);
  }
  if(route[0]==='inquiries'&&route[1]&&route[2]==='moa'&&route[3]==='file'&&route.length===4){
    if(isOwnerScoped(user))throw new AppError('Your account cannot use this part of the workspace.',403);
    const kind=request.nextUrl.searchParams.get('kind')||'';
    if(!['pdf','docx'].includes(kind))throw new AppError('Choose a PDF or Word file.',400);
    const versionParam=request.nextUrl.searchParams.get('version');
    let version=0;
    if(versionParam!==null&&versionParam!==''){
      if(!/^[1-9]\d*$/.test(versionParam)||!Number.isSafeInteger(Number(versionParam)))throw new AppError('Enter a valid MOA version.',400);
      version=Number(versionParam);
    }
    const record=await inquiry(route[1]);
    const snapshot=version?record.moa?.submissions.find(s=>s.version===version):undefined;
    const generated=version?snapshot?.generated:record.moa?.generated;
    if(!generated)throw new AppError(version?'MOA version not found.':'Generate or attach an MOA first.',404);
    if(kind==='docx'&&!generated.docx)throw new AppError('An attached MOA has no Word file. Open the PDF.',404);
    const packageId=request.nextUrl.searchParams.get('package');
    if(packageId&&packageId!==generated.id)throw new AppError('The prepared file changed. Reload the latest MOA.',409);
    const name=kind==='pdf'&&snapshot?.delivery?.filename?snapshot.delivery.filename:generated.filename+'.'+kind;
    const asAttachment=kind!=='pdf'||request.nextUrl.searchParams.get('download')==='1';
    return await storedFile(user,record.id,'moa-'+kind,kind==='pdf'?generated.pdf:generated.docx,kind==='pdf'?'application/pdf':'application/vnd.openxmlformats-officedocument.wordprocessingml.document',name,asAttachment);
  }
  if(route[0]==='inquiries'&&route.length===2)return response(await inquiryDetails(route[1]));
  if(route[0]==='template-stage'&&route[1]){const staged=await templateStage(user,route[1]);return await storedFile(user,'template:'+staged.template.id,'template-preview',staged.pdf,'application/pdf','template-preview.pdf',false);}
  if(route[0]==='template-history'){if(!canManageTemplates(user))throw new AppError('Only the Head can manage proposal templates.',403);return response({versions:(await db.all("SELECT id,data,state,actor_id,at FROM template_versions WHERE state<>'staged' ORDER BY at DESC") as {id:string;data:string;state:string;actor_id:string;at:string}[]).map(row=>{const t=JSON.parse(row.data).template;return {id:row.id,templateId:t.id,name:t.name,hash:t.sourceHash,state:row.state,by:row.actor_id,at:row.at};})});}
  if(route[0]==='pdf-worker')return new NextResponse(readFileSync(path.join(process.cwd(),'node_modules/pdfjs-dist/build/pdf.worker.min.mjs')),{headers:{'Content-Type':'text/javascript','Cache-Control':'private, max-age=3600','X-Content-Type-Options':'nosniff'}});
  if(route[0]==='sample-form')return fileResponse(await sampleForm(),'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','RMC2-sample-franchise-form.xlsx');
  if(route[0]==='form-preview'&&route[1]){const record=await inquiry(route[1]);if(!record.source.storage&&!isSampleForm(record.source))throw new AppError('This inquiry has no submitted Excel attachment.',404);try{return response(await previewWorkbook(record.source.storage?await privateFile(user,record.id,'form-preview',record.source.storage):await sampleForm(record.source.fields)));}catch(error){if(isStorageError(error)&&(error.code==='not_found'||error.code==='unavailable'))throw error;throw new AppError(error instanceof Error&&/^(The attachment|Too many sheets|A populated sheet|The sheet layout)/.test(error.message)?error.message:'The attachment could not be previewed. Download the original Excel file.');}}
  if(route[0]==='source'&&route[1]){const template=(await catalog()).find(t=>t.id===route[1])||(await moaCatalog()).find(t=>t.id===route[1]);if(!template)throw new AppError('Template not found',404);await logFileAccess(user,'template:'+template.id,'source');return fileResponse(await templateBytes(template),'application/vnd.openxmlformats-officedocument.wordprocessingml.document',template.sourceName);}
  if(route[0]==='file'&&route[1]){const record=await inquiry(route[1]),kind=route[2],version=Number(request.nextUrl.searchParams.get('version')),snapshot=version?record.submissions.find(s=>s.version===version):undefined,generated=version?snapshot?.generated:record.generated;
    if(kind==='source'){if(!record.source.storage&&isSampleForm(record.source))return fileResponse(await sampleForm(record.source.fields),'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','Sample-franchise-form.xlsx');if(!record.source.storage)throw new AppError('This starting example has no submitted attachment. Import an agent’s PDF or Excel form to test intake.',404);const pdf=record.source.format==='pdf'||record.source.filename.toLowerCase().endsWith('.pdf');return await storedFile(user,record.id,'source',record.source.storage,pdf?'application/pdf':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',record.source.filename,!pdf||request.nextUrl.searchParams.get('download')==='1');}
    if(kind==='pending-bor'){const attachment=record.agentTransferRequest?.attachment;if(!attachment)throw new AppError('BOR request not found.',404);return await storedFile(user,record.id,'bor',attachment.storage,attachment.mime,attachment.filename);}
    if(kind==='bor'){if(!record.bor)throw new AppError('BOR not found.',404);return await storedFile(user,record.id,'bor',record.bor.attachment.storage,record.bor.attachment.mime,record.bor.attachment.filename);}
    if(kind==='progress'){const report=record.progressReports?.find(item=>item.id===request.nextUrl.searchParams.get('report'));if(!report?.attachment)throw new AppError('Progress-report attachment not found.',404);return await storedFile(user,record.id,'progress-report',report.attachment.storage,report.attachment.mime,report.attachment.filename,request.nextUrl.searchParams.get('inline')!=='1');} // inline=1: previewed in the report review panel (PDF / PNG / JPEG only, checked at upload)
    if(kind==='eml'&&request.nextUrl.searchParams.get('dryRun')==='1'){if(!record.mailDryRun?.file)throw new AppError('No email file for this dry run.',404);return await storedFile(user,record.id,'email',record.mailDryRun.file,'message/rfc822',record.id+'-dry-run.eml');}
    if(kind==='eml'){const submission=snapshot||record.submissions.at(-1);if(!submission?.delivery)throw new AppError('No delivered email exists for this version.',404);if(!submission.delivery.file)throw new AppError('No email file for this delivery.',404);return await storedFile(user,record.id,'email',submission.delivery.file,'message/rfc822',record.id+'-v'+submission.version+'.eml');}
    if(kind==='details'){const index=Number(request.nextUrl.searchParams.get('index'));const item=record.detailRequests[index];if(!item)throw new AppError('Details request not found',404);if(!item.file)throw new AppError('No email file for this delivery.',404);return await storedFile(user,record.id,'details-email',item.file,'message/rfc822',record.id+'-details.eml');}
    if(kind==='master'){if(!generated?.sourceDocx)throw new AppError('An archived master is not available for this earlier package.',404);return await storedFile(user,record.id,'master',generated.sourceDocx,'application/vnd.openxmlformats-officedocument.wordprocessingml.document',generated.sourceName||'original-proposal-master.docx');}
    if(!generated||!['pdf','docx'].includes(kind))throw new AppError('Generate a proposal first.',404);
    if(kind==='docx'&&!generated.docx)throw new AppError('An attached proposal has no Word file. Open the PDF.',404);
    const packageId=request.nextUrl.searchParams.get('package');if(packageId&&packageId!==generated.id)throw new AppError('The prepared file changed. Reload the latest proposal.',409);
    return await storedFile(user,record.id,kind,kind==='pdf'?generated.pdf:generated.docx,kind==='pdf'?'application/pdf':'application/vnd.openxmlformats-officedocument.wordprocessingml.document',generated.filename+'.'+kind,kind!=='pdf');}
  throw new AppError('Route not found',404);
}catch(error){return errorResponse(error,ctx);}}
export async function POST(request:NextRequest,context:Context){const ctx:Failing={method:'POST',route:[]};try{
  await ensureReady();
  const forwardedProto=(request.headers.get('x-forwarded-proto')||'').split(',')[0].trim().toLowerCase();
  const reqProtocol=forwardedProto==='https'||request.nextUrl.protocol==='https:'?'https:':'http:';
  const origin=request.headers.get('origin');
  if(origin){let from:URL;try{from=new URL(origin);}catch{throw new AppError('The request could not be read.',400);}const host=new URL(reqProtocol+'//'+(request.headers.get('host')||request.nextUrl.host));const loopback=['localhost','127.0.0.1','[::1]'];const sameHost=from.host===host.host||(loopback.includes(from.hostname)&&loopback.includes(host.hostname)&&from.port===host.port);if(!sameHost||from.protocol!==host.protocol)throw new AppError('Use the application on the same origin.',403);}
  const route=(await context.params).path||[];ctx.route=route;
  // Forgot password by email: no session needed. The answer to a request is the same for every address (see lib/operations/password-reset.ts).
  if(route[0]==='password-reset'&&route.length===2&&['request','complete'].includes(route[1])){
    const ip=(request.headers.get('x-forwarded-for')||'').split(',')[0].trim();
    if(route[1]==='request')return response(await requestPasswordReset(await json(request),ip,run=>{try{after(run);}catch{void run();}}));
    return response(await completePasswordReset(await json(request),ip));
  }
  if(route[0]==='login'&&route.length===1){const user=await authenticate(await json(request),(request.headers.get('x-forwarded-for')||'').split(',')[0].trim()),token=randomBytes(32).toString('hex');await db.run('INSERT INTO sessions (token,user_id,expires) VALUES (?,?,?)',tokenHash(token),user.id,new Date(Date.now()+12*3600000).toISOString());const result=response({user});result.cookies.set('rmc2_session',token,{httpOnly:true,sameSite:'strict',secure:reqProtocol==='https:',path:'/',maxAge:12*3600});return result;}
  const user=await staff(request);ctx.user=user;
  assertItAdminRoute(user,'POST',route);
  if(user.mustChangePassword&&!['account-settings','logout'].includes(route[0]))throw new AppError('Change your temporary password in Settings before continuing.',403);
  // Division Heads / SOAs: whitelist first, before any lookup or write.
  if(isOwnerScoped(user)){
    assertOwnerScopedRoute(user,'POST',route);
    if(route[0]==='owner-details'&&route.length===1){const saved=await answerDetails(user,await json(request));return response({client:await ownerClient(user,saved.id)});}
    if(route[0]==='my-clients'&&route[2]==='revision-request')return response({client:await requestRevision(route[1],user,await json(request))},201);
    if(route[0]==='my-clients'&&route[2]==='moa-request'&&route.length===3)return response({client:await requestMoa(route[1],user,await json(request))},201);
    if(route[0]==='my-clients'&&route[2]==='moa-cancel'&&route.length===3)return response({client:await cancelMoaRequest(route[1],user,await optionalJson(request))});
    if(route[0]==='my-clients'&&route[2]==='moa-revision'&&route.length===3)return response({client:await requestMoaRevision(route[1],user,await json(request))},201);
    if(route[0]==='my-clients'&&route[1]==='bor-quick'&&route.length===2){const res=await quickBorFromOwner(user,await resolveUploads(user,await request.formData()));return response(res.matched?{matched:true,client:await ownerClient(user,res.inquiryId)}:{matched:false,message:res.message},res.matched?201:200);}
    if(route[0]==='my-clients'&&route[2]==='bor'&&route.length===3){await requestBorFromOwner(route[1],user,await resolveUploads(user,await request.formData()));return response({client:await ownerClient(user,route[1])},201);}
    if(route[0]==='my-clients'&&(route[2]==='archive'||route[2]==='unarchive')&&route.length===3)return response({client:await setOwnerArchive(route[1],user,route[2]==='archive')});
    if(route[0]==='my-clients'){const form=await resolveUploads(user,await request.formData()),file=form.get('file');const text=(name:string)=>{const value=form.get(name);return typeof value==='string'&&value.trim()?value:undefined;};await addProgressReport(route[1],user,{requestId:text('requestId'),sentAt:text('sentAt'),summary:form.get('summary'),reference:form.get('reference')},file instanceof File?file:undefined);return response({client:await ownerClient(user,route[1])},201);}
  }
  // Revision requests are for the owning Division Head / SOA only; staff roles are refused here.
  if(route[0]==='my-clients'&&route[1]==='bor-quick'&&route.length===2)throw new AppError('Only a Division Head or SOA can send a BOR transfer.',403);
  if(route[0]==='my-clients'&&(route[2]==='archive'||route[2]==='unarchive')&&route.length===3)throw new AppError('Only the Division Head or SOA who owns this client can archive it.',403);
  if(route[0]==='my-clients'&&route[2]==='revision-request'&&route.length===3)throw new AppError('Only the Division Head or SOA who owns this client can request a revision.',403);
  if(route[0]==='my-clients'&&(route[2]==='moa-request'||route[2]==='moa-cancel')&&route.length===3)throw new AppError('Only the Division Head or SOA who owns this client can request or cancel an MOA.',403);
  if(route[0]==='my-clients'&&route[2]==='moa-revision'&&route.length===3)throw new AppError('Only the Division Head or SOA who owns this client can request an MOA revision.',403);
  if(route[0]==='uploads'&&route[1]==='start'&&route.length===2)return response(await startUpload(user,await json(request)));
  if(route[0]==='inbound'&&route[1]==='check'){if(!canRunInboxCheck(user))throw new AppError('Your role cannot review incoming email.',403);return response(await checkInbox());}
  if(route[0]==='inbound'&&route[1]&&route[2]==='import'){if(!staffImportOn())throw new AppError(STAFF_IMPORT_OFF,403);const body=z.object({index:z.number().int().min(0).max(50)}).parse(await json(request));return response({inquiry:await importInbound(user,route[1],body.index)},201);}
  if(route[0]==='inbound'&&route[1]&&route[2]==='create'&&route.length===3){if(!staffImportOn())throw new AppError(STAFF_IMPORT_OFF,403);return response({inquiry:await createFromInbound(user,route[1],await json(request))},201);}
  if(route[0]==='inbound'&&route[1]&&route[2]==='dismiss'){await dismissInbound(user,route[1]);return response({ok:true});}
  if(route[0]==='account-settings'){const updated=await updateOwnAccount(user,await json(request));const result=response({user:updated});result.cookies.delete('rmc2_session');return result;}
  if(route[0]==='directory'&&route[1]&&route[2]==='edit')return response({record:await editDirectoryRecord(route[1],user,await json(request))});
  if(route[0]==='create-account')return response(await createAccount(user,await json(request)),201);
  if(route[0]==='reset-password')return response(await resetPassword(user,await json(request)));
  if(route[0]==='unlock-account')return response(await unlockAccount(user,await json(request)));
  if(route[0]==='monitoring-check'){const view=await monitoring(user,true);await runHealthSample();return response(view);}

  if(route[0]==='stored-files'&&route[1]==='scan'&&route.length===2)return response(await scanFiles(user));

  if(route[0]==='stored-files'&&route[1]==='delete'&&route.length===2)return response(await deleteUnusedFiles(user));
  if(route[0]==='template-upload')return response(await stageTemplate(user,await resolveUploads(user,await request.formData())),201);
  if(route[0]==='template-publish')return response({template:await publishTemplate(user,await json(request))});
  if(route[0]==='template-active')return response({template:await setTemplateActive(user,await json(request))});
  if(route[0]==='divisions')return response(await saveDivisionTable(user,await json(request)));
  if(organizationsPageOn()&&route[0]==='organizations'&&route.length===1)return response(await saveOrganizations(user,await json(request)));
  if(route[0]==='organization-link'&&route.length===1){const done=await linkOrganization(user,await json(request));return response({inquiry:await withHistoricalHold(done.inquiry),organizations:done.organizations});}
  if(route[0]==='organization-exclude'&&route.length===1){const raw=await json(request);let input=raw;if(raw&&typeof raw==='object'&&!Array.isArray(raw)&&!('organizationId' in raw)&&typeof (raw as Record<string,unknown>).organizationName==='string'){const {organizationName,...rest}=raw as Record<string,unknown>;const name=(organizationName as string).trim().toLowerCase();const found=(await getOrganizationList()).organizations.find(item=>item.name.trim().toLowerCase()===name);input={...rest,organizationId:found?.id||'__missing__'};}const done=await excludeOrganization(user,input);return response({inquiry:await withHistoricalHold(done.inquiry),organizations:done.organizations});}
  if(organizationsPageOn()&&route[0]==='organization-unlink'&&route.length===1)return response(await unlinkOrganization(user,await json(request)));
  if(route[0]==='problem-reports'&&route.length===1)return response(await submitProblemReport(user,await json(request),request.headers.get('user-agent')||''),201);
  if(route[0]==='problem-reports'&&route[1]&&route[2]==='status'&&route.length===3)return response(await updateProblemReport(user,route[1],await json(request)));
  if(route[0]==='push'&&route[1]==='subscribe')return response(await savePushSubscription(user,await json(request)));
  if(route[0]==='push'&&route[1]==='unsubscribe')return response(await removePushSubscription(user,await json(request)));
  if(route[0]==='push'&&route[1]==='test')return response(await sendTestPush(user));
  if(route[0]==='push'&&route[1]==='mute')return response(await setPushMuted(user,await json(request)));
  if(route[0]==='inquiries'&&route[1]&&route[2]==='bor-transfer')return response({inquiry:await transferWithBor(route[1],user,await resolveUploads(user,await request.formData()))});

  if(route[0]==='proposal-preview'){
    const body=z.object({templateId:z.string().max(30),fields:z.record(z.string(),z.string().max(2000)).refine(values=>Object.keys(values).length<=Object.keys(LABELS).length&&Object.keys(values).every(key=>key in LABELS),'Use supported proposal fields only'),original:z.boolean().optional(),inquiryId:z.string().max(100).optional(),customEdits:customEditsSchema.optional()}).strict().parse(await json(request));
    const previewRecord=body.inquiryId?await inquiry(body.inquiryId):undefined;const template=previewRecord?.supervisorEdit&&previewRecord.templateId===body.templateId?await chosen(previewRecord):(await catalog()).find(t=>t.id===body.templateId&&t.active);if(!template)throw new AppError('Template not found',404);
    if(body.fields.requestDate&&!/^\d{4}-\d{2}-\d{2}$/.test(body.fields.requestDate))throw new AppError('Use a valid date for the proposal preview.');
    const bytes=body.original?await templateBytes(template):await fillDocx(template,body.fields,true);
    if(body.original&&createHash('sha256').update(bytes).digest('hex')!==template.sourceHash)throw new AppError('The proposal source changed. Review the new master before previewing.',409);
    let previewBytes=bytes;
    if(body.customEdits&&!body.original){const record=body.inquiryId?await inquiry(body.inquiryId):null;if(!record?.customization||record.templateId!==template.id||record.customization.sourceHash!==template.sourceHash)throw new AppError('Open a customized inquiry to preview content edits.',409);if(!sameProposalEdits(record.customization.edits,body.customEdits))throw new AppError(NO_CUSTOMIZE,410); /* customizing was removed: only the saved sections preview */previewBytes=customDocument(bytes,body.customEdits).bytes;}
    const pdf=await pdfFromDocx(previewBytes,true);
    // Transient preview: no inquiry, handler, approval or audit mutation.
    return fileResponse(pdf.bytes,'application/pdf',template.sourceId+'-preview.pdf',false);
  }
  if(route[0]==='custom-document'){
    const body=z.object({inquiryId:z.string().max(100),templateId:z.string().max(100),fields:z.record(z.string(),z.string().max(3000)).refine(values=>Object.keys(values).every(key=>key in LABELS),'Use supported proposal fields only'),edits:customEditsSchema}).strict().parse(await json(request));
    const record=await inquiry(body.inquiryId),template=record.supervisorEdit&&record.templateId===body.templateId?await chosen(record):(await catalog()).find(t=>t.id===body.templateId&&t.active);
    if(!template||!record.customization||record.customization.templateId!==template.id||record.customization.sourceHash!==template.sourceHash)throw new AppError('Create a customized copy before editing this document.',409);
    if(!sameProposalEdits(record.customization.edits,body.edits))throw new AppError(NO_CUSTOMIZE,410); // customizing was removed: the saved copy opens for viewing only
    const result=customDocument(await fillDocx(template,body.fields,true),body.edits,true);
    return response({docx:result.bytes.toString('base64'),blocks:result.blocks,changes:result.changes});
  }
  if(route[0]==='logout'){const token=request.cookies.get('rmc2_session')?.value;if(token)await db.run('DELETE FROM sessions WHERE token=?',tokenHash(token));const result=response({ok:true});result.cookies.delete('rmc2_session');return result;}
  if(route[0]==='intake'){if(!isOwnerScoped(user)&&!staffImportOn())throw new AppError(STAFF_IMPORT_OFF,403);const form=await resolveUploads(user,await request.formData()),file=form.get('file');if(!(file instanceof File))throw new AppError('Choose the agent’s submitted PDF or Excel form.');const ownerField=form.get('ownerId'),options=!isOwnerScoped(user)&&typeof ownerField==='string'&&ownerField?{ownerId:ownerField}:{};const extra=(name:string)=>{const value=form.get(name);return typeof value==='string'?value:undefined;};const record=await intake(user,file,String(form.get('sender')||''),{...options,extras:{referenceName:extra('referenceName'),referencePhone:extra('referencePhone'),preferredTemplateId:extra('preferredTemplateId')}});return isOwnerScoped(user)?response(await ownerIntakeResult(record),201):response({inquiry:record},201);}
  if(route[0]==='intake-fields'&&route.length===1){if(!isOwnerScoped(user)&&!staffImportOn())throw new AppError(STAFF_IMPORT_OFF,403);const record=await intakeFields(user,await json(request));return isOwnerScoped(user)?response(await ownerIntakeResult(record),201):response({inquiry:record},201);}
  if(route[0]==='my-team'){ // Division Head only (division-team.ts answers 403 for anyone else, with one message for every failure)
    if(route.length===2&&route[1]==='create')return response(await createSoa(user,await json(request)),201);
    if(route.length===3&&route[2]==='deactivate')return response(await deactivateSoa(user,route[1],await json(request)));
    if(route.length===3&&route[2]==='reset-password')return response(await resetSoaPassword(user,route[1],await json(request)));
    if(route.length===3&&route[2]==='branch')return response(await setSoaBranch(user,route[1],await json(request)));
  }
  if(route[0]==='email-templates'&&route.length===1)return response(await saveEmailTemplates(user,await json(request)));
  if(route[0]==='notifications'){const body=z.union([z.object({all:z.literal(true)}).strict(),z.object({ids:z.array(z.string()).max(500)}).strict()]).parse(await json(request));if('all' in body){await transaction(async()=>{await db.all(`SELECT id FROM notifications WHERE id IN (SELECT notice_id FROM notice_recipients WHERE user_id=? AND is_read=0) ORDER BY id${forUpdate(db)}`,user.id);await db.run(`UPDATE notifications SET data=${jsonAppend(db,'data','readBy')} WHERE id IN (SELECT notice_id FROM notice_recipients WHERE user_id=? AND is_read=0) AND NOT COALESCE(${jsonArrayHas(db,'data','readBy')},false)`,user.id,user.id,user.id);});return response({ok:true});}await transaction(async()=>{for(const id of [...new Set(body.ids)].sort()){const row=await db.get('SELECT data FROM notifications WHERE id=?'+forUpdate(db),id) as {data:string}|undefined;if(!row)continue;const notice=JSON.parse(row.data) as Notice;if(notice.recipientIds.includes(user.id)&&!notice.readBy.includes(user.id)){notice.readBy.push(user.id);await db.run('UPDATE notifications SET data=? WHERE id=?',JSON.stringify(notice),id);}}});return response({ok:true});}
  if(route[0]==='users')return response(await updateAccount(user,await json(request)));
  if(route[0]==='inquiries'&&route[1]&&route[2]==='progress-report'&&route[3]&&route[4]==='decision'&&route.length===5)return response({inquiry:await withHistoricalHold(await decideProgressReport(route[1],route[3],user,await json(request)))});
  // Filing is for the owning Division Head / SOA only (through my-clients/:id/progress-report); staff, and owner-scoped users here, are refused.
  if(route[0]==='inquiries'&&route[1]&&route[2]==='progress-report'&&route.length===3)throw new AppError('Only the Division Head or SOA who owns this client can file a progress report.',403);
  // Attach proposal (multipart): the finished PDF, or "file__upload" when it went through uploads/start. The body length is checked before it is read.
  if(route[0]==='inquiries'&&route[1]&&route[2]==='attach-proposal'&&route.length===3){
    const form=await resolveUploads(user,await readAttachForm(request)),file=form.get('file'),revision=form.get('revision'); // bounded: a Content-Length, or a small upload-reference form
    if(!(file instanceof File))throw new AppError(ATTACH_COPY.choose,400);
    return response({inquiry:await withHistoricalHold(await attachProposal(route[1],user,{revision:typeof revision==='string'&&/^\d{1,12}$/.test(revision)?Number(revision):NaN,file,signal:request.signal}))});
  }
  // MOA staff routes are 4 segments (inquiries/:id/moa/:action): matched before the 3-segment JSON handler below.
  if(route[0]==='inquiries'&&route[1]&&route[2]==='moa'&&route.length===4){
    if(isOwnerScoped(user))throw new AppError('Your account cannot use this part of the workspace.',403);
    const id=route[1],action=route[3];
    if(action==='attach'){
      const form=await resolveUploads(user,await readAttachForm(request)),file=form.get('file'),revision=form.get('revision');
      if(!(file instanceof File))throw new AppError('Choose the finished MOA PDF.',400);
      return response({inquiry:await withHistoricalHold(await attachMoa(id,user,{revision:typeof revision==='string'&&/^\d{1,12}$/.test(revision)?Number(revision):NaN,file,signal:request.signal}))});
    }
    const body=await json(request);
    const result=action==='close-request'?await closeMoaRequest(id,user,body):action==='close-revision'?await closeMoaRevision(id,user,body):action==='save'?await saveMoa(id,user,body):action==='generate'?await generateMoa(id,user,z.object({revision:z.number().int()}).strict().parse(body).revision):action==='remove-attachment'?await removeMoaAttachment(id,user,body):action==='submit'?await submitMoa(id,user,z.object({revision:z.number().int()}).strict().parse(body).revision):action==='decision'?await decideMoa(id,user,body):action==='self-release'?await selfReleaseMoa(id,user,body):null;
    if(!result)throw new AppError('Action not found',404);
    return response({inquiry:await withHistoricalHold(result)});
  }
  if(route[0]==='inquiries'&&route[1]){const id=route[1],action=route[2],body=await json(request);
    if(action==='activity')return response(await updateInquiryActivity(id,user,tokenHash(request.cookies.get('rmc2_session')!.value),body));
    const result=action==='request-expired-transfer'?await requestExpiredTransfer(id,user,body):action==='review-historical'?await reviewHistorical(id,user,body):action==='agent-transfer-decision'?await decideAgentTransfer(id,user,body):action==='decline'?await declineInquiry(id,user,body):action==='begin-review-edit'?await beginSupervisorEdit(id,user,body):action==='cancel-review-edit'?await cancelSupervisorEdit(id,user,body):action==='review-client'?await reviewClientRegistration(id,user,body):action==='customize'?await customize(id,user,body):action==='remove-attachment'?await removeAttachment(id,user,body):action==='save'?await saveDraft(id,user,body):action==='generate'?await generate(id,user,z.object({revision:z.number().int()}).parse(body).revision):action==='self-release'?await selfRelease(id,user,body):action==='close-revision'?await closeRevisionWithoutChanges(id,user,body):action==='submit'?await submit(id,user,z.object({revision:z.number().int()}).parse(body).revision):action==='decision'?await decide(id,user,body):action==='release'?await releaseStuck(id,user,body):action==='retry'?await retry(id,user,z.object({revision:z.number().int()}).parse(body).revision):action==='owner'?await setInquiryOwner(id,user,body):action==='request-details'?await requestDetails(id,user,body):action==='confirm-sent'?await confirmSent(id,user,body):action==='confirm-not-sent'?await confirmNotSent(id,user,body):null;
    if(!result)throw new AppError('Action not found',404);return response({inquiry:await withHistoricalHold(result)});}
  throw new AppError('Route not found',404);
}catch(error){return errorResponse(error,ctx);}}

/** The organization list is replaced with PUT as well as POST (same handler, same checks). */
export async function PUT(request:NextRequest,context:Context){return POST(request,context);}
