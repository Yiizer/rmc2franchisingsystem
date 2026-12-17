'use client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Building2, Check, CheckCircle2, Copy, KeyRound, MapPin, Plus, RefreshCw, Search, ShieldAlert, UserCheck, UserX, UsersRound } from 'lucide-react';
import { toast } from 'sonner';
import type { TeamMember } from '@/lib/operations/types';
import { api, initials, Modal, PasswordInput } from './operations-common';
import './operations-report-queue.css';
import './operations-administration.css';
import './operations-accounts.css';

// Division Head only: the SOAs of their own division. The server re-checks the role, the division and the password on every call;
// a Division Head cannot reactivate (the Head does that), so deactivated people only show as Inactive here.
type TeamResponse = { division: string; branches: string[]; members: TeamMember[] };
type Dialog = { kind: 'add' } | { kind: 'reset'; member: TeamMember } | { kind: 'deactivate'; member: TeamMember } | { kind: 'branch'; member: TeamMember } | null;
type TeamView = 'active' | 'off';
const TEAM_VIEWS: [TeamView, string][] = [['active', 'Active'], ['off', 'Deactivated']];

const suggestHandle = (name: string) => name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '').slice(0, 30);

export default function OwnerTeam() {
  const [data, setData] = useState<TeamResponse | null>(null), [loading, setLoading] = useState(true), [error, setError] = useState(''), [denied, setDenied] = useState(false), [dialog, setDialog] = useState<Dialog>(null);
  const [view, setView] = useState<TeamView>('active'), [query, setQuery] = useState('');
  const [attempt, setAttempt] = useState(0);
  const tabs = useRef<(HTMLButtonElement | null)[]>([]);
  const load = useCallback(() => { setLoading(true); setError(''); setAttempt(n => n + 1); }, []);
  useEffect(() => {
    let active = true;
    api<TeamResponse>('my-team').then(next => { if (active) { setData(next); setDenied(false); } })
      .catch(e => { if (!active) return; if ((e as { status?: number }).status === 403) setDenied(true); else setError((e as Error).message); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [attempt]);
  const division = data?.division || 'your division', branches = data?.branches || [];
  const members = useMemo(() => data?.members || [], [data]);
  const counts = useMemo(() => ({ active: members.filter(m => m.active).length, off: members.filter(m => !m.active).length }), [members]);
  const needle = query.trim().toLowerCase();
  const shown = useMemo(
    () => members.filter(m => (view === 'active') === m.active && (!needle || [m.name, m.email, m.username || '', m.branch || '', m.position || ''].some(v => v.toLowerCase().includes(needle)))),
    [members, view, needle],
  );
  const unset = branches.length ? members.filter(m => m.active && !m.branch).length : 0;
  const onTabKey = (event: React.KeyboardEvent, index: number) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? TEAM_VIEWS.length - 1 : (index + (event.key === 'ArrowRight' ? 1 : TEAM_VIEWS.length - 1)) % TEAM_VIEWS.length;
    setView(TEAM_VIEWS[next][0]);
    tabs.current[next]?.focus();
  };
  return <div className="ops-oc-page ops-oc-team">
    <div className="ops-heading"><div><h1>My team</h1><p>{data ? 'The SOAs in ' + data.division + '. Add people, reset a password or deactivate an account.' : 'The SOAs in your division.'}</p></div>{data && !denied && <button className="ops-btn primary" onClick={() => setDialog({ kind: 'add' })}><Plus size={16} aria-hidden="true" />Add SOA</button>}</div>
    {denied ? <div className="ops-card ops-pad ops-oc-empty" role="alert"><ShieldAlert size={28} aria-hidden="true" /><h2>You can’t manage a team</h2><p>Only a Division Head can add or manage SOAs.</p></div>
      : loading && !data ? <div className="ops-oc-skeletons ops-card" aria-busy="true"><span className="sr-only" role="status">Loading your team…</span>{[0, 1, 2].map(i => <div key={i} className="ops-skeleton" />)}</div>
      : error && !data ? <div className="ops-card ops-pad ops-oc-empty" role="alert"><h2>We couldn’t load your team</h2><p>{error}</p><button className="ops-btn primary" onClick={() => void load()}><RefreshCw size={15} aria-hidden="true" />Try again</button></div>
      : data && !members.length ? <section className="ops-card ops-oc-empty"><UsersRound size={28} aria-hidden="true" /><h2>No SOAs in {division} yet</h2><p>Add an SOA so they can submit inquiries for {division}.</p><button className="ops-btn primary" onClick={() => setDialog({ kind: 'add' })}><Plus size={16} aria-hidden="true" />Add SOA</button></section>
      : data && <>{unset > 0 && view === 'active' && <p className="ops-message amber ops-team-nudge" role="status"><MapPin size={17} aria-hidden="true" />{unset === 1 ? '1 SOA has' : unset + ' SOAs have'} no branch yet. Choose one so their new inquiries are filed under the right branch.</p>}
      <section className="ops-card ops-accounts ops-admin-users" aria-label={'SOAs in ' + data.division} aria-busy={loading}>
        <div className="ops-acct-bar">
          <div className="ops-acct-tabs" role="tablist" aria-label="SOA status">
            {TEAM_VIEWS.map(([key, label], i) => (
              <button key={key} ref={el => { tabs.current[i] = el; }} id={'ops-team-tab-' + key} type="button" role="tab" aria-selected={view === key} aria-controls="ops-team-panel" tabIndex={view === key ? 0 : -1} className={view === key ? 'active' : ''} onKeyDown={e => onTabKey(e, i)} onClick={() => setView(key)}>
                {key === 'off' ? <UserX size={15} aria-hidden="true" /> : <UserCheck size={15} aria-hidden="true" />}{label}<span className="ops-acct-count">{counts[key]}</span>
              </button>
            ))}
          </div>
          <div className="ops-acct-filters">
            <label className="ops-acct-search"><Search size={15} aria-hidden="true" /><span className="sr-only">Search SOAs</span><input type="search" value={query} maxLength={100} placeholder="Search name, email or branch" onChange={e => setQuery(e.target.value)} /></label>
          </div>
        </div>
        <div id="ops-team-panel" role="tabpanel" aria-labelledby={'ops-team-tab-' + view}>
          {shown.length ? shown.map(m => <div className="ops-user-row" key={m.id}>
            <span className="ops-avatar">{initials(m.name)}</span>
            <div><b>{m.name}</b><small>{m.email}</small><small>{m.username ? '@' + m.username : ''}</small></div>
            <div><span>{m.position || 'SOA'}</span><small className={m.branch ? 'ops-team-branch' : 'ops-team-branch is-unset'}><MapPin size={12} aria-hidden="true" />{m.branch || 'Branch not set'}</small>{m.phone && <small>{m.phone}</small>}</div>
            <span className={'ops-badge ' + (m.active ? 'green' : 'slate')}><span className="ops-dot" />{m.active ? (m.mustChangePassword ? 'Active · must set a password' : 'Active') : 'Deactivated'}</span>
            <div className="ops-user-extra">{m.active ? <>{branches.length > 0 && <button className="ops-btn" aria-label={(m.branch ? 'Change branch for ' : 'Set branch for ') + m.name} onClick={() => setDialog({ kind: 'branch', member: m })}><MapPin size={14} aria-hidden="true" />{m.branch ? 'Change branch' : 'Set branch'}</button>}<button className="ops-btn" aria-label={'Reset password for ' + m.name} onClick={() => setDialog({ kind: 'reset', member: m })}><KeyRound size={14} aria-hidden="true" />Reset password</button><button className="ops-btn danger" aria-label={'Deactivate ' + m.name} onClick={() => setDialog({ kind: 'deactivate', member: m })}><UserX size={14} aria-hidden="true" />Deactivate</button></> : <span className="ops-user-locked">Ask the Head to reactivate this account.</span>}</div>
          </div>) : <div className="ops-acct-empty">
            <b>{needle ? 'No matching SOAs' : view === 'off' ? 'No deactivated SOAs' : 'No active SOAs'}</b>
            <span>{needle ? 'Try a different name, email, or branch.' : view === 'off' ? 'Deactivated SOAs in your division will appear here.' : 'Add an SOA or ask the Head to reactivate an existing account.'}</span>
            {needle && <button type="button" className="ops-btn" onClick={() => setQuery('')}>Clear search</button>}
          </div>}
        </div>
      </section></>}
    {error && data && <p className="ops-message amber" role="alert">{error} <button className="ops-btn" onClick={() => void load()}>Try again</button></p>}
    {dialog?.kind === 'branch' && <BranchSoa member={dialog.member} branches={branches} onClose={() => setDialog(null)} onDone={() => { setDialog(null); void load(); }} />}
    {dialog?.kind === 'add' && <AddSoa division={division} branches={branches} onClose={() => setDialog(null)} onDone={() => void load()} />}
    {dialog?.kind === 'reset' && <ResetSoa member={dialog.member} onClose={() => setDialog(null)} />}
    {dialog?.kind === 'deactivate' && <DeactivateSoa member={dialog.member} onClose={() => setDialog(null)} onDone={() => { setDialog(null); void load(); }} />}
  </div>;
}

function Credentials({ name, username, temporaryPassword, lead, onDone }: { name: string; username?: string; temporaryPassword: string; lead: string; onDone: () => void }) {
  const [copied, setCopied] = useState<'user' | 'pass' | ''>('');
  const copy = async (which: 'user' | 'pass', value: string) => {
    try { await navigator.clipboard.writeText(value); setCopied(which); setTimeout(() => setCopied(''), 2000); } catch { /* clipboard unavailable */ }
  };
  return <div className="ops-pad ops-acct-modal">
    <div className="ops-message green"><CheckCircle2 size={22} aria-hidden="true" /><div><b>{lead} {name}</b><p>They must set a new password at first sign-in.</p></div></div>
    <div className="ops-acct-grid">
      {username && <div className="ops-acct-field">
        <div className="ops-acct-field-top"><label htmlFor="soa-cred-user">Username</label><button type="button" className="ops-acct-copy" onClick={() => void copy('user', username)}>{copied === 'user' ? <><Check size={12} aria-hidden="true" />Copied</> : <><Copy size={12} aria-hidden="true" />Copy</>}</button></div>
        <input id="soa-cred-user" aria-label="Username" readOnly value={username} onFocus={e => e.currentTarget.select()} />
      </div>}
      <div className={'ops-acct-field' + (username ? '' : ' wide')}>
        <div className="ops-acct-field-top"><label htmlFor="soa-cred-pass">Temporary password</label><button type="button" className="ops-acct-copy" onClick={() => void copy('pass', temporaryPassword)}>{copied === 'pass' ? <><Check size={12} aria-hidden="true" />Copied</> : <><Copy size={12} aria-hidden="true" />Copy</>}</button></div>
        <input id="soa-cred-pass" aria-label="Temporary password" readOnly value={temporaryPassword} onFocus={e => e.currentTarget.select()} />
      </div>
    </div>
    <p className="ops-acct-note">Shown once. Share these credentials privately with this person.</p>
    <div className="ops-actions"><button className="ops-btn primary" onClick={onDone}>Done</button></div>
  </div>;
}

function AddSoa({ division, branches, onClose, onDone }: { division: string; branches: string[]; onClose: () => void; onDone: () => void }) {
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [created, setCreated] = useState<{ user: TeamMember; temporaryPassword: string } | null>(null);
  const [fullName, setFullName] = useState(''), [username, setUsername] = useState('');
  const suggestion = suggestHandle(fullName);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault(); setBusy(true); setError('');
    const form = new FormData(event.currentTarget), phone = String(form.get('phone') || '').trim();
    try {
      const result = await api<{ user: TeamMember; temporaryPassword: string }>('my-team/create', { name: form.get('name'), username: form.get('username'), email: form.get('email'), position: String(form.get('position') || '').trim() || 'SOA', ...(branches.length ? { branch: form.get('branch') } : {}), ...(phone ? { phone } : {}), currentPassword: form.get('password') });
      setCreated(result); onDone();
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }
  return <Modal title="Add SOA" onClose={() => { if (!busy) onClose(); }}>{created
    ? <Credentials lead="Account created for" name={created.user.name} username={created.user.username} temporaryPassword={created.temporaryPassword} onDone={onClose} />
    : <form className="ops-pad ops-acct-modal" onSubmit={submit}>
      <div className="ops-acct-ctx" aria-label="Division">
        <strong><Building2 size={14} aria-hidden="true" />{division}</strong>
        <span>SOAs you add always join your division</span>
      </div>

      <div className="ops-acct-sec">
        <p className="ops-acct-sec-title">Assignment</p>
        <div className="ops-acct-grid">
          {branches.length > 0 && <div className="ops-acct-field">
            <div className="ops-acct-field-top"><label htmlFor="add-soa-branch">Branch <span className="ops-acct-req" aria-hidden="true">*</span></label></div>
            <select id="add-soa-branch" aria-label="Branch" name="branch" required defaultValue="" disabled={busy}>
              <option value="" disabled>Choose the branch they handle…</option>
              {branches.map(b => <option key={b}>{b}</option>)}
            </select>
            <small>Their new inquiries are filed under this branch.</small>
          </div>}
          <div className={'ops-acct-field' + (branches.length ? '' : ' wide')}>
            <div className="ops-acct-field-top"><label htmlFor="add-soa-pos">Position</label></div>
            <input id="add-soa-pos" aria-label="Position" name="position" maxLength={200} defaultValue="SOA" disabled={busy} />
            <small>Shown on their profile and team list.</small>
          </div>
        </div>
      </div>

      <div className="ops-acct-sec">
        <p className="ops-acct-sec-title">Account details</p>
        <div className="ops-acct-grid">
          <div className="ops-acct-field">
            <div className="ops-acct-field-top"><label htmlFor="add-soa-name">Full name <span className="ops-acct-req" aria-hidden="true">*</span></label></div>
            <input id="add-soa-name" aria-label="Full name" name="name" value={fullName} onChange={e => setFullName(e.target.value)} required minLength={2} maxLength={100} autoComplete="off" placeholder="e.g. Ana Reyes" disabled={busy} />
          </div>
          <div className="ops-acct-field">
            <div className="ops-acct-field-top">
              <label htmlFor="add-soa-user">Username <span className="ops-acct-req" aria-hidden="true">*</span></label>
              {suggestion.length >= 3 && suggestion !== username && <button type="button" className="ops-acct-suggest" onClick={() => setUsername(suggestion)}>Use @{suggestion}</button>}
            </div>
            <input id="add-soa-user" aria-label="Username" name="username" value={username} onChange={e => setUsername(e.target.value)} autoComplete="off" required minLength={3} maxLength={50} placeholder="anareyes" disabled={busy} />
          </div>
          <div className="ops-acct-field">
            <div className="ops-acct-field-top"><label htmlFor="add-soa-email">Email <span className="ops-acct-req" aria-hidden="true">*</span></label></div>
            <input id="add-soa-email" aria-label="Email" name="email" type="email" required maxLength={254} placeholder="name@company.com" disabled={busy} />
          </div>
          <div className="ops-acct-field">
            <div className="ops-acct-field-top"><label htmlFor="add-soa-phone">Phone</label><span className="ops-acct-opt">Optional</span></div>
            <input id="add-soa-phone" aria-label="Phone (optional)" name="phone" type="tel" maxLength={40} autoComplete="off" placeholder="0917 123 4567" disabled={busy} />
          </div>
        </div>
      </div>

      <div className="ops-acct-confirm">
        <div className="ops-acct-confirm-copy">
          <b>Confirm it’s you</b>
          <small>Enter your password to authorize adding this SOA.</small>
        </div>
        <div className="ops-acct-field">
          <label className="sr-only" htmlFor="add-soa-pw">Your password</label>
          <PasswordInput id="add-soa-pw" aria-label="Your password" name="password" autoComplete="current-password" placeholder="Your password" required maxLength={200} disabled={busy} />
        </div>
      </div>

      {error && <p role="alert" className="ops-client-error">{error}</p>}
      <div className="ops-actions">
        <button type="button" className="ops-btn" disabled={busy} onClick={onClose}>Cancel</button>
        <button className="ops-btn primary" disabled={busy}>{busy ? 'Adding…' : 'Add SOA'}</button>
      </div>
    </form>}</Modal>;
}

function ResetSoa({ member, onClose }: { member: TeamMember; onClose: () => void }) {
  const [password, setPassword] = useState(''), [busy, setBusy] = useState(false), [error, setError] = useState(''), [done, setDone] = useState<{ temporaryPassword: string } | null>(null);
  async function submit(event: React.FormEvent) {
    event.preventDefault(); setBusy(true); setError('');
    try { setDone(await api<{ temporaryPassword: string }>('my-team/' + encodeURIComponent(member.id) + '/reset-password', { currentPassword: password })); setPassword(''); }
    catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }
  return <Modal title={'Reset password for ' + member.name + '?'} onClose={() => { if (!busy) onClose(); }}>{done
    ? <Credentials lead="Password reset for" name={member.name} username={member.username} temporaryPassword={done.temporaryPassword} onDone={onClose} />
    : <form className="ops-pad ops-acct-modal" onSubmit={submit}><p className="ops-acct-note">A temporary password is shown once. {member.name} must set a new one at next sign-in.</p><div className="ops-acct-confirm"><div className="ops-acct-confirm-copy"><b>Confirm it’s you</b><small>Enter your password to reset this account.</small></div><div className="ops-acct-field"><label className="sr-only" htmlFor="reset-soa-pw">Your password</label><PasswordInput id="reset-soa-pw" aria-label="Your password" autoComplete="current-password" placeholder="Your password" value={password} onChange={e => setPassword(e.target.value)} required maxLength={200} /></div></div>{error && <p role="alert" className="ops-client-error">{error}</p>}<div className="ops-actions"><button type="button" className="ops-btn" disabled={busy} onClick={onClose}>Cancel</button><button className="ops-btn primary" disabled={busy || !password}>{busy ? 'Resetting…' : 'Reset password'}</button></div></form>}</Modal>;
}

function DeactivateSoa({ member, onClose, onDone }: { member: TeamMember; onClose: () => void; onDone: () => void }) {
  const [password, setPassword] = useState(''), [busy, setBusy] = useState(false), [error, setError] = useState('');
  async function submit(event: React.FormEvent) {
    event.preventDefault(); setBusy(true); setError('');
    try { await api('my-team/' + encodeURIComponent(member.id) + '/deactivate', { currentPassword: password }); toast.success(member.name + ' was deactivated'); onDone(); }
    catch (e) { setError((e as Error).message); setBusy(false); }
  }
  return <Modal title={'Deactivate ' + member.name + '?'} onClose={() => { if (!busy) onClose(); }}>
    <form className="ops-pad ops-acct-modal" onSubmit={submit}><p className="ops-acct-note">{member.name} will be signed out and won’t be able to sign in. Their clients and history stay. Only the Head can turn the account back on.</p><div className="ops-acct-confirm"><div className="ops-acct-confirm-copy"><b>Confirm it’s you</b><small>Enter your password to deactivate this SOA.</small></div><div className="ops-acct-field"><label className="sr-only" htmlFor="deact-soa-pw">Your password</label><PasswordInput id="deact-soa-pw" aria-label="Your password" autoComplete="current-password" placeholder="Your password" value={password} onChange={e => setPassword(e.target.value)} required maxLength={200} /></div></div>{error && <p role="alert" className="ops-client-error">{error}</p>}<div className="ops-actions"><button type="button" className="ops-btn" disabled={busy} onClick={onClose}>Cancel</button><button className="ops-btn danger" disabled={busy || !password}>{busy ? 'Deactivating…' : 'Deactivate'}</button></div></form></Modal>;
}

function BranchSoa({ member, branches, onClose, onDone }: { member: TeamMember; branches: string[]; onClose: () => void; onDone: () => void }) {
  const [branch, setBranch] = useState(member.branch || ''), [busy, setBusy] = useState(false), [error, setError] = useState('');
  async function submit(event: React.FormEvent) {
    event.preventDefault(); setBusy(true); setError('');
    try { await api('my-team/' + encodeURIComponent(member.id) + '/branch', { branch }); toast.success(member.name + ' now handles ' + branch); onDone(); }
    catch (e) { setError((e as Error).message); setBusy(false); }
  }
  return <Modal title={(member.branch ? 'Change branch for ' : 'Set branch for ') + member.name} onClose={() => { if (!busy) onClose(); }}>
    <form className="ops-pad ops-acct-modal" onSubmit={submit}><div className="ops-acct-field"><div className="ops-acct-field-top"><label htmlFor="branch-soa-sel">Branch</label></div><select id="branch-soa-sel" aria-label="Branch" value={branch} onChange={e => setBranch(e.target.value)} required><option value="" disabled>Choose a branch…</option>{branches.map(b => <option key={b}>{b}</option>)}</select><small>Only new inquiries use the new branch. Clients {member.name} already has keep the branch they were filed under.</small></div>{error && <p role="alert" className="ops-client-error">{error}</p>}<div className="ops-actions"><button type="button" className="ops-btn" disabled={busy} onClick={onClose}>Cancel</button><button className="ops-btn primary" disabled={busy || !branch || branch === member.branch}>{busy ? 'Saving…' : 'Save branch'}</button></div></form></Modal>;
}
