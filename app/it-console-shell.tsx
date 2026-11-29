'use client';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Activity, CircleAlert, Database, Inbox, KeyRound, LogOut, Mail, Menu, MessageSquare, Plug, ScrollText, Search, Settings2, ShieldCheck, Users, X, type LucideIcon } from 'lucide-react';
import type { ItScreen, ItSearch, MailStatus, Staff } from '@/lib/operations/types';
import { initials } from './operations-common';
import { useItApi } from './it-console-api';
import { mailBadge } from './operations-shell';
import { ReportProblemButton } from './operations-report-problem';
import { ThemeToggle } from './operations-theme';
import type { AppEnvironment } from './operations-app';
import './it-console.css';

// The IT console frame (spec "Screens", mockup v3): a 208px sidebar and a 44px top bar on one tint, the white sheet beside them.
// Phones (<=760px) fold the sidebar into a 48px top bar with a menu sheet.
export const SCREEN_LABELS: Record<ItScreen, string> = {
  overview: 'System health', errors: 'Errors', reports: 'Problem reports', emails: 'Emails', inbox: 'Inbox check', signins: 'Sign-ins & security',
  sessions: 'Who is signed in', storage: 'Storage & files', activity: 'Activity log', accounts: 'Accounts', integrations: 'Integrations', settings: 'Settings',
};
const GROUPS: { title?: string; items: { screen: ItScreen; Icon: LucideIcon }[] }[] = [
  { items: [{ screen: 'overview', Icon: Activity }] },
  { title: 'What to fix', items: [{ screen: 'errors', Icon: CircleAlert }, { screen: 'reports', Icon: MessageSquare }] },
  { title: 'Check', items: [{ screen: 'emails', Icon: Mail }, { screen: 'inbox', Icon: Inbox }, { screen: 'signins', Icon: ShieldCheck }, { screen: 'sessions', Icon: Users }, { screen: 'storage', Icon: Database }, { screen: 'activity', Icon: ScrollText }] },
  { title: 'Manage', items: [{ screen: 'accounts', Icon: KeyRound }, { screen: 'integrations', Icon: Plug }] },
];
export type ItCounts = { errors: number; reports: number };
export type ItGo = (screen: ItScreen, ref?: string) => void;

/** "Test version" on the test site, "Local test" on this computer, nothing on production (unless email is not live there). */
function environmentChip(environment: AppEnvironment, mail?: MailStatus) {
  const badge = mailBadge(mail);
  const title = [badge.pre + badge.head + badge.detail, mail?.warning && 'Warning: ' + mail.warning].filter(Boolean).join(' · ');
  if (environment === 'local') return { label: 'Local test', title };
  if (environment === 'test') return { label: 'Test version', title };
  if (mail && (mail.dryRun || mail.env !== 'production')) return { label: mail.dryRun ? 'Email dry run' : 'Test email', title };
  return null;
}

