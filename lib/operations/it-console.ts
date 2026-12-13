import { AppError, allUsers, catalog, db, moaCatalog } from './database';
import { healthRows, type HealthRow, type HealthService } from './health-log';
import { ALERT_TITLES } from './app-alerts';
import { canSeeItConsole } from './permissions';
import { inboxImportOn, mailStatus } from './mail-config';
import { jsonText } from './sql-dialect';
import { inboundConnected } from './inbound';
import { cleanPage, maskEmail, redact } from './redact';
import { appVersion } from './problem-reports';
import type { ItActivity, ItAttention, ItAttentionAction, ItAttentionDetails, ItBootstrap, ItCell, ItEmails, ItEmailStatus, ItHourCount, ItInbox, ItLatestError, ItOverview, ItSearch, ItServiceName, ItServiceRow, ItSessions, ItSignins, Notice, ProblemReportStatus, Staff } from './types';

// Read-only data behind GET it/<view> (IT Admin only). Everything is derived from the health log and the existing tables.
// Privacy: nothing here selects an email address, an email subject or body, a client or company name, or form content.
// Outbox rows give status, kind, inquiry reference and times; error messages have anything that looks like an address removed.
export type { ItCell as Cell };
const HOUR = 3600000, DAY = 86400000, MANILA = 8 * HOUR, WAIT_LIMIT = 15 * 60000;
/** A database or storage sample older than this says nothing about now: the row reads "not checked", never "working". */
const SAMPLE_STALE = 15 * 60000;
/** The app counts as in use for the "Missed" inbox rule once a database sample is this old (a check has had time to finish). */
const CHECK_GRACE = 2 * 60000;
/** Search reads at most this many newest rows of each table and matches them here. */
const SEARCH_BOUND = 1000;
const SERVICES: ItServiceName[] = ['inbox', 'database', 'storage', 'pdf', 'email', 'push'];
/** The technical name, as "Service" in the copied details. */
const LABELS: Record<ItServiceName, string> = { inbox: 'Inbox check', database: 'Database', storage: 'File storage', pdf: 'PDF converter', email: 'Outgoing email', push: 'Phone alerts' };
/** Plain name and technical name of each service row (redesign 2026-11-30, mockup v5). */
const NAMES: Record<ItServiceName, [string, string]> = { inbox: ['Receiving forms', 'inbox check'], database: ['Saving data', 'database'], storage: ['Storing files', 'file storage'], pdf: ['Making PDFs', 'PDF converter'], email: ['Sending emails', 'outgoing email'], push: ['Phone alerts', 'push notifications'] };
/** A row's `say` is one plain sentence, at most this long; a second sentence is added only when both fit. */
export const SAY_MAX = 70;
const say = (first: string, second?: string) => !second || (first + ' ' + second).length > SAY_MAX ? first.slice(0, SAY_MAX) : first + ' ' + second;

