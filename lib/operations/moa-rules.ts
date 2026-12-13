import { addresseeName } from './proposal-fields';
import { deliveredSubmission, isClientArchived, protectionFor } from './client-rules';
import { MOA_ACTIVE } from './types';
import type { CatalogTemplate, InquiryRecord, MoaFields, MoaStatus } from './types';

// Pure and client-safe: no Node and no database imports.
type MoaRecord = Pick<InquiryRecord, 'moa'>;
export const moaStatus = (record: MoaRecord): MoaStatus => record.moa?.status ?? 'Not requested';
export const moaReleased = (record: MoaRecord): boolean => !!record.moa?.submissions?.some(item => item.delivery);
export const hasActiveMoa = (record: MoaRecord): boolean => MOA_ACTIVE.includes(moaStatus(record));
export const proposalLockedByMoa = (record: MoaRecord): boolean => hasActiveMoa(record) || moaReleased(record);

export function moaRequestBlocked(record: InquiryRecord, now = Date.now()): string | undefined {
  if (hasActiveMoa(record)) return 'An MOA request for this client is already open.';
  if (record.status !== 'Sent' || !deliveredSubmission(record)) return 'Only a released proposal can have an MOA.';
  if (!protectionFor(record) || isClientArchived(record, now)) return 'Protection for this client has ended, so an MOA cannot be requested.';
  if (record.revisionRequests?.some(item => item.status === 'open')) return 'Finish or cancel the open proposal revision first.';
  if (moaReleased(record)) return 'An MOA was already released. Request an MOA revision instead.';
  return undefined;
}

export function moaRevisionBlocked(record: InquiryRecord, now = Date.now()): string | undefined {
  if (moaStatus(record) !== 'MOA released') return 'Only a released MOA can be revised.';
  if (!protectionFor(record) || isClientArchived(record, now)) return 'Protection for this client has ended, so an MOA revision cannot be requested.';
  if (record.moa?.revisionRequests?.some(item => item.status === 'open')) return 'An MOA revision request for this client is already open.';
  return undefined;
}

/** The first active MOA template paired with the proposal template. */
export const suggestedMoaTemplate = (proposalTemplateId: string, moas: CatalogTemplate[]): CatalogTemplate | undefined =>
  moas.find(item => item.active && !!item.proposalTemplateIds?.includes(proposalTemplateId));

/** 'Division 4' -> 'DIV4'; a division without a number (Unconfirmed, Unassigned, blank) -> ''. */
export function moaDivisionCode(division?: string): string {
  const number = (division || '').match(/\d+/)?.[0];
  return number ? 'DIV' + Number(number) : '';
}

const clean = (value = '') => value.replace(/[\\/:*?"<>|]/g, '').replace(/\s+/g, ' ').trim();
export function moaFileName(input: { division?: string; branch?: string; family: string; company: string; number: number; revision: number }): string {
  const parts = [
    'RMC2', 'MOA', moaDivisionCode(input.division), clean(input.branch), clean(input.family), clean(input.company).slice(0, 60).trim(),
    String(input.number).padStart(4, '0') + (input.revision > 0 ? ' - REV' + String(input.revision).padStart(3, '0') : '')
  ].filter(Boolean);
  return parts.join(' - ').toUpperCase() + '.pdf';
}

/** Starting values for the MOA, from the proposal that was released to the owner. */
export function prefillMoaFields(record: InquiryRecord): MoaFields {
  const fields = deliveredSubmission(record)?.fields ?? record.fields;
  return { company: fields.company || '', address: fields.address || '', signatory: addresseeName(fields), designation: fields.addresseePosition || '', effectiveDate: '' };
}
