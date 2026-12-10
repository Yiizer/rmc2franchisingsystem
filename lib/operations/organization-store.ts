import { z } from 'zod';
import { AppError, audit, db, enqueueFullReindex, jsonParam, lockInquiryRows, persist, transaction } from './database';
import { securityEvent } from './accounts';
import { logHealth } from './health-log';
import { colleagueHolding } from './activity';
import { lockedInquiry, registryLockKeysFor } from './inquiry-index';
import { updateClientReview } from './client-service';
import { forgetOrganizationList, getOrganizationList, ORGANIZATION_KEY } from './organization-list';
import { MAX_ORGANIZATION_LINKS, MAX_ORGANIZATION_LOG, type OrganizationLogEntry, MIN_ORGANIZATION_NAME, matchOrganization, organizationNameKey, type Organization, type OrganizationList } from './organizations';
import { companyName } from './company-names';
import { canApproveProposal, canSeeAllInquiries } from './permissions';
import type { InquiryRecord, Staff } from './types';

export { getOrganizationList } from './organization-list';

// The editable organization list lives in settings('organization_list') (like the division table); no migration. Saving it, or linking
// a company by hand, re-queues every inquiry for projection (the group keys change) and invalidates the workspace cache through the
// list's updatedAt stamp. Inquiries already held or cleared keep their stored review until it is rechecked.

const text = (max: number) => z.string().trim().min(1).max(max);
const organizationSchema = z.object({
  id: z.string().trim().min(1).max(60).regex(/^[a-z0-9][a-z0-9-]*$/, 'Use lowercase letters, digits and hyphens for the id'),
  name: text(120),
  sector: z.enum(['Government', 'DepEd', 'Private']),
  names: z.array(text(160)).max(60).default([]),
  members: z.array(z.object({ key: text(200), name: text(200), linkedBy: z.string().max(100).optional(), linkedAt: z.string().max(40).optional() }).strict()).max(5000).default([]),
  excludes: z.array(z.object({ key: text(200), name: text(200), linkedBy: z.string().max(100).optional(), linkedAt: z.string().max(40).optional() }).strict()).max(5000).default([]),
}).strict();
/** `updatedAt` echoes what the editor loaded: a stale editor gets 409 instead of overwriting a colleague's change or a hand-made link. */
const listSchema = z.object({ organizations: z.array(organizationSchema).max(500), updatedAt: z.string().max(40).optional(), updatedBy: z.string().max(100).optional(), log: z.array(z.unknown()).max(1000).optional() /* echoed by the editor, ignored: the trail is the server's */ }).strict();
const note = z.string().trim().min(10).max(3000);