function guard(user: Staff) { if (!canSeeItConsole(user)) throw new AppError('Only the IT Admin can use the IT console.', 403); }
const parseData = (text: string): Record<string, unknown> => { try { const value = JSON.parse(text); return value && typeof value === 'object' ? value : {}; } catch { return {}; } };
const hourStart = (now: number) => Math.floor(now / HOUR) * HOUR;
const windowStart = (now: number) => hourStart(now) - 23 * HOUR;
const cellIndex = (at: string, now: number) => { const i = Math.floor((Date.parse(at) - windowStart(now)) / HOUR); return i >= 0 && i < 24 ? i : -1; };
const manilaDayStart = (now: number) => Math.floor((now + MANILA) / DAY) * DAY - MANILA;
const manilaDay = (ms: number) => new Date(ms + MANILA).toISOString().slice(0, 10);
const manilaClock = (ms: number) => new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'Asia/Manila' }).format(new Date(ms));
const manilaDate = (ms: number) => new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone: 'Asia/Manila' }).format(new Date(ms));
/** "10:52" today, "yesterday 16:20", "21 Nov 09:15" before that (Manila). */
const timeWord = (ms: number, now: number) => { const days = Math.round((Date.parse(manilaDay(now)) - Date.parse(manilaDay(ms))) / DAY); return (days === 0 ? '' : days === 1 ? 'yesterday ' : manilaDate(ms) + ' ') + manilaClock(ms); };
const ago = (from: number, now: number) => { const m = Math.max(0, Math.floor((now - from) / 60000)); return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.floor(m / 60)} h ${m % 60} min ago` : `${Math.floor(m / 1440)} d ago`; };
const emptyHours = () => Array.from({ length: 24 }, () => ({ ok: 0, failed: 0 }));
const many = (n: number, one: string, more = one + 's') => `${n} ${n === 1 ? one : more}`;
export { cleanPage };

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

/** What a problem row adds to Needs your attention (the copy block's service, version and time come from the row). */
type Attn = { title: string; say: string; action: ItAttentionAction; code?: string | null; at?: string };
/** A service's state in plain words: `problem` is the verdict's phrase ("new forms aren't coming in"). */
type State = { state: ItServiceRow['state']; now: string; say: string; problem: string; attn?: Attn };
type Row = ItServiceRow & Omit<State, 'state' | 'now' | 'say'>;
const NOTHING_YET: Record<ItServiceName, string> = {
  inbox: 'No inbox check in the last 24 hours.', database: 'No check yet. One runs when someone uses the app.', storage: 'No check yet. One runs when someone uses the app.',
  pdf: 'No PDF made in the last 24 hours.', email: 'No email sent in the last 24 hours.', push: 'No phone alert sent in the last 24 hours.',
};
const TRY_CHECK: ItAttentionAction = { label: 'Try again', run: 'check' }, TRY_INBOX: ItAttentionAction = { label: 'Try again', run: 'inbox' };
const PHONES: ItAttentionAction = { label: 'Phone settings', screen: 'settings' }, EMAILS: ItAttentionAction = { label: 'View emails', screen: 'emails' };
/** A phone-alert batch that reached some phones and missed others (push.ts writes "sent:N removed:N failed:N"): amber, not red. */
const partly = (row: HealthRow) => row.service === 'push' && !row.ok && /\bsent:[1-9]/.test(row.code || '');
const numberIn = (code: string | null, name: string) => Number(new RegExp('\\b' + name + ':(\\d+)').exec(code || '')?.[1] || 0);
/** Delivery unclear: the Head can confirm proposal replies only; for anything else the Sent folder is the only check. */
function unclearAdvice(boxes: OutboxRow[]) {
  const proposals = boxes.filter(box => box.kind === 'proposal').length;
  return proposals === boxes.length ? 'The Head confirms these after checking the Sent folder.' : proposals ? 'Check the Sent folder. The Head confirms the proposal replies.' : 'Check the Sent folder.';
}

/** "23 made today, 4 failed since 10:40." from today's PDF rows. */
function pdfCount(today: HealthRow[]) {
  const made = today.filter(row => row.ok).length, failed = today.filter(row => !row.ok);
  return failed.length ? `${made} made today, ${failed.length} failed since ${manilaClock(Date.parse(failed[0].at))}.` : `${made} made today. None failed.`;
}

/** Making PDFs (review 2026-11-30): red only when the last 3 conversions all failed (nothing worked after them); amber when
 * some failed today or in the last hour but conversions work again; green otherwise. The monitoring probe logs no row. */
export const PDF_FAILS_FOR_RED = 3;
function pdfState(rows: HealthRow[], today: HealthRow[], now: number): State {
  const last = rows[rows.length - 1], when = timeWord(Date.parse(last.at), now), tail = rows.slice(-PDF_FAILS_FOR_RED);
  const failedToday = today.filter(row => !row.ok), recent = rows.filter(row => !row.ok && Date.parse(row.at) >= now - HOUR);
  if (tail.length === PDF_FAILS_FOR_RED && tail.every(row => !row.ok))
    return { state: 'bad', now: 'Not working', say: today.length ? pdfCount(today) : `The last ${PDF_FAILS_FOR_RED} PDFs failed, the last ${when}.`, problem: "PDFs can't be made",
      attn: { title: "PDFs can't be made", say: `The last ${PDF_FAILS_FOR_RED} tries failed, the last at ${when}. Staff see "PDF couldn't be made".`, action: TRY_CHECK, code: last.code, at: last.at } };
  const failed = failedToday.length ? failedToday : recent;
  if (failed.length) {
    const newest = failed[failed.length - 1];
    return { state: 'warn', now: 'Some failed', say: today.length ? pdfCount(today) : `${many(failed.length, 'PDF')} failed in the last hour.`, problem: 'some PDFs failed',
      attn: { title: `Some PDFs failed (${many(failed.length, 'time')})`, say: `The last failed at ${timeWord(Date.parse(newest.at), now)}${last.ok ? '; later ones worked' : ''}. Staff may have seen "PDF couldn't be made".`, action: TRY_CHECK, code: newest.code, at: newest.at } };
  }
  return { state: 'ok', now: 'Working', say: today.length ? pdfCount(today) : 'None made today. The last one worked.', problem: '' };
}

/** The plain state of a service from its rows of the last 24 hours (oldest first). `today` holds the rows since midnight Manila. */
function generic(service: ItServiceName, rows: HealthRow[], today: HealthRow[], now: number): State {
  const last = rows[rows.length - 1];
  // Only the database and storage samples wait for a first check; nothing sent or made in 24 hours is simply no activity.
  if (!last) return { state: 'unknown', now: service === 'database' || service === 'storage' ? 'Waiting for the first check' : 'No activity', say: NOTHING_YET[service], problem: '' };
  const lastOk = [...rows].reverse().find(row => row.ok || partly(row)), at = Date.parse(last.at), when = timeWord(at, now);
  if ((service === 'database' || service === 'storage') && now - at > SAMPLE_STALE)
    return { state: 'unknown', now: 'Not checked lately', say: say(`Last checked ${ago(at, now)}.`, 'Checks run while the app is in use.'), problem: '' };
  if (partly(last)) {
    const failed = numberIn(last.code, 'failed'), total = numberIn(last.code, 'sent') + failed;
    return { state: 'warn', now: 'Some failed', say: `The last alert reached ${numberIn(last.code, 'sent')} of ${many(total, 'phone')}.`, problem: 'some phones missed an alert',
      attn: { title: 'Some phones missed an alert', say: `${failed} of ${many(total, 'phone')} didn't get the alert at ${when}. They may need alerts turned on again.`, action: PHONES, code: last.code, at: last.at } };
  }
  if (service === 'pdf') return pdfState(rows, today, now);
  if (!last.ok) {
    const since = lastOk ? timeWord(Date.parse(lastOk.at), now) : '';
    const bad = (sayText: string, problem: string, attn: Omit<Attn, 'code' | 'at'>): State => ({ state: 'bad', now: 'Not working', say: sayText, problem, attn: { ...attn, code: last.code, at: last.at } });
    switch (service) {
      case 'inbox': return bad(since ? `No inbox check has worked since ${since}.` : 'No inbox check has worked in the last 24 hours.', "new forms aren't coming in",
        { title: "New franchise forms aren't coming in", say: since ? `The inbox hasn't been checked since ${since}, so forms sent after that aren't in the app yet.` : "No inbox check worked in the last 24 hours, so new forms may not be in the app.", action: TRY_INBOX });
      case 'database': return bad(`The database didn't answer at ${when}.`, "data can't be saved",
        { title: "Data can't be saved", say: "The database didn't answer the last check. Staff may see errors when they save.", action: TRY_CHECK });
      case 'storage': return bad(`The last check failed, at ${when}.`, "files can't be stored",
        { title: "Files can't be stored", say: 'The last file storage check failed. Uploads and PDFs may not be saved.', action: TRY_CHECK });
      case 'push': return bad(`No phone got the last alert, at ${when}.`, "phone alerts aren't arriving",
        { title: "Phone alerts aren't arriving", say: 'No phone got the last alert. You may miss news of errors.', action: PHONES });
      default: return bad(`The last try failed, at ${when}.`, LABELS[service].toLowerCase() + ' is not working', { title: LABELS[service] + ' is not working', say: 'The last try failed.', action: TRY_CHECK });
    }
  }
  const recent = rows.filter(row => !row.ok && Date.parse(row.at) >= now - HOUR);
  if (recent.length) {
    const noun: Record<ItServiceName, [string, string]> = { inbox: ['inbox check', 'inbox checks'], database: ['database check', 'database checks'], storage: ['storage check', 'storage checks'], pdf: ['PDF', 'PDFs'], email: ['email', 'emails'], push: ['alert', 'alerts'] };
    const [one, more] = noun[service];
    const sayText = say(`${many(recent.length, one, more)} failed in the last hour.`, 'The last one worked.');
    const title = `Some ${more} failed`, attnSay = `${many(recent.length, one, more)} failed in the last hour. The last one worked, so it may have passed.`;
    return { state: 'warn', now: 'Some failed', say: sayText, problem: `some ${more} failed`,
      attn: { title, say: attnSay, action: service === 'inbox' ? TRY_INBOX : service === 'push' ? PHONES : TRY_CHECK, code: recent[recent.length - 1].code, at: recent[recent.length - 1].at } };
  }
  const ok = (sayText: string): State => ({ state: 'ok', now: 'Working', say: sayText, problem: '' });
  switch (service) {
    case 'inbox': return ok(say(`Last checked at ${when}.`, 'New forms are coming in.'));
    case 'database': return ok(last.ms != null ? say(last.ms < 1 ? 'Answers in under 1 ms.' : `Answers in ${last.ms} ms.`, last.ms < 1000 ? 'Normal.' : undefined) : 'Answering normally.');
    case 'storage': return ok(say('Saved and private.', `Last checked ${when}.`));
    case 'push': { const sent = numberIn(last.code, 'sent'); return ok(sent ? say(`${sent} ${sent === 1 ? 'phone gets' : 'phones get'} alerts.`, `Last sent ${when}.`) : `Last alert sent ${when}.`); }
    default: return ok(`Last worked ${when}.`);
  }
}

