import { AppError, allUsers, catalog, db } from './database';
import { healthRows, type HealthRow, type HealthService } from './health-log';
import { ALERT_TITLES } from './app-alerts';
import { canSeeItConsole } from './permissions';
import { mailStatus } from './mail-config';
import { jsonText } from './sql-dialect';
import { inboundConnected } from './inbound';
import type { ItActivity, ItAttention, ItBootstrap, ItCell, ItEmails, ItEmailStatus, ItHourCount, ItInbox, ItLatestError, ItOverview, ItScreen, ItSearch, ItServiceName, ItServiceRow, ItSessions, ItSignins, Notice, ProblemReportStatus, Staff } from './types';

// Read-only data behind GET it/<view> (IT Admin only). Everything is derived from the health log and the existing tables.
// Privacy: nothing here selects an email address, an email subject or body, a client or company name, or form content.
// Outbox rows give status, kind, inquiry reference and times; error messages have anything that looks like an address removed.
export type { ItCell as Cell };
const HOUR = 3600000, DAY = 86400000, MANILA = 8 * HOUR, WAIT_LIMIT = 15 * 60000;
const SERVICES: ItServiceName[] = ['inbox', 'database', 'storage', 'pdf', 'email', 'push'];
const LABELS: Record<ItServiceName, string> = { inbox: 'Inbox check', database: 'Database', storage: 'File storage', pdf: 'PDF converter', email: 'Outgoing email', push: 'Phone alerts' };
const DETAIL_MAX = 40;
/** Joins the parts that still fit in DETAIL_MAX characters (the first part always shows). */
const fit = (...parts: (string | false | null | undefined)[]) => parts.filter(Boolean).reduce<string>((out, part) => !out ? String(part) : (out + ' · ' + part).length <= DETAIL_MAX ? out + ' · ' + part : out, '');
const SCREENS: Record<ItServiceName, ItScreen> = { inbox: 'inbox', database: 'storage', storage: 'storage', pdf: 'integrations', email: 'emails', push: 'integrations' };

function guard(user: Staff) { if (!canSeeItConsole(user)) throw new AppError('Only the IT Admin can use the IT console.', 403); }
const maskEmail = (text: string, max = 300) => String(text || '').replace(/\S+@\S+/g, '[email]').slice(0, max);
/** Free text from browsers and servers (error messages, page names): first line only, quoted parts and long digit runs removed
 * (they can hold names, phone numbers or form values), email addresses masked, 160 characters at most. */
