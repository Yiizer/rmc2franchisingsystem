'use client';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { LockOpen, RefreshCw } from 'lucide-react';
import { toast } from 'sonner';
import type { ItActivity, ItEmails, ItEmailStatus, ItInbox, ItScreen, ItSessions, ItSignins, MailStatus, Staff } from '@/lib/operations/types';
import { useItApi } from './it-console-api';
import { ROLE_LABEL } from './operations-accounts';
import { StoredFiles, type SweepView } from './operations-administration';
import { IntegrationsPanel } from './operations-app';

// The IT console's detail screens (spec 2026-11-29 "Screens" 4-9 and 11). Each list screen: the screen name, one grey line about
// the data, then the table on the sheet. Loading shows grey bars at the real size, a failed load keeps what was on screen and
// says when it was last updated. No screen shows an email recipient, subject or body, a client or a company name.
const HOUR = 3600000, DAY = 86400000, MANILA = 8 * HOUR;
type Go = (screen: ItScreen, ref?: string) => void;

const clockFmt = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'Asia/Manila' });
const weekdayFmt = new Intl.DateTimeFormat('en-GB', { weekday: 'short', timeZone: 'Asia/Manila' });
const dateFmt = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone: 'Asia/Manila' });
const dayFmt = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
export const clock = (ms: number) => clockFmt.format(new Date(ms));
const manilaDay = (ms: number) => Math.floor((ms + MANILA) / DAY);
/** Manila time relative to `now`: "10:52", "Yesterday 16:20", "Fri 09:15", "21 Nov 09:15". */
export function when(iso: string | undefined, now: number) {
  const ms = Date.parse(iso || '');
  if (!Number.isFinite(ms)) return '';
  const days = manilaDay(now) - manilaDay(ms), time = clock(ms);
  if (days === 0) return time;
  if (days < 0) return (days === -1 ? 'Tomorrow' : dateFmt.format(new Date(ms))) + ' ' + time;
  return (days === 1 ? 'Yesterday' : days < 7 ? weekdayFmt.format(new Date(ms)) : dateFmt.format(new Date(ms))) + ' ' + time;
}
const plural = (n: number, word: string, many = word + 's') => `${n} ${n === 1 ? word : many}`;
const Bar = ({ w, h = 10 }: { w: number | string; h?: number }) => <span className="it-sk" aria-hidden="true" style={{ width: w, height: h }} />;

// ---- Shared pieces ----

type View<T> = { data?: T; error?: string; at?: number; busy: boolean; reload: () => Promise<void> };
/** GET one it/* view. State is set only when the answer arrives (never synchronously in the effect); a failed reload keeps the data. */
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

