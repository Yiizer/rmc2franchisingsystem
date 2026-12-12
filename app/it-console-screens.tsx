'use client';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { LockOpen, LogOut, RefreshCw } from 'lucide-react';
import { toast } from 'sonner';
import type { ItActivity, ItEmails, ItEmailStatus, ItInbox, ItOverview, ItScreen, ItSessions, ItSignins, MailStatus, Staff } from '@/lib/operations/types';
import { useItApi } from './it-console-api';
import { clock, dayLabel, plural, unclearAsk, when } from './it-console-format';
import { Card, Legend, Strip } from './it-console-overview';
import type { ItGo } from './it-console-shell';
import { ROLE_LABEL } from './operations-accounts';
import UsersAndRoles from './operations-accounts';
import { StoredFiles, type SweepView } from './operations-administration';
import { IntegrationsPanel } from './operations-integrations';
import { AccountSettings } from './operations-settings';

// The IT console's detail screens (redesign 2026-11-30 R2, mockup v5 style): one heading per screen, white cards under it,
// every figure in plain words. Loading shows grey bars at the real size; a failed reload keeps what was on screen and says when
// it was last updated. No screen shows an email recipient, subject or body, a client or a company name.

const Bar = ({ w, h = 10 }: { w: number | string; h?: number }) => <span className="it-sk" aria-hidden="true" style={{ width: w, height: h }} />;

// ---- Shared pieces ----

export type View<T> = { data?: T; error?: string; at?: number; busy: boolean; reload: () => Promise<void> };
/** GET one view. State is set only when the answer arrives (never synchronously in the effect); a failed reload keeps the data. */
export function useView<T>(path: string): View<T> {
  const itApi = useItApi();
  const [state, setState] = useState<{ data?: T; error?: string; at?: number }>({}), [busy, setBusy] = useState(false);
  const alive = useRef(true);
  const fetchOnce = useCallback(() => itApi<T>(path).then(data => ({ data, at: Date.now() }), (error: Error) => ({ error: error.message || 'Please try again.' })), [itApi, path]);
  const apply = useCallback((next: { data?: T; at?: number; error?: string }) => setState(prev => next.error ? { ...prev, error: next.error } : next), []);
  useEffect(() => {
    alive.current = true;
    void fetchOnce().then(next => { if (alive.current) apply(next); });
    return () => { alive.current = false; };
  }, [fetchOnce, apply]);
  const reload = useCallback(async () => {
    setBusy(true);
    const next = await fetchOnce();
    if (alive.current) { apply(next); setBusy(false); }
  }, [fetchOnce, apply]);
  return { ...state, busy, reload };
}
type Loadable = Pick<View<unknown>, 'data' | 'error' | 'at' | 'busy' | 'reload'>;
/** Several views read as one: loaded when all are, failed when any failed, reloaded together. */
function joined(views: Loadable[]): Loadable {
  const ats = views.map(view => view.at || 0);
  return { data: views.every(view => view.data) ? true : undefined, error: views.find(view => view.error)?.error, at: ats.length ? Math.min(...ats) : 0, busy: views.some(view => view.busy), reload: async () => { await Promise.all(views.map(view => view.reload())); } };
}

