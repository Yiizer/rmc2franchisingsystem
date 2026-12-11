import { randomUUID } from 'node:crypto';
import { allUsers, AppError, audit, catalog, db, inquiry, notify, persist, transaction } from './database';
import { assertClientReady } from './client-service';
import { requireInquiryHandler } from './activity';
import type { Staff } from './types';
import { canApproveProposal } from './permissions';
import { z } from 'zod';
import { deleteQuietly } from './file-store';

export async function beginSupervisorEdit(id:string,user:Staff,input:unknown){
  if(!canApproveProposal(user))throw new AppError('An approving supervisor is required.',403);
  const body=z.object({revision:z.number().int(),version:z.number().int()}).strict().parse(input);
  return await transaction(async()=>{
    const record=await inquiry(id);if(record.revision!==body.revision)throw new AppError('Reload the latest submitted version.',409);await assertClientReady(record,false,true); // a missing unit is what the supervisor opens it to fix; submitting and approving stay strict
    const latest=record.submissions.at(-1);
    if(record.status!=='Awaiting approval'||!latest||latest.version!==body.version||latest.decision)throw new AppError('This proposal is no longer awaiting a decision.',409);
    const template=(await catalog()).find(template=>template.id===latest.generated.templateId);
    // An attached proposal has no master: the supervisor replaces or removes the PDF instead (PO 2026-12-10).
    if(!template||!latest.generated.sourceDocx&&!latest.generated.attached)throw new AppError('This older package needs to be returned for preparation from an available master.',409);
    record.supervisorEdit={by:user.id,at:new Date().toISOString(),version:latest.version};
    record.fields=structuredClone(latest.fields);record.email=structuredClone(latest.email);record.emailOverrides=[...latest.emailOverrides];record.templateId=latest.generated.templateId;record.generated=structuredClone(latest.generated);record.notes=latest.notes;
    if(record.customization)record.customizationArchive=[...(record.customizationArchive||[]),structuredClone(record.customization)];
    const at=new Date().toISOString();
    // A separate editable copy retains the submitted master. The submitted PDF remains frozen. An attached PDF gets no copy (customizing was removed).
    if(latest.generated.attached)delete record.customization;
    else record.customization={id:randomUUID(),templateId:record.templateId,sourceHash:latest.generated.sourceHash,edits:structuredClone(latest.generated.customization?.edits||{}),createdAt:at,createdBy:user.id,updatedAt:at,updatedBy:user.id};
    record.status='Supervisor editing';audit(record,user,'Opened supervisor edits from submitted version '+latest.version);await persist(record,body.revision);
    await notify(record,'Supervisor is editing the proposal',user.name+' is preparing a reviewed version.',[latest.submittedBy,...(await allUsers()).filter(person=>person.active&&canApproveProposal(person)).map(person=>person.id)]);return record;
  });
}
export async function cancelSupervisorEdit(id:string,user:Staff,input:unknown){
  const body=z.object({revision:z.number().int()}).strict().parse(input);
  if(!canApproveProposal(user))throw new AppError('An approving supervisor is required.',403);
  let drop='';
  const result=await transaction(async()=>{
    const record=await inquiry(id);if(record.revision!==body.revision||record.status!=='Supervisor editing')throw new AppError('Reload the proposal before canceling edits.',409);await assertClientReady(record,false,true);await requireInquiryHandler(id,user);
    const latest=record.submissions.at(-1)!;
    // A replacement PDF the supervisor attached and no version kept is deleted after the commit (file I/O never runs in a transaction).
    const replaced=record.generated?.attached&&record.generated.pdf;if(replaced&&!record.submissions.some(item=>item.generated.pdf===replaced))drop=replaced;
    if(record.customization)record.customizationArchive=[...(record.customizationArchive||[]),structuredClone(record.customization)];
    record.fields=structuredClone(latest.fields);record.email=structuredClone(latest.email);record.emailOverrides=[...latest.emailOverrides];record.generated=structuredClone(latest.generated);record.templateId=latest.generated.templateId;record.customization=latest.generated.customization?structuredClone(latest.generated.customization):undefined;record.notes=latest.notes;
    delete record.supervisorEdit;record.status='Awaiting approval';audit(record,user,'Canceled supervisor edits; retained submitted version '+latest.version);await persist(record,body.revision);await db.run('DELETE FROM inquiry_activity WHERE inquiry_id=?',id);await db.run("DELETE FROM inquiry_handover WHERE inquiry_id=?",id);return record;
  });
  if(drop)await deleteQuietly(drop);
  return result;
}