async function serviceRows(rows: HealthRow[], now: number, inboxConnected: boolean): Promise<Row[]> {
  const by = (service: HealthService) => rows.filter(row => row.service === service);
  const dayAgo = now - DAY, dayStart = manilaDayStart(now);
  const out: Row[] = [];
  for (const service of SERVICES) {
    const mine = by(service).filter(row => Date.parse(row.at) >= dayAgo), today = mine.filter(row => Date.parse(row.at) >= dayStart);
    const counts = stripCounts(mine, now);
    let cells = counts.map(cellOf);
    // Some phones reached, some not, is "some failed, some worked": amber, even when it is the hour's only batch.
    for (const r of mine) if (partly(r)) { const i = cellIndex(r.at, now); if (i >= 0 && cells[i] === 'bad') cells[i] = 'warn'; }
    const [name, tech] = NAMES[service];
    let row: Row = { service, name, tech, ...generic(service, mine, today, now), cells, counts };
    if (service === 'inbox' && !inboxConnected) {
      // No inbound mailbox is configured (inboundConnected: smtp mode with a user and app password): nothing to check, not a problem.
      row = inboxImportOn()
        ? { service, name, tech, state: 'unknown', now: 'Not set up', say: 'No inbox is connected to the app yet.', problem: '', cells: Array(24).fill('none'), counts: counts.map(() => ({ ok: 0, failed: 0 })) }
        : { service, name, tech, state: 'unknown', now: 'Off', say: 'Reading forms from the inbox is turned off.', problem: '', cells: Array(24).fill('none'), counts: counts.map(() => ({ ok: 0, failed: 0 })) };
    } else if (service === 'inbox') {
      // The app was in use (2 or more database samples that hour) and no inbox check worked: that hour is bad.
      const samples = Array(24).fill(0);
      for (const r of by('database')) { const i = cellIndex(r.at, now); if (i >= 0) samples[i]++; }
      cells = cells.map((cell, i) => samples[i] >= 2 && !counts[i].ok ? 'bad' : cell);
      row = { ...row, cells };
      // Missed: the app was in use in the last 30 minutes and no inbox check worked in that time. "In use" needs a database sample
      // at least 2 minutes old, so the first visit after idle time is not called missed while its own check is still running.
      const recent = now - 1800000;
      if (by('database').some(r => Date.parse(r.at) >= recent && Date.parse(r.at) <= now - CHECK_GRACE) && !mine.some(r => r.ok && Date.parse(r.at) >= recent)) {
        const lastOk = [...mine].reverse().find(r => r.ok), since = lastOk ? timeWord(Date.parse(lastOk.at), now) : '', lastRow = mine[mine.length - 1];
        row = { ...row, state: 'bad', now: 'Not working', say: since ? `No inbox check has worked since ${since}.` : 'No inbox check has worked in the last 24 hours.', problem: "new forms aren't coming in",
          attn: { title: "New franchise forms aren't coming in", say: since ? `The inbox hasn't been checked since ${since}, so forms sent after that aren't in the app yet.` : 'No inbox check worked in the last 30 minutes while the app was in use, so new forms may not be in the app yet.', action: TRY_INBOX, code: lastRow && !lastRow.ok ? lastRow.code || 'missed' : 'missed', at: lastRow?.at } };
      }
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
      const emails = (n: number) => many(n, 'email');
      const base = { service, name, tech, cells, counts };
      const sentToday = today.filter(r => r.ok).length, failedToday = today.filter(r => !r.ok).length;
      if (failed.length) {
        const newest = Math.max(...failed.map(when)), code = [...mine].reverse().find(r => !r.ok)?.code;
        row = { ...base, state: 'bad', now: 'Not working', say: `${failed.length} failed and ${failed.length === 1 ? 'was' : 'were'} not sent again.`, problem: 'emails failed to send',
          attn: { title: `${emails(failed.length)} failed to send`, say: `${failed.length === 1 ? 'It was' : 'They were'} not sent again. Open Email to see which inquiries ${failed.length === 1 ? 'it belongs' : 'they belong'} to.`, action: EMAILS, code, at: new Date(newest).toISOString() } };
      } else if (waiting.length) {
        const oldest = Math.min(...waiting.map(box => Date.parse(box.waitingSince))), since = timeWord(oldest, now);
        row = { ...base, state: 'warn', now: 'Some waiting', say: `${waiting.length} waiting over 15 min, the oldest since ${since}.`, problem: 'emails are waiting to be sent',
          attn: { title: `${emails(waiting.length)} waiting to be sent`, say: `Waiting over 15 minutes, the oldest since ${since}. ${waiting.length === 1 ? 'It' : 'They'} may be stuck.`, action: EMAILS, at: new Date(oldest).toISOString() } };
      } else if (unclear.length) {
        // Needs your attention lists these once, in its own item (below), so the row adds none.
        row = { ...base, state: 'warn', now: 'Unclear', say: `${emails(unclear.length)} may not have arrived.`, problem: 'some emails may not have arrived' };
      } else if (mine.length) {
        // "Working" only when a send was attempted in the last 24 hours: old sent rows say nothing about today.
        row = { ...base, state: 'ok', now: 'Working', say: failedToday ? `${sentToday} sent today. ${failedToday} failed, then went out.` : `${sentToday} sent today. None failed.`, problem: '' };
      } else row = { ...base, ...generic(service, mine, today, now) };
    }
    out.push(row);
  }
  return out;
}

