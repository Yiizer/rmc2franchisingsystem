'use client';
import { useMemo, useState } from 'react';
import { Archive, ArchiveRestore, ChevronLeft, ChevronRight, Search } from 'lucide-react';
import { toast } from 'sonner';
import { ageLabel, manilaTime } from '@/lib/operations/types';
import type { OwnerClient } from '@/lib/operations/owner-view';
import type { OwnerClientWithBor } from './operations-owner-bor';
import { api } from './operations-common';
import { manilaDate, OwnerStatus } from './operations-owner-chip';
import './operations-dashboard.css';
import './operations-lists.css';

export type OwnerArchiveCategory = 'moa' | 'rejected' | 'expired' | 'transferred';

/** Returns the archive bucket for a client, or null if it belongs in active My Clients. */
export function ownerArchiveCategory(c: OwnerClient): OwnerArchiveCategory | null {
  if (c.status === 'Rejected' || c.status === 'Closed') return 'rejected';
  if (c.status === 'Transferred') return 'transferred';
  if (c.ownerArchivedAt && c.moa.status === 'released') return 'moa';
  if (c.status === 'Protection expired') return 'expired';
  return null;
}

type Filter = 'all' | OwnerArchiveCategory;
type Sort = 'activity' | 'name';
const PAGE = 25;

const TABS: { key: Filter; label: string }[] = [
  { key: 'all', label: 'All' },
  { key: 'moa', label: 'MOA completed' },
  { key: 'rejected', label: 'Rejected' },
  { key: 'expired', label: 'Protection expired' },
  { key: 'transferred', label: 'Transferred' },
];

const EMPTY_TAB: Record<Filter, string> = {
  all: 'Completed MOAs, rejected inquiries, expired protections, and transferred clients will show up here.',
  moa: 'No archived MOA-released clients yet. Open a client with a released MOA and click Move to Archives when done.',
  rejected: 'No rejected inquiries.',
  expired: 'No clients with expired protection.',
  transferred: 'No transferred clients.',
};

