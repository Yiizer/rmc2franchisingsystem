'use client';
import { useState } from 'react';
import { ArrowRight } from 'lucide-react';
import { api, PasswordInput } from './operations-common';

// Forgot password by email (PO 2026-12-10). Two screens for the sign-in panel: ask for a link, and choose a new password from one.
let cachedToken: string | undefined;
/** Reads ?reset=<token> once, for the life of the page (React may call this twice in development). */
export function takeResetToken(): string {
  if (typeof window === 'undefined') return '';
  cachedToken ??= (new URL(window.location.href).searchParams.get('reset') ?? '').slice(0, 500);
  return cachedToken;
}
/** Removes ?reset= from the address bar, so the token does not stay in history, a bookmark or a Referer. Call it after the first
 * paint: the Next router writes its own copy of the address on mount, and would put the token back if this ran earlier. */
export function hideResetToken() {
  const url = new URL(window.location.href);
  if (!url.searchParams.has('reset')) return;
  url.searchParams.delete('reset');
  window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
}

/** The same words whatever the address was, so this screen cannot be used to find out who has an account. */
export const FORGOT_CONFIRMATION = 'If that address belongs to an active account, a reset link is on its way. It works once and expires in 30 minutes.';
export const RESET_DONE_NOTICE = 'Your password was changed. Sign in with your new password.';

export function ForgotPassword({ onBack }: { onBack: () => void }) {
  const [email, setEmail] = useState(''), [busy, setBusy] = useState(false), [sent, setSent] = useState(false), [error, setError] = useState('');
  async function submit(event: React.FormEvent) {
    event.preventDefault(); setBusy(true); setError('');
    try { await api('password-reset/request', { email }); setSent(true); }
    catch (failure) { setError((failure as Error).message); }
    finally { setBusy(false); }
  }
  return <form onSubmit={submit}>
    <h1>Forgot your password?</h1>
    <p>Enter the email address of your staff account. We will send a link to choose a new password.</p>
    {sent
      ? <p role="status" className="ops-message green">{FORGOT_CONFIRMATION}</p>
      : <>
        <label>Email address<input aria-label="Email address" type="email" autoComplete="email" value={email} onChange={e => setEmail(e.target.value)} required maxLength={254}/></label>
        {error && <p role="alert" className="ops-message amber">{error}</p>}
        <button className="ops-btn primary" disabled={busy}>{busy ? 'Sending…' : 'Send reset link'}<ArrowRight size={16}/></button>
      </>}
    <button type="button" className="ops-btn ghost" onClick={onBack}>Back to sign in</button>
  </form>;
}

export function ResetPassword({ token, onDone, onBack }: { token: string; onDone: () => void; onBack: () => void }) {
  const [password, setPassword] = useState(''), [confirm, setConfirm] = useState(''), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const mismatch = confirm.length > 0 && password !== confirm;
  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (password !== confirm) { setError('The two passwords do not match.'); return; }
    setBusy(true); setError('');
    try { await api('password-reset/complete', { token, password }); setPassword(''); setConfirm(''); onDone(); }
    catch (failure) { setError((failure as Error).message); }
    finally { setBusy(false); }
  }
  return <form onSubmit={submit}>
    <h1>Choose a new password</h1>
    <p>Use at least 14 characters. You will be signed out everywhere and asked to sign in again.</p>
    <label>New password<PasswordInput aria-label="New password" autoComplete="new-password" value={password} onChange={e => setPassword(e.target.value)} required minLength={14} maxLength={200}/></label>
    <label>Confirm new password<PasswordInput aria-label="Confirm new password" autoComplete="new-password" value={confirm} onChange={e => setConfirm(e.target.value)} required maxLength={200} aria-invalid={mismatch}/></label>
    {(error || mismatch) && <p role="alert" className="ops-message amber">{error || 'The two passwords do not match.'}</p>}
    <button className="ops-btn primary" disabled={busy}>{busy ? 'Saving…' : 'Change password'}<ArrowRight size={16}/></button>
    <button type="button" className="ops-btn ghost" onClick={onBack}>Back to sign in</button>
  </form>;
}