/** `current` is the stored list: members and exclusions already on it keep their stored name, linkedBy and linkedAt; anything new is stamped here (who and when come from the server, never from the request). */
function validated(input: z.infer<typeof listSchema>, user: Staff, at: string, current: OrganizationList): OrganizationList {
  const ids = new Set<string>(), seenName = new Map<string, string>(), seenMember = new Map<string, string>();
  const stored = { members: new Map<string, Organization['members'][number]>(), excludes: new Map<string, Organization['members'][number]>() };
  for (const organization of current.organizations) for (const kind of ['members', 'excludes'] as const) for (const entry of organization[kind] || []) stored[kind].set(entry.key, entry);
  const stamp = (kind: Kind, key: string, name: string) => stored[kind].get(key) || { key, name, linkedBy: user.id, linkedAt: at };
  const organizations: Organization[] = input.organizations.map(item => {
    if (ids.has(item.id)) throw new AppError(`Two organizations use the id "${item.id}".`, 422);
    ids.add(item.id);
    const names: string[] = [];
    for (const name of [item.name, ...item.names]) {
      // The same normalisation the matcher uses (filler words dropped), so "DOST" and "DOST Philippines" are one name and "The Philippines" is no name.
      const key = organizationNameKey(name);
      if (key.length < MIN_ORGANIZATION_NAME) throw new AppError(`The name "${name}" is too short. Use at least ${MIN_ORGANIZATION_NAME} characters (for example the full department name).`, 422);
      const owner = seenName.get(key);
      if (owner && owner !== item.id) throw new AppError(`The name "${name}" is used by two organizations.`, 422);
      seenName.set(key, item.id);
      if (!names.some(existing => organizationNameKey(existing) === key)) names.push(name);
    }
    const members = new Map<string, Organization['members'][number]>();
    for (const member of item.members) {
      const key = companyName(member.key);
      if (!key) throw new AppError(`"${member.name}" cannot be a linked company.`, 422);
      const owner = seenMember.get(key);
      if (owner && owner !== item.id) throw new AppError(`"${member.name}" is linked to two organizations.`, 422);
      seenMember.set(key, item.id);
      if (!members.has(key)) members.set(key, stamp('members', key, member.name));
    }
    const excludes = new Map<string, Organization['members'][number]>();
    for (const item2 of item.excludes) {
      const key = companyName(item2.key);
      if (!key) throw new AppError(`"${item2.name}" cannot be an excluded company.`, 422);
      if (members.has(key)) throw new AppError(`"${item2.name}" is both linked to and excluded from ${item.name}.`, 422);
      if (!excludes.has(key)) excludes.set(key, stamp('excludes', key, item2.name));
    }
    if (members.size + excludes.size > MAX_ORGANIZATION_LINKS) throw new AppError(`${item.name} has too many linked and excluded companies (at most ${MAX_ORGANIZATION_LINKS} together).`, 422);
    return { id: item.id, name: item.name, sector: item.sector, names: names.filter(name => name !== item.name), members: [...members.values()], excludes: [...excludes.values()] };
  });
  return { organizations, updatedAt: at, updatedBy: user.id, ...(current.log?.length ? { log: current.log } : {}) };
}
/** Transaction-scoped locks on the clients' group keys of these organizations (`ck:group:<id>`), sorted, taken before everything else in the
 *  documented order ck: -> lease: -> rows -> organizations -> idx-sync. No-op on SQLite (its write lock is global). */
async function lockGroups(ids: string[]) {
  if (db.dialect !== 'postgres') return;
  const keys = process.env.RMC2_PG_GLOBAL_REGISTRY_LOCK === '1' ? ['ck:global'] : [...new Set(ids)].sort().map(id => `ck:group:${id}`);
  if (keys.length) await db.lock(...keys);
}
const write = async (list: OrganizationList) => { await db.run('INSERT INTO settings(key,data) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET data=excluded.data', ORGANIZATION_KEY, jsonParam(list)); forgetOrganizationList(); };

/** Anyone who can see every inquiry may read the list (the saved one, or the default until one is saved). */
export async function readOrganizations(user: Staff): Promise<OrganizationList> {
  if (!canSeeAllInquiries(user)) throw new AppError('Not allowed.', 403);
  return await getOrganizationList();
}
/** Approving supervisors and the Head replace the whole list. */
export async function saveOrganizations(user: Staff, input: unknown): Promise<OrganizationList> {
  if (!canApproveProposal(user)) throw new AppError('Only the Head or an approving supervisor can change the organization list.', 403);
  const body = listSchema.parse(input);
  const saved = await transaction(async () => {
    // Every organization the save can touch (old and new ids): clients of those groups wait for this save to commit. A change that lands between
    // this read and the lock moves updatedAt, so the check below refuses the save instead of missing a group.
    await lockGroups([...(await getOrganizationList()).organizations.map(item => item.id), ...body.organizations.map(item => item.id)]);
    await db.lock('organizations');
    const current = await getOrganizationList();
    if ((body.updatedAt || '') !== (current.updatedAt || '')) throw new AppError('The organization list was changed by someone else. Reload it and make your change again.', 409);
    const list = validated(body, user, new Date().toISOString(), current);
    await write(list);
    await securityEvent(user, `Updated the organization list (${list.organizations.length} organizations)`);
    await enqueueFullReindex(); // group keys changed: rebuild every inquiry's keys (same transaction, so none is missed)
    return list;
  });
  await logHealth({ service: 'config', ok: true, ref: 'organizations' }); // after the commit, so a log problem can never roll the save back
  return saved;
}

