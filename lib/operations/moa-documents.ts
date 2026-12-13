import PizZip from 'pizzip';
import { createHash, randomUUID } from 'node:crypto';
import { pdfFromDocx } from './document-renderer';
import { AppError } from './errors';
import { MIME, deleteQuietly, files, putContentAddressed } from './file-store';
import { templateBytes } from './template-source';
import { fillParagraph, stripInvalidXml } from './documents';
import { replaceInParagraph } from './docx-paragraph';
import type { CatalogTemplate, FormFields, GeneratedPackage, MoaFields } from './types';

export { replaceInParagraph };
export const MOA_PLACEHOLDERS=['[ACCOUNT NAME]','[Address]','[SIGNATORY]','[Designation]','[Effective date]','[Signing month]'];
const BLANK_DATE='___________';

/** "December 2026": the Manila month an MOA is signed in. */
export function manilaMonthYear(at:Date):string { return new Intl.DateTimeFormat('en-PH',{month:'long',year:'numeric',timeZone:'Asia/Manila'}).format(at); }
const longDate=(value:string)=>{ if(!/^\d{4}-\d{2}-\d{2}$/.test(value))return '';const date=new Date(value+'T12:00:00+08:00');return Number.isNaN(date.getTime())?'':new Intl.DateTimeFormat('en-PH',{dateStyle:'long',timeZone:'Asia/Manila'}).format(date); };

export function moaFingerprint(fields:MoaFields,template:CatalogTemplate,signingMonth:string){ return createHash('sha256').update(JSON.stringify({fields:Object.entries(fields).sort(([a],[b])=>a.localeCompare(b)),source:template.sourceHash,signingMonth})).digest('hex'); }

export async function fillMoaDocx(template:CatalogTemplate,fields:MoaFields,signingMonth:string,preview=false,master?:Buffer):Promise<Buffer> {
  const original=master??await templateBytes(template);
  if(createHash('sha256').update(original).digest('hex')!==template.sourceHash)throw new AppError('The MOA source changed. Import and review the new version before generating.');
  // Signatures, "___DAY", witness lines and the notary block are never filled: they are signed in person.
  const values:Record<string,string>={'account name':stripInvalidXml(fields.company),'address':stripInvalidXml(fields.address),'signatory':stripInvalidXml(fields.signatory),'designation':stripInvalidXml(fields.designation),'effective date':longDate(fields.effectiveDate)||BLANK_DATE,'signing month':stripInvalidXml(signingMonth)};
  // A blank required value keeps its placeholder visible: a preview shows it, a real draft refuses below.
  for(const key of Object.keys(values))if(!values[key]?.trim())delete values[key];
  const zip=new PizZip(original);
  for(const filename of Object.keys(zip.files).filter(f=>/^word\/(document|header\d+|footer\d+)\.xml$/.test(f))){const xml=zip.file(filename)!.asText();zip.file(filename,xml.replace(/<w:p(?:\s[^>]*)?>[\s\S]*?<\/w:p>/g,paragraph=>fillParagraph(paragraph,values)),{date:zip.files[filename].date});}
  const filled=zip.generate({type:'nodebuffer'});
  const remaining=zip.file('word/document.xml')!.asText().replace(/<[^>]+>/g,'');
  if(!preview&&/\[(Account name|Address|Signatory|Designation|Effective date|Signing month)\]/i.test(remaining))throw new AppError('An MOA placeholder could not be filled. The draft has not been generated.');
  return filled;
}

export async function generateMoaPackage(id:string,template:CatalogTemplate,fields:MoaFields,preparedBy:string,signingMonth:string):Promise<GeneratedPackage&{signingMonth:string}> {
  const original=await templateBytes(template);
  const bytes=await fillMoaDocx(template,fields,signingMonth,false,original),pdf=await pdfFromDocx(bytes),packageId=randomUUID();
  const sourceDocx='sources/'+template.sourceHash+'.docx';
  await putContentAddressed(sourceDocx,original,template.sourceHash,MIME.docx,'The archived MOA source could not be verified.');
  const docx='generated/'+packageId+'.docx',pdfPath='generated/'+packageId+'.pdf';
  try{await files().put(docx,bytes,{contentType:MIME.docx});await files().put(pdfPath,pdf.bytes,{contentType:MIME.pdf});}
  catch(error){await deleteQuietly(docx,pdfPath);throw error;}
  return {id:packageId,renderer:'native-word-v2',templateId:template.id,sourceHash:template.sourceHash,sourceDocx,sourceName:template.sourceName,templateName:template.name,docx,pdf:pdfPath,filename:id+'-'+template.sourceId,generatedAt:new Date().toISOString(),preparedBy,fingerprint:moaFingerprint(fields,template,signingMonth),fields:{...fields} as FormFields,pageCount:pdf.pageCount,signingMonth};
}
