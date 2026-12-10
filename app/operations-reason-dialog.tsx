'use client';
import { useId, useState, type ReactNode } from 'react';
import { Modal } from './operations-common';
import './operations-report-queue.css';

/**
 * One dialog for every "say why" decision on organizations and related units: the explanation (and the "What happens" list, when there is
 * one) above a reason box that needs at least 10 characters. The caller closes it when `onConfirm` resolves; a rejected promise shows its
 * message here and keeps the reason, so nothing typed is lost.
 */
export function ReasonDialog({ title, children, confirmLabel, busyLabel = 'Saving…', danger = false, label = 'Reason (at least 10 characters)', onClose, onConfirm }: {
  title: string; children: ReactNode; confirmLabel: string; busyLabel?: string; danger?: boolean; label?: string;
  onClose: () => void; onConfirm: (note: string) => Promise<void>;
}) {
  const [note, setNote] = useState(''), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const describedBy = useId(), hintId = useId();
  const valid = note.trim().length >= 10 && note.length <= 3000;
  async function submit(event: React.FormEvent) {
    event.preventDefault(); if (!valid || busy) return;
    setBusy(true); setError('');
    try { await onConfirm(note.trim()); } catch (e) { setError((e as Error).message); setBusy(false); }
  }
  return <Modal title={title} onClose={() => { if (!busy) onClose(); }}>
    <form className="ops-pad ops-reason-field" onSubmit={submit}>
      <div id={describedBy} className="ops-reason-body">{children}</div>
      <label>{label}<textarea value={note} onChange={e => setNote(e.target.value)} rows={4} maxLength={3000} required aria-describedby={describedBy + ' ' + hintId} /></label>
      <span id={hintId} className="ops-char-count">{note.length} / 3000{note.trim().length > 0 && note.trim().length < 10 ? ' · at least 10 characters' : ''}</span>
      {error && <p role="alert" className="ops-client-error">{error}</p>}
      <div className="ops-actions"><button type="button" className="ops-btn" disabled={busy} onClick={onClose}>Cancel</button><button className={'ops-btn ' + (danger ? 'danger' : 'primary')} disabled={busy || !valid}>{busy ? busyLabel : confirmLabel}</button></div>
    </form>
  </Modal>;
}