/** Title row: the screen name, the freshness stamp, Refresh and any screen action; the grey line under it. */
export function PageHead({ title, lead, view, what, children }: { title: string; lead: ReactNode; view: Pick<View<unknown>, 'data' | 'error' | 'at' | 'busy' | 'reload'>; what: string; children?: ReactNode }) {
  const stale = !!(view.data && view.error);
  return <>
    <div className="it-titlerow">
      <h1>{title}</h1>
      <div className="it-title-tools">
        {stale ? <span className="it-stamp is-bad" role="alert">Couldn&apos;t load {what}. Last updated {clock(view.at!)}.</span>
          : view.data ? <span className="it-stamp">Updated {clock(view.at!)}</span> : !view.error && <span className="sr-only" role="status">Loading {what}…</span>}
        <button type="button" className="it-btn" onClick={() => void view.reload()} disabled={view.busy}><RefreshCw aria-hidden="true" className={view.busy ? 'it-spin' : ''} />{stale ? 'Retry' : 'Refresh'}</button>
        {children}
      </div>
    </div>
    <p className="it-lead">{lead}</p>
  </>;
}
/** The whole screen failed to load (nothing on screen yet). */
export function LoadError({ what, view }: { what: string; view: Pick<View<unknown>, 'error' | 'busy' | 'reload'> }) {
  return <div className="it-load-error" role="alert"><p>Couldn&apos;t load {what}. {view.error}</p><button type="button" className="it-btn" disabled={view.busy} onClick={() => void view.reload()}>Retry</button></div>;
}
/** Loading rows: grey bars at the size of the real cells. */
export function SkRows({ widths, rows = 6, num = [] }: { widths: (number | string)[]; rows?: number; num?: number[] }) {
  return <>{Array.from({ length: rows }, (_, r) => <tr key={r} aria-hidden="true">{widths.map((w, c) => <td key={c} className={num.includes(c) ? 'is-num' : undefined}><Bar w={typeof w === 'number' ? w : `${Math.max(30, parseInt(w) - ((r * 7 + c * 5) % 18))}%`} /></td>)}</tr>)}</>;
}
/** A focused row (from search or a link) scrolls into view once the rows are on screen. */
function useScrollTo(focus: string | undefined, ready: boolean) {
  useEffect(() => {
    if (!focus || !ready) return;
    const row = [...document.querySelectorAll<HTMLElement>('[data-row]')].find(el => el.dataset.row === focus);
    row?.scrollIntoView({ block: 'center' });
  }, [focus, ready]);
}
function Filter<K extends string>({ label, value, options, onChange }: { label: string; value: K; options: { key: K; label: string; count?: number }[]; onChange: (key: K) => void }) {
  return <div className="it-filter" role="group" aria-label={label}>{options.map(option => <button key={option.key} type="button" aria-pressed={value === option.key} onClick={() => onChange(option.key)}>
    {option.label}{option.count !== undefined && <b>{option.count}</b>}
  </button>)}</div>;
}
function Card({ title, note, link, className = '', children }: { title: string; note?: ReactNode; link?: { label: string; onClick: () => void }; className?: string; children: ReactNode }) {
  return <section className={'it-card ' + className} aria-label={title}>
    <div className="it-card-head"><h2>{title}</h2>{note !== undefined && <span>{note}</span>}{link && <button type="button" className="it-link" onClick={link.onClick}>{link.label} <span aria-hidden="true">→</span></button>}</div>
    {children}
  </section>;
}

/** Round gridlines: 0/2/4/6 up to 6 an hour, else three equal steps of 1, 2 or 5 x 10^n. */
function ticks(max: number) {
  if (max <= 6) return [0, 2, 4, 6];
  const raw = max / 3, power = 10 ** Math.floor(Math.log10(raw)), step = [1, 2, 5, 10].map(f => f * power).find(s => s >= raw) || raw;
  return [0, step, step * 2, step * 3];
}
/** Start of hour i of the 24 behind a view loaded at `at` (oldest first), as the server counts them. */
const cellStart = (at: number, i: number) => Math.floor(at / HOUR) * HOUR - (23 - i) * HOUR;
const X0 = 24, X1 = 636, BASE = 104, TOP = 10, SLOT = (X1 - X0) / 24, BAR = 17;
/** Per-hour bars for the last 24 hours, ok in the data hue with failures stacked on top in red. */
function HourBars({ perHour, at, noun }: { perHour?: { ok: number; failed: number }[]; at: number; noun: [string, string] }) {
  const hours = perHour || Array.from({ length: 24 }, () => ({ ok: 0, failed: 0 }));
  const ok = hours.reduce((n, h) => n + h.ok, 0), failed = hours.reduce((n, h) => n + h.failed, 0);
  const scale = ticks(Math.max(0, ...hours.map(h => h.ok + h.failed))), top = scale[3];
  const y = (n: number) => BASE - (n / top) * (BASE - TOP), cx = (i: number) => X0 + i * SLOT + SLOT / 2;
  const busy = hours.map((h, i) => ({ ...h, i })).filter(h => h.ok + h.failed);
  const label = !perHour ? 'Loading' : busy.length ? `Last 24 hours: ${plural(ok + failed, noun[0], noun[1])}, ${failed} failed` : `No ${noun[1]} in the last 24 hours`;
  return <div className="it-chart-wrap is-hours">
    <div className="it-chart-sum">
      {perHour ? <><div className="it-big">{ok + failed}</div><p className="it-kv">{noun[1]} in 24 hours</p><p className={'it-kv' + (failed ? ' t-bad' : '')}>{failed} failed</p></>
        : <><div className="it-big"><Bar w={40} h={28} /></div><span className="it-sk-stack is-lines"><Bar w="70%" /><Bar w="50%" /></span></>}
    </div>
    <div className="it-chart-box"><svg className="it-chart" viewBox="0 0 640 124" role="img" aria-label={label}>
      {scale.slice(1).map(t => <line key={t} className="it-grid" x1={X0} x2={X1} y1={y(t)} y2={y(t)} />)}
      <line className="it-base" x1={X0} x2={X1} y1={BASE} y2={BASE} />
      {scale.map(t => <text key={t} x={16} y={y(t) + 4} textAnchor="end">{t}</text>)}
      {perHour && busy.map(h => { const start = cellStart(at, h.i), tip = `${clock(start)}–${clock(start + HOUR)} · ${plural(h.ok + h.failed, noun[0], noun[1])}${h.failed ? `, ${h.failed} failed` : ''}`; return <g key={h.i}>
        <title>{tip}</title>
        {h.ok > 0 && <rect className="it-bar" x={cx(h.i) - BAR / 2} y={y(h.ok)} width={BAR} height={BASE - y(h.ok)} />}
        {h.failed > 0 && <rect className="it-bar-bad" x={cx(h.i) - BAR / 2} y={y(h.ok + h.failed)} width={BAR} height={y(h.ok) - y(h.ok + h.failed)} />}
      </g>; })}
      {at > 0 && hours.map((_, i) => { const start = cellStart(at, i); return Math.floor((start + MANILA) / HOUR) % 4 === 0 && <text key={'x' + i} x={cx(i)} y={120} textAnchor="middle">{clock(start)}</text>; })}
    </svg></div>
  </div>;
}

