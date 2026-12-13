'use client';
import { useCallback, useEffect, useId, useState, type ReactNode } from 'react';
import { CircleAlert, Download, Eye, FileText, MessageSquare, Paperclip, TriangleAlert } from 'lucide-react';
import { toast } from 'sonner';
import { canApproveProposal, canPrepareProposal } from '@/lib/operations/permissions';
import { deliveredSubmission } from '@/lib/operations/client-rules';
import { addresseeName } from '@/lib/operations/proposal-fields';
import { hasActiveMoa, moaStatus } from '@/lib/operations/moa-state';
import { moaReleaseChecks } from '@/lib/operations/release-checks';
import { MOA_REVISION_ITEMS, REVISION_NOTE_MAX, REVISION_NOTE_MIN, manilaTime } from '@/lib/operations/types';
import type { CatalogTemplate, FormFields, GeneratedPackage, InquiryRecord, MoaFields, MoaSubmission, Staff } from '@/lib/operations/types';
import { api, endpoint, filedByDetail, staffName, Modal, MoaStatusBadge } from './operations-common';
import type { PrimaryAction } from './operations-next-action';
import type { useInquiryActivity } from './operations-activity';
import { AttachPdfButton } from './operations-workspace-templates';
import SavedProposalPdf from './operations-saved-pdf';
import { OwnerTemplatePicker } from './operations-owner-template-picker';
import './operations-release-confirm.css';
import './operations-moa-panel.css';

/** Division and role of an owner-side filer (SOA or Division Head), shown under their name. */
function filerDetail(users: Staff[], id: string): ReactNode {
  const person = users.find(item => item.id === id);
  return person && (person.role === 'SOA' || person.role === 'DivisionHead') ? <small>{filedByDetail(person)}</small> : null;
}

// The staff side of the MOA (Memorandum of Agreement) inside the inquiry workspace: review the details, choose the MOA template, generate it or
// attach the finished PDF, check it, submit it (or release it, for the Head's / an approving Supervisor's own work), approve or return it, or close
// the request. Nobody is emailed: every step is an in-app notice. Signatures, witness lines and the notary block always stay blank.

/** What staff see of an MOA template (GET moa-templates; MOA templates are not in WorkspaceData). */
export type MoaTemplateOption = Pick<CatalogTemplate, 'id' | 'name' | 'family' | 'variant' | 'sourceId' | 'sourceHash' | 'warnings' | 'active' | 'proposalTemplateIds' | 'description'>;

const ATTACH_MAX_BYTES = 15 * 1024 * 1024;
const KEYS = ['company', 'address', 'signatory', 'designation', 'effectiveDate'] as const;
const LABEL: Record<keyof MoaFields, string> = { company: 'Account name', address: 'Address', signatory: 'Signatory', designation: 'Designation', effectiveDate: 'Effective date' };
const MAX: Record<keyof MoaFields, number> = { company: 500, address: 500, signatory: 200, designation: 200, effectiveDate: 10 };
const REQUIRED = ['company', 'address', 'signatory', 'designation'] as const;
const RETURN_FLAGS = ['Account name', 'Address', 'Signatory', 'Designation', 'Effective date', 'MOA template', 'MOA content'];
const BLANK: MoaFields = { company: '', address: '', signatory: '', designation: '', effectiveDate: '' };
const sizeLabel = (bytes: number) => bytes >= 1048576 ? (bytes / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(bytes / 1024)) + ' KB';
const pagesLabel = (count: number) => count + (count === 1 ? ' page' : ' pages');
const manilaMonth = () => new Intl.DateTimeFormat('en-PH', { month: 'long', year: 'numeric', timeZone: 'Asia/Manila' }).format(new Date());
const longDate = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Intl.DateTimeFormat('en-PH', { dateStyle: 'long', timeZone: 'Asia/Manila' }).format(new Date(value + 'T12:00:00+08:00')) : '';
/** The released proposal's value for each compared MOA field (the same comparison moaReleaseChecks makes). */
const fromProposal = (f: FormFields): Record<(typeof REQUIRED)[number], string> => ({ company: (f.company || '').trim(), address: (f.address || '').trim(), signatory: addresseeName(f).trim(), designation: (f.addresseePosition || '').trim() });
export const moaDraftKey = (userId: string, id: string) => 'rmc2-moa-draft-' + userId + '-' + id;
const fileUrl = (id: string, query: string) => endpoint + '/inquiries/' + encodeURIComponent(id) + '/moa/file?' + query;
const status = (error: unknown) => (error as { status?: number }).status;

/** Loads GET moa-templates once while `enabled`; `retry` loads again after a failure. */
export function useMoaTemplates(enabled: boolean) {
  const [templates, setTemplates] = useState<MoaTemplateOption[] | null>(null), [error, setError] = useState(''), [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => { setError(''); setAttempt(n => n + 1); }, []);
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    api<{ templates: MoaTemplateOption[] }>('moa-templates')
      .then(result => { if (active) setTemplates(result.templates); })
      .catch(e => { if (active) setError(!status(e) || status(e)! >= 500 ? 'We couldn’t load the MOA templates. Please try again.' : (e as Error).message); });
    return () => { active = false; };
  }, [enabled, attempt]);
  return { templates, error, retry };
}

