'use client';
import type { CSSProperties } from 'react';

// Skeleton loading (PO 2026-11-21): the Monitoring shimmer, shaped like what is coming, on every page that loads.
// Each one is a polite status for screen readers ("Loading …") and hidden from them otherwise. Styles: operations-skeleton.css.
const WIDTHS = ['72%', '54%', '88%', '46%', '64%', '80%', '58%'];
const width = (index: number) => WIDTHS[index % WIDTHS.length];

function Status({ label }: { label: string }) { return label ? <span className="sr-only" role="status">{label}</span> : null; }
export function Bar({ className = '', style }: { className?: string; style?: CSSProperties }) { return <span className={'ops-skeleton ' + className} aria-hidden="true" style={style} />; }

/** Table rows: a header strip and `rows` lines of `columns` cells. */
export function SkeletonTable({ label, rows = 6, columns = 5, header = true, className = '' }: { label: string; rows?: number; columns?: number; header?: boolean; className?: string }) {
  const cols = ['1.4fr', ...Array.from({ length: columns - 1 }, () => '1fr')].join(' ');
  const line = (key: string, head: boolean, row: number) => <div key={key} className={'ops-sk-row' + (head ? ' head' : '')} style={{ '--sk-cols': cols } as CSSProperties}>
    {Array.from({ length: columns }, (_, col) => <Bar key={col} className={'ops-sk-line' + (head ? ' thin' : '')} style={{ width: head ? '50%' : width(row + col) }} />)}
  </div>;
  return <div className={'ops-sk-table ' + className} aria-busy="true"><Status label={label} />{header && line('h', true, 0)}{Array.from({ length: rows }, (_, row) => line(String(row), false, row))}</div>;
}

/** List items (notifications, reports, emails): a round badge, a title line and a detail line. */
export function SkeletonList({ label, items = 5, badge = true, className = '' }: { label: string; items?: number; badge?: boolean; className?: string }) {
  return <div className={'ops-sk-wrap ' + className} style={{ gap: 0 }} aria-busy="true"><Status label={label} />
    {Array.from({ length: items }, (_, i) => <div key={i} className="ops-sk-item">{badge && <Bar className="ops-sk-circle" />}<div><Bar className="ops-sk-line" style={{ width: width(i) }} /><Bar className="ops-sk-line thin" style={{ width: width(i + 3) }} /></div></div>)}
  </div>;
}

/** Stacked cards of one height (clients, team members, templates). */
export function SkeletonCards({ label, count = 3, height = 64, className = '' }: { label: string; count?: number; height?: number; className?: string }) {
  return <div className={'ops-sk-wrap ' + className} aria-busy="true"><Status label={label} />{Array.from({ length: count }, (_, i) => <Bar key={i} style={{ height }} />)}</div>;
}

/** A page: heading, summary tiles and two panels, as Monitoring is laid out. */
export function SkeletonPage({ label, tiles = 4, heading = true }: { label: string; tiles?: number; heading?: boolean }) {
  return <div className="ops-sk-page" aria-busy="true"><Status label={label} />
    {heading && <div className="ops-sk-heading"><Bar className="ops-sk-title" /><Bar className="ops-sk-sub" /></div>}
    {tiles > 0 && <div className="ops-sk-tiles">{Array.from({ length: tiles }, (_, i) => <Bar key={i} />)}</div>}
    <div className="ops-sk-panels"><Bar /><Bar /></div>
  </div>;
}

/** Two panes: a narrow list and a wide detail (Divisions, an opening inquiry). */
export function SkeletonSplit({ label, heading = true }: { label: string; heading?: boolean }) {
  return <div className="ops-sk-page" aria-busy="true"><Status label={label} />
    {heading && <div className="ops-sk-heading"><Bar className="ops-sk-title" /><Bar className="ops-sk-sub" /></div>}
    <div className="ops-sk-split"><Bar /><Bar /></div>
  </div>;
}

/** Document pages while a PDF opens. Not a status by itself when the toolbar already says what is loading. */
export function SkeletonDocument({ label, pages = 1 }: { label?: string; pages?: number }) {
  return <div className="ops-sk-doc" aria-hidden={label ? undefined : true}>{label && <Status label={label} />}{Array.from({ length: pages }, (_, i) => <Bar key={i} className="ops-sk-paper" />)}</div>;
}

/** The whole app while the workspace opens: sidebar, top bar and a page. */
export function SkeletonShell({ label }: { label: string }) {
  return <div className="ops-sk-shell" aria-busy="true"><Status label={label} />
    <div className="ops-sk-shell-nav" aria-hidden="true"><Bar className="brand" />{Array.from({ length: 8 }, (_, i) => <Bar key={i} style={{ width: width(i) }} />)}</div>
    <div><div className="ops-sk-shell-top" aria-hidden="true"><Bar className="ops-sk-line" style={{ width: 120 }} /><div><Bar className="ops-sk-circle" /><Bar className="ops-sk-circle" /><Bar className="ops-sk-circle" /></div></div>
      <div className="ops-sk-shell-main"><SkeletonPage label="" /></div></div>
  </div>;
}

/** A short inline placeholder for one value inside text or a table cell. */
export function SkeletonText({ label = 'Loading', width: w = 96 }: { label?: string; width?: number }) {
  return <span className="ops-skeleton ops-sk-inline" role="img" aria-label={label} style={{ width: w }} />;
}