/** The screen's one heading, the freshness stamp, Refresh (Retry after a failed reload) and any screen tools. */
export function ScreenHead({ title, view, what, children }: { title: string; view?: Loadable; what?: string; children?: ReactNode }) {
  const stale = !!(view?.data && view.error);
  return <div className="it-head">
    <h1>{title}</h1>
    <div className="it-head-tools">
      {view && (stale ? <span className="it-stamp is-bad" role="alert">Couldn&apos;t update {what}. Last updated {clock(view.at!)}.</span>
        : view.data ? <span className="it-stamp">Updated {clock(view.at!)}</span> : !view.error && <span className="sr-only" role="status">Loading {what}…</span>)}
      {view && <button type="button" className="it-btn" onClick={() => void view.reload()} disabled={view.busy}><RefreshCw aria-hidden="true" className={view.busy ? 'it-spin' : ''} />{stale ? 'Retry' : 'Refresh'}</button>}
      {children}
    </div>
  </div>;
}
/** Nothing on screen yet and the load failed. */
export function LoadError({ what, view }: { what: string; view: Pick<Loadable, 'error' | 'busy' | 'reload'> }) {
  return <div className="it-load-error" role="alert"><p>Couldn&apos;t load {what}. {view.error}</p><button type="button" className="it-btn" disabled={view.busy} onClick={() => void view.reload()}>Retry</button></div>;
}
/** Loading rows: grey bars at the size of the real cells. */
export function SkRows({ widths, rows = 5 }: { widths: (number | string)[]; rows?: number }) {
  return <>{Array.from({ length: rows }, (_, r) => <tr key={r} aria-hidden="true">{widths.map((w, c) => <td key={c}><Bar w={typeof w === 'number' ? w : `${Math.max(30, parseInt(w) - ((r * 7 + c * 5) % 18))}%`} /></td>)}</tr>)}</>;
}
const Empty = ({ children }: { children: ReactNode }) => <p className="it-empty">{children}</p>;
/** A focused row (from the search or a link) scrolls into view once the rows are on screen. */
function useScrollTo(focus: string | undefined, ready: boolean) {
  useEffect(() => {
    if (!focus || !ready) return;
    [...document.querySelectorAll<HTMLElement>('[data-row]')].find(el => el.dataset.row === focus)?.scrollIntoView({ block: 'center' });
  }, [focus, ready]);
}
/** Tabs that are addresses: each opens its own #it/<screen>, so a link or an alert can open one directly. */
function Tabs({ label, tabs, current, onGo }: { label: string; tabs: { screen: ItScreen; label: string }[]; current: ItScreen; onGo: ItGo }) {
  return <nav className="it-tabs" aria-label={label}>{tabs.map(tab => <a key={tab.screen} href={'#it/' + tab.screen} aria-current={tab.screen === current ? 'page' : undefined} onClick={e => { e.preventDefault(); onGo(tab.screen); }}>{tab.label}</a>)}</nav>;
}

// ---- Email ----

