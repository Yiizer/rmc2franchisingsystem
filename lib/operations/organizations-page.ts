/** The Organizations management page is hidden unless RMC2_ORGANIZATIONS_PAGE=on (PO 2026-12-11): organization matching and in-inquiry related-organization actions stay on. */
export const organizationsPageOn = () => (process.env.RMC2_ORGANIZATIONS_PAGE ?? '').trim().toLowerCase() === 'on';