type WorkArgs = {
  record: InquiryRecord; user: Staff; users: Staff[]; proposalTemplates: CatalogTemplate[];
  /** This account may hold the handling lease for the MOA (Sent record, workable MOA, preparer). */
  handle: boolean;
  /** It holds the lease now. */
  editable: boolean;
  activity: ReturnType<typeof useInquiryActivity>;
  adopt: (record: InquiryRecord) => void; onRefresh: () => Promise<void>;
};
/** What the workspace's leave guard and pagehide autosave need: they call inquiries/:id/moa/save, never the proposal save. */
export type MoaDraft = { handle: boolean; editable: boolean; dirty: boolean; conflict: boolean; busy: boolean; key: string; payload: () => { revision: number; fields: MoaFields; templateId: string; notes: string }; saved: (record: InquiryRecord) => void };

/** MOA working state and actions, shared by the panel and the workspace's action bar. */
export function useMoaWork({ record, user, users, proposalTemplates, handle, editable, activity, adopt, onRefresh }: WorkArgs) {
  const moa = record.moa, state = moaStatus(record), on = state !== 'Not requested', active = hasActiveMoa(record);
  const catalog = useMoaTemplates(on);
  const [fields, setFields] = useState<MoaFields>(() => ({ ...BLANK, ...moa?.fields })), [templateId, setTemplateId] = useState(moa?.templateId || ''), [notes, setNotes] = useState(moa?.notes || '');
  const [dirty, setDirty] = useState(false), [conflict, setConflict] = useState(false), [busy, setBusy] = useState(''), [dialog, setDialog] = useState<'' | 'release' | 'return' | 'close' | 'close-revision'>('');
  const [month] = useState(manilaMonth);
  const key = moaDraftKey(user.id, record.id);
  const load = (next: InquiryRecord) => { setFields({ ...BLANK, ...next.moa?.fields }); setTemplateId(next.moa?.templateId || ''); setNotes(next.moa?.notes || ''); };
  // A newer server copy replaces the view, or flags a conflict while there are unsaved MOA edits (adjusted during render, as the workspace does).
  const [synced, setSynced] = useState(record.revision);
  if (synced !== record.revision) { setSynced(record.revision); if (dirty) setConflict(true); else load(record); }
  /** Our own result: take it without a conflict. */
  const take = (next: InquiryRecord) => { setSynced(next.revision); load(next); setDirty(false); setConflict(false); try { sessionStorage.removeItem(key); } catch { /* not stored */ } adopt(next); };
  // Unsaved MOA edits kept on this device (leave guard / pagehide when saving failed) come back when the inquiry opens again.
  useEffect(() => {
    let saved: { revision: number; fields: MoaFields; templateId: string; notes: string } | null = null;
    try { const raw = sessionStorage.getItem(key); saved = raw ? JSON.parse(raw) : null; } catch { saved = null; }
    if (!saved?.fields) return;
    const same = KEYS.every(k => (saved!.fields[k] || '') === (moa?.fields[k] || '')) && saved.templateId === (moa?.templateId || '') && (saved.notes || '') === (moa?.notes || '');
    if (same || !handle) { try { sessionStorage.removeItem(key); } catch { /* not stored */ } return; }
    // Restoring unsaved work from sessionStorage (an external store) when the inquiry opens: setting state here is intended.
    /* eslint-disable react-hooks/set-state-in-effect */
    setFields({ ...BLANK, ...saved.fields }); setTemplateId(saved.templateId || ''); setNotes(saved.notes || ''); setDirty(true); setConflict(saved.revision !== record.revision);
    /* eslint-enable react-hooks/set-state-in-effect */
    toast.info(saved.revision !== record.revision ? 'Unsaved MOA edits recovered. Review the latest saved version before continuing.' : 'Unsaved MOA edits recovered. Start handling to continue.');
    // Once per inquiry, when it opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [record.id]);

  const all = catalog.templates || [], activeTemplates = all.filter(item => item.active);
  const template = templateId ? activeTemplates.find(item => item.id === templateId) : undefined;
  const delivered = deliveredSubmission(record), proposalFields = delivered?.fields ?? record.fields;
  const proposalTemplateId = delivered?.generated.templateId || record.templateId, proposalTemplate = proposalTemplates.find(item => item.id === proposalTemplateId);
  const suggested = activeTemplates.find(item => !!item.proposalTemplateIds?.includes(proposalTemplateId));
  const generated = moa?.generated, attached = generated?.attached ? generated : undefined;
  const loading = !catalog.templates && !catalog.error, listed = !!catalog.templates;
  // Only a loaded list can say a template was retired or changed; a failed load is reported as such, never as a retired template.
  const templateGone = listed && !!templateId && !template;
  // The server's fingerprint covers the fields, the template source and the signing month; an attached PDF only follows its template choice.
  const stale = !!generated && (attached ? generated.templateId !== templateId : generated.templateId !== templateId || listed && (!template || template.sourceHash !== generated.sourceHash) || generated.signingMonth !== month || KEYS.some(k => (fields[k] || '') !== (generated.fields?.[k] || '')));
  const missing = REQUIRED.filter(k => !fields[k].trim()).map(k => LABEL[k]);
  // Submitting checks the chosen template is still active (an attached PDF without a template needs no list).
  const ready = !!generated && !stale && !missing.length && (listed || !!attached && !templateId) && !templateGone;
  const checks = moaReleaseChecks({ fields, proposalFields, template, proposalTemplateId, proposalFamily: proposalTemplate?.family, generated });
  const proposal = fromProposal(proposalFields);
  const openRequest = moa?.requests?.find(item => item.status === 'open');
  const approver = canApproveProposal(user), preparer = canPrepareProposal(user);
  const latest = moa?.submissions.at(-1), awaiting = state === 'MOA awaiting approval';
  const openRevision = moa?.revisionRequests?.find(item => item.status === 'open');
  // A dialog belongs to the state it was opened in: when a refresh moves the MOA on, it closes (during render) and does not come back later.
  const workableNow = active && !awaiting;
  // Closing an MOA revision without changes: only while the released version is still the latest one (no v2 submitted or returned), as the server checks.
  const canCloseRevision = approver && workableNow && !!openRevision && !!latest?.delivery;
  if (dialog && !(dialog === 'release' && workableNow || dialog === 'close' && workableNow && !!openRequest || dialog === 'close-revision' && canCloseRevision || dialog === 'return' && awaiting && !!latest)) setDialog('');

  function change(name: keyof MoaFields, value: string) { if (!editable) return; setFields(previous => ({ ...previous, [name]: value })); setDirty(true); }
  function choose(id: string) { if (!editable) return; setTemplateId(id); setDirty(true); }
  function changeNotes(value: string) { if (!editable) return; setNotes(value); setDirty(true); }
  const payload = () => ({ revision: record.revision, fields, templateId, notes });
  async function save() {
    if (!editable) throw new Error('Start handling before saving changes.');
    const result = (await api<{ inquiry: InquiryRecord }>('inquiries/' + record.id + '/moa/save', payload())).inquiry;
    take(result);
    return result;
  }
  const moaAct = async (name: string, current: InquiryRecord, extra: Record<string, unknown> = {}) => (await api<{ inquiry: InquiryRecord }>('inquiries/' + record.id + '/moa/' + name, { revision: current.revision, ...extra })).inquiry;
  async function run(label: string, action: (current: InquiryRecord) => Promise<InquiryRecord>, saveFirst = false) {
    if (conflict) { toast.error('Reload the latest MOA before saving. Your edits are still visible.'); return; }
    setBusy(label);
    try { const current = saveFirst ? await save() : record; const result = await action(current); take(result); await onRefresh(); return result; }
    catch (error) {
      toast.error((error as Error).message);
      if (status(error) === 423) { await activity.poll(); await onRefresh(); }
      else if (status(error) === 409) await onRefresh(); // the newer copy reloads, or flags a conflict while there are unsaved edits
    }
    finally { setBusy(''); }
  }
  const generate = () => run('Generating', async current => { const result = await moaAct('generate', current); toast.success('MOA prepared. Check the preview, then send it on.'); return result; }, dirty);
  async function attach(file: File) {
    if (!editable || busy || conflict) return;
    if (!/\.pdf$/i.test(file.name) && file.type !== 'application/pdf') { toast.error('Attach the finished MOA as a PDF file.'); return; }
    if (!file.size) { toast.error('The PDF is empty. Choose the finished MOA again.'); return; }
    if (file.size > ATTACH_MAX_BYTES) { toast.error('The PDF must be 15 MB or smaller.'); return; }
    await run('Attaching', async current => {
      const form = new FormData(); form.append('revision', String(current.revision)); form.append('file', file);
      const result = (await api<{ inquiry: InquiryRecord }>('inquiries/' + record.id + '/moa/attach', form)).inquiry;
      toast.success(result.moa?.generated?.attached?.text === 'none' ? 'MOA PDF attached. It has no readable text, so the approver reviews the pages themselves.' : 'MOA PDF attached. Send it on when the checks look right.');
      return result;
    }, dirty);
  }
  const removeAttachment = () => run('Removing', async current => { const result = await moaAct('remove-attachment', current); toast.success('Attachment removed. Prepare the MOA from the template.'); return result; }, dirty);
  async function downloadWord() {
    if (missing.length) { toast.error('Complete these first: ' + missing.join(', ')); return; }
    if (dirty && !await run('Saving', () => save())) return;
    // Fetched, then saved from memory: the server's refusal shows as a message instead of a JSON page, and no page navigation is started.
    const url = endpoint + '/inquiries/' + encodeURIComponent(record.id) + '/moa/word';
    setBusy('Downloading');
    try {
      const response = await fetch(url, { cache: 'no-store' });
      if (response.status === 409) void onRefresh(); // the MOA changed meanwhile: load the newer copy, as run() does
      if (!response.ok) { const failure = await response.json().catch(() => ({})) as { error?: string }; throw new Error(failure.error || 'The Word file could not be prepared. Please try again.'); }
      const name = /filename="([^"]+)"/i.exec(response.headers.get('content-disposition') || '')?.[1];
      const blob = await response.blob(), href = URL.createObjectURL(blob), link = document.createElement('a');
      link.href = href; link.download = name || (fields.company || record.id) + ' - MOA draft.docx';
      document.body.appendChild(link); link.click(); link.remove(); setTimeout(() => URL.revokeObjectURL(href), 60000);
    } catch (error) { toast.error(error instanceof TypeError ? 'We could not connect. Check your connection and try again.' : (error as Error).message); }
    finally { setBusy(''); }
  }
  const submit = () => run('Submitting', async current => { const result = await moaAct('submit', current); toast.success('MOA sent for approval. The approvers are told in the app.'); return result; }, dirty);
  const owner = record.ownerId ? users.find(person => person.id === record.ownerId) : undefined;
  async function selfRelease() { const result = await run('Releasing', async current => { const next = await moaAct('self-release', current); toast.success('MOA released to ' + (owner?.name || 'the Division Head / SOA') + ' in their portal'); return next; }, dirty); if (result) setDialog(''); }
  const approve = () => run('Approving', async current => { const result = await moaAct('decision', current, { version: latest!.version, action: 'approve', note: '', flags: [] }); toast.success('MOA approved and released in the owner portal'); return result; });
  async function returnMoa(note: string, flags: string[]) { const result = await run('Returning', async current => { const next = await moaAct('decision', current, { version: latest!.version, action: 'return', note, flags }); toast.success('MOA returned for correction. The preparer is told in the app.'); return next; }); if (result) setDialog(''); }
  async function closeRequest(reason: string) { const result = await run('Closing', async current => { const next = await moaAct('close-request', current, { reason }); toast.success('MOA request closed. The Division Head or SOA sees your reason in the app.'); return next; }); if (result) setDialog(''); }
  async function closeRevision(reason: string) { const result = await run('Closing', async current => { const next = await moaAct('close-revision', current, { reason }); toast.success('MOA revision closed. The released MOA stays; the Division Head or SOA sees your reason in the app.'); return next; }); if (result) setDialog(''); }
  function reload() { load(record); setDirty(false); setConflict(false); try { sessionStorage.removeItem(key); } catch { /* not stored */ } toast.success('Latest MOA loaded'); }

  // The action bar while the MOA is shown: the main step on the right, Close request / Close revision / Return in the More menu on phones.
  let barAction: PrimaryAction | undefined, barReason = '';
  if (awaiting) {
    if (approver && latest) barAction = { label: busy === 'Approving' ? 'Approving…' : 'Approve & release', disabled: !!busy, onClick: approve };
    else barReason = 'MOA waiting for supervisor approval';
  } else if (state === 'MOA released') barReason = 'MOA released in the owner portal';
  else if (active) {
    const holder = activity.state?.activity[0];
    if (!preparer) barReason = 'View only. Employees and supervisors prepare MOAs.';
    else if (!handle) barReason = 'View only';
    else if (!editable) {
      if (holder && holder.userId !== user.id) barReason = staffName(users, holder.userId) + ' is handling this MOA · view only';
      // The handling control on the left of the bar starts handling; the main action shows the next MOA step, locked until then (as for proposals).
      else barAction = { label: moa?.generated ? (approver ? 'Release' : 'Submit for approval') : 'Generate / preview', disabled: true, reason: activity.error ? 'Check the handling status before continuing.' : 'Start handling to continue.' };
    } else {
      const lock = conflict ? 'Reload the latest MOA before continuing.' : busy ? 'Wait for the current action to finish.' : '';
      const sendLabel = busy === 'Submitting' ? 'Submitting…' : busy === 'Releasing' ? 'Releasing…' : approver ? 'Release' : 'Submit for approval';
      if (ready) barAction = { label: sendLabel, disabled: !!lock, reason: lock || undefined, onClick: approver ? () => setDialog('release') : submit };
      else if (missing.length) barAction = { label: attached ? sendLabel : 'Generate / preview', disabled: true, reason: 'Complete these first: ' + missing.join(', ') };
      else if (attached && stale) barAction = { label: sendLabel, disabled: true, reason: 'The template changed after the PDF was attached. Attach it again, or choose the template it was attached for.' };
      else if (loading) barAction = { label: attached ? sendLabel : 'Generate / preview', disabled: true, reason: 'Loading MOA templates…' };
      else if (!listed) barAction = { label: attached ? sendLabel : 'Generate / preview', disabled: true, reason: 'The MOA templates could not be loaded. Choose Try again in step 2.' };
      else if (!templateId) barAction = { label: 'Generate / preview', disabled: true, reason: 'Choose an MOA template, or attach a PDF.' };
      else if (templateGone) barAction = { label: attached ? sendLabel : 'Generate / preview', disabled: true, reason: attached ? 'The chosen MOA template is no longer available. Choose another one, or clear the template for an attached PDF.' : 'The chosen MOA template is no longer available. Choose another one.' };
      else barAction = { label: busy === 'Generating' ? 'Generating…' : generated ? 'Generate again' : 'Generate / preview', disabled: !!lock, reason: lock || undefined, onClick: generate };
    }
  }
  const barRight: ReactNode = awaiting && approver && latest
    ? <button className="ops-btn secondary" disabled={!!busy} onClick={() => setDialog('return')}>Return for correction</button>
    : active && approver && openRequest ? <button className="ops-btn secondary" disabled={!!busy} onClick={() => setDialog('close')}>Close request</button>
      : canCloseRevision ? <button className="ops-btn secondary" disabled={!!busy} onClick={() => setDialog('close-revision')}>Close revision</button> : undefined;
  const saveControl = dirty && editable ? <button className="ops-btn ops-save-changes" disabled={!!busy || conflict} onClick={() => void run('Saving', () => save())}>Save draft</button> : null;
  const draft: MoaDraft = { handle, editable, dirty, conflict, busy: !!busy, key, payload, saved: take };

  return {
    on, active, state, record, user, users, catalog, fields, templateId, notes, dirty, conflict, busy, dialog, setDialog, editable, handle,
    template, templateGone, suggested, generated, attached, stale, ready, missing, checks, proposal, openRequest, openRevision, canCloseRevision, approver, latest, owner, delivered,
    change, choose, changeNotes, generate, attach, removeAttachment, downloadWord, selfRelease, returnMoa, closeRequest, closeRevision, reload,
    barAction, barReason, barRight, saveControl, draft,
  };
}
export type MoaWork = ReturnType<typeof useMoaWork>;