export default function ItConsoleShell({ user, screen, counts, onGo, onSignOut, children, mail, environment = 'local', limited = false }: {
  user: Staff; screen: ItScreen; counts: ItCounts; onGo: ItGo; onSignOut: () => void; children: ReactNode; mail?: MailStatus; environment?: AppEnvironment;
  /** A temporary-password session: only Settings is reachable, so the navigation and search are left out. */
  limited?: boolean;
}) {
  const [menu, setMenu] = useState(false), [account, setAccount] = useState(false);
  const side = useRef<HTMLElement>(null), menuButton = useRef<HTMLButtonElement>(null), accountArea = useRef<HTMLDivElement>(null);
  const chip = environmentChip(environment, mail);
  const go = (target: ItScreen, ref?: string) => { setMenu(false); setAccount(false); onGo(target, ref); };

  // Phone menu sheet: focus moves in, Tab stays inside, Escape closes and focus returns to the menu button.
  useEffect(() => {
    if (!menu) return;
    const el = side.current!, button = menuButton.current;
    const items = () => [...el.querySelectorAll<HTMLElement>('a[href],button:not(:disabled),input')].filter(x => x.getClientRects().length);
    items()[0]?.focus();
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { setMenu(false); return; }
      if (e.key !== 'Tab') return;
      const list = items(), first = list[0], last = list.at(-1);
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last?.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first?.focus(); }
    };
    document.addEventListener('keydown', key);
    return () => { document.removeEventListener('keydown', key); if (button?.isConnected && button.getClientRects().length) button.focus(); };
  }, [menu]);
  // Account menu: closes on a click outside or Escape.
  useEffect(() => {
    if (!account) return;
    const click = (e: PointerEvent) => { if (!accountArea.current?.contains(e.target as Node)) setAccount(false); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { setAccount(false); accountArea.current?.querySelector('button')?.focus(); } };
    document.addEventListener('pointerdown', click); document.addEventListener('keydown', key);
    return () => { document.removeEventListener('pointerdown', click); document.removeEventListener('keydown', key); };
  }, [account]);

  const count = (target: ItScreen) => target === 'errors' ? counts.errors : target === 'reports' ? counts.reports : 0;
  return <div className={'it-app' + (menu ? ' it-menu-open' : '')}>
    <aside ref={side} id="it-nav" className="it-side" aria-label="IT console">
      <div className="it-brand"><Mark /><span><b>RMC2 IT console</b><small>Franchising system</small></span></div>
      {limited ? <p className="it-side-note">Set your own password in Settings to open the rest of the console.</p> : <nav aria-label="Console sections">
        {GROUPS.map((group, g) => <div key={g} className="it-nav-group">
          {group.title && <h2 className="it-nav-title">{group.title}</h2>}
          {group.items.map(({ screen: target, Icon }) => { const n = count(target); return <a key={target} href={'#it/' + target} className={'it-nav' + (screen === target ? ' is-on' : '')} aria-current={screen === target ? 'page' : undefined} onClick={e => { e.preventDefault(); go(target); }}>
            <Icon aria-hidden="true" />{SCREEN_LABELS[target]}{n > 0 && <span className="it-count"><span className="sr-only">, </span>{n > 99 ? '99+' : n} new</span>}
          </a>; })}
        </div>)}
      </nav>}
      {chip && <span className="it-env it-env-side" title={chip.title}>{chip.label}</span>}
      <div ref={accountArea} className="it-account">
        {account && <div className="it-menu" role="menu" aria-label="Account">
          <button role="menuitem" onClick={() => go('settings')}><Settings2 aria-hidden="true" />Settings</button>
          <button role="menuitem" onClick={() => { setAccount(false); onSignOut(); }}><LogOut aria-hidden="true" />Sign out</button>
        </div>}
        <button className="it-account-trigger" aria-haspopup="menu" aria-expanded={account} aria-label={'Account menu, ' + user.name} onClick={() => setAccount(open => !open)}>
          <span className="it-avatar" aria-hidden="true">{initials(user.name) || 'IT'}</span>
          <span className="it-account-text"><b>{user.name}</b><small>{user.email || user.role}</small></span>
        </button>
      </div>
    </aside>
    <header className="it-top">
      <button ref={menuButton} type="button" className="ops-icon it-menu-button" aria-label={menu ? 'Close menu' : 'Open menu'} aria-expanded={menu} aria-controls="it-nav" onClick={() => setMenu(open => !open)}>{menu ? <X size={20} aria-hidden="true" /> : <Menu size={20} aria-hidden="true" />}</button>
      {limited ? <span className="it-top-title">Settings</span> : <ConsoleSearch onGo={go} />}
      <div className="it-top-tools">
        {chip && <span className="it-env it-env-top" title={chip.title}>{chip.label}</span>}
        <ReportProblemButton page={'IT console · ' + SCREEN_LABELS[screen]} />
        <ThemeToggle />
      </div>
    </header>
    <main className="it-sheet" aria-label={SCREEN_LABELS[screen]}>{children}</main>
  </div>;
}

