'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Building2, ChevronRight, Lightbulb, Link2, Plus, RefreshCw, Save, Search, Trash2, TriangleAlert, Undo2, Users, X, Check } from 'lucide-react';
import { toast } from 'sonner';
import { api, Modal } from './operations-common';
import { TagInput } from './operations-divisions';
import { ReasonDialog } from './operations-reason-dialog';
import { SkeletonCards, SkeletonSplit } from './operations-skeleton';
import { MIN_ORGANIZATION_NAME, organizationKey } from '@/lib/operations/organizations';
import type { Organization, OrganizationList, OrganizationMember, OrganizationSector } from '@/lib/operations/organizations';
import './operations-divisions.css';
import './operations-organizations.css';

// Organizations (DOST, DepEd, big company groups) and the names each one goes by. An account name that contains one of them as whole words
// joins the organization: related units are held for a supervisor, and a name that is only the organization needs its unit before a proposal.
// Changes are staged here and only take effect when saved; unlinking a hand-made link has its own endpoint and a reason.

type Suggestion = { key: string; count: number; examples: string[] };
type Suggestions = { state: 'idle' | 'loading' | 'ready' | 'error'; groups: Suggestion[]; message: string };
type Kind = 'members' | 'excludes';
const SECTORS: OrganizationSector[] = ['Government', 'DepEd', 'Private'];
const clean = (value: string) => value.replace(/\s+/g, ' ').trim();
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const nameKeys = (org: Pick<Organization, 'name' | 'names'>) => [...new Set([org.name, ...org.names].map(organizationKey).filter(key => key.length >= MIN_ORGANIZATION_NAME))];
const slug = (value: string) => organizationKey(value).replace(/\s+/g, '-').replace(/[^a-z0-9-]/g, '').slice(0, 40) || 'organization';
const manila = (value: string) => new Date(value).toLocaleString('en-US', { timeZone: 'Asia/Manila', month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
const plural = (n: number, one: string, many = one + 's') => n + ' ' + (n === 1 ? one : many);
/** The leading words of the first example that spell the group key, so "dost" shows as "DOST". */
function suggestionLabel(group: Suggestion) {
  const count = group.key.split(' ').length;
  for (const example of group.examples) { const lead = clean(example).split(' ').slice(0, count).join(' '); if (organizationKey(lead) === group.key) return lead; }
  return group.key;
}

export default function OrganizationsPage({ canEdit }: { canEdit: boolean }) {
  const [saved, setSaved] = useState<OrganizationList | null>(null), [draft, setDraft] = useState<Organization[] | null>(null);
  const [selected, setSelected] = useState(''), [query, setQuery] = useState(''), [adding, setAdding] = useState(false), [newName, setNewName] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(''), [error, setError] = useState(''), [conflict, setConflict] = useState(false), [busy, setBusy] = useState(false), [loadError, setLoadError] = useState('');
  const [status, setStatus] = useState(''), [hintFor, setHintFor] = useState('');
  const [unlink, setUnlink] = useState<{ org: Organization; member: OrganizationMember; kind: Kind } | null>(null);
  const [suggestions, setSuggestions] = useState<Suggestions>({ state: 'idle', groups: [], message: '' }), [dismissed, setDismissed] = useState<string[]>([]);
  const newInput = useRef<HTMLInputElement>(null), sectorSelect = useRef<HTMLSelectElement>(null), membersHeading = useRef<HTMLHeadingElement>(null), excludesHeading = useRef<HTMLHeadingElement>(null);
  const focusSector = useRef(false);

  const apply = (list: OrganizationList) => { setLoadError(''); setSaved(list); setDraft(structuredClone(list.organizations)); setSelected(current => list.organizations.some(o => o.id === current) ? current : list.organizations[0]?.id || ''); };
  const failed = (e: unknown) => setLoadError((e as Error).message);
  const load = () => { setLoadError(''); return api<OrganizationList>('organizations').then(list => { apply(list); setError(''); setConflict(false); }, failed); };
  useEffect(() => { api<OrganizationList>('organizations').then(apply, failed); }, []);
  useEffect(() => { if (adding) newInput.current?.focus(); }, [adding]);
  useEffect(() => { if (focusSector.current && sectorSelect.current) { sectorSelect.current.focus(); focusSector.current = false; } });

  const savedById = useMemo(() => new Map((saved?.organizations ?? []).map(o => [o.id, JSON.stringify(o)])), [saved]);
  const changes = useMemo(() => {
    if (!draft) return 0;
    const ids = new Set(draft.map(o => o.id));
    return draft.filter(o => savedById.get(o.id) !== JSON.stringify(o)).length + [...savedById.keys()].filter(id => !ids.has(id)).length;
  }, [draft, savedById]);
  const dirty = changes > 0;
  const update = (id: string, fn: (org: Organization) => void) => setDraft(previous => previous && previous.map(org => { if (org.id !== id) return org; const next = structuredClone(org); fn(next); return next; }));

  const loadSuggestions = () => {
    setSuggestions({ state: 'loading', groups: [], message: '' });
    api<{ groups: Suggestion[] }>('organization-suggestions').then(
      result => setSuggestions({ state: 'ready', groups: result.groups, message: '' }),
      () => setSuggestions({ state: 'error', groups: [], message: 'We couldn’t work out suggestions.' }));
  };
  const openSuggestions = () => { setSelected('suggestions'); setQuery(''); if (suggestions.state === 'idle' || suggestions.state === 'error') loadSuggestions(); };

  /** Checks the whole draft the way the server does, so most mistakes never leave the page. */
  function problem(list: Organization[]): string {
    const owner = new Map<string, string>();
    for (const org of list) {
      const name = clean(org.name);
      if (!name) return 'Give the organization a name.';
      if (list.some(other => other !== org && same(clean(other.name), name))) return 'There is already an organization called "' + name + '".';
      for (const value of [name, ...org.names]) {
        const key = organizationKey(value);
        if (key.length < MIN_ORGANIZATION_NAME) return '“' + clean(value) + '” is too short. Names need at least ' + MIN_ORGANIZATION_NAME + ' letters.';
        const other = owner.get(key);
        if (other && other !== org.id) return '“' + clean(value) + '” is already used by another organization (' + (list.find(o => o.id === other)?.name || other) + ').';
        owner.set(key, org.id);
      }
    }
    return '';
  }
  const save = async () => {
    if (!draft || !saved) return;
    const tidy = draft.map(org => ({ ...org, name: clean(org.name), names: [...new Set(org.names.map(clean).filter(Boolean))].filter(n => !same(n, org.name)) }));
    const message = problem(tidy);
    if (message) { setError(message); setConflict(false); return; }
    setBusy(true); setError(''); setConflict(false);
    try {
      const list = await api<OrganizationList>('organizations', { organizations: tidy, ...(saved.updatedAt ? { updatedAt: saved.updatedAt } : {}) });
      apply(list); setHintFor('');
      toast.success('Organizations saved. Every inquiry is being checked against the new list.'); setStatus('Organizations saved.');
    } catch (e) {
      if ((e as { status?: number }).status === 409) { setConflict(true); setError('Someone else saved this list. Reload to see their changes.'); } else setError((e as Error).message);
    } finally { setBusy(false); }
  };
  const addOrganization = (name: string, from?: Suggestion) => {
    if (!draft) return;
    const value = clean(name);
    if (!value) { setError('Give the organization a name.'); return; }
    if (draft.some(o => same(o.name, value))) { setError('There is already an organization called "' + value + '".'); return; }
    const taken = new Set(draft.map(o => o.id)); let id = 'org-' + slug(value), n = 2; while (taken.has(id)) id = 'org-' + slug(value) + '-' + n++;
    setDraft([...draft, { id, name: value, sector: 'Private', names: [], members: [], excludes: [] }]);
    setSelected(id); setError(''); setConflict(false); setQuery('');
    if (from) { setDismissed(previous => [...previous, from.key]); setHintFor(id); focusSector.current = true; setStatus(value + ' added to your draft.'); } else { setNewName(''); setAdding(false); focusSector.current = true; }
  };
  const removeOrganization = (id: string) => {
    if (!draft) return;
    const at = draft.findIndex(o => o.id === id), rest = draft.filter(o => o.id !== id);
    setDraft(rest); setSelected(rest[Math.min(at, rest.length - 1)]?.id || ''); setConfirmDelete('');
  };

  if (loadError) return <><Heading /><p className="ops-message amber" role="alert">{loadError} <button className="ops-btn" onClick={() => void load()}><RefreshCw size={14} />Try again</button></p></>;
  if (!draft || !saved) return <><Heading /><SkeletonSplit label="Loading organizations…" heading={false} /></>;

  const sorted = [...draft].sort((a, b) => clean(a.name).localeCompare(clean(b.name)));
  const showSuggestions = canEdit && selected === 'suggestions';
  const org = showSuggestions ? undefined : draft.find(o => o.id === selected) ?? sorted[0];
  const isNew = !!org && !savedById.has(org.id);
  const q = clean(query).toLowerCase();
  const hits = q ? sorted.flatMap(o => {
    const found = [o.name, ...o.names, ...o.members.map(m => m.name), ...o.excludes.map(m => m.name)].find(v => v.toLowerCase().includes(q));
    return found ? [{ o, found }] : [];
  }) : [];
  const totalNames = new Set(draft.flatMap(nameKeys)).size, totalLinked = draft.reduce((n, o) => n + o.members.length, 0);
  const pending = suggestions.groups.filter(g => !dismissed.includes(g.key));
  const metaOf = (o: Organization) => [o.sector, plural(nameKeys(o).length, 'name'), o.members.length ? o.members.length + ' linked' : ''].filter(Boolean).join(' · ');

  return <div className="ops-div-page ops-org-page">
    <Heading updated={saved.updatedAt} canEdit={canEdit} />
    <div className="ops-div-stats" aria-label="Summary">
      <div><Building2 size={18} aria-hidden="true" /><b>{draft.length}</b><span>organizations</span></div>
      <div><Users size={18} aria-hidden="true" /><b>{totalNames}</b><span>names covered</span></div>
      <div><Link2 size={18} aria-hidden="true" /><b>{totalLinked}</b><span>linked companies</span></div>
      {canEdit && <div className="ops-div-stat-warn"><Lightbulb size={18} aria-hidden="true" /><b>{suggestions.state === 'ready' ? pending.length : '–'}</b><span>suggested groups</span></div>}
    </div>
    <p className="sr-only" role="status">{status}</p>
    {error && <p className="ops-message amber" role="alert"><TriangleAlert size={16} aria-hidden="true" /> {error}{conflict && <> <button className="ops-btn" onClick={() => void load()}><RefreshCw size={14} />Reload</button></>}</p>}
    {!canEdit && <p className="ops-div-help">Only approving supervisors and the Head can change this list.</p>}

    {draft.length === 0 && !showSuggestions ? <div className="ops-card ops-div-empty"><Building2 size={22} aria-hidden="true" /><p>No organizations yet.</p>{canEdit ? <button className="ops-btn primary" onClick={() => { setAdding(true); }}><Plus size={15} />Add the first organization</button> : <p>Ask an approving supervisor to add them.</p>}
      {adding && <form className="ops-div-add" onSubmit={e => { e.preventDefault(); addOrganization(newName); }}><input ref={newInput} aria-label="New organization name" placeholder="e.g. Department of Health" value={newName} maxLength={60} onChange={e => setNewName(e.target.value)} /><button className="ops-btn primary" type="submit"><Check size={15} />Add</button></form>}
    </div> : <div className="ops-div-layout">
      <aside className="ops-card ops-div-rail" aria-label="Organizations">
        <label className="ops-div-search"><Search size={15} aria-hidden="true" /><input type="search" aria-label="Find an organization or name" placeholder="Find an organization or name" value={query} onChange={e => setQuery(e.target.value)} /></label>
        {canEdit && !q && <button className={'ops-div-item ops-org-suggested' + (showSuggestions ? ' active' : '')} aria-current={showSuggestions ? 'true' : undefined} onClick={openSuggestions}>
          <span className="ops-div-item-name"><Lightbulb size={15} aria-hidden="true" />Suggested from your clients</span>
          <span className="ops-div-item-meta">Groups of similar names</span>
          {suggestions.state === 'ready' && <span className="ops-div-item-count" title="Suggested groups">{pending.length}</span>}
        </button>}
        {q ? <ul className="ops-div-hits" aria-label="Matching organizations">
          {hits.length ? hits.map(({ o, found }) => <li key={o.id}><button onClick={() => { setSelected(o.id); setQuery(''); }}><span>{o.name}</span><small>matched: {found}</small><ChevronRight size={14} aria-hidden="true" /></button></li>)
            : <li className="ops-div-none">No organization or name matches “{query}”.</li>}
        </ul> : <nav className="ops-div-list" aria-label="Organization list">
          {sorted.map(o => <button key={o.id} className={'ops-div-item' + (!showSuggestions && o.id === org?.id ? ' active' : '')} aria-current={!showSuggestions && o.id === org?.id ? 'true' : undefined} onClick={() => setSelected(o.id)}>
            <span className="ops-div-item-name">{clean(o.name) || 'Unnamed'}{!savedById.has(o.id) && <em>New</em>}</span>
            <span className="ops-div-item-meta">{metaOf(o)}</span>
            {o.members.length > 0 && <span className="ops-div-item-count" title="Linked companies">{o.members.length}</span>}
          </button>)}
        </nav>}
        {canEdit && (adding ? <form className="ops-div-add" onSubmit={e => { e.preventDefault(); addOrganization(newName); }}>
          <input ref={newInput} aria-label="New organization name" placeholder="e.g. Department of Health" value={newName} maxLength={60} onChange={e => setNewName(e.target.value)} />
          <button className="ops-btn primary" type="submit"><Check size={15} />Add</button>
          <button className="ops-btn" type="button" aria-label="Cancel" onClick={() => { setAdding(false); setNewName(''); }}><X size={15} /></button>
        </form> : <button className="ops-btn ops-div-add-btn" onClick={() => { setAdding(true); setNewName(''); }}><Plus size={15} />Add organization</button>)}
      </aside>

      {/* Phones: the rail becomes a picker */}
      <label className="ops-div-picker"><span>Organization</span><select value={showSuggestions ? 'suggestions' : org?.id} onChange={e => { if (e.target.value === 'suggestions') openSuggestions(); else setSelected(e.target.value); }}>
        {sorted.map(o => <option key={o.id} value={o.id}>{clean(o.name) || 'Unnamed'} · {plural(nameKeys(o).length, 'name')}</option>)}{canEdit && <option value="suggestions">Suggested from your clients</option>}</select></label>

      {showSuggestions ? <section className="ops-card ops-div-detail" aria-label="Suggested from your clients">
        <div className="ops-div-head"><div><p className="ops-div-eyebrow">Suggestions</p><h2>Suggested from your clients</h2>
          <p className="ops-div-help ops-org-suggest-intro">Groups of three or more company names that start the same way and are not on the list yet. Add the ones that belong together.</p></div></div>
        <div className="ops-div-section">
          {suggestions.state === 'loading' || suggestions.state === 'idle' ? <SkeletonCards label="Loading suggestions…" count={3} height={92} />
            : suggestions.state === 'error' ? <p className="ops-message amber" role="alert">{suggestions.message} <button className="ops-btn" onClick={loadSuggestions}><RefreshCw size={14} />Try again</button></p>
            : pending.length === 0 ? <div className="ops-div-empty"><Lightbulb size={22} aria-hidden="true" /><p>No suggestions right now.</p><small>Groups of three or more similar names that are not on the list show up here.</small></div>
            : <ul className="ops-org-suggestions">{pending.map(group => { const label = suggestionLabel(group); return <li key={group.key} className="ops-org-suggestion">
              <div><b>{label}</b><span>{group.count} company names</span>
                <div className="ops-div-chips">{group.examples.slice(0, 5).map(example => <span key={example}>{example}</span>)}{group.count > Math.min(5, group.examples.length) && <span>+{group.count - Math.min(5, group.examples.length)} more</span>}</div></div>
              <button className="ops-btn primary" onClick={() => addOrganization(label, group)}><Plus size={15} />Add as organization</button>
            </li>; })}</ul>}
        </div>
      </section> : org && <section className="ops-card ops-div-detail" aria-label={clean(org.name) || 'New organization'}>
        <div className="ops-div-head">
          <div>
            <p className="ops-div-eyebrow">{isNew ? 'New organization · not saved yet' : 'Organization'}</p>
            {isNew && canEdit ? <input className="ops-div-title-input" aria-label="Organization name" value={org.name} maxLength={60} onChange={e => update(org.id, o => { o.name = e.target.value; })} /> : <h2>{org.name}</h2>}
            <div className="ops-div-chips">
              <span><Building2 size={13} aria-hidden="true" />{org.sector}</span>
              <span><Users size={13} aria-hidden="true" />{plural(nameKeys(org).length, 'name')}</span>
              <span><Link2 size={13} aria-hidden="true" />{org.members.length} linked</span>
            </div>
          </div>
          {canEdit && <div className="ops-div-head-actions"><button className="ops-btn danger" onClick={() => setConfirmDelete(org.id)}><Trash2 size={15} />Delete organization</button></div>}
        </div>
        {hintFor === org.id && <p className="ops-org-hint" role="note"><Lightbulb size={15} aria-hidden="true" />Check the sector and add the other names, then save.</p>}

        <div className="ops-div-section">
          <div className="ops-div-section-head"><h3>Sector</h3></div>
          <p className="ops-div-help">Decides which programs can be offered. Government and DepEd accounts get the government-only programs.</p>
          {canEdit ? <select ref={sectorSelect} className="ops-org-sector" aria-label="Sector" value={org.sector} onChange={e => update(org.id, o => { o.sector = e.target.value as OrganizationSector; })}>{SECTORS.map(s => <option key={s} value={s}>{s}</option>)}</select> : <p className="ops-org-value">{org.sector}</p>}
        </div>

        <div className="ops-div-section">
          <div className="ops-div-section-head"><h3>Names it goes by</h3></div>
          <p className="ops-div-help">Any account name that contains one of these names as whole words joins this organization. Include the full name and the short name, for example DOST and Department of Science and Technology. Each name needs at least {MIN_ORGANIZATION_NAME} letters, so write Department of Agriculture, not DA.</p>
          <TagInput noun="name" readOnly={!canEdit} label={'Names ' + org.name + ' goes by'} values={org.names.filter(n => !same(n, org.name))} placeholder="Type a name, press Enter" onChange={next => update(org.id, o => { o.names = next; })} />
          {clean(org.name) && <p className="ops-div-help ops-org-always">“{clean(org.name)}” always counts as one of the names.</p>}
        </div>

        {(['members', 'excludes'] as const).map(kind => <div className="ops-div-section" key={kind}>
          <div className="ops-div-section-head"><h3 ref={kind === 'members' ? membersHeading : excludesHeading} tabIndex={-1}>{kind === 'members' ? 'Linked companies' : 'Not part of this organization'}</h3></div>
          <p className="ops-div-help">{kind === 'members' ? 'Companies a supervisor linked by hand because their name does not contain any name above.' : 'Companies a supervisor marked as not belonging here, so they are never grouped or blocked because of a shared name.'}</p>
          {org[kind].length === 0 ? <div className="ops-div-empty"><p>{kind === 'members' ? 'No companies linked by hand.' : 'None.'}</p></div>
            : <ul className="ops-org-members">{org[kind].map(member => <li key={member.key}><span className="ops-org-member-name">{member.name}</span>
              {canEdit && !isNew && <button className="ops-btn" aria-disabled={dirty} title={dirty ? 'Save or discard your changes first.' : undefined} aria-label={(kind === 'members' ? 'Unlink ' : 'Remove ') + member.name + (kind === 'members' ? ' from ' : ' from Not part of ') + org.name} onClick={() => { if (!dirty) setUnlink({ org, member, kind }); }}>{kind === 'members' ? 'Unlink' : 'Remove'}</button>}</li>)}</ul>}
          {canEdit && dirty && org[kind].length > 0 && <p className="ops-div-help ops-org-dirty">Save or discard your changes first.</p>}
        </div>)}
      </section>}
    </div>}

    {canEdit && dirty && <div className="ops-div-savebar" role="region" aria-label="Unsaved changes">
      <span><b>{changes}</b> {changes === 1 ? 'organization' : 'organizations'} changed · not saved yet</span>
      <button className="ops-btn" disabled={busy} onClick={() => { setDraft(structuredClone(saved.organizations)); setError(''); setConflict(false); setHintFor(''); setSelected(s => s === 'suggestions' || saved.organizations.some(o => o.id === s) ? s : saved.organizations[0]?.id || ''); }}><Undo2 size={15} />Discard</button>
      <button className="ops-btn primary" disabled={busy} onClick={() => void save()}><Save size={15} />{busy ? 'Saving…' : 'Save changes'}</button>
    </div>}

    {confirmDelete && (() => { const target = draft.find(o => o.id === confirmDelete); if (!target) return null; return <Modal title={'Delete ' + target.name + '?'} onClose={() => setConfirmDelete('')}>
      <div className="ops-pad">
        <p>Inquiries that matched it are no longer grouped.{target.members.length ? ' Its ' + plural(target.members.length, 'linked company', 'linked companies') + ' are unlinked with it.' : ''}</p>
        <p className="ops-muted">Nothing changes until you save.</p>
        <div className="ops-actions"><button className="ops-btn" onClick={() => setConfirmDelete('')}>Cancel</button><button className="ops-btn danger" onClick={() => removeOrganization(target.id)}><Trash2 size={15} />Delete organization</button></div>
      </div>
    </Modal>; })()}

    {unlink && <ReasonDialog title={unlink.kind === 'members' ? 'Unlink ' + unlink.member.name + '?' : 'Remove ' + unlink.member.name + ' from Not part of ' + unlink.org.name + '?'}
      confirmLabel={unlink.kind === 'members' ? 'Unlink company' : 'Remove'} busyLabel={unlink.kind === 'members' ? 'Unlinking…' : 'Removing…'} danger onClose={() => setUnlink(null)}
      onConfirm={async note => {
        const list = await api<OrganizationList>('organization-unlink', { organizationId: unlink.org.id, member: unlink.member.key, note, list: unlink.kind });
        apply(list); setUnlink(null);
        toast.success(unlink.kind === 'members' ? unlink.member.name + ' unlinked from ' + unlink.org.name + '.' : unlink.member.name + ' removed from Not part of ' + unlink.org.name + '.');
        setStatus(unlink.member.name + (unlink.kind === 'members' ? ' unlinked.' : ' removed.'));
        // The row is gone, so focus moves to the list heading instead of falling back to the page.
        setTimeout(() => (unlink.kind === 'members' ? membersHeading : excludesHeading).current?.focus(), 0);
      }}>
      <p>{unlink.kind === 'members' ? unlink.member.name + ' will no longer be treated as part of ' + unlink.org.name + '. Inquiries from it are checked again against the list.' : 'It can be grouped with ' + unlink.org.name + ' again if its name matches.'}</p>
    </ReasonDialog>}
  </div>;
}

function Heading({ updated, canEdit = true }: { updated?: string; canEdit?: boolean }) {
  return <div className="ops-heading"><div><h1>Organizations</h1><p>Big organizations such as DOST or DepEd, and the names each one goes by. When an account name matches, the inquiry is checked against other inquiries from the same organization. A name that is only the organization, with no unit or office, needs the unit before a proposal can be prepared.{updated ? ' Last saved ' + manila(updated) + '.' : ''}{canEdit ? '' : ' You can look at this list. Approving supervisors and the Head change it.'}</p></div></div>;
}
