'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, CheckCircle2, Copy, KeyRound, LockOpen, Pencil, Search, UserCheck, UserX } from 'lucide-react';
import { toast } from 'sonner';
import type { Staff } from '@/lib/operations/types';
import { useDivisionNames } from './use-division-names';
import { canManageAccounts, canResetPassword, isOwnerScoped } from '@/lib/operations/permissions';
import { api, initials, Modal, PasswordInput } from './operations-common';
import { useItApi } from './it-console-api';
import { CreateAccount } from './operations-administration';
import './operations-report-queue.css';
import './operations-accounts.css';

export const ROLE_LABEL: Record<Staff['role'], string> = { Head: 'Head', Supervisor: 'Supervisor', Employee: 'Employee', DivisionHead: 'Division Head', SOA: 'SOA', Admin: 'Admin' };
const HEAD_ROLES: Staff['role'][] = ['Head', 'Supervisor', 'Employee', 'DivisionHead', 'SOA'];
const approver = (role: Staff['role']) => role === 'Head' || role === 'Supervisor';
/** The `users` route's required fields, as stored. canApprove is kept as it is (a Supervisor may be non-approving); the server
 * keeps the stored division, position and phone when they are left out. */
const accountPayload = (person: Staff) => ({ id: person.id, active: person.active, role: person.role, canApprove: person.canApprove });

function ResetPassword({ target, onClose }: { target: Staff; onClose: () => void }) {
  const [password, setPassword] = useState(''), [busy, setBusy] = useState(false), [error, setError] = useState(''), [done, setDone] = useState<{ user: Staff; temporaryPassword: string } | null>(null);
  const [copied, setCopied] = useState<'user' | 'pass' | ''>('');
  const request = useItApi(); // the plain api() outside the IT console
  const copy = async (which: 'user' | 'pass', value: string) => {
    try { await navigator.clipboard.writeText(value); setCopied(which); setTimeout(() => setCopied(''), 2000); } catch { /* clipboard unavailable */ }
  };
  async function submit(event: React.FormEvent) {
    event.preventDefault(); setBusy(true); setError('');
    try { setDone(await request<{ user: Staff; temporaryPassword: string }>('reset-password', { userId: target.id, currentPassword: password })); setPassword(''); }
    catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }
  return <Modal title={'Reset password for ' + target.name + '?'} onClose={() => { if (!busy) onClose(); }}>{done
    ? <div className="ops-pad ops-acct-modal">
      <div className="ops-message green"><CheckCircle2 size={22} aria-hidden="true" /><div><b>Password reset for {done.user.name}</b><p>They must set a new password at next sign-in.</p></div></div>
      <div className="ops-acct-grid">
        <div className="ops-acct-field">
          <div className="ops-acct-field-top"><label htmlFor="reset-cred-user">Username</label><button type="button" className="ops-acct-copy" onClick={() => void copy('user', done.user.username || done.user.id)}>{copied === 'user' ? <><Check size={12} aria-hidden="true" />Copied</> : <><Copy size={12} aria-hidden="true" />Copy</>}</button></div>
          <input id="reset-cred-user" readOnly value={done.user.username || done.user.id} onFocus={e => e.currentTarget.select()} />
        </div>
        <div className="ops-acct-field">
          <div className="ops-acct-field-top"><label htmlFor="reset-cred-pass">Temporary password</label><button type="button" className="ops-acct-copy" onClick={() => void copy('pass', done.temporaryPassword)}>{copied === 'pass' ? <><Check size={12} aria-hidden="true" />Copied</> : <><Copy size={12} aria-hidden="true" />Copy</>}</button></div>
          <input id="reset-cred-pass" readOnly value={done.temporaryPassword} onFocus={e => e.currentTarget.select()} />
        </div>
      </div>
      <p className="ops-acct-note">Shown once. Share these credentials privately.</p>
      <div className="ops-actions"><button className="ops-btn primary" onClick={onClose}>Done</button></div>
    </div>
    : <form className="ops-pad ops-acct-modal" onSubmit={submit}><p className="ops-acct-note">A temporary password is shown once. They must set a new one at next sign-in.</p><div className="ops-acct-confirm"><div className="ops-acct-confirm-copy"><b>Confirm it’s you</b><small>Enter your password to reset this account.</small></div><div className="ops-acct-field"><label className="sr-only" htmlFor="reset-acct-pw">Your password</label><PasswordInput id="reset-acct-pw" aria-label="Your password" autoComplete="current-password" placeholder="Your password" value={password} onChange={e => setPassword(e.target.value)} required maxLength={200} /></div></div>{error && <p role="alert" className="ops-client-error">{error}</p>}<div className="ops-actions"><button type="button" className="ops-btn" disabled={busy} onClick={onClose}>Cancel</button><button className="ops-btn primary" disabled={busy || !password}>{busy ? 'Resetting…' : 'Reset password'}</button></div></form>}</Modal>;
}