export default function OwnerArchives({
  division = false,
  clients,
  loading,
  error,
  onRetry,
  onOpen,
  onChanged,
  onBackToActive,
  now,
}: {
  division?: boolean;
  clients: OwnerClientWithBor[] | null;
  loading: boolean;
  error: string;
  onRetry: () => void;
  onOpen: (id: string) => void;
  onChanged: () => void;
  onBackToActive: () => void;
  now: number;
}) {
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState<Sort>('activity');
  const [filter, setFilter] = useState<Filter>('all');
  const [by, setBy] = useState('');
  const [branch, setBranch] = useState('');
  const [page, setPage] = useState(1);
  const [restoringId, setRestoringId] = useState('');

  const archived = useMemo(() => (clients || []).filter(c => ownerArchiveCategory(c) !== null), [clients]);
  const people = useMemo(() => [...new Set(archived.map(c => c.submittedBy).filter(Boolean))].sort((a, b) => a.localeCompare(b)), [archived]);
  const places = useMemo(() => [...new Set(archived.map(c => c.branch).filter(Boolean))].sort((a, b) => a.localeCompare(b)), [archived]);
  const scoped = useMemo(() => archived.filter(c => (!by || c.submittedBy === by) && (!branch || c.branch === branch)), [archived, by, branch]);

  const counts = useMemo(() => {
    const map: Record<Filter, number> = { all: scoped.length, moa: 0, rejected: 0, expired: 0, transferred: 0 };
    for (const c of scoped) {
      const cat = ownerArchiveCategory(c);
      if (cat) map[cat] += 1;
    }
    return map;
  }, [scoped]);

  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    const rows = scoped.filter(c => {
      if (filter !== 'all' && ownerArchiveCategory(c) !== filter) return false;
      if (!q) return true;
      return c.client.toLowerCase().includes(q)
        || c.agentName.toLowerCase().includes(q)
        || (c.rejection?.reason || '').toLowerCase().includes(q);
    });
    if (sort === 'name') rows.sort((a, b) => a.client.localeCompare(b.client));
    else rows.sort((a, b) => (b.ownerArchivedAt || b.lastActivityAt).localeCompare(a.ownerArchivedAt || a.lastActivityAt));
    return rows;
  }, [scoped, search, filter, sort]);

  const pages = Math.max(1, Math.ceil(shown.length / PAGE));
  const current = Math.min(page, pages);
  const slice = shown.slice((current - 1) * PAGE, current * PAGE);

  const canRestore = (c: OwnerClient) => !!c.ownerArchivedAt && c.status !== 'Protection expired' && c.status !== 'Rejected' && c.status !== 'Transferred';

  async function restore(event: React.MouseEvent, c: OwnerClient) {
    event.stopPropagation();
    if (restoringId) return;
    setRestoringId(c.id);
    try {
      await api<{ client: OwnerClient }>('my-clients/' + encodeURIComponent(c.id) + '/unarchive', {});
      toast.success(c.client + ' restored to My Clients.');
      onChanged();
    } catch (e) {
      toast.error((e as Error).message || 'Could not restore this client.');
    } finally {
      setRestoringId('');
    }
  }

  const clear = () => { setSearch(''); setFilter('all'); setBy(''); setBranch(''); setPage(1); };
  const sub = (c: OwnerClient) => [c.division, c.branch].filter(Boolean).join(' · ') || 'Franchising inquiry';
  const statusBadge = (c: OwnerClient) => {
    const cat = ownerArchiveCategory(c);
    if (cat === 'moa') return <span className="ops-badge green"><span className="ops-dot" />MOA completed</span>;
    return <OwnerStatus value={c.status} />;
  };

  return (
    <div className="ops-oc-page ops-oc-dash">
      <div className="ops-heading">
        <div>
          <h1>Archives</h1>
          <p>Completed MOAs, rejected inquiries, expired protections, and transferred clients.</p>
        </div>
        <button type="button" className="ops-btn" onClick={onBackToActive}>Back to My Clients</button>
      </div>

      <section className="ops-card ops-oc-register" aria-busy={loading} aria-label="Archived clients">
        <nav className="ops-oc-filters" aria-label="Archive categories">
          {TABS.map(tab => (
            <button
              key={tab.key}
              type="button"
              className={'dir-filter' + (filter === tab.key ? ' is-active' : '')}
              aria-pressed={filter === tab.key}
              onClick={() => { setFilter(tab.key); setPage(1); }}
            >
              {tab.label} <b>{counts[tab.key]}</b>
            </button>
          ))}
        </nav>

        <div className="ops-oc-toolbar">
          <label className="ops-oc-search">
            <Search size={17} aria-hidden="true" />
            <input
              aria-label="Search archived clients"
              placeholder="Search by client, agent, or rejection reason…"
              value={search}
              onChange={e => { setSearch(e.target.value); setPage(1); }}
            />
          </label>
          <label className="ops-oc-sort">
            <span className="sr-only">Sort archived clients</span>
            <select aria-label="Sort" value={sort} onChange={e => { setSort(e.target.value as Sort); setPage(1); }}>
              <option value="activity">Sort: Most recent</option>
              <option value="name">Client A–Z</option>
            </select>
          </label>
          {division && archived.length > 0 && (
            <>
              <label className="ops-oc-filter">
                <span className="sr-only">Submitted by</span>
                <select aria-label="Submitted by" value={by} onChange={e => { setBy(e.target.value); setPage(1); }}>
                  <option value="">Submitted by: everyone</option>
                  {people.map(p => <option key={p} value={p}>{p}</option>)}
                </select>
              </label>
              <label className="ops-oc-filter">
                <span className="sr-only">Branch</span>
                <select aria-label="Branch" value={branch} onChange={e => { setBranch(e.target.value); setPage(1); }}>
                  <option value="">Branch: all</option>
                  {places.map(p => <option key={p} value={p}>{p}</option>)}
                </select>
              </label>
            </>
          )}
        </div>

        {error && <p className="ops-message amber" role="alert">We couldn’t load your archives. Check your connection and try again. <button className="ops-btn" onClick={onRetry}>Try again</button></p>}

        {loading && !clients ? (
          <div className="ops-oc-skeletons" aria-busy="true"><span className="sr-only" role="status">Loading archives…</span>{[0, 1, 2].map(i => <div key={i} className="ops-skeleton" />)}</div>
        ) : !archived.length ? (
          <div className="ops-oc-empty">
            <Archive size={28} aria-hidden="true" />
            <h3>No archived clients yet</h3>
            <p>{EMPTY_TAB.all}</p>
          </div>
        ) : !shown.length ? (
          <div className="ops-oc-empty">
            <Search size={28} aria-hidden="true" />
            <h3>No archived clients in this view</h3>
            <p>{search || by || branch ? 'Try a different search or clear your filters.' : EMPTY_TAB[filter]}</p>
            {(search || by || branch || filter !== 'all') && <button type="button" className="ops-btn" onClick={clear}>Clear filters</button>}
          </div>
        ) : (
          <div className={error ? 'ops-oc-dim' : ''}>
            <div className="ops-table-scroll ops-oc-table-wrap">
              <table className="ops-table ops-inquiry-table ops-oc-inq-table">
                <thead>
                  <tr>
                    <th>Inquiry</th>
                    <th>Agent</th>
                    {division && <><th>Submitted by</th><th>Branch</th></>}
                    <th>Category</th>
                    <th>Updated</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {slice.map(c => (
                    <tr
                      key={c.id}
                      tabIndex={0}
                      role="link"
                      aria-label={'Open ' + c.client}
                      onClick={() => onOpen(c.id)}
                      onKeyDown={e => { if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); onOpen(c.id); } }}
                    >
                      <td data-label="Account">
                        <b className="ops-account">{c.client}</b>
                        <small>{sub(c)}</small>
                        {c.ownerArchivedAt && c.moa.status === 'released' && (
                          <small>MOA released {c.moa.releasedAt ? manilaDate(c.moa.releasedAt) : ''} · Archived {manilaDate(c.ownerArchivedAt)}</small>
                        )}
                      </td>
                      <td data-label="Agent">{c.agentName || '—'}</td>
                      {division && (
                        <>
                          <td data-label="Submitted by">{c.mine ? 'You' : c.submittedBy || '—'}</td>
                          <td data-label="Branch">{c.branch || '—'}</td>
                        </>
                      )}
                      <td data-label="Category">
                        <div className="ops-oc-status-badges">{statusBadge(c)}</div>
                        {c.rejection?.reason && <small className="ops-oc-oneline" title={c.rejection.reason}>Reason: {c.rejection.reason}</small>}
                      </td>
                      <td data-label="Updated" title={manilaTime(c.ownerArchivedAt || c.lastActivityAt)}>{ageLabel(c.ownerArchivedAt || c.lastActivityAt, now)}</td>
                      <td data-label="Action" className="ops-oc-arch-act">
                        {canRestore(c) && (
                          <button
                            type="button"
                            className="ops-btn"
                            disabled={restoringId === c.id}
                            onClick={e => void restore(e, c)}
                          >
                            <ArchiveRestore size={14} aria-hidden="true" />
                            {restoringId === c.id ? 'Restoring…' : 'Restore'}
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <ul className="ops-oc-cards">
              {slice.map(c => (
                <li key={c.id}>
                  <a className="ops-client-card" href={'#my-clients/' + c.id} onClick={e => { e.preventDefault(); onOpen(c.id); }}>
                    <span className="ops-client-card-head"><b>{c.client}</b>{statusBadge(c)}</span>
                    {c.rejection?.reason && <small className="ops-oc-oneline" title={c.rejection.reason}>Reason: {c.rejection.reason}</small>}
                    {c.ownerArchivedAt && c.moa.status === 'released' && <small>Archived {manilaDate(c.ownerArchivedAt)}</small>}
                    <small className="ops-oc-agent">Agent: {c.agentName || '—'}</small>
                    {division && <small className="ops-oc-by">{c.mine ? 'You' : c.submittedBy || '—'} · {c.branch || 'No branch'}</small>}
                    <small>Updated {ageLabel(c.ownerArchivedAt || c.lastActivityAt, now)}</small>
                  </a>
                </li>
              ))}
            </ul>
          </div>
        )}

        {archived.length > 0 && (
          <footer className="dir-bottom ops-oc-bottom">
            <span>{shown.length ? ((current - 1) * PAGE + 1) + '–' + Math.min(current * PAGE, shown.length) : '0'} of {shown.length} archived</span>
            <div>
              <button type="button" className="ops-btn" disabled={current <= 1} onClick={() => setPage(current - 1)}><ChevronLeft size={16} />Previous</button>
              <span>Page {current} of {pages}</span>
              <button type="button" className="ops-btn" disabled={current >= pages} onClick={() => setPage(current + 1)}>Next<ChevronRight size={16} /></button>
            </div>
          </footer>
        )}
      </section>
    </div>
  );
}
