'use client';
import { useEffect, useRef, useState } from 'react';
import { CheckCircle2, TriangleAlert } from 'lucide-react';
import { toast } from 'sonner';
import { UNIT_LABEL } from '@/lib/operations/detail-items';
import type { OwnerClient } from '@/lib/operations/owner-view';
import { api } from './operations-common';

// "Details needed": franchising asked the Division Head / SOA for a few details in the app (no email). One field per requested item,
// prefilled with what is on file. The answer updates the form and returns the inquiry to staff.

type Item = { key: string; label: string; value: string };
const AREA = new Set(['address', 'hospitals', 'dental']);
const SECTORS = ['Government', 'DepEd', 'Private'];
const UNIT_EXAMPLE = 'Add the unit or office, for example DOST Region IV-A.';
const isUnit = (item: Item) => item.key === 'company' && item.label === UNIT_LABEL;

export default function DetailsNeeded({ client, onSent, onReload }: { client: OwnerClient; onSent: (next: OwnerClient) => void; onReload: () => void }) {
  const request = client.detailsRequest;
  const [values, setValues] = useState<Record<string, string>>({}), [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false), [problem, setProblem] = useState<{ text: string; reload?: boolean } | null>(null), [sent, setSent] = useState<string | null>(null), [closed, setClosed] = useState(false);
  const panel = useRef<HTMLDivElement>(null), form = useRef<HTMLFormElement>(null);
  // `sent` remembers which request was answered; a new request (other askedAt or revision) shows a fresh form.
  const requestKey = request ? request.askedAt + '|' + request.revision : '';
  const showSent = sent !== null && (!request || requestKey === sent);
  useEffect(() => { if (showSent) panel.current?.focus(); }, [showSent]);
  if (showSent) return <section className="ops-card ops-oc-details" aria-label="Details sent"><div className="ops-oc-sent" ref={panel} tabIndex={-1} role="status"><CheckCircle2 size={22} aria-hidden="true" /><div><h2>Details sent</h2><p>Franchising has them and will carry on with {client.client}. We will tell you if anything else is needed.</p></div></div></section>;
  if (!request) return closed ? <section className="ops-card ops-oc-details" aria-label="Details needed"><p className="ops-message amber ops-pad" role="alert">This request is no longer open.</p></section> : null;
  const items: Item[] = request.items, valueOf = (item: Item) => values[item.key] ?? item.value;
  const onBehalf = !client.mine && !!client.submittedBy;

  function check(): Record<string, string> {
    const found: Record<string, string> = {};
    for (const item of items) {
      const value = valueOf(item).trim();
      if (!value) found[item.key] = 'Please fill this in.';
      else if (isUnit(item) && value.toLowerCase() === item.value.trim().toLowerCase()) found[item.key] = UNIT_EXAMPLE;
    }
    return found;
  }
  async function submit(event: React.FormEvent) {
    event.preventDefault(); if (busy || !request) return;
    const found = check(); setErrors(found); setProblem(null);
    const first = items.find(item => found[item.key]);
    if (first) { form.current?.querySelector<HTMLElement>('[name="' + first.key + '"]')?.focus(); return; }
    setBusy(true);
    try {
      const result = await api<{ client: OwnerClient }>('owner-details', { inquiryId: client.id, revision: request.revision, answers: Object.fromEntries(items.map(item => [item.key, valueOf(item).trim()])) });
      toast.success('Details sent to franchising.');
      setSent(requestKey); onSent(result.client);
    } catch (e) {
      const status = (e as { status?: number }).status;
      if (status === 404) setProblem({ text: 'This request is no longer open. It may already have been answered.', reload: true });
      else if (status === 409) { setProblem({ text: (e as Error).message || 'This client was updated while you were typing. Your answers are still here. Send again.' }); setClosed(true); onReload(); }
      else if (status === 400) setProblem({ text: (e as Error).message });
      else setProblem({ text: 'We couldn’t send your details. Nothing was saved. Please try again.' });
    } finally { setBusy(false); }
  }
  const change = (key: string, value: string) => { setValues(previous => ({ ...previous, [key]: value })); setErrors(previous => { if (!previous[key]) return previous; const next = { ...previous }; delete next[key]; return next; }); };

  return <section className="ops-card ops-oc-details" aria-label="Details needed">
    <div className="ops-card-head"><h2><TriangleAlert size={18} aria-hidden="true" /><span>{onBehalf ? 'Franchising needs a few details to prepare the proposal for ' + client.client + ', submitted by ' + client.submittedBy + '. You can answer for them as their Division Head.' : 'Franchising needs a few details to prepare the proposal for ' + client.client + '.'}</span></h2></div>
    <form ref={form} className="ops-pad ops-oc-details-form" noValidate onSubmit={submit}>
      {request.note && <blockquote className="ops-oc-note-quote"><small>Note from franchising</small><p>{request.note}</p></blockquote>}
      {items.map(item => {
        const id = 'det-' + item.key, hint = id + '-hint', err = errors[item.key], value = valueOf(item), unit = isUnit(item);
        const common = { id, name: item.key, value, required: true, maxLength: 500, disabled: busy, 'aria-invalid': err ? true : undefined, 'aria-describedby': hint + (err ? ' ' + id + '-err' : '') } as const;
        return <label key={item.key} className="ops-oc-field" htmlFor={id}>{item.label}
          {AREA.has(item.key) ? <textarea {...common} rows={3} onChange={e => change(item.key, e.target.value)} />
            : item.key === 'sector' ? <select {...common} onChange={e => change(item.key, e.target.value)}><option value="">Select…</option>{SECTORS.map(s => <option key={s} value={s}>{s}</option>)}</select>
              : <input {...common} type={item.key === 'contactEmail' ? 'email' : item.key === 'contactPhone' ? 'tel' : 'text'} inputMode={item.key === 'employees' || item.key === 'dependents' ? 'numeric' : undefined} autoComplete="off" onChange={e => change(item.key, e.target.value)} />}
          <small id={hint}>{unit ? 'For example: DOST Region IV-A. Please add the unit or office to the name. ' : ''}{item.value ? 'Now on file: ' + item.value : 'Nothing on file yet'}</small>
          {err && <small id={id + '-err'} className="ops-oc-field-error" role="alert">{err}</small>}
        </label>;
      })}
      {problem && <p className="ops-message amber" role="alert">{problem.text}{problem.reload && <> <button type="button" className="ops-btn" onClick={onReload}>Reload</button></>}</p>}
      <div className="ops-actions"><button className="ops-btn primary" disabled={busy}>{busy ? 'Sending…' : 'Send details'}</button></div>
    </form>
  </section>;
}
