'use client';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Archive, ArrowUpRight, CheckCircle2, ChevronLeft, FileCheck2, FileText, LockKeyhole, ShieldCheck, TriangleAlert, Upload } from 'lucide-react';
import { toast } from 'sonner';
import { ageLabel, manilaTime } from '@/lib/operations/types';
import type { OwnerClient, OwnerReport } from '@/lib/operations/owner-view';
import { api, endpoint, Modal } from './operations-common';
import { manilaDate, OwnerStatus, protectionView } from './operations-owner-chip';
import { SkeletonPage } from './operations-skeleton';
import DetailsNeeded from './operations-owner-details';
import { RevisionModal } from './operations-owner-revision';
import { MoaCard } from './operations-owner-moa';
import { BorUploadModal } from './operations-owner-bor';
import type { OwnerClientWithBor } from './operations-owner-bor';

const MAX_BYTES = 7 * 1024 * 1024;
const mb = (bytes: number) => (bytes / 1024 / 1024).toFixed(1);
const reportUrl = (clientId: string, reportId: string) => endpoint + '/my-clients/' + encodeURIComponent(clientId) + '/report/' + encodeURIComponent(reportId);

function NotFound({ onBack }: { onBack: () => void }) {
  return <div className="ops-oc-page"><div className="ops-card ops-oc-empty" role="alert"><TriangleAlert size={28} aria-hidden="true" /><h1>We couldn’t find this client</h1><p>It may have been removed, or it isn’t one of your clients.</p><button className="ops-btn primary" onClick={onBack}>Back to My Clients</button></div></div>;
}

type TimelineItem = { key: string; at: string; label: string };
function timeline(client: OwnerClientWithBor): TimelineItem[] {
  const items: TimelineItem[] = [{ key: 'received', at: client.createdAt, label: 'Received' }];
  if (client.sentAt) items.push({ key: 'sent', at: client.sentAt, label: 'Released' });
  if (client.rejection) items.push({ key: 'rejected', at: client.rejection.at, label: 'Rejected' });
  if (client.bor) {
    items.push({ key: 'bor-sent', at: client.bor.at, label: 'BOR uploaded' });
    if (client.bor.status === 'approved' && client.bor.decidedAt) items.push({ key: 'bor-approved', at: client.bor.decidedAt, label: 'BOR accepted' });
    if (client.bor.status === 'rejected' && client.bor.decidedAt) items.push({ key: 'bor-rejected', at: client.bor.decidedAt, label: 'BOR not accepted' });
  }
  for (const r of client.progressReports) {
    items.push({ key: 'f' + r.id, at: r.submittedAt, label: 'Report filed' });
    if (r.status === 'approved' && r.decidedAt) { items.push({ key: 'a' + r.id, at: r.decidedAt, label: 'Report approved' }); items.push({ key: 'e' + r.id, at: r.decidedAt, label: 'Protection extended' }); }
    if (r.status === 'rejected' && r.decidedAt) items.push({ key: 'r' + r.id, at: r.decidedAt, label: 'Report rejected' });
  }
  for (const r of client.revisionRequests) { items.push({ key: 'q' + r.id, at: r.at, label: 'Revision requested' }); if (r.status === 'done' && r.doneAt) items.push({ key: 'd' + r.id, at: r.doneAt, label: 'Revised proposal released' }); if (r.status === 'closed') items.push({ key: 'c' + r.id, at: r.doneAt || r.at, label: 'Revision request closed without changes' }); }
  return items.sort((a, b) => b.at.localeCompare(a.at) || a.key.localeCompare(b.key));
}