type Kind = { id: string; count: number; message: string; status?: ProblemReportStatus; page?: string; version?: string; lastAt?: string };
async function kindRows(rows: HealthRow[]): Promise<Kind[]> {
  const counts = new Map<string, number>();
  for (const row of rows) if (row.service === 'error' && row.ref) counts.set(row.ref, (counts.get(row.ref) || 0) + 1);
  const ids = [...counts.keys()];
  const info = new Map<string, Omit<Kind, 'id' | 'count'>>();
  for (let i = 0; i < ids.length; i += 50) {
    const part = ids.slice(i, i + 50);
    for (const row of await db.all<{ id: string; status: string; data: string }>(`SELECT id,status,data FROM problem_reports WHERE id IN (${part.map(() => '?').join(',')})`, ...part)) {
      const d = parseData(row.data);
      info.set(row.id, { message: redact(d.description), status: row.status as ProblemReportStatus, page: cleanPage(d.page), version: String(d.version || '').slice(0, 40), lastAt: String(d.lastAt || '') });
    }
  }
  return [...counts].map(([id, count]) => ({ id, count, ...info.get(id), message: info.get(id)?.message || 'Error no longer on file' })).sort((a, b) => b.count - a.count || a.id.localeCompare(b.id));
}

/** A spike needs the largest hour to be at least 3 AND at least 3x the usual, where usual = the median (lower middle) of the OTHER hours that had errors (0 if none). */
async function findSpike(perHour: number[], rows: HealthRow[], now: number) {
  const peak = Math.max(...perHour);
  if (peak < 3) return undefined;
  const hour = perHour.indexOf(peak);
  const others = perHour.filter((n, i) => n > 0 && i !== hour).sort((a, b) => a - b);
  const usual = others.length ? others[Math.floor((others.length - 1) / 2)] : 0;
  if (peak < 3 * usual) return undefined;
  const start = windowStart(now) + hour * HOUR, end = start + HOUR, at = manilaClock(start);
  const change = [...rows].reverse().find(row => row.service === 'config' && Date.parse(row.at) >= end - 1800000 && Date.parse(row.at) < end);
  let label = `The spike at ${at}: ${peak} errors in one hour, more than usual.`;
  if (change) {
    const time = manilaClock(Date.parse(change.at));
    if (change.ref === 'divisions') label = `The spike at ${at} started right after the division list was changed at ${time}.`;
    else if (change.ref === 'organizations') label = `The spike at ${at} started right after the organization list was changed at ${time}.`;
    else { const template = ([...await catalog().catch(() => []), ...await moaCatalog().catch(() => [])]).find(item => item.id === change.ref); label = `The spike at ${at} started right after the template "${template?.name || change.ref}" was published at ${time}.`; }
  }
  return { hour, label };
}

