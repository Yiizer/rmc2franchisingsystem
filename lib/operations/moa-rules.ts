import { addresseeName } from './proposal-fields';
import { deliveredSubmission, isClientArchived, protectionFor } from './client-rules';
import { hasActiveMoa, moaReleased, moaStatus } from './moa-state';
import type { CatalogTemplate, InquiryRecord, MoaFields } from './types';

// Pure and client-safe: no Node and no database imports.
// The status readers live in moa-state.ts (types only) so client-rules.ts can use proposalLockedByMoa without an import cycle.
export { moaStatus, moaReleased, releasedMoa, colleaguePreparer, hasActiveMoa, moaWorkable, proposalLockedByMoa } from './moa-state';

/** "December 2026": the Manila month an MOA is signed in. */
export function manilaMonthYear(at: Date | string = new Date()): string {
  const date = typeof at === 'string' ? new Date(at) : at;
  return new Intl.DateTimeFormat('en-PH', { month: 'long', year: 'numeric', timeZone: 'Asia/Manila' }).format(date);
}

/** "January 15, 2027": long Manila date for a YYYY-MM-DD value, or '' when blank or invalid. */
export function longDate(value: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return '';
  const date = new Date(value + 'T12:00:00+08:00');
  return Number.isNaN(date.getTime()) ? '' : new Intl.DateTimeFormat('en-PH', { dateStyle: 'long', timeZone: 'Asia/Manila' }).format(date);
}

export function moaRequestBlocked(record: InquiryRecord, now = Date.now()): string | undefined {
  if (hasActiveMoa(record)) return 'An MOA request for this client is already open.';
  if (record.status !== 'Sent' || !deliveredSubmission(record)) return 'Only a released proposal can have an MOA.';
  if (!protectionFor(record) || isClientArchived(record, now)) return 'Protection for this client has ended, so an MOA cannot be requested.';
  if (record.revisionRequests?.some(item => item.status === 'open')) return 'Finish or cancel the open proposal revision first.';
  if (moaReleased(record)) return 'An MOA was already released. Request an MOA revision instead.';
  return undefined;
}

export function moaRevisionBlocked(record: InquiryRecord, now = Date.now()): string | undefined {
  if (record.moa?.revisionRequests?.some(item => item.status === 'open')) return 'An MOA revision request for this client is already open.';
  if (moaStatus(record) !== 'MOA released') return 'Only a released MOA can be revised.';
  if (!protectionFor(record) || isClientArchived(record, now)) return 'Protection for this client has ended, so an MOA revision cannot be requested.';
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

export const MOA_FILENAME_PREFIX = 'RMC2 - MOA - ';
export const MOA_FILENAME_MAX = 100;
const MOA_ACCOUNT_MAX = 60;
const clean = (value = '') => value.replace(/[\\/:*?"<>|]/g, '').replace(/\s+/g, ' ').trim();
export function moaFileName(input: { division?: string; branch?: string; family: string; company: string; number: number; revision: number }): string {
  const headParts = [moaDivisionCode(input.division), clean(input.branch), clean(input.family)].filter(Boolean);
  const head = (headParts.length ? MOA_FILENAME_PREFIX + headParts.join(' - ') : MOA_FILENAME_PREFIX.slice(0, -3)).toUpperCase();
  const tail = String(input.number).padStart(4, '0') + (input.revision > 0 ? ' - REV' + String(input.revision).padStart(3, '0') : '');
  const ext = '.pdf';
  const maxHead = MOA_FILENAME_MAX - 3 - tail.length - ext.length;
  const safeHead = head.length > maxHead ? head.slice(0, Math.max(0, maxHead)).trim() : head;
  const company = clean(input.company).toUpperCase();
  // Cap account name at 60 chars and shorten it further when needed so the whole filename stays <= 100 chars,
  // preserving the 'RMC2 - MOA - ' prefix and running number / revision suffix.
  const fixedWithCompany = safeHead.length + 3 + 3 + tail.length + ext.length;
  const budget = Math.min(MOA_ACCOUNT_MAX, Math.max(0, MOA_FILENAME_MAX - fixedWithCompany));
  const account = company && budget > 0 ? company.slice(0, budget).trim() : '';
  return [safeHead, account, tail].filter(Boolean).join(' - ') + ext;
}

/** Starting values for the MOA, from the proposal that was released to the owner. */
export function prefillMoaFields(record: InquiryRecord): MoaFields {
  const fields = deliveredSubmission(record)?.fields ?? record.fields;
  return { company: fields.company || '', address: fields.address || '', signatory: addresseeName(fields), designation: fields.addresseePosition || '', effectiveDate: '' };
}
