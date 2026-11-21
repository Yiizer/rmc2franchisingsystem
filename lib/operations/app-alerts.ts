import { randomUUID } from 'node:crypto';
import { allUsers, db, emitNotice, jsonParam } from './database';
import { canSeeProblemReports } from './permissions';
import type { Notice } from './types';

// Error alerts (PO 2026-11-21): a new app error, a new server failure, an error that comes back after it was marked fixed,
// and every "Report a problem" entry notify the IT Admin in the app and on their phones. Repeats of a known error only
// add to its count on Problem Reports, so one broken screen gives one alert, not hundreds.
// The lock screen shows the alert's title and "Open Problem Reports" only: never the error text or what a person typed.
export const ALERTS_PER_HOUR = 10;
export const ALERT_TITLES = ['App error', 'Server error', 'New problem report', 'Error happened again', 'Alerts paused'] as const;
export type AlertTitle = typeof ALERT_TITLES[number];
export const ALERT_PUSH_BODY = 'Open Problem Reports for details.';
const PREFIX = 'alert-';
const hourKey = (now: number) => String(Math.floor(now / 3600000)).padStart(9, '0');

/**
 * One in-app notice to every active IT Admin, plus phone notifications through the normal notice hook.
 * At most ALERTS_PER_HOUR an hour; the last one allowed says the rest are on Problem Reports. Never throws: an alert that
 * cannot be saved must not turn the original problem into a second one.
 */
export async function alertAdmins(title: AlertTitle, message: string, inquiryId = '', now = Date.now()): Promise<boolean> {
  try {
    const recipientIds = (await allUsers()).filter(person => person.active && canSeeProblemReports(person)).map(person => person.id);
    if (!recipientIds.length) return false;
    // Ids start with the hour, so one indexed range count tells how many alerts this hour already sent (ids compare byte by byte).
    const slot = PREFIX + hourKey(now) + '-';
    const sent = Number((await db.get<{ n: number }>('SELECT COUNT(*) AS n FROM notifications WHERE id>=? AND id<?', slot, PREFIX + hourKey(now) + '.'))?.n || 0);
    if (sent >= ALERTS_PER_HOUR) return false;
    const last = sent === ALERTS_PER_HOUR - 1;
    const notice: Notice = {
      id: slot + randomUUID(), inquiryId: last ? '' : inquiryId,
      title: last ? 'Alerts paused' : title,
      message: last ? `${ALERTS_PER_HOUR} alerts this hour. More errors are still logged on Problem Reports; alerts start again next hour.` : message.slice(0, 300),
      at: new Date(now).toISOString(), recipientIds, readBy: [],
    };
    await db.run('INSERT INTO notifications(id,data) VALUES (?,?)', notice.id, jsonParam(notice));
    await emitNotice(notice, ALERT_PUSH_BODY);
    return true;
  } catch (error) {
    console.error('[alerts] could not alert the IT Admin:', (error as { code?: string })?.code || (error as Error)?.name || 'error');
    return false;
  }
}
export const isAlertTitle = (title: string) => (ALERT_TITLES as readonly string[]).includes(title);
