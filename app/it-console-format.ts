// Manila time and count wording shared by the IT console's screens. A leaf module: it imports nothing from the app.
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
