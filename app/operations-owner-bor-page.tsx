'use client';
import { useCallback, useId, useMemo, useRef, useState } from 'react';
import { ArrowLeft, ArrowRightLeft, Building2, CheckCircle2, FileCheck2, FileText, Plus, RotateCcw, TriangleAlert, Upload } from 'lucide-react';
import { toast } from 'sonner';
import { api } from './operations-common';
import { manilaDate, OwnerStatus } from './operations-owner-chip';
import { BorUploadModal } from './operations-owner-bor';
import type { OwnerClientWithBor } from './operations-owner-bor';
import InquiryEntry from './operations-inquiry-entry';

type IntakeResult = { client: OwnerClientWithBor; alreadyProtected: boolean; message?: string };
type SubmissionOutcome =
  | { kind: 'bor-sent'; client: OwnerClientWithBor }
  | { kind: 'no-bor-needed'; client: OwnerClientWithBor }
  | { kind: 'bor-upload-failed'; client: OwnerClientWithBor; message: string }
  | { kind: 'manual-review'; client: OwnerClientWithBor };

const MAX_BYTES = 7 * 1024 * 1024;
const REF_MIN = 3;
const REF_MAX = 300;
const NOTE_MAX = 1000;
const mb = (bytes: number) => (bytes / 1024 / 1024).toFixed(1);
const sizeLabel = (bytes: number) => bytes < 1024 * 1024 ? Math.max(1, Math.round(bytes / 1024)) + ' KB' : mb(bytes) + ' MB';

