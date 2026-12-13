import { MOA_ACTIVE } from './types';
import type { InquiryRecord, MoaStatus } from './types';

// Pure and client-safe; depends on types only. Every reader treats record.moa === undefined as "Not requested".
type MoaRecord = Pick<InquiryRecord, 'moa'>;
export const moaStatus = (record: MoaRecord): MoaStatus => record.moa?.status ?? 'Not requested';
export const moaReleased = (record: MoaRecord): boolean => !!record.moa?.submissions?.some(item => item.delivery);
export const hasActiveMoa = (record: MoaRecord): boolean => MOA_ACTIVE.includes(moaStatus(record));
export const proposalLockedByMoa = (record: MoaRecord): boolean => hasActiveMoa(record) || moaReleased(record);

/**
 * A closed client (decline, BOR transfer, related-give-new) can no longer have an MOA worked on: the open request and any open MOA revision are
 * cancelled and the status falls back. persist() calls it on every save, like cancelStaleRevisionRequest. Idempotent.
 */
export function cancelStaleMoa(record: Pick<InquiryRecord, 'moa' | 'closure'>, at = new Date().toISOString()) {
  const moa = record.moa;
  if (!moa || !record.closure || !MOA_ACTIVE.includes(moa.status)) return;
  const reason = 'The client was closed.';
  for (const request of moa.requests || []) if (request.status === 'open') Object.assign(request, { status: 'cancelled' as const, cancelledAt: at, closedReason: reason });
  for (const request of moa.revisionRequests || []) if (request.status === 'open') Object.assign(request, { status: 'cancelled' as const, cancelledAt: at, cancelledReason: reason });
  delete moa.generated;
  moa.status = moaReleased(record) ? 'MOA released' : 'Not requested';
}