const KIND: Record<string, string> = { proposal: 'Proposal reply', details: 'Details request', decline: 'Decline notice' };
const EMAIL_STATUS: Record<ItEmailStatus, { label: string; tone: string }> = { sent: { label: 'Sent', tone: 'ok' }, waiting: { label: 'Waiting', tone: 'none' }, failed: { label: 'Failed', tone: 'bad' }, unclear: { label: 'Unclear', tone: 'warn' } };
const PILL: Record<string, string> = { ok: 'p-ok', warn: 'p-warn', bad: 'p-bad', unknown: 'p-none' };
type InboxRun = { added: number; imported: number; checkedAt: string; connected: boolean };
export function ItEmailScreen({ screen, focus }: { screen: ItScreen; focus?: string }) {
  const overview = useView<ItOverview>('it/overview'), emails = useView<ItEmails>('it/emails'), inbox = useView<ItInbox>('it/inbox'), itApi = useItApi();
  const view = joined([overview, emails, inbox]), [checking, setChecking] = useState(false);
  const row = overview.data?.services.find(service => service.service === 'inbox'), today = overview.data?.today, at = emails.at || 0;
  const lastCheck = inbox.data ? [inbox.data.lastOk, inbox.data.lastFailure?.at].filter(Boolean).sort().at(-1) : undefined;
  useScrollTo(focus, !!emails.data);
  useEffect(() => { if (screen === 'inbox' && view.data) document.getElementById('it-inbox')?.scrollIntoView({ block: 'start' }); }, [screen, view.data]);
  async function check() {
    setChecking(true);
    try {
      const result = await itApi<InboxRun>('inbound/check', {});
      if (!result.connected) toast.message('No inbox is connected to this app, so there was nothing to check.');
      else toast.success(`Inbox checked at ${clock(Date.parse(result.checkedAt))}: ${plural(result.added, 'new message')}, ${result.imported} added as inquiries.`);
    } catch (error) { toast.error(`Couldn't check the inbox. ${(error as Error).message}`); }
    await Promise.all([overview.reload(), inbox.reload()]);
    setChecking(false);
  }
  return <div className="it-screen it-email" aria-busy={!view.data && !view.error}>
    <ScreenHead title="Email" view={view} what="email" />
    {!view.data && view.error ? <LoadError what="email" view={view} /> : <>
      <Card title="Now" className="it-status-card">
        <div className="it-status-line">
          <b>Receiving forms</b>
          {row ? <><span className={'it-pill ' + PILL[row.state]}>{row.now}</span><span className="it-status-say">{row.say}{lastCheck ? ` Last checked ${when(lastCheck, at)}.` : ''}</span></> : <Bar w="50%" />}
          <button type="button" className="it-btn is-sm" disabled={checking || !row} onClick={() => void check()}><RefreshCw aria-hidden="true" className={checking ? 'it-spin' : ''} />{checking ? 'Checking…' : 'Check now'}</button>
        </div>
        <div className="it-status-line">
          <b>Sending emails</b>
          {today ? <span className="it-status-say">{plural(today.emailsSent, 'email')} sent today, <span className={today.emailsWaiting ? 'is-look' : undefined}>{today.emailsWaiting} waiting</span>, <span className={today.emailsFailed ? 'is-look' : undefined}>{today.emailsFailed} failed</span>.</span> : <Bar w="40%" />}
        </div>
      </Card>
      <Card title="Recent emails" hint="the last 7 days, newest first. Recipients, subjects and message text are never shown.">
        <div className="it-scroll-x"><table className="it-table it-rows">
          <thead><tr><th scope="col">Email</th><th scope="col">Reference number</th><th scope="col">Status</th><th scope="col">What to do</th><th scope="col">When</th></tr></thead>
          <tbody>{!emails.data ? <SkRows widths={[120, 130, 60, '40%', 70]} />
            : emails.data.rows.map(email => <tr key={email.id} data-row={email.id} className={email.id === focus ? 'is-focus' : undefined}>
              <td className="it-strong">{KIND[email.kind] || 'Email'}</td>
              <td>{email.reference}</td>
              <td><span className={'it-pill p-' + EMAIL_STATUS[email.status].tone}>{EMAIL_STATUS[email.status].label}</span></td>
              <td className="it-wrap">{email.status === 'unclear' ? <span className="it-ask">{unclearAsk(email.kind)}</span> : email.status === 'failed' ? 'It was not sent again.' : email.status === 'waiting' ? 'Still in the queue.' : <span className="it-none">Nothing</span>}</td>
              <td className="it-when">{when(email.updatedAt || email.createdAt, at)}</td>
            </tr>)}</tbody>
        </table></div>
        {emails.data && !emails.data.rows.length && <Empty>No emails in the last 7 days.</Empty>}
      </Card>
      <Card title="Inbox checks" hint="last 24 hours, one block per hour" id="it-inbox">
        <div className="it-strip-row">{row && overview.data ? <Strip service="inbox" cells={row.cells} counts={row.counts} now={Date.parse(overview.data.checkedAt)} /> : <Bar w={214} h={20} />}
          {row && <span className="it-status-say">{plural(row.counts.reduce((n, c) => n + c.ok + c.failed, 0), 'check')}, {row.counts.reduce((n, c) => n + c.failed, 0)} failed</span>}</div>
        <Legend />
      </Card>
    </>}
  </div>;
}

// ---- People ----