// ---- 4. Emails ----

const KIND: Record<string, string> = { proposal: 'Proposal reply', details: 'Details request', decline: 'Decline notice' };
const EMAIL_STATUS: Record<ItEmailStatus, { label: string; tone: string }> = { sent: { label: 'Sent', tone: 'done' }, waiting: { label: 'Waiting', tone: 'wait' }, failed: { label: 'Failed', tone: 'new' }, unclear: { label: 'Unclear', tone: 'prog' } };
export function ItEmailsScreen({ focus }: { focus?: string }) {
  const view = useView<ItEmails>('it/emails'), { data } = view;
  const [filter, setFilter] = useState<ItEmailStatus | 'all'>('all');
  const rows = data?.rows.filter(row => filter === 'all' || row.status === filter || row.id === focus);
  useScrollTo(focus, !!data);
  return <div className="it-page it-emails" aria-busy={!data && !view.error}>
    <PageHead title="Emails" what="emails" view={view} lead="Emails the app sent or tried to send in the last 7 days, newest first. Recipients, subjects and message text are never shown." />
    {!data && view.error ? <LoadError what="emails" view={view} /> : <>
      <Filter label="Show emails" value={filter} onChange={setFilter} options={[
        { key: 'all', label: 'All', count: data?.rows.length }, ...(['sent', 'waiting', 'failed', 'unclear'] as const).map(key => ({ key, label: EMAIL_STATUS[key].label, count: data?.counts[key] }))]} />
      <div className="it-scroll-x"><table className="it-table it-list">
        <thead><tr><th scope="col">Kind</th><th scope="col">Inquiry</th><th scope="col">Status</th><th scope="col" className="is-num">Attempts</th><th scope="col">Last error</th><th scope="col">Queued</th><th scope="col">Last update</th></tr></thead>
        <tbody>{!rows ? <SkRows widths={[110, 120, 60, 20, 90, 70, 70]} num={[3]} />
          : rows.map(row => <tr key={row.id} data-row={row.id} className={row.id === focus ? 'is-focus' : undefined}>
            <td>{KIND[row.kind] || 'Email'}</td>
            <td>{row.reference}</td>
            <td><span className={'it-pill p-' + EMAIL_STATUS[row.status].tone}>{EMAIL_STATUS[row.status].label}</span></td>
            <td className="is-num">{row.attempts}</td>
            <td className="it-cell-grow">{row.status === 'unclear' ? <span className="it-ask">Ask the Head to confirm{row.code ? <span className="it-code"> · {row.code}</span> : null}</span> : row.code ? <span className="it-code">{row.code}</span> : <span className="it-none">None</span>}</td>
            <td>{when(row.createdAt, view.at!)}</td>
            <td>{when(row.updatedAt, view.at!)}</td>
          </tr>)}</tbody>
      </table></div>
      {rows && !rows.length && <p className="it-empty-line">{filter === 'all' ? 'No emails in the last 7 days.' : `No ${EMAIL_STATUS[filter].label.toLowerCase()} emails in the last 7 days.`}</p>}
      {!!data?.counts.unclear && <p className="it-foot">An unclear email may or may not have reached the agent. The Head checks the Sent folder and confirms it from the inquiry.</p>}
    </>}
  </div>;
}