type Kind = 'members' | 'excludes';
/** Links the inquiry's account name to an organization by hand ("SM Supermarket Lipa" is part of SM), or excludes it ("DOLE Philippines" is not the department), then rechecks the inquiry. */
async function markCompany(user: Staff, input: unknown, kind: Kind) {
  if (!canApproveProposal(user)) throw new AppError(kind === 'members' ? 'Only the Head or an approving supervisor can link an account to an organization.' : 'Only the Head or an approving supervisor can exclude an account from an organization.', 403);
  const body = z.object({ inquiryId: z.string().min(1).max(100), revision: z.number().int(), organizationId: z.string().min(1).max(60), note }).strict().parse(input);
  return await transaction(async () => {
    // Client keys (and the group key of the organization being changed) first: lock order ck: → lease: → rows → organizations → idx-sync.
    const record = await lockedInquiry(body.inquiryId, undefined, [`ck:group:${body.organizationId}`]);
    if (record.revision !== body.revision) throw new AppError('This inquiry changed. Reload before changing its organization.', 409);
    await db.lock('lease:' + record.id);
    if (await colleagueHolding(record.id, user)) throw new AppError('A colleague is handling this inquiry.', 423);
    await lockInquiryRows([record.id]);
    await db.lock('organizations');
    const list = await getOrganizationList(), organization = list.organizations.find(item => item.id === body.organizationId);
    if (!organization) throw new AppError('Organization not found.', 404);
    const name = (record.fields.company || '').trim(), key = companyName(name);
    if (!key) throw new AppError('Enter the account name before changing its organization.', 409);
    const at = new Date().toISOString(), entry = { key, name, linkedBy: user.id, linkedAt: at };
    if (kind === 'members') {
      if (organization.excludes.some(item => item.key === key)) throw new AppError(`This account is excluded from ${organization.name}. Remove the exclusion first.`, 409);
      const existing = matchOrganization(name, list);
      if (existing?.organization.id === organization.id) throw new AppError(`This account is already part of ${organization.name}.`, 409);
      if (existing) throw new AppError(`This account is already part of ${existing.organization.name}. Unlink it there first.`, 409);
    } else {
      if (organization.members.some(item => item.key === key)) throw new AppError(`This account is linked to ${organization.name}. Unlink it first.`, 409);
      if (organization.excludes.some(item => item.key === key)) throw new AppError(`This account is already excluded from ${organization.name}.`, 409);
    }
    if (organization.members.length + organization.excludes.length >= MAX_ORGANIZATION_LINKS) throw new AppError(`${organization.name} already has ${MAX_ORGANIZATION_LINKS} linked and excluded companies, the most one organization can hold.`, 422);
    const next: OrganizationList = { organizations: list.organizations.map(item => item.id === organization.id ? { ...item, [kind]: [...item[kind], entry] } : item), updatedAt: at, updatedBy: user.id, ...(list.log?.length ? { log: list.log } : {}) };
    await write(next);
    await securityEvent(user, 'Updated the organization list (an account was ' + (kind === 'members' ? 'linked to ' : 'excluded from ') + organization.name + ')'); // never the client's name: the IT Admin reads this
    await enqueueFullReindex();
    const revision = record.revision;
    audit(record, user, kind === 'members' ? `Linked this account to the organization ${organization.name}: ${body.note}` : `Marked this account as NOT part of the organization ${organization.name}: ${body.note}`);
    await updateClientReview(record, user);
    await persist(record, revision);
    return { inquiry: record as InquiryRecord, organizations: next };
  });
}
export const linkOrganization = (user: Staff, input: unknown) => markCompany(user, input, 'members');
export const excludeOrganization = (user: Staff, input: unknown) => markCompany(user, input, 'excludes');
/** Removes a hand-made link, or an exclusion with `list: 'excludes'`. `member` is the normalized key. */
export async function unlinkOrganization(user: Staff, input: unknown) {
  if (!canApproveProposal(user)) throw new AppError('Only the Head or an approving supervisor can unlink an account from an organization.', 403);
  const body = z.object({ organizationId: z.string().min(1).max(60), member: text(200), note, list: z.enum(['members', 'excludes']).default('members') }).strict().parse(input);
  const kind: Kind = body.list;
  return await transaction(async () => {
    await lockGroups([body.organizationId]);
    await db.lock('organizations');
    const list = await getOrganizationList(), organization = list.organizations.find(item => item.id === body.organizationId);
    if (!organization) throw new AppError('Organization not found.', 404);
    if (!organization[kind].some(member => member.key === body.member)) throw new AppError(kind === 'members' ? 'That account is not linked to this organization.' : 'That account is not excluded from this organization.', 404);
    const at = new Date().toISOString();
    const next: OrganizationList = { organizations: list.organizations.map(item => item.id === organization.id ? { ...item, [kind]: item[kind].filter(member => member.key !== body.member) } : item), updatedAt: at, updatedBy: user.id,
      log: [...(list.log || []), { at, by: user.id, action: kind === 'members' ? 'unlink' : 'unexclude', organizationId: organization.id, member: body.member, name: organization[kind].find(member => member.key === body.member)?.name || body.member, note: body.note.slice(0, 300) } satisfies OrganizationLogEntry].slice(-MAX_ORGANIZATION_LOG) };
    await write(next);
    await securityEvent(user, 'Updated the organization list (an account was ' + (kind === 'members' ? 'unlinked from ' : 'no longer excluded from ') + organization.name + ')'); // name-free: the IT Admin reads this; the reason and the company are in the list's staff-only log
    await enqueueFullReindex();
    return next;
  });
}