const PEOPLE_TABS: { screen: ItScreen; label: string }[] = [{ screen: 'signins', label: 'Sign-in problems' }, { screen: 'sessions', label: 'Signed in now' }, { screen: 'accounts', label: 'Reset a password' }];
/** The IT Admin may unlock anyone but the Head and other Admins (server rule in lib/operations/accounts.ts). */
const canUnlock = (person?: Staff) => person?.role !== 'Head' && person?.role !== 'Admin';
export function ItPeopleScreen({ screen, user, users, focus, onGo, onRefresh }: { screen: ItScreen; user: Staff; users: Staff[]; focus?: string; onGo: ItGo; onRefresh: () => Promise<void> }) {
  // One heading for the screen; its Refresh reloads the open tab.
  const head = (view?: Loadable, what?: string) => <><ScreenHead title="People" view={view} what={what} /><Tabs label="People" tabs={PEOPLE_TABS} current={screen} onGo={onGo} /></>;
  return <div className="it-screen it-people">
    {screen === 'sessions' ? <SignedIn head={head} /> : screen === 'accounts' ? <>{head()}<Card title="Reset a password" hint="Employees only. The Head resets everyone else.">
      <p className="it-card-note">The Head is told about every password reset.</p>
      <div className="ops-app it-embed"><UsersAndRoles user={user} users={users} onRefresh={onRefresh} inConsole focus={focus} /></div>
    </Card></> : <SignInProblems users={users} head={head} />}
  </div>;
}
type Head = (view?: Loadable, what?: string) => ReactNode;
function SignInProblems({ users, head }: { users: Staff[]; head: Head }) {
  const view = useView<ItSignins>('it/signins'), { data } = view, itApi = useItApi();
  const [unlocking, setUnlocking] = useState(''), at = view.at || 0, byId = useMemo(() => new Map(users.map(person => [person.id, person])), [users]);
  async function unlock(id: string, name: string) {
    setUnlocking(id);
    try { await itApi('unlock-account', { userId: id }); toast.success('Sign-in unlocked for ' + name); await view.reload(); }
    catch (error) { toast.error((error as Error).message); }
    finally { setUnlocking(''); }
  }
  if (!data && view.error) return <>{head()}<LoadError what="sign-in problems" view={view} /></>;
  return <>{head(view, 'sign-in problems')}<div className="it-cards" aria-busy={!data && !view.error}>
    <Card title="Locked accounts" hint="after too many wrong passwords">
      <table className="it-table it-rows">
        <thead><tr><th scope="col">Account</th><th scope="col">Unlocks by itself at</th><th scope="col"><span className="sr-only">Action</span></th></tr></thead>
        <tbody>{data ? data.locked.map(row => <tr key={row.id}>
          <td className="it-strong">{row.name}</td><td>{when(row.until, at)}</td>
          <td className="it-act">{canUnlock(byId.get(row.id)) ? <button type="button" className="it-btn is-sm" disabled={unlocking === row.id} onClick={() => void unlock(row.id, row.name)}><LockOpen aria-hidden="true" />{unlocking === row.id ? 'Unlocking…' : 'Unlock'}</button> : <span className="it-none">The Head can unlock this account</span>}</td>
        </tr>) : <SkRows widths={[120, 80, 60]} rows={2} />}</tbody>
      </table>
      {data && !data.locked.length && <Empty>No account is locked.</Empty>}
    </Card>
    <Card title="Wrong passwords today" hint="since midnight, by account">
      <table className="it-table it-rows">
        <thead><tr><th scope="col">Account</th><th scope="col" className="is-num">Times</th><th scope="col">Last time</th></tr></thead>
        <tbody>{data ? data.failures.map(row => <tr key={row.id || 'unknown'}>
          <td className={row.id ? 'it-strong' : 'it-none'}>{row.id ? row.name : 'A username no account has'}</td><td className="is-num">{row.count}</td><td>{when(row.lastAt, at)}</td>
        </tr>) : <SkRows widths={[120, 20, 70]} rows={3} />}</tbody>
      </table>
      {data && !data.failures.length && <Empty>No wrong passwords today.</Empty>}
    </Card>
  </div></>;
}
function SignedIn({ head }: { head: Head }) {
  const view = useView<ItSessions>('it/sessions'), { data } = view, at = view.at || 0;
  const total = data?.rows.reduce((n, row) => n + row.sessions, 0) || 0;
  if (!data && view.error) return <>{head()}<LoadError what="who is signed in" view={view} /></>;
  return <>{head(view, 'who is signed in')}<Card title="Signed in now" hint={data ? `${plural(data.rows.length, 'person', 'people')}, ${plural(total, 'session')}. A session ends when its time runs out or the person signs out.` : undefined}>
    <div className="it-scroll-x" aria-busy={!data && !view.error}><table className="it-table it-rows">
      <thead><tr><th scope="col">Name</th><th scope="col">Role</th><th scope="col" className="is-num">Sessions</th><th scope="col">Last sign-in</th></tr></thead>
      <tbody>{data ? data.rows.map(row => <tr key={row.id}>
        <td className="it-strong">{row.name}</td><td>{ROLE_LABEL[row.role] || row.role}</td><td className="is-num">{row.sessions}</td>
        <td>{row.lastSignIn ? when(row.lastSignIn, at) : <span className="it-none">Not recorded</span>}</td>
      </tr>) : <SkRows widths={[130, 70, 20, 80]} rows={4} />}</tbody>
    </table></div>
    {data && !data.rows.length && <Empty>Nobody is signed in.</Empty>}
  </Card></>;
}

