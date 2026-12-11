/** Proposal, decline and request-details email is off unless RMC2_PROPOSAL_EMAIL=on (PO 2026-12-10): approved proposals are released in the owner portal instead. */
export const proposalEmailOn = () => (process.env.RMC2_PROPOSAL_EMAIL ?? '').trim().toLowerCase() === 'on';
/** The refusal shown when an approval has nobody to release the proposal to. */
export const NO_OWNER_MESSAGE = 'Assign the Division Head or SOA first. Approved proposals are released in their portal.';
/** The refusal when a decline asks to email the agent while proposal email is off. */
export const DECLINE_EMAIL_OFF = 'Decline emails are switched off. The owner is told in the app.';
