'use client';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { RefreshCw } from 'lucide-react';
import { toast } from 'sonner';
import type { ItAttention, ItCell, ItHourCount, ItLatestError, ItOverview, ItServiceName, ItServiceRow, ProblemReportStatus } from '@/lib/operations/types';
import { useItApi } from './it-console-api';
import { HOUR, MANILA, cellStart, clock, fullCheckResult, manilaDay, plural, ticks, when } from './it-console-format';
import type { ItGo } from './it-console-shell';

// System health (spec "Screens" 1, mockup v3): one screen at desktop size. GET it/overview; refreshes every 60 s while the tab is visible.
const REFRESH = 60000;
const ORDER: ItServiceName[] = ['inbox', 'database', 'storage', 'pdf', 'email', 'push'];
const LABELS: Record<ItServiceName, string> = { inbox: 'Inbox check', database: 'Database', storage: 'File storage', pdf: 'PDF converter', email: 'Outgoing email', push: 'Phone alerts' };
const STATUS: Record<ProblemReportStatus, { label: string; tone: string }> = { new: { label: 'New', tone: 'new' }, 'in-progress': { label: 'Being fixed', tone: 'prog' }, fixed: { label: 'Fixed', tone: 'done' } };

type Load = { data?: ItOverview; error?: string; failedAt?: number };

export function ItOverviewScreen({ onGo }: { onGo: ItGo }) {
  const [state, setState] = useState<Load>({}), [busy, setBusy] = useState<'' | 'refresh' | 'check' | 'inbox'>('');
  const itApi = useItApi();
  const running = useRef<Promise<void> | null>(null), again = useRef(false), alive = useRef(true), lastLoad = useRef(0);
  // Every state change happens after the request answers (never synchronously in an effect). A load asked for while one is
  // running (say, after Run full check) runs once that one ends, and every caller waits for the last answer, so a spinner
  // stays until fresh data is on screen.
  const load = useCallback((): Promise<void> => {
    if (running.current) { again.current = true; return running.current; }
    const once = async () => {
      try { const data = await itApi<ItOverview>('it/overview'); lastLoad.current = Date.now(); if (alive.current) setState({ data }); }
      catch (error) { if (alive.current) setState(prev => ({ data: prev.data, error: (error as Error).message || 'Please try again.' })); }
    };
    const job = (async () => {
      try { do { again.current = false; await once(); } while (again.current && alive.current); }
      finally { running.current = null; }
    })();
    running.current = job;
    return job;
  }, [itApi]);
  useEffect(() => {
    alive.current = true;
    void load();
    const timer = setInterval(() => { if (document.visibilityState === 'visible') void load(); }, REFRESH);
    const visible = () => { if (document.visibilityState === 'visible' && Date.now() - lastLoad.current >= REFRESH) void load(); };
    document.addEventListener('visibilitychange', visible);
    return () => { alive.current = false; clearInterval(timer); document.removeEventListener('visibilitychange', visible); };
  }, [load]);

  async function run(kind: 'refresh' | 'check' | 'inbox') {
    setBusy(kind);
    try {
      if (kind === 'check') {
        const result = fullCheckResult(await itApi<Parameters<typeof fullCheckResult>[0]>('monitoring-check', {}));
        if (result.ok) toast.success(result.text); else toast.error(result.text, { duration: 15000 });
      }
      if (kind === 'inbox') { await itApi('inbound/check', {}); toast.success('Inbox checked.'); }
    } catch (error) { toast.error((error as Error).message); }
    await load();
    if (alive.current) setBusy('');
  }

  const { data, error } = state;
  const now = data ? Date.parse(data.checkedAt) : 0;
  return <div className="it-overview" aria-busy={!data && !error}>
    <div className="it-titlerow">
      <h1>System health</h1>
      {data ? <Verdict data={data} /> : !error && <span className="it-sk it-sk-pill" aria-hidden="true" />}
      <div className="it-title-tools">
        {data && error ? <span className="it-stamp is-bad" role="alert">Couldn&apos;t load system health. Last updated {clock(now)}.</span>
          : data ? <span className="it-stamp">Checked {clock(now)}</span> : !error && <span className="sr-only" role="status">Loading system health…</span>}
        <button type="button" className="it-btn" onClick={() => void run('refresh')} disabled={!!busy}><RefreshCw aria-hidden="true" className={busy === 'refresh' ? 'it-spin' : ''} />{data && error ? 'Retry' : 'Refresh'}</button>
        <button type="button" className="it-btn is-primary" onClick={() => void run('check')} disabled={!!busy}>{busy === 'check' ? 'Checking…' : 'Run full check'}</button>
      </div>
    </div>
    {!data && error ? <div className="it-load-error" role="alert"><p>Couldn&apos;t load system health. {error}</p><button type="button" className="it-btn" onClick={() => void run('refresh')} disabled={!!busy}>Retry</button></div>
      : <div className="it-body">
        <div className="it-col">
          <Services rows={data?.services} now={now} busy={busy === 'inbox'} onInbox={() => void run('inbox')} onGo={onGo} />
          <ErrorsChart errors={data?.errors} now={now} onGo={onGo} />
          <LatestErrors rows={data?.latestErrors} now={now} onGo={onGo} />
        </div>
        <div className="it-col">
          <Attention items={data?.attention} checked={data?.verdict.checked} onGo={onGo} />
          <Today today={data?.today} />
          <ActivityCard rows={data?.activity} now={now} onGo={onGo} />
        </div>
      </div>}
  </div>;
}

