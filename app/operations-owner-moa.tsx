'use client';
import { useId, useRef, useState } from 'react';
import { Archive, ArchiveRestore, ArrowUpRight, Download } from 'lucide-react';
import { toast } from 'sonner';
import { MOA_REVISION_ITEMS, REVISION_NOTE_MAX, REVISION_NOTE_MIN } from '@/lib/operations/types';
import type { MoaRevisionItem } from '@/lib/operations/types';
import type { OwnerClient, OwnerMoaRevision } from '@/lib/operations/owner-view';
import { api, endpoint, Modal } from './operations-common';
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
      <label>Signatory name<input value={signatory} onChange={e => setSignatory(e.target.value)} disabled={busy} maxLength={NAME_MAX} required aria-invalid={tried && !signatoryOk || undefined} autoComplete="off" /></label>
      {tried && !signatoryOk && <p role="alert" className="ops-client-error">Enter the signatory’s name.</p>}
      <label>Designation<input value={designation} onChange={e => setDesignation(e.target.value)} disabled={busy} maxLength={NAME_MAX} required aria-invalid={tried && !designationOk || undefined} autoComplete="off" /></label>
      {tried && !designationOk && <p role="alert" className="ops-client-error">Enter the signatory’s designation.</p>}
      <OwnerTemplatePicker templates={picker.templates} error={picker.error} onRetry={picker.retry} value={templateId} onChange={setTemplateId} disabled={busy} legend="MOA template" hint="Pick the one that matches the plan, or leave it to franchising."
        allowNone noneLabel="No matching template — franchising will choose" noneHint="Franchising picks the MOA template for you." />
      <label>Effective date (optional)<input type="date" value={effectiveDate} onChange={e => setEffectiveDate(e.target.value)} disabled={busy} /></label>
      <label>Special terms (optional)<textarea value={note} onChange={e => setNote(e.target.value)} disabled={busy} rows={4} maxLength={NOTE_MAX} aria-describedby={noteId} />
        <span id={noteId} className="ops-char-count" aria-live="polite">{note.length} / {NOTE_MAX}</span></label>
      {error && <p role="alert" className="ops-client-error">{error}</p>}
      <div className="ops-actions"><button type="button" className="ops-btn" disabled={busy} onClick={onClose}>Cancel</button><button className="ops-btn primary" disabled={busy}>{busy ? 'Sending…' : 'Request MOA'}</button></div>
    </form>
  </Modal>;
}