function MoaPreview({ src, label, generated }: { src: string; label: string; generated: GeneratedPackage }) {
  return <div className="ops-moa-preview" role="region" aria-label="MOA preview">
    <div className="ops-moa-downloads">
      <a className="ops-btn secondary" href={src} target="_blank" rel="noreferrer"><Eye size={15} />Open PDF</a>
      {!generated.attached && <a className="ops-btn secondary" href={src.replace('kind=pdf', 'kind=docx')}><Download size={15} />Word</a>}
    </div>
    <SavedProposalPdf key={generated.id} hideChecker label={label} title={label + ' PDF'} src={src} />
  </div>;
}
function CheckList({ checks, empty }: { checks: string[]; empty: string }) {
  return <section className="ops-moa-checks" role="region" aria-label="MOA checks"><h3>Checks</h3>
    {checks.length ? <ul className="ops-release-checks">{checks.map(check => <li key={check}>{check}</li>)}</ul> : <p className="ops-muted">{empty}</p>}
  </section>;
}
function AttachedNote({ generated }: { generated: GeneratedPackage }) {
  const file = generated.attached!;
  return <div className="ops-message slate ops-attached-note" role="note"><Paperclip size={19} /><div><b>Attached MOA</b><p>{file.filename} · {sizeLabel(file.size)} · {pagesLabel(generated.pageCount)}. Staff attached this finished PDF instead of filling the template. Template checks do not apply; review the PDF itself.</p>{file.text === 'none' && <small>AI check did not run: no readable text.</small>}</div></div>;
}
function SubmittedVersion({ work, version }: { work: MoaWork; version: MoaSubmission }) {
  const { record, users } = work;
  const src = fileUrl(record.id, 'kind=pdf&version=' + version.version + '&package=' + version.generated.id);
  return <>
    <p className="ops-moa-version"><b>Submitted version {version.version}</b> · {staffName(users, version.submittedBy)} · {manilaTime(version.at)}</p>
    <dl className="ops-moa-values">{KEYS.map(k => <div key={k}><dt>{LABEL[k]}</dt><dd>{k === 'effectiveDate' ? longDate(version.fields[k]) || 'Left blank (filled in by hand)' : version.fields[k] || 'Not supplied'}</dd></div>)}<div><dt>MOA template</dt><dd>{version.generated.attached ? 'Attached PDF' + (version.generated.templateName ? ' · ' + version.generated.templateName : '') : version.generated.templateName || version.generated.templateId}</dd></div></dl>
    {version.notes && <div className="ops-moa-notes"><b>Preparation notes</b><p>{version.notes}</p></div>}
    {version.generated.attached && <AttachedNote generated={version.generated} />}
    <CheckList checks={version.warnings} empty="No notes. The MOA details match the released proposal." />
    <MoaPreview src={src} label={version.delivery ? 'Released MOA' : 'Submitted MOA'} generated={version.generated} />
  </>;
}

