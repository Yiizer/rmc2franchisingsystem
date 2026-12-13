'use client';
import { useId, useRef, useState } from 'react';
import { toast } from 'sonner';
import type { OwnerClient } from '@/lib/operations/owner-view';
import { api, Modal } from './operations-common';
import { manilaDate } from './operations-owner-chip';
import { OwnerTemplatePicker, useOwnerTemplates } from './operations-owner-template-picker';

const NOTE_MAX = 2000, NAME_MAX = 200;

/** The owner asks franchising to prepare the MOA for a released proposal. They see template names and descriptions only, never the template itself. */
export function RequestMoaDialog({ client, onClose, onRequested }: { client: OwnerClient; onClose: () => void; onRequested: (client: OwnerClient) => void }) {
  const [signatory, setSignatory] = useState(client.moa.defaultSignatory), [designation, setDesignation] = useState(client.moa.defaultDesignation), [templateId, setTemplateId] = useState(client.moa.suggestedTemplateId || '');
  const [effectiveDate, setEffectiveDate] = useState(''), [note, setNote] = useState(''), [busy, setBusy] = useState(false), [error, setError] = useState(''), [tried, setTried] = useState(false);
  const picker = useOwnerTemplates(true, 'my-moa-templates'), noteId = useId(), signatoryOk = !!signatory.trim() && signatory.length <= NAME_MAX, designationOk = !!designation.trim() && designation.length <= NAME_MAX;
  async function submit(event: React.FormEvent) {
    event.preventDefault(); setTried(true); if (!signatoryOk || !designationOk || busy) return;
    setBusy(true); setError('');
    try {
      const result = await api<{ client: OwnerClient }>('my-clients/' + encodeURIComponent(client.id) + '/moa-request', { signatory: signatory.trim(), designation: designation.trim(), ...(templateId ? { templateId } : {}), effectiveDate, ...(note.trim() ? { note: note.trim() } : {}) });
      toast.success('MOA requested. Franchising is preparing it.');
      onRequested(result.client);
    } catch (e) {
      const status = (e as { status?: number }).status;
      setError(status === 409 || status === 400 ? (e as Error).message : status === 404 ? 'We couldn’t find this client.' : 'We couldn’t send your request. Check your connection and try again.');
    } finally { setBusy(false); }
  }
  return <Modal title="Request MOA" onClose={() => { if (!busy) onClose(); }}>
    <form className="ops-pad ops-file-report ops-moa-form" onSubmit={submit} noValidate>
      <p>Ask franchising to prepare the MOA for {client.client}. Once you request it, the proposal is final.</p>
      <label>Signatory name<input value={signatory} onChange={e => setSignatory(e.target.value)} maxLength={NAME_MAX} required aria-invalid={tried && !signatoryOk || undefined} autoComplete="off" /></label>
      {tried && !signatoryOk && <p role="alert" className="ops-client-error">Enter the signatory’s name.</p>}
      <label>Designation<input value={designation} onChange={e => setDesignation(e.target.value)} maxLength={NAME_MAX} required aria-invalid={tried && !designationOk || undefined} autoComplete="off" /></label>
      {tried && !designationOk && <p role="alert" className="ops-client-error">Enter the signatory’s designation.</p>}
      <OwnerTemplatePicker templates={picker.templates} error={picker.error} onRetry={picker.retry} value={templateId} onChange={setTemplateId} disabled={busy} legend="MOA template" hint="Pick the one that matches the plan, or leave it to franchising."
        allowNone noneLabel="No matching template — franchising will choose" noneHint="Franchising picks the MOA template for you." />
      <label>Effective date (optional)<input type="date" value={effectiveDate} onChange={e => setEffectiveDate(e.target.value)} /></label>
      <label>Special terms (optional)<textarea value={note} onChange={e => setNote(e.target.value)} rows={4} maxLength={NOTE_MAX} aria-describedby={noteId} />
        <span id={noteId} className="ops-char-count" aria-live="polite">{note.length} / {NOTE_MAX}</span></label>
      {error && <p role="alert" className="ops-client-error">{error}</p>}
      <div className="ops-actions"><button type="button" className="ops-btn" disabled={busy} onClick={onClose}>Cancel</button><button className="ops-btn primary" disabled={busy}>{busy ? 'Sending…' : 'Request MOA'}</button></div>
    </form>
  </Modal>;
}

