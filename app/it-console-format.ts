// Manila time, wording and address rules shared by the IT console's screens. A leaf module: it imports nothing from the app
// (types, and the pure redact helpers it shares with the server).
import type { CrashReport, ItAttentionDetails, ItScreen, ProblemReport } from '@/lib/operations/types';
import { cleanPage, redact } from '@/lib/operations/redact';
export const HOUR = 3600000, DAY = 86400000, MANILA = 8 * HOUR;
const clockFmt = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'Asia/Manila' });
const weekdayFmt = new Intl.DateTimeFormat('en-GB', { weekday: 'short', timeZone: 'Asia/Manila' });
const dateFmt = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone: 'Asia/Manila' });
export const clock = (ms: number) => clockFmt.format(new Date(ms));
export const manilaDay = (ms: number) => Math.floor((ms + MANILA) / DAY);
/** Manila time relative to `now`: "10:52", "Yesterday 16:20", "Fri 09:15", "21 Nov 09:15" (or "Tomorrow 09:00" for a time
 * ahead). `short` drops the time on any day but today. */
export function when(iso: string | undefined, now: number, short = false) {
  const ms = Date.parse(iso || '');
  if (!Number.isFinite(ms)) return '';
  const days = manilaDay(now) - manilaDay(ms), time = clock(ms);
  if (days === 0) return time;
  const day = days === -1 ? 'Tomorrow' : days === 1 ? 'Yesterday' : days > 1 && days < 7 ? weekdayFmt.format(new Date(ms)) : dateFmt.format(new Date(ms));
  return short ? day : day + ' ' + time;
}
export const plural = (n: number, word: string, many = word + 's') => `${n} ${n === 1 ? word : many}`;
/** Start of hour i of the 24 behind a view checked at `at` (oldest first), as the server counts them. */
export const cellStart = (at: number, i: number) => Math.floor(at / HOUR) * HOUR - (23 - i) * HOUR;
/** Round gridlines: 0/2/4/6 up to 6 an hour, else three equal steps of 1, 2 or 5 x 10^n. */
export function ticks(max: number) {
  if (max <= 6) return [0, 2, 4, 6];
  const raw = max / 3, power = 10 ** Math.floor(Math.log10(raw)), step = [1, 2, 5, 10].map(f => f * power).find(s => s >= raw) || raw;
  return [0, step, step * 2, step * 3];
}

// ---- Wording and address rules the screens share (pure, so scripts/test-it-console.mjs can check them) ----

/** The console screen named by the address: #it/<screen>, or the old #problem-reports that earlier phone alerts carry. */
export const hashScreen = (hash: string) => hash === '#problem-reports' ? 'reports' : /^#it\/([a-z]+)$/.exec(hash)?.[1];
/** What "Run full check" says: every service that is not working, by name with its detail; otherwise that it finished. */
export function fullCheckResult(view: { services: { name: string; state: string; detail: string }[] }): { ok: boolean; text: string } {
  const down = view.services.filter(service => service.state === 'offline');
  if (!down.length) return { ok: true, text: 'Full check finished.' };
  return { ok: false, text: 'Not working: ' + down.map(service => `${service.name} (${service.detail})`).join(', ') };
}
/** An unclear email: the Head can confirm proposal replies only. */
export const unclearAsk = (kind: string) => kind === 'proposal' ? 'Ask the Head to confirm' : 'Check the Sent folder';
/** Emails with no recorded send attempt show a dash, not "0" attempts or "None" for the last error. */
export const attemptsText = (attempts: number) => attempts ? String(attempts) : '–';
export const noErrorText = (attempts: number) => attempts ? 'None' : '–';

// ---- The six menu items (redesign 2026-11-30, mockup v5) ----

export type ItSection = 'overview' | 'problems' | 'email' | 'people' | 'storage' | 'activity' | 'settings';
/** System health, Problems, Email, People, Storage, Activity log in the sidebar; Settings behind the gear at its foot. */
export const SECTION_LABELS: Record<ItSection, string> = { overview: 'System health', problems: 'Problems', email: 'Email', people: 'People', storage: 'Storage', activity: 'Activity log', settings: 'Settings' };
/** Which menu item each address opens. The detail screens (R2) read their tab or filter from the same address, so every
 * earlier #it/<screen> still lands on the matching screen and tab: errors and reports filter Problems, sessions and accounts
 * are People's tabs, inbox is Email's receiving part, integrations is Settings' Email connection. */