// ---- 5. Inbox check ----

type InboxRun = { added: number; imported: number; checkedAt: string; connected: boolean };
export function ItInboxScreen() {
  const view = useView<ItInbox>('it/inbox'), { data } = view, itApi = useItApi();
  const [run, setRun] = useState<{ busy?: boolean; text?: string; tone?: 'ok' | 'bad' }>({});
  async function check() {
    setRun({ busy: true });
    try {
      const result = await itApi<InboxRun>('inbound/check', {});
      setRun(result.connected ? { text: `Checked at ${clock(Date.parse(result.checkedAt))}: ${plural(result.added, 'new message')}, ${result.imported} imported.`, tone: 'ok' } : { text: 'The inbox is not set up on this server, so there was nothing to check.' });
    } catch (error) { setRun({ text: `Couldn't check the inbox. ${(error as Error).message}`, tone: 'bad' }); }
    await view.reload();
  }
  const at = view.at || 0;
  const failingNow = !!(data?.lastFailure && (!data.lastOk || data.lastFailure.at > data.lastOk));
  return <div className="it-page it-inbox" aria-busy={!data && !view.error}>
    <PageHead title="Inbox check" what="the inbox check" view={view} lead="How often the app read the shared inbox for agents' forms, and how many messages it found. Counts only, no senders or subjects.">
      <button type="button" className="it-btn is-primary" disabled={!!run.busy} onClick={() => void check()}>{run.busy ? 'Checking…' : 'Check now'}</button>
    </PageHead>
    {run.text && <p className={'it-inbox-result' + (run.tone ? ' is-' + run.tone : '')} role={run.tone === 'bad' ? 'alert' : 'status'}>{run.text}</p>}
    {!data && view.error ? <LoadError what="the inbox check" view={view} /> : <>
      <div className="it-tiles">
        <Tile label="Last successful check" value={data ? data.lastOk ? when(data.lastOk, at) : 'None' : undefined} sub={data && !data.lastOk ? 'in the last 7 days' : undefined} />
        <Tile label="Last failure" bad={failingNow} value={data ? data.lastFailure ? when(data.lastFailure.at, at) : 'None' : undefined} sub={data ? data.lastFailure ? 'Code: ' + data.lastFailure.code + (failingNow ? ' · still failing' : '') : 'in the last 7 days' : undefined} />
      </div>
      <Card title="Checks per hour" note="last 24 hours"><HourBars perHour={data?.perHour} at={at} noun={['check', 'checks']} /></Card>
      <section aria-label="Messages per day">
        <h2 className="it-h2">Messages per day <small>last 7 days</small></h2>
        <table className="it-table it-list is-narrow">
          <thead><tr><th scope="col">Day</th><th scope="col" className="is-num">Messages added</th><th scope="col" className="is-num">Imported as inquiries</th></tr></thead>
          <tbody>{data ? [...data.addedPerDay].reverse().map((day, i) => <tr key={day.day}>
            <td>{i === 0 ? 'Today' : i === 1 ? 'Yesterday' : dayFmt.format(new Date(day.day + 'T00:00:00Z'))}</td><td className="is-num">{day.added}</td><td className="is-num">{day.imported}</td>
          </tr>) : <SkRows widths={[90, 20, 20]} rows={7} num={[1, 2]} />}</tbody>
        </table>
      </section>
    </>}
  </div>;
}
function Tile({ label, value, sub, bad = false }: { label: string; value?: string; sub?: string; bad?: boolean }) {
  return <div className="it-tile"><span>{label}</span>{value === undefined ? <b><Bar w={70} h={18} /></b> : <b className={bad ? 't-bad' : undefined}>{value}</b>}<small>{sub ?? (value === undefined ? <Bar w={90} /> : ' ')}</small></div>;
}

