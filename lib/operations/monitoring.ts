import { randomUUID } from 'node:crypto';
import { AppError, catalog, db } from './database';
import { MIME, deleteQuietly, files } from './file-store';
import { templateBytes } from './template-source';
import { conversionName, pdfFromDocx } from './document-renderer';
import { mailStatus } from './mail-config';
import type { Staff } from './types';
import { canSeeSystemHealth } from './permissions';
// Database, storage, converter and email health are for the IT Admin only (AI removed for the first release, PO 2026-11-11).
export async function monitoring(user:Staff,probe=false){
  if(!canSeeSystemHealth(user))throw new AppError('You do not have access to monitoring.',403);
  const started=Date.now(),services:{name:string;state:'healthy'|'available'|'offline'|'simulated';detail:string}[]=[];
  try{await db.get('SELECT 1');services.push({name:'Database',state:'healthy',detail:db.dialect==='postgres'?'Shared database responds · PostgreSQL':'Shared database responds · SQLite'});}catch{services.push({name:'Database',state:'offline',detail:'Database check failed'});}
  const probeKey='health/'+randomUUID()+'.txt';let storageDetail='Storage is unavailable';
  try{
    await files().put(probeKey,Buffer.from('check'),{contentType:MIME.text});if((await files().get(probeKey)).toString()!=='check')throw Error();
    // A remote bucket must be private: an anonymous request for the probe object has to fail.
    const publicUrl=files().publicUrl?.(probeKey);
    if(publicUrl){let anonymous=0;try{anonymous=(await fetch(publicUrl,{cache:'no-store',signal:AbortSignal.timeout(10000)})).status;}catch{/* unreachable anonymously is fine */}if(anonymous===200){storageDetail='The storage bucket is PUBLIC. Make it private in Supabase.';throw Error();}}
    await files().delete(probeKey);services.push({name:'Private file storage',state:'healthy',detail:'Files can be saved and read'});
  }catch{await deleteQuietly(probeKey);services.push({name:'Private file storage',state:'offline',detail:storageDetail});}
  const converter=conversionName();let state:'available'|'healthy'|'offline'=converter.includes('needs setup')?'offline':'available',detail=converter;
  if(probe&&state!=='offline')try{const template=(await catalog()).find(item=>item.active);if(!template)throw Error();await pdfFromDocx(await templateBytes(template),true,{log:false});state='healthy';detail='Word-to-PDF conversion completed';}catch{state='offline';detail='PDF conversion check failed';}
  const mail=mailStatus();
  const mailService=mail.mode==='smtp'&&mail.env==='production'&&!mail.dryRun
    ?{name:'Email',state:'healthy' as const,detail:mail.proposalEmail?'Live SMTP email active':'Live SMTP email active (password resets; proposals release in portal)'}
    :{name:'Email',state:'simulated' as const,detail:mail.mode==='smtp'?mail.label:(mail.warning||'Local test mailbox; no live email connection')};
  services.push({name:'PDF converter',state,detail},mailService);
  return {checkedAt:new Date().toISOString(),durationMs:Date.now()-started,database:{mode:db.dialect},services};
}
