'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Toaster, toast } from 'sonner';
import type { CrashReport, ItBootstrap, ItScreen, ProblemReport } from '@/lib/operations/types';
import { ItApiContext, makeItApi, type ItApi } from './it-console-api';
import { ALL_SCREENS, hashScreen, sectionOf } from './it-console-format';
import { useTheme } from './operations-theme';
import type { AppEnvironment } from './operations-app';
import ItConsoleShell, { type ItCounts } from './it-console-shell';
import { ItOverviewScreen } from './it-console-overview';
import { ItActivityScreen, ItEmailScreen, ItPeopleScreen, ItSettingsScreen, ItStorageScreen } from './it-console-screens';
import { ItProblemsScreen } from './it-console-problems';
import './it-console.css';

// The IT Admin's app (spec 2026-11-29 "Screens", redesign 2026-11-30). It loads only from GET it/bootstrap: the franchising
// bootstrap and workspace answer 403 to the Admin. A temporary-password Admin gets Settings only (the other it/* routes answer
// 403 until then). Every old #it/<screen> address still opens: it names a menu item and the tab or filter inside it.
const SCREENS = ALL_SCREENS;
const screenFromHash = (hash: string): ItScreen => { const name = hashScreen(hash) as ItScreen | undefined; return name && SCREENS.includes(name) ? name : 'overview'; };
type Target = { screen: ItScreen; ref?: string };
async function fetchCounts(itApi: ItApi): Promise<ItCounts | null> {
  try {
    const { reports } = await itApi<{ reports: (ProblemReport | CrashReport)[] }>('problem-reports');
    const fresh = reports.filter(report => report.status === 'new');
    return { errors: fresh.filter(report => report.id.startsWith('err-')).length, reports: fresh.filter(report => !report.id.startsWith('err-')).length };
  } catch { return null; /* counts are a hint; the screens themselves show errors */ }
}

export default function ItConsoleApp({ onSignedOut, environment = 'local' }: { onSignedOut: () => void; environment?: AppEnvironment }) {
  const { theme } = useTheme();
  const [boot, setBoot] = useState<{ data?: ItBootstrap; error?: string }>({});
  const [target, setTarget] = useState<Target>(() => ({ screen: typeof window === 'undefined' ? 'overview' : screenFromHash(window.location.hash) }));
  const [counts, setCounts] = useState<ItCounts>({ errors: 0, reports: 0 });
  // Every console request goes through itApi: the first 401 (session expired or signed out elsewhere) returns to sign-in once.
  const expired = useRef(() => {}); useEffect(() => { expired.current = () => { toast.message('Your session ended. Sign in again.'); leave(); }; });
  const [itApi] = useState(() => makeItApi(() => expired.current()));

  // Fetch, then set state in the callback (never synchronously in an effect).
  const fetchBoot = useCallback(async (): Promise<{ data?: ItBootstrap; error?: string } | null> => {
    try { return { data: await itApi<ItBootstrap>('it/bootstrap') }; }
    catch (error) { return (error as { status?: number }).status === 401 ? null : { error: (error as Error).message }; }
  }, [itApi]);
  const loadBoot = useCallback(() => fetchBoot().then(next => { if (next) setBoot(next); }), [fetchBoot]);
  useEffect(() => { void fetchBoot().then(next => { if (next) setBoot(next); }); }, [fetchBoot]);

  // "New" counts beside Errors and Problem reports, from the Admin's problem-report list (crash entries have ids "err-…").
  const limited = !!boot.data?.user.mustChangePassword;
  const loadCounts = useCallback(() => fetchCounts(itApi).then(next => { if (next) setCounts(next); }), [itApi]);
  useEffect(() => {
    if (!boot.data || limited) return;
    void fetchCounts(itApi).then(next => { if (next) setCounts(next); });
    const timer = setInterval(() => { if (document.visibilityState === 'visible') void loadCounts(); }, 60000);
    return () => clearInterval(timer);
  }, [boot.data, limited, loadCounts, itApi]);

  useEffect(() => {
    // Read the address from the event, not window.location: go() records the screen with history.replaceState, which Next.js syncs a moment later
    // and can write the older address back over a hash a link has just set. Re-record the new hash the same way so the router's sync follows it.
    const change = (event: HashChangeEvent) => {
      const hash = new URL(event.newURL).hash;
      if (window.location.hash !== hash) window.history.replaceState(null, '', hash || '#it/overview');
      setTarget({ screen: screenFromHash(hash) });
    };
    window.addEventListener('hashchange', change);
    return () => window.removeEventListener('hashchange', change);
  }, []);
  const go = useCallback((screen: ItScreen, ref?: string) => {
    setTarget({ screen, ref });
    window.history.replaceState(null, '', '#it/' + screen);
    if (sectionOf(screen) === 'problems') void loadCounts();
  }, [loadCounts]);

  async function signOut() {
    try { await itApi('logout', {}); } catch (error) { if ((error as { status?: number }).status !== 401) toast.error((error as Error).message); return; }
    leave();
  }
  /** Back to the sign-in screen, without the console's #it/<screen> in the address. */
  function leave() { window.history.replaceState(null, '', window.location.pathname + window.location.search); onSignedOut(); }

  if (!boot.data) return <div className="it-app it-booting">
    <Toaster position="top-right" theme={theme} mobileOffset={{ top: 64 }} />
    <aside className="it-side" aria-hidden="true"><span className="it-brand"><span className="it-sk it-sk-logo" /></span>{Array.from({ length: 6 }, (_, i) => <span key={i} className="it-nav"><span className="it-sk" style={{ width: [110, 80, 54, 64, 70, 96][i], height: 12 }} /></span>)}</aside>
    <div className="it-frame"><header className="it-top" /><main className="it-main">{boot.error
      ? <div className="it-load-error" role="alert"><p>Couldn&apos;t open the IT console. {boot.error}</p><button type="button" className="it-btn" onClick={() => void loadBoot()}>Retry</button><button type="button" className="it-btn" onClick={() => void signOut()}>Sign out</button></div>
      : <p className="sr-only" role="status">Opening the IT console…</p>}</main></div>
  </div>;

  const { user, users, mail } = boot.data;
  const screen: ItScreen = limited ? 'settings' : target.screen, ref = limited ? undefined : target.ref;
  // A search result or link can open the screen it is already on with another row: the key starts that screen afresh. Problems'
  // chips keep the list (and its open row) on screen: they change the filter only.
  const section = sectionOf(screen), key = (section === 'problems' ? section : screen) + ':' + (ref || '');
  return <ItApiContext.Provider value={itApi}>
    <Toaster position="top-right" theme={theme} mobileOffset={{ top: 64 }} />
    <ItConsoleShell user={user} screen={screen} counts={counts} onGo={go} mail={mail} environment={environment} limited={limited}>
      {section === 'overview' && <ItOverviewScreen onGo={go} />}
      {section === 'problems' && <ItProblemsScreen key={key} screen={screen} focus={ref} users={users} onGo={go} onChanged={() => void loadCounts()} />}
      {section === 'email' && <ItEmailScreen key={key} screen={screen} focus={ref} />}
      {section === 'people' && <ItPeopleScreen key={key} screen={screen} user={user} users={users} focus={ref} onGo={go} onRefresh={loadBoot} />}
      {section === 'storage' && <ItStorageScreen />}
      {section === 'activity' && <ItActivityScreen />}
      {section === 'settings' && <ItSettingsScreen screen={screen} user={user} mail={mail} limited={limited} onSignedOut={leave} onSignOut={() => void signOut()} />}
    </ItConsoleShell>
  </ItApiContext.Provider>;
}
