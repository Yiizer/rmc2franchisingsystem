import { randomBytes, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { allUsers, AppError, checkPassword, db, hashPassword, notify, tokenHash, transaction } from './database';
import type { InquiryRecord, Staff } from './types';
import { STAFF_ROLES, canApproveProposal, canBeApprover, canManageAccounts, canResetPassword, isOwnerScoped } from './permissions';
import { divisionNames } from './division-table';
import { logHealth } from './health-log';

export async function securityEvent(user:Staff,action:string){await db.run('INSERT INTO security_events (id,at,actor_id,action) VALUES (?,?,?,?)',randomUUID(),new Date().toISOString(),user.id,action);}
export const username=z.string().trim().min(3).max(50).regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/,'Use letters, numbers, dots, dashes or underscores.').transform(value=>value.toLowerCase());
export const newPassword=z.string().min(14,'Use at least 14 characters.').max(200).refine(value=>!['Rmc2Local!2026','passwordpassword','12345678901234'].includes(value),'Choose a unique password.');
export async function unique(login:string,except?:string){if((await allUsers()).some(user=>user.id!==except&&[user.username||user.id,user.email].some(value=>value.toLowerCase()===login.toLowerCase())))throw new AppError('That username or email is already in use.',409);}
// Sign-in limits per 15 minutes (REMAINING_WORK §2 security):
//  * per account: 8 attempts, counted on the account itself, so "emerson" and "emerson@rmc2.local" share one count;
//  * per IP address: 60 attempts (a whole office may share one address), which a correct password does not reset;
//  * site-wide: 300 wrong passwords. This stops a spread-out guessing run, at the cost that such a run can make
//    everyone wait 15 minutes. A Vercel Firewall rate-limit rule in front is the better first line in production.
const RATE_WINDOW_MS=15*60000,RATE_MAX_ATTEMPTS=8,IP_MAX_ATTEMPTS=60,GLOBAL_MAX_FAILURES=300,GLOBAL_KEY='login-failures:all';
// Counts this attempt BEFORE the password is checked, in one atomic statement (INSERT ... ON CONFLICT DO UPDATE ... RETURNING,
// the same on SQLite and Postgres), so parallel guesses cannot all slip through a check-then-record gap: at most
// RATE_MAX_ATTEMPTS attempts per window are ever verified, the next one gets 429 and the block lasts 15 minutes.
// The window restarts 15 minutes after its first attempt; a successful sign-in deletes the row.
export async function checkRate(key:string,max=RATE_MAX_ATTEMPTS){
  const now=Date.now(),W=RATE_WINDOW_MS;
  // While blocked, failures keeps counting the refused attempts, so exactly one call (the one that starts the block) sees max+1.
  const row=await db.get<{blocked_until:number;failures:number}>(`INSERT INTO auth_attempts (key,failures,window_start,blocked_until) VALUES (?,1,CAST(? AS BIGINT),0)
    ON CONFLICT(key) DO UPDATE SET
      failures=CASE WHEN auth_attempts.blocked_until>CAST(? AS BIGINT) THEN auth_attempts.failures+1 WHEN CAST(? AS BIGINT)-auth_attempts.window_start>${W} THEN 1 ELSE auth_attempts.failures+1 END,
      window_start=CASE WHEN auth_attempts.blocked_until<=CAST(? AS BIGINT) AND CAST(? AS BIGINT)-auth_attempts.window_start>${W} THEN CAST(? AS BIGINT) ELSE auth_attempts.window_start END,
      blocked_until=CASE WHEN auth_attempts.blocked_until>CAST(? AS BIGINT) THEN auth_attempts.blocked_until
        WHEN CAST(? AS BIGINT)-auth_attempts.window_start>${W} THEN 0
        WHEN auth_attempts.failures+1>${max} THEN CAST(? AS BIGINT)+${W} ELSE 0 END
    RETURNING blocked_until,failures`,key,now,now,now,now,now,now,now,now,now);
  if(row&&Number(row.blocked_until)>now)throw tooMany(Number(row.failures)===max+1);
}
/** `startsBlock` is true once per block window per key; the health log records that one, not every refused request after it. */
const tooMany=(startsBlock:boolean)=>Object.assign(new AppError('Too many attempts. Wait 15 minutes before trying again.',429),{startsBlock});
/** Read-only: refuses while a key is blocked, without counting this attempt. */
async function refuseIfBlocked(key:string){
  const row=await db.get<{blocked_until:number}>('SELECT blocked_until FROM auth_attempts WHERE key=?',key);
  if(row&&Number(row.blocked_until)>Date.now())throw tooMany(false);
}
/** Rows whose window and block are both over carry no information; drop them so the table stays small. */
export async function pruneAttempts(){const old=Date.now()-RATE_WINDOW_MS;await db.run('DELETE FROM auth_attempts WHERE blocked_until<CAST(? AS BIGINT) AND window_start<CAST(? AS BIGINT)',Date.now(),old);
  // Expired sessions were never removed (security review 2026-11-13). `expires` is ISO text, so a text comparison works on both databases.
  await db.run('DELETE FROM sessions WHERE expires<?',new Date().toISOString());
  // Reset links are dead 30 minutes after they are made and only counted for an hour; keep a day.
  await db.run('DELETE FROM password_resets WHERE created<?',new Date(Date.now()-86400000).toISOString());}
