'use client';
import { useCallback, useId, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRightLeft,
  Building2,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  FileCheck2,
  FileText,
  Info,
  Plus,
  Search,
  Upload,
} from 'lucide-react';
import { toast } from 'sonner';
import { api } from './operations-common';
import { manilaDate, OwnerStatus } from './operations-owner-chip';
import { BorUploadModal } from './operations-owner-bor';
import type { OwnerClientWithBor } from './operations-owner-bor';
import './operations-lists.css';

const MAX_BYTES = 7 * 1024 * 1024;
const REF_MIN = 3;
const REF_MAX = 300;
const NOTE_MAX = 1000;
const HISTORY_PAGE = 15;
const mb = (n: number) => (n / 1024 / 1024).toFixed(1);

type QuickBorResponse =
  | { matched: true; client: OwnerClientWithBor }
  | { matched: false; message: string };

type Outcome =
  | { kind: 'sent'; client: OwnerClientWithBor }
  | { kind: 'no-match'; company: string; sector: string; agentName: string; branch: string; message: string };

type Props = {
  clients: OwnerClientWithBor[];
  division?: string;
  branch?: string;
  branches?: string[];
  onDone: () => void;
  onOpenClient: (id: string) => void;
  onStartInquiry: (prefill?: Record<string, string>) => void;
};