function Verdict({ data }: { data: ItOverview }) {
  const { problems, checked, first } = data.verdict;
  // No green without a current database and storage check: a gap reads as a gap.
  if (!problems) return checked ? <span className="it-verdict is-ok"><span className="it-dot" />All working</span>
    : <span className="it-verdict is-none" title="The database and file storage have not been checked in the last 15 minutes."><span className="it-dot" />Not checked yet</span>;
  const bad = data.services.some(row => row.state === 'bad'), text = `${plural(problems, 'problem')}${first ? ' · ' + first.replace(/\.\s*$/, '') : ''}`;
  return <span className={'it-verdict ' + (bad ? 'is-bad' : 'is-warn')} title={text}><span className="it-dot" /><span className="it-verdict-text">{text}</span></span>;
}

function Card({ title, note, link, className = '', children }: { title: string; note?: ReactNode; link?: { label: string; onClick: () => void }; className?: string; children: ReactNode }) {
  return <section className={'it-card ' + className} aria-label={title}>
    <div className="it-card-head"><h2>{title}</h2>{note !== undefined && <span>{note}</span>}{link && <button type="button" className="it-link" onClick={link.onClick}>{link.label} <span aria-hidden="true">→</span></button>}</div>
    {children}
  </section>;
}
const Bar = ({ w, h = 10 }: { w: number | string; h?: number }) => <span className="it-sk" aria-hidden="true" style={{ width: w, height: h }} />;