// ---- Suggestions: names that look like one organization and are not on the list yet. Computed here, read-only, never exported. ----
const GENERIC_FIRST = new Set(['the', 'department', 'dept', 'city', 'municipality', 'municipal', 'province', 'provincial', 'barangay', 'office', 'school', 'national', 'philippine', 'philippines', 'republic', 'university', 'college', 'institute', 'general', 'first', 'new', 'saint', 'san', 'santa']);
export type OrganizationSuggestion = { key: string; count: number; examples: string[] };
/** Pure: groups account names by their leading word(s); groups of 3 or more distinct names not covered by the list. */
export function suggestGroups(names: string[], list: OrganizationList): OrganizationSuggestion[] {
  const groups = new Map<string, Map<string, string>>();
  for (const original of names) {
    const key = companyName(original);
    if (!key || matchOrganization(original, list)) continue;
    const words = key.split(' ');
    const lead = GENERIC_FIRST.has(words[0]) ? words.slice(0, 3).join(' ') : words[0];
    if (lead.length < MIN_ORGANIZATION_NAME) continue;
    const bucket = groups.get(lead) || new Map<string, string>();
    if (!bucket.has(key)) bucket.set(key, original.trim());
    groups.set(lead, bucket);
  }
  return [...groups].filter(([, bucket]) => bucket.size >= 3).map(([key, bucket]) => ({ key, count: bucket.size, examples: [...bucket.values()].sort().slice(0, 5) }))
    .sort((a, b) => b.count - a.count || a.key.localeCompare(b.key)).slice(0, 100);
}
export async function organizationSuggestions(user: Staff): Promise<{ groups: OrganizationSuggestion[] }> {
  if (!canApproveProposal(user)) throw new AppError('Only the Head or an approving supervisor can see organization suggestions.', 403);
  const list = await getOrganizationList();
  const live = await db.all<{ data: string }>('SELECT data FROM inquiry_summaries');
  const names = live.map(row => (JSON.parse(row.data) as InquiryRecord).fields.company || '');
  const old = await db.all<{ account: string }>('SELECT account FROM historical_accounts');
  return { groups: suggestGroups([...names, ...old.map(row => row.account || '')], list) };
}