/** After release the owner ticks what to change in the MOA and writes a note; staff prepare a new version, which is approved and released again. They keep the current MOA meanwhile. */
export function MoaRevisionDialog({ client, onClose, onRequested }: { client: OwnerClient; onClose: () => void; onRequested: (client: OwnerClient) => void }) {
  const [items, setItems] = useState<MoaRevisionItem[]>([]), [note, setNote] = useState(''), [templateId, setTemplateId] = useState(''), [busy, setBusy] = useState(false), [error, setError] = useState(''), [tried, setTried] = useState(false);
  // "Different template / plan": template names and descriptions only, loaded when ticked. The released MOA's template is marked Current and cannot be picked.
  const wantsTemplate = items.includes('template'), picker = useOwnerTemplates(wantsTemplate, 'my-moa-templates');
  const hintId = useId(), countId = useId(), noteOk = note.trim().length >= REVISION_NOTE_MIN && note.length <= REVISION_NOTE_MAX, itemsOk = items.length > 0, templateOk = !wantsTemplate || !!templateId;
  const toggle = (key: MoaRevisionItem) => setItems(current => current.includes(key) ? current.filter(item => item !== key) : [...current, key]);
  async function submit(event: React.FormEvent) {
    event.preventDefault(); setTried(true); if (!itemsOk || !noteOk || !templateOk || busy) return;
    setBusy(true); setError('');
    try {
      // The fixed order of the list, whatever order the boxes were ticked in; templateId only with "Different template / plan".
      const result = await api<{ client: OwnerClient }>('my-clients/' + encodeURIComponent(client.id) + '/moa-revision', { items: MOA_REVISION_ITEMS.filter(item => items.includes(item.key)).map(item => item.key), note: note.trim(), ...(wantsTemplate ? { templateId } : {}) });
      toast.success('MOA revision requested. You keep the current MOA until the new one is released.');
      onRequested(result.client);
    } catch (e) {
      const status = (e as { status?: number }).status;
      setError(status === 409 || status === 400 ? (e as Error).message : status === 404 ? 'We couldn’t find this client.' : 'We couldn’t send your request. Check your connection and try again.');
    } finally { setBusy(false); }
  }
  return <Modal title="Request an MOA revision" onClose={() => { if (!busy) onClose(); }}>
    <form className="ops-pad ops-file-report ops-revision-form ops-moa-form" onSubmit={submit} noValidate>
      <p>Tell franchising what to change in the MOA for {client.client}. You keep the current MOA until the new one is released.</p>
      <fieldset className="ops-revision-items" aria-invalid={tried && !itemsOk || undefined}><legend>What should change?</legend>
        {MOA_REVISION_ITEMS.map(item => <label key={item.key} className="ops-revision-item"><input type="checkbox" checked={items.includes(item.key)} disabled={busy} onChange={() => toggle(item.key)} />{item.label}</label>)}
      </fieldset>
      {tried && !itemsOk && <p role="alert" className="ops-client-error">Tick at least one thing to change.</p>}
      {wantsTemplate && <OwnerTemplatePicker templates={picker.templates} error={picker.error} onRetry={picker.retry} value={templateId} onChange={setTemplateId} currentTemplateId={client.moa.currentTemplateId} disabled={busy}
        legend="Which MOA template should the new version use?" hint="Pick one. Franchising prepares the new version with it." invalid={tried && !templateId} />}
      {wantsTemplate && tried && !templateId && <p role="alert" className="ops-client-error">Choose the template you want.</p>}
      <label>Note<textarea value={note} onChange={e => setNote(e.target.value)} disabled={busy} rows={5} maxLength={REVISION_NOTE_MAX} required aria-invalid={tried && !noteOk || undefined} aria-describedby={hintId + ' ' + countId} />
        <span id={hintId} className="ops-reason-hint">Say what is wrong and what it should be. {REVISION_NOTE_MIN}–{REVISION_NOTE_MAX} characters.</span>
        <span id={countId} className="ops-char-count" aria-live="polite">{note.length} / {REVISION_NOTE_MAX}</span></label>
      {tried && !noteOk && <p role="alert" className="ops-client-error">Write a note of at least {REVISION_NOTE_MIN} characters.</p>}
      {error && <p role="alert" className="ops-client-error">{error}</p>}
      <div className="ops-actions"><button type="button" className="ops-btn" disabled={busy} onClick={onClose}>Cancel</button><button className="ops-btn primary" disabled={busy}>{busy ? 'Sending…' : 'Request revision'}</button></div>
    </form>
  </Modal>;
}

/** Owners never see the internal version number: the first release is the MOA, each later release is "Revision N" (N = release − 1, as in the REV00N file name). */
const revisionLabel = (release: number | null) => release && release > 1 ? 'Revision ' + (release - 1) : '';