/** The MOA section of the inquiry workspace (also Supervisor Review of an MOA). Shown while moaStatus is not 'Not requested'. */
export default function MoaPanel({ work }: { work: MoaWork }) {
  const { record, users, state, editable, busy, conflict, fields, proposal, generated, attached, stale, catalog, templateId, suggested, openRequest, openRevision: revision, latest, delivered } = work;
  const moa = record.moa!, lock = !editable || !!busy || conflict;
  const preparedBy = delivered?.submittedBy;
  const workable = work.active && state !== 'MOA awaiting approval';
  const releasedVersion = state === 'MOA released' ? [...moa.submissions].reverse().find(item => item.delivery) : undefined;
  const subtitle = state === 'MOA awaiting approval' ? 'Review the submitted MOA, then approve and release it or return it for correction.' : state === 'MOA released' ? 'Released to the Division Head / SOA in their portal.' : 'Prepare the MOA from the released proposal. Signatures, witness lines and the notary block stay blank; they are signed in person.';
  const draftSrc = generated ? fileUrl(record.id, 'kind=pdf&package=' + generated.id) : '';
  return <section className="ops-card ops-moa-panel" aria-label="MOA preparation">
    <div className="ops-card-head"><div><h2>MOA</h2><p>{subtitle}</p></div><MoaStatusBadge value={state} /></div>
    <div className="ops-moa-body">
      <p className="ops-moa-preparedby">Proposal prepared by: <b>{preparedBy ? staffName(users, preparedBy) : 'Not recorded'}</b></p>
      {openRequest && <dl className="ops-moa-meta">
        <div><dt>Requested by</dt><dd>{staffName(users, openRequest.by)} · {manilaTime(openRequest.at)}{filerDetail(users, openRequest.by)}</dd></div>
        {openRequest.templateName && <div><dt>Owner’s template pick</dt><dd>{openRequest.templateName}</dd></div>}
        {openRequest.note && <div><dt>Special terms</dt><dd className="ops-moa-pre">{openRequest.note}</dd></div>}
      </dl>}
      {conflict && <div className="ops-message amber"><CircleAlert size={19} /><div><b>A colleague updated this MOA.</b><p>Your edits are still here. Reload before saving.</p></div><button className="ops-btn" onClick={work.reload}>Reload latest</button></div>}
      {state === 'MOA needs correction' && moa.returnNote && <div className="ops-message amber" role="note"><MessageSquare size={19} /><div><b>Supervisor correction note</b><p>{moa.returnNote}</p>{moa.returnFlags.length > 0 && <small>Flagged: {moa.returnFlags.join(', ')}</small>}</div></div>}
      {revision && work.active && <section className="ops-moa-revision" role="region" aria-label="Open MOA revision">
        <h3><MessageSquare size={16} aria-hidden="true" />MOA revision requested · version {revision.fromVersion} stays released until the new one is approved</h3>
        <dl className="ops-moa-meta">
          <div><dt>Requested by</dt><dd>{staffName(users, revision.by)} · {manilaTime(revision.at)}{filerDetail(users, revision.by)}</dd></div>
          <div><dt>To change</dt><dd>{MOA_REVISION_ITEMS.filter(entry => revision.items.includes(entry.key)).map(entry => entry.label).join(', ')}</dd></div>
          {revision.items.includes('template') && <div><dt>Owner’s template pick</dt><dd>{revision.templateName || 'Not recorded'}</dd></div>}
          <div><dt>Note</dt><dd className="ops-moa-pre">{revision.note}</dd></div>
        </dl>
      </section>}

      {workable && <>
        {!work.handle && <p className="ops-readonly-explanation">{canPrepareProposal(work.user) ? 'View only.' : 'View only. Employees and supervisors prepare MOAs.'}</p>}
        <section className="ops-moa-step" aria-label="MOA details">
          <h3>1. Review the MOA details</h3>
          <div className="ops-moa-fields">{KEYS.map(k => {
            const changed = k !== 'effectiveDate' && proposal[k] !== fields[k].trim();
            return <label key={k}><span>{LABEL[k]}{k === 'effectiveDate' && <small className="ops-muted"> (optional)</small>}</span>
              <input aria-label={LABEL[k]} type={k === 'effectiveDate' ? 'date' : 'text'} maxLength={MAX[k]} disabled={lock} value={fields[k]} onChange={event => work.change(k, event.target.value)} />
              {changed && <small className="ops-moa-changed">Changed from proposal: {proposal[k] || '(blank)'}</small>}
              {k === 'effectiveDate' && !fields[k] && <small className="ops-muted">Left blank, the MOA shows a line to fill in by hand.</small>}
            </label>;
          })}</div>
          <label className="ops-moa-notes-input">Notes for the approver (optional)<textarea rows={3} maxLength={10000} disabled={lock} value={work.notes} onChange={event => work.changeNotes(event.target.value)} /></label>
        </section>
        <section className="ops-moa-step" aria-label="MOA template">
          <h3>2. Choose the MOA template</h3>
          <OwnerTemplatePicker templates={catalog.templates ? catalog.templates.filter(item => item.active).map(item => ({ id: item.id, name: item.name, family: item.family, variant: item.variant, description: item.description || item.name })) : null}
            error={catalog.error} onRetry={catalog.retry} value={templateId} onChange={work.choose} disabled={lock} suggestedId={suggested?.id} legend="MOA template"
            hint={suggested ? 'The suggested MOA matches the released proposal’s plan. Any active MOA can be chosen.' : 'No MOA is paired with the released proposal’s plan. Choose one, or attach the finished PDF.'}
            allowNone noneLabel="No template · attach the finished PDF" noneHint="For a plan without an MOA template. Generate and the Word file need a template." />
          {work.templateGone && <p className="ops-client-error" role="alert">{attached ? 'The chosen MOA template is no longer available. Choose another one, or the no-template option for this attached PDF.' : 'The chosen MOA template is no longer available. Choose another one.'}</p>}
        </section>
        <section className="ops-moa-step" aria-label="Prepare the MOA">
          <h3>3. Prepare the MOA</h3>
          {attached ? <div className="ops-moa-attached">
            <div><span className="ops-badge slate"><Paperclip size={12} />Attached MOA</span><b>{attached.attached!.filename}</b><small>{sizeLabel(attached.attached!.size)} · {pagesLabel(attached.pageCount)}</small></div>
            {editable && <div className="ops-moa-actions"><AttachPdfButton label="Replace PDF" ariaLabel="Replace the attached MOA PDF" disabled={lock} onFile={file => void work.attach(file)} /><button className="ops-btn" disabled={lock} onClick={() => void work.removeAttachment()}>Use the template instead</button></div>}
            {stale && <p className="ops-message amber" role="note"><CircleAlert size={17} />The template changed after the PDF was attached. Attach it again, or choose the template it was attached for.</p>}
          </div> : <div className="ops-moa-paths">
            <div className="ops-moa-path"><b>Use template as is</b><p>Fills the blanks from the details above.</p><button className="ops-btn primary" disabled={lock || !work.template || work.missing.length > 0} onClick={() => void work.generate()}><FileText size={15} />{busy === 'Generating' ? 'Generating…' : 'Generate / preview'}</button></div>
            <div className="ops-moa-path"><b>Finish it in Word</b><p>Download the pre-filled Word file, finish it, save it as PDF and attach it (up to 15 MB).</p><div className="ops-moa-actions"><button className="ops-btn" disabled={lock || !work.template || work.missing.length > 0} onClick={() => void work.downloadWord()}><Download size={15} />Download pre-filled Word file</button><AttachPdfButton label="Attach MOA (PDF)" ariaLabel="Attach MOA (PDF)" disabled={lock} onFile={file => void work.attach(file)} /></div></div>
          </div>}
          {work.missing.length > 0 && editable && <p className="ops-moa-missing" role="note"><CircleAlert size={15} />Complete these first: {work.missing.join(', ')}</p>}
          {generated && stale && !attached && <p className="ops-message amber" role="note"><CircleAlert size={17} />The details or template changed. Generate again to update the MOA.</p>}
          {generated && <MoaPreview src={draftSrc} label={attached ? 'Attached MOA' : 'Prepared MOA'} generated={generated} />}
          {!generated && <p className="ops-muted ops-moa-empty">No MOA prepared yet.</p>}
        </section>
        <CheckList checks={work.checks} empty="No notes. The MOA details match the released proposal." />
      </>}

      {state === 'MOA awaiting approval' && latest && <SubmittedVersion work={work} version={latest} />}
      {state === 'MOA released' && releasedVersion && <>
        <p className="ops-moa-version"><b>MOA released</b> · version {releasedVersion.version} · {manilaTime(releasedVersion.delivery!.at)} by {staffName(users, releasedVersion.delivery!.sentBy)}</p>
        <p className="ops-moa-filename"><FileText size={15} />{releasedVersion.delivery!.filename}</p>
        <div className="ops-moa-downloads"><a className="ops-btn secondary" href={fileUrl(record.id, 'kind=pdf&version=' + releasedVersion.version)} target="_blank" rel="noreferrer"><Eye size={15} />Open released MOA</a></div>
      </>}
    </div>
    <MoaDialogs key={work.dialog} work={work} />
  </section>;
}

