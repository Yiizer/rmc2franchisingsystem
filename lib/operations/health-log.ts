import { randomUUID } from 'node:crypto';
import { db, jsonParam } from './database';
import { files } from './file-store';

// IT console health log: one row per real event (a PDF made, an email sent, a sign-in, an error) plus the 5-minute
// database and storage samples. Nothing here may break the request that logs it, so every write swallows its errors.
export type HealthService = 'database' | 'storage' | 'inbox' | 'pdf' | 'email' | 'push' | 'signin' | 'error' | 'config';
export type HealthEvent = { service: HealthService; ok: boolean; ms?: number | null; code?: string | null; ref?: string | null; at?: string };
export type HealthRow = { id: string; at: string; service: HealthService; ok: boolean; ms: number | null; code: string | null; ref: string | null };

export const HEALTH_RETENTION_DAYS = 30;
export const SAMPLE_SLOT_MS = 300_000;
export const ERROR_EVENTS_PER_HOUR = 500;
export const SIGNIN_EVENTS_PER_HOUR = 2000;
const HOURLY_CAPS: Partial<Record<HealthService, number>> = { error: ERROR_EVENTS_PER_HOUR, signin: SIGNIN_EVENTS_PER_HOUR };
const PRUNE_BATCH = 5000, SLOT_PREFIX = 'health-sample-slot:';

/** Records one event; never throws. Error events stop at ERROR_EVENTS_PER_HOUR per rolling hour so a crash loop cannot flood
 * the table, and failed sign-ins at SIGNIN_EVENTS_PER_HOUR. Successful sign-ins are never capped (nor counted), so a run of
 * wrong passwords cannot blind the log to who got in. */
export async function logHealth(event: HealthEvent): Promise<void> {
  try {
    const at = event.at ?? new Date().toISOString();
    const failedOnly = event.service === 'signin';
    const cap = failedOnly && event.ok ? undefined : HOURLY_CAPS[event.service];
    if (cap) {
      const since = new Date(Date.parse(at) - 3600000).toISOString();
      const row = await db.get<{ n: number | string }>(`SELECT COUNT(*) AS n FROM health_events WHERE service=? AND at>=?${failedOnly ? ' AND ok=0' : ''}`, event.service, since);
      if (Number(row?.n ?? 0) >= cap) return;
    }
    await db.run('INSERT INTO health_events (id,at,service,ok,ms,code,ref) VALUES (?,?,?,?,?,?,?)',
      randomUUID(), at, event.service, event.ok ? 1 : 0 as never, event.ms == null ? null : Math.round(event.ms), event.code ?? null, event.ref ?? null);
  } catch (error) {
    console.error('[health] log failed:', (error as { code?: string })?.code || 'error');
  }
}

/** True for exactly one caller per 5-minute slot across all instances: the first INSERT of the slot's settings key wins
 * (same pattern as claimReminderSlot). Older slot keys are removed by the winner. Writes no health row. */
export async function claimHealthSample(now = Date.now()): Promise<boolean> {
  const key = SLOT_PREFIX + String(Math.floor(now / SAMPLE_SLOT_MS)).padStart(12, '0');
  try {
    if (await db.get('SELECT key FROM settings WHERE key=?', key)) return false; // the usual case: a read, no write
    const claimed = await db.run('INSERT INTO settings(key,data) VALUES (?,?) ON CONFLICT (key) DO NOTHING', key, jsonParam({ at: new Date(now).toISOString() }));
    // Older slots: every key between the prefix and this key starts with the prefix (keys compare byte by byte), so no LIKE.
    if (claimed.changes) await db.run('DELETE FROM settings WHERE key>=? AND key<?', SLOT_PREFIX, key);
    return !!claimed.changes;
  } catch (error) {
    console.error('[health] slot claim failed:', (error as { code?: string })?.code || 'error');
    return false;
  }
}

async function timed(run: () => Promise<unknown>): Promise<{ ok: boolean; ms: number; code: string | null }> {
  const started = Date.now();
  try { await run(); return { ok: true, ms: Date.now() - started, code: null }; }
  catch (error) { return { ok: false, ms: Date.now() - started, code: (error as { code?: string })?.code || (error instanceof Error ? error.name : 'error') }; }
}

/** The 5-minute check: database round trip, storage put/get/delete of a probe object, then retention. */
export async function runHealthSample(): Promise<void> {
  await logHealth({ service: 'database', ...await timed(() => db.get('SELECT 1 AS one')) });
  const key = 'health-probe/' + randomUUID() + '.txt', body = new TextEncoder().encode('ok');
  const storage = await timed(async () => {
    const store = files();
    try {
      await store.put(key, body, { contentType: 'text/plain', mode: 'create' });
      await store.get(key);
    } finally { await store.delete(key).catch(() => undefined); }
  });
  await logHealth({ service: 'storage', ...storage });
  await pruneHealth();
}

/** Deletes events older than HEALTH_RETENTION_DAYS, at most 5,000 per call. Returns how many went. */
export async function pruneHealth(now = Date.now()): Promise<number> {
  try {
    const cutoff = new Date(now - HEALTH_RETENTION_DAYS * 86400000).toISOString();
    const result = await db.run('DELETE FROM health_events WHERE id IN (SELECT id FROM health_events WHERE at<? ORDER BY at LIMIT ?)', cutoff, PRUNE_BATCH);
    return result.changes;
  } catch (error) {
    console.error('[health] prune failed:', (error as { code?: string })?.code || 'error');
    return 0;
  }
}

/** Events at or after `since` (ISO time), oldest first, optionally only some services. */
export async function healthRows(since: string, services?: HealthService[]): Promise<HealthRow[]> {
  const filter = services?.length ? ` AND service IN (${services.map(() => '?').join(',')})` : '';
  const rows = await db.all<{ id: string; at: string; service: HealthService; ok: boolean | number; ms: number | null; code: string | null; ref: string | null }>(
    `SELECT id,at,service,ok,ms,code,ref FROM health_events WHERE at>=?${filter} ORDER BY at, id`, since, ...(services ?? []));
  return rows.map(row => ({ ...row, ok: row.ok === true || row.ok === 1, ms: row.ms == null ? null : Number(row.ms) }));
}
