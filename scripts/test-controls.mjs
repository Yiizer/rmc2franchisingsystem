import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
const base=process.env.RMC2_TEST_URL||'http://127.0.0.1:5173';
const PASSWORD='Rmc2Local!2026';
async function signIn(email){const r=await fetch(base+'/api/operations/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email,password:PASSWORD})});assert.equal(r.status,200);return r.headers.get('set-cookie').split(';')[0];}
// Account management and the franchising data are the Head's; the IT Admin has neither (checked first).
const cookies={emerson:await signIn('emerson@rmc2.local'),admin:await signIn('admin@rmc2.local')};
async function call(route,body,expected=200,extra={},who='emerson'){const r=await fetch(base+'/api/operations/'+route,{method:body===undefined?'GET':'POST',headers:{Cookie:cookies[who],...(body===undefined?{}:{'Content-Type':'application/json'}),...extra},body:body===undefined?undefined:JSON.stringify(body)});const value=await r.json();assert.equal(r.status,expected,route+': '+JSON.stringify(value));return value;}
const checks=[],pass=name=>{checks.push(name);process.stdout.write('PASS '+name+'\n');};
await call('notifications',{ids:[]},403,{Origin:'https://unrelated.example'});await call('notifications',{ids:[]},403,{Origin:'https://unrelated.example'},'admin');pass('Cross-origin mutations are rejected');
await call('bootstrap',undefined,403,{},'admin');await call('users',{id:'zeo',active:false,role:'Supervisor',canApprove:true,currentPassword:PASSWORD},403,{},'admin');pass('The IT Admin can neither read the franchising data nor change accounts');
const initial=await call('bootstrap');const zeo=initial.users.find(u=>u.id==='zeo'),emerson=initial.users.find(u=>u.id==='emerson');assert.ok(zeo.active&&zeo.canApprove&&emerson.active&&emerson.canApprove);
// The account fields the server accepts; a role or active change asks for the Head's password again.
const account=(person,changes={})=>({id:person.id,active:person.active,role:person.role,canApprove:person.canApprove,currentPassword:PASSWORD,...changes});
const refused=async(changes,reason)=>assert.match((await call('users',account(emerson,changes),400)).error,reason);
try{
 await call('users',account(zeo,{active:false}));
 await refused({active:false},/Keep your current account active as the Head/);pass('Last approving account cannot be deactivated');
 await refused({role:'Employee'},/Keep your current account active as the Head/);pass('Last approving account cannot lose its approving role');
 await call('users',account(emerson,{canApprove:false}));cookies.emerson=await signIn('emerson@rmc2.local'); // an account edit ends that account's sessions, the Head's own included
 assert.equal((await call('bootstrap')).users.find(u=>u.id==='emerson').canApprove,true);pass('The Head stays an approver whatever the approval flag says');
}finally{cookies.emerson=await signIn('emerson@rmc2.local');await call('users',account(zeo));}
const restored=await call('bootstrap');assert.ok(['zeo','emerson'].every(id=>restored.users.some(u=>u.id===id&&u.active&&u.canApprove)));pass('Original approver permissions restored after tests');
await writeFile('test-results/controls.json',JSON.stringify({at:new Date().toISOString(),checks},null,2));
