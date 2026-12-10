'use client';
import { useState } from 'react';
import { ArrowRightLeft, Info, ShieldCheck, Split } from 'lucide-react';
import { toast } from 'sonner';
import { canApproveProposal } from '@/lib/operations/permissions';
import type { DuplicateClientMatch, InquiryRecord, Staff } from '@/lib/operations/types';
import type { OrganizationList } from '@/lib/operations/organizations';
import { api, staffName } from './operations-common';
import { ReasonDialog } from './operations-reason-dialog';

// A related unit (another unit of the same organization) is held like a duplicate, but only an approving supervisor or the Head decides,
// one match at a time, with a recorded reason. Nothing is declined automatically and no email is sent.

type Choice = 'keep' | 'separate' | 'give';
const ACTION = { keep: 'related-keep-existing', separate: 'related-separate', give: 'related-give-new' } as const;

/** "Same organization: DOST" gives "DOST". */
export const organizationOf = (match: Pick<DuplicateClientMatch, 'reasons'>) => (match.reasons.find(reason => /^Same organization:/i.test(reason)) || '').replace(/^Same organization:\s*/i, '') || 'the organization';
const protectionDate = (value: string) => new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'Asia/Manila' }).format(new Date(value));
const REVISION_CHANGED = 'This inquiry changed while you were deciding. Close this and check it again.';
/** A stale revision gets the plain sentence; every other server message is already plain and is shown as it is. */
const plainError = (e: unknown) => (/this inquiry changed/i.test((e as Error).message) ? new Error(REVISION_CHANGED) : (e as Error));

function ApproverNote({ users }: { users: Staff[] }) {
  const names = users.filter(person => person.active && canApproveProposal(person)).map(person => person.name), shown = names.slice(0, 3);
  return <p className="ops-readonly-explanation ops-related-note" role="note"><Info size={16} aria-hidden="true" /><span>An approving supervisor or the Head decides this{shown.length ? ': ' + shown.join(', ') + (names.length > shown.length ? ' and others' : '') : ''}.</span></p>;
}

