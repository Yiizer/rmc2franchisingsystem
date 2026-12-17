'use client';
import { useEffect, useRef, useState } from 'react';
import { Check, CheckCircle2, Copy, Download, Plus, RefreshCw, Server, Upload, XCircle } from 'lucide-react';
import { toast } from 'sonner';
import type { CatalogTemplate, Staff } from '@/lib/operations/types';
import { manilaTime } from '@/lib/operations/types';
import { useDivisionNames } from './use-division-names';
import { api, endpoint, Modal, PasswordInput } from './operations-common';
import { useItApi } from './it-console-api';
import SavedProposalPdf from './operations-saved-pdf';
import './operations-administration.css';
import './operations-accounts.css';
import { SkeletonCards } from './operations-skeleton';

const ACCOUNT_ROLES: { value: Staff['role']; label: string; desc: string }[] = [
  { value: 'Employee', label: 'Employee', desc: 'Handles inquiries, prepares proposals and MOAs, and submits for approval.' },
  { value: 'Supervisor', label: 'Supervisor', desc: 'Reviews and approves proposals, MOAs, and progress reports.' },
  { value: 'Head', label: 'Head', desc: 'Full Franchising oversight, approvals, templates, divisions, and account management.' },
  { value: 'DivisionHead', label: 'Division Head', desc: 'Submits inquiries, manages SOAs, and tracks clients for their division.' },
  { value: 'SOA', label: 'SOA', desc: 'Submits inquiries and tracks their own branch clients and proposals.' },
];
const suggestHandle = (name: string) => name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '').slice(0, 30);

