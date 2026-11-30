'use client';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { LogOut } from 'lucide-react';
import { Toaster, toast } from 'sonner';
import type { CrashReport, ItBootstrap, ItScreen, ProblemReport } from '@/lib/operations/types';
import { ItApiContext, makeItApi, type ItApi } from './it-console-api';
import { SECTION_LABELS, SECTION_VIEWS, hashScreen, sectionOf } from './it-console-format';
import { useTheme } from './operations-theme';
import { AccountSettings } from './operations-settings';
import type { AppEnvironment } from './operations-app';
import ItConsoleShell, { type ItCounts, type ItGo } from './it-console-shell';
import { ItOverviewScreen } from './it-console-overview';
import { ItActivityScreen, ItEmailsScreen, ItInboxScreen, ItIntegrationsScreen, ItSessionsScreen, ItSigninsScreen, ItStorageScreen } from './it-console-screens';
import { ItSearch } from './it-console-search';
import { ProblemReportsPage } from './operations-report-problem';
import UsersAndRoles from './operations-accounts';
import './it-console.css';

// The IT Admin's app (spec 2026-11-29 "Screens", redesign 2026-11-30). It loads only from GET it/bootstrap: the franchising
// bootstrap and workspace answer 403 to the Admin. A temporary-password Admin gets Settings only (the other it/* routes answer
// 403 until then). Every old #it/<screen> address still opens: each screen now sits inside one of the six menu items.
const SCREENS = Object.values(SECTION_VIEWS).flat().map(view => view.screen);
/** Search results name the screen they open. */
const SEARCH_LABELS = Object.fromEntries(SCREENS.map(screen => [screen, SECTION_LABELS[sectionOf(screen)]])) as Record<ItScreen, string>;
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
    const change = () => setTarget({ screen: screenFromHash(window.location.hash) });
    window.addEventListener('hashchange', change);
    return () => window.removeEventListener('hashchange', change);
  }, []);
  const go = useCallback((screen: ItScreen, ref?: string) => {
    setTarget({ screen, ref });
    window.history.replaceState(null, '', '#it/' + screen);
    if (screen === 'errors' || screen === 'reports') void loadCounts();
  }, [loadCounts]);

  async function signOut() {
    try { await itApi('logout', {}); } catch (error) { if ((error as { status?: number }).status !== 401) toast.error((error as Error).message); return; }
    leave();
  }
  /** Back to the sign-in screen, without the console's #it/<screen> in the address. */
  function leave() { window.history.replaceState(null, '', window.location.pathname + window.location.search); onSignedOut(); }

  if (!boot.data) return <div className="it-app it-booting">
    <Toaster position="top-right" theme={theme} />
    <aside className="it-side" aria-hidden="true"><span className="it-brand"><span className="it-sk it-sk-logo" /></span>{Array.from({ length: 6 }, (_, i) => <span key={i} className="it-nav"><span className="it-sk" style={{ width: [110, 80, 54, 64, 70, 96][i], height: 12 }} /></span>)}</aside>
    <div className="it-frame"><header className="it-top" /><main className="it-main">{boot.error
      ? <div className="it-load-error" role="alert"><p>Couldn&apos;t open the IT console. {boot.error}</p><button type="button" className="it-btn" onClick={() => void loadBoot()}>Retry</button><button type="button" className="it-btn" onClick={() => void signOut()}>Sign out</button></div>
      : <p className="sr-only" role="status">Opening the IT console…</p>}</main></div>
  </div>;

  const { user, users, mail } = boot.data;
  const screen: ItScreen = limited ? 'settings' : target.screen, ref = limited ? undefined : target.ref;
  // A search result or link can open the screen it is already on with another row: the key starts that screen afresh.
  const key = screen + ':' + (ref || '');
  return <ItApiContext.Provider value={itApi}>
    <Toaster position="top-right" theme={theme} />
    <ItConsoleShell user={user} screen={screen} counts={counts} onGo={go} mail={mail} environment={environment} limited={limited}>
      {screen === 'overview' ? <ItOverviewScreen onGo={go} /> : <Bridge screen={screen} onGo={go} limited={limited}
        tools={sectionOf(screen) === 'problems' ? <ItSearch onGo={go} labels={SEARCH_LABELS} /> : sectionOf(screen) === 'settings' ? <button type="button" className="it-btn" onClick={() => void signOut()}><LogOut aria-hidden="true" />Sign out</button> : null}>
        {screen === 'errors' && <ProblemReportsPage key={key} users={users} kind="error" focus={ref} onChanged={() => void loadCounts()} />}
        {screen === 'reports' && <ProblemReportsPage key={key} users={users} kind="report" focus={ref} onChanged={() => void loadCounts()} />}
        {screen === 'emails' && <ItEmailsScreen key={key} focus={ref} />}
        {screen === 'inbox' && <ItInboxScreen />}
        {screen === 'signins' && <ItSigninsScreen users={users} onGo={go} />}
        {screen === 'sessions' && <ItSessionsScreen />}
        {screen === 'storage' && <ItStorageScreen />}
        {screen === 'activity' && <ItActivityScreen />}
        {screen === 'accounts' && <div key={key} className="ops-app it-embed"><UsersAndRoles user={user} users={users} onRefresh={loadBoot} inConsole focus={ref} /></div>}
        {screen === 'integrations' && <ItIntegrationsScreen mail={mail} />}
        {screen === 'settings' && <div className="ops-app it-embed"><AccountSettings user={user} onSignedOut={leave} /></div>}
      </Bridge>}
    </ItConsoleShell>
  </ItApiContext.Provider>;
}

/** Bridge until R2 rebuilds the detail screens: the menu item's views as links over one white card holding the old screen.
 * `tools` sits at the right of the views (the search on Problems, Sign out on Settings). */
function Bridge({ screen, onGo, limited, tools, children }: { screen: ItScreen; onGo: ItGo; limited: boolean; tools?: ReactNode; children: ReactNode }) {
  const views = limited ? [] : SECTION_VIEWS[sectionOf(screen)];
  return <div className="it-bridge">
    {(views.length > 1 || tools) && <div className="it-bridge-bar">
      {views.length > 1 && <nav className="it-views" aria-label={SECTION_LABELS[sectionOf(screen)] + ' views'}>{views.map(view => <a key={view.screen} href={'#it/' + view.screen} aria-current={view.screen === screen ? 'page' : undefined} onClick={e => { e.preventDefault(); onGo(view.screen); }}>{view.label}</a>)}</nav>}
      {tools && <div className="it-bridge-tools">{tools}</div>}
    </div>}
    <div className="it-panel">{children}</div>
  </div>;
}
