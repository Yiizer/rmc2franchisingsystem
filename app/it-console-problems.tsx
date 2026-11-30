'use client';
import { Fragment, useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import type { CrashReport, ItScreen, ProblemReportStatus, Staff } from '@/lib/operations/types';
import { useItApi } from './it-console-api';
import { PROBLEM_FILTER, SECTION_LABELS, isCrash, latest, problemDetails, problemFilter, sectionOf, titleOf, when, whereOf, type ProblemEntry as Entry, type ProblemFilter } from './it-console-format';
import { Card, copyDetails } from './it-console-overview';
import { LoadError, ScreenHead, SkRows, useView } from './it-console-screens';
import { ItSearch } from './it-console-search';
import type { ItGo } from './it-console-shell';
import { staffName } from './operations-common';

// Problems (redesign 2026-11-30 R2): one list of what the app found by itself (errors) and what staff reported, newest first.
// Filter chips are addresses (#it/problems, #it/errors, #it/reports), so alerts and old links open the matching list. A row opens
// its details underneath: status buttons, the technical facts, the cleaned stack, and Copy details for the developer.

const STATUS: Record<ProblemReportStatus, { label: string; tone: string; dot: string }> = { new: { label: 'New', tone: 'new', dot: 'bad' }, 'in-progress': { label: 'Being fixed', tone: 'prog', dot: 'warn' }, fixed: { label: 'Fixed', tone: 'done', dot: 'ok' } };
const SOURCES: Record<CrashReport['source'], string> = { error: 'The screen hit an error', unhandledrejection: 'A background task failed', render: 'A screen failed to draw', server: 'The server hit an error' };
const SEARCH_LABELS = Object.fromEntries((['problems', 'errors', 'reports', 'emails', 'inbox', 'signins', 'sessions', 'accounts', 'storage', 'activity', 'settings', 'integrations', 'overview'] as ItScreen[]).map(screen => [screen, SECTION_LABELS[sectionOf(screen)]])) as Record<ItScreen, string>;


export function ItProblemsScreen({ screen, focus, users, onGo, onChanged }: { screen: ItScreen; focus?: string; users: Staff[]; onGo: ItGo; onChanged: () => void }) {
  const view = useView<{ reports: Entry[] }>('problem-reports'), itApi = useItApi();
  const [changed, setChanged] = useState<Record<string, Entry>>({}), [saving, setSaving] = useState(''), [open, setOpen] = useState<string | undefined>(focus);
  const filter = problemFilter(screen), now = view.at || 0;
  const all = useMemo(() => (view.data?.reports || []).map(report => changed[report.id] && (changed[report.id].updatedAt || '') >= (report.updatedAt || '') ? changed[report.id] : report)
    .sort((a, b) => latest(b).localeCompare(latest(a))), [view.data, changed]);
  const count = (key: ProblemFilter) => all.filter(report => key === 'all' || isCrash(report) === (key === 'app')).length;
  const shown = all.filter(report => filter === 'all' || isCrash(report) === (filter === 'app') || report.id === focus);
  useEffect(() => {
    if (!focus || !view.data) return;
    [...document.querySelectorAll<HTMLElement>('[data-row]')].find(el => el.dataset.row === focus)?.scrollIntoView({ block: 'center' });
  }, [focus, view.data]);
  async function setStatus(report: Entry, status: ProblemReportStatus) {
    setSaving(report.id);
    try {
      const { report: next } = await itApi<{ report: Entry }>('problem-reports/' + encodeURIComponent(report.id) + '/status', { status });
      setChanged(prev => ({ ...prev, [next.id]: next }));
      onChanged();
    } catch (error) { toast.error((error as Error).message); } finally { setSaving(''); }
  }
  const empty = filter === 'app' ? 'The app has not logged an error.' : filter === 'staff' ? 'Nobody has reported a problem yet. Staff use Report a problem in the top bar.' : 'Nothing on file. The app logs its errors here, and staff reports arrive here.';
  return <div className="it-screen it-problems" aria-busy={!view.data && !view.error}>
    <ScreenHead title="Problems" view={view} what="problems" />
    {!view.data && view.error ? <LoadError what="problems" view={view} /> : <Card title={PROBLEM_FILTER[filter].label === 'All' ? 'All problems' : PROBLEM_FILTER[filter].label} hint="newest first">
      <div className="it-toolbar">
        <div className="it-chips" role="group" aria-label="Show">{(Object.keys(PROBLEM_FILTER) as ProblemFilter[]).map(key => <a key={key} href={'#it/' + PROBLEM_FILTER[key].screen} aria-current={filter === key ? 'true' : undefined} onClick={e => { e.preventDefault(); onGo(PROBLEM_FILTER[key].screen); }}>
          {PROBLEM_FILTER[key].label}{view.data && <b>{count(key)}</b>}
        </a>)}</div>
        <ItSearch onGo={onGo} labels={SEARCH_LABELS} />
      </div>
      <div className="it-scroll-x"><table className="it-table it-rows it-problem-list">
        <thead><tr><th scope="col">What happened</th><th scope="col" className="it-col-where">Where</th><th scope="col">When</th><th scope="col" className="is-num">Times</th><th scope="col">Status</th></tr></thead>
        <tbody>{!view.data ? <SkRows widths={['60%', 120, 60, 20, 60]} />
          : shown.map(report => {
            const crash = isCrash(report) ? report : undefined, expanded = open === report.id, status = STATUS[report.status] || STATUS.new;
            return <Fragment key={report.id}>
              <tr data-row={report.id} className={[report.id === focus && 'is-focus', expanded && 'is-open'].filter(Boolean).join(' ') || undefined}>
                <td className="it-problem-what"><span className={'it-dot t-' + status.dot} aria-hidden="true" />
                  <span><button type="button" className="it-row-link" aria-expanded={expanded} aria-controls={'it-detail-' + report.id} onClick={() => setOpen(expanded ? undefined : report.id)} title={titleOf(report)}>{titleOf(report)}</button>
                    <small>{crash ? 'Found by the app' : 'Reported by ' + staffName(users, report.userId)}</small></span></td>
                <td className="it-col-where" title={whereOf(report)}>{whereOf(report)}</td>
                <td className="it-when">{when(latest(report), now)}</td>
                <td className="is-num">{crash ? crash.count : 1}</td>
                <td><span className={'it-pill p-' + status.tone}>{status.label}</span></td>
              </tr>
              {expanded && <tr className="it-detail" id={'it-detail-' + report.id}><td colSpan={5}>
                {!crash && <p className="it-detail-text">{report.description}</p>}
                <div className="it-detail-status"><span id={'it-status-' + report.id}>Status</span>
                  <div className="it-seg" role="group" aria-labelledby={'it-status-' + report.id}>{(['new', 'in-progress', 'fixed'] as const).map(key => <button key={key} type="button" aria-pressed={report.status === key} disabled={saving === report.id} onClick={() => { if (report.status !== key) void setStatus(report, key); }}>{STATUS[key].label}</button>)}</div>
                  <button type="button" className="it-copy" onClick={() => void copyDetails(problemDetails(report))}>Copy details for the developer</button>
                </div>
                <dl>
                  {crash && <div><dt>What kind</dt><dd>{SOURCES[crash.source] || 'Error'}{crash.reopened ? ', again after it was marked fixed' : ''}</dd></div>}
                  {crash && <div><dt>First seen</dt><dd>{when(crash.at, now)}</dd></div>}
                  {crash && <div><dt>Who saw it</dt><dd>{crash.userIds.length ? crash.userIds.length === 1 ? staffName(users, crash.userIds[0]) : crash.userIds.length + ' people' : 'No one signed in'}</dd></div>}
                  {!crash && <div><dt>Role</dt><dd>{report.role}</dd></div>}
                  {!crash && report.inquiryId && <div><dt>Inquiry</dt><dd>{report.inquiryId}</dd></div>}
                  <div><dt>Where</dt><dd>{whereOf(report)}</dd></div>
                  <div><dt>App version</dt><dd>{report.version || 'unknown'}</dd></div>
                  {report.viewport && <div><dt>Window</dt><dd>{report.viewport}</dd></div>}
                  <div className="is-wide"><dt>Browser</dt><dd>{report.browser || 'Unknown'}</dd></div>
                  {report.updatedAt && <div><dt>Status changed</dt><dd>{when(report.updatedAt, now)}{report.updatedBy ? ' by ' + staffName(users, report.updatedBy) : ''}</dd></div>}
                  {crash && <div className="is-wide"><dt>Error ID</dt><dd className="it-id">{crash.id}</dd></div>}
                </dl>
                {crash && (crash.stack ? <pre className="it-stack" aria-label="Stack trace" tabIndex={0}>{crash.stack}</pre> : <p className="it-none">No stack trace was sent with this error.</p>)}
              </td></tr>}
            </Fragment>;
          })}</tbody>
      </table></div>
      {view.data && !shown.length && <p className="it-empty">{empty}</p>}
    </Card>}
  </div>;
}
