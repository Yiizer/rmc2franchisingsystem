import { MOA_ACTIVE } from './types';
import type { InquiryRecord, MoaStatus, MoaTrack } from './types';

// Pure and client-safe; depends on types only. Every reader treats record.moa === undefined as "Not requested".
type MoaRecord = Pick<InquiryRecord, 'moa'>;
/** A full record (its `moa` track) or a list summary (its projected `moaStatus`): the status readers accept either, so lists use the same predicate. */
type MoaStatusSource = { moa?: Pick<MoaTrack, 'status'>; moaStatus?: MoaStatus };
export const moaStatus = (record: MoaStatusSource): MoaStatus => record.moa?.status ?? record.moaStatus ?? 'Not requested';
export const moaReleased = (record: MoaRecord): boolean => !!record.moa?.submissions?.some(item => item.delivery);
export const hasActiveMoa = (record: MoaStatusSource): boolean => MOA_ACTIVE.includes(moaStatus(record));
/** Active MOA statuses staff can pick up and work on (derived from MOA_ACTIVE minus 'MOA awaiting approval'). */
export const MOA_WORKABLE: readonly MoaStatus[] = MOA_ACTIVE.filter(status => status !== 'MOA awaiting approval');
export const moaWorkable = (record: MoaStatusSource): boolean => MOA_WORKABLE.includes(moaStatus(record));
export const proposalLockedByMoa = (record: MoaRecord): boolean => hasActiveMoa(record) || moaReleased(record);

/** Drops everything of an MOA attempt that was never released: the draft package, an undelivered submission and any correction note. Shared by the owner's cancel and the closed-client clean-up. */
export function discardOpenMoaAttempt(moa: MoaTrack) {
  delete moa.generated;
  moa.submissions = moa.submissions.filter(item => item.delivery);
  moa.returnNote = '';
  moa.returnFlags = [];
}

/**
 * A closed client (decline, BOR transfer, related-give-new) can no longer have an MOA worked on: the open request and any open MOA revision are
 * cancelled and the status falls back. persist() calls it on every save, like cancelStaleRevisionRequest. Idempotent.
 * Returns the staff to tell (the MOA's handlers) only on the call that cancelled an open first request; persist() sends the notice after the save.
 */
export function cancelStaleMoa(record: Pick<InquiryRecord, 'moa' | 'closure'> & Partial<Pick<InquiryRecord, 'history'>>, at = new Date().toISOString()): { notify: string[]; kind: 'declined' | 'transferred' } | undefined {
  const moa = record.moa;
  if (!moa || !record.closure || !MOA_ACTIVE.includes(moa.status)) return undefined;
  const reason = 'The client was closed.';
  let cancelledRequest = false;
  for (const request of moa.requests || []) if (request.status === 'open') { Object.assign(request, { status: 'cancelled' as const, cancelledAt: at, cancelledReason: reason }); cancelledRequest = true; }
  for (const request of moa.revisionRequests || []) if (request.status === 'open') Object.assign(request, { status: 'cancelled' as const, cancelledAt: at, cancelledReason: reason });
  const released = moaReleased(record);
  if (!released) discardOpenMoaAttempt(moa); else delete moa.generated;
  moa.status = released ? 'MOA released' : 'Not requested';
  // A system entry like logHandover's: no revision bump, so nobody's open copy goes stale. (crypto is the global, so this file keeps no runtime imports.)
  if (cancelledRequest) record.history?.push({ id: crypto.randomUUID(), at, actorId: 'system', actor: 'System', action: 'MOA request cancelled automatically: the client was closed.' });
  return cancelledRequest ? { notify: [...(moa.handledBy || [])], kind: record.closure.kind } : undefined;
}