const loginKey=(id:string)=>'login-user:'+id;
/** `ip` is the caller's address when known (Vercel's x-forwarded-for); locally it is usually absent. */
/** One IT-console `signin` row per checked attempt, and one `locked` row when a block starts (not one per refused request).
 * `ref` is the matched staff id, or null for an unknown name: what was typed is never stored. */
export async function authenticate(input:unknown,ip=''){
  const started=Date.now(),seen:{ref:string|null}={ref:null};
  try{const user=await verifyLogin(input,ip,seen);await logHealth({service:'signin',ok:true,ms:Date.now()-started,ref:user.id});return user;}
  catch(error){
    // Bad request shapes (validation) are not sign-in attempts; blocked and wrong-password ones are.
    if(error instanceof AppError&&(error.status!==429||(error as {startsBlock?:boolean}).startsBlock))await logHealth({service:'signin',ok:false,ms:Date.now()-started,code:error.status===429?'locked':error.status===401?'wrong-password':'error',ref:seen.ref});
    throw error;
  }
}
async function verifyLogin(input:unknown,ip:string,seen:{ref:string|null}){
  const body=z.object({email:z.string().trim().min(1).max(254),password:z.string().min(1).max(200)}).strict().parse(input);
  if(Math.random()<0.05)await pruneAttempts();
  await refuseIfBlocked(GLOBAL_KEY);
  if(ip)await checkRate('login-ip:'+tokenHash(ip),IP_MAX_ATTEMPTS);
  const typed=body.email.toLowerCase();
  const row=(await db.all('SELECT data,password FROM users') as {data:string;password:string}[]).find(row=>{const user:Staff=JSON.parse(row.data);return [user?.email,user?.username||user?.id].some(value=>typeof value==='string'&&value.toLowerCase()===typed);/* a malformed row must not break every sign-in */});
  // Known accounts count on the account; unknown names on the typed text. Both answer the same way, so this tells nobody which names exist.
  seen.ref=row?JSON.parse(row.data).id:null;
  const key=row?loginKey(JSON.parse(row.data).id):'login:'+tokenHash(typed);await checkRate(key);
  // Constant-cost password verification also applies to unknown usernames.
  const fallback='00000000000000000000000000000000:'+ '00'.repeat(64);
  const valid=await checkPassword(body.password,row?.password||fallback);
  if(!row||!valid||!JSON.parse(row.data).active){
    // The site-wide block starts here, on a wrong password; the refusals that follow are only read (refuseIfBlocked), so log it now.
    await checkRate(GLOBAL_KEY,GLOBAL_MAX_FAILURES).catch(async error=>{if((error as {startsBlock?:boolean}).startsBlock)await logHealth({service:'signin',ok:false,code:'locked',ref:null});});
    throw new AppError('The username or password is incorrect.',401);
  }
  await db.run('DELETE FROM auth_attempts WHERE key=?',key);return JSON.parse(row.data) as Staff;
}
export async function verifyCurrent(user:Staff,password:string){
  const key='settings:'+user.id;await checkRate(key);
  const row=await db.get('SELECT password FROM users WHERE id=?',user.id) as {password:string};
  if(!(await checkPassword(password,row.password))){throw new AppError('Your current password is incorrect.',403);}
  await db.run('DELETE FROM auth_attempts WHERE key=?',key);
}
export async function updateOwnAccount(user:Staff,input:unknown){
  const body=z.object({username,currentPassword:z.string().min(1).max(200),password:newPassword.optional()}).strict().parse(input);
  await verifyCurrent(user,body.currentPassword);
  if(user.mustChangePassword&&!body.password)throw new AppError('Set a new password to finish activating your account.');
  if(body.password===body.currentPassword)throw new AppError('Choose a different password from the current one.');
  return await transaction(async()=>{
    await db.lock('users-admin'); // usernames/emails stay unique when two edits land together
    // Build on the stored record, not the session copy: an admin may have changed role/access or deactivated the account meanwhile.
    const row=await db.get<{data:string}>('SELECT data FROM users WHERE id=?',user.id);const current=row?JSON.parse(row.data) as Staff:undefined;
    if(!current?.active)throw new AppError('This account is no longer active.',403);
    await unique(body.username,user.id);const updated={...current,username:body.username,mustChangePassword:false};
    await db.run('UPDATE users SET data=? WHERE id=?',JSON.stringify(updated),user.id);
    if(body.password)await db.run('UPDATE users SET password=? WHERE id=?',await hashPassword(body.password),user.id);
    await db.run('DELETE FROM sessions WHERE user_id=?',user.id);
    await db.run('DELETE FROM inquiry_activity WHERE user_id=?',user.id);
    if(body.password)await dropPhones(user.id);
    await securityEvent(user,'Changed own account credentials; all sessions revoked');return updated;
  });
}
// Division names come from the saved division table (the Head may add and delete divisions since 2026-11-13). Checked
// inside the 'users-admin' lock, which saving the table also takes, so a division cannot be deleted while someone is
// being assigned to it.
const divisionField=z.string().trim().min(1).max(40);
async function assertDivision(division:string|undefined,unchanged?:string){
  if(!division||division===unchanged)return;
  if(!(await divisionNames()).includes(division))throw new AppError('Choose one of the divisions on the Divisions & Branches page.',400);
}
export const phoneField=z.string().trim().max(40).regex(/^[0-9+(). -]*$/,'Use digits, spaces and + ( ) - . only.');
function roleFields(role:Staff['role'],division:string|undefined,canApprove:boolean){
  if(isOwnerScoped({role})&&!division)throw new AppError('Choose a division for a Division Head or SOA account.',400);
  return {division:isOwnerScoped({role})?division:undefined,canApprove:role==='Head'||(canBeApprover(role)&&canApprove)};
}
/** Head only. Admins keep password reset and unlock, not account management. */
export async function createAccount(user:Staff,input:unknown){
  if(!canManageAccounts(user))throw new AppError('Only the Head can manage accounts.',403);
  const body=z.object({name:z.string().trim().min(2).max(100),username,email:z.string().trim().email().max(254),role:z.enum(STAFF_ROLES),position:z.string().trim().max(200),canApprove:z.boolean(),division:divisionField.optional(),phone:phoneField.optional(),currentPassword:z.string().min(1).max(200)}).strict().parse(input);
  const extra=roleFields(body.role,body.division,body.canApprove);
  await verifyCurrent(user,body.currentPassword);
  return await transaction(async()=>{
    await db.lock('users-admin');
    await assertDivision(extra.division);
    await unique(body.username);await unique(body.email);
    const temporaryPassword=randomBytes(18).toString('base64url');
    const person:Staff={id:randomUUID(),name:body.name,username:body.username,email:body.email.toLowerCase(),role:body.role,position:body.position,canApprove:extra.canApprove,active:true,mustChangePassword:true,...(extra.division?{division:extra.division}:{}),...(body.phone?{phone:body.phone}:{})};
    await db.run('INSERT INTO users (id,data,password) VALUES (?,?,?)',person.id,JSON.stringify(person),await hashPassword(temporaryPassword));
    await securityEvent(user,'Created staff account '+person.id+' ('+person.role+')');return {user:person,temporaryPassword};
  });
}
/** Head only: role, active, approval flag, division, position, phone. Self-protection and the "at least one approver" rule hold. */
export async function updateAccount(user:Staff,input:unknown){
  if(!canManageAccounts(user))throw new AppError('Only the Head can manage accounts.',403);
  const body=z.object({id:z.string().max(100),active:z.boolean(),role:z.enum(STAFF_ROLES),canApprove:z.boolean(),division:divisionField.nullable().optional(),position:z.string().trim().max(200).optional(),phone:phoneField.nullable().optional(),currentPassword:z.string().max(200).optional()}).strict().parse(input);
  // Changing someone's role or deactivating them needs the Head's own password again, so a session left open cannot be
  // used to hand out Head or approver rights silently. Position, phone and division edits do not.
  const before=(await allUsers()).find(u=>u.id===body.id);
  if(before&&(before.role!==body.role||before.active!==body.active)){
    if(!body.currentPassword)throw new AppError('Enter your password to change a role or deactivate an account.',400);
    await verifyCurrent(user,body.currentPassword);
  }
  await transaction(async()=>{
    await db.lock('users-admin');
    const users=await allUsers(),target=users.find(u=>u.id===body.id);if(!target)throw new AppError('Staff member not found',404);
    if(body.id===user.id&&(!body.active||body.role!=='Head'))throw new AppError('Keep your current account active as the Head.');
    const extra=roleFields(body.role,body.division===undefined?target.division:body.division??undefined,body.canApprove);
    await assertDivision(extra.division,target.division);
    const {division:_d,phone:_p,...rest}=target;
    const phone=body.phone===undefined?target.phone:body.phone||undefined;
    const updated:Staff={...rest,role:body.role,active:body.active,canApprove:extra.canApprove,...(body.position!==undefined?{position:body.position}:{}),...(extra.division?{division:extra.division}:{}),...(phone?{phone}:{})};
    const after=users.map(u=>u.id===target.id?updated:u);
    if(!after.some(u=>u.active&&canApproveProposal(u)))throw new AppError('Keep at least one active approver.');
    if(!after.some(u=>u.active&&u.role==='Head'))throw new AppError('At least one active Head is required.');
    await db.run('UPDATE users SET data=? WHERE id=?',JSON.stringify(updated),body.id);await db.run('DELETE FROM sessions WHERE user_id=?',body.id);await db.run('DELETE FROM inquiry_activity WHERE user_id=?',body.id);
    if(!updated.active||updated.role!==target.role)await dropPhones(body.id);
    await securityEvent(user,'Updated staff account '+body.id+' ('+updated.role+(updated.active?'':', inactive')+')');
  });
  return {ok:true};
}
/** Head and Admin. Sets a one-time temporary password and signs the person out everywhere. An Admin cannot reset the Head or another Admin (that would hand over account management). */
export async function resetPassword(user:Staff,input:unknown){
  if(!canResetPassword(user))throw new AppError('You cannot reset passwords.',403);
  const body=z.object({userId:z.string().max(100),currentPassword:z.string().min(1).max(200)}).strict().parse(input);
  if(body.userId===user.id)throw new AppError('Change your own password in Settings.');
  await verifyCurrent(user,body.currentPassword);
  return await transaction(async()=>{
    await db.lock('users-admin');
    const target=(await allUsers()).find(u=>u.id===body.userId);if(!target)throw new AppError('Staff member not found',404);
    // An Admin holding a reset password could sign in as that person. So an Admin may reset only Employee accounts;
    // approvers (Head, Supervisor) and Division Heads / SOAs, who own clients, are reset by the Head.
    if(user.role==='Admin'&&target.role!=='Employee')throw new AppError('Ask the Head to reset this account.',403);
    const temporaryPassword=randomBytes(18).toString('base64url'),updated:Staff={...target,mustChangePassword:true};
    await db.run('UPDATE users SET data=?,password=? WHERE id=?',JSON.stringify(updated),await hashPassword(temporaryPassword),target.id);
    await db.run('DELETE FROM sessions WHERE user_id=?',target.id);await db.run('DELETE FROM inquiry_activity WHERE user_id=?',target.id);
    await dropPhones(target.id);
    await clearAttempts(target);
    await securityEvent(user,'Reset password and signed out '+target.id);
    // PO decision 2026-11-29: every reset by the IT Admin is visible to the Heads. So the notice is part of the reset, with no
    // catch: if it cannot be written, the reset does not happen (the Head can still reset). In-app only: this title has no
    // push type, so nothing leaves the server from inside the transaction.
    if(user.role==='Admin'){
      const time=new Intl.DateTimeFormat('en-GB',{hour:'2-digit',minute:'2-digit',hourCycle:'h23',timeZone:'Asia/Manila'}).format(new Date());
      await notify({id:'',fields:{}} as unknown as InquiryRecord,'Password reset by IT Admin',`${target.name}'s password was reset at ${time}.`,(await allUsers()).filter(u=>u.active&&u.role==='Head').map(u=>u.id));
    }
    return {user:updated,temporaryPassword};
  });
}
/** A reset, a password or role change and a deactivation also drop the account's phone-alert subscriptions, inside the same
 * transaction: a phone someone else holds must not keep receiving that account's alerts. The person turns them on again. */
export async function dropPhones(userId:string){await db.run('DELETE FROM push_subscriptions WHERE user_id=?',userId);}
export async function clearAttempts(target:Staff){for(const login of new Set([target.email,target.username||target.id]))await db.run('DELETE FROM auth_attempts WHERE key=?','login:'+tokenHash(login.toLowerCase()));await db.run('DELETE FROM auth_attempts WHERE key=?',loginKey(target.id));await db.run('DELETE FROM auth_attempts WHERE key=?','settings:'+target.id);}
/** Head and Admin: clears the sign-in lockout (too many wrong passwords) without changing the password. */
export async function unlockAccount(user:Staff,input:unknown){
  if(!canResetPassword(user))throw new AppError('You cannot unlock accounts.',403);
  const body=z.object({userId:z.string().max(100)}).strict().parse(input);
  const target=(await allUsers()).find(u=>u.id===body.userId);if(!target)throw new AppError('Staff member not found',404);
  if(user.role==='Admin'&&(target.role==='Head'||target.role==='Admin'))throw new AppError('Ask the Head to unlock this account.',403);
  await clearAttempts(target);await securityEvent(user,'Unlocked sign-in for '+target.id);return {ok:true};
}