export function CreateAccount({onRefresh}:{onRefresh:()=>Promise<void>}){
  const divisionNames=useDivisionNames();
  const [role,setRole]=useState<Staff['role']>('Employee'),[open,setOpen]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState(''),[created,setCreated]=useState<{user:Staff;temporaryPassword:string}|null>(null);
  const [fullName,setFullName]=useState(''),[username,setUsername]=useState(''),[position,setPosition]=useState(''),[copied,setCopied]=useState<'user'|'pass'|''>('');
  const suggestion=suggestHandle(fullName);
  const needsDivision=role==='DivisionHead'||role==='SOA';
  const roleInfo=ACCOUNT_ROLES.find(r=>r.value===role)||ACCOUNT_ROLES[0];
  const resetModal=()=>{setOpen(false);setCreated(null);setError('');setRole('Employee');setFullName('');setUsername('');setPosition('');setCopied('');};
  const copyCred=async(which:'user'|'pass',val:string)=>{try{await navigator.clipboard.writeText(val);setCopied(which);setTimeout(()=>setCopied(''),2000);}catch{/* ignore */}};
  async function submit(event:React.FormEvent<HTMLFormElement>){
    event.preventDefault();setBusy(true);setError('');
    const form=new FormData(event.currentTarget);
    try{
      const result=await api<{user:Staff;temporaryPassword:string}>('create-account',{
        name:form.get('name'),
        username:form.get('username'),
        email:form.get('email'),
        role,
        position:String(form.get('position')||'').trim(),
        canApprove:['Head','Supervisor'].includes(role),
        ...(needsDivision?{division:form.get('division')}:{}),
        ...(String(form.get('phone')||'').trim()?{phone:String(form.get('phone')).trim()}:{}),
        currentPassword:form.get('password'),
      });
      setCreated(result);await onRefresh();
    }catch(e){setError((e as Error).message);}finally{setBusy(false);}
  }
  return <><button className="ops-btn primary" onClick={()=>{setOpen(true);setCreated(null);setError('');}}><Plus size={16} aria-hidden="true"/>Create account</button>{open&&<Modal title="Create account" onClose={()=>{if(!busy)resetModal();}}>{created?<div className="ops-pad ops-acct-modal">
    <div className="ops-message green"><CheckCircle2 size={22} aria-hidden="true"/><div><b>Account created for {created.user.name}</b><p>They must set a new password at first sign-in.</p></div></div>
    <div className="ops-acct-grid">
      <div className="ops-acct-field">
        <div className="ops-acct-field-top"><label htmlFor="create-cred-user">Username</label><button type="button" className="ops-acct-copy" onClick={()=>void copyCred('user',created.user.username||created.user.id)}>{copied==='user'?<><Check size={12} aria-hidden="true"/>Copied</>:<><Copy size={12} aria-hidden="true"/>Copy</>}</button></div>
        <input id="create-cred-user" readOnly value={created.user.username||created.user.id} onFocus={e=>e.currentTarget.select()}/>
      </div>
      <div className="ops-acct-field">
        <div className="ops-acct-field-top"><label htmlFor="create-cred-pass">Temporary password</label><button type="button" className="ops-acct-copy" onClick={()=>void copyCred('pass',created.temporaryPassword)}>{copied==='pass'?<><Check size={12} aria-hidden="true"/>Copied</>:<><Copy size={12} aria-hidden="true"/>Copy</>}</button></div>
        <input id="create-cred-pass" readOnly value={created.temporaryPassword} onFocus={e=>e.currentTarget.select()}/>
      </div>
    </div>
    <p className="ops-acct-note">Shown once. Share these credentials privately with this person.</p>
    <div className="ops-actions"><button className="ops-btn primary" onClick={resetModal}>Done</button></div>
  </div>:<form className="ops-pad ops-acct-modal" onSubmit={submit}>
    <div className="ops-acct-sec">
      <p className="ops-acct-sec-title" id="create-role-label">Role &amp; access</p>
      <div className="ops-acct-roles" role="radiogroup" aria-labelledby="create-role-label">
        {ACCOUNT_ROLES.map(item=><button key={item.value} type="button" role="radio" aria-checked={role===item.value} className={'ops-acct-role-pill'+(role===item.value?' is-active':'')} disabled={busy} onClick={()=>{setRole(item.value);if(item.value==='SOA'&&!position)setPosition('SOA');else if(item.value!=='SOA'&&position==='SOA')setPosition('');}}>{item.label}</button>)}
      </div>
      <p className="ops-acct-role-desc"><b>{roleInfo.label}:</b> {roleInfo.desc}</p>
    </div>

    <div className="ops-acct-grid">
      {needsDivision&&<div className="ops-acct-field">
        <div className="ops-acct-field-top"><label htmlFor="create-div">Division <span className="ops-acct-req" aria-hidden="true">*</span></label></div>
        <select id="create-div" name="division" required defaultValue="" disabled={busy}><option value="">Choose a division…</option>{divisionNames.map(d=><option key={d}>{d}</option>)}</select>
      </div>}
      <div className={'ops-acct-field'+(needsDivision?'':' wide')}>
        <div className="ops-acct-field-top"><label htmlFor="create-pos">Position</label><span className="ops-acct-opt">Optional</span></div>
        <input id="create-pos" name="position" value={position} onChange={e=>setPosition(e.target.value)} maxLength={200} placeholder={needsDivision?'e.g. SOA or Division Head':'e.g. Franchising Specialist'} disabled={busy}/>
      </div>
    </div>

    <div className="ops-acct-sec">
      <p className="ops-acct-sec-title">Account details</p>
      <div className="ops-acct-grid">
        <div className="ops-acct-field">
          <div className="ops-acct-field-top"><label htmlFor="create-name">Full name <span className="ops-acct-req" aria-hidden="true">*</span></label></div>
          <input id="create-name" name="name" value={fullName} onChange={e=>setFullName(e.target.value)} required minLength={2} maxLength={100} placeholder="e.g. Marco Cruz" disabled={busy}/>
        </div>
        <div className="ops-acct-field">
          <div className="ops-acct-field-top">
            <label htmlFor="create-user">Username <span className="ops-acct-req" aria-hidden="true">*</span></label>
            {suggestion.length>=3&&suggestion!==username&&<button type="button" className="ops-acct-suggest" onClick={()=>setUsername(suggestion)}>Use @{suggestion}</button>}
          </div>
          <input id="create-user" name="username" value={username} onChange={e=>setUsername(e.target.value)} autoComplete="off" required minLength={3} maxLength={50} placeholder="marcocruz" disabled={busy}/>
        </div>
        <div className="ops-acct-field">
          <div className="ops-acct-field-top"><label htmlFor="create-email">Email <span className="ops-acct-req" aria-hidden="true">*</span></label></div>
          <input id="create-email" name="email" type="email" required placeholder="name@company.com" disabled={busy}/>
        </div>
        <div className="ops-acct-field">
          <div className="ops-acct-field-top"><label htmlFor="create-phone">Phone</label><span className="ops-acct-opt">Optional</span></div>
          <input id="create-phone" name="phone" type="tel" maxLength={40} autoComplete="off" placeholder="0917 123 4567" disabled={busy}/>
        </div>
      </div>
    </div>

    <div className="ops-acct-confirm">
      <div className="ops-acct-confirm-copy">
        <b>Confirm it’s you</b>
        <small>Enter your password to create this account.</small>
      </div>
      <div className="ops-acct-field">
        <label className="sr-only" htmlFor="create-pw">Your password</label>
        <PasswordInput id="create-pw" name="password" autoComplete="current-password" placeholder="Your password" required disabled={busy}/>
      </div>
    </div>

    {error&&<p role="alert" className="ops-client-error">{error}</p>}
    <div className="ops-actions">
      <button type="button" className="ops-btn" disabled={busy} onClick={resetModal}>Cancel</button>
      <button className="ops-btn primary" disabled={busy}>{busy?'Creating…':'Create account'}</button>
    </div>
  </form>}</Modal>}</>;
}

