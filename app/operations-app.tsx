'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowRight, ChevronRight, ClipboardCheck, Download, FileSignature, FileText, Inbox, Upload } from 'lucide-react';
import { Toaster, toast } from 'sonner';
import { ageLabel, canPrepareProposal, manilaTime } from '@/lib/operations/types';
import { canApproveProposal, canDecideProgressReport, canImportInquiry, canManageAccounts, canManageTemplates, canReviewInbound, canResetPassword, canSeeAllInquiries, canSeeSystemHealth, canSeeIntegrations, canSeeProblemReports, canSeeProposalStats } from '@/lib/operations/permissions';
import { ProblemReportsPage } from './operations-report-problem';
import type { InquiryRecord, InquirySummary, MoaStatus, Staff, WorkspaceData } from '@/lib/operations/types';
import { moaStatus } from '@/lib/operations/moa-state';
import { api, endpoint, Modal, PasswordInput } from './operations-common';
import { HandlingBadge } from './operations-activity';
import { TemplateAdministration, AdminMonitoring } from './operations-administration';
import UsersAndRoles from './operations-accounts';
import { IntegrationsPanel } from './operations-integrations';
import OwnerPicker from './operations-owner-picker';
import DivisionsEditor from './operations-divisions';
import OrganizationsPage from './operations-organizations';
import ReportQueue from './operations-report-queue';
import OwnerApp, { type OwnerBoot } from './operations-owner-app';
import ClientDirectory from './operations-directory';
import ProposalDashboard from './operations-proposal-dashboard';
import InquiryEntry from './operations-inquiry-entry';
import RequestsPage from './operations-requests';
import './operations-requests.css';
import NotificationsPage,{NotificationsPopover} from './operations-notifications';
import './operations-notifications.css';
import OperationsShell,{pageHash,hashPage,hashFilter} from './operations-shell';
import InquiryList,{type ListSort} from './operations-inquiry-list';
import './operations-lists.css';
import DashboardQueue from './operations-dashboard-queue';
import './operations-dashboard.css';
import InquiryWorkspace from './operations-workspace';
import { useOperationsWorkspace } from './use-operations-workspace';
import { ThemeToggle, useTheme } from './operations-theme';
import { AccountSettings } from './operations-settings';
import { SkeletonShell, SkeletonSplit } from './operations-skeleton';
import ItConsoleApp from './it-console-app';
import { ForgotPassword, hideResetToken, RESET_DONE_NOTICE, ResetPassword, takeResetToken } from './operations-password-reset';


