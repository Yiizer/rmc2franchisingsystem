import { AppError } from './errors';
import { canSeeItConsole, isOwnerScoped } from './permissions';
import type { Staff } from './types';

// Division Heads and SOAs may call ONLY these routes (whitelist). Everything else, including every route added in the future, answers 403 for them
// without touching any data. The route handler calls assertOwnerScopedRoute right after sign-in, before any lookup.
//   GET   bootstrap | sample-form | pdf-worker | my-clients | my-clients/:id | my-clients/:id/proposal | my-clients/:id/moa | my-clients/:id/report/:reportId | my-team | my-templates | my-moa-templates (names and descriptions only)
//   POST  logout | account-settings | notifications | intake | intake-fields | owner-details (answer an open details request) | my-clients/bor-quick (quick BOR lookup + send) | my-clients/:id/progress-report | my-clients/:id/revision-request | my-clients/:id/moa-request | my-clients/:id/moa-cancel | my-clients/:id/moa-revision | my-clients/:id/bor (send a BOR, PO 2026-12-13) | my-clients/:id/archive | my-clients/:id/unarchive | push/subscribe|unsubscribe|mute (own phone only)
//         my-team/create | my-team/:id/deactivate | my-team/:id/reset-password | my-team/:id/branch (pass the whitelist for both owner roles; division-team.ts answers 403 unless the caller is a Division Head)
//   GET   push (own phone settings)
const segment=(value:string|undefined)=>!!value&&value.length<=200;
export function ownerRouteAllowed(method:'GET'|'POST',route:string[]):boolean{
  const [a,b,c,d]=route;
  if(method==='GET'){
    if(route.length===1)return ['bootstrap','sample-form','pdf-worker','my-clients','push','my-team','my-templates','my-moa-templates'].includes(a);
    if(a!=='my-clients'||!segment(b))return false;
    if(route.length===2)return true;
    if(route.length===3)return ['proposal','moa'].includes(c);
    return route.length===4&&c==='report'&&segment(d);
  }
  if(route.length===1)return ['logout','account-settings','notifications','intake','intake-fields','problem-reports','owner-details'].includes(a);
  if(route.length===2&&a==='push')return ['subscribe','unsubscribe','mute','test'].includes(b);
  if(route.length===2&&a==='uploads')return b==='start';
  if(route.length===2&&a==='my-team')return b==='create';
  if(route.length===2&&a==='my-clients')return b==='bor-quick';
  if(route.length===3&&a==='my-team')return segment(b)&&['deactivate','reset-password','branch'].includes(c);
  return route.length===3&&a==='my-clients'&&segment(b)&&['progress-report','revision-request','moa-request','moa-cancel','moa-revision','bor','archive','unarchive'].includes(c);
}
export function assertOwnerScopedRoute(user:Pick<Staff,'role'>,method:'GET'|'POST',route:string[]){
  if(isOwnerScoped(user)&&!ownerRouteAllowed(method,route))throw new AppError('Your account cannot use this part of the workspace.',403);
}

// The IT Admin may call ONLY these routes (whitelist), so no client data is reachable even by a crafted request. Everything else, including every
// route added in the future, answers 403 before any lookup. The route handler calls assertItAdminRoute right after sign-in (GET and POST).
//   GET   session | push | monitoring | stored-files | problem-reports | it/:view (one segment, <= 40 chars; handlers arrive in later tasks)
//   POST  logout | account-settings | notifications | problem-reports | problem-reports/:id/status | push/subscribe|unsubscribe|mute|test
//         monitoring-check | stored-files/scan|delete | reset-password | unlock-account | inbound/check (inbox check only; it returns no email)
// "bootstrap" is deliberately absent: it carries every inquiry. The old Admin workspace therefore does not load; the console has its own it/bootstrap.
export function itRouteAllowed(method:'GET'|'POST',route:string[]):boolean{
  const [a,b,c]=route;
  if(method==='GET'){
    if(route.length===1)return ['session','push','monitoring','stored-files','problem-reports'].includes(a);
    return route.length===2&&a==='it'&&!!b&&b.length<=40;
  }
  if(route.length===1)return ['logout','account-settings','notifications','problem-reports','monitoring-check','reset-password','unlock-account'].includes(a);
  if(route.length===2){
    if(a==='push')return ['subscribe','unsubscribe','mute','test'].includes(b);
    if(a==='stored-files')return ['scan','delete'].includes(b);
    return a==='inbound'&&b==='check';
  }
  return route.length===3&&a==='problem-reports'&&segment(b)&&c==='status';
}
export function assertItAdminRoute(user:Pick<Staff,'role'>,method:'GET'|'POST',route:string[]){
  if(canSeeItConsole(user)&&!itRouteAllowed(method,route))throw new AppError('Your account cannot use this part of the workspace.',403);
}