export function TemplateAdministration({templates,onRefresh}:{templates:CatalogTemplate[];onRefresh:()=>Promise<void>}){
  const [target,setTarget]=useState<CatalogTemplate|null|undefined>(undefined),[showRetired,setShowRetired]=useState(false),[versions,setVersions]=useState<{id:string;templateId:string;hash:string;at:string;state:string}[]>([]);
  async function history(){try{setVersions((await api<{versions:typeof versions}>('template-history')).versions);}catch(e){toast.error((e as Error).message);}}
  const active=templates.filter(template=>template.active);
  return <><div className="ops-heading"><div><h1>Proposal templates</h1><p>{active.length} available templates · Previous proposals retain their saved versions.</p></div><button className="ops-btn primary" onClick={()=>setTarget(null)}><Plus size={16}/>Add template</button></div><div className="ops-admin-filter"><label className="ops-check"><input type="checkbox" checked={showRetired} onChange={e=>setShowRetired(e.target.checked)}/>Show retired templates</label></div><div className="ops-template-library">{templates.filter(template=>showRetired||template.active).map(template=><section className="ops-card" key={template.id}><div className="ops-card-head"><div><h2>{template.name}</h2><p>{template.sourceId} · {template.active?'Available':'Retired'}</p></div><button className="ops-btn" onClick={()=>setTarget(template)}><Upload size={15}/>Upload updated version</button></div><div className="ops-pad"><p>{template.sourceName}</p><div className="ops-inline-actions"><a className="ops-link" href={endpoint+'/source/'+template.id}><Download size={15}/>Word template</a><button className="ops-link" onClick={async()=>{try{await api('template-active',{id:template.id,expectedHash:template.sourceHash,active:!template.active});await onRefresh();}catch(e){toast.error((e as Error).message);}}}>{template.active?'Retire template':'Make available'}</button></div><details onToggle={e=>{if(e.currentTarget.open)void history();}}><summary>Version history & source notes</summary><p>Current source: {template.sourceHash.slice(0,16)}</p>{versions.filter(version=>version.templateId===template.id).map(version=><p key={version.id}>{manilaTime(version.at)} · {version.state} · {version.hash.slice(0,16)}</p>)}{template.warnings.map(note=><p key={note}>{note}</p>)}</details></div></section>)}</div>{target!==undefined&&<TemplateUpload existing={target} onClose={()=>setTarget(undefined)} onRefresh={onRefresh}/>}<MoaTemplates proposals={templates}/></>;
}
function TemplateUpload({existing,onClose,onRefresh,kind='proposal',proposals=[]}:{existing:CatalogTemplate|null;onClose:()=>void;onRefresh:()=>Promise<void>;kind?:'proposal'|'moa';proposals?:CatalogTemplate[]}){
  const moa=kind==='moa',[paired,setPaired]=useState<string[]>(existing?.proposalTemplateIds||[]);
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[stage,setStage]=useState<{id:string;template:CatalogTemplate;pages:number}|null>(null),[reviewed,setReviewed]=useState(false);
  async function upload(event:React.FormEvent<HTMLFormElement>){event.preventDefault();setBusy(true);setError('');try{const form=new FormData(event.currentTarget);form.set('templateId',existing?.id||'');if(moa){form.set('kind','moa');form.set('sector','All');form.set('annualOnly','false');form.set('proposalTemplateIds',paired.join(','));}form.set('expectedHash',existing?.sourceHash||'');setStage(await api('template-upload',form));}catch(e){setError((e as Error).message);}finally{setBusy(false);}}
  async function publish(){setBusy(true);setError('');try{await api('template-publish',{id:stage!.id,reviewed,...(moa?{kind:'moa'}:{})});await onRefresh();toast.success('Template published');onClose();}catch(e){setError((e as Error).message);}finally{setBusy(false);}}
  return <Modal title={existing?'Upload updated template':moa?'Add MOA template':'Add proposal template'} wide onClose={()=>{if(!busy)onClose();}}>{stage?<div className="ops-pad"><h2>{stage.template.name}</h2><p>{stage.pages} pages · Review the exact uploaded layout.</p><SavedProposalPdf src={endpoint+'/template-stage/'+stage.id} title="Uploaded template preview"/><label className="ops-check"><input type="checkbox" checked={reviewed} onChange={e=>setReviewed(e.target.checked)}/>{moa?'I checked the blanks, the parties and the terms in this MOA file.':'I reviewed the layout, rates, benefits and template details.'}</label>{error&&<p role="alert" className="ops-client-error">{error}</p>}<div className="ops-actions"><button className="ops-btn" disabled={busy} onClick={()=>{setStage(null);setReviewed(false);}}>Choose another file</button><button className="ops-btn primary" disabled={busy||!reviewed} onClick={publish}>{busy?'Publishing…':'Publish template'}</button></div></div>:<form className="ops-pad ops-upload-template-form" onSubmit={upload}><div className="ops-admin-grid"><label>Plan family<input name="family" defaultValue={existing?.family} required minLength={2} maxLength={100}/></label><label>Variant<input name="variant" defaultValue={existing?.variant||'Standard'} required minLength={2} maxLength={100}/></label>{!moa&&<><label>Sector<select name="sector" defaultValue={existing?.sector||'All'}><option value="All">All sectors</option><option value="Government">Government / DepEd</option></select></label><label>Premium schedules in source<select name="annualOnly" defaultValue={String(existing?.annualOnly??true)}><option value="true">Annual only</option><option value="false">Annual and semiannual</option></select></label></>}</div><label>Source notes / limitations<textarea name="warnings" defaultValue={existing?.warnings.join('\n')} maxLength={5000} rows={3}/></label>{moa&&<><label>Description shown to Division Heads and SOAs<textarea name="description" defaultValue={existing?.description} maxLength={400} rows={2}/></label><fieldset className="ops-moa-pairing"><legend>Used for proposals</legend>{proposals.filter(item=>item.active).map(item=><label className="ops-check" key={item.id}><input type="checkbox" checked={paired.includes(item.id)} onChange={e=>setPaired(e.target.checked?[...paired,item.id]:paired.filter(id=>id!==item.id))}/>{item.name}</label>)}</fieldset></>}<label>Word template<input type="file" name="file" accept=".docx" required/></label><details><summary>Supported autofill placeholders</summary>{moa?<p>[ACCOUNT NAME], [Address], [SIGNATORY], [Designation], [Effective date], [Signing month]. Signatures, witness lines and the notary block stay blank.</p>:<p>[Date], [Client], [Position], [Account name], [Address], [Agent name], [CP number]. Existing supported equivalents also work. Phone slots use the national number; include (+63) in the template.</p>}<p>Use a .docx up to 15 MB with embedded images. Remove external links, macros and attached objects.</p></details>{error&&<p role="alert" className="ops-client-error">{error}</p>}<div className="ops-actions"><button className="ops-btn primary" disabled={busy}><Upload size={16}/>{busy?'Checking and preparing preview…':'Upload & preview'}</button></div></form>}</Modal>;
}