function ReportItem({ clientId, report, focusId, now }: { clientId: string; report: OwnerReport; focusId: string; now: number }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLLIElement>(null);
  useEffect(() => { if (focusId === report.id) ref.current?.focus(); }, [focusId, report.id]);
  const long = report.summary.length > 180 || report.summary.split('\n').length > 3;
  return <li ref={ref} tabIndex={-1} id={'report-' + report.id} className={'ops-oc-report-item ' + report.status}>
    <div className="ops-oc-report-top"><b>{report.reference}</b>
      {report.status === 'pending' ? <span className="ops-client-pill warning"><LockKeyhole size={13} aria-hidden="true" />Pending review</span> : report.status === 'approved' ? <span className="ops-client-pill protected"><ShieldCheck size={13} aria-hidden="true" />Approved</span> : <span className="ops-client-pill warning"><TriangleAlert size={13} aria-hidden="true" />Rejected {manilaDate(report.decidedAt || report.submittedAt)}</span>}</div>
    <small>Filed {manilaTime(report.submittedAt)} · {ageLabel(report.submittedAt, now)}</small>
    <p className={'ops-oc-summary' + (open ? ' open' : '')}>{report.summary}</p>
    {long && <button className="ops-link" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Show less' : 'Show more'}</button>}
    {report.hasAttachment && <a className="ops-link" href={reportUrl(clientId, report.id)} target="_blank" rel="noopener noreferrer">View attachment<ArrowUpRight size={14} aria-hidden="true" /></a>}
    {report.status === 'pending' && <p className="ops-oc-note">Waiting for the Head or Supervisor.</p>}
    {report.status === 'approved' && <p className="ops-oc-note">Approved {manilaDate(report.decidedAt || report.submittedAt)} · Protection runs until {manilaDate(new Date(Date.parse(report.decidedAt || report.submittedAt) + 30 * 86400000).toISOString())}</p>}
    {report.status === 'rejected' && <p className="ops-oc-note amber">Reason: {report.rejectReason || 'No reason given.'} You can file a new report.</p>}
  </li>;
}

export function FileReportModal({ client, onClose, onFiled }: { client: OwnerClient; onClose: () => void; onFiled: (client: OwnerClient) => void }) {
  const [summary, setSummary] = useState(''), [reference, setReference] = useState(''), [file, setFile] = useState<File | null>(null), [fileError, setFileError] = useState(''), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const requestId = useRef(crypto.randomUUID());
  const pick = (picked: File | null) => {
    setFileError('');
    if (!picked) { setFile(null); return; }
    const okType = picked.type === 'application/pdf' || picked.type === 'image/png' || picked.type === 'image/jpeg' || /\.(pdf|png|jpe?g)$/i.test(picked.name) && !picked.type;
    if (!okType) { setFile(null); setFileError('Please choose a PDF or a photo.'); return; }
    if (picked.size > MAX_BYTES) { setFile(null); setFileError('This file is ' + mb(picked.size) + ' MB. The limit is 7 MB.'); return; }
    setFile(picked);
  };
  const valid = summary.trim().length >= 10 && summary.length <= 2000 && reference.trim().length >= 3 && reference.length <= 120;
  async function submit(event: React.FormEvent) {
    event.preventDefault(); if (!valid || busy) return;
    setBusy(true); setError('');
    const form = new FormData(); form.set('summary', summary.trim()); form.set('reference', reference.trim()); form.set('requestId', requestId.current); if (file) form.set('file', file);
    try {
      const result = await api<{ client: OwnerClient }>('my-clients/' + encodeURIComponent(client.id) + '/progress-report', form);
      toast.success('Report sent for review. Your protection is held until it is decided.');
      onFiled(result.client);
    } catch (e) {
      const status = (e as { status?: number }).status;
      setError(status === 429 || (status === 409 && /contact franchising/i.test((e as Error).message)) ? (e as Error).message : status === 409 ? (client.progressReports.some(r => r.status === 'pending') ? 'A report is already under review for this client.' : 'This client no longer has active protection.') : 'We couldn’t send your report. Nothing was saved. Please try again.');
    } finally { setBusy(false); }
  }
  return <Modal title="File progress report" onClose={() => { if (!busy) onClose(); }}>
    <form className="ops-pad ops-file-report" onSubmit={submit}>
      <p>Tell franchising what happened with {client.client}. Once the Head or Supervisor approves, you get 30 days from the approval date.</p>
      <label>Summary<textarea value={summary} onChange={e => setSummary(e.target.value)} rows={5} maxLength={2000} required aria-describedby="rp-sum-hint" /><span id="rp-sum-hint" className="ops-reason-hint">What did you do with this client? Meetings, calls, next steps.</span><span className="ops-char-count" aria-live="off">{summary.length} / 2000{summary.trim().length > 0 && summary.trim().length < 10 ? ' · at least 10 characters' : ''}</span></label>
      <label>Reference<input value={reference} onChange={e => setReference(e.target.value)} maxLength={120} required aria-describedby="rp-ref-hint" /><span id="rp-ref-hint" className="ops-reason-hint">An email subject, meeting title or other reference we can look up.</span></label>
      <div className="ops-file-field"><span className="ops-field-label">Attachment (optional)</span>
        {file ? <div className="ops-file-row"><FileText size={18} aria-hidden="true" /><span><b>{file.name}</b><small>{mb(file.size)} MB</small></span><button type="button" className="ops-btn" onClick={() => pick(null)}>Remove</button></div>
          : <label className="ops-btn ops-file-pick">Choose file<input type="file" accept="application/pdf,image/*" onChange={e => { pick(e.target.files?.[0] || null); e.target.value = ''; }} /></label>}
        <span className="ops-reason-hint">PDF or photo, up to 7 MB.</span>
        {fileError && <p role="alert" className="ops-client-error">{fileError}</p>}</div>
      {error && <p role="alert" className="ops-client-error">{error}</p>}
      <div className="ops-actions"><button type="button" className="ops-btn" disabled={busy} onClick={onClose}>Cancel</button><button className="ops-btn primary" disabled={busy || !valid}>{busy ? 'Sending…' : 'Send for review'}</button></div>
    </form>
  </Modal>;
}

export default function ClientPage({ id, initial, backLabel = 'My Clients', onBack, onChanged, now }: { id: string; initial?: OwnerClientWithBor; backLabel?: string; onBack: () => void; onChanged: () => void; now: number }) {
  const [fetched, setClient] = useState<OwnerClientWithBor | null>(null), [missing, setMissing] = useState(false), [error, setError] = useState(''), [fileOpen, setFileOpen] = useState(false), [revisionOpen, setRevisionOpen] = useState(false), [borOpen, setBorOpen] = useState(false), [focusId, setFocusId] = useState('');
  const reasonId = useId(), opener = useRef<HTMLButtonElement>(null), revisionOpener = useRef<HTMLButtonElement>(null), borOpener = useRef<HTMLButtonElement>(null);
  const load = useCallback(() => api<{ client: OwnerClientWithBor }>('my-clients/' + encodeURIComponent(id)).then(
    r => { setClient(r.client); setError(''); setMissing(false); },
    e => { if ((e as { status?: number }).status === 404) setMissing(true); else setError((e as Error).message); }), [id]);
  useEffect(() => { void load(); }, [load]);
  const client = fetched && (!initial || fetched.lastActivityAt >= initial.lastActivityAt) ? fetched : initial || null;
  const events = useMemo(() => client ? timeline(client) : [], [client]);
  if (missing) return <NotFound onBack={onBack} />;
  if (!client) return error ? <div className="ops-oc-page"><p className="ops-message amber" role="alert">We couldn’t load this client. Check your connection and try again. <button className="ops-btn" onClick={() => void load()}>Try again</button></p></div> : <div className="ops-oc-page"><SkeletonPage label="Loading client…" tiles={3} /></div>;
  // Held by another agent ("Already protected") or closed: no protection or proposal is coming for this request (PO 2026-12-13 wording).
  const heldByOther = client.status === 'Already protected', rejectedClient = client.status === 'Rejected', transferredClient = client.status === 'Transferred', closedClient = rejectedClient || transferredClient || client.status === 'Closed';
  const openRevision = client.revisionRequests.find(r => r.status === 'open'), view = protectionView(client, now), pending = client.progressReports.some(r => r.status === 'pending');
  const active = !!client.protection && view.tone !== 'expired' && view.tone !== 'neutral';
  const since = Math.max(Date.parse(client.protection?.startedAt || '') || 0, ...client.progressReports.filter(r => r.status === 'approved').map(r => Date.parse(r.decidedAt || '') || 0));
  const blocked = client.progressReports.filter(r => r.status === 'rejected' && (Date.parse(r.decidedAt || r.submittedAt) || 0) >= since).length >= 2;
  const canFile = !pending && active && !blocked;
  const reason = blocked ? 'Contact franchising before filing again.' : pending ? 'You already have a report under review. You can file another after it is decided.' : !active ? 'You can file a progress report only while a client has active protection.' : '';
  const open = () => { if (canFile) setFileOpen(true); };
  const proposalHref = endpoint + '/my-clients/' + encodeURIComponent(client.id) + '/proposal';
  const days = view.days;
  const fileButton = <button ref={opener} className="ops-btn primary" aria-disabled={!canFile} aria-describedby={reason ? reasonId : undefined} onClick={open}><FileText size={16} aria-hidden="true" />File progress report</button>;
  const panelCls = 'ops-card ops-client-protection' + (view.tone === 'held' ? ' held' : view.tone === 'urgent' ? ' urgent due' : view.tone === 'warning' ? ' due' : view.tone === 'expired' ? ' archived' : '');
  return <div className="ops-oc-page ops-oc-client">
    <button className="ops-link ops-oc-back" onClick={onBack}><ChevronLeft size={16} aria-hidden="true" />{backLabel}</button>
    <header className="ops-oc-heading"><div><h1>{client.client}</h1><OwnerStatus value={client.status} />{!client.mine && client.submittedBy && <small className="ops-oc-by">Submitted by {client.submittedBy}{client.branch ? ' · ' + client.branch : ''}. You can act on it as their Division Head.</small>}</div>{client.hasSentProposal && <a className="ops-btn ops-oc-desktop-only" href={proposalHref} target="_blank" rel="noopener noreferrer">Open released proposal<ArrowUpRight size={15} aria-hidden="true" /></a>}</header>
    {error && <p className="ops-message amber" role="alert">We couldn’t refresh this client. <button className="ops-btn" onClick={() => void load()}>Try again</button></p>}
    <div className="ops-oc-grid">
      <div className="ops-oc-main">
        {client.rejection && <section className="ops-card ops-oc-bor rejected" aria-label="Rejection reason"><div className="ops-card-head"><h2><TriangleAlert size={18} aria-hidden="true" /><span>Request rejected</span></h2></div><div className="ops-pad"><p className="ops-oc-bor-meta"><span>Decided {manilaDate(client.rejection.at)}</span></p><blockquote className="ops-oc-note-quote ops-oc-bor-reason"><small>Reason</small><p>{client.rejection.reason || 'No reason given.'}</p></blockquote></div></section>}
        {client.bor?.status === 'approved' && <section className="ops-message green ops-oc-bor-approved" role="status" aria-label="BOR status"><CheckCircle2 size={20} aria-hidden="true" /><div><b>BOR accepted: this client is now yours</b></div></section>}
        {client.bor?.status === 'pending' && <section className="ops-card ops-oc-bor pending" aria-label="BOR status"><div className="ops-card-head"><h2><FileCheck2 size={18} aria-hidden="true" /><span>BOR sent · Franchising is checking it</span></h2></div><div className="ops-pad"><p className="ops-oc-bor-meta"><span>Reference: <b>{client.bor.reference}</b></span><span>Sent {manilaDate(client.bor.at)}</span></p><p className="ops-oc-muted">A Head or Supervisor approves the agent change, and you&apos;ll see the result here.</p></div></section>}
        {client.bor?.status === 'rejected' && <section className="ops-card ops-oc-bor rejected" aria-label="BOR status"><div className="ops-card-head"><h2><TriangleAlert size={18} aria-hidden="true" /><span>BOR not accepted</span></h2></div><div className="ops-pad"><p className="ops-oc-bor-meta"><span>Reference: <b>{client.bor.reference}</b></span><span>Decided {manilaDate(client.bor.decidedAt || client.bor.at)}</span></p><blockquote className="ops-oc-note-quote ops-oc-bor-reason"><small>Reason</small><p>{client.bor.reason || 'No reason given.'}</p></blockquote>{client.canUploadBor && <button ref={borOpener} className="ops-btn primary" onClick={() => setBorOpen(true)}><Upload size={16} aria-hidden="true" />Upload BOR letter</button>}</div></section>}
        {!client.bor && client.canUploadBor && <section className="ops-card ops-oc-bor held" aria-label="BOR upload"><div className="ops-card-head"><h2><TriangleAlert size={18} aria-hidden="true" /><span>Held by another agent</span></h2></div><div className="ops-pad"><p>If the client signed a Broker of Record (BOR) letter for you, upload it so Franchising can check it and request an agent change.</p><button ref={borOpener} className="ops-btn primary" onClick={() => setBorOpen(true)}><Upload size={16} aria-hidden="true" />Upload BOR letter</button></div></section>}
        <DetailsNeeded client={client} onReload={() => void load()} onSent={next => { setClient(next); onChanged(); }} />
        <section className={panelCls} aria-label="Protection">
          <div className="ops-client-protection-main"><span className="ops-client-shield" aria-hidden="true">{view.tone === 'expired' ? <Archive size={25} /> : view.tone === 'held' ? <LockKeyhole size={25} /> : <ShieldCheck size={25} />}</span>
            <div className="ops-client-agent"><span>Protection</span>
              <b>{!client.protection ? 'Protection not started' : view.tone === 'held' ? 'Held — report under review' : view.tone === 'expired' ? 'Protection ended on ' + manilaDate(client.protection.expiresAt) : 'Protected until ' + manilaDate(client.protection.expiresAt)}</b></div>
            {client.protection && view.tone !== 'expired' && view.tone !== 'held' && <div className="ops-client-countdown" role="timer" aria-label={days + ' days of protection left'}><strong>{days}</strong><span>{days === 1 ? 'day left' : 'days left'}</span></div>}</div>
          {client.protection && view.tone !== 'expired' && <div className="ops-client-meter" aria-hidden="true"><i style={{ width: Math.min(100, days / 30 * 100) + '%' }} /></div>}
          <div className="ops-oc-panel-notes">
            {!client.protection && <p>{heldByOther ? 'Another agent holds this client, so protection can’t start for yours unless Franchising accepts a BOR.' : transferredClient ? 'This client was transferred to another agent, so protection has ended.' : closedClient ? 'This request was rejected, so protection won’t start.' : 'Protection starts when Franchising asks you for details or releases the proposal.'}</p>}
            {view.tone === 'held' && <p><b>Held — report under review.</b> Your protection is paused while the Head or Supervisor reviews your progress report. You will be notified of the decision.</p>}
            {view.tone === 'expired' && <p><b>Protection ended on {manilaDate(client.protection!.expiresAt)}.</b> Ask franchising if you want to protect this client again.</p>}
            {view.tone === 'warning' && <p>Protection ends soon. File a progress report to extend it by 30 days.</p>}
            {view.tone === 'urgent' && <><p><b>Protection ends in {days <= 0 ? 'less than a day' : days + ' day' + (days === 1 ? '' : 's')}.</b> File a progress report now.</p>{fileButton}</>}
            {client.protection && <p className="ops-oc-muted">An approved report gives you 30 days from the approval date.</p>}
          </div>
        </section>
        <section className="ops-card ops-oc-proposal" aria-label="Proposal"><div className="ops-card-head"><h2>Proposal</h2></div><div className="ops-pad">
          {client.hasSentProposal ? <><p>Released {manilaDate(client.sentAt!)}</p><div className="ops-oc-proposal-actions"><a className="ops-btn primary" href={proposalHref} target="_blank" rel="noopener noreferrer">Open released proposal<ArrowUpRight size={15} aria-hidden="true" /></a>{client.canRequestRevision && <button ref={revisionOpener} className="ops-btn" onClick={() => setRevisionOpen(true)}>Request a revision</button>}</div><small className="ops-oc-muted">Opens in a new tab</small>
          {(client.moa.status === 'requested' || client.moa.status === 'released') && !client.canRequestRevision && <p className="ops-oc-muted ops-oc-proposal-lock">{client.moa.status === 'released' ? 'The proposal is final now that the MOA is released.' : 'The proposal is final once an MOA is requested.'}</p>}
          {openRevision && client.status === 'Revision requested' && <p className="ops-oc-note amber" role="status">Revision requested {manilaDate(openRevision.at)}. You keep this proposal until the new one is released.</p>}</>
            : <p>{heldByOther ? 'No proposal is prepared while another agent holds this client.' : transferredClient ? 'No proposal: this client was transferred to another agent.' : closedClient ? 'No proposal: this request was rejected.' : 'Your proposal isn’t ready yet. You’ll get a notification when it is released.'}</p>}</div></section>
        <MoaCard client={client} onUpdated={next => { setClient({ ...client, ...next }); onChanged(); }} />
        {client.revisionRequests.length > 0 && <section className="ops-card ops-oc-revisions" aria-label="Revision requests"><div className="ops-card-head"><h2>Revision requests <span className="ops-count">{client.revisionRequests.length}</span></h2></div><div className="ops-pad">
          <ul className="ops-revision-history">{client.revisionRequests.map(r => <li key={r.id}><b>{r.items.map(i => i.key === 'template' && r.template ? i.label + ': ' + r.template : i.label).join(', ')}</b><span>{r.note}</span>
            <small>{r.status === 'lapsed' ? 'Asked ' + manilaDate(r.at) + ' · not carried out, the client is no longer protected' : r.status === 'open' ? 'Open since ' + manilaDate(r.at) + ' · waiting for the new version' : r.status === 'closed' ? 'Asked ' + manilaDate(r.at) + ' · closed without changes ' + manilaDate(r.doneAt || r.at) : 'Asked ' + manilaDate(r.at) + ' · done ' + manilaDate(r.doneAt || r.at)}</small>{r.status === 'closed' && r.closedReason && <small className="ops-revision-closed">Franchising’s reason: {r.closedReason}</small>}</li>)}</ul></div></section>}
        <section className="ops-card ops-oc-reports" aria-label="Progress reports"><div className="ops-card-head"><h2>Progress reports <span className="ops-count">{client.progressReports.length}</span></h2>{view.tone !== 'urgent' && fileButton}</div><div className="ops-pad">
          {reason && <p id={reasonId} className="ops-oc-note">{reason}</p>}
          {client.progressReports.length ? <ul className="ops-oc-report-list">{client.progressReports.map(r => <ReportItem key={r.id} clientId={client.id} report={r} focusId={focusId} now={now} />)}</ul> : <p>No progress reports yet.</p>}</div></section>
      </div>
      <aside className="ops-oc-side"><section className="ops-card" aria-label="Progress"><div className="ops-card-head"><h2>Progress</h2></div><ol className="ops-timeline">{events.map(e => <li key={e.key}><b>{e.label}</b><small>{manilaTime(e.at)} · {ageLabel(e.at, now)}</small></li>)}</ol></section></aside>
    </div>
    {borOpen && <BorUploadModal client={client} onClose={() => { setBorOpen(false); setTimeout(() => borOpener.current?.focus(), 0); }} onSent={next => { setClient(next); setBorOpen(false); onChanged(); }} />}
    {revisionOpen && <RevisionModal client={client} onClose={() => { setRevisionOpen(false); setTimeout(() => revisionOpener.current?.focus(), 0); }} onRequested={next => { setClient(next); setRevisionOpen(false); onChanged(); }} />}
    {fileOpen && <FileReportModal client={client} onClose={() => { setFileOpen(false); setTimeout(() => opener.current?.focus(), 0); }} onFiled={next => { const before = new Set(client.progressReports.map(r => r.id)); setClient(next); setFileOpen(false); setFocusId(next.progressReports.find(r => !before.has(r.id))?.id || ''); onChanged(); }} />}
  </div>;
}
