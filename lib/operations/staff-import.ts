/** Staff inquiry imports are off unless RMC2_STAFF_IMPORT=on (PO 2026-12-11): inquiries come only through Division Head / SOA Submit inquiry. */
export const staffImportOn = () => (process.env.RMC2_STAFF_IMPORT ?? '').trim().toLowerCase() === 'on';
/** The refusal returned by staff intake, manual entry, email import and inbound-create paths while RMC2_STAFF_IMPORT is off. */
export const STAFF_IMPORT_OFF = 'Inquiries are filed by Division Heads and SOAs in their portal.';