const redact = (text: unknown, max = 160) => maskEmail(String(text ?? '').split(/\r?\n/)[0]
  .replace(/"[^"]*"/g, '"…"').replace(/'[^']*'/g, "'…'").replace(/`[^`]*`/g, '`…`').replace(/\d{6,}/g, '#'), 10000).slice(0, Math.min(max, 160));
const parseData = (text: string): Record<string, unknown> => { try { const value = JSON.parse(text); return value && typeof value === 'object' ? value : {}; } catch { return {}; } };
const hourStart = (now: number) => Math.floor(now / HOUR) * HOUR;
const windowStart = (now: number) => hourStart(now) - 23 * HOUR;
const cellIndex = (at: string, now: number) => { const i = Math.floor((Date.parse(at) - windowStart(now)) / HOUR); return i >= 0 && i < 24 ? i : -1; };
const manilaDayStart = (now: number) => Math.floor((now + MANILA) / DAY) * DAY - MANILA;
const manilaDay = (ms: number) => new Date(ms + MANILA).toISOString().slice(0, 10);
const manilaClock = (ms: number) => new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'Asia/Manila' }).format(new Date(ms));
const ago = (from: number, now: number) => { const m = Math.max(0, Math.floor((now - from) / 60000)); return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.floor(m / 60)} h ${m % 60} min ago` : `${Math.floor(m / 1440)} d ago`; };
const emptyHours = () => Array.from({ length: 24 }, () => ({ ok: 0, failed: 0 }));

/** 24 hourly counts, oldest first; entry i covers hour [H-23+i, H-22+i) with H the start of the current hour. */
export function stripCounts(rows: { at: string; ok: boolean }[], now: number): ItHourCount[] {
  const counts = Array.from({ length: 24 }, () => ({ ok: 0, failed: 0 }));
  for (const row of rows) { const i = cellIndex(row.at, now); if (i >= 0) counts[i][row.ok ? 'ok' : 'failed']++; }
  return counts;
}
const cellOf = ({ ok, failed }: ItHourCount): ItCell => !ok && !failed ? 'none' : !failed ? 'ok' : !ok ? 'bad' : 'warn';
/** 24 cells, oldest first, in the same hours as stripCounts. */
export function stripCells(rows: { at: string; ok: boolean }[], now: number): ItCell[] { return stripCounts(rows, now).map(cellOf); }
const raise = (cell: ItCell, to: ItCell): ItCell => cell === 'bad' || (cell === 'warn' && to !== 'bad') ? cell : to;

type Names = Map<string, Staff>;
const nameOf = (names: Names, id: string) => names.get(id)?.name || id;

const OUTBOX_STATUS: Record<string, ItEmailStatus | undefined> = { sent: 'sent', ready: 'waiting', sending: 'waiting', failed: 'failed', uncertain: 'unclear' };
type OutboxRow = { id: string; inquiry: string; kind: string; status: ItEmailStatus; createdAt: string; waitingSince: string };
async function outboxRows(since: string, includeWaiting: boolean): Promise<OutboxRow[]> {
  const created = jsonText(db, 'data', 'createdAt');
  const rows = await db.all<{ id: string; inquiry_id: string; kind: string; status: string; data: string }>(
    `SELECT id,inquiry_id,kind,status,data FROM outbox WHERE ${includeWaiting ? "status IN ('ready','sending') OR " : ''}COALESCE(${created},'')>=? ORDER BY COALESCE(${created},'') DESC LIMIT 1000`, since);
  return rows.flatMap(row => {
    let data: { createdAt?: string; sendingAt?: string } = {};
    try { data = JSON.parse(row.data) || {}; } catch { /* a malformed row still lists */ }
    const status = OUTBOX_STATUS[row.status];
    if (!status) return []; // a status this console does not know is skipped, not called a failure
    const createdAt = data.createdAt || '';
    return [{ id: row.id, inquiry: row.inquiry_id, kind: row.kind, status, createdAt, waitingSince: data.sendingAt || createdAt }];
  });
}

type Row = ItServiceRow & { explain: string };
const NOTHING_YET: Partial<Record<ItServiceName, string>> = { pdf: 'No PDF made yet', email: 'No email sent yet', push: 'No phone alert sent yet' };
function generic(service: ItServiceName, rows: HealthRow[], now: number): Pick<Row, 'state' | 'now' | 'detail' | 'explain'> {
  const label = LABELS[service], last = rows[rows.length - 1];
  if (!last) return { state: 'unknown', now: 'Not checked yet', detail: NOTHING_YET[service] || 'No check in the last 24 hours', explain: `${label} has no check in the last 24 hours.` };
  const lastOk = [...rows].reverse().find(row => row.ok), at = Date.parse(last.at);
  if (!last.ok) {
    const worked = lastOk ? 'Last worked ' + ago(Date.parse(lastOk.at), now) : 'No success in 24 hours';
    return { state: 'bad', now: 'Failing', detail: fit(worked, last.code), explain: `${label} is failing. ${worked}${last.code ? ' (' + last.code + ')' : ''}.` };
  }
  const recentFailures = rows.filter(row => !row.ok && Date.parse(row.at) >= now - HOUR).length;
  const failures = `${recentFailures} failure${recentFailures === 1 ? '' : 's'}`;
  if (recentFailures) return { state: 'warn', now: 'Had failures', detail: `${failures} in the last hour`, explain: `${label} had ${failures} in the last hour; the last check ${ago(at, now)} worked.` };
  const ms = last.ms != null ? last.ms + ' ms' : '';
  return { state: 'ok', now: 'Working', detail: service === 'database' && ms ? 'Answers in ' + ms : fit('Last check ' + ago(at, now), ms), explain: '' };
}

async function serviceRows(rows: HealthRow[], now: number, inboxConnected: boolean): Promise<Row[]> {
  const by = (service: HealthService) => rows.filter(row => row.service === service);
  const dayAgo = now - DAY;
  const out: Row[] = [];
  for (const service of SERVICES) {
    const mine = by(service).filter(row => Date.parse(row.at) >= dayAgo);
    const counts = stripCounts(mine, now);
    let cells = counts.map(cellOf);
    let row: Row = { service, ...generic(service, mine, now), cells, counts };
    if (service === 'inbox' && !inboxConnected) {
      // No inbound mailbox is configured (inboundConnected: smtp mode with a user and app password): nothing to check, not a problem.
      row = { service, state: 'unknown', now: 'Not set up', detail: 'No inbox is connected', explain: '', cells: Array(24).fill('none'), counts: counts.map(() => ({ ok: 0, failed: 0 })) };
    } else if (service === 'inbox') {
      // The app was in use (2 or more database samples that hour) and no inbox check worked: that hour is bad.
      const samples = Array(24).fill(0);
      for (const r of by('database')) { const i = cellIndex(r.at, now); if (i >= 0) samples[i]++; }
      cells = cells.map((cell, i) => samples[i] >= 2 && !counts[i].ok ? 'bad' : cell);
      row = { ...row, cells };
      // Missed: the app was in use in the last 30 minutes (any database sample) and no inbox check worked in that time.
      const recent = now - 1800000;
      if (by('database').some(r => Date.parse(r.at) >= recent && Date.parse(r.at) <= now) && !mine.some(r => r.ok && Date.parse(r.at) >= recent))
        row = { ...row, state: 'bad', now: 'Missed', detail: 'No check in 30 min while in use', explain: 'The app was in use and no inbox check worked in the last 30 minutes, so new form emails may not be in the app yet.' };
      if (row.state !== 'ok') row.action = 'run-inbox';
    }
    if (service === 'email') {
      const boxes = await outboxRows(new Date(now - 7 * DAY).toISOString(), true), nowIso = new Date(now).toISOString();
      const sentAt = new Map<string, number>(), lastRow = new Map<string, number>();
      for (const r of mine) if (r.ref) lastRow.set(r.ref, Date.parse(r.at));
      const when = (box: OutboxRow) => lastRow.get(box.id) ?? Date.parse(box.createdAt || nowIso);
      for (const box of boxes) if (box.status === 'sent') sentAt.set(box.inquiry, Math.max(sentAt.get(box.inquiry) ?? 0, when(box)));
      const waiting = boxes.filter(box => box.status === 'waiting' && now - Date.parse(box.waitingSince || nowIso) > WAIT_LIMIT);
      const failed = boxes.filter(box => box.status === 'failed' && when(box) >= dayAgo && (sentAt.get(box.inquiry) ?? 0) <= when(box));
      const unclear = boxes.filter(box => box.status === 'unclear');
      for (const box of waiting) { const i = cellIndex(box.waitingSince, now); if (i >= 0) cells[i] = raise(cells[i], 'warn'); }
      const emails = (n: number) => `${n} email${n === 1 ? '' : 's'}`;
      const base = { service, cells, counts, action: 'view-emails' as const };
      if (failed.length) row = { ...base, state: 'bad', now: 'Failing', detail: `${failed.length} failed, not sent again`, explain: `${emails(failed.length)} failed in the last 24 hours and ${failed.length === 1 ? 'was' : 'were'} not sent again.` };
      else if (waiting.length) { const oldest = ago(Math.min(...waiting.map(box => Date.parse(box.waitingSince))), now); row = { ...base, state: 'warn', now: 'Slow', detail: fit(`${waiting.length} waiting`, 'oldest ' + oldest), explain: `${emails(waiting.length)} waiting over 15 minutes, the oldest since ${oldest}.` }; }
      else if (unclear.length) row = { ...base, state: 'warn', now: 'Delivery unclear', detail: `${unclear.length} may not have arrived`, explain: `${emails(unclear.length)} may not have been delivered; the Head confirms after checking the Sent folder.` };
      else row = { service, cells, counts, ...(mine.length || boxes.length ? { state: 'ok' as const, now: 'Working', detail: `${mine.filter(r => r.ok).length} sent in the last 24 hours`, explain: '' } : generic(service, mine, now)) };
    }
    out.push(row);
  }
  return out;
}

async function kindRows(rows: HealthRow[]) {
  const counts = new Map<string, number>();
  for (const row of rows) if (row.service === 'error' && row.ref) counts.set(row.ref, (counts.get(row.ref) || 0) + 1);
  const ids = [...counts.keys()];
  const info = new Map<string, { message: string; status: ProblemReportStatus }>();
  for (let i = 0; i < ids.length; i += 50) {
    const part = ids.slice(i, i + 50);
    for (const row of await db.all<{ id: string; status: string; data: string }>(`SELECT id,status,data FROM problem_reports WHERE id IN (${part.map(() => '?').join(',')})`, ...part)) {
      info.set(row.id, { message: redact(parseData(row.data).description), status: row.status as ProblemReportStatus });
    }
  }
  return [...counts].map(([id, count]) => ({ id, count, message: info.get(id)?.message || 'Error no longer on file', status: info.get(id)?.status })).sort((a, b) => b.count - a.count || a.id.localeCompare(b.id));
}

/** A spike needs the largest hour to be at least 3 AND at least 3x the usual, where usual = the median (lower middle) of the OTHER hours that had errors (0 if none). */
async function findSpike(perHour: number[], rows: HealthRow[], now: number) {
  const peak = Math.max(...perHour);
  if (peak < 3) return undefined;
  const hour = perHour.indexOf(peak);
  const others = perHour.filter((n, i) => n > 0 && i !== hour).sort((a, b) => a - b);
  const usual = others.length ? others[Math.floor((others.length - 1) / 2)] : 0;
  if (peak < 3 * usual) return undefined;
  const end = windowStart(now) + (hour + 1) * HOUR;
  const change = [...rows].reverse().find(row => row.service === 'config' && Date.parse(row.at) >= end - 1800000 && Date.parse(row.at) < end);
  let label = `${peak} errors in one hour`;
  if (change) {
    const time = manilaClock(Date.parse(change.at));
    if (change.ref === 'divisions') label = `The division table was changed ${time}`;
    else { const template = (await catalog().catch(() => [])).find(item => item.id === change.ref); label = `Template "${template?.name || change.ref}" was published ${time}`; }
  }
  return { hour, label };
}

async function lockedAccounts(now: number, names: Names) {
  const rows = await db.all<{ key: string; blocked_until: number | string }>("SELECT key,blocked_until FROM auth_attempts WHERE key>='login-user:' AND key<'login-user;' AND blocked_until>CAST(? AS BIGINT) ORDER BY blocked_until DESC LIMIT 50", now);
  return rows.map(row => { const id = row.key.slice('login-user:'.length); return { id, name: nameOf(names, id), until: new Date(Number(row.blocked_until)).toISOString() }; });
}

const staffMap = async (): Promise<Names> => new Map((await allUsers()).map(person => [person.id, person]));

/** `inboxConnected` defaults to whether an inbound mailbox is configured; tests pass it. */
export async function itOverview(user: Staff, now = Date.now(), { inboxConnected = inboundConnected() }: { inboxConnected?: boolean } = {}): Promise<ItOverview> {
  guard(user);
  const names = await staffMap(), dayStart = manilaDayStart(now);
  const rows = await healthRows(new Date(Math.min(windowStart(now), dayStart)).toISOString());
  const rowsWithText = await serviceRows(rows, now, inboxConnected);
  const services: ItServiceRow[] = rowsWithText.map(row => { const { explain, ...shown } = row; void explain; return shown; });
  const headline = (row: ItServiceRow) => `${LABELS[row.service]} ${row.now.toLowerCase()}`;
  const problems = rowsWithText.filter(row => row.state === 'bad' || row.state === 'warn');
  const lead = problems.find(row => row.state === 'bad') || problems[0];

  const errorRows = rows.filter(row => row.service === 'error' && cellIndex(row.at, now) >= 0);
  const perHour = Array(24).fill(0);
  for (const row of errorRows) perHour[cellIndex(row.at, now)]++;
  const kinds = await kindRows(errorRows);
  const spike = await findSpike(perHour, rows, now);

  const latest = (await db.all<{ id: string; status: string; data: string }>("SELECT id,status,data FROM problem_reports WHERE id>='err-' AND id<'err.' ORDER BY at DESC LIMIT 50"))
    .map((row): ItLatestError => { const d = parseData(row.data); return { id: row.id, message: redact(d.description), page: redact(d.page, 80), count: Number(d.count || 1), lastAt: String(d.lastAt || ''), status: row.status as ProblemReportStatus }; })
    .sort((a, b) => b.lastAt.localeCompare(a.lastAt)).slice(0, 5);

  const today = rows.filter(row => Date.parse(row.at) >= dayStart);
  const count = (service: HealthService, test: (row: HealthRow) => boolean) => today.filter(row => row.service === service && test(row)).length;
  const locked = await lockedAccounts(now, names);
  const newReports = Number((await db.get<{ n: number | string }>("SELECT COUNT(*) AS n FROM problem_reports WHERE status='new' AND NOT (id>='err-' AND id<'err.')"))?.n || 0);

  const attention: ItAttention[] = problems.map(row => ({ tone: row.state === 'bad' ? 'bad' : 'warn', title: headline(row), detail: row.explain || row.detail, screen: SCREENS[row.service], action: row.service === 'email' ? 'Open Emails' : row.service === 'inbox' ? 'Open Inbox' : 'Open details' }));
  if (spike) attention.push({ tone: 'warn', title: 'Errors jumped', detail: spike.label, screen: 'errors', ref: kinds[0]?.id, action: 'Open Errors' });
  const fresh = kinds.filter(kind => kind.status === 'new');
  if (fresh.length) attention.push({ tone: 'warn', title: `${fresh.length} new error${fresh.length === 1 ? '' : 's'} not looked at`, detail: fresh[0].message, screen: 'errors', ref: fresh[0].id, action: 'Open Errors' });
  if (newReports) attention.push({ tone: 'warn', title: `${newReports} new problem report${newReports === 1 ? '' : 's'}`, detail: 'Staff reported a problem and nobody has opened it yet.', screen: 'reports', action: 'Open Reports' });
  if (locked.length) attention.push({ tone: 'warn', title: `${locked.length} account${locked.length === 1 ? ' is' : 's are'} locked`, detail: locked.map(item => item.name).slice(0, 3).join(', '), screen: 'signins', ref: locked[0].id, action: 'Open Sign-ins' });
  const unclear = (await outboxRows(new Date(now - 7 * DAY).toISOString(), false)).filter(box => box.status === 'unclear');
  if (unclear.length) attention.push({ tone: 'warn', title: `${unclear.length} email${unclear.length === 1 ? '' : 's'} may not have been delivered`, detail: 'The Head confirms these after checking the Sent folder.', screen: 'emails', action: 'Open Emails' });
  attention.sort((a, b) => (a.tone === b.tone ? 0 : a.tone === 'bad' ? -1 : 1));

  const events = await db.all<{ at: string; actor_id: string; action: string }>('SELECT at,actor_id,action FROM security_events ORDER BY at DESC LIMIT 8');
  return {
    checkedAt: new Date(now).toISOString(),
    verdict: { problems: problems.length, ...(lead ? { first: headline(lead) } : {}) },
    services,
    errors: { total: perHour.reduce((a, b) => a + b, 0), perHour, kinds: kinds.slice(0, 5).map(({ id, message, count: n }) => ({ id, message, count: n })), ...(spike ? { spike } : {}) },
    latestErrors: latest, attention: attention.slice(0, 5),
    today: {
      signedIn: new Set(today.filter(row => row.service === 'signin' && row.ok && row.ref).map(row => row.ref)).size,
      activeAccounts: [...names.values()].filter(person => person.active).length,
      wrongPasswords: count('signin', row => row.code === 'wrong-password'), locked: count('signin', row => row.code === 'locked'),
      emailsSent: count('email', row => row.ok), emailsFailed: count('email', row => !row.ok),
      pdfsMade: count('pdf', row => row.ok), pdfsFailed: count('pdf', row => !row.ok),
    },
    activity: events.map(event => ({ at: event.at, actor: nameOf(names, event.actor_id), action: maskEmail(event.action) })),
  };
}

export async function itEmails(user: Staff, now = Date.now()): Promise<ItEmails> {
  guard(user);
  const since = new Date(now - 7 * DAY).toISOString();
  const [boxes, rows] = await Promise.all([outboxRows(since, false), healthRows(since, ['email'])]);
  const byRef = new Map<string, HealthRow[]>();
  for (const row of rows) if (row.ref) byRef.set(row.ref, [...(byRef.get(row.ref) || []), row]);
  const counts: ItEmails['counts'] = { sent: 0, waiting: 0, failed: 0, unclear: 0 };
  // Slice first, then count: the totals are the sum of the rows shown.
  const list = boxes.slice(0, 200).map(box => {
    const tries = byRef.get(box.id) || [], last = tries[tries.length - 1];
    counts[box.status]++;
    return { id: box.id, kind: box.kind, reference: box.inquiry, status: box.status, attempts: tries.length, code: last && !last.ok ? last.code : null, createdAt: box.createdAt, updatedAt: last?.at || box.waitingSince || box.createdAt };
  });
  return { rows: list, counts };
}

export async function itInbox(user: Staff, now = Date.now()): Promise<ItInbox> {
  guard(user);
  const rows = await healthRows(new Date(now - 7 * DAY).toISOString(), ['inbox']);
  const perHour = emptyHours();
  for (const row of rows) { const i = cellIndex(row.at, now); if (i >= 0) perHour[i][row.ok ? 'ok' : 'failed']++; }
  const lastOk = [...rows].reverse().find(row => row.ok), lastFailure = [...rows].reverse().find(row => !row.ok);
  const firstDay = manilaDayStart(now) - 6 * DAY;
  const days = Array.from({ length: 7 }, (_, i) => ({ day: manilaDay(firstDay + i * DAY), added: 0, imported: 0 }));
  for (const row of await db.all<{ received_at: string; state: string }>('SELECT received_at,state FROM inbound_messages WHERE received_at>=?', new Date(firstDay).toISOString())) {
    const slot = days.find(item => item.day === manilaDay(Date.parse(row.received_at)));
    if (slot) { slot.added++; if (row.state === 'imported') slot.imported++; }
  }
  return { ...(lastOk ? { lastOk: lastOk.at } : {}), ...(lastFailure ? { lastFailure: { at: lastFailure.at, code: lastFailure.code || 'error' } } : {}), perHour, addedPerDay: days };
}

export async function itSignins(user: Staff, now = Date.now()): Promise<ItSignins> {
  guard(user);
  const names = await staffMap();
  const rows = (await healthRows(new Date(windowStart(now)).toISOString(), ['signin'])).filter(row => Date.parse(row.at) <= now);
  const perHour = emptyHours(), failures = new Map<string, { count: number; lastAt: string }>();
  for (const row of rows) {
    const i = cellIndex(row.at, now); if (i >= 0) perHour[i][row.ok ? 'ok' : 'failed']++;
    if (!row.ok) { const id = row.ref || '', known = failures.get(id); failures.set(id, { count: (known?.count || 0) + 1, lastAt: row.at > (known?.lastAt || '') ? row.at : known!.lastAt }); }
  }
  return {
    perHour, locked: await lockedAccounts(now, names),
    failures: [...failures].map(([id, item]) => ({ id, name: id ? nameOf(names, id) : 'Unknown account', ...item })).sort((a, b) => b.count - a.count || b.lastAt.localeCompare(a.lastAt)).slice(0, 20),
  };
}

export async function itSessions(user: Staff, now = Date.now()): Promise<ItSessions> {
  guard(user);
  const names = await staffMap();
  const [open, signins] = await Promise.all([
    db.all<{ user_id: string; n: number | string; expires: string }>('SELECT user_id,COUNT(*) AS n,MAX(expires) AS expires FROM sessions WHERE expires>? GROUP BY user_id', new Date(now).toISOString()),
    healthRows(new Date(now - 7 * DAY).toISOString(), ['signin']),
  ]);
  const last = new Map<string, string>();
  for (const row of signins) if (row.ok && row.ref) last.set(row.ref, row.at);
  const rows = open.flatMap(row => { const person = names.get(row.user_id); return person ? [{ id: person.id, name: person.name, role: person.role, sessions: Number(row.n), ...(last.has(person.id) ? { lastSignIn: last.get(person.id) } : {}), expires: row.expires }] : []; });
  return { rows: rows.sort((a, b) => a.name.localeCompare(b.name)) };
}

export async function itActivity(user: Staff, _now = Date.now()): Promise<ItActivity> {
  guard(user);
  const names = await staffMap();
  const rows = await db.all<{ at: string; actor_id: string; action: string }>('SELECT at,actor_id,action FROM security_events ORDER BY at DESC LIMIT 200');
  return { rows: rows.map(row => ({ at: row.at, actorId: row.actor_id, actor: nameOf(names, row.actor_id), action: maskEmail(row.action) })) };
}

/** Error ids, staff names and usernames, outbox ids and inquiry reference numbers. At most 10, nothing else. */
export async function itSearch(user: Staff, q: string): Promise<ItSearch> {
  guard(user);
  const text = String(q || '').trim().toLowerCase().slice(0, 60);
  if (text.length < 2) return { results: [] };
  const like = '%' + text.replace(/[\\%_]/g, '\\$&') + '%';
  const results: ItSearch['results'] = [];
  for (const row of await db.all<{ id: string; data: string }>("SELECT id,data FROM problem_reports WHERE id>='err-' AND id<'err.' AND LOWER(id) LIKE ? ESCAPE '\\' ORDER BY at DESC LIMIT 5", like))
    results.push({ screen: 'errors', ref: row.id, label: redact(parseData(row.data).description || row.id, 80) });
  for (const person of await allUsers()) if ([person.name, person.username || '', person.id].some(value => value.toLowerCase().includes(text))) results.push({ screen: 'accounts', ref: person.id, label: person.name });
  for (const row of await db.all<{ id: string; inquiry_id: string }>("SELECT id,inquiry_id FROM outbox WHERE LOWER(id) LIKE ? ESCAPE '\\' OR LOWER(inquiry_id) LIKE ? ESCAPE '\\' ORDER BY id LIMIT 5", like, like))
    results.push({ screen: 'emails', ref: row.id, label: `Email for ${row.inquiry_id}` });
  return { results: results.slice(0, 10) };
}

/** The shell data the IT console needs: the Admin, the staff list for Users and roles, alert notices only, and the mail badge. */
export async function itBootstrap(user: Staff): Promise<ItBootstrap> {
  guard(user);
  const allowed = new Set<string>(ALERT_TITLES);
  const notices = (await db.all<{ data: string }>('SELECT data FROM notifications')).map(row => JSON.parse(row.data) as Notice)
    .filter(notice => allowed.has(notice.title) && notice.recipientIds.includes(user.id)).sort((a, b) => b.at.localeCompare(a.at)).slice(0, 100);
  // Password hashes live in their own column, never in the staff JSON; strip any credential-like field anyway.
  const clean = (person: Staff): Staff => Object.fromEntries(Object.entries(person).filter(([key]) => !/pass|hash|salt|token|secret/i.test(key) || key === 'mustChangePassword')) as Staff;
  return { user: clean(user), users: (await allUsers()).map(clean), notices, mail: mailStatus() };
}