function CancelMoaDialog({ client, onClose, onCancelled }: { client: OwnerClient; onClose: () => void; onCancelled: (client: OwnerClient) => void }) {
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  async function confirm() {
    setBusy(true); setError('');
    try {
      const result = await api<{ client: OwnerClient }>('my-clients/' + encodeURIComponent(client.id) + '/moa-cancel', {});
      toast.success('MOA request cancelled.');
      onCancelled(result.client);
    } catch (e) {
      const status = (e as { status?: number }).status;
      setError(status === 409 || status === 400 ? (e as Error).message : 'We couldn’t cancel your request. Check your connection and try again.');
    } finally { setBusy(false); }
  }
  return <Modal title="Cancel MOA request" onClose={() => { if (!busy) onClose(); }}>
    <div className="ops-pad ops-file-report">
      <p>Cancel your MOA request for {client.client}? Franchising stops preparing it.</p>
      {error && <p role="alert" className="ops-client-error">{error}</p>}
      <div className="ops-actions"><button type="button" className="ops-btn" disabled={busy} onClick={onClose}>Keep request</button><button type="button" className="ops-btn primary" disabled={busy} onClick={() => void confirm()}>{busy ? 'Cancelling…' : 'Cancel request'}</button></div>
    </div>
  </Modal>;
}

/** The MOA card under the Proposal card. Only a released proposal gets one. */
export function MoaCard({ client, onUpdated }: { client: OwnerClient; onUpdated: (client: OwnerClient) => void }) {
  const [requestOpen, setRequestOpen] = useState(false), [cancelOpen, setCancelOpen] = useState(false);
  const [openerRequest, setOpenerRequest] = useState<HTMLButtonElement | null>(null), [openerCancel, setOpenerCancel] = useState<HTMLButtonElement | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null), moa = client.moa;
  const canAsk = client.canRequestMoa && (moa.status === 'none' || moa.status === 'closed' || moa.status === 'cancelled');
  if (!client.hasSentProposal || (!canAsk && (moa.status === 'none' || moa.status === 'cancelled'))) return null;
  // The opener button unmounts after a successful request or cancel, so focus goes to the card heading instead of the page body.
  const refocus = (el: HTMLElement | null) => setTimeout(() => el?.focus(), 0);
  return <section className="ops-card ops-oc-moa" aria-label="MOA"><div className="ops-card-head"><h2 ref={headingRef} tabIndex={-1}>MOA</h2></div><div className="ops-pad">
    {moa.status === 'requested' && <><p role="status" className="ops-oc-moa-line">MOA requested · Franchising is preparing it</p>{moa.requestedAt && <small className="ops-oc-muted">Requested {manilaDate(moa.requestedAt)}</small>}
      {moa.canCancel && <div className="ops-oc-proposal-actions"><button ref={setOpenerCancel} className="ops-btn" onClick={() => setCancelOpen(true)}>Cancel request</button></div>}</>}
    {moa.status === 'closed' && <p className="ops-oc-note amber" role="status">MOA request closed by franchising{moa.closedReason ? ': ' + moa.closedReason : '.'}</p>}
    {moa.status === 'released' && <p className="ops-oc-moa-line">MOA released{moa.releasedAt ? ' ' + manilaDate(moa.releasedAt) : ''}</p>}
    {canAsk && <div className="ops-oc-proposal-actions"><button ref={setOpenerRequest} className="ops-btn primary" onClick={() => setRequestOpen(true)}>Request MOA</button></div>}
    {requestOpen && <RequestMoaDialog client={client} onClose={() => { setRequestOpen(false); refocus(openerRequest); }} onRequested={next => { setRequestOpen(false); onUpdated(next); refocus(headingRef.current); }} />}
    {cancelOpen && <CancelMoaDialog client={client} onClose={() => { setCancelOpen(false); refocus(openerCancel); }} onCancelled={next => { setCancelOpen(false); onUpdated(next); refocus(headingRef.current); }} />}
  </div></section>;
}