function MoaDialogs({ work }: { work: MoaWork }) {
  const { dialog, setDialog, busy, record, owner, template, attached, fields, checks, latest, state, active, openRequest, canCloseRevision } = work;
  // A dialog only makes sense in the state it was opened for: a refresh (another reviewer, the owner cancelling, a partial release) closes it.
  const workable = active && state !== 'MOA awaiting approval';
  const [note, setNote] = useState(''), [flags, setFlags] = useState<string[]>([]), [reason, setReason] = useState(''), countId = useId();
  const close = () => { if (!busy) setDialog(''); };
  if (dialog === 'release' && workable) {
    const preparerId = record.moa?.generated?.preparedBy && record.moa.generated.preparedBy !== work.user.id
      ? record.moa.generated.preparedBy
      : record.moa?.preparedBy && record.moa.preparedBy !== work.user.id
        ? record.moa.preparedBy
        : undefined;
    return <Modal title="Release without a second approval" onClose={close}><div className="ops-pad ops-release-confirm">
      <p className="ops-message amber" role="note"><TriangleAlert size={18} aria-hidden="true" /><span><b>You’re releasing this MOA without a second approval.</b> {preparerId ? `${staffName(work.users, preparerId)} prepared it; releasing it now skips the second approval.` : 'You prepared it, so it goes out without review by another approver.'} The other approvers are told.</span></p>
      <dl className="ops-release-summary"><div><dt>Client</dt><dd>{fields.company || record.id}</dd></div><div><dt>MOA</dt><dd>{attached ? 'Attached PDF' + (template ? ' · ' + template.name : '') : template?.name || 'Selected template'}</dd></div><div><dt>Released to</dt><dd>{owner ? owner.name + ' · ' + filedByDetail(owner) : 'Division Head / SOA'}</dd></div></dl>
      <section aria-label="Checks before release"><h3>Checks</h3>{checks.length ? <ul className="ops-release-checks">{checks.map(check => <li key={check}>{check}</li>)}</ul> : <p className="ops-muted">No notes. The MOA details match the released proposal.</p>}</section>
      <div className="ops-actions"><button type="button" className="ops-btn" disabled={!!busy} onClick={close}>Cancel</button><button type="button" className="ops-btn primary" disabled={!!busy} onClick={() => void work.selfRelease()}>{busy === 'Releasing' ? 'Releasing…' : 'Release'}</button></div>
    </div></Modal>;
  }
  if (dialog === 'return' && latest && state === 'MOA awaiting approval') return <Modal title="Return MOA for correction" onClose={close}><form className="ops-pad" onSubmit={event => { event.preventDefault(); if (note.trim()) void work.returnMoa(note.trim(), flags); }}>
    <p>Tell the preparer what to correct in MOA version {latest.version}.</p>
    <label>Correction note<textarea rows={4} maxLength={10000} required value={note} onChange={event => setNote(event.target.value)} placeholder="A correction note is required." /></label>
    <fieldset className="ops-flags ops-moa-flags"><legend className="sr-only">Flag what to correct</legend>{RETURN_FLAGS.map(flag => <label className="ops-check" key={flag}><input type="checkbox" checked={flags.includes(flag)} onChange={event => setFlags(event.target.checked ? [...flags, flag] : flags.filter(value => value !== flag))} />{flag}</label>)}</fieldset>
    <div className="ops-actions"><button type="button" className="ops-btn" disabled={!!busy} onClick={close}>Cancel</button><button className="ops-btn primary" disabled={!!busy || !note.trim()}>{busy === 'Returning' ? 'Returning…' : 'Send correction request'}</button></div>
  </form></Modal>;
  if (dialog === 'close' && workable && openRequest) {
    const valid = reason.trim().length >= 3 && reason.trim().length <= 500;
    return <Modal title="Close the MOA request" onClose={close}><form className="ops-pad ops-release-confirm" onSubmit={event => { event.preventDefault(); if (valid) void work.closeRequest(reason.trim()); }}>
      <p>Close this request without an MOA. {owner?.name || 'The Division Head or SOA'} sees your reason in their portal and can request an MOA again. Any unreleased MOA draft is discarded.</p>
      <label>Reason<textarea rows={4} maxLength={500} required value={reason} onChange={event => setReason(event.target.value)} placeholder="For example: the client chose another provider." /></label>
      <span className="ops-char-count">{reason.length} / 500{reason.trim().length > 0 && reason.trim().length < 3 ? ' · at least 3 characters' : ''}</span>
      <div className="ops-actions"><button type="button" className="ops-btn" disabled={!!busy} onClick={close}>Cancel</button><button className="ops-btn primary" disabled={!!busy || !valid}>{busy === 'Closing' ? 'Closing…' : 'Close request'}</button></div>
    </form></Modal>;
  }
  if (dialog === 'close-revision' && canCloseRevision) {
    const length = reason.trim().length, valid = length >= REVISION_NOTE_MIN && length <= REVISION_NOTE_MAX;
    return <Modal title="Close the MOA revision request" onClose={close}><form className="ops-pad ops-release-confirm" onSubmit={event => { event.preventDefault(); if (valid) void work.closeRevision(reason.trim()); }}>
      <p>Close this revision request without changes. MOA version {latest?.version} stays released. {owner?.name || 'The Division Head or SOA'} sees your reason in their portal and can ask for a revision again while the client is protected. Any unreleased revised draft is discarded.</p>
      <label>Reason<textarea rows={4} maxLength={REVISION_NOTE_MAX} required disabled={!!busy} value={reason} onChange={event => setReason(event.target.value)} aria-describedby={countId} placeholder="For example: the current MOA already shows the right signatory." /></label>
      <span id={countId} className="ops-char-count" aria-live="polite">{reason.length} / {REVISION_NOTE_MAX}{length > 0 && length < REVISION_NOTE_MIN ? ` · at least ${REVISION_NOTE_MIN} characters` : ''}</span>
      <div className="ops-actions"><button type="button" className="ops-btn" disabled={!!busy} onClick={close}>Cancel</button><button className="ops-btn primary" disabled={!!busy || !valid}>{busy === 'Closing' ? 'Closing…' : 'Close revision'}</button></div>
    </form></Modal>;
  }
  return null;
}
