'use client';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { RefreshCw } from 'lucide-react';
import { toast } from 'sonner';
import type { ItAttention, ItAttentionDetails, ItCell, ItHourCount, ItOverview, ItScreen, ItServiceName, ItServiceRow } from '@/lib/operations/types';
import { useItApi } from './it-console-api';
import { HOUR, MANILA, cellStart, clock, detailsText, fullCheckResult, plural, ticks, when } from './it-console-format';
import type { ItGo } from './it-console-shell';

// System health (redesign 2026-11-30, mockup v5): one screen at 1440x860 with no scrolling. Every figure says in plain words
// what it means; codes and ids sit in "Copy details for the developer". GET it/overview; refreshes every 60 s while visible.
const REFRESH = 60000;
const ORDER: ItServiceName[] = ['inbox', 'database', 'storage', 'pdf', 'email', 'push'];
const NAMES: Record<ItServiceName, [string, string]> = { inbox: ['Receiving forms', 'inbox check'], database: ['Saving data', 'database'], storage: ['Storing files', 'file storage'], pdf: ['Making PDFs', 'PDF converter'], email: ['Sending emails', 'outgoing email'], push: ['Phone alerts', 'push notifications'] };

type Load = { data?: ItOverview; error?: string };
type Busy = '' | 'check' | 'inbox' | 'retry';