/** A proposal or an MOA waiting for an approver's decision: it opens in Supervisor Review and returns to the Approval Queue. */
const awaitsReview=(record:Pick<InquiryRecord,'status'|'moa'>|{status:string;moaStatus?:MoaStatus})=>['Awaiting approval','Supervisor editing'].includes(record.status)||moaStatus(record)==='MOA awaiting approval';
const inquiryHashId=(hash:string)=>/^#inquiry\/([A-Za-z0-9-]{1,40})$/.exec(hash)?.[1]||'';
export type AppEnvironment='local'|'test'|'live';
const ENVIRONMENT_NOTE:Record<AppEnvironment,{badge?:string;note?:string}>={local:{badge:'LOCAL TEST ENVIRONMENT',note:'Local testing · Everything stays on this computer.'},test:{badge:'TEST VERSION',note:'Test version · For testing only; nothing reaches real accounts.'},live:{}};
export default function OperationsApp({environment='local'}:{environment?:AppEnvironment}){
  const [mode,setMode]=useState<'checking'|'staff'|'owner'|'console'>('checking'),[boot,setBoot]=useState<OwnerBoot|null>(null),[epoch,setEpoch]=useState(0);
  const [resetToken,setResetToken]=useState(takeResetToken); // ?reset=<token> from the emailed link
  useEffect(()=>{const timer=setTimeout(hideResetToken,0);return()=>clearTimeout(timer);},[]); // out of the address bar once the page has mounted
  // Division Heads and SOAs use a separate, whitelisted API, and the IT Admin gets the IT console: find out which app this session needs.
  // Which app, then set state once the answers are in (never synchronously in the effect below).
  const which=useCallback(async():Promise<{mode:'staff'|'console'}|{mode:'owner';boot:OwnerBoot}>=>{
    let owner=false,itConsole=false;
    try{const session=await api<{scoped:boolean;console?:boolean}>('session');owner=session.scoped;itConsole=!!session.console;}catch{owner=false;}
    if(itConsole)return {mode:'console'};
    if(owner){try{const next=await api<OwnerBoot|{scoped?:undefined}>('bootstrap');if(next.scoped)return {mode:'owner',boot:next as OwnerBoot};}catch{/* not signed in */}}
    return {mode:'staff'};
  },[]);
  const apply=useCallback((found:{mode:'staff'|'console'}|{mode:'owner';boot:OwnerBoot})=>{if(found.mode==='owner')setBoot(found.boot);setMode(found.mode);return found.mode;},[]);
  const detect=useCallback(()=>which().then(apply),[which,apply]);
  useEffect(()=>{void which().then(apply);},[which,apply]);
  if(mode==='checking')return <SkeletonShell label="Opening your workspace…"/>;
  if(mode==='console')return <ItConsoleApp environment={environment} onSignedOut={()=>{setMode('staff');setEpoch(n=>n+1);}}/>;
  if(mode==='owner'&&boot)return <OwnerApp key={boot.user.id} initial={boot} onSignedOut={()=>{setBoot(null);setMode('staff');setEpoch(n=>n+1);}}/>;
  return <StaffApp key={epoch} environment={environment} onSignedIn={detect} resetToken={resetToken} onResetDone={()=>setResetToken('')}/>;
}

