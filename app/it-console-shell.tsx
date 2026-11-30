'use client';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Activity, CircleAlert, Database, Mail, Menu, ScrollText, Settings, Users, X, type LucideIcon } from 'lucide-react';
import type { ItScreen, MailStatus, Staff } from '@/lib/operations/types';
import { initials } from './operations-common';
import { mailBadge } from './operations-shell';
import { ReportProblemButton } from './operations-report-problem';
import { ThemeToggle } from './operations-theme';
import { SECTION_LABELS, SECTION_VIEWS, sectionOf, type ItSection } from './it-console-format';
import type { AppEnvironment } from './operations-app';
import './it-console.css';

// The IT console frame (redesign 2026-11-30, mockup v5): the franchising app's own frame. A 224px navy sidebar with the RMC2
// logo, six menu items and the account at its foot (the gear opens Settings), a white 56px top bar with the screen name, the
// environment, Report a problem and the theme toggle, and the canvas beside them. Phones (<=760px) fold the sidebar into the
// top bar's menu button, which opens it as a sheet.
const NAV: { section: Exclude<ItSection, 'settings'>; Icon: LucideIcon }[] = [
  { section: 'overview', Icon: Activity }, { section: 'problems', Icon: CircleAlert }, { section: 'email', Icon: Mail },
  { section: 'people', Icon: Users }, { section: 'storage', Icon: Database }, { section: 'activity', Icon: ScrollText },
];
/** New problems: app errors and staff reports nobody has opened yet. */
export type ItCounts = { errors: number; reports: number };
export type ItGo = (screen: ItScreen, ref?: string) => void;
const ROLE: Partial<Record<Staff['role'], string>> = { Admin: 'IT Admin' };

/** "Test version" on the test site, "Local test" on this computer, nothing on production (unless email is not live there). */
function environmentChip(environment: AppEnvironment, mail?: MailStatus) {
  const badge = mailBadge(mail);
  const title = [badge.pre + badge.head + badge.detail, mail?.warning && 'Warning: ' + mail.warning].filter(Boolean).join(' · ');
  if (environment === 'local') return { label: 'Local test', title };
  if (environment === 'test') return { label: 'Test version', title };
  if (mail && (mail.dryRun || mail.env !== 'production')) return { label: mail.dryRun ? 'Email dry run' : 'Test email', title };
  return null;
}

export default function ItConsoleShell({ user, screen, counts, onGo, children, mail, environment = 'local', limited = false }: {
  user: Staff; screen: ItScreen; counts: ItCounts; onGo: ItGo; children: ReactNode; mail?: MailStatus; environment?: AppEnvironment;
  /** A temporary-password session: only Settings is reachable, so the menu is left out. */
  limited?: boolean;
}) {
  const [menu, setMenu] = useState(false);
  const side = useRef<HTMLElement>(null), menuButton = useRef<HTMLButtonElement>(null);
  const chip = environmentChip(environment, mail), section = sectionOf(screen), label = SECTION_LABELS[section];
  const go = (target: ItScreen) => { setMenu(false); onGo(target); };

  // Phone menu sheet: focus moves in, Tab stays inside, Escape closes and focus returns to the menu button.
  useEffect(() => {
    if (!menu) return;
    const el = side.current!, button = menuButton.current;
    const items = () => [...el.querySelectorAll<HTMLElement>('a[href],button:not(:disabled)')].filter(x => x.getClientRects().length);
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

  const problems = counts.errors + counts.reports, role = ROLE[user.role] || user.role;
  return <div className={'it-app' + (menu ? ' it-menu-open' : '')}>
    <aside ref={side} id="it-nav" className="it-side" aria-label="IT console">
      <div className="it-brand">
        {/* eslint-disable-next-line @next/next/no-img-element -- the same static logo the franchising sidebar shows */}
        <img src="/rmc2-logo.png" alt="" width={44} height={44} />
        <span><b>RMC2</b><small>IT CONSOLE</small></span>
      </div>
      {limited ? <p className="it-side-note">Set your own password in Settings to open the rest of the console.</p> : <nav aria-label="Console sections">
        {NAV.map(({ section: target, Icon }) => {
          const first = SECTION_VIEWS[target][0].screen, on = section === target, n = target === 'problems' ? problems : 0;
          return <a key={target} href={'#it/' + first} className={'it-nav' + (on ? ' is-on' : '')} aria-current={on ? 'page' : undefined} onClick={e => { e.preventDefault(); go(first); }}>
            <Icon aria-hidden="true" /><span>{SECTION_LABELS[target]}</span>
            {n > 0 && <span className="it-count"><span className="sr-only">, </span>{n > 99 ? '99+' : n}<span className="sr-only"> new</span></span>}
          </a>;
        })}
      </nav>}
      {chip && <span className="it-env it-env-side" title={chip.title}>{chip.label}</span>}
      <a href="#it/settings" className={'it-account' + (section === 'settings' ? ' is-on' : '')} aria-current={section === 'settings' ? 'page' : undefined} onClick={e => { e.preventDefault(); go('settings'); }}>
        <span className="it-avatar" aria-hidden="true">{initials(user.name) || 'IT'}</span>
        <span className="it-account-text"><b>{user.name}</b><small>{role}</small></span>
        <Settings aria-hidden="true" /><span className="sr-only">: Settings and sign out</span>
      </a>
    </aside>
    <div className="it-frame">
      <header className="it-top">
        <button ref={menuButton} type="button" className="ops-icon it-menu-button" aria-label={menu ? 'Close menu' : 'Open menu'} aria-expanded={menu} aria-controls="it-nav" onClick={() => setMenu(open => !open)}>{menu ? <X size={20} aria-hidden="true" /> : <Menu size={20} aria-hidden="true" />}</button>
        <span className="it-crumb">{label}</span>
        <div className="it-top-tools">
          {chip && <span className="it-env it-env-top" title={chip.title}>{chip.label}</span>}
          <ReportProblemButton page={'IT console · ' + label} />
          <ThemeToggle />
        </div>
      </header>
      <main className="it-main" aria-label={label}>{children}</main>
    </div>
  </div>;
}