/** A service's strip: cell i covers [H-23+i, H-22+i), H the start of the checked hour (cellStart). */
const NOUN: Record<ItServiceName, [string, string]> = { inbox: ['check', 'checks'], database: ['check', 'checks'], storage: ['check', 'checks'], pdf: ['PDF', 'PDFs'], email: ['email', 'emails'], push: ['alert', 'alerts'] };
/** "3 checks, 1 failed" from one hour's counts; an hour with no rows says why it is coloured. */
function hourText(service: ItServiceName, cell: ItCell, count?: ItHourCount) {
  const total = (count?.ok || 0) + (count?.failed || 0), [one, many] = NOUN[service];
  if (total) return `${total} ${total === 1 ? one : many}${count?.failed ? `, ${count.failed} failed` : ''}`;
  return cell === 'bad' ? 'no check while the app was in use' : cell === 'warn' ? 'an email was waiting' : 'no activity';
}
function Strip({ service, cells, counts, now }: { service: ItServiceName; cells: ItCell[]; counts: ItHourCount[]; now: number }) {
  const tally = (cell: ItCell) => cells.filter(c => c === cell).length;
  const ok = counts.reduce((n, c) => n + c.ok, 0), failed = counts.reduce((n, c) => n + c.failed, 0), [one, many] = NOUN[service];
  const hours = [['ok', 'fine'], ['warn', 'with some failures'], ['bad', 'failing'], ['none', 'with no activity']].map(([cell, word]) => [tally(cell as ItCell), word] as const).filter(([n]) => n).map(([n, word]) => `${plural(n, 'hour')} ${word}`).join(', ');
  const summary = `Last 24 hours: ${ok + failed} ${ok + failed === 1 ? one : many}, ${failed} failed; ${hours}`;
  return <div className="it-strip" role="img" aria-label={summary}>
    {cells.map((cell, i) => { const start = cellStart(now, i); return <i key={i} className={'c-' + cell} title={`${clock(start)}–${clock(start + HOUR)} · ${hourText(service, cell, counts[i])}`} />; })}
  </div>;
}

function Services({ rows, now, busy, onInbox, onGo }: { rows?: ItServiceRow[]; now: number; busy: boolean; onInbox: () => void; onGo: ItGo }) {
  const sorted = rows ? [...rows].sort((a, b) => ORDER.indexOf(a.service) - ORDER.indexOf(b.service)) : undefined;
  const first = now ? cellStart(now, 0) : 0, firstLabel = first ? clock(first) + (manilaDay(first) < manilaDay(now) ? ' yesterday' : '') : '';
  return <Card title="Services" note="in the order an inquiry passes through them" className="it-services">
    <div className="it-scroll-x"><table className="it-table it-svc">
      <thead><tr><th scope="col">Service</th><th scope="col">Now</th><th scope="col" className="it-col-detail">Detail</th><th scope="col"><span className="it-axis"><span>{firstLabel || '24 hours ago'}</span><span>now</span></span><span className="sr-only">Last 24 hours</span></th><th scope="col"><span className="sr-only">Action</span></th></tr></thead>
      <tbody>{sorted ? sorted.map(row => <tr key={row.service}>
        <td><span className="it-svc-name"><span className={'it-dot t-' + row.state} aria-hidden="true" />{LABELS[row.service]}</span></td>
        <td className={'it-svc-now t-' + row.state} title={row.detail}>{row.now}</td>
        <td className="it-svc-detail it-col-detail" title={row.detail}>{row.detail}</td>
        <td><Strip service={row.service} cells={row.cells} counts={row.counts || []} now={now} /></td>
        <td className="it-svc-act">{row.action === 'run-inbox' ? <button type="button" className="it-btn is-sm" disabled={busy} onClick={onInbox}>{busy ? 'Running…' : 'Run now'}</button>
          : row.action === 'view-emails' ? <button type="button" className="it-btn is-sm" onClick={() => onGo('emails')}>View</button> : null}</td>
      </tr>) : ORDER.map((service, i) => <tr key={service}>
        <td><span className="it-svc-name"><span className="it-dot t-unknown" aria-hidden="true" />{LABELS[service]}</span></td>
        <td><Bar w={56} /></td><td className="it-col-detail"><Bar w={['70%', '55%', '62%', '48%', '66%', '58%'][i]} /></td><td><Bar w={214} h={18} /></td><td />
      </tr>)}</tbody>
    </table></div>
  </Card>;
}

