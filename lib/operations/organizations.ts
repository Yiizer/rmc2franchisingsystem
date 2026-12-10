import { companyName } from './company-names';

// Parent organizations (DOST, DepEd, big company groups ...). Pure and client-safe: no database or server imports.
// An account name that matches an organization joins its group automatically; a name that is only the parent ("DOST")
// has no unit yet and blocks the proposal until the unit is given (PO 2026-12-10).
export type OrganizationSector = 'Government' | 'DepEd' | 'Private';
/** A company a supervisor linked by hand. `key` is the normalized company key used for matching; `name` is what was linked, as typed. */
export type OrganizationMember = { key: string; name: string; linkedBy: string; linkedAt: string };
export type Organization = {
  id: string;
  name: string;
  sector: OrganizationSector;
  /** Every name it is known by ("DOST", "Department of Science and Technology" ...). `name` counts as one too. */
  names: string[];
  members: OrganizationMember[];
  /** Companies that are NOT part of this organization although a name matches ("DOLE Philippines" is not the department). Same shape as members. */
  excludes: OrganizationMember[];
};
/** Staff-only trail of hand-made changes that leave no inquiry behind (an unlink). Newest last, the last 200 kept; written by the server only. */
export type OrganizationLogEntry = { at: string; by: string; action: 'unlink' | 'unexclude'; organizationId: string; member: string; name: string; note: string };
export const MAX_ORGANIZATION_LOG = 200;
export type OrganizationList = { organizations: Organization[]; updatedAt?: string; updatedBy?: string; log?: OrganizationLogEntry[] };

export const MIN_ORGANIZATION_NAME = 3;
/** Members plus exclusions one organization may hold (the list is one settings row that is read on every request). */
export const MAX_ORGANIZATION_LINKS = 5000;
const FILLER_PHRASE = /\brepublic of the philippines\b/g, FILLER_WORD = /\b(?:the|philippines)\b/g;
/** The comparison key of a name: company() rules, so "DOST Inc." and "dost incorporated" are one. */
export const organizationKey = (value: string) => companyName(value);
const stripFiller = (key: string) => key.replace(FILLER_PHRASE, ' ').replace(FILLER_WORD, ' ').replace(/\s+/g, ' ').trim();
/** The key a name is matched and de-duplicated by: organizationKey with the filler words dropped ("The Philippines" is nothing; "DOST Philippines" is "dost"). */
export const organizationNameKey = (value: string) => stripFiller(organizationKey(value));
/** Keys (filler words dropped) an organization is known by; names shorter than 3 characters never match. */
export function organizationNameKeys(organization: Pick<Organization, 'name' | 'names'>): string[] {
  return [...new Set([organization.name, ...organization.names].map(organizationNameKey).filter(key => key.length >= MIN_ORGANIZATION_NAME))];
}
export type OrganizationMatch = { organization: Organization; unitMissing: boolean };

// A short acronym (3-4 letters, one word: DOLE, DOT, DOE, DOH ...) is also an ordinary word or name ("Dole Philippines Inc", "Polka Dot Corp",
// "John Doe Trading"), so it matches only when it is written in capitals in the company text as typed (PO 2026-12-10). Longer names are unchanged.
const SHORT_ACRONYM = /^\p{L}{3,4}$/u;
type PreparedName = { key: string; acronym: boolean; spellings: Set<string> };
type Prepared = { organization: Organization; members: Set<string>; excludes: Set<string>; names: PreparedName[] };
// One pass per list object (the saved list is memoised, so this runs once per change, not once per record).
const preparedLists = new WeakMap<OrganizationList, Prepared[]>();
function prepared(list: OrganizationList): Prepared[] {
  let result = preparedLists.get(list);
  if (!result) {
    result = list.organizations.map(organization => {
      const names = new Map<string, PreparedName>();
      for (const value of [organization.name, ...organization.names]) {
        const key = organizationNameKey(value);
        if (key.length < MIN_ORGANIZATION_NAME) continue;
        const entry = names.get(key) || { key, acronym: SHORT_ACRONYM.test(key), spellings: new Set<string>() };
        entry.spellings.add(value.trim());
        names.set(key, entry);
      }
      return { organization, members: new Set(organization.members.map(member => member.key)), excludes: new Set((organization.excludes || []).map(item => item.key)), names: [...names.values()] };
    });
    preparedLists.set(list, result);
  }
  return result;
}
/** The words of the company text as typed (accents removed), for the capitals rule. */
const typedWords = (value: string) => value.normalize('NFKD').replace(/\p{M}/gu, '').split(/[^\p{L}\p{N}]+/u).filter(Boolean);
const writtenInCapitals = (words: string[], name: PreparedName) => words.some(word => word.toLowerCase() === name.key && (word === word.toUpperCase() || name.spellings.has(word)));
/**
 * Which organization an account name belongs to.
 *  - a hand-linked member (normalized company key) always matches and never lacks a unit;
 *  - otherwise an organization name appearing in the company as whole words matches (a 3-4 letter acronym only when typed in capitals,
 *    or when it is the whole account name in any case);
 *  - unitMissing: after dropping filler words the company IS one of the names (e.g. "DOST"); anything more is a unit;
 *  - when several match, a member beats a name, then the longest matching name wins.
 */
