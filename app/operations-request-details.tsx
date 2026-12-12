'use client';
import { useId, useState } from 'react';
import { CheckCircle2, Info, TriangleAlert } from 'lucide-react';
import { toast } from 'sonner';
import { DETAIL_ITEMS, UNIT_LABEL, detailLabel, isNotApplicable, missingDetailKeys, openDetailsRequest } from '@/lib/operations/detail-items';
import { ageLabel, manilaTime } from '@/lib/operations/types';
import type { ClientState, FormFields, InquiryRecord, Staff } from '@/lib/operations/types';
import { Modal, staffName } from './operations-common';
import './operations-request-details.css';

// "Request missing details" (PO 2026-12-10): staff tick what they need, the owning Division Head / SOA answers a small form in My Clients.
// No email is sent. One request is open at a time; sending again replaces it and the audit history keeps the earlier one.

const ROLE = { DivisionHead: 'Division Head', SOA: 'SOA' } as Record<string, string>;
const GROUPS = [...new Set(DETAIL_ITEMS.map(item => item.group))];

export function RequestDetailsModal({ record, fields, state, users, editable, onClose, onLinkOwner, send }: {
  record: InquiryRecord; fields: FormFields; state: ClientState; users: Staff[]; editable: boolean;
  onClose: () => void; onLinkOwner: () => void; send: (items: string[], note: string) => Promise<void>;
}) {
  const open = openDetailsRequest(record), unit = !!state.unit;
  const owner = record.ownerId ? users.find(person => person.id === record.ownerId) : undefined;
  const ownerName = owner?.name || (record.ownerId ? staffName(users, record.ownerId) : '');
  const [picked, setPicked] = useState<string[]>(() => [...new Set([...(open?.items || []), ...(unit ? ['company'] : [])])]);
  const [note, setNote] = useState(open?.note || ''), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const countId = useId(), unitHint = useId(), noteHint = useId();
  const missing = missingDetailKeys(record, fields, picked);
  const toggle = (key: string, on: boolean) => setPicked(previous => on ? [...new Set([...previous, key])] : previous.filter(item => item !== key));
  const items = DETAIL_ITEMS.filter(item => picked.includes(item.key)).map(item => item.key);
  async function submit(event: React.FormEvent) {
    event.preventDefault(); if (!items.length || busy || !editable || !owner) return;
    setBusy(true); setError('');
    try {
      await send(items, note.trim());
      toast.success('Request sent to ' + ownerName + '. They will see it in My Clients.');
      onClose();
    } catch (e) {
      const status = (e as { status?: number }).status, message = (e as Error).message;
      setError(status === undefined ? 'We couldn’t confirm it was sent. Check the inquiry, then try again.' : message);
      setBusy(false);
    }
  }
  return <Modal title="Request missing details" wide onClose={() => { if (!busy) onClose(); }}>
    {!owner ? <div className="ops-pad ops-reqd-none">
      <p className="ops-message amber" role="note"><TriangleAlert size={18} aria-hidden="true" /><span><b>Link this inquiry to a Division Head or SOA first.</b> Details are asked for in the app, so it needs the Division Head or SOA who filed it.</span></p>
      <div className="ops-actions"><button className="ops-btn" onClick={onClose}>Close</button><button className="ops-btn primary" onClick={onLinkOwner}>Link the Division Head or SOA</button></div>
    </div> : <form onSubmit={submit}>
      <div className="ops-pad ops-reqd-body">
        <p className="ops-reqd-owner">Goes to <b>{owner.name}</b>{owner.division ? ' · ' + owner.division : ' · ' + (ROLE[owner.role] || owner.role)} in their portal.</p>
        <p>Tick what you need. They see a form in My Clients with only these items. No email is sent.</p>
        {open && <p className="ops-reqd-note" role="note"><Info size={16} aria-hidden="true" />You already asked {ownerName} for {open.items?.length || 0} {(open.items?.length || 0) === 1 ? 'item' : 'items'} on {manilaTime(open.updatedAt || open.at)}. Sending again replaces that request. The earlier one stays in the history.</p>}
        {missing.length > 0 && <button type="button" className="ops-link ops-reqd-all" onClick={() => setPicked(previous => [...new Set([...previous, ...missing])])}>Tick all missing</button>}
        {GROUPS.map(group => <fieldset className="ops-reqd-group" key={group}><legend>{group}</legend>
          <div className="ops-reqd-grid">{DETAIL_ITEMS.filter(item => item.group === group).map(item => {
            const value = (fields[item.key] || '').trim(), na = isNotApplicable(record, fields, item.key), locked = item.key === 'company' && unit, label = locked ? UNIT_LABEL : item.label;
            return <label className="ops-check ops-reqd-item" key={item.key}>
              <input type="checkbox" checked={picked.includes(item.key)} disabled={locked || busy || !editable} aria-describedby={locked ? unitHint : undefined} onChange={e => toggle(item.key, e.target.checked)} />
              <span><span className="ops-reqd-label">{label}</span>
                {value ? <small title={value}>Now: {value}</small> : na ? <small title="N/A from the Division Head or SOA">N/A from the Division Head or SOA</small> : <small>Not supplied <span className="ops-review-missing">Missing</span></small>}
                {locked && <small id={unitHint}>Needed to clear Unit not specified.</small>}</span>
            </label>;
          })}</div></fieldset>)}
        <label className="ops-reqd-notebox">Note for the agent (optional)<textarea rows={3} maxLength={1000} value={note} disabled={busy || !editable} onChange={e => setNote(e.target.value)} aria-describedby={noteHint} /></label>
        <span id={noteHint} className="ops-reason-hint">The agent sees this above the form. For example: please confirm which office signs the proposal.</span>
        <p id={countId} className="ops-reqd-count" aria-live="polite">{items.length ? items.length + (items.length === 1 ? ' item selected' : ' items selected') : 'Tick at least one item.'}</p>
        {error && <p className="ops-message amber" role="alert">{error}</p>}
      </div>
      <div className="ops-pad ops-reqd-foot ops-actions"><button type="button" className="ops-btn" disabled={busy} onClick={onClose}>Cancel</button><button className="ops-btn primary" disabled={!items.length || busy || !editable} aria-describedby={countId}>{busy ? 'Sending…' : open ? 'Send updated request' : 'Send request'}</button></div>
    </form>}
  </Modal>;
}