/** One MOA revision request in the history, newest first (labels only, never staff names). */
function MoaRevisionEntry({ r }: { r: OwnerMoaRevision }) {
  const what = r.items.map(item => item.key === 'template' && r.template ? item.label + ': ' + r.template : item.label).join(', ');
  const revision = revisionLabel(r.doneRelease);
  const line = r.status === 'open' ? 'Open since ' + manilaDate(r.at) + ' · waiting for the new version'
    : r.status === 'lapsed' ? 'Asked ' + manilaDate(r.at) + ' · not carried out, the client is no longer protected'
      : r.status === 'closed' ? 'Asked ' + manilaDate(r.at) + ' · closed without changes ' + manilaDate(r.doneAt || r.at)
        : 'Asked ' + manilaDate(r.at) + ' · Released' + (revision ? ' as ' + revision.toLowerCase() : '') + (r.doneAt ? ' on ' + manilaDate(r.doneAt) : '');
  return <li><b>{what}</b><span>{r.note}</span><small>{line}</small>{r.status === 'closed' && r.closedReason && <small className="ops-revision-closed">Closed by franchising: {r.closedReason}</small>}</li>;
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

function ArchiveMoaDialog({ client, onClose, onArchived }: { client: OwnerClient; onClose: () => void; onArchived: (client: OwnerClient) => void }) {
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  async function confirm() {
    setBusy(true); setError('');
    try {
      const result = await api<{ client: OwnerClient }>('my-clients/' + encodeURIComponent(client.id) + '/archive', {});
      toast.success(client.client + ' moved to Archives.');
      onArchived(result.client);
    } catch (e) {
      const status = (e as { status?: number }).status;
      setError(status === 409 || status === 400 ? (e as Error).message : 'We couldn’t archive this client. Check your connection and try again.');
    } finally { setBusy(false); }
  }
  return <Modal title="Move to Archives" onClose={() => { if (!busy) onClose(); }}>
    <div className="ops-pad ops-file-report">
      <p>Move <b>{client.client}</b> out of My Clients into Archives? You can restore it any time while protection is active. Franchising records stay unchanged.</p>
      {error && <p role="alert" className="ops-client-error">{error}</p>}
      <div className="ops-actions"><button type="button" className="ops-btn" disabled={busy} onClick={onClose}>Keep in My Clients</button><button type="button" className="ops-btn primary" disabled={busy} onClick={() => void confirm()}>{busy ? 'Archiving…' : 'Move to Archives'}</button></div>
    </div>
  </Modal>;
}

/** The MOA card under the Proposal card. Only a released proposal gets one. */
export function MoaCard({ client, onUpdated }: { client: OwnerClient; onUpdated: (client: OwnerClient) => void }) {
  const [dialog, setDialog] = useState<'' | 'request' | 'cancel' | 'revision' | 'archive'>('');
  const [restoring, setRestoring] = useState(false);
  const [openerRequest, setOpenerRequest] = useState<HTMLButtonElement | null>(null), [openerCancel, setOpenerCancel] = useState<HTMLButtonElement | null>(null), [openerRevision, setOpenerRevision] = useState<HTMLButtonElement | null>(null), [openerArchive, setOpenerArchive] = useState<HTMLButtonElement | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null), historyId = useId(), moa = client.moa;
  const canAsk = client.canRequestMoa && (moa.status === 'none' || moa.status === 'closed' || moa.status === 'cancelled');
  if (!client.hasSentProposal || (!canAsk && (moa.status === 'none' || moa.status === 'cancelled'))) return null;
  // Closing a dialog returns focus to its opener. After a successful request, cancel or revision the opener is gone, so focus goes to the card heading.
  const refocus = (el: HTMLElement | null | undefined) => setTimeout(() => (el?.isConnected ? el : headingRef.current)?.focus(), 0);
  const close = (opener: HTMLButtonElement | null) => { setDialog(''); refocus(opener); };
  const done = (next: OwnerClient) => { setDialog(''); onUpdated(next); refocus(headingRef.current); };
  const canRestore = !!client.ownerArchivedAt && client.status !== 'Protection expired' && client.status !== 'Rejected' && client.status !== 'Transferred';
  async function restore() {
    if (restoring) return;
    setRestoring(true);
    try {
      const result = await api<{ client: OwnerClient }>('my-clients/' + encodeURIComponent(client.id) + '/unarchive', {});
      toast.success(client.client + ' restored to My Clients.');
      onUpdated(result.client);
    } catch (e) {
      toast.error((e as Error).message || 'Could not restore this client.');
    } finally { setRestoring(false); }
  }
  const base = endpoint + '/my-clients/' + encodeURIComponent(client.id) + '/moa';
  const openRevision = moa.revisionRequests.find(r => r.status === 'open');
  return <section className="ops-card ops-oc-moa" aria-label="MOA"><div className="ops-card-head"><h2 ref={headingRef} tabIndex={-1}>MOA</h2></div><div className="ops-pad">
    {moa.status === 'requested' && <><p role="status" className="ops-oc-moa-line">MOA requested · Franchising is preparing it</p>{moa.requestedAt && <small className="ops-oc-muted">Requested {manilaDate(moa.requestedAt)}</small>}
      {moa.canCancel && <div className="ops-oc-proposal-actions"><button ref={setOpenerCancel} className="ops-btn" onClick={() => setDialog('cancel')}>Cancel request</button></div>}</>}
    {moa.status === 'closed' && <p className="ops-oc-note amber" role="status">MOA request closed by franchising{moa.closedReason ? ': ' + moa.closedReason : '.'}</p>}
    {moa.status === 'released' && <>
      <p className="ops-oc-moa-line">{moa.releasedAt ? 'Released ' + manilaDate(moa.releasedAt) : 'Released'}{revisionLabel(moa.releaseCount) ? ' · ' + revisionLabel(moa.releaseCount) : ''}</p>
      <div className="ops-oc-proposal-actions">
        <a className="ops-btn primary" href={base + '?download=1'}><Download size={15} aria-hidden="true" />Download MOA</a>
        <a className="ops-btn" href={base} target="_blank" rel="noopener noreferrer">View MOA<span className="sr-only"> (opens in a new tab)</span><ArrowUpRight size={15} aria-hidden="true" /></a>
        {moa.canRequestRevision && <button ref={setOpenerRevision} className="ops-btn" onClick={() => setDialog('revision')}>Request an MOA revision</button>}
        {client.canArchive && <button ref={setOpenerArchive} type="button" className="ops-btn" onClick={() => setDialog('archive')}><Archive size={15} aria-hidden="true" />Move to Archives</button>}
      </div>
      {client.ownerArchivedAt && <div className="ops-oc-note ops-oc-moa-archived" role="status"><div><b>Archived · MOA completed</b><small>Moved to Archives on {manilaDate(client.ownerArchivedAt)}.</small></div>{canRestore && <button type="button" className="ops-btn" disabled={restoring} onClick={() => void restore()}><ArchiveRestore size={14} aria-hidden="true" />{restoring ? 'Restoring…' : 'Restore to My Clients'}</button>}</div>}
      {openRevision && <div className="ops-oc-note amber ops-oc-moa-revision" role="status"><b>MOA revision requested · Franchising is preparing it</b><small>Requested {manilaDate(openRevision.at)}. You keep this MOA until the new one is released.</small></div>}
      {moa.revisionRequests.length > 0 && <div className="ops-oc-moa-history"><h3 id={historyId}>MOA revision requests <span className="ops-count">{moa.revisionRequests.length}</span></h3>
        <ul className="ops-revision-history" aria-labelledby={historyId}>{moa.revisionRequests.map(r => <MoaRevisionEntry key={r.id} r={r} />)}</ul></div>}
    </>}
    {canAsk && <div className="ops-oc-proposal-actions"><button ref={setOpenerRequest} className="ops-btn primary" onClick={() => setDialog('request')}>Request MOA</button></div>}
    {dialog === 'request' && <RequestMoaDialog client={client} onClose={() => close(openerRequest)} onRequested={done} />}
    {dialog === 'cancel' && <CancelMoaDialog client={client} onClose={() => close(openerCancel)} onCancelled={done} />}
    {dialog === 'revision' && <MoaRevisionDialog client={client} onClose={() => close(openerRevision)} onRequested={done} />}
    {dialog === 'archive' && <ArchiveMoaDialog client={client} onClose={() => close(openerArchive)} onArchived={done} />}
  </div></section>;
}