type Health={checkedAt:string;durationMs:number;services:{name:string;state:string;detail:string}[]};
export function AdminMonitoring(){
  const [health,setHealth]=useState<Health|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState('');
  async function check(probe=false){setBusy(true);setError('');try{setHealth(await api<Health>(probe?'monitoring-check':'monitoring',probe?{}:undefined));}catch(e){setError((e as Error).message);}finally{setBusy(false);}}
  useEffect(()=>{let active=true;void api<Health>('monitoring').then(value=>{if(active)setHealth(value);}).catch(error=>{if(active)setError((error as Error).message);});return()=>{active=false;};},[]);
  return <><div className="ops-heading"><div><h1>Monitoring</h1><p>Service connectivity · Admin only</p></div><div className="ops-health-controls">{health&&<small>Last checked {manilaTime(health.checkedAt)}</small>}<button className="ops-btn secondary" disabled={busy} onClick={()=>check(true)}><RefreshCw size={16} className={busy?'ops-spin':''}/>{busy?'Checking services…':'Run connectivity checks'}</button></div></div>{error&&<p className="ops-message amber" role="alert">{error}</p>}{!health&&!error&&<SkeletonCards label="Checking services…" count={4} height={120}/>}{health&&<><div className="ops-health-grid">{health.services.map(service=><section className={'ops-card ops-health-card '+service.state} key={service.name}>{service.state==='healthy'?<CheckCircle2 size={25}/>:service.state==='offline'?<XCircle size={25}/>:<Server size={25}/>}<div><h2>{service.name}</h2><b>{service.state==='healthy'?'Connected':service.state==='available'?'Ready for check':service.state==='simulated'?'Test mode':'Needs attention'}</b><p>{service.detail}</p></div></section>)}</div></>}<StoredFiles/></>;
}