export default function BorTransferPage({
  userId,
  division,
  branch,
  branches,
  clients,
  onDone,
  onOpenClient,
}: {
  userId?: string;
  division?: string;
  branch?: string;
  branches?: string[];
  clients: OwnerClientWithBor[];
  onDone: () => void;
  onOpenClient: (id: string) => void;
}) {
  const borClients = useMemo(
    () => clients.filter(c => c.canUploadBor || !!c.bor),
    [clients],
  );
  const needsBor = useMemo(() => borClients.filter(c => c.canUploadBor && c.bor?.status !== 'pending'), [borClients]);
  const pendingBor = useMemo(() => borClients.filter(c => c.bor?.status === 'pending'), [borClients]);
  const decidedBor = useMemo(() => borClients.filter(c => c.bor && c.bor.status !== 'pending' && !c.canUploadBor), [borClients]);

  const [mode, setMode] = useState<'list' | 'new'>(() => (borClients.length > 0 ? 'list' : 'new'));
  const [uploadTarget, setUploadTarget] = useState<OwnerClientWithBor | null>(null);

  // New BOR transfer form state (BOR letter + InquiryEntry)
  const [file, setFile] = useState<File | null>(null);
  const [fileError, setFileError] = useState('');
  const [reference, setReference] = useState('');
  const [note, setNote] = useState('');
  const [borTried, setBorTried] = useState(false);
  const [hasDraft, setHasDraft] = useState(false);
  const [formKey, setFormKey] = useState(0);
  const [outcome, setOutcome] = useState<SubmissionOutcome | null>(null);

  const fileHintId = useId();
  const refHintId = useId();
  const noteHintId = useId();
  const borCardRef = useRef<HTMLDivElement>(null);
  const refInputRef = useRef<HTMLInputElement>(null);
  const fileBtnRef = useRef<HTMLLabelElement>(null);
  const draftKey = userId ? `rmc2.borDraft.v1:${userId}` : undefined;

  const refTrimmed = reference.trim();
  const refOk = refTrimmed.length >= REF_MIN && reference.length <= REF_MAX;
  const noteOk = note.length <= NOTE_MAX;
  const contextLabel = [division, branch].filter(Boolean).join(' · ');

  const pickFile = (picked: File | null) => {
    setFileError('');
    if (!picked) { setFile(null); return; }
    const okType = picked.type === 'application/pdf' || picked.type === 'image/png' || picked.type === 'image/jpeg' || (!picked.type && /\.(pdf|png|jpe?g)$/i.test(picked.name));
    if (!okType) { setFile(null); setFileError('Please choose a PDF, PNG or JPEG file.'); return; }
    if (picked.size === 0) { setFile(null); setFileError('This file is empty. Please choose another file.'); return; }
    if (picked.size > MAX_BYTES) { setFile(null); setFileError('This file is ' + mb(picked.size) + ' MB. The limit is 7 MB.'); return; }
    setFile(picked);
  };

  const resetNew = useCallback(() => {
    setFile(null);
    setFileError('');
    setReference('');
    setNote('');
    setBorTried(false);
    setOutcome(null);
    setHasDraft(false);
    if (draftKey && typeof window !== 'undefined') {
      try { window.localStorage.removeItem(draftKey); } catch { /* ignore */ }
    }
    setFormKey(k => k + 1);
  }, [draftKey]);

  const validateBor = useCallback(() => {
    setBorTried(true);
    if (!file) {
      setFileError('Attach the signed BOR letter (PDF, PNG or JPEG) before submitting.');
      borCardRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      fileBtnRef.current?.focus();
      return false;
    }
    if (!refOk) {
      borCardRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      refInputRef.current?.focus();
      return false;
    }
    if (!noteOk) {
      borCardRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return false;
    }
    return true;
  }, [file, refOk, noteOk]);

  const handleCreated = async (raw: unknown) => {
    const res = raw as IntakeResult;
    if (draftKey && typeof window !== 'undefined') {
      try { window.localStorage.removeItem(draftKey); } catch { /* ignore */ }
    }
    setHasDraft(false);

    if (!res.alreadyProtected) {
      setOutcome({ kind: 'no-bor-needed', client: res.client });
      onDone();
      return;
    }
    if (!res.client.canUploadBor || !file) {
      setOutcome({ kind: 'manual-review', client: res.client });
      onDone();
      return;
    }

    // Automatically attach the signed BOR letter right after creating the inquiry.
    const form = new FormData();
    form.set('file', file);
    form.set('reference', refTrimmed);
    if (note.trim()) form.set('note', note.trim());
    try {
      const borRes = await api<{ client: OwnerClientWithBor }>('my-clients/' + encodeURIComponent(res.client.id) + '/bor', form);
      toast.success('BOR transfer sent to Franchising.');
      setOutcome({ kind: 'bor-sent', client: borRes.client });
      onDone();
    } catch (e) {
      setOutcome({
        kind: 'bor-upload-failed',
        client: res.client,
        message: (e as Error).message || 'The inquiry was created, but the BOR letter could not be uploaded. Upload it below.',
      });
      onDone();
    }
  };

  return (
    <div className="ops-oc-page ops-oc-submit ops-oc-bor-page">
      <header className="ops-oc-heading ops-oc-submit-head">
        <div>
          <h1>BOR transfer</h1>
          <p>Transfer an actively protected client to your agent using a signed Broker of Record (BOR) letter.</p>
        </div>
        <div className="ops-oc-submit-ctx">
          {contextLabel && <span className="ops-oc-ctx-pill"><Building2 size={13} aria-hidden="true" />{contextLabel}</span>}
          {mode === 'new' && !outcome && hasDraft && (
            <>
              <span className="ops-oc-ctx-pill saved" role="status"><span className="ops-oc-ctx-dot" aria-hidden="true" />Draft saved</span>
              <button type="button" className="ops-oc-ctx-clear" onClick={resetNew}><RotateCcw size={12} aria-hidden="true" />Clear</button>
            </>
          )}
          {mode === 'list' ? (
            <button type="button" className="ops-btn primary" onClick={() => { resetNew(); setMode('new'); }}>
              <Plus size={16} aria-hidden="true" />New BOR transfer
            </button>
          ) : borClients.length > 0 ? (
            <button type="button" className="ops-btn" onClick={() => setMode('list')}>
              <ArrowLeft size={15} aria-hidden="true" />Back to BOR requests ({borClients.length})
            </button>
          ) : null}
        </div>
      </header>

      {mode === 'list' && (
        <div className="ops-bor-list-wrap">
          {needsBor.length > 0 && (
            <section className="ops-card ops-bor-section" aria-label="Clients ready for BOR letter">
              <div className="ops-card-head">
                <div>
                  <h2>Needs BOR letter <span className="ops-count">{needsBor.length}</span></h2>
                  <p>These clients are held by another agent. Upload the signed BOR letter so Franchising can check it.</p>
                </div>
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
            </section>
          )}

          {pendingBor.length > 0 && (
            <section className="ops-card ops-bor-section" aria-label="BOR requests under review">
              <div className="ops-card-head">
                <div>
                  <h2>Under review <span className="ops-count">{pendingBor.length}</span></h2>
                  <p>Sent to Franchising. A Head or approving Supervisor decides the agent change.</p>
                </div>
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
            </section>
          )}

          {decidedBor.length > 0 && (
            <section className="ops-card ops-bor-section" aria-label="Completed BOR requests">
              <div className="ops-card-head">
                <div>
                  <h2>Decided <span className="ops-count">{decidedBor.length}</span></h2>
                  <p>Previous BOR transfer outcomes for your clients.</p>
                </div>
              </div>
              <ul className="ops-bor-items">
                {decidedBor.map(c => (
                  <li key={c.id} className="ops-bor-item">
                    <div className="ops-bor-item-main">
                      <div className="ops-bor-item-top">
                        <b>{c.client}</b>
                        {c.bor?.status === 'approved'
                          ? <span className="ops-badge green"><span className="ops-dot" />BOR accepted</span>
                          : <span className="ops-badge red"><span className="ops-dot" />BOR not accepted</span>}
                        <OwnerStatus value={c.status} />
                      </div>
                      <small>{[c.bor?.reference && 'Ref: ' + c.bor.reference, c.bor?.decidedAt && 'Decided ' + manilaDate(c.bor.decidedAt)].filter(Boolean).join(' · ')}</small>
                      {c.bor?.status === 'rejected' && c.bor.reason && <p className="ops-bor-reject-note">Reason: {c.bor.reason}</p>}
                    </div>
                    <div className="ops-bor-item-acts">
                      <button type="button" className="ops-btn" onClick={() => onOpenClient(c.id)}>View client</button>
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {borClients.length === 0 && (
            <section className="ops-card ops-oc-empty">
              <ArrowRightLeft size={28} aria-hidden="true" />
              <h2>No BOR transfers yet</h2>
              <p>If a client signed a Broker of Record (BOR) letter for your agent, start a BOR transfer and attach the signed letter.</p>
              <button type="button" className="ops-btn primary" onClick={() => setMode('new')}>
                <Plus size={16} aria-hidden="true" />New BOR transfer
              </button>
            </section>
          )}
        </div>
      )}

      {mode === 'new' && (
        <div className="ops-bor-new-wrap">
          {outcome?.kind === 'bor-sent' && (
            <section className="ops-message green ops-oc-result" role="status">
              <CheckCircle2 size={22} aria-hidden="true" />
              <div>
                <b>BOR transfer sent to Franchising</b>
                <p>Franchising will check the signed BOR for {outcome.client.client} and notify you once a Head or approving Supervisor decides.</p>
                <div className="ops-actions">
                  <button className="ops-btn primary" onClick={() => onOpenClient(outcome.client.id)}>View client</button>
                  <button className="ops-btn" onClick={resetNew}>Submit another BOR</button>
                </div>
              </div>
            </section>
          )}

          {outcome?.kind === 'no-bor-needed' && (
            <section className="ops-message green ops-oc-result" role="status">
              <CheckCircle2 size={22} aria-hidden="true" />
              <div>
                <b>Good news — no BOR transfer was needed</b>
                <p>{outcome.client.client} is not held by another agent right now, so your inquiry was filed normally and Franchising will prepare the proposal.</p>
                <div className="ops-actions">
                  <button className="ops-btn primary" onClick={() => onOpenClient(outcome.client.id)}>View client</button>
                  <button className="ops-btn" onClick={resetNew}>Submit another</button>
                </div>
              </div>
            </section>
          )}

          {outcome?.kind === 'bor-upload-failed' && (
            <section className="ops-message amber ops-oc-result" role="alert">
              <TriangleAlert size={22} aria-hidden="true" />
              <div>
                <b>Inquiry saved, but BOR letter needs to be uploaded again</b>
                <p>{outcome.message}</p>
                <div className="ops-actions">
                  <button className="ops-btn primary" onClick={() => setUploadTarget(outcome.client)}><Upload size={15} aria-hidden="true" />Upload BOR letter</button>
                  <button className="ops-btn" onClick={() => onOpenClient(outcome.client.id)}>View client</button>
                </div>
              </div>
            </section>
          )}

          {outcome?.kind === 'manual-review' && (
            <section className="ops-message amber ops-oc-result" role="alert">
              <TriangleAlert size={22} aria-hidden="true" />
              <div>
                <b>Client match requires Franchising review</b>
                <p>{outcome.client.client} was recorded, and Franchising will review the matching registration directly.</p>
                <div className="ops-actions">
                  <button className="ops-btn primary" onClick={() => onOpenClient(outcome.client.id)}>View client</button>
                  <button className="ops-btn" onClick={resetNew}>Submit another</button>
                </div>
              </div>
            </section>
          )}

          {!outcome && (
            <>
              <section ref={borCardRef} className="ops-card ops-bor-letter-card" aria-label="Signed BOR letter">
                <div className="ops-entry-card-head">
                  <div>
                    <h2>Signed BOR letter</h2>
                    <p>Attach the client’s signed Broker of Record letter first, then complete the client inquiry details below.</p>
                  </div>
                  <span className={'ops-entry-count' + (file && refOk ? ' is-complete' : '')}>
                    {file && refOk ? 'Ready' : 'Required'}
                  </span>
                </div>
                <div className="ops-entry-card-body">
                  <div className="ops-entry-grid">
                    <div className={'ops-entry-field' + (fileError ? ' invalid' : '')}>
                      <div className="ops-entry-field-top">
                        <span className="ops-entry-label">BOR letter <span className="ops-entry-req" aria-hidden="true">*</span></span>
                      </div>
                      {file ? (
                        <div className="ops-file-row ops-bor-file-inline">
                          <FileText size={18} aria-hidden="true" />
                          <span><b>{file.name}</b><small>{sizeLabel(file.size)}</small></span>
                          <button type="button" className="ops-btn" onClick={() => pickFile(null)}>Remove</button>
                        </div>
                      ) : (
                        <label ref={fileBtnRef} tabIndex={-1} className="ops-btn ops-file-pick">
                          <Upload size={15} aria-hidden="true" />Choose BOR file
                          <input type="file" accept="application/pdf,image/png,image/jpeg,.pdf,.png,.jpg,.jpeg" aria-describedby={fileHintId} onChange={e => { pickFile(e.target.files?.[0] || null); e.target.value = ''; }} />
                        </label>
                      )}
                      <small id={fileHintId}>PDF, PNG or JPEG, up to 7 MB.</small>
                      {fileError && <small className="ops-entry-error" role="alert">{fileError}</small>}
                    </div>

                    <div className={'ops-entry-field' + (borTried && !refOk ? ' invalid' : '')}>
                      <div className="ops-entry-field-top">
                        <label htmlFor="bor-page-ref">BOR reference or date <span className="ops-entry-req" aria-hidden="true">*</span></label>
                      </div>
                      <input
                        ref={refInputRef}
                        id="bor-page-ref"
                        type="text"
                        value={reference}
                        maxLength={REF_MAX}
                        placeholder="e.g. BOR dated Dec 17, 2026"
                        aria-describedby={refHintId}
                        aria-invalid={borTried && !refOk}
                        onChange={e => setReference(e.target.value)}
                      />
                      <small id={refHintId}>A short date or reference Franchising can match to the signed letter.</small>
                      {borTried && !refOk && <small className="ops-entry-error" role="alert">Enter the BOR reference or date (at least 3 characters).</small>}
                    </div>

                    <div className="ops-entry-field wide">
                      <div className="ops-entry-field-top">
                        <label htmlFor="bor-page-note">Note for Franchising (optional)</label>
                      </div>
                      <input
                        id="bor-page-note"
                        type="text"
                        value={note}
                        maxLength={NOTE_MAX}
                        placeholder="Optional context about the signed BOR"
                        aria-describedby={noteHintId}
                        onChange={e => setNote(e.target.value)}
                      />
                      <small id={noteHintId}>{note.length} / {NOTE_MAX}</small>
                    </div>
                  </div>
                </div>
              </section>

              <InquiryEntry
                key={formKey}
                variant="owner"
                draftKey={draftKey}
                onDraftChange={setHasDraft}
                division={division}
                branch={branch ? { locked: branch } : branches?.length ? { options: branches } : undefined}
                submitLabel="Submit BOR transfer"
                beforeSubmit={validateBor}
                onCreated={handleCreated}
              />
            </>
          )}
        </div>
      )}

      {uploadTarget && (
        <BorUploadModal
          client={uploadTarget}
          onClose={() => setUploadTarget(null)}
          onSent={next => {
            setUploadTarget(null);
            if (outcome?.kind === 'bor-upload-failed') {
              setOutcome({ kind: 'bor-sent', client: next });
            }
            onDone();
          }}
        />
      )}
    </div>
  );
}