function useUnlock() {
  const [busy, setBusy] = useState(''), request = useItApi();
  return { busy, unlock: async (person: Staff) => { setBusy(person.id); try { await request('unlock-account', { userId: person.id }); toast.success('Sign-in unlocked for ' + person.name); } catch (e) { toast.error((e as Error).message); } finally { setBusy(''); } } };
}

/** Head: role, division, position and phone. Deactivating is its own action (AccountStatusDialog), not a field here.
 * A role change asks for the Head's own password (checked on the server). */
function EditAccount({ person, me, onClose, onRefresh }: { person: Staff; me: Staff; onClose: () => void; onRefresh: () => Promise<void> }) {
  const divisionNames = useDivisionNames(); // a person already in a deleted division keeps it listed
  const [role, setRole] = useState(person.role), [division, setDivision] = useState(person.division || ''), [phone, setPhone] = useState(person.phone || ''), [position, setPosition] = useState(person.position || '');
  const [password, setPassword] = useState(''), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const self = person.id === me.id, owner = isOwnerScoped({ role }), needDivision = owner && !division;
  const roleChanged = role !== person.role;
  const changed = roleChanged || (owner && division !== (person.division || '')) || phone.trim() !== (person.phone || '') || position.trim() !== (person.position || '');
  async function save(event: React.FormEvent) {
    event.preventDefault(); setBusy(true); setError('');
    try {
      await api('users', { ...accountPayload(person), role, canApprove: roleChanged ? approver(role) : person.canApprove, division: owner ? division : null, position: position.trim(), phone: phone.trim() || null, ...(roleChanged ? { currentPassword: password } : {}) });
      await onRefresh(); toast.success(person.name + '’s account saved'); onClose();
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }
  return <Modal title={'Edit ' + person.name} onClose={() => { if (!busy) onClose(); }}>
    <form className="ops-pad ops-acct-modal" onSubmit={save}>
      <div className="ops-acct-ctx">
        <strong>{person.email}</strong>
        {person.username && <span>@{person.username}</span>}
      </div>

      <div className="ops-acct-sec">
        <p className="ops-acct-sec-title" id="edit-role-label">Role</p>
        <div className="ops-acct-roles" role="radiogroup" aria-labelledby="edit-role-label">
          {HEAD_ROLES.map(r => (
            <button key={r} type="button" role="radio" aria-checked={role === r} className={'ops-acct-role-pill' + (role === r ? ' is-active' : '')} disabled={self || busy} onClick={() => setRole(r)}>{ROLE_LABEL[r]}</button>
          ))}
        </div>
        {self && <p className="ops-user-locked" style={{ marginTop: 6 }}>You can’t change your own role.</p>}
      </div>

      <div className="ops-acct-grid">
        {owner && <div className="ops-acct-field wide">
          <div className="ops-acct-field-top"><label htmlFor="edit-acct-div">Division <span className="ops-acct-req" aria-hidden="true">*</span></label></div>
          <select id="edit-acct-div" aria-label={'Division for ' + person.name} value={division} required aria-invalid={needDivision} disabled={busy} onChange={e => setDivision(e.target.value)}>
            <option value="">Choose a division…</option>
            {[...new Set([...divisionNames, ...(person.division ? [person.division] : [])])].map(d => <option key={d}>{d}</option>)}
          </select>
        </div>}
        <div className="ops-acct-field">
          <div className="ops-acct-field-top"><label htmlFor="edit-acct-pos">Position</label></div>
          <input id="edit-acct-pos" aria-label={'Position for ' + person.name} value={position} maxLength={200} disabled={busy} onChange={e => setPosition(e.target.value)} />
        </div>
        <div className="ops-acct-field">
          <div className="ops-acct-field-top"><label htmlFor="edit-acct-phone">Phone</label><span className="ops-acct-opt">Optional</span></div>
          <input id="edit-acct-phone" aria-label={'Phone for ' + person.name} type="tel" value={phone} maxLength={40} placeholder="0917 123 4567" disabled={busy} onChange={e => setPhone(e.target.value)} />
        </div>
      </div>

      {roleChanged && <div className="ops-acct-confirm">
        <div className="ops-acct-confirm-copy">
          <b>Confirm role change</b>
          <small>Enter your password to change {person.name}’s role.</small>
        </div>
        <div className="ops-acct-field">
          <label className="sr-only" htmlFor="edit-acct-pw">Your password</label>
          <PasswordInput id="edit-acct-pw" aria-label="Your password" autoComplete="current-password" placeholder="Your password" value={password} maxLength={200} disabled={busy} onChange={e => setPassword(e.target.value)} />
        </div>
      </div>}

      <p className="ops-acct-note">Saving signs {self ? 'you' : 'them'} out everywhere, so the change applies at the next sign-in.</p>
      {error && <p role="alert" className="ops-client-error">{error}</p>}
      <div className="ops-actions"><button type="button" className="ops-btn" disabled={busy} onClick={onClose}>Cancel</button><button className="ops-btn primary" disabled={busy || !changed || needDivision || (roleChanged && !password)}>{busy ? 'Saving…' : 'Save changes'}</button></div>
    </form>
  </Modal>;
}

/** Head: deactivate or reactivate one account. Both need the Head's own password (the server checks it again). */
function AccountStatusDialog({ person, onClose, onDone, onRefresh }: { person: Staff; onClose: () => void; onDone: () => void; onRefresh: () => Promise<void> }) {
  const deactivate = person.active, [password, setPassword] = useState(''), [busy, setBusy] = useState(false), [error, setError] = useState('');
  async function submit(event: React.FormEvent) {
    event.preventDefault(); setBusy(true); setError('');
    try {
      await api('users', { ...accountPayload(person), active: !deactivate, currentPassword: password });
      await onRefresh(); toast.success(deactivate ? person.name + ' is deactivated. Find the account under Deactivated.' : person.name + ' can sign in again.'); onDone();
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }
  return <Modal title={(deactivate ? 'Deactivate ' : 'Reactivate ') + person.name + '?'} onClose={() => { if (!busy) onClose(); }}>
    <form className="ops-pad ops-acct-modal" onSubmit={submit}>
      <ul className="ops-acct-effects">{deactivate
        ? <><li>They are signed out everywhere and can’t sign in.</li><li>Phone alerts on their devices stop.</li><li>Their inquiries, history and records stay. You can reactivate the account at any time.</li></>
        : <><li>They can sign in again with their current password.</li><li>Their role stays {ROLE_LABEL[person.role]}{person.division ? ' · ' + person.division : ''}. Reset the password afterwards if they no longer know it.</li></>}</ul>
      <div className="ops-acct-confirm">
        <div className="ops-acct-confirm-copy">
          <b>Confirm it’s you</b>
          <small>Enter your password to {deactivate ? 'deactivate' : 'reactivate'} this account.</small>
        </div>
        <div className="ops-acct-field">
          <label className="sr-only" htmlFor="status-acct-pw">Your password</label>
          <PasswordInput id="status-acct-pw" aria-label="Your password" autoComplete="current-password" placeholder="Your password" value={password} required maxLength={200} disabled={busy} onChange={e => setPassword(e.target.value)} />
        </div>
      </div>
      {error && <p role="alert" className="ops-client-error">{error}</p>}
      <div className="ops-actions"><button type="button" className="ops-btn" disabled={busy} onClick={onClose}>Cancel</button>
        <button className={'ops-btn ' + (deactivate ? 'danger' : 'primary')} disabled={busy || !password}>{busy ? (deactivate ? 'Deactivating…' : 'Reactivating…') : (deactivate ? 'Deactivate account' : 'Reactivate account')}</button></div>
    </form>
  </Modal>;
}

type Dialog = { kind: 'edit' | 'status' | 'reset'; person: Staff } | null;

/** One account in the list. The Head gets Edit / Reset password / Unlock / Deactivate on active accounts and Reactivate on
 * deactivated ones; an Admin (outside the IT console) gets Reset password and Unlock where the server allows them: Employee
 * accounts only for a reset, anyone except the Head and other Admins for an unlock. */
function AccountRow({ person, me, head, onOpen }: { person: Staff; me: Staff; head: boolean; onOpen: (dialog: Dialog) => void }) {
  const { busy, unlock } = useUnlock();
  const self = person.id === me.id;
  const canReset = head ? !self && canResetPassword(me) : person.role === 'Employee';
  const canUnlock = head ? !self && canResetPassword(me) : person.role !== 'Head' && person.role !== 'Admin';
  const detail = [person.position, person.division && !person.position?.includes(person.division) ? person.division : ''].filter(Boolean).join(' · ');
  return <li className={'ops-acct' + (person.active ? '' : ' is-off')}>
    <span className="ops-avatar" aria-hidden="true">{initials(person.name)}</span>
    <div className="ops-acct-who"><b>{person.name}{self && <span className="ops-acct-you">You</span>}</b><small>{person.email}{person.username ? ' · @' + person.username : ''}</small></div>
    <div className="ops-acct-role"><span className="ops-acct-chip">{ROLE_LABEL[person.role]}</span>{detail && <small title={detail}>{detail}</small>}</div>
    <span className={'ops-acct-status ' + (person.active ? 'is-on' : 'is-off')}>{person.active ? <><i aria-hidden="true" />Active</> : <><UserX size={13} aria-hidden="true" />Deactivated</>}</span>
    <div className="ops-acct-actions">{person.active ? <>
      {head && <button type="button" className="ops-btn" onClick={() => onOpen({ kind: 'edit', person })}><Pencil size={14} aria-hidden="true" />Edit<span className="sr-only"> {person.name}</span></button>}
      {(head ? canReset : true) && <button type="button" className="ops-btn" disabled={!canReset} title={canReset ? undefined : 'Ask the Head to reset this account.'} aria-label={'Reset password for ' + person.name} onClick={() => onOpen({ kind: 'reset', person })}><KeyRound size={14} aria-hidden="true" />Reset password</button>}
      {(head ? canUnlock : true) && <button type="button" className="ops-btn" disabled={!canUnlock || busy === person.id} title={canUnlock ? undefined : 'Ask the Head to unlock this account.'} aria-label={'Unlock ' + person.name} onClick={() => void unlock(person)}><LockOpen size={14} aria-hidden="true" />{busy === person.id ? 'Unlocking…' : 'Unlock'}</button>}
      {head && !self && <button type="button" className="ops-btn danger" onClick={() => onOpen({ kind: 'status', person })}><UserX size={14} aria-hidden="true" />Deactivate<span className="sr-only"> {person.name}</span></button>}
    </> : head
      ? <button type="button" className="ops-btn" onClick={() => onOpen({ kind: 'status', person })}><UserCheck size={14} aria-hidden="true" />Reactivate<span className="sr-only"> {person.name}</span></button>
      : <small className="ops-acct-note">The Head can reactivate this account.</small>}
    </div>
  </li>;
}

/** Admin (the IT console's Accounts screen): one table row per account with Reset password and Unlock, shown only where the
 * server allows them: an Admin resets Employee accounts only and unlocks anyone except the Head and other Admins. */
function AdminRow({ person, onReset, focus }: { person: Staff; onReset: (p: Staff) => void; focus?: boolean }) {
  const { busy, unlock } = useUnlock(), row = useRef<HTMLTableRowElement>(null);
  const canReset = person.role === 'Employee', canUnlock = person.role !== 'Head' && person.role !== 'Admin';
  useEffect(() => { if (focus) row.current?.scrollIntoView({ block: 'center' }); }, [focus]);
  return <tr ref={row} data-row={person.id} className={focus ? 'is-focus' : undefined}>
    <td><span className="it-person"><span className="it-avatar" aria-hidden="true">{initials(person.name)}</span><b>{person.name}</b></span></td>
    <td className="it-none">{person.username || person.id}</td>
    <td>{ROLE_LABEL[person.role]}{person.division ? ' · ' + person.division : ''}</td>
    <td className={person.active ? undefined : 'it-none'}>{person.active ? 'Active' : 'Deactivated'}</td>
    <td className="it-act"><span className="it-row-actions">
      {canReset && <button type="button" className="it-btn is-sm" aria-label={'Reset password for ' + person.name} onClick={() => onReset(person)}><KeyRound aria-hidden="true" />Reset password</button>}
      {canUnlock && <button type="button" className="it-btn is-sm" disabled={busy === person.id} aria-label={'Unlock ' + person.name} onClick={() => void unlock(person)}><LockOpen aria-hidden="true" />{busy === person.id ? 'Unlocking…' : 'Unlock'}</button>}
    </span></td>
  </tr>;
}

type View = 'active' | 'off';
const VIEWS: [View, string][] = [['active', 'Active'], ['off', 'Deactivated']];
const byName = (a: Staff, b: Staff) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });

/** `inConsole` (the IT console's People › Reset a password, an Admin): a console table of Employees only (the accounts an Admin
 * may reset), under the console's own heading and the line about the Head's notice; `focus` marks one account.
 * Elsewhere (PO 2026-12-14): Active and Deactivated accounts are two tabs, so a deactivated account is never mistaken for a
 * working one; search and a role filter narrow the list. */
export default function UsersAndRoles({ user, users, onRefresh, inConsole = false, focus }: { user: Staff; users: Staff[]; onRefresh: () => Promise<void>; inConsole?: boolean; focus?: string }) {
  const [dialog, setDialog] = useState<Dialog>(null), [view, setView] = useState<View>('active'), [query, setQuery] = useState(''), [role, setRole] = useState<'' | Staff['role']>('');
  const tabs = useRef<(HTMLButtonElement | null)[]>([]);
  const head = canManageAccounts(user), list = useMemo(() => (head ? users.filter(p => p.role !== 'Admin') : users).slice().sort(byName), [head, users]);
  const counts = { active: list.filter(p => p.active).length, off: list.filter(p => !p.active).length };
  const needle = query.trim().toLowerCase(), roles = [...new Set(list.map(p => p.role))];
  const roleShown = role && roles.includes(role) ? role : ''; // the last account of that role may have changed role
  const shown = list.filter(p => (view === 'active') === p.active && (!roleShown || p.role === roleShown) && (!needle || [p.name, p.email, p.username || '', p.position || '', p.division || ''].some(v => v.toLowerCase().includes(needle))));
  if (inConsole && !head) return <div className="it-page">
    <div className="it-scroll-x"><table className="it-table it-rows" aria-label="Employee accounts">
      <thead><tr><th scope="col">Name</th><th scope="col">Username</th><th scope="col">Role</th><th scope="col">Status</th><th scope="col"><span className="sr-only">Actions</span></th></tr></thead>
      <tbody>{list.filter(p => p.role === 'Employee').map(p => <AdminRow key={p.id} person={p} onReset={person => setDialog({ kind: 'reset', person })} focus={p.id === focus} />)}</tbody>
    </table></div>
    {dialog?.kind === 'reset' && <ResetPassword target={dialog.person} onClose={() => setDialog(null)} />}
  </div>;
  const onTabKey = (event: React.KeyboardEvent, index: number) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? VIEWS.length - 1 : (index + (event.key === 'ArrowRight' ? 1 : VIEWS.length - 1)) % VIEWS.length;
    setView(VIEWS[next][0]); tabs.current[next]?.focus();
  };
  const filtered = Boolean(needle || roleShown);
  return <><div className="ops-heading"><div><h1>Users &amp; roles</h1><p>{head ? 'Create accounts and set roles. Admin accounts are managed by IT.' : 'Reset a password or unlock an account in an emergency. Role changes are made by the Head.'}</p></div>{head && <CreateAccount onRefresh={onRefresh} />}</div>
    <section className="ops-card ops-accounts" aria-label="Accounts">
      <div className="ops-acct-bar">
        <div className="ops-acct-tabs" role="tablist" aria-label="Account status">{VIEWS.map(([key, label], i) => <button key={key} ref={el => { tabs.current[i] = el; }} id={'ops-acct-tab-' + key} type="button" role="tab" aria-selected={view === key} aria-controls="ops-acct-panel" tabIndex={view === key ? 0 : -1} className={view === key ? 'active' : ''} onKeyDown={e => onTabKey(e, i)} onClick={() => setView(key)}>
          {key === 'off' ? <UserX size={15} aria-hidden="true" /> : <UserCheck size={15} aria-hidden="true" />}{label}<span className="ops-acct-count">{counts[key]}</span></button>)}</div>
        <div className="ops-acct-filters">
          <label className="ops-acct-search"><Search size={15} aria-hidden="true" /><span className="sr-only">Search accounts</span><input type="search" value={query} maxLength={100} placeholder="Search name, email or username" onChange={e => setQuery(e.target.value)} /></label>
          <label className="ops-acct-role-filter"><span className="sr-only">Filter by role</span><select value={roleShown} onChange={e => setRole(e.target.value as '' | Staff['role'])}><option value="">All roles</option>{HEAD_ROLES.concat('Admin').filter(r => roles.includes(r)).map(r => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}</select></label>
        </div>
      </div>
      <div id="ops-acct-panel" role="tabpanel" aria-labelledby={'ops-acct-tab-' + view}>
        {view === 'off' && counts.off > 0 && <p className="ops-acct-banner"><UserX size={15} aria-hidden="true" />These accounts can’t sign in. Their records and history are kept.{head ? ' Reactivate an account to let the person sign in again.' : ''}</p>}
        {shown.length ? <ul className="ops-acct-list">{shown.map(p => <AccountRow key={p.id} person={p} me={user} head={head} onOpen={setDialog} />)}</ul>
          : <div className="ops-acct-empty" role="status">{filtered
            ? <><b>No {view === 'off' ? 'deactivated' : 'active'} accounts match.</b><button type="button" className="ops-link" onClick={() => { setQuery(''); setRole(''); }}>Clear search and filter</button></>
            : view === 'off' ? <><b>No deactivated accounts.</b><span>When an account is deactivated, it moves here.</span></> : <b>No active accounts.</b>}</div>}
      </div>
    </section>
    {dialog?.kind === 'reset' && <ResetPassword target={dialog.person} onClose={() => setDialog(null)} />}
    {dialog?.kind === 'edit' && <EditAccount key={dialog.person.id} person={dialog.person} me={user} onClose={() => setDialog(null)} onRefresh={onRefresh} />}
    {dialog?.kind === 'status' && <AccountStatusDialog key={dialog.person.id} person={dialog.person} onClose={() => setDialog(null)} onRefresh={onRefresh}
      onDone={() => { setDialog(null); requestAnimationFrame(() => tabs.current[VIEWS.findIndex(([key]) => key === view)]?.focus()); }} />}</>;
}
