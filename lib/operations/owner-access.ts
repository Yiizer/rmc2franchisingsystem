import { allUsers } from './database';
import { normalizePlace, type DivisionTable } from './divisions';
import type { Staff } from './types';

// Whose clients a Division Head / SOA may see and act on (PO, 2026-11-19). An SOA: only their own. A Division Head: their own plus those of every
// SOA (active or not) whose account is in the Division Head's division today. Never another division. Staff roles get an empty set.
export async function visibleOwnerIds(user: Staff): Promise<Set<string>> {
  if (user.role === 'SOA') return new Set([user.id]);
  if (user.role !== 'DivisionHead') return new Set();
  const ids = new Set([user.id]);
  if (user.division) for (const person of await allUsers()) if (person.role === 'SOA' && person.division === user.division) ids.add(person.id);
  return ids;
}

/** The branches of one division in today's table (names as listed). */
export function divisionBranches(table: DivisionTable, division: string | undefined): string[] {
  return table.divisions.find(entry => entry.name === division)?.branches.map(branch => branch.name) || [];
}
/** The listed branch name when `branch` is one of the division's branches today, else undefined ("Branch not set"). */
export function listedBranch(table: DivisionTable, division: string | undefined, branch: string | undefined): string | undefined {
  const key = normalizePlace(branch || '');
  return key ? divisionBranches(table, division).find(name => normalizePlace(name) === key) : undefined;
}