// ---- Storage ----

type Health = { checkedAt: string; services: { name: string; state: 'healthy' | 'available' | 'offline' | 'simulated'; detail: string }[] };
/** File storage in plain words: working and private, or what is wrong. */
function storageWords(service?: Health['services'][number]): { tone: string; text: string } {
  if (!service) return { tone: 'unknown', text: 'Not checked yet.' };
  if (service.state === 'healthy' || service.state === 'available') return { tone: 'ok', text: 'Working and private. Files can be saved and read.' };
  if (/public/i.test(service.detail)) return { tone: 'bad', text: 'Anyone with a link can open stored files. The storage must be made private.' };
  return { tone: 'bad', text: "Not working. Files can't be saved or read right now, so uploads and PDFs fail." };
}
export function ItStorageScreen() {
  const view = useView<Health>('monitoring'), { data } = view;
  // Refresh (and Retry) reload both the storage check and the unused-files part.
  const [refreshKey, setRefreshKey] = useState(0), both = { ...view, reload: async () => { setRefreshKey(n => n + 1); await view.reload(); } };
  const [{ sweep, at }, setSweep] = useState<{ sweep?: SweepView; at: number }>({ at: 0 });
  const onSweep = useCallback((next: SweepView) => setSweep({ sweep: next, at: Date.now() }), []);
  const words = storageWords(data?.services.find(service => /storage/i.test(service.name)));
  return <div className="it-screen it-storage" aria-busy={!data && !view.error}>
    <ScreenHead title="Storage" view={both} what="file storage" />
    {!data && view.error ? <LoadError what="file storage" view={both} /> : <Card title="File storage" hint="where forms, PDFs and attachments are kept">
      <div className="it-status-line">{data ? <><span className={'it-pill ' + PILL[words.tone]}>{words.tone === 'ok' ? 'Working' : 'Not working'}</span><span className="it-status-say">{words.text}</span></> : <Bar w="50%" />}</div>
    </Card>}
    <Card title="Unused files" hint={sweep ? sweep.scannedAt ? `${plural(sweep.unused, 'file')} left over from stopped uploads, found ${when(sweep.scannedAt, at)}` : 'not scanned yet' : undefined} className="it-sweep">
      <div className="ops-app it-embed"><StoredFiles onChange={onSweep} inConsole refreshKey={refreshKey} /></div>
    </Card>
  </div>;
}

// ---- Activity log ----