// ---- 6. Sign-ins & security ----

/** The IT Admin may unlock anyone but the Head and other Admins (server rule in lib/operations/accounts.ts). */
const canUnlock = (person?: Staff) => !!person && person.role !== 'Head' && person.role !== 'Admin';
export function ItSigninsScreen({ users, onGo }: { users: Staff[]; onGo: Go }) {
  const view = useView<ItSignins>('it/signins'), { data } = view, itApi = useItApi();
  const [unlocking, setUnlocking] = useState('');
  const at = view.at || 0, byId = useMemo(() => new Map(users.map(person => [person.id, person])), [users]);
  async function unlock(id: string, name: string) {
    setUnlocking(id);
    try { await itApi('unlock-account', { userId: id }); toast.success('Sign-in unlocked for ' + name); await view.reload(); }
    catch (error) { toast.error((error as Error).message); }
    finally { setUnlocking(''); }
  }
  return <div className="it-page it-signins" aria-busy={!data && !view.error}>
    <PageHead title="Sign-ins & security" what="sign-ins" view={view} lead="The last 24 hours of sign-ins, accounts locked after wrong passwords, and the accounts with the most failed attempts." />
    {!data && view.error ? <LoadError what="sign-ins" view={view} /> : <>
      <Card title="Sign-ins per hour" note="last 24 hours, failed in red"><HourBars perHour={data?.perHour} at={at} noun={['sign-in', 'sign-ins']} /></Card>
      <div className="it-split">
        <section aria-label="Locked now">
          <h2 className="it-h2">Locked now</h2>
          <table className="it-table it-list">
            <thead><tr><th scope="col">Account</th><th scope="col">Locked until</th><th scope="col"><span className="sr-only">Action</span></th></tr></thead>
            <tbody>{data ? data.locked.map(row => <tr key={row.id}>
              <td>{row.name}</td><td>{when(row.until, at)}</td>
              <td className="it-act">{canUnlock(byId.get(row.id)) ? <button type="button" className="it-btn is-sm" disabled={unlocking === row.id} onClick={() => void unlock(row.id, row.name)}><LockOpen aria-hidden="true" />{unlocking === row.id ? 'Unlocking…' : 'Unlock'}</button> : <span className="it-none">Unlocks by itself</span>}</td>
            </tr>) : <SkRows widths={[120, 80, 60]} rows={2} />}</tbody>
          </table>
          {data && !data.locked.length && <p className="it-empty-line">No account is locked.</p>}
        </section>
        <section aria-label="Failed sign-ins">
          <h2 className="it-h2">Failed sign-ins <small>last 24 hours, by account</small></h2>
          <table className="it-table it-list">
            <thead><tr><th scope="col">Account</th><th scope="col" className="is-num">Failed</th><th scope="col">Last failed</th></tr></thead>
            <tbody>{data ? data.failures.map(row => <tr key={row.id || 'unknown'}>
              <td className={row.id ? undefined : 'it-none'}>{row.name}</td><td className="is-num">{row.count}</td><td>{when(row.lastAt, at)}</td>
            </tr>) : <SkRows widths={[120, 20, 70]} rows={3} num={[1]} />}</tbody>
          </table>
          {data && !data.failures.length && <p className="it-empty-line">No failed sign-ins in the last 24 hours.</p>}
        </section>
      </div>
      <p className="it-foot">Password resets, unlocks and account changes are in the <button type="button" className="it-link is-inline" onClick={() => onGo('activity')}>Activity log</button>.</p>
    </>}
  </div>;
}