/** Replaces the "Need more information?" line while an in-app request is open, and says so once it was answered. */
export function DetailsWaiting({ record, users, unit, editable, busy, onChange }: { record: InquiryRecord; users: Staff[]; unit: boolean; editable: boolean; busy: boolean; onChange: () => void }) {
  const open = openDetailsRequest(record);
  const last = [...record.detailRequests].reverse().find(item => item.channel === 'app');
  if (open) {
    const asked = open.updatedAt || open.at, who = staffName(users, open.ownerId || record.ownerId || '');
    return <div className="ops-form-followup needs-details ops-reqd-waiting"><div>
      <p><b>Waiting for agent details</b></p>
      <span>Asked {who} on {manilaTime(asked)} ({ageLabel(asked)}) by {staffName(users, open.actorId)}.</span>
      <ul className="ops-reqd-chips" aria-label="Items asked for">{(open.items || []).map(key => <li className="ops-reqd-chip" key={key}>{detailLabel(key, unit)}</li>)}</ul>
      {open.note && <span className="ops-reqd-says">Note: {open.note}</span>}
    </div>{editable && <button className="ops-btn secondary" disabled={busy} onClick={onChange}>Change request</button>}</div>;
  }
  if (last?.answeredAt) {
    const labels = Object.keys(last.answers || {}).map(key => detailLabel(key));
    return <div className="ops-form-followup ops-reqd-answered" role="status"><CheckCircle2 size={18} aria-hidden="true" /><div>
      <p><b>{staffName(users, last.answeredBy || last.ownerId || '')} sent the details on {manilaTime(last.answeredAt)}.</b></p>
      <span>{labels.length ? 'Updated: ' + labels.join(', ') + '. ' : ''}The original answers stay in the history.</span></div></div>;
  }
  return null;
}
