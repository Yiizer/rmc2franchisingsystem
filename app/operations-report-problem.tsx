'use client';
import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { Bug, LifeBuoy, RefreshCw } from 'lucide-react';
import { toast } from 'sonner';
import { manilaTime, type CrashReport, type ProblemReport, type ProblemReportStatus, type Staff } from '@/lib/operations/types';
import { Modal, staffName } from './operations-common';
import { useItApi } from './it-console-api';
import { clock, when } from './it-console-format';
import { useCrashReporter } from './operations-crash-report';
import './operations-report-problem.css';
import { SkeletonList } from './operations-skeleton';

// "Report a problem" (pilot plan 2026-11-16, item 5). The button sits in the top bar of every staff and Division Head /
// SOA screen. Only the description is typed; the app adds the page, inquiry, role, app version, window size and browser.
const viewport = () => typeof window === 'undefined' ? undefined : Math.round(window.innerWidth) + 'x' + Math.round(window.innerHeight);

/** The open inquiry, read from the address: #inquiry/<id> (staff) or #my-clients/<id> (Division Head / SOA). */
const inquiryFromHash = () => { const match = /^#(?:inquiry|my-clients)\/([A-Za-z0-9-]{1,40})$/.exec(window.location.hash); return match?.[1]; };

export function ReportProblemButton({ page }: { page: string }) {
  useCrashReporter(page);
  const request = useItApi(); // the plain api() outside the IT console; inside it, a 401 signs the Admin out
  const [open, setOpen] = useState(false), [text, setText] = useState(''), [busy, setBusy] = useState(false), [error, setError] = useState(''), [inquiryId, setInquiryId] = useState<string>();
  const close = () => { if (!busy) { setOpen(false); setError(''); } };
  async function send(event: React.FormEvent) {
    event.preventDefault(); setBusy(true); setError('');
    try {
      await request('problem-reports', { description: text, page, ...(inquiryId ? { inquiryId } : {}), ...(viewport() ? { viewport: viewport() } : {}) });
      setText(''); setOpen(false); toast.success('Thanks. Your report was sent to the IT Admin.');
    } catch (failure) { setError((failure as Error).message); } finally { setBusy(false); }
  }
  return <>
    <button type="button" className="ops-icon ops-report-problem" aria-label="Report a problem" title="Report a problem" onClick={() => { setInquiryId(inquiryFromHash()); setOpen(true); }}><LifeBuoy size={19} aria-hidden="true" /></button>
    {/* Rendered on <body>: inside the sticky top bar the dialog could not rise above the sidebar. */}
    {open && createPortal(<div className="ops-app ops-portal-root"><Modal title="Report a problem" onClose={close}><form className="ops-pad ops-report-form" onSubmit={send}>
      <label>What went wrong?<textarea autoFocus rows={5} maxLength={2000} required minLength={10} value={text} onChange={event => setText(event.target.value)} placeholder="For example: I clicked Generate PDF and nothing happened." /></label>
      <p className="ops-report-context"><b>Don&apos;t include client names or details.</b></p>
      <p className="ops-report-context">We also send the page (<b>{page}</b>{inquiryId ? <>, inquiry <b>{inquiryId}</b></> : null}), your role, the app version, your window size and browser. No screenshots or form contents.</p>
      {error && <p role="alert" className="ops-message amber">{error}</p>}
      <div className="ops-actions"><button type="button" className="ops-btn" disabled={busy} onClick={close}>Cancel</button><button className="ops-btn primary" disabled={busy || text.trim().length < 10}>{busy ? 'Sending…' : 'Send report'}</button></div>
    </form></Modal></div>, document.body)}
  </>;
}

const LABELS: Record<ProblemReportStatus, string> = { new: 'New', 'in-progress': 'In progress', fixed: 'Fixed' };
type Filter = ProblemReportStatus | 'all' | 'errors';
type Entry = ProblemReport | CrashReport;
const isCrash = (report: Entry): report is CrashReport => (report as CrashReport).kind === 'error';
const SOURCES: Record<CrashReport['source'], string> = { error: 'Uncaught error', unhandledrejection: 'Unhandled promise', render: 'Screen failed to draw', server: 'Server error' };

/** Problem Reports. Without `kind`: the staff app's page (typed reports and app errors in tabs). With `kind`: the IT console's
 * Errors ('error': crashes and server errors) or Problem reports ('report': typed reports) screen, as a table on the sheet.
 * `focus` opens one entry (from search or a link); `onChanged` runs after a status change (the sidebar's "new" counts). */
export function ProblemReportsPage({ users, kind, focus, onChanged }: { users: Staff[]; kind?: 'error' | 'report'; focus?: string; onChanged?: () => void }) {
  return kind ? <ConsoleReports users={users} kind={kind} focus={focus} onChanged={onChanged} /> : <StaffReportsPage users={users} />;
}

function StaffReportsPage({ users }: { users: Staff[] }) {
  const request = useItApi();
  const [reports, setReports] = useState<Entry[] | null>(null), [error, setError] = useState(''), [filter, setFilter] = useState<Filter>('new'), [saving, setSaving] = useState('');
  const [tick, setTick] = useState(0);
  const load = useCallback(() => { setError(''); setReports(null); setTick(n => n + 1); }, []);
  useEffect(() => { let live = true; request<{ reports: Entry[] }>('problem-reports').then(result => { if (live) setReports(result.reports); }, (failure: Error) => { if (live) setError(failure.message); }); return () => { live = false; }; }, [tick, request]);
  const typed = useMemo(() => (reports || []).filter(r => !isCrash(r)), [reports]);
  const crashes = useMemo(() => (reports || []).filter(isCrash).sort((a, b) => (a.status === 'fixed' ? 1 : 0) - (b.status === 'fixed' ? 1 : 0) || b.lastAt.localeCompare(a.lastAt)), [reports]);
  const counts = useMemo(() => ({ all: typed.length, errors: crashes.filter(c => c.status !== 'fixed').length, ...Object.fromEntries((['new', 'in-progress', 'fixed'] as const).map(s => [s, typed.filter(r => r.status === s).length])) }) as Record<Filter, number>, [typed, crashes]);
  const shown: Entry[] = filter === 'errors' ? crashes : typed.filter(r => filter === 'all' || r.status === filter);
  async function setStatus(report: Entry, status: ProblemReportStatus) {
    setSaving(report.id);
    try { const { report: next } = await request<{ report: Entry }>('problem-reports/' + encodeURIComponent(report.id) + '/status', { status }); setReports(list => list?.map(r => r.id === next.id ? next : r) || null); }
    catch (failure) { toast.error((failure as Error).message); } finally { setSaving(''); }
  }
  const tabLabel = (key: Filter) => key === 'all' ? 'All reports' : key === 'errors' ? 'App errors' : LABELS[key];
  const emptyTitle = filter === 'errors' ? 'No app errors logged' : filter === 'all' ? 'No problem reports yet' : 'Nothing ' + LABELS[filter].toLowerCase();
  const emptyText = filter === 'errors' ? 'When the app hits an unexpected error, it is logged here automatically with the page and browser.' : 'Reports appear here when someone uses Report a problem in the top bar.';
  return <>
    <div className="ops-heading"><div><h1><LifeBuoy size={24} />Problem reports</h1><p>What staff and Division Heads reported, and errors the app logged by itself. Newest first.</p></div><button className="ops-btn" onClick={load} aria-label="Refresh problem reports"><RefreshCw size={16} />Refresh</button></div>
    <div className="ops-report-tabs" role="tablist" aria-label="Filter reports">{(['new', 'in-progress', 'fixed', 'all', 'errors'] as const).map(key => <button key={key} role="tab" aria-selected={filter === key} className={filter === key ? 'active' : ''} onClick={() => setFilter(key)}>{tabLabel(key)} <span>{counts[key]}</span></button>)}</div>
    {error ? <section className="ops-card ops-pad"><p role="alert" className="ops-message amber">{error}</p><button className="ops-btn" onClick={load}>Try again</button></section>
      : !reports ? <SkeletonList label="Loading reports…" items={5} />
        : !shown.length ? <section className="ops-card ops-empty">{filter === 'errors' ? <Bug size={28} /> : <LifeBuoy size={28} />}<h3>{emptyTitle}</h3><p>{emptyText}</p></section>
          : <ul className="ops-report-list">{shown.map(report => { const crash = isCrash(report) ? report : undefined; return <li key={report.id} className={'ops-card ops-report-item status-' + report.status + (crash ? ' kind-error' : '')}>
            <div className="ops-report-main"><p className="ops-report-text">{report.description}{crash && <span className="ops-report-count" title="Times this error happened">{crash.count}×</span>}</p>
              <p className="ops-report-meta">{crash ? <>{SOURCES[crash.source] || 'Error'} · last {manilaTime(crash.lastAt)} · first {manilaTime(crash.at)} · {crash.userIds.length === 1 ? staffName(users, crash.userIds[0]) : crash.userIds.length + ' people'}{crash.reopened && ' · happened again after it was marked fixed'}</> : <><b>{staffName(users, report.userId)}</b> · {report.role} · {manilaTime(report.at)}</>} · {report.page}{report.inquiryId && <> · <a className="ops-link" href={'#inquiry/' + encodeURIComponent(report.inquiryId)}>{report.inquiryId}</a></>}</p>
              <details><summary>Technical details</summary><dl><div><dt>App version</dt><dd>{report.version}</dd></div>{crash && crash.userIds.length > 1 && <div><dt>People</dt><dd>{crash.userIds.map(id => staffName(users, id)).join(', ')}</dd></div>}{report.viewport && <div><dt>Window</dt><dd>{report.viewport}</dd></div>}<div><dt>Browser</dt><dd>{report.browser || 'Unknown'}</dd></div>{report.updatedAt && <div><dt>Status changed</dt><dd>{manilaTime(report.updatedAt)}{report.updatedBy ? ' by ' + staffName(users, report.updatedBy) : ''}</dd></div>}</dl>{crash?.stack && <pre className="ops-report-stack">{crash.stack}</pre>}</details>
            </div>
            <label className="ops-report-status">Status<select aria-label={(crash ? 'Status of the app error ' : 'Status of the report from ' + staffName(users, report.userId)) + (crash ? report.description.slice(0, 40) : '')} value={report.status} disabled={saving === report.id} onChange={event => void setStatus(report, event.target.value as ProblemReportStatus)}>{(['new', 'in-progress', 'fixed'] as const).map(s => <option key={s} value={s}>{LABELS[s]}</option>)}</select></label>
          </li>; })}</ul>}
  </>;
}

// ---- IT console: Errors and Problem reports (spec 2026-11-29 "Screens" 2 and 3) ----

const CONSOLE_STATUS: Record<ProblemReportStatus, { label: string; tone: string }> = { new: { label: 'New', tone: 'new' }, 'in-progress': { label: 'Being fixed', tone: 'prog' }, fixed: { label: 'Fixed', tone: 'done' } };
type ConsoleFilter = ProblemReportStatus | 'open' | 'all';
const sk = (w: number | string) => <span className="it-sk" aria-hidden="true" style={{ width: w, height: 10 }} />;

function ConsoleReports({ users, kind, focus, onChanged }: { users: Staff[]; kind: 'error' | 'report'; focus?: string; onChanged?: () => void }) {
  const request = useItApi(), errors = kind === 'error', what = errors ? 'errors' : 'problem reports';
  const [state, setState] = useState<{ reports?: Entry[]; error?: string; at?: number }>({}), [busy, setBusy] = useState(false), [saving, setSaving] = useState('');
  const [filter, setFilter] = useState<ConsoleFilter>(errors ? 'open' : 'new'), [open, setOpen] = useState<string | undefined>(focus);
  const fetchOnce = useCallback(() => request<{ reports: Entry[] }>('problem-reports').then(result => ({ reports: result.reports, at: Date.now() }), (failure: Error) => ({ error: failure.message || 'Please try again.' })), [request]);
  const apply = useCallback((next: { reports?: Entry[]; at?: number; error?: string }) => setState(prev => next.error ? { ...prev, error: next.error } : next), []);
  useEffect(() => { let live = true; void fetchOnce().then(next => { if (live) apply(next); }); return () => { live = false; }; }, [fetchOnce, apply]);
  async function reload() { setBusy(true); apply(await fetchOnce()); setBusy(false); }
  const list = useMemo(() => {
    const rows = (state.reports || []).filter(report => isCrash(report) === errors);
    return errors ? rows.sort((a, b) => (a.status === 'fixed' ? 1 : 0) - (b.status === 'fixed' ? 1 : 0) || (b as CrashReport).lastAt.localeCompare((a as CrashReport).lastAt)) : rows;
  }, [state.reports, errors]);
  const count = (key: ConsoleFilter) => list.filter(report => key === 'all' || (key === 'open' ? report.status !== 'fixed' : report.status === key)).length;
  // The focused and the open entry stay listed, so changing a status does not make the row jump away.
  const shown = list.filter(report => report.id === focus || report.id === open || filter === 'all' || (filter === 'open' ? report.status !== 'fixed' : report.status === filter));
  const filters: ConsoleFilter[] = errors ? ['open', 'fixed', 'all'] : ['new', 'in-progress', 'fixed', 'all'];
  const filterLabel = (key: ConsoleFilter) => key === 'open' ? 'Not fixed' : key === 'all' ? 'All' : CONSOLE_STATUS[key].label;
  const ready = !!state.reports;
  useEffect(() => {
    if (!focus || !ready) return;
    [...document.querySelectorAll<HTMLElement>('[data-row]')].find(el => el.dataset.row === focus)?.scrollIntoView({ block: 'center' });
  }, [focus, ready]);
  async function setStatus(report: Entry, status: ProblemReportStatus) {
    setSaving(report.id);
    try {
      const { report: next } = await request<{ report: Entry }>('problem-reports/' + encodeURIComponent(report.id) + '/status', { status });
      setState(prev => ({ ...prev, reports: prev.reports?.map(r => r.id === next.id ? next : r) }));
      onChanged?.();
    } catch (failure) { toast.error((failure as Error).message); } finally { setSaving(''); }
  }
  const now = state.at || 0, stale = !!(state.reports && state.error), cols = errors ? 7 : 5;
  const empty = filter === 'all' ? (errors ? 'No errors on file.' : 'No problem reports yet. They appear here when someone uses Report a problem in the top bar.')
    : errors ? (filter === 'open' ? 'Every error is marked fixed.' : 'No error is marked fixed yet.') : `Nothing ${CONSOLE_STATUS[filter as ProblemReportStatus].label.toLowerCase()}.`;
  return <div className={'it-page ' + (errors ? 'it-errors-page' : 'it-reports-page')} aria-busy={!state.reports && !state.error}>
    <div className="it-titlerow">
      <h1>{errors ? 'Errors' : 'Problem reports'}</h1>
      <div className="it-title-tools">
        {stale ? <span className="it-stamp is-bad" role="alert">Couldn&apos;t load {what}. Last updated {clock(now)}.</span>
          : state.reports ? <span className="it-stamp">Updated {clock(now)}</span> : !state.error && <span className="sr-only" role="status">Loading {what}…</span>}
        <button type="button" className="it-btn" disabled={busy} onClick={() => void reload()}><RefreshCw aria-hidden="true" className={busy ? 'it-spin' : ''} />{stale ? 'Retry' : 'Refresh'}</button>
      </div>
    </div>
    <p className="it-lead">{errors ? 'Crashes and server errors the app logged by itself. Repeats add to the count; a fixed error that happens again reopens.'
      : 'What staff and Division Heads sent with Report a problem, newest first, with the page, role, app version and browser.'}</p>
    {!state.reports && state.error ? <div className="it-load-error" role="alert"><p>Couldn&apos;t load {what}. {state.error}</p><button type="button" className="it-btn" disabled={busy} onClick={() => void reload()}>Retry</button></div> : <>
      <div className="it-filter" role="group" aria-label={'Show ' + what}>{filters.map(key => <button key={key} type="button" aria-pressed={filter === key} onClick={() => setFilter(key)}>{filterLabel(key)}{ready && <b>{count(key)}</b>}</button>)}</div>
      <div className="it-scroll-x"><table className="it-table it-list it-reports">
        <thead>{errors
          ? <tr><th scope="col">What happened</th><th scope="col">Error ID</th><th scope="col" className="is-num">Times</th><th scope="col">First seen</th><th scope="col">Last seen</th><th scope="col" className="it-cell-where">Where</th><th scope="col">Status</th></tr>
          : <tr><th scope="col">What was reported</th><th scope="col">From</th><th scope="col" className="it-cell-where">Where</th><th scope="col">Sent</th><th scope="col">Status</th></tr>}</thead>
        <tbody>{!state.reports ? [0, 1, 2, 3, 4].map(i => <tr key={i} aria-hidden="true">{(errors ? ['70%', 150, 18, 70, 70, 110, 56] : ['70%', 100, 110, 70, 56]).map((w, c) => <td key={c} className={errors && c === 2 ? 'is-num' : undefined}>{sk(typeof w === 'string' ? `${62 - i * 5}%` : w)}</td>)}</tr>)
          : shown.map(report => {
            const crash = isCrash(report) ? report : undefined, expanded = open === report.id, status = CONSOLE_STATUS[report.status] || CONSOLE_STATUS.new;
            const toggle = <button type="button" className="it-row-link" aria-expanded={expanded} aria-controls={'it-detail-' + report.id} onClick={() => setOpen(expanded ? undefined : report.id)} title={report.description}>{report.description || 'Error with no message'}</button>;
            return <Fragment key={report.id}>
              <tr data-row={report.id} className={(report.id === focus ? 'is-focus' : '') + (expanded ? ' is-open' : '') || undefined}>
                <td className="it-cell-grow">{toggle}</td>
                {crash ? <><td className="it-id">{crash.id}</td><td className="is-num">{crash.count}</td><td>{when(crash.at, now)}</td><td>{when(crash.lastAt, now)}</td></>
                  : <td>{staffName(users, report.userId)}</td>}
                <td className="it-cell-where" title={report.page}>{report.page || '-'}</td>
                {!crash && <td>{when(report.at, now)}</td>}
                <td><span className={'it-pill p-' + status.tone}>{status.label}</span></td>
              </tr>
              {expanded && <tr className="it-detail" id={'it-detail-' + report.id}><td colSpan={cols}>
                {!crash && <p className="it-detail-text">{report.description}</p>}
                <dl>
                  {crash && <div><dt>Kind</dt><dd>{SOURCES[crash.source] || 'Error'}{crash.reopened ? ' · happened again after it was marked fixed' : ''}</dd></div>}
                  {crash && <div><dt>People</dt><dd>{crash.userIds.length ? crash.userIds.length === 1 ? staffName(users, crash.userIds[0]) : crash.userIds.length + ' people' : 'No one signed in'}</dd></div>}
                  {!crash && <div><dt>Role</dt><dd>{report.role}</dd></div>}
                  {!crash && report.inquiryId && <div><dt>Inquiry</dt><dd>{report.inquiryId}</dd></div>}
                  <div><dt>Page</dt><dd>{report.page || '-'}</dd></div>
                  <div><dt>App version</dt><dd>{report.version || '-'}</dd></div>
                  {report.viewport && <div><dt>Window</dt><dd>{report.viewport}</dd></div>}
                  <div className="is-wide"><dt>Browser</dt><dd>{report.browser || 'Unknown'}</dd></div>
                  {report.updatedAt && <div><dt>Status changed</dt><dd>{when(report.updatedAt, now)}{report.updatedBy ? ' by ' + staffName(users, report.updatedBy) : ''}</dd></div>}
                </dl>
                <div className="it-detail-status"><span id={'it-status-' + report.id}>Status</span>
                  <div className="it-seg" role="group" aria-labelledby={'it-status-' + report.id}>{(['new', 'in-progress', 'fixed'] as const).map(key => <button key={key} type="button" aria-pressed={report.status === key} disabled={saving === report.id} onClick={() => { if (report.status !== key) void setStatus(report, key); }}>{CONSOLE_STATUS[key].label}</button>)}</div>
                </div>
                {crash && (crash.stack ? <pre className="it-stack" aria-label="Stack trace" tabIndex={0}>{crash.stack}</pre> : <p className="it-none">No stack trace was sent with this error.</p>)}
              </td></tr>}
            </Fragment>;
          })}</tbody>
      </table></div>
      {ready && !shown.length && <p className="it-empty-line">{empty}</p>}
    </>}
  </div>;
}