const SECTIONS: Record<ItSection, ItScreen[]> = {
  overview: ['overview'], problems: ['problems', 'errors', 'reports'], email: ['emails', 'inbox'], people: ['signins', 'sessions', 'accounts'],
  storage: ['storage'], activity: ['activity'], settings: ['settings', 'integrations'],
};
/** Where a menu item opens. */
export const SECTION_HOME: Record<ItSection, ItScreen> = { overview: 'overview', problems: 'problems', email: 'emails', people: 'signins', storage: 'storage', activity: 'activity', settings: 'settings' };
export const ALL_SCREENS = Object.values(SECTIONS).flat();
export const sectionOf = (screen: ItScreen): ItSection => (Object.keys(SECTIONS) as ItSection[]).find(section => SECTIONS[section].includes(screen)) || 'overview';
/** Problems' filter chips; each is an address of its own. */
export type ProblemFilter = 'all' | 'app' | 'staff';
export const PROBLEM_FILTER: Record<ProblemFilter, { screen: ItScreen; label: string }> = { all: { screen: 'problems', label: 'All' }, app: { screen: 'errors', label: 'Found by the app' }, staff: { screen: 'reports', label: 'Reported by staff' } };
export const problemFilter = (screen: ItScreen): ProblemFilter => screen === 'errors' ? 'app' : screen === 'reports' ? 'staff' : 'all';
/** Activity log groups: "Today", "Yesterday", then the date (Manila). */
const fullDayFmt = new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'Asia/Manila' });
export const dayLabel = (iso: string, now: number) => { const ms = Date.parse(iso), days = manilaDay(now) - manilaDay(ms); return days === 0 ? 'Today' : days === 1 ? 'Yesterday' : fullDayFmt.format(new Date(ms)); };

const fullFmt = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'Asia/Manila' });
/** "Copy details for the developer": one plain-text block, a line per known fact (what, when, service, code, error ID, app
 * version, page). Only what the server put in `details`: codes and ids, never client data. */
export function detailsText(details: ItAttentionDetails): string {
  const ms = Date.parse(details.when || '');
  const lines: [string, string | undefined][] = [['What', details.what], ['When', Number.isFinite(ms) ? fullFmt.format(new Date(ms)) + ' (Manila)' : undefined], ['Service', details.service],
    ['Code', details.code], ['Error ID', details.errorId], ['App version', details.version], ['Page', details.page]];
  return lines.filter(([, value]) => value).map(([label, value]) => `${label}: ${value}`).join('\n');
}

// ---- Problems: one entry, an app error or a staff report ----

export type ProblemEntry = ProblemReport | CrashReport;
export const isCrash = (report: ProblemEntry): report is CrashReport => (report as CrashReport).kind === 'error';
export const latest = (report: ProblemEntry) => isCrash(report) ? report.lastAt || report.at : report.at;
/** The first line of what was reported, or the masked error message. */
export const titleOf = (report: ProblemEntry) => (isCrash(report) ? report.description : String(report.description || '').split(/\r?\n/)[0]) || 'Error with no message';
/** The page in plain words: nothing after "?" or "#", redacted; server entries read "Server: /route". */
export const whereOf = (report: ProblemEntry) => cleanPage(report.page).replace(/^Server · /, 'Server: ') || 'Unknown page';
/** What Copy details for the developer copies for one entry: codes, ids, version, the cleaned page, and the message through
 * the same redact() the overview uses (a staff report's first line too: it was typed, and can name a client). */
export function problemDetails(report: ProblemEntry): ItAttentionDetails {
  return { what: redact(titleOf(report)), when: latest(report), service: isCrash(report) ? 'App errors' : 'Problem report', ...(isCrash(report) ? { code: report.source } : {}), errorId: report.id, version: report.version || 'unknown', page: whereOf(report) };
}
