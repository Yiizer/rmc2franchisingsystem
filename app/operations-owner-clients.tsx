'use client';
import { useMemo, useRef, useState } from 'react';
import { Archive, ChevronLeft, ChevronRight, FileCheck2, Search, TriangleAlert, Upload, Users } from 'lucide-react';
import { ageLabel, manilaTime } from '@/lib/operations/types';
import type { OwnerClient } from '@/lib/operations/owner-view';
import type { OwnerClientWithBor } from './operations-owner-bor';
import { ownerArchiveCategory } from './operations-owner-archives';
import { ClientProtectionChip, hasPendingReport, lastReport, OwnerStatus, protectionView } from './operations-owner-chip';
import './operations-dashboard.css';
import './operations-lists.css';

// Same building blocks as the employee dashboard and Inquiries list: ops-heading, ops-stats cards, ops-table / ops-inquiry-table.
type Filter = 'all' | 'received' | 'preparing' | 'review' | 'released' | 'ending' | 'pending' | 'rejected' | 'details';
type Sort = 'activity' | 'ending' | 'name';
const PAGE = 25;
const ending = (c: OwnerClient, now: number) => !!c.protection && !c.protection.held && Date.parse(c.protection.expiresAt) > now && c.protection.daysLeft <= 7;
const statusIn = (c: OwnerClient, names: string[]) => names.includes(c.status);
const MATCH: Record<Filter, (c: OwnerClient, now: number) => boolean> = {
  all: () => true,
  received: c => statusIn(c, ['Received']),
  preparing: c => statusIn(c, ['Preparing proposal', 'Waiting for your details', 'Revision requested']),
  review: c => statusIn(c, ['Proposal under review', 'Proposal approved']),
  released: c => statusIn(c, ['Released']),
  ending: (c, now) => ending(c, now),
  pending: c => hasPendingReport(c),
  rejected: c => lastReport(c)?.status === 'rejected',
  details: c => !!c.detailsRequest,
};
const hasPendingBor = (c: OwnerClientWithBor) => c.bor?.status === 'pending';
const NeedBadge = () => <span className="ops-badge amber ops-oc-need"><TriangleAlert size={12} aria-hidden="true" />Details needed</span>;
const BorPendingBadge = () => <span className="ops-badge purple ops-oc-need"><FileCheck2 size={12} aria-hidden="true" />BOR under review</span>;
const CARDS: { key: Filter; label: string; tone: string }[] = [{ key: 'received', label: 'Received', tone: 'blue' }, { key: 'preparing', label: 'In preparation', tone: 'amber' }, { key: 'review', label: 'Under review', tone: 'purple' }, { key: 'released', label: 'Released', tone: 'green' }, { key: 'ending', label: 'Protection expiring', tone: 'slate' }];

