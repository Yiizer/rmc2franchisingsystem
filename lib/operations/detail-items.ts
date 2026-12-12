import { FORM_GROUPS, editableStatus } from './types';
import type { DetailRequest, FormFields, InquiryRecord } from './types';

// What staff may ask a Division Head / SOA for in the app (PO 2026-12-10). Pure and client-safe.
// Not requestable: the agent's own details and the division and branch come from the owner's account, and the request date is the
// system's. Letting an answer change them would move the protected agent or the division.
const NOT_REQUESTABLE = new Set(['agentName', 'agentEmail', 'agentPhone', 'division', 'branch', 'requestDate']);
export const DETAIL_ITEMS: readonly { key: string; label: string; group: string }[] = FORM_GROUPS.flatMap(group => group.fields.filter(([key]) => !NOT_REQUESTABLE.has(key)).map(([key, label]) => ({ key, label, group: group.title })));
export const DETAIL_ITEM_KEYS: readonly string[] = DETAIL_ITEMS.map(item => item.key);
export const UNIT_LABEL = 'Account name with unit or office (e.g. DOST Region IV-A)';
/** True when a blank field was explicitly answered "N/A" by the Division Head / SOA on Submit inquiry (PO 2026-12-13). */
export function isNotApplicable(record: Pick<InquiryRecord, 'notApplicable'>, fields: FormFields, key: string): boolean {
  return !(fields[key] || '').trim() && !!record.notApplicable?.includes(key);
}
/** Requestable detail keys that are genuinely missing (blank and NOT answered "N/A"), excluding any already-picked keys. */
export function missingDetailKeys(record: Pick<InquiryRecord, 'notApplicable'>, fields: FormFields, excluded: readonly string[] = []): string[] {
  return DETAIL_ITEMS.filter(item => !(fields[item.key] || '').trim() && !record.notApplicable?.includes(item.key) && !excluded.includes(item.key)).map(item => item.key);
}
/** The label of one requested item; `company` asks for the unit when the client review says the unit is missing. */
export function detailLabel(key: string, unitMissing = false): string {
  if (key === 'company' && unitMissing) return UNIT_LABEL;
  return DETAIL_ITEMS.find(item => item.key === key)?.label || key;
}
/** The request still waiting for the agent's answer, if any (in-app requests only; an answered or cancelled one is not open). */
export function openDetailsRequest(record: Pick<InquiryRecord, 'detailRequests'>): DetailRequest | undefined {
  return [...record.detailRequests].reverse().find(item => item.channel === 'app' && !item.answeredAt && !item.cancelledAt);
}
/** The status stays "Waiting for agent details" while a request is open: saving, preparing or attaching a draft meanwhile must not move it on (only the owner's answer does). */
export const waitingForDetails = (record: Pick<InquiryRecord, 'detailRequests' | 'status'>) => record.status === 'Waiting for agent details' && !!openDetailsRequest(record);
/** True while the owner may still answer: an open request on a record that is neither closed nor past the preparation stages. */
export const detailsRequestAnswerable = (record: Pick<InquiryRecord, 'detailRequests' | 'closure' | 'status'>) => !record.closure && editableStatus(record.status) && !!openDetailsRequest(record);
/** Withdraws the open app request when the record is closed or has left the editable stages (submitted, approved, declined, transferred ...). Idempotent; persist() calls it on every save. */
export function cancelStaleDetailsRequest(record: Pick<InquiryRecord, 'detailRequests' | 'closure' | 'status'>, at = new Date().toISOString()) {
  const open = openDetailsRequest(record);
  if (!open || (!record.closure && editableStatus(record.status))) return;
  Object.assign(open, { cancelledAt: at, cancelledReason: record.closure ? 'The request was closed.' : 'The proposal moved on: ' + record.status + '.' });
}