async function lockedAccounts(now: number, names: Names) {
  const rows = await db.all<{ key: string; blocked_until: number | string }>("SELECT key,blocked_until FROM auth_attempts WHERE key>='login-user:' AND key<'login-user;' AND blocked_until>CAST(? AS BIGINT) ORDER BY blocked_until DESC LIMIT 50", now);
  return rows.map(row => { const id = row.key.slice('login-user:'.length); return { id, name: nameOf(names, id), until: new Date(Number(row.blocked_until)).toISOString() }; });
}

const staffMap = async (): Promise<Names> => new Map((await allUsers()).map(person => [person.id, person]));

// ---- Activity in plain words (redesign 2026-11-30). Staff first names only; template names from the catalog. Never client data. ----
type Event = { at: string; actor_id: string; action: string };
const firstName = (names: Names, id: string) => names.get(id)?.name.trim().split(/\s+/)[0] || id;
/** The stored action as a plain sentence, or undefined when the console has no wording for it (the stored text then shows). */
function sentence(event: Event, viewer: Staff, names: Names, templates: Map<string, string>): string | undefined {
  const { action, actor_id: actor } = event, you = actor === viewer.id, who = you ? 'You' : firstName(names, actor);
  // The same person on both sides reads "their own" (or "your own" for the viewing Admin), never "Emerson reset Emerson's".
  const person = (id: string) => id === actor ? (you ? 'yourself' : 'themselves') : id === viewer.id ? 'you' : firstName(names, id);
  const whose = (id: string) => id === actor ? (you ? 'your own' : 'their own') : id === viewer.id ? 'your' : firstName(names, id) + "'s";
  const template = (id: string) => `"${templates.get(id) || id}"`;
  let m: RegExpExecArray | null;
  if ((m = /^Reset password and signed out (?:SOA )?(\S+)/.exec(action))) return `${who} reset ${whose(m[1])} password.${names.get(actor)?.role === 'Admin' ? ' The Head was told.' : ''}`;
  if ((m = /^Unlocked sign-in for (\S+)$/.exec(action))) return `${who} unlocked ${person(m[1])}.`;
  if (/^Updated the division table\b/.test(action)) return `${who} changed the division list.`;
  if (/^Updated the organization list\b/.test(action)) return `${who} changed the organization list.`;
  if ((m = /^Published template (\S+)/.exec(action))) return `${who} published the template ${template(m[1])}.`;
  if ((m = /^Staged template (\S+)/.exec(action))) return `${who} uploaded a new version of the template ${template(m[1])}.`;
  if ((m = /^(Activated|Retired) template (\S+)$/.exec(action))) return `${who} ${m[1] === 'Activated' ? 'turned on' : 'retired'} the template ${template(m[2])}.`;
  if ((m = /^Deleted (\d+) unused stored files$/.exec(action))) return `${who} deleted ${many(Number(m[1]), 'unused file')}.`;
  if (/^Changed own account credentials\b/.test(action)) return `${who} changed ${you ? 'your' : 'their'} own sign-in details.`;
  if ((m = /^Created staff account (\S+) \(([^)]+)\)$/.exec(action))) return `${who} made an account for ${person(m[1])} (${m[2]}).`;
  if ((m = /^Updated staff account (\S+) \(/.exec(action))) return `${who} changed ${whose(m[1])} account.`;
  if ((m = /^Created SOA account (\S+) in /.exec(action))) return `${who} made an SOA account for ${person(m[1])}.`;
  if ((m = /^Deactivated SOA account (\S+) in /.exec(action))) return `${who} turned off ${whose(m[1])} SOA account.`;
  if ((m = /^Set branch of SOA (\S+) to (.+?) in .+$/.exec(action))) return `${who} moved ${person(m[1])} to the ${m[2].replace(/\s+branch$/i, '')} branch.`;
  return undefined;
}
/** Each event with its plain sentence (`text`) and the stored action, addresses masked in both. */
async function plainEvents(events: Event[], viewer: Staff, names: Names) {
  const templates = new Map<string, string>(events.some(event => / template /.test(event.action)) ? ([...await catalog().catch(() => []), ...await moaCatalog().catch(() => [])]).map(item => [item.id, item.name]) : []);
  return events.map(event => { const action = maskEmail(event.action); return { at: event.at, actorId: event.actor_id, actor: nameOf(names, event.actor_id), text: maskEmail(sentence(event, viewer, names, templates) || action), action }; });
}

