'use client';
// One progress report with everything needed to decide it (PO 2026-12-12): the report and its attachment, the client and who filed it, the
// protection, the released proposal and earlier reports, with Approve / Reject at the bottom. Opened from Approval Queue and from the inquiry.
import { useCallback, useEffect, useId, useState } from 'react';
import { ArrowLeft, ArrowRight, ArrowUpRight, CheckCircle2, FileText, LockKeyhole, RefreshCw, TriangleAlert, X } from 'lucide-react';
import { toast } from 'sonner';
import { manilaTime, reportStatus } from '@/lib/operations/types';
import type { InquiryRecord, Staff, Submission } from '@/lib/operations/types';
import { canDecideProgressReport } from '@/lib/operations/permissions';
import { api, endpoint, filedByDetail, Modal, staffName } from './operations-common';
import './operations-report-review.css';

const DAY = 86400000;
const manilaDate = (value: string | number) => new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'Asia/Manila' }).format(new Date(value));
const released = (record: InquiryRecord): Submission | undefined => [...record.submissions].reverse().find(item => !!item.delivery);

export default function ReportReviewPanel({ inquiryId, reportId, user, users, now, position, onPrevious, onNext, onClose, onDecided, onOpenInquiry }: {
  inquiryId: string; reportId: string; user: Staff; users: Staff[]; now: number;
  /** 1-based place in the queue, for "2 of 5"; leave out when opened from the inquiry. */ position?: { index: number; total: number };
  onPrevious?: () => void; onNext?: () => void; onClose: () => void;
  /** After a decision (or when someone else already decided): the caller refreshes and moves on. */ onDecided: (inquiry?: InquiryRecord) => void;
  onOpenInquiry?: (id: string) => void;
}) {
  const [record, setRecord] = useState<InquiryRecord | null>(null), [error, setError] = useState(''), [attempt, setAttempt] = useState(0);
  const [mode, setMode] = useState<'idle' | 'approve' | 'reject'>('idle'), [reason, setReason] = useState(''), [busy, setBusy] = useState(false), [decideError, setDecideError] = useState('');
  const reasonId = useId();
  useEffect(() => {
    let active = true; // the caller keys this panel by report, so moving to another report starts from a clean state
    api<{ inquiry: InquiryRecord }>('inquiries/' + encodeURIComponent(inquiryId)).then(r => { if (active) setRecord(r.inquiry); }).catch(e => { if (active) setError((e as Error).message || 'We couldn’t load this report.'); });
    return () => { active = false; };
  }, [inquiryId, reportId, attempt]);
  // Arrow keys move through the queue when nothing is being typed.
  const onKey = useCallback((event: KeyboardEvent) => {
    if (busy || mode !== 'idle' || (event.target as HTMLElement)?.closest('input,textarea,select,[contenteditable="true"]')) return;
    if (event.key === 'ArrowRight' && onNext) { event.preventDefault(); onNext(); }
    if (event.key === 'ArrowLeft' && onPrevious) { event.preventDefault(); onPrevious(); }
  }, [busy, mode, onNext, onPrevious]);
  useEffect(() => { window.addEventListener('keydown', onKey); return () => window.removeEventListener('keydown', onKey); }, [onKey]);

  const report = record?.progressReports?.find(item => item.id === reportId);
  const status = report ? reportStatus(report) : undefined, pending = status === 'pending', canDecide = pending && canDecideProgressReport(user);
  const title = record ? (record.fields.company || record.id) : 'Progress report';
  async function decide(action: 'approve' | 'reject') {
    if (!record || !report) return;
    setBusy(true); setDecideError('');
    try {
      const result = await api<{ inquiry: InquiryRecord }>('inquiries/' + encodeURIComponent(record.id) + '/progress-report/' + encodeURIComponent(report.id) + '/decision', action === 'approve' ? { action } : { action, reason: reason.trim() });
      toast.success(action === 'approve' ? 'Report approved. Protection runs until ' + (result.inquiry.protection ? manilaDate(result.inquiry.protection.expiresAt) : manilaDate(Date.now() + 30 * DAY)) + '.' : 'Report rejected. ' + (ownerName || 'The Division Head or SOA') + ' can see your reason.');
      onDecided(result.inquiry);
    } catch (e) {
      const statusCode = (e as { status?: number }).status, message = (e as Error).message;
      if (statusCode === 409) { toast.error(/decided/i.test(message) ? 'Another approver already decided this report.' : message); onDecided(); return; }
      setDecideError(message || 'We couldn’t save the decision. Please try again.');
    } finally { setBusy(false); }
  }

  const owner = record?.ownerId ? users.find(person => person.id === record.ownerId) : undefined;
  const ownerName = owner?.name || (record?.ownerId ? staffName(users, record.ownerId) : '');
  const filer = report ? users.find(person => person.id === (report.submittedBy || report.recordedBy)) : undefined;
  const protection = record?.protection, expiry = protection ? Date.parse(protection.expiresAt) : 0, ended = !!expiry && expiry <= now;
  const daysLeftAtFiling = report && expiry ? Math.max(0, Math.ceil((expiry - Date.parse(report.recordedAt)) / DAY)) : 0;
  const proposal = record ? released(record) : undefined;
  const earlier = (record?.progressReports || []).filter(item => item.id !== reportId).slice().reverse();
  const attachmentUrl = report?.attachment ? endpoint + '/file/' + encodeURIComponent(inquiryId) + '/progress?report=' + encodeURIComponent(reportId) : '';
  const isImage = !!report?.attachment && /^image\//.test(report.attachment.mime), isPdf = report?.attachment?.mime === 'application/pdf';

  return <Modal title={'Progress report · ' + title} drawer onClose={() => { if (!busy) onClose(); }}>
    <div className="ops-report-review">
      <header className="ops-rr-head">
        <p className="ops-rr-sub">{record ? record.id + (record.fields.division ? ' · ' + record.fields.division : '') + (record.fields.branch ? ' · ' + record.fields.branch : '') : 'Loading…'}{position ? ' · Report ' + position.index + ' of ' + position.total : ''}</p>
        {report && <span className={'ops-client-pill ' + (pending ? 'warning held' : status === 'approved' ? 'protected' : 'duplicate')}>{pending ? <><LockKeyhole size={13} aria-hidden="true" />Held{expiry ? ' · ' + daysLeftAtFiling + ' days were left' : ''}</> : status === 'approved' ? 'Approved' : 'Rejected'}</span>}
      </header>
      {error ? <div className="ops-rr-state" role="alert"><p>{error}</p><button className="ops-btn" onClick={() => { setError(''); setAttempt(n => n + 1); }}><RefreshCw size={15} aria-hidden="true" />Try again</button></div>
        : !record ? <div className="ops-rr-state" aria-busy="true"><span role="status">Loading the report…</span></div>
          : !report ? <div className="ops-rr-state" role="alert"><p>This report is no longer on the inquiry.</p></div>
            : <div className="ops-rr-body">
              <section className="ops-rr-main" aria-label="The report">
                <dl className="ops-rr-facts">
                  <div><dt>Filed by</dt><dd>{filer ? filer.name + ' · ' + filedByDetail(filer) : staffName(users, report.submittedBy || report.recordedBy)}<small>{manilaTime(report.recordedAt)}</small></dd></div>
                  <div><dt>Date of the update</dt><dd>{manilaTime(report.sentAt)}</dd></div>
                  <div><dt>Reference</dt><dd>{report.reference || 'None given'}</dd></div>
                </dl>
                <h3>What happened</h3>
                <p className="ops-rr-summary">{report.summary}</p>
                {status === 'rejected' && <p className="ops-message amber" role="note"><TriangleAlert size={16} aria-hidden="true" />Rejected by {staffName(users, report.decidedBy || '')}{report.decidedAt ? ' on ' + manilaTime(report.decidedAt) : ''}: {report.rejectReason}</p>}
                {report.attachment ? <figure className="ops-rr-attachment">
                  <figcaption><FileText size={15} aria-hidden="true" />{report.attachment.filename}<a className="ops-link" href={attachmentUrl} target="_blank" rel="noopener noreferrer">Download<ArrowUpRight size={14} aria-hidden="true" /></a></figcaption>
                  {isImage ? <img src={attachmentUrl + '&inline=1'} alt={'Attachment: ' + report.attachment.filename} />
                    : isPdf ? <iframe src={attachmentUrl + '&inline=1'} title={'Attachment: ' + report.attachment.filename} /> : null}
                </figure> : <p className="ops-muted">No attachment.</p>}
              </section>
              <aside className="ops-rr-side" aria-label="Client and proposal">
                <section><h3>Client</h3><dl className="ops-rr-facts">
                  <div><dt>Account</dt><dd>{record.fields.company || 'Not supplied'}</dd></div>
                  <div><dt>Filed by</dt><dd>{owner ? owner.name : ownerName || 'Not linked'}{owner && <small>{filedByDetail(owner)}</small>}</dd></div>
                  <div><dt>Agent</dt><dd>{record.fields.agentName || 'Not supplied'}{record.fields.agentPhone && <small>{record.fields.agentPhone}</small>}</dd></div>
                  <div><dt>Client contact</dt><dd>{record.fields.contactName || record.fields.addressee || 'Not supplied'}</dd></div>
                </dl>{onOpenInquiry && <button className="ops-link" onClick={() => onOpenInquiry(record.id)}>Open inquiry<ArrowUpRight size={14} aria-hidden="true" /></button>}</section>
                <section><h3>Protection</h3><dl className="ops-rr-facts">
                  <div><dt>Started</dt><dd>{protection ? manilaDate(protection.startedAt) : 'Not started'}</dd></div>
                  <div><dt>{ended ? 'Ended' : 'Ends'}</dt><dd>{protection ? manilaDate(protection.expiresAt) : '—'}</dd></div>
                </dl>{pending && <p className="ops-rr-note">{ended ? 'Protection has passed its end while this report waits. Approving restarts 30 days from today; rejecting ends it.' : 'Held while this report waits. Approving restarts 30 days from today.'}</p>}</section>
                <section><h3>Released proposal</h3>{proposal ? <><dl className="ops-rr-facts">
                  <div><dt>Plan</dt><dd>{proposal.generated.attached ? 'Attached PDF · ' : ''}{proposal.generated.templateName || 'Proposal'}</dd></div>
                  <div><dt>Version</dt><dd>v{proposal.version} · released {proposal.delivery ? manilaDate(proposal.delivery.at) : ''}</dd></div>
                  <div><dt>Approved by</dt><dd>{proposal.decision ? staffName(users, proposal.decision.actorId) : '—'}</dd></div>
                </dl><a className="ops-btn secondary" href={endpoint + '/file/' + encodeURIComponent(record.id) + '/pdf?version=' + proposal.version + '&package=' + encodeURIComponent(proposal.generated.id)} target="_blank" rel="noopener noreferrer"><FileText size={15} aria-hidden="true" />Open proposal PDF</a></> : <p className="ops-muted">No proposal released yet.</p>}</section>
                <section><h3>Earlier reports</h3>{earlier.length ? <ul className="ops-rr-earlier">{earlier.map(item => { const s = reportStatus(item); return <li key={item.id}><span className={'ops-client-pill ' + (s === 'approved' ? 'protected' : s === 'rejected' ? 'duplicate' : 'warning')}>{s === 'approved' ? 'Approved' : s === 'rejected' ? 'Rejected' : 'Pending'}</span><span>{manilaDate(item.recordedAt)} · {item.summary}</span>{s === 'rejected' && item.rejectReason && <small>Reason: {item.rejectReason}</small>}</li>; })}</ul> : <p className="ops-muted">None.</p>}</section>
              </aside>
            </div>}
      <footer className="ops-rr-foot">
        {position && <div className="ops-rr-nav"><button className="ops-btn" disabled={!onPrevious || busy} onClick={onPrevious} aria-label="Previous report"><ArrowLeft size={16} aria-hidden="true" /></button><span>{position.index} of {position.total}</span><button className="ops-btn" disabled={!onNext || busy} onClick={onNext} aria-label="Next report"><ArrowRight size={16} aria-hidden="true" /></button></div>}
        {canDecide && mode === 'idle' && <div className="ops-rr-actions"><button className="ops-btn danger" onClick={() => { setMode('reject'); setDecideError(''); }}><X size={16} aria-hidden="true" />Reject</button><button className="ops-btn primary" onClick={() => { setMode('approve'); setDecideError(''); }}><CheckCircle2 size={16} aria-hidden="true" />Approve</button></div>}
        {canDecide && mode === 'approve' && <div className="ops-rr-confirm" role="group" aria-label="Approve this report"><p>Protection for {title} will run 30 days from today, until {manilaDate(now + 30 * DAY)}. {ownerName || 'The Division Head or SOA'} is notified.</p>
          <div className="ops-rr-actions"><button className="ops-btn" disabled={busy} onClick={() => setMode('idle')}>Back</button><button className="ops-btn primary" disabled={busy} onClick={() => void decide('approve')}>{busy ? 'Approving…' : 'Approve report'}</button></div></div>}
        {canDecide && mode === 'reject' && <form className="ops-rr-confirm" onSubmit={event => { event.preventDefault(); if (reason.trim().length >= 5) void decide('reject'); }}>
          <label htmlFor={reasonId}>Reason (shown to {ownerName || 'the Division Head or SOA'})</label>
          <textarea id={reasonId} value={reason} onChange={e => setReason(e.target.value)} rows={3} maxLength={500} required autoFocus />
          <div className="ops-rr-actions"><span className="ops-char-count">{reason.length} / 500{reason.trim().length > 0 && reason.trim().length < 5 ? ' · at least 5 characters' : ''}</span><button type="button" className="ops-btn" disabled={busy} onClick={() => setMode('idle')}>Back</button><button className="ops-btn danger" disabled={busy || reason.trim().length < 5}>{busy ? 'Rejecting…' : 'Reject report'}</button></div></form>}
        {decideError && <p role="alert" className="ops-client-error">{decideError}</p>}
      </footer>
    </div>
  </Modal>;
}
