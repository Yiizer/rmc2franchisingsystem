'use client';
import { useId, useState } from 'react';
import { FileText } from 'lucide-react';
import { toast } from 'sonner';
import type { OwnerClient } from '@/lib/operations/owner-view';
import { api, Modal } from './operations-common';

export type OwnerBor = {
  status: 'pending' | 'approved' | 'rejected';
  at: string;
  reference: string;
  reason: string | null;
  decidedAt: string | null;
};

export type OwnerClientWithBor = OwnerClient & {
  canUploadBor?: boolean;
  bor?: OwnerBor | null;
};

const MAX_BYTES = 7 * 1024 * 1024;
const REF_MIN = 3;
const REF_MAX = 300;
const NOTE_MAX = 1000;
const mb = (bytes: number) => (bytes / 1024 / 1024).toFixed(1);
const sizeLabel = (bytes: number) => bytes < 1024 * 1024 ? Math.max(1, Math.round(bytes / 1024)) + ' KB' : mb(bytes) + ' MB';

/** Division Head / SOA uploads a signed BOR letter for a client held by another agent. */
export function BorUploadModal({ client, onClose, onSent }: { client: OwnerClientWithBor; onClose: () => void; onSent: (client: OwnerClientWithBor) => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [fileError, setFileError] = useState('');
  const [reference, setReference] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const fileHintId = useId();
  const refHintId = useId();
  const noteHintId = useId();

  const pick = (picked: File | null) => {
    setFileError('');
    setError('');
    if (!picked) { setFile(null); return; }
    const okType = picked.type === 'application/pdf' || picked.type === 'image/png' || picked.type === 'image/jpeg' || (!picked.type && /\.(pdf|png|jpe?g)$/i.test(picked.name));
    if (!okType) { setFile(null); setFileError('Please choose a PDF, PNG or JPEG file.'); return; }
    if (picked.size === 0) { setFile(null); setFileError('This file is empty. Please choose another file.'); return; }
    if (picked.size > MAX_BYTES) { setFile(null); setFileError('This file is ' + mb(picked.size) + ' MB. The limit is 7 MB.'); return; }
    setFile(picked);
  };

  const refTrimmed = reference.trim();
  const refOk = refTrimmed.length >= REF_MIN && reference.length <= REF_MAX;
  const valid = !!file && refOk && note.length <= NOTE_MAX;

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!valid || busy || !file) return;
    setBusy(true);
    setError('');
    const form = new FormData();
    form.set('file', file);
    form.set('reference', refTrimmed);
    if (note.trim()) form.set('note', note.trim());
    try {
      const result = await api<{ client: OwnerClientWithBor }>('my-clients/' + encodeURIComponent(client.id) + '/bor', form);
      toast.success('BOR sent. Franchising will check it.');
      onSent(result.client);
    } catch (e) {
      const status = (e as { status?: number }).status;
      setError(status === 400 || status === 409 ? (e as Error).message : status === 404 ? 'We couldn’t find this client.' : 'We couldn’t send the BOR. Nothing was saved. Please try again.');
    } finally {
      setBusy(false);
    }
  }

  return <Modal title="Upload BOR letter" onClose={() => { if (!busy) onClose(); }}>
    <form className="ops-pad ops-file-report ops-bor-form" onSubmit={submit}>
      <p>Franchising checks the BOR. A Head or Supervisor approves the agent change, and you&apos;ll see the result here.</p>
      <div className="ops-file-field"><span className="ops-field-label">BOR letter</span>
        {file ? <div className="ops-file-row"><FileText size={18} aria-hidden="true" /><span><b>{file.name}</b><small>{sizeLabel(file.size)}</small></span><button type="button" className="ops-btn" disabled={busy} onClick={() => pick(null)}>Remove</button></div>
          : <label className="ops-btn ops-file-pick">Choose file<input type="file" accept="application/pdf,image/png,image/jpeg,.pdf,.png,.jpg,.jpeg" disabled={busy} aria-describedby={fileHintId} onChange={e => { pick(e.target.files?.[0] || null); e.target.value = ''; }} /></label>}
        <span id={fileHintId} className="ops-reason-hint">PDF, PNG or JPEG, up to 7 MB.</span>
        {fileError && <p role="alert" className="ops-client-error">{fileError}</p>}
      </div>
      <label>BOR reference or date<input value={reference} onChange={e => { setReference(e.target.value); if (error) setError(''); }} maxLength={REF_MAX} required disabled={busy} placeholder="e.g. BOR dated Dec 10, 2026" aria-describedby={refHintId} aria-invalid={refTrimmed.length > 0 && !refOk ? true : undefined} />
        <span id={refHintId} className="ops-reason-hint">A short date or reference Franchising can match to the signed letter.</span>
        <span className="ops-char-count" aria-live="off">{reference.length} / {REF_MAX}{refTrimmed.length > 0 && refTrimmed.length < REF_MIN ? ' · at least 3 characters' : ''}</span>
      </label>
      <label>Note (optional)<textarea value={note} onChange={e => setNote(e.target.value)} rows={3} maxLength={NOTE_MAX} disabled={busy} aria-describedby={noteHintId} />
        <span id={noteHintId} className="ops-reason-hint">Optional context for Franchising.</span>
        <span className="ops-char-count" aria-live="off">{note.length} / {NOTE_MAX}</span>
      </label>
      {error && <p role="alert" className="ops-client-error">{error}</p>}
      <div className="ops-actions"><button type="button" className="ops-btn" disabled={busy} onClick={onClose}>Cancel</button><button className="ops-btn primary" disabled={busy || !valid}>{busy ? 'Sending…' : 'Send BOR to Franchising'}</button></div>
    </form>
  </Modal>;
}
