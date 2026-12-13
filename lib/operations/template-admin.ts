import { randomUUID, createHash } from 'node:crypto';
import path from 'node:path';
import PizZip from 'pizzip';
import { DOMParser } from '@xmldom/xmldom';
import { z } from 'zod';
import { AppError, catalog, db, moaCatalog, transaction } from './database';
import { MOA_PLACEHOLDERS } from './moa-documents';
import { MIME, deleteQuietly, files, putContentAddressed } from './file-store';
import { pdfFromDocx } from './document-renderer';
import { securityEvent } from './accounts';
import { logHealth } from './health-log';
import type { CatalogTemplate, Staff } from './types';
import { canManageTemplates } from './permissions';

const W='http://schemas.openxmlformats.org/wordprocessingml/2006/main';
function admin(user:Staff){if(!canManageTemplates(user))throw new AppError('Only the Head can manage proposal templates.',403);}
type StagedTemplate={template:CatalogTemplate;expectedHash:string|null;pdf:string;pages:number};
const metadata=z.object({templateId:z.string().max(100).default(''),expectedHash:z.string().max(64).default(''),family:z.string().trim().min(2).max(100),variant:z.string().trim().min(2).max(100),sector:z.enum(['Government','All']),annualOnly:z.enum(['true','false']),warnings:z.string().max(5000).default(''),kind:z.enum(['proposal','moa']).default('proposal'),proposalTemplateIds:z.string().max(500).default(''),description:z.string().trim().max(400).default('')});
export async function stageTemplate(user:Staff,form:FormData){
  admin(user);const body=metadata.parse(Object.fromEntries(form)),file=form.get('file');
  if(!(file instanceof File)||!file.name.toLowerCase().endsWith('.docx')||!file.size||file.size>15*1024*1024)throw new AppError('Upload a Word .docx template up to 15 MB.');
  const moa=body.kind==='moa',list=moa?await moaCatalog():await catalog();
  const existing=body.templateId?list.find(template=>template.id===body.templateId):undefined;
  const pairedIds=moa?[...new Set(body.proposalTemplateIds.split(',').map(value=>value.trim()).filter(Boolean))]:[];
  if(moa){const known=new Set((await catalog()).map(template=>template.id));if(pairedIds.some(value=>!known.has(value)))throw new AppError('Choose existing proposal templates for "Used for proposals".');}
  if(body.templateId&&(!existing||existing.sourceHash!==body.expectedHash))throw new AppError('This template changed. Reload before uploading its replacement.',409);
  const bytes=Buffer.from(await file.arrayBuffer());let zip:PizZip;
  try{zip=new PizZip(bytes);}catch{throw new AppError('The uploaded file is not a readable Word document.');}
  const entries=Object.values(zip.files),names=Object.keys(zip.files);let total=0;
  if(entries.length>1200||!zip.file('word/document.xml')||!zip.file('[Content_Types].xml'))throw new AppError('Use a standard Word .docx document.');
  for(const entry of entries){
    const size=(entry as unknown as {_data?:{uncompressedSize?:number}})._data?.uncompressedSize||0;total+=size;
    if(size>20*1024*1024||total>80*1024*1024||entry.name.includes('..')||entry.name.startsWith('/')||entry.name.includes('\\'))throw new AppError('The document contains unsupported or oversized content.');
  }
  if(names.some(name=>/vbaProject|embeddings\/|activeX\/|altChunk/i.test(name)))throw new AppError('Remove macros, embedded files and active content before uploading.');
  const paragraphs:string[]=[];
  for(const name of names.filter(name=>/\.(?:xml|rels)$/i.test(name))){
    const xml=zip.file(name)!.asText();
    if(xml.length>6*1024*1024||/<!DOCTYPE|<!ENTITY|<w:altChunk\b|<w:object\b/i.test(xml))throw new AppError('The document contains unsupported active content.');
    const doc=new DOMParser({onError:()=>{throw new AppError('The document contains invalid XML.');}}).parseFromString(xml,'application/xml');
    if(name.endsWith('.rels'))for(const relation of Array.from(doc.getElementsByTagName('Relationship'))){if(relation.getAttribute('TargetMode')==='External')throw new AppError('Remove external links and linked images from the template before uploading.');}
    if(/^word\/(document|header\d+|footer\d+)\.xml$/.test(name))for(const paragraph of Array.from(doc.getElementsByTagNameNS(W,'p')))paragraphs.push(Array.from(paragraph.getElementsByTagNameNS(W,'t')).map(node=>node.textContent).join(''));
  }
  const text=paragraphs.join('\n');if(text.trim().length<20)throw new AppError('The template has no readable '+(moa?'MOA':'proposal')+' text.');
  const placeholders=[...new Set(text.match(/\[[^\[\]\r\n]{1,100}\]/g)||[])];
  const supported=/^\[(date|client|position|designation|account name|address|account address|agent name|cp number|contact number[^\]]*|agent[’']s contact number[^\]]*|proposal addresse|proposal addressee|addressee)\]$/i;
  const unsupported=placeholders.filter(value=>moa?!MOA_PLACEHOLDERS.includes(value):!supported.test(value));
  if(unsupported.length)throw new AppError('Replace unsupported placeholders before uploading: '+unsupported.join(', '));
  const hash=createHash('sha256').update(bytes).digest('hex'),id=existing?.id||'t'+randomUUID().replaceAll('-','').slice(0,20),storage='templates/'+hash+'.docx';
  const template:CatalogTemplate={id,name:body.family+' · '+body.variant,family:body.family,variant:body.variant,sector:body.sector,sourceName:path.basename(file.name),sourceId:existing?.sourceId||id.toUpperCase(),sourceHash:hash,file:'',storage,text,placeholders,warnings:body.warnings.split('\n').map(line=>line.trim()).filter(Boolean),annualOnly:body.annualOnly==='true',active:true,...(moa?{kind:'moa' as const,proposalTemplateIds:pairedIds,...(body.description?{description:body.description}:{})}:{}),updatedAt:new Date().toISOString(),updatedBy:user.id};
  // Validate the exact uploaded bytes with the same converter used for proposals.
  const pdf=await pdfFromDocx(bytes,true),stageId=randomUUID(),pdfStorage='templates/previews/'+stageId+'.pdf';
  // The template key is content-addressed (kept even if staging fails); the preview key is per request and removed if the row fails.
  await putContentAddressed(storage,bytes,hash,MIME.docx,'The saved template could not be verified.');
  await files().put(pdfStorage,pdf.bytes,{contentType:MIME.pdf});
  const staged:StagedTemplate={template,expectedHash:existing?.sourceHash||null,pdf:pdfStorage,pages:pdf.pageCount};
  try{await db.run('INSERT INTO template_versions (id,template_id,data,state,actor_id,at) VALUES (?,?,?,?,?,?)',stageId,id,JSON.stringify(staged),'staged',user.id,new Date().toISOString());}
  catch(error){await deleteQuietly(pdfStorage);throw error;}
  await securityEvent(user,'Staged template '+id+' source '+hash);return {id:stageId,template:{...template,file:'',storage:undefined},pages:pdf.pageCount};
}
export async function templateStage(user:Staff,id:string){admin(user);const row=await db.get('SELECT data,state FROM template_versions WHERE id=?',id) as {data:string;state:string}|undefined;if(!row)throw new AppError('Template preview not found.',404);return {...JSON.parse(row.data) as StagedTemplate,state:row.state};}
export async function publishTemplate(user:Staff,input:unknown){
  admin(user);const body=z.object({id:z.string().uuid(),reviewed:z.literal(true),kind:z.enum(['proposal','moa']).optional()}).strict().parse(input);
  let changed=false;
  const published=await transaction(async()=>{
    await db.lock('templates'); // two administrators publishing together: the second sees the first's hash and gets a 409
    const staged=await templateStage(user,body.id);if(body.kind&&body.kind!==(staged.template.kind||'proposal'))throw new AppError('This upload is a '+(staged.template.kind==='moa'?'MOA':'proposal')+' template. Reload and publish it from its own section.',409);if(staged.state==='published')return staged.template;
    const current=(await (staged.template.kind==='moa'?moaCatalog():catalog())).find(template=>template.id===staged.template.id);
    if((current?.sourceHash||null)!==staged.expectedHash)throw new AppError('Another administrator updated this template. Upload and review again.',409);
    if(current)await db.run('INSERT INTO template_versions (id,template_id,data,state,actor_id,at) VALUES (?,?,?,?,?,?)',randomUUID(),current.id,JSON.stringify({template:current}),'previous',user.id,new Date().toISOString());
    await db.run('INSERT INTO template_overrides (id,data) VALUES (?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data',staged.template.id,JSON.stringify(staged.template));
    await db.run("UPDATE template_versions SET state='published' WHERE id=?",body.id);await securityEvent(user,'Published template '+staged.template.id+' source '+staged.template.sourceHash);changed=true;return staged.template;
  });
  if(changed)await logHealth({service:'config',ok:true,ref:published.id}); // after the commit
  return published;
}
export async function setTemplateActive(user:Staff,input:unknown){admin(user);const body=z.object({id:z.string(),expectedHash:z.string(),active:z.boolean(),kind:z.enum(['proposal','moa']).optional()}).strict().parse(input);return await transaction(async()=>{await db.lock('templates');const template=(await (body.kind==='moa'?moaCatalog():catalog())).find(template=>template.id===body.id);if(!template||template.sourceHash!==body.expectedHash)throw new AppError('Reload the template library first.',409);const next={...template,active:body.active};await db.run('INSERT INTO template_overrides (id,data) VALUES (?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data',next.id,JSON.stringify(next));await securityEvent(user,(body.active?'Activated':'Retired')+' template '+next.id);return next;});}