export function ItActivityScreen() {
  const view = useView<ItActivity>('it/activity'), { data } = view, at = view.at || 0;
  const [actor, setActor] = useState('');
  const actors = useMemo(() => [...new Map((data?.rows || []).map(row => [row.actorId, row.actor])).entries()].sort((a, b) => a[1].localeCompare(b[1])), [data]);
  const groups = useMemo(() => {
    const out: { day: string; rows: ItActivity['rows'] }[] = [];
    for (const row of data?.rows.filter(r => !actor || r.actorId === actor) || []) { const day = dayLabel(row.at, at); if (out.at(-1)?.day === day) out.at(-1)!.rows.push(row); else out.push({ day, rows: [row] }); }
    return out;
  }, [data, actor, at]);
  return <div className="it-screen it-activity-log" aria-busy={!data && !view.error}>
    <ScreenHead title="Activity log" view={view} what="the activity log">
      <label className="it-select">Person
        <select value={actor} onChange={e => setActor(e.target.value)} disabled={!data}>
          <option value="">Everyone</option>{actors.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
        </select>
      </label>
    </ScreenHead>
    {!data && view.error ? <LoadError what="the activity log" view={view} /> : <Card title="What people did" hint="sign-in, account and setup changes, newest first (the latest 200)">
      {!data ? <div className="it-day"><SkList /></div> : groups.length ? groups.map(group => <section key={group.day} className="it-day" aria-label={group.day}>
        <h3>{group.day}</h3>
        {group.rows.map((row, i) => <div key={i} className="it-log-row"><time dateTime={row.at}>{clock(Date.parse(row.at))}</time><span>{row.text === row.action ? <>{row.text} <small>· {row.actor}</small></> : row.text}</span></div>)}
      </section>) : <Empty>{actor ? 'Nothing from this person in the log.' : 'Nothing in the log yet.'}</Empty>}
    </Card>}
  </div>;
}
const SkList = () => <>{[0, 1, 2, 3, 4].map(i => <div key={i} className="it-log-row" aria-hidden="true"><Bar w={36} /><Bar w={['70%', '55%', '62%', '48%', '66%'][i]} /></div>)}</>;

// ---- Settings ----

const STATE_WORD: Record<Health['services'][number]['state'], string> = { healthy: 'Working', available: 'Ready', simulated: 'Test mode', offline: 'Not working' };
/** Your account (profile, password, phone notifications) and the read-only Email connection. Sign out sits by the heading. */
export function ItSettingsScreen({ screen, user, mail, limited, onSignedOut, onSignOut }: { screen: ItScreen; user: Staff; mail?: MailStatus; limited: boolean; onSignedOut: () => void; onSignOut: () => void }) {
  return <div className="it-screen it-settings">
    <ScreenHead title="Settings"><button type="button" className="it-btn" onClick={onSignOut}><LogOut aria-hidden="true" />Sign out</button></ScreenHead>
    <Card title="Your account" hint="profile, password and phone notifications" className="it-account-card">
      <div className="ops-app it-embed"><AccountSettings embedded user={user} onSignedOut={onSignedOut} /></div>
    </Card>
    {!limited && <EmailConnection mail={mail} focus={screen === 'integrations'} />}
  </div>;
}
/** Read-only: mail and service settings come from the server's environment variables; there is no editor in the app. */
function EmailConnection({ mail, focus }: { mail?: MailStatus; focus: boolean }) {
  const view = useView<Health>('monitoring'), { data } = view;
  // #it/integrations (the old Integrations address) opens Settings at this card, once its rows are on screen.
  useEffect(() => { if (focus && data) document.getElementById('it-email-connection')?.scrollIntoView({ block: 'start' }); }, [focus, data]);
  // monitoring's own Email line is the local-test wording; the mail status from it/bootstrap says how this server sends.
  const email = !mail ? undefined : mail.mode === 'smtp' ? `${mail.env === 'production' ? 'Live email' : 'Test email, every message goes to the test inbox'}${mail.dryRun ? ' · dry run, nothing is sent' : ''}` : 'Local test mailbox · nothing is sent';
  const rows = data ? Object.fromEntries([...data.services.filter(service => service.name !== 'Email').map(service => [service.name, `${STATE_WORD[service.state]} · ${service.detail}`]), ...(email ? [['Email', email]] : [])]) : undefined;
  return <Card title="Email connection" hint="read-only: set in the server's settings, not in the app" id="it-email-connection">
    {!data && view.error ? <div className="it-card-body"><LoadError what="the email connection" view={view} /></div>
      : rows ? <div className="ops-app it-embed"><IntegrationsPanel mail={mail} integrations={rows} inConsole /></div>
        : <div className="it-card-body it-sk-stack"><Bar w="60%" /><Bar w="50%" /><Bar w="55%" /></div>}
  </Card>;
}