function Mark() {
  return <span className="it-mark" aria-hidden="true"><svg width="15" height="15" viewBox="0 0 16 16"><path d="M2 12 L5.5 7 L8.5 9.5 L14 3" /></svg></span>;
}

/** Top-bar search (Cmd/Ctrl+K): error IDs, staff names and usernames, outbox ids and inquiry reference numbers. Results open a console screen. */
function ConsoleSearch({ onGo }: { onGo: ItGo }) {
  const [text, setText] = useState(''), [open, setOpen] = useState(false), [active, setActive] = useState(-1);
  const [result, setResult] = useState<{ q: string; rows?: ItSearch['results']; error?: string } | null>(null);
  const input = useRef<HTMLInputElement>(null), box = useRef<HTMLDivElement>(null), list = useId(), itApi = useItApi();
  const q = text.trim();
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); input.current?.focus(); input.current?.select(); } };
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  }, []);
  useEffect(() => {
    if (q.length < 2) return;
    let alive = true;
    const timer = setTimeout(async () => {
      try { const found = await itApi<ItSearch>('it/search?q=' + encodeURIComponent(q)); if (alive) { setResult({ q, rows: found.results }); setActive(-1); } }
      catch (error) { if (alive) setResult({ q, error: (error as Error).message }); }
    }, 250);
    return () => { alive = false; clearTimeout(timer); };
  }, [q, itApi]);
  useEffect(() => {
    if (!open) return;
    const click = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('pointerdown', click);
    return () => document.removeEventListener('pointerdown', click);
  }, [open]);
  const current = result && result.q === q ? result : null, rows = current?.rows || [];
  const shown = open && q.length >= 2;
  const pick = (row: ItSearch['results'][number]) => { setOpen(false); setText(''); input.current?.blur(); onGo(row.screen, row.ref); };
  function onKey(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'Escape') { if (open) { e.preventDefault(); setOpen(false); } else setText(''); return; }
    if (!rows.length) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); setOpen(true); setActive(i => (i + 1) % rows.length); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive(i => (i <= 0 ? rows.length : i) - 1); }
    else if (e.key === 'Enter') { e.preventDefault(); pick(rows[Math.max(0, active)]); }
  }
  return <div ref={box} className="it-search" role="search">
    <Search aria-hidden="true" />
    <input ref={input} type="search" role="combobox" aria-label="Search errors, emails, accounts or an error ID" aria-expanded={shown} aria-controls={list} aria-autocomplete="list"
      aria-activedescendant={shown && active >= 0 && rows[active] ? list + '-' + active : undefined}
      placeholder="Search errors, emails, accounts or an error ID" value={text} maxLength={80} autoComplete="off" spellCheck={false}
      onChange={e => { setText(e.target.value); setOpen(true); }} onFocus={() => setOpen(true)} onKeyDown={onKey} />
    <kbd aria-hidden="true">⌘K</kbd>
    {shown && <div className="it-search-pop">
      {!current ? <p className="it-search-note" role="status">Searching…</p>
        : current.error ? <p className="it-search-note is-bad" role="alert">Couldn&apos;t search. {current.error}</p>
          : !rows.length ? <p className="it-search-note" role="status">No matches for “{q}”.</p>
            : <ul id={list} role="listbox" aria-label="Search results">
              {rows.map((row, i) => <li key={row.screen + row.ref + i} id={list + '-' + i} role="option" aria-selected={i === active} className={i === active ? 'is-active' : ''}
                onPointerDown={e => e.preventDefault()} onClick={() => pick(row)} onPointerEnter={() => setActive(i)}>
                <b>{row.label}</b><small>{SCREEN_LABELS[row.screen]}</small>
              </li>)}
            </ul>}
    </div>}
  </div>;
}