type Sweep={scannedAt?:string;total:number;unused:number;ready:number;byFolder:Record<string,number>;readyAt?:string;lastDelete?:{at:string;deleted:number};deleted?:number};
export type SweepView=Sweep;
/** Unused stored files: scan, wait 24 hours, then delete only what is still unused (lib/operations/file-sweep.ts).
 * Also the IT console's Storage & files screen: `onChange` hands it each answer, `inConsole` leaves out the counts line it shows itself, and a new `refreshKey` reads the state again.
 * Requests go through useItApi(): the plain api() in the staff app, the console's sign-out-on-401 helper inside the console. */
export function StoredFiles({onChange,inConsole=false,refreshKey}:{onChange?:(sweep:Sweep)=>void;inConsole?:boolean;refreshKey?:number}={}){
  const request=useItApi(),changed=useRef(onChange);useEffect(()=>{changed.current=onChange;});
  const [sweep,setSweep]=useState<Sweep|null>(null),[busy,setBusy]=useState(''),[error,setError]=useState(''),[confirm,setConfirm]=useState(false);
  useEffect(()=>{let active=true;void request<Sweep>('stored-files').then(value=>{if(active){setSweep(value);setError('');changed.current?.(value);}}).catch(e=>{if(active)setError((e as Error).message);});return()=>{active=false;};},[request,refreshKey]);
  async function run(kind:'scan'|'delete'){setBusy(kind);setError('');try{const result=await request<Sweep>('stored-files/'+kind,{});setSweep(result);changed.current?.(result);if(kind==='delete')toast.success(result.deleted+' unused '+(result.deleted===1?'file':'files')+' deleted.');}catch(e){setError((e as Error).message);}finally{setBusy('');setConfirm(false);}}
  const folders=sweep?Object.entries(sweep.byFolder).sort((a,b)=>b[1]-a[1]):[];
  return <section className="ops-card" aria-labelledby="stored-files-title"><div className="ops-pad">
    <h2 id="stored-files-title">Unused stored files</h2>
    <p>Files that no record points to, for example left over when an upload stopped part-way. A file is deleted only if a scan at least 24 hours earlier also found it unused, and it is still unused when you delete.</p>
    {error&&<p className="ops-message amber" role="alert">{error}</p>}
    {inConsole?null:sweep?.scannedAt?<p><b>{sweep.unused}</b> of {sweep.total} stored files unused · scanned {manilaTime(sweep.scannedAt)}{folders.length>0&&<> · {folders.map(([folder,count])=>folder+' '+count).join(', ')}</>}</p>:<p>Not scanned yet.</p>}
    {sweep&&sweep.unused>0&&<p>{sweep.ready>0?<>{sweep.ready} can be deleted now.</>:sweep.readyAt?<>They can be deleted from {manilaTime(sweep.readyAt)}, if they are still unused then.</>:null}</p>}
    {sweep?.lastDelete&&<p className="ops-muted">Last deleted: {sweep.lastDelete.deleted} on {manilaTime(sweep.lastDelete.at)}.</p>}
    <div className="ops-actions"><button className="ops-btn secondary" disabled={!!busy} onClick={()=>run('scan')}><RefreshCw size={16} className={busy==='scan'?'ops-spin':''}/>{busy==='scan'?'Scanning…':'Scan stored files'}</button>{sweep&&sweep.ready>0&&<button className="ops-btn danger" disabled={!!busy} onClick={()=>setConfirm(true)}>Delete {sweep.ready} unused {sweep.ready===1?'file':'files'}…</button>}</div>
  </div>
  {confirm&&sweep&&<Modal title="Delete unused files" onClose={()=>setConfirm(false)}><div className="ops-pad"><p>This permanently deletes up to {sweep.ready} stored {sweep.ready===1?'file':'files'} that no record points to. They are checked again first, and anything a record now uses is kept. This cannot be undone.</p><div className="ops-actions"><button className="ops-btn" disabled={!!busy} onClick={()=>setConfirm(false)}>Cancel</button><button className="ops-btn danger" disabled={!!busy} onClick={()=>run('delete')}>{busy==='delete'?'Deleting…':'Delete files'}</button></div></div></Modal>}
  </section>;
}