function StaffApp({onSignedIn,environment,resetToken,onResetDone}:{onSignedIn:()=>Promise<'staff'|'owner'|'console'>;environment:AppEnvironment;resetToken:string;onResetDone:()=>void}){
  const [screen,setScreen]=useState<'signin'|'forgot'|'reset'>(resetToken?'reset':'signin'),[notice,setNotice]=useState('');
  const [email,setEmail]=useState(''),[password,setPassword]=useState(''),[loginError,setLoginError]=useState(''),[busy,setBusy]=useState(false),[requestedPage,setPage]=useState('Dashboard'),[selected,setSelected]=useState(''),[filter,setFilter]=useState('All statuses'),[search,setSearch]=useState(''),[division,setDivision]=useState('All divisions'),[intakeOpen,setIntakeOpen]=useState(false),[upload,setUpload]=useState<File|null>(null),[sender,setSender]=useState(''),[now,setNow]=useState(()=>Date.now());
  const [noticeOpen,setNoticeOpen]=useState(false);const closeNotices=useCallback(()=>setNoticeOpen(false),[]);
  const [searchQuery,setSearchQuery]=useState(''),[listPage,setListPage]=useState(1),[noticePage,setNoticePage]=useState(1),[sort,setSort]=useState<ListSort>('newest');
  useEffect(()=>{const timer=setTimeout(()=>setSearchQuery(search),300);return()=>clearTimeout(timer);},[search]);
  useEffect(()=>{const timer=setInterval(()=>{if(document.visibilityState==='visible')setNow(Date.now());},10000);return()=>clearInterval(timer);},[]);
  const {data,setData,loading,refresh,viewLoading}=useOperationsWorkspace({view:requestedPage==='Progress Reports'?'Approval Queue':requestedPage,filter,search:searchQuery,division,sort,page:listPage,noticePage,selected:['Inquiry Workspace','Supervisor Review'].includes(requestedPage)?selected:''});
  const page=data?.user.mustChangePassword?'Settings':requestedPage;
  const {theme}=useTheme();
  const leaveGuard=useRef<null|(()=>Promise<boolean>)>(null);
  const registerLeave=useCallback((guard:(()=>Promise<boolean>)|null)=>{leaveGuard.current=guard;},[]);
  const go=async(target:string,condition='All statuses',checked=false,keepSearch=false)=>{if(!checked&&leaveGuard.current&&!await leaveGuard.current())return false;setNoticeOpen(false);setPage(target);setFilter(condition);if(!keepSearch){setSearch('');setSearchQuery('');setSort('newest');}setListPage(1);setNoticePage(1);window.history.replaceState(null,'','#'+pageHash(target));window.scrollTo(0,0);return true;};
  const hashRef=useRef('');
  // #inquiry/<id> reopens that inquiry after a reload or from a shared link, once the signed-in data has loaded.
  const readyRef=useRef(false),pendingInquiry=useRef(''),openRef=useRef<(id:string)=>Promise<boolean|undefined>>(async()=>false);
  useEffect(()=>{hashRef.current=window.location.hash;const navigate=async()=>{if(window.location.hash.startsWith('#it/'))return;/* the IT console's addresses: kept for after sign-in */const previous=hashRef.current;const id=inquiryHashId(window.location.hash);if(id){if(!readyRef.current){pendingInquiry.current=id;return;}const opened=await openRef.current(id);if(!opened)window.history.replaceState(null,'',previous||'#dashboard');hashRef.current=window.location.hash;return;}const success=await go(hashPage(window.location.hash),hashFilter(window.location.hash));if(!success)window.history.replaceState(null,'',previous||'#dashboard');hashRef.current=window.location.hash;};void navigate();window.addEventListener('hashchange',navigate);return()=>window.removeEventListener('hashchange',navigate);},[]);
  useEffect(()=>{hashRef.current=window.location.hash;},[requestedPage]);
  const open=async(record:Pick<InquiryRecord,'id'|'status'|'moa'>|Pick<InquirySummary,'id'|'status'|'moaStatus'>)=>{if(leaveGuard.current&&!await leaveGuard.current())return false;setSelected(record.id);const opened=await go(awaitsReview(record)&&data&&canApproveProposal(data.user)?'Supervisor Review':'Inquiry Workspace','All statuses',true);if(opened){window.history.replaceState(null,'','#inquiry/'+encodeURIComponent(record.id));hashRef.current=window.location.hash;}return opened;};
  const replace=useCallback((record:InquiryRecord)=>setData(prev=>prev?{...prev,current:record}:prev),[setData]);
  const openRelated=async(id:string)=>{try{const result=await api<{inquiry:InquiryRecord}>('inquiries/'+encodeURIComponent(id));return await open(result.inquiry);}catch(error){toast.error((error as Error).message);}};
  useEffect(()=>{openRef.current=openRelated;});
  // The email inbox import is off (PO 2026-12-10): the Requests page is hidden, and an old #requests address lands on the Dashboard.
  const inboxOff=!!data?.mail&&data.mail.inboxImport===false;
  if(inboxOff&&requestedPage==='Requests')setPage('Dashboard'); // adjusted during render: an old #requests address lands on the Dashboard
  useEffect(()=>{if(inboxOff&&window.location.hash==='#requests'){window.history.replaceState(null,'','#dashboard');hashRef.current='#dashboard';}});
  // The Organizations management page is hidden unless RMC2_ORGANIZATIONS_PAGE=on (PO 2026-12-11): a stale #organizations link falls back to Inquiries.
  const orgsOff=!!data&&data.organizationsPage!==true;
  if(orgsOff&&requestedPage==='Organizations')setPage('Inquiries');
  useEffect(()=>{if(orgsOff&&window.location.hash==='#organizations'){window.history.replaceState(null,'','#'+pageHash('Inquiries'));hashRef.current='#'+pageHash('Inquiries');}});
  useEffect(()=>{readyRef.current=!!data;if(data&&pendingInquiry.current){const id=pendingInquiry.current;pendingInquiry.current='';void openRef.current(id).then(opened=>{if(!opened)void go('Dashboard','All statuses',true);});}},[data]);
  async function login(event:React.FormEvent){event.preventDefault();setBusy(true);setLoginError('');try{await api('login',{email,password});setPassword('');if(await onSignedIn()!=='staff')return;const id=inquiryHashId(window.location.hash);if(id)pendingInquiry.current=id;await refresh();if(!id)go(hashPage(window.location.hash),hashFilter(window.location.hash));}catch(error){setLoginError((error as Error).message);}finally{setBusy(false);}}
  const [importOwner,setImportOwner]=useState<string|null>(null);
  async function importForm(event:React.FormEvent){event.preventDefault();if(!upload)return;setBusy(true);const form=new FormData();form.append('file',upload);form.append('sender',sender);if(importOwner)form.append('ownerId',importOwner);try{const result=await api<{inquiry:InquiryRecord}>('intake',form);await afterCreate(result.inquiry);}catch(error){toast.error((error as Error).message);}finally{setBusy(false);}}
  async function afterCreate(inquiry:InquiryRecord){await refresh();setIntakeOpen(false);setUpload(null);setImportOwner(null);void open(inquiry);toast[inquiry.closure||inquiry.clientReview?.state==='duplicate'?'warning':'success'](inquiry.closure?'Request declined and archived: previous registration expired.':inquiry.clientReview?.state==='duplicate'?'Duplicate client flagged. Processing is on hold.':'Inquiry created. Client checking is active.');}
  async function readNotices(ids:string[],all=false){try{await api('notifications',all?{all:true}:{ids});await refresh();}catch(error){toast.error((error as Error).message);}}
  if(loading)return <SkeletonShell label="Opening your workspace…"/>;
  if(!data)return <div className="ops-app"><Toaster position="top-right" theme={theme} mobileOffset={{ top: 72 }}/><div className="ops-login"><section className="ops-login-story"><div className="ops-brand"><img src="/rmc2-logo.png" alt="RMC2"/><div><b>RMC2</b><small>ROSE MANAGED CARE</small></div></div><div><span className="ops-kicker">RMC2 CLIENT &amp; FRANCHISING PORTAL</span><h1>Inquiries, proposals,<br/>and MOAs in one portal.</h1><p>One shared workspace for Divisions, SOAs, and Franchising. Submit clients, track protection, and release approved documents.</p><div className="ops-login-flow ops-login-flow-grid"><span><Inbox size={16} aria-hidden="true"/>Submit inquiry</span><span><FileText size={16} aria-hidden="true"/>Prepare proposal</span><span><ClipboardCheck size={16} aria-hidden="true"/>Approve &amp; release</span><span><FileSignature size={16} aria-hidden="true"/>Request &amp; send MOA</span></div></div><small>Rose Managed Care · Health, Life and Non-Life Coverage.</small></section><section className="ops-login-panel"><div className="ops-login-theme"><ThemeToggle/></div>{screen==='forgot'?<ForgotPassword onBack={()=>setScreen('signin')}/>:screen==='reset'?<ResetPassword token={resetToken} onBack={()=>{onResetDone();setScreen('signin');}} onDone={()=>{onResetDone();setNotice(RESET_DONE_NOTICE);setScreen('signin');}}/>:<form onSubmit={login}>{ENVIRONMENT_NOTE[environment].badge&&<span className="ops-badge amber">{ENVIRONMENT_NOTE[environment].badge}</span>}<h1>Welcome back</h1><p>Sign in to your RMC2 portal account.</p><div className="ops-login-roles" aria-label="Portal users"><span>Divisions &amp; SOAs</span><span>Franchising</span><span>Approvers</span></div>{notice&&<p role="status" className="ops-message green">{notice}</p>}<label>Username or email<input aria-label="Username or email" autoComplete="username" value={email} onChange={e=>setEmail(e.target.value)} required maxLength={254}/></label><label>Password<PasswordInput autoComplete="current-password" value={password} onChange={e=>setPassword(e.target.value)} required/></label>{loginError&&<p role="alert" className="ops-message amber">{loginError}</p>}<button className="ops-btn primary" disabled={busy}>{busy?'Signing in…':'Sign in'}<ArrowRight size={16}/></button><button type="button" className="ops-btn ghost" onClick={()=>{setNotice('');setLoginError('');setScreen('forgot');}}>Forgot password?</button><div className="ops-login-help"><b>Need an account?</b><p>Ask your Division Head (for SOAs) or the Franchising Head to create your sign-in. Change your sign-in details in Settings.</p>{ENVIRONMENT_NOTE[environment].note&&<small>{ENVIRONMENT_NOTE[environment].note}</small>}</div></form>}</section></div></div>;
  const {user,users,inquiries,templates}=data,unreadCount=data.unreadCount;
  const mail=data.mail;
  const staffImport=mail?.staffImport===true,canStaffImport=staffImport&&canImportInquiry(user);
  const current=data.current?.id===selected?data.current:undefined;
  const divisions=data.divisions;
  return <div className="ops-app"><Toaster position="top-right" theme={theme} mobileOffset={{ top: 72 }}/><OperationsShell user={user} page={page} reference={undefined} pending={data.pendingCount+(canDecideProgressReport(user)?(data.pendingProgressReports?.length||0):0)} unread={unreadCount} mail={mail} organizationsPage={data.organizationsPage===true} onBell={()=>setNoticeOpen(n=>!n)} onGo={async target=>{setDivision('All divisions');return go(target);}} onSignOut={async()=>{if(leaveGuard.current&&!await leaveGuard.current())return;await api('logout',{});setData(null);}}>{noticeOpen&&<NotificationsPopover userId={user.id} unread={unreadCount} onClose={closeNotices} onReadAll={()=>void readNotices([],true)} onAll={()=>void go('Notifications')} onOpen={async n=>{if(n.id.startsWith('alert-')&&canSeeProblemReports(user)){if(await go('Problem Reports')){await readNotices([n.id]);setNoticeOpen(false);}return;}if(canDecideProgressReport(user)&&/progress report awaiting/i.test(n.title)){if(await go('Progress Reports','All statuses')){await readNotices([n.id]);setNoticeOpen(false);}return;}if(!n.inquiryId){await readNotices([n.id]);setNoticeOpen(false);return;/* nothing to open, e.g. a password reset by the IT Admin */}if(await openRelated(n.inquiryId)){await readNotices([n.id]);setNoticeOpen(false);}}}/>}<main className={"ops-main"+(page==='Dashboard'?' ops-dashboard':'')}>
  {page==='Client Directory'&&<ClientDirectory onOpenInquiry={id=>{void openRelated(id);}}/>}
  {page==='Dashboard'&&<><div className="ops-heading"><div><h1>Dashboard</h1><p>Your shared inquiry and proposal workspace.</p></div>{canStaffImport&&<button className="ops-btn primary" onClick={()=>setIntakeOpen(true)}><Upload size={16}/>Import agent form</button>}</div><div className="ops-stats">{([{label:'New inquiries',status:'New inquiry',tone:'blue'},{label:'To prepare',status:'To prepare',tone:'amber'},{label:'Awaiting approval',status:'Awaiting approval',tone:'purple'},{label:'Released today',status:'Sent',tone:'green'}]).map(card=>{const count=data.stats[card.status]||0;return <button key={card.label} className={'ops-stat '+card.tone} onClick={()=>{setDivision('All divisions');go('Inquiries',card.status==='Sent'?'Sent today':card.status);}}><span>{card.label}</span><strong>{count}</strong><small className="sr-only">View matching inquiries</small></button>;})}</div><section className="ops-card"><div className="ops-card-head"><div><h2>Inquiry queue <span className="ops-count">{data.attention.length}</span></h2><p>Showing {data.attention.length} of {data.attentionCount} · One handler edits at a time.</p></div><button className="ops-btn" onClick={()=>go('Inquiries')}>View all</button></div><DashboardQueue records={data.attention} user={user} users={users} clientStates={data.clientStates} activity={data.activity} now={now} onOpen={open}/></section>{canPrepareProposal(user)&&<ContinueWork activity={data.activity} users={users} currentUserId={user.id} records={data.resume} templates={templates} now={now} onOpen={open}/>}</>}
  {['My Inquiries','Inquiries','Archives','Approval Queue','Returned Proposals'].includes(page)&&<InquiryList view={page} filter={filter} data={data} user={user} now={now} search={search} searching={search!==searchQuery} loading={viewLoading} division={division} sort={sort} onSearch={value=>{setSearch(value);setListPage(1);}} onFilter={value=>{setFilter(value);setListPage(1);}} onDivision={value=>{setDivision(value);setListPage(1);}} onSort={value=>{setSort(value);setListPage(1);}} onPage={setListPage} onGo={(view,condition)=>{void go(view,condition,false,true);}} onOpen={record=>{void open(record);}} onImport={()=>{if(canStaffImport)setIntakeOpen(true);}}/>}
  {['Inquiry Workspace','Supervisor Review'].includes(page)&&!current&&<SkeletonSplit label="Opening inquiry…"/>}
  {['Inquiry Workspace','Supervisor Review'].includes(page)&&current&&<InquiryWorkspace organizationsPage={data.organizationsPage===true} key={current.id+user.id} initial={current} user={user} users={users} templates={templates} clientState={data.clientStates[current.id]} mail={mail} onOpenRelated={id=>{void openRelated(id);}} renderers={data.packageRenderers??{}} onChange={replace} onRefresh={refresh} onBack={()=>{void go(canApproveProposal(user)&&awaitsReview(current)?'Approval Queue':user.role==='Employee'?'My Inquiries':'Inquiries');}} registerLeave={registerLeave}/>}
  {page==='Notifications'&&<NotificationsPage userId={user.id} unread={unreadCount} onReadAll={()=>void readNotices([],true)} onOpen={async n=>{if(n.id.startsWith('alert-')&&canSeeProblemReports(user)){if(await go('Problem Reports'))await readNotices([n.id]);return;}if(canDecideProgressReport(user)&&/progress report awaiting/i.test(n.title)){if(await go('Progress Reports','All statuses'))await readNotices([n.id]);return;}if(!n.inquiryId){await readNotices([n.id]);return;/* nothing to open */}if(await openRelated(n.inquiryId))await readNotices([n.id]);}}/>}
  {page==='Progress Reports'&&canDecideProgressReport(user)&&<ReportQueue user={user} users={users} reports={data.pendingProgressReports||[]} now={now} onRefresh={refresh} onOpenInquiry={id=>{void openRelated(id);}} tabs={<nav className="dir-status-filters" aria-label="Approval Queue views">{([['Waiting','Approval Queue',data.tabCounts?.waiting??0],['Returned for correction','Returned Proposals',data.tabCounts?.returned??0],['Progress reports','Progress Reports',data.pendingProgressReports?.length||0]] as [string,string,number][]).map(([label,view,count])=><button key={view} className={'dir-filter'+(view==='Progress Reports'?' is-active':'')} aria-pressed={view==='Progress Reports'} onClick={()=>void go(view,'All statuses')}>{label} <b>{count}</b></button>)}</nav>}/>}
  {page==='Requests'&&canReviewInbound(user)&&mail?.inboxImport===true&&<RequestsPage now={now} canCreate={canStaffImport} canImport={staffImport} onOpen={record=>{void refresh().then(()=>open(record));}}/>}
  {page==='Monitoring'&&user.role!=='Admin'&&canSeeProposalStats(user)&&<ProposalDashboard user={user}/>}
  {page==='Monitoring'&&canSeeSystemHealth(user)&&<AdminMonitoring/>}
  {page==='Settings'&&<AccountSettings user={user} emailOn={mail?.proposalEmail===true} onSignedOut={()=>setData(null)}/>}
  {page==='Users & Roles'&&(canManageAccounts(user)||canResetPassword(user))&&<UsersAndRoles user={user} users={users} onRefresh={refresh}/>}
  {page==='Divisions & Branches'&&canManageAccounts(user)&&<DivisionsEditor users={users}/>}
  {page==='Organizations'&&data.organizationsPage===true&&canSeeAllInquiries(user)&&<OrganizationsPage canEdit={canApproveProposal(user)}/>}
  {page==='Problem Reports'&&canSeeProblemReports(user)&&<ProblemReportsPage users={users}/>}
  {page==='Proposal Templates'&&canManageTemplates(user)&&<TemplateAdministration templates={templates} onRefresh={refresh}/>}
  {page==='Integrations'&&canSeeIntegrations(user)&&<IntegrationsPanel mail={mail} integrations={data.integrations}/>}
  <footer className="ops-footer"><span>RMC2 · Rose Managed Care</span><span>{environment==='local'?'Saved on this computer':'Saved online'} · Times shown in Manila</span></footer>
  </main></OperationsShell>{canStaffImport&&intakeOpen&&<Modal title="Import an agent’s franchise form" wide onClose={()=>{if(!busy)setIntakeOpen(false);}}><div className="ops-pad"><InquiryEntry variant="staff" emailOn={mail?.proposalEmail===true} ownerId={importOwner} onBusyChange={setBusy} onCancel={()=>setIntakeOpen(false)} onCreated={result=>afterCreate((result as {inquiry:InquiryRecord}).inquiry)} extra={<div className="ops-import-owner"><span>Division Head / SOA who sent it <small>(optional; the division fills from their account)</small></span><OwnerPicker users={users} value={importOwner||undefined} disabled={busy} onPick={setImportOwner}/></div>} upload={<form onSubmit={importForm}><p>{mail?.proposalEmail?'Import the exact form attached to the agent’s email. PDF and Excel attachments are preserved. Excel details fill automatically; for a PDF, review the original and complete the working details. Everyone is notified.':'Import the agent’s submitted form. PDF and Excel files are preserved. Excel details fill automatically; for a PDF, review the original and complete the working details. Everyone is notified.'}</p><label>{mail?.proposalEmail?'Agent sender / reply email':'Agent email'}<input aria-label={mail?.proposalEmail?'Agent sender email':'Agent email'} type="email" value={sender} onChange={e=>setSender(e.target.value)} placeholder="agent@example.com" required/></label><label>Agent’s submitted form (.xlsx or .pdf)<input aria-label="Filled franchise form" type="file" accept=".xlsx,.pdf" onChange={e=>setUpload(e.target.files?.[0]||null)} required/></label><div className="ops-import-owner"><span>Division Head / SOA who sent it <small>(optional; the division fills from their account)</small></span><OwnerPicker users={users} value={importOwner||undefined} disabled={busy} onPick={setImportOwner}/></div><a className="ops-link" href={endpoint+'/sample-form'}><Download size={15}/>Download a filled sample form</a><div className="ops-actions"><button type="button" className="ops-btn" onClick={()=>setIntakeOpen(false)} disabled={busy}>Cancel</button><button className="ops-btn primary" disabled={busy||!upload}>{busy?'Reading form…':'Create inquiry'}<ArrowRight size={15}/></button></div></form>}/></div></Modal>}</div>;
}
function ContinueWork({records,activity,users,currentUserId,templates,now,onOpen}:{records:InquirySummary[];activity:WorkspaceData['activity'];users:Staff[];currentUserId:string;templates:WorkspaceData['templates'];now:number;onOpen:(record:InquirySummary)=>void}){
  if(!records.length)return null;
  return <section className="ops-card ops-continue-work"><div className="ops-card-head"><div><h2>Your drafts <span className="ops-count">{records.length}</span></h2><p>Unfinished proposals</p></div></div><div className="ops-draft-list" role="list">{records.map(record=><div role="listitem" key={record.id}><div className="ops-draft-row" role="link" tabIndex={0} aria-label={'Resume '+record.fields.company} title="Resume" onClick={()=>onOpen(record)} onKeyDown={e=>{if(e.target===e.currentTarget&&(e.key==='Enter'||e.key===' ')){e.preventDefault();onOpen(record);}}}><div><b>{record.fields.company}</b><small>{templates.find(t=>t.id===record.templateId)?.name||'Proposal not selected'}</small></div><span>{record.nextAction||'Review details'}</span><small title={manilaTime(record.updatedAt)}>Saved {ageLabel(record.updatedAt,now)}</small><ChevronRight size={18} aria-hidden="true" className="ops-draft-chevron"/></div></div>)}</div></section>;
}
