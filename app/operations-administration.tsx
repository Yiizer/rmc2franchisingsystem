'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, CheckCircle2, ChevronDown, Copy, Download, FileText, Plus, RefreshCw, Search, Server, Upload, XCircle } from 'lucide-react';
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
  const [kind,setKind]=useState<'proposal'|'moa'>('proposal');
  const [status,setStatus]=useState<'active'|'retired'>('active');
  const [family,setFamily]=useState('all');
  const [query,setQuery]=useState('');
  const [openHistory,setOpenHistory]=useState('');
  const [target,setTarget]=useState<{kind:'proposal'|'moa';existing:CatalogTemplate|null}|null>(null);
  const [versions,setVersions]=useState<{id:string;templateId:string;hash:string;at:string;state:string}[]>([]);
  const [historyLoaded,setHistoryLoaded]=useState(false);
  const [moaList,setMoaList]=useState<CatalogTemplate[]|null>(null);
  const [moaError,setMoaError]=useState('');

  const loadMoas=async()=>{try{setMoaList((await api<{templates:CatalogTemplate[]}>('moa-templates')).templates);setMoaError('');}catch(e){setMoaError((e as Error).message);}};
  useEffect(()=>{let live=true;api<{templates:CatalogTemplate[]}>('moa-templates').then(result=>{if(live)setMoaList(result.templates);},e=>{if(live)setMoaError((e as Error).message);});return()=>{live=false;};},[]);

  async function toggleHistory(id:string){
    const next=openHistory===id?'':id;
    setOpenHistory(next);
    if(next&&!historyLoaded){
      try{setVersions((await api<{versions:typeof versions}>('template-history')).versions);setHistoryLoaded(true);}
      catch(e){toast.error((e as Error).message);}
    }
  }

  const proposalNames=useMemo(()=>new Map(templates.map(item=>[item.id,item.name])),[templates]);
  const propActiveCount=templates.filter(t=>t.active).length;
  const propRetiredCount=templates.length-propActiveCount;
  const moaItems=useMemo(()=>moaList||[],[moaList]);
  const moaActiveCount=moaItems.filter(t=>t.active).length;
  const moaRetiredCount=moaItems.length-moaActiveCount;

  const statusFilteredProps=useMemo(()=>templates.filter(t=>status==='active'?t.active:!t.active),[templates,status]);
  const families=useMemo(()=>{
    const map=new Map<string,number>();
    for(const t of statusFilteredProps){const key=t.family||'Other';map.set(key,(map.get(key)||0)+1);}
    return [...map.entries()];
  },[statusFilteredProps]);
  const activeFamily=family==='all'||families.some(([name])=>name===family)?family:'all';

  const needle=query.trim().toLowerCase();
  const visibleProps=useMemo(()=>statusFilteredProps.filter(t=>{
    if(activeFamily!=='all'&&(t.family||'Other')!==activeFamily)return false;
    if(!needle)return true;
    return [t.name,t.family,t.variant,t.sourceId,t.sourceName].some(v=>(v||'').toLowerCase().includes(needle));
  }),[statusFilteredProps,activeFamily,needle]);

  const visibleMoas=useMemo(()=>moaItems.filter(t=>{
    if(status==='active'?!t.active:t.active)return false;
    if(!needle)return true;
    return [t.name,t.family,t.variant,t.sourceId,t.sourceName,t.description].some(v=>(v||'').toLowerCase().includes(needle));
  }),[moaItems,status,needle]);

  const toggleActive=async(item:CatalogTemplate,itemKind:'proposal'|'moa')=>{
    try{
      await api('template-active',{id:item.id,...(itemKind==='moa'?{kind:'moa'}:{}),expectedHash:item.sourceHash,active:!item.active});
      if(itemKind==='moa')await loadMoas(); else await onRefresh();
      toast.success(item.active?'Template retired':'Template made available');
    }catch(e){toast.error((e as Error).message);}
  };

  return <div className="ops-tpl-page">
    <div className="ops-heading">
      <div>
        <h1>Templates</h1>
        <p>Manage proposal and MOA Word templates · Previous proposals retain their saved versions.</p>
      </div>
      <button className="ops-btn primary" onClick={()=>setTarget({kind,existing:null})}>
        <Plus size={16} aria-hidden="true"/>{kind==='proposal'?'Add proposal template':'Add MOA template'}
      </button>
    </div>

    <div className="ops-card ops-tpl-toolbar-card">
      <div className="ops-acct-bar">
        <div className="ops-acct-tabs" role="tablist" aria-label="Template type">
          <button type="button" role="tab" aria-selected={kind==='proposal'} className={kind==='proposal'?'active':''} onClick={()=>{setKind('proposal');setQuery('');}}>
            Proposal templates<span className="ops-acct-count">{propActiveCount}</span>
          </button>
          <button type="button" role="tab" aria-selected={kind==='moa'} className={kind==='moa'?'active':''} onClick={()=>{setKind('moa');setQuery('');}}>
            MOA templates<span className="ops-acct-count">{moaList?moaActiveCount:'…'}</span>
          </button>
        </div>
        <div className="ops-acct-filters">
          <div className="ops-tpl-seg" role="group" aria-label="Availability">
            <button type="button" className={status==='active'?'is-active':''} aria-pressed={status==='active'} onClick={()=>setStatus('active')}>
              Active ({kind==='proposal'?propActiveCount:moaActiveCount})
            </button>
            <button type="button" className={status==='retired'?'is-active':''} aria-pressed={status==='retired'} onClick={()=>setStatus('retired')}>
              Retired ({kind==='proposal'?propRetiredCount:moaRetiredCount})
            </button>
          </div>
          <label className="ops-acct-search">
            <Search size={15} aria-hidden="true"/>
            <span className="sr-only">Search templates</span>
            <input type="search" value={query} maxLength={100} placeholder="Search family, code, file…" onChange={e=>setQuery(e.target.value)}/>
          </label>
        </div>
      </div>

      {kind==='proposal'&&families.length>1&&(
        <div className="ops-tpl-chips" role="group" aria-label="Filter by plan family">
          <button type="button" className={'ops-tpl-chip'+(activeFamily==='all'?' is-active':'')} aria-pressed={activeFamily==='all'} onClick={()=>setFamily('all')}>
            All <b>{statusFilteredProps.length}</b>
          </button>
          {families.map(([name,count])=>(
            <button key={name} type="button" className={'ops-tpl-chip'+(activeFamily===name?' is-active':'')} aria-pressed={activeFamily===name} onClick={()=>setFamily(name)}>
              {name} <b>{count}</b>
            </button>
          ))}
        </div>
      )}
    </div>

    {kind==='proposal'&&(
      visibleProps.length===0
        ? <div className="ops-card ops-acct-empty">
            <b>{needle?'No matching proposal templates':status==='retired'?'No retired proposal templates':'No active proposal templates'}</b>
            <span>{needle?'Try a different family, code, or filename.':status==='retired'?'Retired templates stay archived here for reference.':'Add your first proposal Word template.'}</span>
            {(needle||activeFamily!=='all')&&<button type="button" className="ops-btn" onClick={()=>{setQuery('');setFamily('all');}}>Clear filters</button>}
          </div>
        : <div className="ops-tpl-grid">
            {visibleProps.map(template=>{
              const histOpen=openHistory===template.id;
              const tplVersions=versions.filter(v=>v.templateId===template.id);
              const isGov=template.sector==='Government';
              return <article className={'ops-card ops-tpl-card'+(template.active?'':' is-retired')} key={template.id}>
                <div className="ops-tpl-head">
                  <div className="ops-tpl-titles">
                    <h2>{template.family||template.name}</h2>
                    <p>{template.variant||'Standard'}</p>
                  </div>
                  <span className="ops-tpl-code">{template.sourceId}</span>
                </div>
                <div className="ops-tpl-tags">
                  <span className={'ops-tpl-tag '+(isGov?'is-gov':'is-all')}>{isGov?'Gov / DepEd':'All sectors'}</span>
                  <span className="ops-tpl-tag">{template.annualOnly?'Annual only':'Annual & semiannual'}</span>
                  {!template.active&&<span className="ops-tpl-tag is-off">Retired</span>}
                </div>
                <div className="ops-tpl-file" title={template.sourceName}>
                  <FileText size={13} aria-hidden="true"/><span>{template.sourceName}</span>
                </div>
                <div className="ops-tpl-foot">
                  <button type="button" className="ops-tpl-link" aria-expanded={histOpen} onClick={()=>void toggleHistory(template.id)}>
                    History &amp; notes<ChevronDown size={13} className={histOpen?'ops-tpl-rot':''} aria-hidden="true"/>
                  </button>
                  <div className="ops-tpl-acts">
                    <a className="ops-tpl-link" href={endpoint+'/source/'+template.id}><Download size={13} aria-hidden="true"/>.docx</a>
                    <button type="button" className="ops-btn ops-tpl-btn" onClick={()=>setTarget({kind:'proposal',existing:template})}><Upload size={13} aria-hidden="true"/>Upload</button>
                    <button type="button" className="ops-tpl-link muted" onClick={()=>void toggleActive(template,'proposal')}>{template.active?'Retire':'Restore'}</button>
                  </div>
                </div>
                {histOpen&&(
                  <div className="ops-tpl-drawer">
                    <p><b>Current source:</b> <code>{template.sourceHash.slice(0,16)}</code></p>
                    {tplVersions.map(v=><p key={v.id}>{manilaTime(v.at)} · {v.state} · <code>{v.hash.slice(0,16)}</code></p>)}
                    {template.warnings.map(note=><p key={note}>{note}</p>)}
                  </div>
                )}
              </article>;
            })}
          </div>
    )}

    {kind==='moa'&&(
      <>
        {moaError&&<p role="alert" className="ops-message amber">{moaError}</p>}
        {!moaList&&!moaError
          ? <SkeletonCards label="Loading MOA templates…" count={2} height={150}/>
          : visibleMoas.length===0
            ? <div className="ops-card ops-acct-empty">
                <b>{needle?'No matching MOA templates':status==='retired'?'No retired MOA templates':'No MOA templates yet'}</b>
                <span>{needle?'Try a different name or filename.':status==='retired'?'Retired MOA templates will appear here.':'Add an MOA Word template so Division Heads and SOAs can request it.'}</span>
                {needle&&<button type="button" className="ops-btn" onClick={()=>setQuery('')}>Clear search</button>}
              </div>
            : <div className="ops-tpl-grid">
                {visibleMoas.map(item=>(
                  <article className={'ops-card ops-tpl-card'+(item.active?'':' is-retired')} key={item.id}>
                    <div className="ops-tpl-head">
                      <div className="ops-tpl-titles">
                        <h2>{item.family||item.name}</h2>
                        <p>{item.variant||'Standard'}</p>
                      </div>
                      <span className="ops-tpl-code">{item.sourceId}</span>
                    </div>
                    {item.description&&<p className="ops-tpl-desc">{item.description}</p>}
                    <div className="ops-tpl-file" title={item.sourceName}>
                      <FileText size={13} aria-hidden="true"/><span>{item.sourceName}</span>
                    </div>
                    <div className="ops-tpl-paired">
                      <span>Used for:</span>
                      {(item.proposalTemplateIds||[]).length
                        ? (item.proposalTemplateIds||[]).map(id=><span key={id} className="ops-tpl-tag is-paired">{proposalNames.get(id)||id}</span>)
                        : <span className="ops-tpl-tag">None paired</span>}
                    </div>
                    <div className="ops-tpl-foot">
                      <a className="ops-tpl-link" href={endpoint+'/source/'+item.id}><Download size={13} aria-hidden="true"/>Word template</a>
                      <div className="ops-tpl-acts">
                        <button type="button" className="ops-btn ops-tpl-btn" onClick={()=>setTarget({kind:'moa',existing:item})}><Upload size={13} aria-hidden="true"/>Upload</button>
                        <button type="button" className="ops-tpl-link muted" onClick={()=>void toggleActive(item,'moa')}>{item.active?'Retire':'Restore'}</button>
                      </div>
                    </div>
                  </article>
                ))}
              </div>}
      </>
    )}

    {target&&<TemplateUpload kind={target.kind} existing={target.existing} proposals={templates} onClose={()=>setTarget(null)} onRefresh={target.kind==='moa'?loadMoas:onRefresh}/>}
  </div>;
}
function TemplateUpload({existing,onClose,onRefresh,kind='proposal',proposals=[]}:{existing:CatalogTemplate|null;onClose:()=>void;onRefresh:()=>Promise<void>;kind?:'proposal'|'moa';proposals?:CatalogTemplate[]}){
  const moa=kind==='moa',[paired,setPaired]=useState<string[]>(existing?.proposalTemplateIds||[]);
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[stage,setStage]=useState<{id:string;template:CatalogTemplate;pages:number}|null>(null),[reviewed,setReviewed]=useState(false);
  async function upload(event:React.FormEvent<HTMLFormElement>){event.preventDefault();setBusy(true);setError('');try{const form=new FormData(event.currentTarget);form.set('templateId',existing?.id||'');if(moa){form.set('kind','moa');form.set('sector','All');form.set('annualOnly','false');form.set('proposalTemplateIds',paired.join(','));}form.set('expectedHash',existing?.sourceHash||'');setStage(await api('template-upload',form));}catch(e){setError((e as Error).message);}finally{setBusy(false);}}
  async function publish(){setBusy(true);setError('');try{await api('template-publish',{id:stage!.id,reviewed,...(moa?{kind:'moa'}:{})});await onRefresh();toast.success('Template published');onClose();}catch(e){setError((e as Error).message);}finally{setBusy(false);}}
  return <Modal title={existing?'Upload updated template':moa?'Add MOA template':'Add proposal template'} wide onClose={()=>{if(!busy)onClose();}}>{stage?<div className="ops-pad"><h2>{stage.template.name}</h2><p>{stage.pages} pages · Review the exact uploaded layout.</p><SavedProposalPdf src={endpoint+'/template-stage/'+stage.id} title="Uploaded template preview"/><label className="ops-check"><input type="checkbox" checked={reviewed} onChange={e=>setReviewed(e.target.checked)}/>{moa?'I checked the blanks, the parties and the terms in this MOA file.':'I reviewed the layout, rates, benefits and template details.'}</label>{error&&<p role="alert" className="ops-client-error">{error}</p>}<div className="ops-actions"><button className="ops-btn" disabled={busy} onClick={()=>{setStage(null);setReviewed(false);}}>Choose another file</button><button className="ops-btn primary" disabled={busy||!reviewed} onClick={publish}>{busy?'Publishing…':'Publish template'}</button></div></div>:<form className="ops-pad ops-acct-modal ops-upload-template-form" onSubmit={upload}>
    <div className="ops-acct-grid">
      <div className="ops-acct-field"><div className="ops-acct-field-top"><label htmlFor="tpl-family">Plan family <span className="ops-acct-req" aria-hidden="true">*</span></label></div><input id="tpl-family" name="family" defaultValue={existing?.family} required minLength={2} maxLength={100} placeholder="e.g. BureauHealth 7K & 5K" disabled={busy}/></div>
      <div className="ops-acct-field"><div className="ops-acct-field-top"><label htmlFor="tpl-variant">Variant <span className="ops-acct-req" aria-hidden="true">*</span></label></div><input id="tpl-variant" name="variant" defaultValue={existing?.variant||'Standard'} required minLength={2} maxLength={100} placeholder="e.g. Standard" disabled={busy}/></div>
      {!moa&&<>
        <div className="ops-acct-field"><div className="ops-acct-field-top"><label htmlFor="tpl-sector">Sector</label></div><select id="tpl-sector" name="sector" defaultValue={existing?.sector||'All'} disabled={busy}><option value="All">All sectors</option><option value="Government">Government / DepEd</option></select></div>
        <div className="ops-acct-field"><div className="ops-acct-field-top"><label htmlFor="tpl-sched">Premium schedules in source</label></div><select id="tpl-sched" name="annualOnly" defaultValue={String(existing?.annualOnly??true)} disabled={busy}><option value="true">Annual only</option><option value="false">Annual and semiannual</option></select></div>
      </>}
    </div>
    <div className="ops-acct-field"><div className="ops-acct-field-top"><label htmlFor="tpl-notes">Source notes / limitations</label><span className="ops-acct-opt">Optional</span></div><textarea id="tpl-notes" name="warnings" defaultValue={existing?.warnings.join('\n')} maxLength={5000} rows={3} disabled={busy}/></div>
    {moa&&<>
      <div className="ops-acct-field"><div className="ops-acct-field-top"><label htmlFor="tpl-desc">Description shown to Division Heads and SOAs</label></div><textarea id="tpl-desc" name="description" defaultValue={existing?.description} maxLength={400} rows={2} disabled={busy}/></div>
      <fieldset className="ops-moa-pairing"><legend>Used for proposals</legend>{proposals.filter(item=>item.active).map(item=><label className="ops-check" key={item.id}><input type="checkbox" checked={paired.includes(item.id)} disabled={busy} onChange={e=>setPaired(e.target.checked?[...paired,item.id]:paired.filter(id=>id!==item.id))}/>{item.name}</label>)}</fieldset>
    </>}
    <div className="ops-acct-field"><div className="ops-acct-field-top"><label htmlFor="tpl-file">Word template (.docx) <span className="ops-acct-req" aria-hidden="true">*</span></label></div><input id="tpl-file" type="file" name="file" accept=".docx" required disabled={busy}/></div>
    <details className="ops-tpl-placeholders"><summary>Supported autofill placeholders</summary>{moa?<p>[ACCOUNT NAME], [Address], [SIGNATORY], [Designation], [Effective date], [Signing month]. Signatures, witness lines and the notary block stay blank.</p>:<p>[Date], [Client], [Position], [Account name], [Address], [Agent name], [CP number]. Existing supported equivalents also work. Phone slots use the national number; include (+63) in the template.</p>}<p>Use a .docx up to 15 MB with embedded images. Remove external links, macros and attached objects.</p></details>
    {error&&<p role="alert" className="ops-client-error">{error}</p>}
    <div className="ops-actions"><button type="button" className="ops-btn" disabled={busy} onClick={onClose}>Cancel</button><button className="ops-btn primary" disabled={busy}><Upload size={16} aria-hidden="true"/>{busy?'Checking and preparing preview…':'Upload & preview'}</button></div>
  </form>}</Modal>;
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