// ---- 7. Who is signed in ----

export function ItSessionsScreen() {
  const view = useView<ItSessions>('it/sessions'), { data } = view, at = view.at || 0;
  const total = data?.rows.reduce((n, row) => n + row.sessions, 0) || 0;
  return <div className="it-page it-sessions" aria-busy={!data && !view.error}>
    <PageHead title="Who is signed in" what="sessions" view={view} lead={data ? `${plural(data.rows.length, 'account')} with ${plural(total, 'session')} that ${total === 1 ? 'has' : 'have'} not expired. A session ends when its time runs out or the person signs out.` : 'Accounts with a session that has not expired.'} />
    {!data && view.error ? <LoadError what="sessions" view={view} /> : <>
      <div className="it-scroll-x"><table className="it-table it-list">
        <thead><tr><th scope="col">Name</th><th scope="col">Role</th><th scope="col" className="is-num">Sessions</th><th scope="col">Last sign-in</th><th scope="col">Session ends</th></tr></thead>
        <tbody>{data ? data.rows.map(row => <tr key={row.id}>
          <td className="it-strong">{row.name}</td><td>{ROLE_LABEL[row.role] || row.role}</td><td className="is-num">{row.sessions}</td>
          <td>{row.lastSignIn ? when(row.lastSignIn, at) : <span className="it-none">Over 7 days ago</span>}</td><td>{when(row.expires, at)}</td>
        </tr>) : <SkRows widths={[130, 70, 20, 80, 80]} rows={5} num={[2]} />}</tbody>
      </table></div>
      {data && !data.rows.length && <p className="it-empty-line">Nobody is signed in.</p>}
    </>}
  </div>;
}

// ---- 8. Storage & files ----

type Health = { checkedAt: string; services: { name: string; state: 'healthy' | 'available' | 'offline' | 'simulated'; detail: string }[] };
const STATE_WORD: Record<Health['services'][number]['state'], { label: string; tone: string }> = { healthy: { label: 'Working', tone: 'ok' }, available: { label: 'Ready', tone: 'ok' }, simulated: { label: 'Test mode', tone: 'warn' }, offline: { label: 'Not working', tone: 'bad' } };
export function ItStorageScreen() {
  const view = useView<Health>('monitoring'), { data } = view;
  const [{ sweep, at }, setSweep] = useState<{ sweep?: SweepView; at: number }>({ at: 0 });
  const onSweep = useCallback((next: SweepView) => setSweep({ sweep: next, at: Date.now() }), []);
  const storage = data?.services.find(service => /storage/i.test(service.name)), state = storage ? STATE_WORD[storage.state] : undefined;
  const folders = sweep ? Object.entries(sweep.byFolder).sort((a, b) => b[1] - a[1]) : [];
  return <div className="it-page it-storage" aria-busy={!data && !view.error}>
    <PageHead title="Storage & files" what="file storage" view={view} lead="Where forms, PDFs and attachments are kept. Files that no record uses can be cleared after a 24-hour wait." />
    {!data && view.error ? <LoadError what="file storage" view={view} /> : <div className="it-tiles">
      <Tile label="File storage" bad={state?.tone === 'bad'} value={state ? state.label : data ? 'Not checked' : undefined} sub={storage?.detail} />
      <Tile label="Stored files" value={sweep ? sweep.scannedAt ? String(sweep.total) : 'Not scanned' : undefined} sub={sweep ? sweep.scannedAt ? 'at the last scan, ' + when(sweep.scannedAt, at) : 'Scan to count them' : undefined} />
      <Tile label="Unused files" value={sweep ? sweep.scannedAt ? String(sweep.unused) : '–' : undefined} sub={sweep ? !sweep.scannedAt ? 'Scan to find them' : sweep.ready ? `${sweep.ready} can be deleted now` : sweep.unused ? 'waiting out the 24 hours' : 'nothing to clear' : undefined} />
    </div>}
    {folders.length > 0 && <section aria-label="Unused files by folder">
      <h2 className="it-h2">Unused files by folder <small>from the last scan</small></h2>
      <table className="it-table it-list"><thead><tr><th scope="col">Folder</th><th scope="col" className="is-num">Unused files</th></tr></thead>
        <tbody>{folders.map(([folder, count]) => <tr key={folder}><td>{folder}</td><td className="is-num">{count}</td></tr>)}</tbody></table>
    </section>}
    <div className="ops-app it-embed"><StoredFiles onChange={onSweep} inConsole /></div>
  </div>;
}