export function matchOrganization(companyValue: string, list: OrganizationList | undefined | null): OrganizationMatch | null {
  if (!list) return null;
  const key = organizationKey(companyValue);
  if (!key) return null;
  const bare = stripFiller(key), padded = ' ' + bare + ' ';
  let words: string[] | undefined, best: { organization: Organization; score: number; unitMissing: boolean } | null = null;
  for (const item of prepared(list)) {
    if (item.excludes.has(key)) continue; // supervisor said: not part of this one; the next-best organization may still match
    let score = -1, unitMissing = false;
    if (item.members.has(key)) score = Number.MAX_SAFE_INTEGER;
    else for (const name of item.names) {
      if (!padded.includes(' ' + name.key + ' ')) continue;
      // The whole account name is just the acronym ("dost", any case): that is the organization with no unit, so it is held for the unit.
      if (name.acronym && key !== name.key && !writtenInCapitals(words ??= typedWords(companyValue), name)) continue;
      score = Math.max(score, name.key.length);
      if (name.key === bare) unitMissing = true;
    }
    if (score >= 0 && (!best || score > best.score)) best = { organization: item.organization, score, unitMissing };
  }
  return best ? { organization: best.organization, unitMissing: best.unitMissing } : null;
}

const national = (id: string, name: string, full: string, sector: OrganizationSector = 'Government'): Organization => ({ id: 'org-' + id, name, sector, names: [name, full], members: [], excludes: [] });
/** Public Philippine national department names only. The PO edits the list from here. Used until a list is saved. */
export const DEFAULT_ORGANIZATIONS: OrganizationList = { organizations: [
  national('dost', 'DOST', 'Department of Science and Technology'),
  national('deped', 'DepEd', 'Department of Education', 'DepEd'),
  national('doh', 'DOH', 'Department of Health'),
  national('dpwh', 'DPWH', 'Department of Public Works and Highways'),
  national('dilg', 'DILG', 'Department of the Interior and Local Government'),
  national('denr', 'DENR', 'Department of Environment and Natural Resources'),
  national('dole', 'DOLE', 'Department of Labor and Employment'),
  national('dti', 'DTI', 'Department of Trade and Industry'),
  national('dswd', 'DSWD', 'Department of Social Welfare and Development'),
  national('dict', 'DICT', 'Department of Information and Communications Technology'),
  national('dof', 'DOF', 'Department of Finance'),
  national('dbm', 'DBM', 'Department of Budget and Management'),
  national('dotr', 'DOTr', 'Department of Transportation'),
  national('doe', 'DOE', 'Department of Energy'),
  national('dfa', 'DFA', 'Department of Foreign Affairs'),
  national('dnd', 'DND', 'Department of National Defense'),
  national('doj', 'DOJ', 'Department of Justice'),
  national('dot', 'DOT', 'Department of Tourism'),
  national('dhsud', 'DHSUD', 'Department of Human Settlements and Urban Development'),
  national('dar', 'DAR', 'Department of Agrarian Reform'),
  national('dmw', 'DMW', 'Department of Migrant Workers'),
  { id: 'org-da', name: 'Department of Agriculture', sector: 'Government', names: ['Department of Agriculture'], members: [], excludes: [] },
] };