const X0 = 24, X1 = 636, BASE = 112, TOP = 18, SLOT = (X1 - X0) / 24, BAR = 17;
function ErrorsChart({ errors, now, onGo }: { errors?: ItOverview['errors']; now: number; onGo: ItGo }) {
  const perHour = errors?.perHour || Array<number>(24).fill(0), scale = ticks(Math.max(0, ...perHour)), top = scale[3];
  const y = (n: number) => BASE - (n / top) * (BASE - TOP), cx = (i: number) => X0 + i * SLOT + SLOT / 2;
  const busiest = perHour.map((n, i) => ({ n, i })).filter(h => h.n).sort((a, b) => b.n - a.n).slice(0, 6).sort((a, b) => a.i - b.i);
  const label = errors ? (busiest.length ? 'Errors per hour, last 24 hours: ' + busiest.map(h => `${h.n} at ${clock(cellStart(now, h.i))}`).join(', ') : 'No errors in the last 24 hours') : 'Loading errors per hour';
  const spike = errors?.spike, sx = spike ? cx(spike.hour) : 0, left = sx > 320;
  return <Card title="Errors, last 24 hours" note="app and server, per hour" link={{ label: 'All errors', onClick: () => onGo('errors') }} className="it-errors">
    <div className="it-chart-wrap">
      <div className="it-chart-sum">
        {errors ? <><div className="it-big">{errors.total}</div>
          {errors.total ? <ul className="it-kinds">{errors.kinds.slice(0, 4).map(kind => <li key={kind.id} title={kind.message}><b>{kind.count}</b> {kind.message}</li>)}</ul> : <p className="it-kv">No errors in the last 24 hours.</p>}</>
          : <><div className="it-big"><Bar w={40} h={28} /></div><span className="it-sk-stack is-lines"><Bar w="80%" /><Bar w="64%" /><Bar w="72%" /></span></>}
      </div>
      <div className="it-chart-box"><svg className="it-chart" viewBox="0 0 640 132" role="img" aria-label={label}>
        {scale.slice(1).map(t => <line key={t} className="it-grid" x1={X0} x2={X1} y1={y(t)} y2={y(t)} />)}
        <line className="it-base" x1={X0} x2={X1} y1={BASE} y2={BASE} />
        {scale.map(t => <text key={t} x={16} y={y(t) + 4} textAnchor="end">{t}</text>)}
        {errors && perHour.map((n, i) => n > 0 && <rect key={i} className="it-bar" x={cx(i) - BAR / 2} y={y(n)} width={BAR} height={BASE - y(n)}><title>{`${clock(cellStart(now, i))}-${clock(cellStart(now, i) + HOUR)} · ${plural(n, 'error')}`}</title></rect>)}
        {spike && perHour[spike.hour] > 0 && <>
          <line className="it-spike" x1={sx} x2={sx} y1={12} y2={y(perHour[spike.hour]) - 2} />
          <text className="it-spike-label" x={left ? sx - 6 : sx + 6} y={11} textAnchor={left ? 'end' : 'start'}>{spike.label}</text>
        </>}
        {now > 0 && perHour.map((_, i) => { const start = cellStart(now, i); return Math.floor((start + MANILA) / HOUR) % 4 === 0 && <text key={'x' + i} x={cx(i)} y={128} textAnchor="middle">{clock(start)}</text>; })}
      </svg></div>
    </div>
  </Card>;
}

