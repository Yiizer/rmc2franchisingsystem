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
const PRUNE_BATCH = 5000, SLOT_KEY = 'health-sample-slot';

/** Records one event; never throws. Error events stop at ERROR_EVENTS_PER_HOUR per rolling hour so a crash loop cannot flood the table. */
export async function logHealth(event: HealthEvent): Promise<void> {
  try {
    const at = event.at ?? new Date().toISOString();
    if (event.service === 'error') {
      const since = new Date(Date.parse(at) - 3600000).toISOString();
      const row = await db.get<{ n: number | string }>("SELECT COUNT(*) AS n FROM health_events WHERE service='error' AND at>=?", since);
      if (Number(row?.n ?? 0) >= ERROR_EVENTS_PER_HOUR) return;
    }
    await db.run('INSERT INTO health_events (id,at,service,ok,ms,code,ref) VALUES (?,?,?,?,?,?,?)',
      randomUUID(), at, event.service, event.ok ? 1 : 0 as never, event.ms == null ? null : Math.round(event.ms), event.code ?? null, event.ref ?? null);
  } catch (error) {
    console.error('[health] log failed:', (error as { code?: string })?.code || 'error');
  }
}

/** True for exactly one caller per 5-minute slot across all instances. Compare-and-set on one settings key (the slot number
 * moves forward only when it still holds the value this caller read); writes no health row. */
export async function claimHealthSample(now = Date.now()): Promise<boolean> {
  const slot = Math.floor(now / SAMPLE_SLOT_MS), mine = jsonParam({ slot });
  try {
    const current = await db.get<{ data: string | { slot?: number } }>('SELECT data FROM settings WHERE key=?', SLOT_KEY);
    if (!current) {
      const first = await db.run('INSERT INTO settings(key,data) VALUES (?,?) ON CONFLICT (key) DO NOTHING', SLOT_KEY, mine);
      if (first.changes) return true;
      return false; // another caller created it in between: it holds this slot or a newer one
    }
    const stored = typeof current.data === 'string' ? JSON.parse(current.data) as { slot?: number } : current.data;
    if (Number(stored?.slot ?? 0) >= slot) return false; // the usual case: a read, no write
    const moved = await db.run('UPDATE settings SET data=? WHERE key=? AND data=?', mine, SLOT_KEY, jsonParam({ slot: stored?.slot }));
    return !!moved.changes;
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
