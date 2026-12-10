import { randomBytes, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { AppError, allUsers, db, hashPassword, tokenHash, transaction } from './database';
import { checkRate, clearAttempts, dropPhones, newPassword, securityEvent } from './accounts';
import { logHealth } from './health-log';
import { isSafeEmail, mailConfig } from './mail-config';
import { mailTransport } from './mail-transport';
import { MIME, files } from './file-store';
import { reserveSend } from './service';
import type { Staff } from './types';

// Forgot password by email (PO 2026-12-10). Every role can ask for a link; Head / IT Admin resets by hand stay as they are.
//  * The link carries 32 random bytes (base64url); only tokenHash(token) is stored. It works once and for 30 minutes.
//  * The answer to "send me a link" is always { ok: true }, whether or not the address belongs to an account, and the mail
//    is sent after the answer, so neither the body, the status nor the timing tells anyone which addresses exist.
//  * At most 3 links per account and 10 per IP address per rolling hour, both counted from password_resets rows (the shared
//    checkRate window is 15 minutes, which would allow 40 an hour). Over the limit: same answer, no row, no mail.
//  * The link is built from RMC2_APP_URL only, never from the request's Host header. Unset or unusable: no mail, a health event.
//  * This mail is never gated by the proposal-email switch (RMC2_PROPOSAL_EMAIL): it is the one email the system still sends.
//  * Completing a reset signs the user out everywhere, retires every other open link, and does not sign anyone in.
export const RESET_MINUTES = 30, RESET_PER_ACCOUNT_PER_HOUR = 3, RESET_PER_IP_PER_HOUR = 10;
const HOUR_MS = 3600000, EXPIRED = 'This link has expired or was already used.';
const expired = () => new AppError(EXPIRED, 400);
const iso = (ms: number) => new Date(ms).toISOString();

/** https anywhere, http only for this computer. Returns the origin, so a stray path, query or credentials never reach the link. */
export function appBase(env: NodeJS.ProcessEnv = process.env): string | null {
  const raw = (env.RMC2_APP_URL ?? '').trim();
  if (!raw) return null;
  try {
    const url = new URL(raw), local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) return null;
    return url.origin;
  } catch { return null; }
}

const mailText = (link: string) => [
  'Hello,', '',
  'Someone asked to reset the password of your RMC2 Franchising account. If that was you, open this link and choose a new password:', '',
  link, '',
  `The link works once and expires in ${RESET_MINUTES} minutes.`,
  'If you did not ask for this, ignore this email. Your password stays the same.',
].join('\n');

async function sendResetMail(user: Staff, link: string) {
  const config = mailConfig(), id = randomUUID();
  // The local test mailbox is a folder on this computer: on a hosted deployment it would write live links to storage and mail nobody.
  if (config.mode === 'local' && process.env.VERCEL) { await logHealth({ service: 'config', ok: false, code: 'reset-mail-local-on-hosted', ref: user.id }); return; }
  try {
    await reserveSend(config, 'reset', id);
    const result = await mailTransport(config).send({ messageId: id, to: user.email, subject: 'Reset your RMC2 Franchising password', body: mailText(link), attachments: [], kind: 'reset' });
    if (result.dryRun) await logHealth({ service: 'config', ok: false, code: 'reset-dry-run-not-delivered', ref: user.id });
    // The local test mailbox is a folder on this computer; the real transports keep nothing.
    if (result.mode === 'local-test') await files().put('local-mailbox/reset-' + id + '.eml', result.eml, { contentType: MIME.eml, mode: 'replace' });
  } catch (error) {
    // Never shown to the person asking. A code only: no address, no link.
    await logHealth({ service: 'error', ok: false, code: 'reset-mail-' + String((error as { code?: string })?.code || 'failed').slice(0, 40), ref: user.id });
  }
}

/** The answer is `{ ok: true }` as soon as the input and the per-IP request limit are checked. Everything that depends on the address
 * (account lookup, limits, the row, the mail) runs in `defer`, after the answer: the route passes next's `after`. By default it runs inline. */