export default function BorTransferPage({
  clients,
  division,
  branch,
  branches,
  onDone,
  onOpenClient,
  onStartInquiry,
}: Props) {
  const needsBor = useMemo(() => clients.filter(c => c.canUploadBor), [clients]);
  const pendingBor = useMemo(() => clients.filter(c => c.bor?.status === 'pending'), [clients]);
  const decidedBor = useMemo(
    () => clients.filter(c => c.bor && c.bor.status !== 'pending' && !c.canUploadBor),
    [clients],
  );
  const activeCount = needsBor.length + pendingBor.length;

  const [mode, setMode] = useState<'list' | 'new'>('list');
  const [listTab, setListTab] = useState<'active' | 'history'>(() => (activeCount > 0 || decidedBor.length === 0 ? 'active' : 'history'));
  const [uploadTarget, setUploadTarget] = useState<OwnerClientWithBor | null>(null);

  // History search, filter, pagination (keeps long-term BOR data tidy)
  const [histSearch, setHistSearch] = useState('');
  const [histFilter, setHistFilter] = useState<'all' | 'approved' | 'rejected'>('all');
  const [histPage, setHistPage] = useState(1);

  // New BOR transfer state (Path A: pick held inquiry | Path B: 4-field quick BOR lookup)
  const [newPath, setNewPath] = useState<'held' | 'quick'>(() => (needsBor.length > 0 ? 'held' : 'quick'));
  const [pickedId, setPickedId] = useState<string>(() => needsBor[0]?.id || '');

  // Path B fields (compact 4-field lookup — never requires re-entering the 16-field inquiry form)
  const [company, setCompany] = useState('');
  const [sector, setSector] = useState<'Private' | 'DepEd' | 'Government'>('Private');
  const [agentName, setAgentName] = useState('');
  const [pickedBranch, setPickedBranch] = useState(branch || '');

  // Shared BOR attachment + reference + note
  const [file, setFile] = useState<File | null>(null);
  const [fileError, setFileError] = useState('');
  const [reference, setReference] = useState('');
  const [note, setNote] = useState('');
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [outcome, setOutcome] = useState<Outcome | null>(null);

  const refHintId = useId();
  const noteHintId = useId();
  const fileBtnRef = useRef<HTMLLabelElement>(null);

  const contextLabel = [division, branch].filter(Boolean).join(' · ');
  const activeHeldId = pickedId && needsBor.some(c => c.id === pickedId) ? pickedId : (needsBor[0]?.id || '');
  const activePath: 'held' | 'quick' = needsBor.length > 0 ? newPath : 'quick';

  // Filtered & paginated BOR history
  const filteredHistory = useMemo(() => {
    const q = histSearch.trim().toLowerCase();
    return decidedBor.filter(c => {
      if (histFilter !== 'all' && c.bor?.status !== histFilter) return false;
      if (!q) return true;
      return c.client.toLowerCase().includes(q)
        || (c.bor?.reference || '').toLowerCase().includes(q)
        || c.agentName.toLowerCase().includes(q)
        || (c.bor?.reason || '').toLowerCase().includes(q);
    });
  }, [decidedBor, histSearch, histFilter]);

  const histPages = Math.max(1, Math.ceil(filteredHistory.length / HISTORY_PAGE));
  const histCurrent = Math.min(histPage, histPages);
  const histSlice = filteredHistory.slice((histCurrent - 1) * HISTORY_PAGE, histCurrent * HISTORY_PAGE);

  const resetForm = useCallback(() => {
    setCompany('');
    setSector('Private');
    setAgentName('');
    setPickedBranch(branch || '');
    setFile(null);
    setFileError('');
    setReference('');
    setNote('');
    setTried(false);
    setError('');
    setOutcome(null);
  }, [branch]);

  const openNew = () => {
    resetForm();
    setNewPath(needsBor.length > 0 ? 'held' : 'quick');
    setPickedId(needsBor[0]?.id || '');
    setMode('new');
  };

  const pickFile = (picked: File | null) => {
    setFileError('');
    if (!picked) { setFile(null); return; }
    const okType = picked.type === 'application/pdf' || picked.type === 'image/png' || picked.type === 'image/jpeg' || (!picked.type && /\.(pdf|png|jpe?g)$/i.test(picked.name));
    if (!okType) { setFile(null); setFileError('Please choose a PDF, PNG or JPEG file.'); return; }
    if (picked.size === 0) { setFile(null); setFileError('This file is empty. Please choose another file.'); return; }
    if (picked.size > MAX_BYTES) { setFile(null); setFileError('This file is ' + mb(picked.size) + ' MB. The limit is 7 MB.'); return; }
    setFile(picked);
  };

  const refOk = reference.trim().length >= REF_MIN && reference.length <= REF_MAX;
  const noteOk = note.length <= NOTE_MAX;
  const effectiveBranch = branch || pickedBranch.trim();
  const branchRequired = !branch && !!branches?.length;
  const companyOk = company.trim().length >= 2 && !/^n\/a$/i.test(company.trim());
  const agentOk = agentName.trim().length >= 2 && !/^n\/a$/i.test(agentName.trim());
  const branchOk = !branchRequired || !!effectiveBranch;

  async function submitBor(event: React.FormEvent) {
    event.preventDefault();
    setTried(true);
    setError('');
    if (!file) {
      setFileError('Attach the signed BOR letter (PDF, PNG or JPEG) before submitting.');
      fileBtnRef.current?.focus();
      return;
    }
    if (!refOk || !noteOk) return;
    if (activePath === 'held' && !activeHeldId) return;
    if (activePath === 'quick' && (!companyOk || !agentOk || !branchOk)) return;

    setBusy(true);
    try {
      const form = new FormData();
      form.set('file', file);
      form.set('reference', reference.trim());
      if (note.trim()) form.set('note', note.trim());

      if (activePath === 'held') {
        const res = await api<{ client: OwnerClientWithBor }>('my-clients/' + encodeURIComponent(activeHeldId) + '/bor', form);
        toast.success('BOR sent to Franchising.');
        setOutcome({ kind: 'sent', client: res.client });
        onDone();
      } else {
        form.set('company', company.trim());
        form.set('sector', sector);
        form.set('agentName', agentName.trim());
        if (effectiveBranch) form.set('branch', effectiveBranch);
        const res = await api<QuickBorResponse>('my-clients/bor-quick', form);
        if (res.matched) {
          toast.success('BOR sent to Franchising.');
          setOutcome({ kind: 'sent', client: res.client });
          onDone();
        } else {
          setOutcome({
            kind: 'no-match',
            company: company.trim(),
            sector,
            agentName: agentName.trim(),
            branch: effectiveBranch,
            message: res.message,
          });
        }
      }
    } catch (e) {
      setError((e as Error).message || 'Could not send the BOR transfer. Please try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="ops-oc-page ops-oc-bor-page">
      <header className="ops-oc-heading ops-oc-submit-head">
        <div>
          <h1>BOR transfer</h1>
          <p>Transfer a client held by another agent with a signed Broker of Record (BOR) letter.</p>
        </div>
        <div className="ops-oc-submit-ctx">
          {contextLabel && <span className="ops-oc-ctx-pill"><Building2 size={13} aria-hidden="true" />{contextLabel}</span>}
          {mode === 'list' ? (
            <button type="button" className="ops-btn primary" onClick={openNew}>
              <Plus size={16} aria-hidden="true" />New BOR transfer
            </button>
          ) : (
            <button type="button" className="ops-btn" onClick={() => setMode('list')}>
              <ArrowLeft size={15} aria-hidden="true" />Back to BOR transfers
            </button>
          )}
        </div>
      </header>

      {mode === 'list' && (
        <section className="ops-card ops-oc-register" aria-label="BOR transfers">
          <nav className="ops-oc-filters" aria-label="BOR transfer views">
            <button
              type="button"
              className={'dir-filter' + (listTab === 'active' ? ' is-active' : '')}
              aria-pressed={listTab === 'active'}
              onClick={() => setListTab('active')}
            >
              Active <b>{activeCount}</b>
            </button>
            <button
              type="button"
              className={'dir-filter' + (listTab === 'history' ? ' is-active' : '')}
              aria-pressed={listTab === 'history'}
              onClick={() => setListTab('history')}
            >
              History <b>{decidedBor.length}</b>
            </button>
          </nav>

          {listTab === 'active' && (
            <div className="ops-bor-tab-body">
              {activeCount === 0 ? (
                <div className="ops-oc-empty">
                  <ArrowRightLeft size={28} aria-hidden="true" />
                  <h3>No active BOR transfers</h3>
                  <p>When a client held by another agent signs a BOR letter for you, start a transfer here without re-filling a full inquiry form.</p>
                  <div className="ops-actions">
                    <button type="button" className="ops-btn primary" onClick={openNew}>
                      <Plus size={16} aria-hidden="true" />New BOR transfer
                    </button>
                    {decidedBor.length > 0 && (
                      <button type="button" className="ops-btn" onClick={() => setListTab('history')}>
                        View History ({decidedBor.length})
                      </button>
                    )}
                  </div>
                </div>
              ) : (
                <>
                  {needsBor.length > 0 && (
                    <div className="ops-bor-group">
                      <div className="ops-bor-group-head">
                        <h2>Needs BOR letter <span className="ops-count">{needsBor.length}</span></h2>
                        <p>Held by another agent. Attach the signed BOR letter so Franchising can verify the transfer.</p>
                      </div>
                      <ul className="ops-bor-items">
                        {needsBor.map(c => (
                          <li key={c.id} className="ops-bor-item">
                            <div className="ops-bor-item-main">
                              <div className="ops-bor-item-top">
                                <b>{c.client}</b>
                                <OwnerStatus value={c.status} />
                                {c.bor?.status === 'rejected' && <span className="ops-badge red"><span className="ops-dot" />Previous BOR not accepted</span>}
                              </div>
                              <small>{[c.branch, c.agentName && 'Agent: ' + c.agentName, 'Filed ' + manilaDate(c.createdAt)].filter(Boolean).join(' · ')}</small>
                              {c.bor?.status === 'rejected' && c.bor.reason && <p className="ops-bor-reject-note">Reason: {c.bor.reason}</p>}
                            </div>
                            <div className="ops-bor-item-acts">
                              <button type="button" className="ops-btn primary" onClick={() => setUploadTarget(c)}>
                                <Upload size={15} aria-hidden="true" />{c.bor?.status === 'rejected' ? 'Upload new BOR' : 'Upload BOR letter'}
                              </button>
                              <button type="button" className="ops-btn" onClick={() => onOpenClient(c.id)}>View client</button>
                            </div>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {pendingBor.length > 0 && (
                    <div className="ops-bor-group">
                      <div className="ops-bor-group-head">
                        <h2>Under review <span className="ops-count">{pendingBor.length}</span></h2>
                        <p>Sent to Franchising. A Head or approving Supervisor decides the agent change.</p>
                      </div>
                      <ul className="ops-bor-items">
                        {pendingBor.map(c => (
                          <li key={c.id} className="ops-bor-item">
                            <div className="ops-bor-item-main">
                              <div className="ops-bor-item-top">
                                <b>{c.client}</b>
                                <span className="ops-badge purple"><FileCheck2 size={12} aria-hidden="true" />BOR under review</span>
                              </div>
                              <small>{[c.bor?.reference && 'Ref: ' + c.bor.reference, c.bor?.at && 'Sent ' + manilaDate(c.bor.at), c.branch].filter(Boolean).join(' · ')}</small>
                            </div>
                            <div className="ops-bor-item-acts">
                              <button type="button" className="ops-btn" onClick={() => onOpenClient(c.id)}>View client</button>
                            </div>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </>
              )}
            </div>
          )}

          {listTab === 'history' && (
            <div className="ops-bor-tab-body">
              {decidedBor.length > 0 && (
                <div className="ops-oc-toolbar ops-bor-hist-bar">
                  <label className="ops-oc-search">
                    <Search size={17} aria-hidden="true" />
                    <input
                      aria-label="Search BOR history"
                      placeholder="Search past BOR transfers by client, reference, or agent…"
                      value={histSearch}
                      onChange={e => { setHistSearch(e.target.value); setHistPage(1); }}
                    />
                  </label>
                  <label className="ops-oc-sort">
                    <span className="sr-only">Filter outcome</span>
                    <select aria-label="Outcome" value={histFilter} onChange={e => { setHistFilter(e.target.value as 'all' | 'approved' | 'rejected'); setHistPage(1); }}>
                      <option value="all">Outcome: All ({decidedBor.length})</option>
                      <option value="approved">Accepted</option>
                      <option value="rejected">Not accepted</option>
                    </select>
                  </label>
                </div>
              )}

              {decidedBor.length === 0 ? (
                <div className="ops-oc-empty">
                  <FileCheck2 size={28} aria-hidden="true" />
                  <h3>No completed BOR transfers yet</h3>
                  <p>Accepted and declined BOR transfer outcomes will be archived here for reference.</p>
                </div>
              ) : filteredHistory.length === 0 ? (
                <div className="ops-oc-empty">
                  <Search size={28} aria-hidden="true" />
                  <h3>No matching BOR history</h3>
                  <p>Try a different search term or reset the outcome filter.</p>
                  <button type="button" className="ops-btn" onClick={() => { setHistSearch(''); setHistFilter('all'); setHistPage(1); }}>Clear filters</button>
                </div>
              ) : (
                <>
                  <ul className="ops-bor-items ops-bor-hist-list">
                    {histSlice.map(c => (
                      <li key={c.id} className="ops-bor-item">
                        <div className="ops-bor-item-main">
                          <div className="ops-bor-item-top">
                            <b>{c.client}</b>
                            {c.bor?.status === 'approved'
                              ? <span className="ops-badge green"><span className="ops-dot" />BOR accepted</span>
                              : <span className="ops-badge red"><span className="ops-dot" />BOR not accepted</span>}
                            <OwnerStatus value={c.status} />
                          </div>
                          <small>{[c.bor?.reference && 'Ref: ' + c.bor.reference, c.bor?.decidedAt && 'Decided ' + manilaDate(c.bor.decidedAt), c.branch].filter(Boolean).join(' · ')}</small>
                          {c.bor?.status === 'rejected' && c.bor.reason && <p className="ops-bor-reject-note">Reason: {c.bor.reason}</p>}
                        </div>
                        <div className="ops-bor-item-acts">
                          <button type="button" className="ops-btn" onClick={() => onOpenClient(c.id)}>View client</button>
                        </div>
                      </li>
                    ))}
                  </ul>
                  <footer className="dir-bottom ops-oc-bottom">
                    <span>{((histCurrent - 1) * HISTORY_PAGE + 1) + '–' + Math.min(histCurrent * HISTORY_PAGE, filteredHistory.length)} of {filteredHistory.length} transfers</span>
                    <div>
                      <button type="button" className="ops-btn" disabled={histCurrent <= 1} onClick={() => setHistPage(histCurrent - 1)}><ChevronLeft size={16} />Previous</button>
                      <span>Page {histCurrent} of {histPages}</span>
                      <button type="button" className="ops-btn" disabled={histCurrent >= histPages} onClick={() => setHistPage(histCurrent + 1)}>Next<ChevronRight size={16} /></button>
                    </div>
                  </footer>
                </>
              )}
            </div>
          )}
        </section>
      )}

      {mode === 'new' && (
        <div className="ops-bor-new-wrap">
          {outcome?.kind === 'sent' && (
            <section className="ops-message green ops-oc-result" role="status">
              <CheckCircle2 size={22} aria-hidden="true" />
              <div>
                <b>BOR transfer sent to Franchising</b>
                <p>Franchising will check the signed BOR for {outcome.client.client} and notify you once a Head or approving Supervisor decides.</p>
                <div className="ops-actions">
                  <button type="button" className="ops-btn primary" onClick={() => onOpenClient(outcome.client.id)}>View client</button>
                  <button type="button" className="ops-btn" onClick={() => { resetForm(); setMode('list'); setListTab('active'); }}>Back to BOR transfers</button>
                </div>
              </div>
            </section>
          )}

          {outcome?.kind === 'no-match' && (
            <section className="ops-message amber ops-oc-result" role="status">
              <Info size={22} aria-hidden="true" />
              <div>
                <b>No active protected account matched “{outcome.company}”</b>
                <p>{outcome.message}</p>
                <div className="ops-actions">
                  <button
                    type="button"
                    className="ops-btn primary"
                    onClick={() => onStartInquiry({
                      company: outcome.company,
                      sector: outcome.sector,
                      agentName: outcome.agentName,
                      ...(outcome.branch ? { branch: outcome.branch } : {}),
                    })}
                  >
                    <Upload size={15} aria-hidden="true" />Submit as new inquiry
                  </button>
                  <button type="button" className="ops-btn" onClick={() => setOutcome(null)}>Edit account name</button>
                </div>
              </div>
            </section>
          )}

          {!outcome && (
            <form className="ops-card ops-bor-quick-card" onSubmit={submitBor} noValidate>
              {needsBor.length > 0 && (
                <div className="ops-bor-mode-bar" role="tablist" aria-label="Choose how to identify the client">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activePath === 'held'}
                    className={'ops-bor-mode-opt' + (activePath === 'held' ? ' active' : '')}
                    onClick={() => { setNewPath('held'); setError(''); }}
                  >
                    <b>Pick from your held inquiries ({needsBor.length})</b>
                    <span>Already submitted &amp; marked “Already protected” — zero re-typing.</span>
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activePath === 'quick'}
                    className={'ops-bor-mode-opt' + (activePath === 'quick' ? ' active' : '')}
                    onClick={() => { setNewPath('quick'); setError(''); }}
                  >
                    <b>Enter account name directly</b>
                    <span>Haven’t submitted it yet? Type the client name &amp; attach the BOR.</span>
                  </button>
                </div>
              )}

              <div className="ops-pad ops-bor-form-body">
                {activePath === 'held' ? (
                  <div className="ops-bor-step-block">
                    <h2>1. Choose your held inquiry</h2>
                    <label>
                      Client
                      <select
                        value={activeHeldId}
                        onChange={e => setPickedId(e.target.value)}
                        disabled={busy}
                      >
                        {needsBor.map(c => (
                          <option key={c.id} value={c.id}>
                            {c.client}{c.branch ? ' · ' + c.branch : ''}{c.bor?.status === 'rejected' ? ' (re-upload)' : ''}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>
                ) : (
                  <div className="ops-bor-step-block">
                    <h2>1. Client &amp; incoming agent</h2>
                    <p className="ops-bor-step-hint">Enter the account name exactly as on the signed BOR letter. The server checks privately against active protected accounts without exposing other agents’ records.</p>
                    <div className="ops-bor-two-col">
                      <label>
                        Account / Company name
                        <input
                          value={company}
                          onChange={e => setCompany(e.target.value)}
                          maxLength={200}
                          disabled={busy}
                          placeholder="e.g. Acme Manufacturing Corp."
                          aria-invalid={tried && !companyOk || undefined}
                          required
                        />
                        {tried && !companyOk && <span role="alert" className="ops-client-error">Enter the account name.</span>}
                      </label>
                      <label>
                        Incoming agent name
                        <input
                          value={agentName}
                          onChange={e => setAgentName(e.target.value)}
                          maxLength={120}
                          disabled={busy}
                          placeholder="Agent who holds the signed BOR"
                          aria-invalid={tried && !agentOk || undefined}
                          required
                        />
                        {tried && !agentOk && <span role="alert" className="ops-client-error">Enter the incoming agent’s name.</span>}
                      </label>
                    </div>

                    <div className="ops-bor-two-col">
                      <div className="ops-bor-sector-field">
                        <span className="ops-field-label">Sector</span>
                        <div className="ops-bor-pills" role="radiogroup" aria-label="Sector">
                          {(['Private', 'DepEd', 'Government'] as const).map(opt => (
                            <button
                              key={opt}
                              type="button"
                              role="radio"
                              aria-checked={sector === opt}
                              disabled={busy}
                              className={'ops-bor-pill' + (sector === opt ? ' active' : '')}
                              onClick={() => setSector(opt)}
                            >
                              {opt}
                            </button>
                          ))}
                        </div>
                      </div>

                      {branch ? (
                        <label>
                          Branch
                          <input value={branch} readOnly disabled />
                        </label>
                      ) : branches?.length ? (
                        <label>
                          Branch
                          <select
                            value={pickedBranch}
                            onChange={e => setPickedBranch(e.target.value)}
                            disabled={busy}
                            aria-invalid={tried && !branchOk || undefined}
                            required
                          >
                            <option value="">Choose branch…</option>
                            {branches.map(b => <option key={b} value={b}>{b}</option>)}
                          </select>
                          {tried && !branchOk && <span role="alert" className="ops-client-error">Choose a branch.</span>}
                        </label>
                      ) : (
                        <label>
                          Branch (optional)
                          <input value={pickedBranch} onChange={e => setPickedBranch(e.target.value)} maxLength={120} disabled={busy} />
                        </label>
                      )}
                    </div>
                  </div>
                )}

                <div className="ops-bor-step-block ops-bor-divider">
                  <h2>2. Signed BOR letter</h2>
                  <div className="ops-file-field">
                    <span className="ops-field-label">Signed BOR letter (required)</span>
                    {file ? (
                      <div className="ops-file-row">
                        <FileText size={18} aria-hidden="true" />
                        <span><b>{file.name}</b><small>{mb(file.size)} MB</small></span>
                        <button type="button" className="ops-btn" disabled={busy} onClick={() => pickFile(null)}>Remove</button>
                      </div>
                    ) : (
                      <label ref={fileBtnRef} tabIndex={0} className="ops-btn ops-file-pick">
                        <Upload size={15} aria-hidden="true" />Choose PDF, PNG or JPEG
                        <input
                          type="file"
                          accept="application/pdf,image/png,image/jpeg"
                          disabled={busy}
                          onChange={e => { pickFile(e.target.files?.[0] || null); e.target.value = ''; }}
                        />
                      </label>
                    )}
                    <span className="ops-reason-hint">PDF, PNG or JPEG, up to 7 MB.</span>
                    {fileError && <p role="alert" className="ops-client-error">{fileError}</p>}
                  </div>

                  <div className="ops-bor-two-col">
                    <label>
                      BOR reference or date
                      <input
                        value={reference}
                        onChange={e => setReference(e.target.value)}
                        maxLength={REF_MAX}
                        disabled={busy}
                        required
                        aria-describedby={refHintId}
                        aria-invalid={tried && !refOk || undefined}
                        placeholder="e.g. Signed BOR Dec 17, 2026"
                      />
                      <span id={refHintId} className="ops-reason-hint">A short reference Franchising can match ({REF_MIN}–{REF_MAX} characters).</span>
                      {tried && !refOk && <span role="alert" className="ops-client-error">Enter a BOR reference or date (at least {REF_MIN} characters).</span>}
                    </label>
                    <label>
                      Note for Franchising (optional)
                      <input
                        value={note}
                        onChange={e => setNote(e.target.value)}
                        maxLength={NOTE_MAX}
                        disabled={busy}
                        aria-describedby={noteHintId}
                        placeholder="Optional context for Franchising"
                      />
                      <span id={noteHintId} className="ops-reason-hint">{note.length} / {NOTE_MAX}</span>
                    </label>
                  </div>
                </div>

                {error && <p role="alert" className="ops-client-error">{error}</p>}

                <div className="ops-actions">
                  <button type="button" className="ops-btn" disabled={busy} onClick={() => setMode('list')}>Cancel</button>
                  <button type="submit" className="ops-btn primary" disabled={busy}>
                    <Upload size={15} aria-hidden="true" />{busy ? 'Checking & sending…' : 'Send BOR transfer'}
                  </button>
                </div>
              </div>
            </form>
          )}
        </div>
      )}

      {uploadTarget && (
        <BorUploadModal
          client={uploadTarget}
          onClose={() => setUploadTarget(null)}
          onSent={() => { setUploadTarget(null); onDone(); }}
        />
      )}
    </div>
  );
}
