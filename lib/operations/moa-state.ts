import { MOA_ACTIVE } from './types';
import type { GeneratedPackage, InquiryRecord, MoaStatus, MoaSubmission, MoaTrack } from './types';

// Pure and client-safe; depends on types only. Every reader treats record.moa === undefined as "Not requested".
type MoaRecord = Pick<InquiryRecord, 'moa'>;
/** A full record (its `moa` track) or a list summary (its projected `moaStatus`): the status readers accept either, so lists use the same predicate. */
type MoaStatusSource = { moa?: Pick<MoaTrack, 'status'>; moaStatus?: MoaStatus };
export const moaStatus = (record: MoaStatusSource): MoaStatus => record.moa?.status ?? record.moaStatus ?? 'Not requested';
/** The latest delivered MOA submission, if any. */
export const releasedMoa = (moa?: Pick<MoaTrack, 'submissions'>): MoaSubmission | undefined => moa?.submissions?.filter(s => s.delivery).at(-1);
export const moaReleased = (record: MoaRecord): boolean => !!releasedMoa(record.moa);
export const hasActiveMoa = (record: MoaStatusSource): boolean => MOA_ACTIVE.includes(moaStatus(record));
/** Active MOA statuses staff can pick up and work on (derived from MOA_ACTIVE minus 'MOA awaiting approval'). */
export const MOA_WORKABLE: readonly MoaStatus[] = MOA_ACTIVE.filter(status => status !== 'MOA awaiting approval');
export const moaWorkable = (record: MoaStatusSource): boolean => MOA_WORKABLE.includes(moaStatus(record));
export const proposalLockedByMoa = (record: MoaRecord): boolean => hasActiveMoa(record) || moaReleased(record);

/** The colleague who prepared the MOA draft, if someone other than `releaserId`. */
export function colleaguePreparer(
  moa: Pick<MoaTrack, 'preparedBy'> | undefined,
  generated: Pick<GeneratedPackage, 'preparedBy'> | undefined,
  releaserId: string,
): string | undefined {
  return generated?.preparedBy && generated.preparedBy !== releaserId ? generated.preparedBy
    : moa?.preparedBy && moa.preparedBy !== releaserId ? moa.preparedBy
    : undefined;
}

/** Drops everything of an MOA attempt that was never released: the draft package, preparer notes, an undelivered submission and any correction note. Shared by the owner's cancel and the closed-client clean-up. */
export function discardOpenMoaAttempt(moa: MoaTrack) {
  delete moa.generated;
  delete moa.notes;
  moa.submissions = moa.submissions.filter(item => item.delivery);
  moa.returnNote = '';
  moa.returnFlags = [];
}

/**
 * A closed client (decline, BOR transfer, related-give-new) can no longer have an MOA worked on: the open request and any open MOA revision are
 * cancelled and the status falls back. persist() calls it on every save, like cancelStaleRevisionRequest. Idempotent.
 * Returns the staff to tell (the MOA's handling staff) when an open request or open revision was cancelled; persist() sends the notice after the save.
 */
export function cancelStaleMoa(
  record: Pick<InquiryRecord, 'moa' | 'closure'> & Partial<Pick<InquiryRecord, 'history'>>,
  at = new Date().toISOString(),
): { notify: string[]; kind: 'declined' | 'transferred'; subject: 'request' | 'revision' } | undefined {
  const moa = record.moa;
  if (!moa || !record.closure || !MOA_ACTIVE.includes(moa.status)) return undefined;
  const reason = 'The client was closed.';
  let cancelledRequest = false, cancelledRevision = false;
  for (const request of moa.requests || []) if (request.status === 'open') { Object.assign(request, { status: 'cancelled' as const, cancelledAt: at, cancelledReason: reason }); cancelledRequest = true; }
  for (const request of moa.revisionRequests || []) if (request.status === 'open') { Object.assign(request, { status: 'cancelled' as const, cancelledAt: at, cancelledReason: reason }); cancelledRevision = true; }
  const released = moaReleased(record);
  discardOpenMoaAttempt(moa); // preserves delivered submissions, drops any unreleased draft/notes/submission/return note
  const lastDelivered = releasedMoa(moa);
  if (lastDelivered?.generated) moa.templateId = lastDelivered.generated.templateId;
  if (lastDelivered?.fields) moa.fields = { ...lastDelivered.fields };
  moa.status = released ? 'MOA released' : 'Not requested';
  // A system entry like logHandover's: no revision bump, so nobody's open copy goes stale. (crypto is the global, so this file keeps no runtime imports.)
  if (cancelledRequest) record.history?.push({ id: crypto.randomUUID(), at, actorId: 'system', actor: 'System', action: 'MOA request cancelled automatically: the client was closed.' });
  if (cancelledRevision) record.history?.push({ id: crypto.randomUUID(), at, actorId: 'system', actor: 'System', action: 'MOA revision request cancelled automatically: the client was closed.' });
  if (!cancelledRequest && !cancelledRevision) return undefined;
  const staff = [...new Set([...(moa.handledBy || []), ...(moa.preparedBy ? [moa.preparedBy] : [])])];
  return { notify: staff, kind: record.closure.kind, subject: cancelledRequest ? 'request' : 'revision' };
}
