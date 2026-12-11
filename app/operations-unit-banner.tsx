'use client';
import { TriangleAlert } from 'lucide-react';
import { openDetailsRequest } from '@/lib/operations/detail-items';
import { manilaTime } from '@/lib/operations/types';
import type { ClientState, InquiryRecord, Staff } from '@/lib/operations/types';
import { staffName } from './operations-common';
import { ExcludeFromOrganization } from './operations-related-decision';
import './operations-client-protection.css';

/**
 * "Unit not specified": the account name is only an organization ("DOST"). The proposal waits until the unit or office is in the name.
 * Staff can correct the name themselves, ask the Division Head or SOA in the app, or (approvers) say the account is not part of the organization.
 */
export function UnitNotSpecified({ record, state, user, users, editable, busy, onCorrect, onRequest, onChange, onRefresh, organizationsPage = false }: {
  organizationsPage?: boolean;
  record: InquiryRecord; state: ClientState; user: Staff; users: Staff[]; editable: boolean; busy: boolean;
  onCorrect: () => void; onRequest: () => void; onChange: (record: InquiryRecord) => void; onRefresh: () => Promise<void>;
}) {
  const unit = state.unit;
  if (!unit) return null;
  const org = unit.organization, company = record.fields.company || record.id, open = openDetailsRequest(record);
  const waiting = !!open?.items?.includes('company');
  const off = !editable || busy;
  const reason = editable ? undefined : 'Start handling to change this.';
  return <div className="ops-client-identify ops-unit-banner" role="status">
    <TriangleAlert size={20} aria-hidden="true" />
    <div>
      <b>Unit not specified</b>
      <p>“{company}” names only {org}. Say which unit or office this is for, for example “{org} Region IV-A”. A proposal cannot be prepared until then.</p>
      {waiting && open && <p className="ops-unit-waiting">Waiting for the agent: {staffName(users, open.ownerId || record.ownerId || '')} was asked for the unit on {manilaTime(open.updatedAt || open.at)}.</p>}
      <div className="ops-unit-actions">
        <button className={'ops-btn' + (waiting ? '' : ' secondary')} aria-disabled={off} title={reason} onClick={() => { if (!off) onCorrect(); }}>Correct the account name</button>
        {!waiting && <button className="ops-btn primary" aria-disabled={off} title={reason} onClick={() => { if (!off) onRequest(); }}>Request missing details</button>}
        {!waiting && <ExcludeFromOrganization canUndo={organizationsPage} record={record} organization={org} organizationId={unit.organizationId} user={user} locked={busy} onChange={onChange} onRefresh={onRefresh} />}
      </div>
      {!editable && <p className="ops-unit-hint">Start handling to change this.</p>}
    </div>
  </div>;
}