// ---- 9. Activity log ----

export function ItActivityScreen() {
  const view = useView<ItActivity>('it/activity'), { data } = view, at = view.at || 0;
  const [actor, setActor] = useState('');
  const actors = useMemo(() => [...new Map((data?.rows || []).map(row => [row.actorId, row.actor])).entries()].sort((a, b) => a[1].localeCompare(b[1])), [data]);
  const rows = data?.rows.filter(row => !actor || row.actorId === actor);
  return <div className="it-page it-activity" aria-busy={!data && !view.error}>
    <PageHead title="Activity log" what="the activity log" view={view} lead="Admin and security events, newest first: locks, password resets, unlocks and account changes (the latest 200)." />
    {!data && view.error ? <LoadError what="the activity log" view={view} /> : <>
      <label className="it-select">Who
        <select value={actor} onChange={e => setActor(e.target.value)} disabled={!data}>
          <option value="">Everyone</option>{actors.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
        </select>
      </label>
      <div className="it-scroll-x"><table className="it-table it-list">
        <thead><tr><th scope="col">When</th><th scope="col">Who</th><th scope="col">What happened</th></tr></thead>
        <tbody>{rows ? rows.map((row, i) => <tr key={i}>
          <td className="it-when"><time dateTime={row.at}>{when(row.at, at)}</time></td><td>{row.actor}</td><td className="it-cell-grow" title={row.action}>{row.action}</td>
        </tr>) : <SkRows widths={[80, 110, '70%']} rows={8} />}</tbody>
      </table></div>
      {rows && !rows.length && <p className="it-empty-line">{actor ? 'Nothing from this person in the log.' : 'No admin or security activity yet.'}</p>}
    </>}
  </div>;
}

// ---- 11. Integrations ----

/** Read-only: mail and service settings come from the server's environment variables; there is no in-app editor. */
export function ItIntegrationsScreen({ mail }: { mail?: MailStatus }) {
  const view = useView<Health>('monitoring'), { data } = view;
  // monitoring's own Email line is the local-test wording; the mail status from it/bootstrap says how this server sends.
  const email = !mail ? undefined : mail.mode === 'smtp' ? `${mail.env === 'production' ? 'Live email' : 'Test email, every message goes to the test inbox'}${mail.dryRun ? ' · dry run, nothing is sent' : ''}` : 'Local test mailbox · nothing is sent';
  const rows = data ? Object.fromEntries([...data.services.filter(service => service.name !== 'Email').map(service => [service.name, `${STATE_WORD[service.state].label} · ${service.detail}`]), ...(email ? [['Email', email]] : [])]) : undefined;
  return <div className="it-page it-integrations" aria-busy={!data && !view.error}>
    <PageHead title="Integrations" what="integrations" view={view} lead="Read-only. Email and service settings come from the server's environment variables; there is no editor in the app." />
    {!data && view.error ? <LoadError what="integrations" view={view} /> : rows
      ? <div className="ops-app it-embed"><IntegrationsPanel mail={mail} integrations={rows} inConsole /></div>
      : <table className="it-table it-list"><tbody><SkRows widths={[120, '60%']} rows={4} /></tbody></table>}
  </div>;
}