export async function requestPasswordReset(input: unknown, ip: string, defer: (run: () => Promise<void>) => void | Promise<void> = run => run()): Promise<{ ok: true }> {
  const body = z.object({ email: z.string().trim().email().max(254) }).strict().parse(input);
  const answer = { ok: true } as const;
  if (ip) { try { await checkRate('reset-request-ip:' + tokenHash(ip), 60); } catch (error) { if (error instanceof AppError && error.status === 429) return answer; throw error; } }
  await defer(async () => {
    try { await issueAndSend(body.email.toLowerCase(), ip); }
    catch (error) { await logHealth({ service: 'error', ok: false, code: 'reset-request-failed', ref: String((error as { code?: string })?.code || '').slice(0, 40) || null }); }
  });
  return answer;
}

async function issueAndSend(typed: string, ip: string) {
  const user = (await allUsers()).find(person => person.active && typeof person.email === 'string' && person.email.toLowerCase() === typed);
  if (!user) return;
  const base = appBase();
  if (!base) { await logHealth({ service: 'config', ok: false, code: 'reset-app-url-missing', ref: user.id }); return; }
  if (!isSafeEmail(user.email)) { await logHealth({ service: 'error', ok: false, code: 'reset-address-unusable', ref: user.id }); return; }
  const token = randomBytes(32).toString('base64url'), now = Date.now(), who = ip ? tokenHash(ip) : '';
  const issued = await transaction(async () => {
    await db.lock('password-reset'); // the counts and the insert are one step, across instances
    // Links are dead 30 minutes after they are made and only counted for an hour; keep a day. Here, not on the sign-in path, so a
    // missing table can never break signing in.
    await db.run('DELETE FROM password_resets WHERE created<?', iso(now - 86400000));
    const since = iso(now - HOUR_MS);
    const mine = await db.get<{ n: number | string }>('SELECT COUNT(*) AS n FROM password_resets WHERE user_id=? AND created>=?', user.id, since);
    if (Number(mine?.n ?? 0) >= RESET_PER_ACCOUNT_PER_HOUR) return false;
    if (who) { const here = await db.get<{ n: number | string }>('SELECT COUNT(*) AS n FROM password_resets WHERE ip=? AND created>=?', who, since); if (Number(here?.n ?? 0) >= RESET_PER_IP_PER_HOUR) return false; }
    await db.run('INSERT INTO password_resets (token_hash,user_id,ip,created,expires,used_at) VALUES (?,?,?,?,?,NULL)', tokenHash(token), user.id, who, iso(now), iso(now + RESET_MINUTES * 60000));
    return true;
  });
  if (issued) await sendResetMail(user, base + '/?reset=' + token);
}

export async function completePasswordReset(input: unknown, ip = ''): Promise<{ ok: true }> {
  const body = z.object({ token: z.string().max(500), password: newPassword }).strict().parse(input);
  if (ip) await checkRate('reset-complete-ip:' + tokenHash(ip), 20);
  const hashed = tokenHash(body.token), at = iso(Date.now());
  const found = await db.get<{ expires: string; used_at: string | null }>('SELECT expires,used_at FROM password_resets WHERE token_hash=?', hashed);
  if (!found || found.used_at || found.expires <= at) throw expired();
  const password = await hashPassword(body.password); // the slow part runs before the transaction
  await transaction(async () => {
    await db.lock('users-admin');
    const claimed = await db.run('UPDATE password_resets SET used_at=? WHERE token_hash=? AND used_at IS NULL AND expires>?', at, hashed, at);
    if (!claimed.changes) throw expired(); // another request used this link first
    const owner = await db.get<{ user_id: string }>('SELECT user_id FROM password_resets WHERE token_hash=?', hashed);
    const row = owner && await db.get<{ data: string }>('SELECT data FROM users WHERE id=?', owner.user_id);
    const user = row ? JSON.parse(row.data) as Staff : undefined;
    if (!user?.active) throw expired();
    await db.run('UPDATE users SET data=?,password=? WHERE id=?', JSON.stringify({ ...user, mustChangePassword: false }), password, user.id);
    await db.run('UPDATE password_resets SET used_at=? WHERE user_id=? AND used_at IS NULL', at, user.id);
    await db.run('DELETE FROM sessions WHERE user_id=?', user.id);
    await db.run('DELETE FROM inquiry_activity WHERE user_id=?', user.id);
    await dropPhones(user.id);
    await clearAttempts(user); // a locked-out person can sign in straight after choosing a new password
    await securityEvent(user, 'Reset own password by email link');
  });
  return { ok: true };
}