export default function RelatedDecision({ record, match, existing, user, users, locked, mixed, onChange, onRefresh }: {
  record: InquiryRecord; match: DuplicateClientMatch; existing?: InquiryRecord; user: Staff; users: Staff[]; locked: boolean; mixed: boolean;
  onChange: (record: InquiryRecord) => void; onRefresh: () => Promise<void>;
}) {
  const [choice, setChoice] = useState<Choice | null>(null);
  const org = organizationOf(match), existingAgent = match.agentName, thisId = record.id, existingId = match.inquiryId;
  // Named the way the match names the existing agent (its protection, else the form), so both sides read the same.
  const newAgent = record.protection?.agentName || record.fields.agentName || 'the new agent';
  const thisOwner = record.ownerId ? staffName(users, record.ownerId) : '', existingOwner = existing?.ownerId ? staffName(users, existing.ownerId) : '';
  const until = existing?.protection ? protectionDate(existing.protection.expiresAt) : '';
  if (!canApproveProposal(user)) return <ApproverNote users={users} />;

  const options = [
    { id: 'keep' as const, icon: ShieldCheck, title: 'Keep with existing agent', sentence: existingAgent + ' keeps ' + org + '. This request is declined.', button: 'Keep with ' + existingAgent, danger: true },
    { id: 'separate' as const, icon: Split, title: 'Both continue separately', sentence: 'Both inquiries go ahead as separate deals. Nobody is declined.', button: 'Keep both separate', danger: false },
    { id: 'give' as const, icon: ArrowRightLeft, title: 'Give to new agent', sentence: existingAgent + ' loses ' + org + '. This request, from ' + newAgent + ', continues.', button: 'Give to ' + newAgent, danger: true },
  ];
  const dialog = {
    keep: { title: 'Keep ' + org + ' with ' + existingAgent + '?', confirm: 'Decline this request', danger: true, lines: [
      thisId + ' (' + newAgent + ') is declined and moved to Archives.', existingAgent + ' keeps ' + org + ' under ' + existingId + '.', 'No email is sent.',
      thisOwner ? thisOwner + ' is told in the app.' : 'Nobody is told in the app: this inquiry has no Division Head or SOA linked.'] },
    separate: { title: 'Let both inquiries continue?', confirm: 'Keep both separate', danger: false, lines: [
      thisId + ' and ' + existingId + ' go ahead as separate deals.', 'Nobody is declined and nobody is told.', 'This check will not come back for these two inquiries.'] },
    give: { title: 'Give ' + org + ' to ' + newAgent + '?', confirm: 'Transfer to ' + newAgent, danger: true, lines: [
      existingId + ' (' + existingAgent + ') is closed as transferred today' + (until ? ', even though its protection runs until ' + until : '') + '.', thisId + ' (' + newAgent + ') continues.',
      !existing ? 'The existing agent’s Division Head or SOA is told in the app if one is linked. No email is sent.' : existingOwner ? existingOwner + ' is told in the app. No email is sent.' : 'Nobody is told in the app: ' + existingId + ' has no Division Head or SOA linked.'] },
  };
  const toasts = { keep: 'Request declined. ' + org + ' stays with ' + existingAgent + '.', separate: 'Both inquiries continue separately.', give: existing && !existingOwner ? 'Client given to the new agent.' : org + ' given to ' + newAgent + '. ' + existingAgent + ' was told.' };
  const current = choice ? dialog[choice] : null;

  return <>
    <div className="ops-resolution-options ops-related-options" role="group" aria-label="Decide this related request">
      {options.map(option => <div className="ops-resolution-option" key={option.id}>
        <span className="ops-resolution-icon" aria-hidden="true"><option.icon size={19} /></span>
        <div><h3>{option.title}</h3><p>{option.sentence}</p>
          <button className={'ops-btn' + (option.danger ? ' danger' : '')} disabled={locked} onClick={() => setChoice(option.id)}>{option.button}</button></div>
      </div>)}
      {mixed && <p className="ops-conflict-hint">Decide every match to clear the hold.</p>}
    </div>
    {choice && current && <ReasonDialog title={current.title} confirmLabel={current.confirm} danger={current.danger} onClose={() => setChoice(null)}
      onConfirm={async note => {
        try {
          const result = await api<{ inquiry: InquiryRecord }>('inquiries/' + encodeURIComponent(record.id) + '/review-client', { revision: record.revision, action: ACTION[choice], matchId: match.inquiryId, note });
          toast.success(toasts[choice]);
          onChange(result.inquiry); await onRefresh(); setChoice(null);
        } catch (e) { throw plainError(e); }
      }}>
      <p><b>What happens</b></p>
      <ul className="ops-related-happens">{current.lines.map(line => <li key={line}>{line}</li>)}</ul>
    </ReasonDialog>}
  </>;
}

/** Approvers only: "this account is not part of the organization" (for example DOLE Philippines is not the department). */
export function ExcludeFromOrganization({ record, organization, organizationId, user, locked, disabledReason, onChange, onRefresh }: {
  record: InquiryRecord; organization: string; organizationId?: string; user: Staff; locked: boolean; disabledReason?: string;
  onChange: (record: InquiryRecord) => void; onRefresh: () => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  if (!canApproveProposal(user)) return null;
  const company = record.fields.company || record.id;
  return <>
    <button className="ops-link ops-related-exclude" aria-disabled={locked} title={disabledReason} onClick={() => { if (!locked) setOpen(true); }}>Not part of {organization}</button>
    {open && <ReasonDialog title={'Mark ' + company + ' as not part of ' + organization + '?'} confirmLabel="Mark as not part" onClose={() => setOpen(false)}
      onConfirm={async note => {
        try {
          // The list is looked up by name when the caller does not know the id (a related match carries the name only).
          let id = organizationId;
          if (!id) {
            const list = await api<OrganizationList>('organizations');
            id = list.organizations.find(item => item.name.trim().toLowerCase() === organization.trim().toLowerCase())?.id;
            if (!id) throw new Error('We couldn’t find ' + organization + ' on the Organizations page. Open that page and check the list.');
          }
          const result = await api<{ inquiry: InquiryRecord }>('organization-exclude', { inquiryId: record.id, revision: record.revision, organizationId: id, note });
          toast.success(company + ' marked as not part of ' + organization + '.');
          onChange(result.inquiry); await onRefresh(); setOpen(false);
        } catch (e) { throw plainError(e); }
      }}>
      <p>{company} is marked as not part of {organization}. It is no longer grouped with {organization} or blocked for a missing unit. You can undo this on the Organizations page.</p>
    </ReasonDialog>}
  </>;
}
