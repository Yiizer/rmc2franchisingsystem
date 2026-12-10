'use client';
import { useId, useState } from 'react';
import { toast } from 'sonner';
import { REVISION_ITEMS, REVISION_NOTE_MAX, REVISION_NOTE_MIN } from '@/lib/operations/types';
import type { RevisionItem } from '@/lib/operations/types';
import type { OwnerClient } from '@/lib/operations/owner-view';
import { api, Modal } from './operations-common';

/** The owner ticks what to change and writes a note; staff then prepare a new version, which goes through approval and is released again. */
export function RevisionModal({ client, onClose, onRequested }: { client: OwnerClient; onClose: () => void; onRequested: (client: OwnerClient) => void }) {
  const [items, setItems] = useState<RevisionItem[]>([]), [note, setNote] = useState(''), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const hintId = useId(), noteLength = note.trim().length, noteOk = noteLength >= REVISION_NOTE_MIN && note.length <= REVISION_NOTE_MAX;
  const valid = items.length > 0 && noteOk;
  const toggle = (key: RevisionItem) => setItems(current => current.includes(key) ? current.filter(item => item !== key) : [...current, key]);
  async function submit(event: React.FormEvent) {
    event.preventDefault(); if (!valid || busy) return;
    setBusy(true); setError('');
    try {
      // Keep the fixed order of the list, whatever order the boxes were ticked in.
      const result = await api<{ client: OwnerClient }>('my-clients/' + encodeURIComponent(client.id) + '/revision-request', { items: REVISION_ITEMS.filter(item => items.includes(item.key)).map(item => item.key), note: note.trim() });
      toast.success('Revision requested. You keep the current proposal until the new one is released.');
      onRequested(result.client);
    } catch (e) {
      const status = (e as { status?: number }).status;
      setError(status === 409 || status === 400 ? (e as Error).message : status === 404 ? 'We couldn’t find this client.' : 'We couldn’t send your request. Check your connection and try again.');
    } finally { setBusy(false); }
  }
  return <Modal title="Request a revision" onClose={() => { if (!busy) onClose(); }}>
    <form className="ops-pad ops-file-report ops-revision-form" onSubmit={submit}>
      <p>Tell franchising what to change in the proposal for {client.client}. You keep the current proposal until the new one is released. Your protection is not affected.</p>
      <fieldset className="ops-revision-items"><legend>What should change?</legend>
        {REVISION_ITEMS.map(item => <label key={item.key} className="ops-revision-item"><input type="checkbox" checked={items.includes(item.key)} onChange={() => toggle(item.key)} />{item.label}</label>)}
      </fieldset>
      <label>Note<textarea value={note} onChange={e => setNote(e.target.value)} rows={5} maxLength={REVISION_NOTE_MAX} required aria-describedby={hintId} />
        <span id={hintId} className="ops-reason-hint">Say what is wrong and what it should be. {REVISION_NOTE_MIN}–{REVISION_NOTE_MAX} characters.</span>
        <span className="ops-char-count" aria-live="polite">{note.length} / {REVISION_NOTE_MAX}</span></label>
      {error && <p role="alert" className="ops-client-error">{error}</p>}
      <div className="ops-actions"><button type="button" className="ops-btn" disabled={busy} onClick={onClose}>Cancel</button><button className="ops-btn primary" disabled={busy || !valid}>{busy ? 'Sending…' : 'Request revision'}</button></div>
    </form>
  </Modal>;
}