function LatestErrors({ rows, now, onGo }: { rows?: ItLatestError[]; now: number; onGo: ItGo }) {
  return <Card title="Latest errors" note="most recent first" link={{ label: 'All errors', onClick: () => onGo('errors') }} className="it-latest it-grow">
    <div className="it-scroll">{rows && !rows.length ? <p className="it-empty">No errors on file.</p> : <table className="it-table it-errs">
      <thead><tr><th scope="col">What happened</th><th scope="col">Error ID</th><th scope="col" className="it-col-where">Where</th><th scope="col" className="is-num">Times</th><th scope="col">Last seen</th><th scope="col">Status</th></tr></thead>
      <tbody>{rows ? rows.map(row => <tr key={row.id}>
        <td className="it-errs-msg" title={row.message}><button type="button" className="it-row-link" onClick={() => onGo('errors', row.id)}>{row.message || 'Error with no message'}</button></td>
        <td className="it-id">{row.id}</td>
        <td className="it-col-where it-errs-where" title={row.page}>{row.page || '-'}</td>
        <td className="is-num">{row.count}</td>
        <td>{when(row.lastAt, now)}</td>
        <td><span className={'it-pill p-' + (STATUS[row.status]?.tone || 'new')}>{STATUS[row.status]?.label || row.status}</span></td>
      </tr>) : [0, 1, 2].map(i => <tr key={i}><td><Bar w={['70%', '58%', '64%'][i]} /></td><td><Bar w={88} /></td><td className="it-col-where"><Bar w={90} /></td><td className="is-num"><Bar w={14} /></td><td><Bar w={40} /></td><td><Bar w={52} h={20} /></td></tr>)}</tbody>
    </table>}</div>
  </Card>;
}

function Attention({ items, checked, onGo }: { items?: ItAttention[]; checked?: boolean; onGo: ItGo }) {
  return <Card title="Needs attention" note={items ? String(items.length) : undefined} className="it-attn">
    {items ? items.length ? items.map((item, i) => <div key={i} className="it-attn-item">
      <span className={'it-dot t-' + item.tone} aria-hidden="true" />
      <div><b>{item.title}</b><small title={item.detail}>{item.detail}</small></div>
      <button type="button" className="it-btn is-sm" onClick={() => onGo(item.screen, item.ref)}>{item.action}</button>
    </div>) : <div className="it-attn-item is-clear"><span className={'it-dot t-' + (checked ? 'ok' : 'unknown')} aria-hidden="true" /><div><b>Nothing needs attention</b><small>{checked ? 'No service is failing or slow.' : 'Database and storage are not checked yet.'}</small></div></div>
      : [0, 1, 2].map(i => <div key={i} className="it-attn-item"><span className="it-dot t-unknown" aria-hidden="true" /><div className="it-sk-stack"><Bar w="60%" /><Bar w="85%" /></div><Bar w={44} h={26} /></div>)}
  </Card>;
}

function Today({ today }: { today?: ItOverview['today'] }) {
  const cell = (label: string, value?: number, detail?: string, bad = false) => <div><span className="it-today-label">{label}</span>
    {value === undefined ? <b><Bar w={48} h={18} /></b> : <b>{value}<i className={bad ? 't-bad' : ''}>{detail}</i></b>}</div>;
  return <Card title="Today" note="since 00:00" className="it-today-card">
    <div className="it-today">
      {cell('Signed in', today?.signedIn, today && `of ${plural(today.activeAccounts, 'account')}`)}
      {cell('Wrong passwords', today?.wrongPasswords, today && `${today.locked} locked`, !!today?.locked)}
      {cell('Emails sent', today?.emailsSent, today && `${today.emailsFailed} failed`, !!today?.emailsFailed)}
      {cell('PDFs made', today?.pdfsMade, today && `${today.pdfsFailed} failed`, !!today?.pdfsFailed)}
    </div>
  </Card>;
}

function ActivityCard({ rows, now, onGo }: { rows?: ItOverview['activity']; now: number; onGo: ItGo }) {
  return <Card title="Activity" note="admin and security" link={{ label: 'Log', onClick: () => onGo('activity') }} className="it-log it-grow">
    <div className="it-scroll">{rows ? rows.length ? rows.slice(0, 6).map((row, i) => <div key={i} className="it-log-row">
      <time dateTime={row.at}>{when(row.at, now, true)}</time><div><b>{row.action}</b> <small>· {row.actor}</small></div>
    </div>) : <p className="it-empty">No admin or security activity yet.</p>
      : [0, 1, 2, 3, 4, 5].map(i => <div key={i} className="it-log-row"><Bar w={36} /><Bar w={['70%', '55%', '62%', '48%', '66%', '58%'][i]} /></div>)}</div>
  </Card>;
}
