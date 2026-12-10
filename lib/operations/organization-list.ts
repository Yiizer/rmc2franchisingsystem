import { db } from './database';
import { DEFAULT_ORGANIZATIONS, type Organization, type OrganizationList } from './organizations';

// The saved list (settings 'organization_list'), read without any permission check: the matching rules use it on every
// request. Until a list is saved, the public default list applies. Same pattern as division-table.ts.
export const ORGANIZATION_KEY = 'organization_list';

function clean(raw: unknown): OrganizationList | undefined {
  const list = raw as OrganizationList | null;
  if (!list || !Array.isArray(list.organizations)) return undefined;
  const organizations = list.organizations.filter((item): item is Organization => !!item && typeof item.id === 'string' && typeof item.name === 'string')
    .map(item => ({ id: item.id, name: item.name, sector: item.sector, names: Array.isArray(item.names) ? item.names.filter(n => typeof n === 'string') : [], members: Array.isArray(item.members) ? item.members.filter(m => m && typeof m.key === 'string') : [], excludes: Array.isArray(item.excludes) ? item.excludes.filter(m => m && typeof m.key === 'string') : [] }));
  const log = Array.isArray(list.log) ? list.log.filter(entry => entry && typeof entry.at === 'string' && typeof entry.organizationId === 'string') : [];
  return { organizations, ...(list.updatedAt ? { updatedAt: list.updatedAt } : {}), ...(list.updatedBy ? { updatedBy: list.updatedBy } : {}), ...(log.length ? { log } : {}) };
}
// The parsed list is memoised per process, keyed by the stored text (which carries updatedAt): a request still reads the one settings row, so a save
// by another process is seen at once, but the JSON parse and clean-up (and the matcher's lookup tables, which hang off the list object) run once per
// change instead of once per record. Saving also drops the memo.
let memo: { raw: string; list: OrganizationList } | undefined;
export const forgetOrganizationList = () => { memo = undefined; };
export async function getOrganizationList(): Promise<OrganizationList> {
  const row = await db.get<{ data: string }>('SELECT data FROM settings WHERE key=?', ORGANIZATION_KEY);
  if (!row) return DEFAULT_ORGANIZATIONS;
  if (memo?.raw === row.data) return memo.list;
  let list = DEFAULT_ORGANIZATIONS;
  try { list = clean(JSON.parse(row.data)) ?? DEFAULT_ORGANIZATIONS; } catch { list = DEFAULT_ORGANIZATIONS; }
  memo = { raw: row.data, list };
  return list;
}
