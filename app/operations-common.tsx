'use client';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Eye, EyeOff, Inbox, X } from 'lucide-react';
import type { MoaStatus, Staff, WorkflowStatus } from '@/lib/operations/types';
import { hasActiveMoa } from '@/lib/operations/moa-state';
export const endpoint='/api/operations';
/** Files over this size skip the app's 4.5 MB request limit online: they go straight to private storage (see lib/operations/large-files.ts). */
const DIRECT_UPLOAD_LIMIT=4*1024*1024;
async function sendLargeFiles(form:FormData):Promise<FormData>{
 if(![...form.values()].some(value=>value instanceof File&&value.size>DIRECT_UPLOAD_LIMIT))return form;
 const out=new FormData();
 for(const [name,value] of form.entries()){
  if(!(value instanceof File)||value.size<=DIRECT_UPLOAD_LIMIT){out.append(name,value);continue;}
  const start=await api<{mode:'form'}|{mode:'signed';id:string;url:string}>('uploads/start',{name:value.name,size:value.size,...(value.type?{type:value.type}:{})});
  if(start.mode==='form'){out.append(name,value);continue;} // this computer: no request limit, so the file goes with the form
  let put:Response;try{put=await fetch(start.url,{method:'PUT',body:value,headers:{'Content-Type':value.type||'application/octet-stream','x-upsert':'false'}});}catch{throw new Error('We could not upload the file. Check your connection and try again.');}
  if(!put.ok)throw new Error('We could not upload the file. Please try again.');
  out.append(name+'__upload',start.id);out.append(name+'__name',value.name);
 }
 return out;
}
export async function api<T>(path:string,body?:unknown):Promise<T>{
 if(body instanceof FormData)body=await sendLargeFiles(body);
 let response:Response;try{response=await fetch(endpoint+'/'+path,{method:body===undefined?'GET':'POST',headers:body instanceof FormData?undefined:body===undefined?undefined:{'Content-Type':'application/json'},body:body===undefined?undefined:body instanceof FormData?body:JSON.stringify(body),cache:'no-store'});}catch{throw new Error('We could not connect. Check your connection and try again.');}
 let result:T & {error?:string};try{result=await response.json();}catch{throw Object.assign(new Error('We could not read the response. Please try again.'),{status:response.status});}
 if(!response.ok)throw Object.assign(new Error(result.error||'We could not complete this request. Please try again.'),{status:response.status});return result;
}
export const staffName=(users:Staff[],id:string)=>users.find(u=>u.id===id)?.name||id;
/** The Division Head / SOA who filed an inquiry, under their name: "Division 4 · SOA" (PO 2026-12-11: "Filed by" replaces "Owner"). */
export const filedByDetail=(person:Pick<Staff,'role'|'division'>)=>(person.division||'No division')+' · '+(person.role==='SOA'?'SOA':person.role==='DivisionHead'?'Division Head':person.role);
export const initials=(name:string)=>name.split(' ').map(w=>w[0]).slice(0,2).join('');
/** Owner/staff-facing name of a workflow status: a released proposal reads "Released" (the stored status stays "Sent"). */
export const statusLabel=(value:string)=>value==='Sent'?'Released':value==='Sent today'?'Released today':value;
/** `expired`: a released proposal whose protection has ended reads "Expired" (Archives › Expired, PO 2026-12-11); the stored status stays Sent. */
/** MOA status badge tones, matching the proposal statuses they mirror. */
const MOA_TONE:Record<MoaStatus,string>={'Not requested':'slate','MOA requested':'blue','Preparing MOA':'preparing','MOA awaiting approval':'purple','MOA needs correction':'red','MOA revision requested':'amber','MOA released':'green'};
export function MoaStatusBadge({value}:{value:MoaStatus}){return <span className={'ops-badge '+MOA_TONE[value]}><span className="ops-dot"/>{value}</span>;}
/** `moa`: while an MOA is active the row reads its MOA status (the released proposal is final meanwhile), never "Released" or "Expired". */
export function Status({value,expired=false,moa}:{value:WorkflowStatus;expired?:boolean;moa?:MoaStatus}){if(hasActiveMoa({moaStatus:moa}))return <MoaStatusBadge value={moa!}/>;if(expired)return <span className="ops-badge slate"><span className="ops-dot"/>Expired</span>;const tone=value==='Needs correction'?'red':value==='Revision requested'?'amber':value==='Preparing proposal'?'preparing':value==='New inquiry'?'blue':value==='Sent'?'green':['Awaiting approval','Supervisor editing'].includes(value)?'purple':value.includes('failed')||value==='Waiting for agent details'?'amber':'slate';return <span className={'ops-badge '+tone}><span className="ops-dot"/>{statusLabel(value)}</span>;}
export function Modal({title,onClose,children,wide=false,drawer=false}:{title:string;onClose:()=>void;children:React.ReactNode;wide?:boolean;drawer?:boolean}){
  const dialog=useRef<HTMLElement>(null),close=useRef(onClose);useLayoutEffect(()=>{close.current=onClose;});
  useEffect(()=>{
    const previous=document.activeElement as HTMLElement|null,overflow=document.body.style.overflow;
    document.body.style.overflow='hidden';
    const focusable=()=>[...dialog.current!.querySelectorAll<HTMLElement>('button:not(:disabled), a[href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex="0"]')].filter(element=>element.getClientRects().length>0);
    focusable()[0]?.focus();
    const handler=(e:KeyboardEvent)=>{if(e.key==='Escape'){e.preventDefault();close.current();}if(e.key==='Tab'){const items=focusable(),first=items[0],last=items.at(-1);if(e.shiftKey&&(document.activeElement===first||!dialog.current?.contains(document.activeElement))){e.preventDefault();last?.focus();}else if(!e.shiftKey&&(document.activeElement===last||!dialog.current?.contains(document.activeElement))){e.preventDefault();first?.focus();}}};
    document.addEventListener('keydown',handler);return()=>{document.removeEventListener('keydown',handler);document.body.style.overflow=overflow;if(previous?.isConnected)previous.focus();};
  },[]);
  return <div className={'ops-modal-backdrop'+(drawer?' ops-drawer-backdrop':'')} onClick={onClose}><section ref={dialog} role="dialog" aria-modal="true" aria-label={title} className={'ops-modal'+(wide?' ops-modal-wide':'')+(drawer?' ops-workspace-drawer':'')} onClick={e=>e.stopPropagation()}><div className="ops-card-head"><h2>{title}</h2><button className="ops-icon" aria-label="Close dialog" onClick={onClose}><X size={20}/></button></div>{children}</section></div>;
}
export function Empty({text,hint='New inquiries and updates will appear here.'}:{text:string;hint?:string}){return <div className="ops-empty"><Inbox size={28}/><h3>{text}</h3><p>{hint}</p></div>;}

/** A password field with a show/hide toggle. The toggle never changes the field's autocomplete hint. */
export function PasswordInput(props:Omit<React.InputHTMLAttributes<HTMLInputElement>,'type'>){const [shown,setShown]=useState(false);return <span className="ops-password"><input {...props} type={shown?'text':'password'} spellCheck={false} autoCapitalize="none"/><button type="button" className="ops-password-toggle" aria-label={shown?'Hide password':'Show password'} aria-pressed={shown} onClick={()=>setShown(s=>!s)}>{shown?<EyeOff size={17} aria-hidden="true"/>:<Eye size={17} aria-hidden="true"/>}</button></span>;}