export default function MyClients({ division = false, clients, loading, error, onRetry, onOpen, onSubmit, onOpenArchives, now }: { division?: boolean; clients: OwnerClientWithBor[] | null; loading: boolean; error: string; onRetry: () => void; onOpen: (id: string) => void; onSubmit: () => void; onOpenArchives?: () => void; now: number }) {
  const [search, setSearch] = useState(''), [sort, setSort] = useState<Sort>('activity'), [filter, setFilter] = useState<Filter>('all'), [page, setPage] = useState(1);
  // Division Head (PO, 2026-11-19): every active client in the division, with who submitted it and its branch, and a filter for each.
  const [by, setBy] = useState(''), [branch, setBranch] = useState('');
  const all = useMemo(() => (clients || []).filter(c => ownerArchiveCategory(c) === null), [clients]);
  const archivedCount = useMemo(() => (clients || []).filter(c => ownerArchiveCategory(c) !== null).length, [clients]);
  const people = useMemo(() => [...new Set(all.map(c => c.submittedBy).filter(Boolean))].sort((a, b) => a.localeCompare(b)), [all]);
  const places = useMemo(() => [...new Set(all.map(c => c.branch).filter(Boolean))].sort((a, b) => a.localeCompare(b)), [all]);
  const list = useMemo(() => all.filter(c => (!by || c.submittedBy === by) && (!branch || c.branch === branch)), [all, by, branch]);
  const counts = useMemo(() => Object.fromEntries((Object.keys(MATCH) as Filter[]).map(k => [k, list.filter(c => MATCH[k](c, now)).length])) as Record<Filter, number>, [list, now]);
  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    const rows = list.filter(c => (!q || c.client.toLowerCase().includes(q) || c.agentName.toLowerCase().includes(q)) && MATCH[filter](c, now));
    const key = (c: OwnerClient) => c.protection && !c.protection.held ? Date.parse(c.protection.expiresAt) : Infinity;
    if (sort === 'name') rows.sort((a, b) => a.client.localeCompare(b.client));
    else if (sort === 'ending') rows.sort((a, b) => key(a) - key(b) || a.client.localeCompare(b.client));
    else rows.sort((a, b) => b.lastActivityAt.localeCompare(a.lastActivityAt));
    return rows;
  }, [list, search, filter, sort, now]);
  const pages = Math.max(1, Math.ceil(shown.length / PAGE)), current = Math.min(page, pages), slice = shown.slice((current - 1) * PAGE, current * PAGE);
  const announce = useRef<HTMLParagraphElement>(null);
  const clear = () => { setSearch(''); setFilter('all'); setBy(''); setBranch(''); setPage(1); };
  const pick = (key: Filter) => { setFilter(f => f === key ? 'all' : key); setPage(1); };
  const chips: [Filter, string][] = [['all', 'All'], ['details', 'Details needed'], ['pending', 'Report under review'], ['rejected', 'Report rejected']];
  const sub = (c: OwnerClient) => [c.division, c.branch].filter(Boolean).join(' · ') || 'Franchising inquiry';
  return <div className="ops-oc-page ops-oc-dash">
    <div className="ops-heading"><div><h1>My Clients</h1><p>{division ? 'Active clients for you and your SOAs, their protection and progress reports.' : 'Your active clients, their protection and progress reports.'}</p></div><div className="ops-actions">{onOpenArchives && archivedCount > 0 && <button type="button" className="ops-btn" onClick={onOpenArchives}><Archive size={16} aria-hidden="true" />Archives ({archivedCount})</button>}<button className="ops-btn primary" onClick={onSubmit}><Upload size={16} aria-hidden="true" />Submit inquiry</button></div></div>
    <div className="ops-stats ops-oc-stats" role="group" aria-label="Clients by stage">{CARDS.map(card => <button key={card.key} className={'ops-stat ' + card.tone + (filter === card.key ? ' is-active' : '')} aria-pressed={filter === card.key} onClick={() => pick(card.key)}><span>{card.label}</span><strong>{loading && !clients ? '–' : counts[card.key]}</strong><small className="sr-only">Show only these clients</small></button>)}</div>
    {counts.details > 0 && filter !== 'details' && <p className="ops-message amber ops-oc-need-banner" role="status"><TriangleAlert size={16} aria-hidden="true" /><span>{counts.details} {counts.details === 1 ? 'client needs' : 'clients need'} details from you.</span> <button className="ops-btn" onClick={() => { setFilter('details'); setPage(1); }}>Show them</button></p>}
    <section className="ops-card ops-oc-register" aria-busy={loading} aria-label="My clients">
      <div className="ops-oc-toolbar">
        <label className="ops-oc-search"><Search size={17} aria-hidden="true" /><input aria-label="Search my clients" placeholder="Search by client or agent…" value={search} onChange={e => { setSearch(e.target.value); setPage(1); }} /></label>
        <label className="ops-oc-sort"><span className="sr-only">Sort clients</span><select aria-label="Sort" value={sort} onChange={e => { setSort(e.target.value as Sort); setPage(1); }}><option value="activity">Sort: Latest activity</option><option value="ending">Protection ending soonest</option><option value="name">Client A–Z</option></select></label>
        {division && all.length > 0 && <>
          <label className="ops-oc-filter"><span className="sr-only">Submitted by</span><select aria-label="Submitted by" value={by} onChange={e => { setBy(e.target.value); setPage(1); }}><option value="">Submitted by: everyone</option>{people.map(p => <option key={p} value={p}>{p}</option>)}</select></label>
          <label className="ops-oc-filter"><span className="sr-only">Branch</span><select aria-label="Branch" value={branch} onChange={e => { setBranch(e.target.value); setPage(1); }}><option value="">Branch: all</option>{places.map(p => <option key={p} value={p}>{p}</option>)}</select></label>
        </>}
      </div>
      <nav className="ops-oc-filters" aria-label="Filter clients">{chips.map(([key, label]) => <button key={key} className={'dir-filter' + (filter === key ? ' is-active' : '')} aria-pressed={filter === key} onClick={() => { setFilter(key); setPage(1); }}>{label} <b>{counts[key]}</b></button>)}</nav>
      <p ref={announce} className="sr-only" role="status">{loading ? 'Loading your clients…' : shown.length + ' client' + (shown.length === 1 ? '' : 's') + ' shown'}</p>
      {error && <p className="ops-message amber" role="alert">We couldn’t load your clients. Check your connection and try again. <button className="ops-btn" onClick={onRetry}>Try again</button></p>}
      {loading && !clients ? <div className="ops-oc-skeletons" aria-busy="true"><span className="sr-only" role="status">Loading your clients…</span>{[0, 1, 2].map(i => <div key={i} className="ops-skeleton" />)}</div>
        : !all.length ? <div className="ops-oc-empty"><Users size={28} aria-hidden="true" /><h3>{archivedCount > 0 ? 'No active clients right now' : 'No clients yet'}</h3><p>{archivedCount > 0 ? `You have ${archivedCount} archived client${archivedCount === 1 ? '' : 's'} in Archives. Submit a new inquiry when you have an active prospect.` : 'When you submit an inquiry, the client will show up here with its protection dates.'}</p><div className="ops-actions">{onOpenArchives && archivedCount > 0 && <button type="button" className="ops-btn" onClick={onOpenArchives}><Archive size={16} />View Archives ({archivedCount})</button>}<button className="ops-btn primary" onClick={onSubmit}><Upload size={16} />Submit inquiry</button></div></div>
        : !shown.length ? <div className="ops-oc-empty"><Search size={28} aria-hidden="true" /><h3>No clients match</h3><p>Try a different name or clear the filters.</p><button className="ops-btn" onClick={clear}>Clear filters</button></div>
        : <div className={error ? 'ops-oc-dim' : ''}>
          <div className="ops-table-scroll ops-oc-table-wrap"><table className="ops-table ops-inquiry-table ops-oc-inq-table"><thead><tr><th>Inquiry</th><th>Agent</th>{division && <><th>Submitted by</th><th>Branch</th></>}<th>Status</th><th>Received</th><th>Updated</th></tr></thead>
            <tbody>{slice.map(c => <tr key={c.id} tabIndex={0} role="link" aria-label={'Open ' + c.client + (c.detailsRequest ? ', details needed' : '') + (hasPendingBor(c) ? ', BOR under review' : '')} onClick={() => onOpen(c.id)} onKeyDown={e => { if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); onOpen(c.id); } }}>
              <td data-label="Account"><b className="ops-account">{c.client}</b><small>{sub(c)}</small><small>{(t => /^Protection\b/.test(t) ? t : 'Protection: ' + t)(protectionView(c, now).text)}</small></td>
              <td data-label="Agent">{c.agentName || '—'}</td>
              {division && <><td data-label="Submitted by">{c.mine ? 'You' : c.submittedBy || '—'}</td><td data-label="Branch">{c.branch || '—'}</td></>}
              <td data-label="Status"><div className="ops-oc-status-badges"><OwnerStatus value={c.status} />{c.detailsRequest && <NeedBadge />}{hasPendingBor(c) && <BorPendingBadge />}</div>{c.rejection?.reason && <small className="ops-oc-oneline" title={c.rejection.reason}>Reason: {c.rejection.reason}</small>}{hasPendingReport(c) && <small>Progress report under review</small>}</td>
              <td data-label="Received">{manilaTime(c.createdAt)}<small>{ageLabel(c.createdAt, now)}</small></td>
              <td data-label="Updated" title={manilaTime(c.lastActivityAt)}>{ageLabel(c.lastActivityAt, now)}</td></tr>)}</tbody></table></div>
          <ul className="ops-oc-cards">{slice.map(c => <li key={c.id}><a className="ops-client-card" href={'#my-clients/' + c.id} aria-label={'Open ' + c.client + (c.detailsRequest ? ', details needed' : '') + (hasPendingBor(c) ? ', BOR under review' : '')}>
            <span className="ops-client-card-head"><b>{c.client}</b><OwnerStatus value={c.status} /></span>
            <span className="ops-client-card-meta"><ClientProtectionChip client={c} now={now} />{c.detailsRequest && <NeedBadge />}{hasPendingBor(c) && <BorPendingBadge />}</span>
            {c.rejection?.reason && <small className="ops-oc-oneline" title={c.rejection.reason}>Reason: {c.rejection.reason}</small>}
            <small className="ops-oc-agent">Agent: {c.agentName || '—'}</small>
            {division && <small className="ops-oc-by">{c.mine ? 'You' : c.submittedBy || '—'} · {c.branch || 'No branch'}</small>}
            <small>Received {manilaTime(c.createdAt)} · Updated {ageLabel(c.lastActivityAt, now)}</small></a></li>)}</ul>
        </div>}
      {all.length > 0 && <footer className="dir-bottom ops-oc-bottom"><span>{shown.length ? ((current - 1) * PAGE + 1) + '–' + Math.min(current * PAGE, shown.length) : '0'} of {shown.length} clients</span><div><button className="ops-btn" disabled={current <= 1} onClick={() => setPage(current - 1)}><ChevronLeft size={16} />Previous</button><span>Page {current} of {pages}</span><button className="ops-btn" disabled={current >= pages} onClick={() => setPage(current + 1)}>Next<ChevronRight size={16} /></button></div></footer>}
    </section>
  </div>;
}