function MoaTemplates({proposals}:{proposals:CatalogTemplate[]}){
  const [list,setList]=useState<CatalogTemplate[]|null>(null),[loadError,setLoadError]=useState(''),[target,setTarget]=useState<CatalogTemplate|null|undefined>(undefined),[showRetired,setShowRetired]=useState(false);
  const load=async()=>{try{setList((await api<{templates:CatalogTemplate[]}>('moa-templates')).templates);setLoadError('');}catch(e){setLoadError((e as Error).message);}};
  useEffect(()=>{let live=true;api<{templates:CatalogTemplate[]}>('moa-templates').then(result=>{if(live)setList(result.templates);},e=>{if(live)setLoadError((e as Error).message);});return()=>{live=false;};},[]);
  const names=new Map(proposals.map(item=>[item.id,item.name]));
  return <section className="ops-moa-templates" aria-labelledby="moa-templates-title"><div className="ops-heading"><div><h2 id="moa-templates-title">MOA templates</h2><p>{list?list.filter(item=>item.active).length+' available MOA templates · Division Heads and SOAs see only the names and descriptions.':'Loading MOA templates…'}</p></div><button className="ops-btn primary" onClick={()=>setTarget(null)}><Plus size={16}/>Add MOA template</button></div>{loadError&&<p role="alert" className="ops-client-error">{loadError}</p>}<div className="ops-admin-filter"><label className="ops-check"><input type="checkbox" checked={showRetired} onChange={e=>setShowRetired(e.target.checked)}/>Show retired MOA templates</label></div><div className="ops-template-library">{(list||[]).filter(item=>showRetired||item.active).map(item=><section className="ops-card" key={item.id}><div className="ops-card-head"><div><h2>{item.name}</h2><p>{item.sourceId} · {item.active?'Available':'Retired'}</p></div><button className="ops-btn" onClick={()=>setTarget(item)}><Upload size={15}/>Upload updated version</button></div><div className="ops-pad"><p>{item.sourceName}</p>{item.description&&<p>{item.description}</p>}<p>Used for proposals: {(item.proposalTemplateIds||[]).length?(item.proposalTemplateIds||[]).map(id=>names.get(id)||id).join(', '):'None'}</p><div className="ops-inline-actions"><a className="ops-link" href={endpoint+'/source/'+item.id}><Download size={15}/>Word template</a><button className="ops-link" onClick={async()=>{try{await api('template-active',{id:item.id,kind:'moa',expectedHash:item.sourceHash,active:!item.active});await load();}catch(e){toast.error((e as Error).message);}}}>{item.active?'Retire template':'Make available'}</button></div></div></section>)}</div>{target!==undefined&&<TemplateUpload kind="moa" proposals={proposals} existing={target} onClose={()=>setTarget(undefined)} onRefresh={load}/>}</section>;
}