export function ItOverviewScreen({ onGo }: { onGo: ItGo }) {
  const [state, setState] = useState<Load>({}), [busy, setBusy] = useState<Busy>('');
  const itApi = useItApi();
  const running = useRef<Promise<void> | null>(null), again = useRef(false), alive = useRef(true), lastLoad = useRef(0);
  // Every state change happens after the request answers (never synchronously in an effect). A load asked for while one is
  // running (say, after Check now) runs once that one ends, and every caller waits for the last answer, so a spinner stays
  // until fresh data is on screen.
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

  /** Check now (and Try again on a service): the full monitoring check, offline services in a toast; then the inbox check or a reload. */
  async function run(kind: Busy) {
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
  function act(item: ItAttention) {
    if (item.action.run) void run(item.action.run);
    else if (item.action.screen) onGo(item.action.screen, item.action.ref);
  }

  const { data, error } = state;
  const now = data ? Date.parse(data.checkedAt) : 0;
  return <div className="it-overview" aria-busy={!data && !error}>
    <div className="it-head">
      <h1>System health</h1>
      {data ? <Verdict data={data} /> : !error && <span className="it-sk it-sk-pill" aria-hidden="true" />}
      <div className="it-head-tools">
        {data && error ? <><span className="it-stamp is-bad" role="alert">Couldn&apos;t update. Last checked {clock(now)}.</span><button type="button" className="it-btn" disabled={!!busy} onClick={() => void run('retry')}><RefreshCw aria-hidden="true" className={busy === 'retry' ? 'it-spin' : ''} />Retry</button></>
          : data ? <span className="it-stamp">Last checked {clock(now)} · updates every minute</span> : !error && <span className="sr-only" role="status">Loading system health…</span>}
        <button type="button" className="it-btn is-primary" onClick={() => void run('check')} disabled={!!busy}><RefreshCw aria-hidden="true" className={busy === 'check' ? 'it-spin' : ''} />{busy === 'check' ? 'Checking…' : 'Check now'}</button>
      </div>
    </div>
    {!data && error ? <div className="it-load-error" role="alert"><p>Couldn&apos;t load system health. {error}</p><button type="button" className="it-btn" onClick={() => void run('retry')} disabled={!!busy}>Retry</button></div>
      : <>
        <div className="it-row1">
          <Services rows={data?.services} now={now} />
          <Attention items={data?.attention} busy={busy} onAct={act} />
        </div>
        <div className="it-row2">
          <ErrorsCard errors={data?.errors} now={now} onGo={onGo} />
          <Today today={data?.today} />
          <ActivityCard rows={data?.activity} now={now} onGo={onGo} />
        </div>
      </>}
  </div>;
}

function Verdict({ data }: { data: ItOverview }) {
  const { problems, attention, checked, first } = data.verdict;
  // Never green while Needs your attention lists something, and never green without a current database and storage check.
  if (!problems && attention) return <span className="it-verdict is-warn"><span className="it-dot" aria-hidden="true" /><span className="it-verdict-text">{attention === 1 ? '1 thing needs your attention' : `${attention} things need your attention`}</span></span>;
  if (!problems) return checked ? <span className="it-verdict is-ok"><span className="it-dot" aria-hidden="true" />Everything is working</span>
    : <span className="it-verdict is-none" title="The database and file storage have not been checked in the last 15 minutes."><span className="it-dot" aria-hidden="true" />Waiting for the first check</span>;
  const bad = data.services.some(row => row.state === 'bad'), text = `${plural(problems, 'problem')}${first ? ' · ' + first : ''}`;
  return <span className={'it-verdict ' + (bad ? 'is-bad' : 'is-warn')} title={text}><span className="it-dot" aria-hidden="true" /><span className="it-verdict-text">{text}</span></span>;
}

/** A white card with its heading; `link` is a real link to another console screen (it opens in place, the address follows). */
export function Card({ title, hint, link, tools, className = '', id, children }: { title: string; hint?: ReactNode; link?: { label: string; screen: ItScreen; onGo: ItGo }; tools?: ReactNode; className?: string; id?: string; children: ReactNode }) {
  return <section className={'it-card ' + className} aria-label={title} id={id}>
    <div className="it-card-head"><h2>{title}</h2>{hint !== undefined && <span className="it-hint">{hint}</span>}
      {link && <a href={'#it/' + link.screen} className="it-card-link" onClick={e => { e.preventDefault(); link.onGo(link.screen); }}>{link.label} <span aria-hidden="true">→</span></a>}
      {tools && <div className="it-card-tools">{tools}</div>}</div>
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
export function Strip({ service, cells, counts, now }: { service: ItServiceName; cells: ItCell[]; counts: ItHourCount[]; now: number }) {
  const tally = (cell: ItCell) => cells.filter(c => c === cell).length;
  const ok = counts.reduce((n, c) => n + c.ok, 0), failed = counts.reduce((n, c) => n + c.failed, 0), [one, many] = NOUN[service];
  const hours = [['ok', 'fine'], ['warn', 'with some failures'], ['bad', 'failing'], ['none', 'with no activity']].map(([cell, word]) => [tally(cell as ItCell), word] as const).filter(([n]) => n).map(([n, word]) => `${plural(n, 'hour')} ${word}`).join(', ');
  const summary = `Last 24 hours: ${ok + failed} ${ok + failed === 1 ? one : many}, ${failed} failed; ${hours}`;
  return <div className="it-strip" role="img" aria-label={summary}>
    {cells.map((cell, i) => { const start = cellStart(now, i); return <i key={i} className={'c-' + cell} title={`${clock(start)}–${clock(start + HOUR)} · ${hourText(service, cell, counts[i])}`} />; })}
  </div>;
}

const PILL: Record<ItServiceRow['state'], string> = { ok: 'p-ok', warn: 'p-warn', bad: 'p-bad', unknown: 'p-none' };
function Services({ rows, now }: { rows?: ItServiceRow[]; now: number }) {
  const sorted = rows ? [...rows].sort((a, b) => ORDER.indexOf(a.service) - ORDER.indexOf(b.service)) : undefined;
  return <Card title="Services" hint="in the order a franchise inquiry passes through them" className="it-services">
    <div className="it-scroll-x"><table className="it-table it-svc">
      <thead><tr><th scope="col">Part of the system</th><th scope="col">Now</th><th scope="col">What it means</th><th scope="col">Last 24 hours, one block per hour</th></tr></thead>
      <tbody>{sorted ? sorted.map(row => <tr key={row.service}>
        <td className="it-svc-name"><b>{row.name}</b><small>{row.tech}</small></td>
        <td><span className={'it-pill ' + PILL[row.state]}>{row.now}</span></td>
        <td className="it-svc-say">{row.say}</td>
        <td><Strip service={row.service} cells={row.cells} counts={row.counts || []} now={now} /></td>
      </tr>) : ORDER.map((service, i) => <tr key={service}>
        <td className="it-svc-name"><b>{NAMES[service][0]}</b><small>{NAMES[service][1]}</small></td>
        <td><Bar w={64} h={20} /></td><td className="it-svc-say"><Bar w={['70%', '55%', '62%', '48%', '66%', '58%'][i]} /></td><td><Bar w={214} h={20} /></td>
      </tr>)}</tbody>
    </table></div>
    <Legend />
  </Card>;
}

/** What the strip colours mean, under every strip. */
export function Legend() {
  return <div className="it-legend" aria-label="What the colours mean">
    <span><i className="c-ok" />worked</span><span><i className="c-warn" />some failed</span><span><i className="c-bad" />failed</span><span><i className="c-none" />no activity (no one using the app)</span>
  </div>;
}

/** "Copy details for the developer": the plain-text block on the clipboard, and a toast either way. */
export async function copyDetails(details: ItAttentionDetails) {
  try { await navigator.clipboard.writeText(detailsText(details)); toast.success('Details copied'); }
  catch { toast.error("Couldn't copy the details. Your browser blocked it."); }
}

function Attention({ items, busy, onAct }: { items?: ItAttention[]; busy: Busy; onAct: (item: ItAttention) => void }) {
  return <Card title="Needs your attention" hint={items && items.length ? String(items.length) : undefined} className="it-attn">
    <div className="it-attn-list">{items ? items.length ? items.map((item, i) => { const running = !!item.action.run && busy === item.action.run; return <div key={i} className="it-item">
      <span className={'it-dot t-' + item.tone} aria-hidden="true" />
      <div>
        <b>{item.title}</b>
        <p>{item.say}</p>
        <div className="it-item-acts">
          <button type="button" className="it-btn is-sm" disabled={!!busy && !!item.action.run} onClick={() => onAct(item)}>{running ? 'Trying…' : item.action.label}</button>
          <button type="button" className="it-copy" onClick={() => void copyDetails(item.details)}>Copy details for the developer</button>
        </div>
      </div>
    </div>; }) : <p className="it-empty">Nothing needs your attention.</p>
      : [0, 1].map(i => <div key={i} className="it-item" aria-hidden="true"><span className="it-dot" /><div className="it-sk-stack"><Bar w="62%" h={12} /><Bar w="90%" /><Bar w="70%" /><Bar w={84} h={26} /></div></div>)}</div>
  </Card>;
}

const X0 = 22, X1 = 516, BASE = 80, TOP = 12, SLOT = (X1 - X0) / 24, BAR = 14;
function ErrorsCard({ errors, now, onGo }: { errors?: ItOverview['errors']; now: number; onGo: ItGo }) {
  const perHour = errors?.perHour || Array<number>(24).fill(0), scale = ticks(Math.max(0, ...perHour)), top = scale[3];
  const y = (n: number) => BASE - (n / top) * (BASE - TOP), cx = (i: number) => X0 + i * SLOT + SLOT / 2;
  const busiest = perHour.map((n, i) => ({ n, i })).filter(h => h.n).sort((a, b) => b.n - a.n).slice(0, 6).sort((a, b) => a.i - b.i);
  const label = errors ? (busiest.length ? 'Errors per hour, last 24 hours: ' + busiest.map(h => `${h.n} at ${clock(cellStart(now, h.i))}`).join(', ') : 'No errors in the last 24 hours') : 'Loading errors per hour';
  return <Card title="Errors in the last 24 hours" link={{ label: 'All problems', screen: 'problems', onGo }} className="it-errors">
    <div className="it-err">
      <div className="it-err-sum">{errors ? <><b>{errors.total}</b><span>{errors.total === 1 ? 'error' : 'errors'} · {plural(errors.problems, 'different problem')}</span></> : <><Bar w={36} h={28} /><Bar w={160} /></>}</div>
      <svg className="it-chart" viewBox="0 0 520 98" role="img" aria-label={label}>
        {scale.slice(1).map(t => <line key={t} className="it-grid" x1={X0} x2={X1} y1={y(t)} y2={y(t)} />)}
        <line className="it-base" x1={X0} x2={X1} y1={BASE} y2={BASE} />
        {scale.map(t => <text key={t} x={14} y={y(t) + 4} textAnchor="end">{t}</text>)}
        {errors && perHour.map((n, i) => n > 0 && <rect key={i} className={'it-bar' + (errors.spike?.hour === i ? ' is-spike' : '')} x={cx(i) - BAR / 2} y={y(n)} width={BAR} height={BASE - y(n)}><title>{`${clock(cellStart(now, i))}–${clock(cellStart(now, i) + HOUR)} · ${plural(n, 'error')}`}</title></rect>)}
        {now > 0 && perHour.map((_, i) => { const start = cellStart(now, i); return Math.floor((start + MANILA) / HOUR) % 4 === 0 && <text key={'x' + i} x={cx(i)} y={95} textAnchor="middle">{clock(start)}</text>; })}
      </svg>
      {errors && <p className="it-why">{errors.spike ? errors.spike.label : 'No spikes.'}</p>}
    </div>
  </Card>;
}

function Today({ today }: { today?: ItOverview['today'] }) {
  const cell = (label: string, value: number | undefined, sub: ReactNode, look = false) => <div>
    <span className="it-fig-label">{label}</span>
    {value === undefined ? <><b><Bar w={40} h={20} /></b><small><Bar w={90} /></small></> : <><b className={look ? 'is-look' : undefined}>{value}</b><small>{sub}</small></>}
  </div>;
  const t = today;
  return <Card title="Today" hint="since midnight" className="it-today">
    <div className="it-figs">
      {cell('Signed in', t?.signedIn, t && `of ${plural(t.activeAccounts, 'staff account')}`)}
      {cell('Wrong passwords', t?.wrongPasswords, t && <span className={t.lockedNow ? 'is-look' : undefined}>{plural(t.lockedNow, 'account')} locked</span>, !!t?.wrongPasswords)}
      {cell('Emails sent', t?.emailsSent, t && <><span className={t.emailsWaiting ? 'is-look' : undefined}>{t.emailsWaiting} waiting</span> · <span className={t.emailsFailed ? 'is-look' : undefined}>{t.emailsFailed} failed</span></>)}
      {cell('PDFs made', t?.pdfsMade, t && <span className={t.pdfsFailed ? 'is-look' : undefined}>{t.pdfsFailed} failed</span>)}
    </div>
  </Card>;
}

function ActivityCard({ rows, now, onGo }: { rows?: ItOverview['activity']; now: number; onGo: ItGo }) {
  return <Card title="Recent activity" link={{ label: 'Activity log', screen: 'activity', onGo }} className="it-recent">
    <div className="it-log">{rows ? rows.length ? rows.slice(0, 5).map((row, i) => <div key={i} className="it-log-row">
      <time dateTime={row.at}>{when(row.at, now, true)}</time><span title={row.text}>{row.text === row.action ? <>{row.text} <small>· {row.actor}</small></> : row.text}</span>
    </div>) : <p className="it-empty">No admin or security activity yet.</p>
      : [0, 1, 2, 3].map(i => <div key={i} className="it-log-row" aria-hidden="true"><Bar w={36} /><Bar w={['80%', '62%', '70%', '55%'][i]} /></div>)}</div>
  </Card>;
}