/** `inboxConnected` defaults to whether an inbound mailbox is configured; tests pass it. */
export async function itOverview(user: Staff, now = Date.now(), { inboxConnected = inboundConnected() }: { inboxConnected?: boolean } = {}): Promise<ItOverview> {
  guard(user);
  const names = await staffMap(), dayStart = manilaDayStart(now), version = appVersion();
  const rows = await healthRows(new Date(Math.min(windowStart(now), dayStart)).toISOString());
  const full = await serviceRows(rows, now, inboxConnected);
  const services: ItServiceRow[] = full.map(({ problem, attn, ...shown }) => { void problem; void attn; return shown; });
  const problems = full.filter(row => row.state === 'bad' || row.state === 'warn');
  const lead = problems.find(row => row.state === 'bad') || problems[0];
  // Green "Everything is working" needs a current database and storage check; without one the console says it is waiting.
  const checked = full.every(row => (row.service !== 'database' && row.service !== 'storage') || row.state !== 'unknown');

  const errorRows = rows.filter(row => row.service === 'error' && cellIndex(row.at, now) >= 0);
  const perHour = Array(24).fill(0);
  for (const row of errorRows) perHour[cellIndex(row.at, now)]++;
  const kinds = await kindRows(errorRows);
  const spike = await findSpike(perHour, rows, now);

  const latest = (await db.all<{ id: string; status: string; data: string }>("SELECT id,status,data FROM problem_reports WHERE id>='err-' AND id<'err.' ORDER BY at DESC LIMIT 50"))
    .map((row): ItLatestError => { const d = parseData(row.data); return { id: row.id, message: redact(d.description), page: cleanPage(d.page), count: Number(d.count || 1), lastAt: String(d.lastAt || ''), status: row.status as ProblemReportStatus }; })
    .sort((a, b) => b.lastAt.localeCompare(a.lastAt)).slice(0, 5);

  const today = rows.filter(row => Date.parse(row.at) >= dayStart);
  const count = (service: HealthService, test: (row: HealthRow) => boolean) => today.filter(row => row.service === service && test(row)).length;
  const locked = await lockedAccounts(now, names);
  const newReports = Number((await db.get<{ n: number | string }>("SELECT COUNT(*) AS n FROM problem_reports WHERE status='new' AND NOT (id>='err-' AND id<'err.')"))?.n || 0);
  const recentBoxes = await outboxRows(new Date(now - 7 * DAY).toISOString(), true);

  const attention: ItAttention[] = problems.flatMap(row => row.attn ? [{ tone: row.state === 'bad' ? 'bad' as const : 'warn' as const, title: row.attn.title, say: row.attn.say, action: row.attn.action,
    details: { what: row.attn.title, ...(row.attn.at ? { when: row.attn.at } : {}), service: LABELS[row.service], ...(row.attn.code ? { code: row.attn.code } : {}), version } }] : []);
  const errorDetails = (kind: Kind, what: string): ItAttentionDetails => ({ what, ...(kind.lastAt ? { when: kind.lastAt } : {}), service: 'App errors', errorId: kind.id, version: kind.version || version, ...(kind.page ? { page: kind.page } : {}) });
  if (spike) attention.push({ tone: 'warn', title: 'Errors jumped', say: spike.label, action: { label: 'Open problem', screen: 'errors', ...(kinds[0] ? { ref: kinds[0].id } : {}) }, details: kinds[0] ? errorDetails(kinds[0], kinds[0].message) : { what: spike.label, service: 'App errors', version } });
  const fresh = kinds.filter(kind => kind.status === 'new');
  if (fresh.length) attention.push({ tone: 'warn', title: `${many(fresh.length, 'new error')} not looked at yet`, say: `The newest: ${fresh[0].message}`, action: { label: 'Open problem', screen: 'errors', ref: fresh[0].id }, details: errorDetails(fresh[0], fresh[0].message) });
  if (newReports) attention.push({ tone: 'warn', title: `${many(newReports, 'new problem report')} from staff`, say: 'Staff reported a problem and nobody has opened it yet.', action: { label: 'Open problem', screen: 'reports' }, details: { what: `${many(newReports, 'new problem report')} from staff`, service: 'Problem reports', version } });
  if (locked.length) attention.push({ tone: 'warn', title: `${many(locked.length, 'account')} locked`, say: `${locked.map(item => firstName(names, item.id)).slice(0, 3).join(', ')} typed a wrong password too many times.`, action: { label: 'Open People', screen: 'signins', ref: locked[0].id }, details: { what: `${many(locked.length, 'account')} locked after wrong passwords`, service: 'Sign-in', code: 'locked', version } });
  const unclear = recentBoxes.filter(box => box.status === 'unclear');
  if (unclear.length) attention.push({ tone: 'warn', title: `${many(unclear.length, 'email')} may not have arrived`, say: unclearAdvice(unclear), action: EMAILS, details: { what: `${many(unclear.length, 'email')} with unclear delivery`, service: LABELS.email, code: 'uncertain', version } });
  attention.sort((a, b) => (a.tone === b.tone ? 0 : a.tone === 'bad' ? -1 : 1));

  const events = await db.all<Event>('SELECT at,actor_id,action FROM security_events ORDER BY at DESC LIMIT 5');
  return {
    checkedAt: new Date(now).toISOString(),
    verdict: { problems: problems.length, attention: Math.min(attention.length, 5), checked, ...(lead ? { first: lead.problem } : {}) },
    services,
    errors: { total: perHour.reduce((a, b) => a + b, 0), problems: kinds.length, perHour, kinds: kinds.slice(0, 5).map(({ id, message, count: n }) => ({ id, message, count: n })), ...(spike ? { spike } : {}) },
    latestErrors: latest, attention: attention.slice(0, 5),
    today: {
      signedIn: new Set(today.filter(row => row.service === 'signin' && row.ok && row.ref).map(row => row.ref)).size,
      activeAccounts: [...names.values()].filter(person => person.active).length,
      wrongPasswords: count('signin', row => row.code === 'wrong-password'), lockedNow: locked.length,
      emailsSent: count('email', row => row.ok), emailsWaiting: recentBoxes.filter(box => box.status === 'waiting').length, emailsFailed: count('email', row => !row.ok),
      pdfsMade: count('pdf', row => row.ok), pdfsFailed: count('pdf', row => !row.ok),
    },
    activity: (await plainEvents(events, user, names)).map(({ at, actor, text, action }) => ({ at, actor, text, action })),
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
    // Failed sign-ins by account count from midnight Manila (People › Sign-in problems: "wrong passwords today").
    if (!row.ok && Date.parse(row.at) >= manilaDayStart(now)) { const id = row.ref || '', known = failures.get(id); failures.set(id, { count: (known?.count || 0) + 1, lastAt: row.at > (known?.lastAt || '') ? row.at : known!.lastAt }); }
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
  const rows = await db.all<Event>('SELECT at,actor_id,action FROM security_events ORDER BY at DESC LIMIT 200');
  return { rows: await plainEvents(rows, user, names) };
}

/** Error ids, staff names and usernames, outbox ids and inquiry reference numbers. At most 10, nothing else. */
export async function itSearch(user: Staff, q: string): Promise<ItSearch> {
  guard(user);
  const text = String(q || '').trim().toLowerCase().slice(0, 60);
  if (text.length < 2) return { results: [] };
  const results: ItSearch['results'] = [];
  // Matched here, not in SQL: the application SQL stays inside the portable subset (see test-phase4-callsites).
  const has = (value: string) => value.toLowerCase().includes(text);
  const errors = await db.all<{ id: string; data: string }>(`SELECT id,data FROM problem_reports WHERE id>='err-' AND id<'err.' ORDER BY at DESC LIMIT ${SEARCH_BOUND}`);
  for (const row of errors.filter(row => has(row.id)).slice(0, 5)) results.push({ screen: 'errors', ref: row.id, label: redact(parseData(row.data).description || row.id, 80) });
  for (const person of await allUsers()) if ([person.name, person.username || '', person.id].some(has)) results.push({ screen: 'accounts', ref: person.id, label: person.name });
  const boxes = await db.all<{ id: string; inquiry_id: string }>(`SELECT id,inquiry_id FROM outbox ORDER BY COALESCE(${jsonText(db, 'data', 'createdAt')},'') DESC LIMIT ${SEARCH_BOUND}`);
  for (const row of boxes.filter(row => has(row.id) || has(row.inquiry_id)).slice(0, 5)) results.push({ screen: 'emails', ref: row.id, label: `Email for ${row.inquiry_id}` });
  return { results: results.slice(0, 10) };
}

/** The shell data the IT console needs: the Admin, the staff list for Users and roles, alert notices only, and the mail badge. */
export async function itBootstrap(user: Staff): Promise<ItBootstrap> {
  guard(user);
  const allowed = new Set<string>(ALERT_TITLES);
  const notices = (await db.all<{ data: string }>('SELECT data FROM notifications')).map(row => JSON.parse(row.data) as Notice)
    .filter(notice => allowed.has(notice.title) && notice.recipientIds.includes(user.id)).sort((a, b) => b.at.localeCompare(a.at)).slice(0, 100)
    // Id, title and time only: alerts saved before 2026-11-30 quote what was typed or what crashed, so no stored text leaves.
    .map((notice): Notice => ({ id: notice.id, title: notice.title, at: notice.at, inquiryId: '', message: '', recipientIds: [user.id], readBy: notice.readBy.includes(user.id) ? [user.id] : [] }));
  // Password hashes live in their own column, never in the staff JSON; strip any credential-like field anyway.
  const clean = (person: Staff): Staff => Object.fromEntries(Object.entries(person).filter(([key]) => !/pass|hash|salt|token|secret/i.test(key) || key === 'mustChangePassword')) as Staff;
  return { user: clean(user), users: (await allUsers()).map(clean), notices, mail: mailStatus() };
}
