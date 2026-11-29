'use client';
import { useEffect, useId, useRef, useState } from 'react';
import { Search } from 'lucide-react';
import type { ItScreen, ItSearch as ItSearchView } from '@/lib/operations/types';
import { useItApi } from './it-console-api';

type Row = ItSearchView['results'][number];
type Go = (screen: ItScreen, ref?: string) => void;

/** Top-bar search (spec "Search"): error IDs, staff names and usernames, outbox ids and inquiry reference numbers.
 * Cmd/Ctrl+K focuses it, typing searches GET it/search?q= after a 250 ms pause, Enter opens the highlighted (else the first)
 * result, Escape closes the list (a second Escape clears and leaves the box). Results open a console screen, never an inquiry. */
export function ItSearch({ onGo, labels }: { onGo: Go; labels: Record<ItScreen, string> }) {
  const [text, setText] = useState(''), [open, setOpen] = useState(false), [active, setActive] = useState(-1);
  const [result, setResult] = useState<{ q: string; rows?: Row[]; error?: string } | null>(null);
  const input = useRef<HTMLInputElement>(null), box = useRef<HTMLDivElement>(null), list = useId(), itApi = useItApi();
  // Enter pressed while the search is still running opens the first result as soon as it arrives.
  const enterWaiting = useRef(''), goRef = useRef(onGo);
  useEffect(() => { goRef.current = onGo; });
  const q = text.trim();

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey || e.key.toLowerCase() !== 'k') return;
      e.preventDefault();
      if (document.querySelector('[aria-modal="true"]')) return; // a dialog is open: focus stays in it
      input.current?.focus(); input.current?.select(); setOpen(true);
    };
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  }, []);
  useEffect(() => {
    if (q.length < 2) return;
    let alive = true;
    const timer = setTimeout(async () => {
      try {
        const found = await itApi<ItSearchView>('it/search?q=' + encodeURIComponent(q));
        if (!alive) return;
        const entered = enterWaiting.current === q;
        enterWaiting.current = ''; // answered: an Enter waits for this search only, with or without results
        if (entered && found.results.length) {
          setOpen(false); setText(''); setResult(null); input.current?.blur();
          goRef.current(found.results[0].screen, found.results[0].ref); return;
        }
        setResult({ q, rows: found.results }); setActive(-1);
      } catch (error) { if (alive) { enterWaiting.current = ''; setResult({ q, error: (error as Error).message }); } }
    }, 250);
    return () => { alive = false; clearTimeout(timer); };
  }, [q, itApi]);
  useEffect(() => {
    if (!open) return;
    const click = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) { enterWaiting.current = ''; setOpen(false); } };
    document.addEventListener('pointerdown', click);
    return () => document.removeEventListener('pointerdown', click);
  }, [open]);

  const current = result && result.q === q ? result : null, rows = current?.rows || [];
  const shown = open && q.length >= 2;
  function close() { setOpen(false); setText(''); setResult(null); input.current?.blur(); }
  const pick = (row: Row) => { close(); onGo(row.screen, row.ref); };
  function onKey(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'Escape') { e.preventDefault(); enterWaiting.current = ''; if (open && q.length >= 2) setOpen(false); else close(); return; }
    if (e.key === 'Enter') {
      e.preventDefault();
      if (rows.length) pick(rows[Math.max(0, active)]);
      else if (!current && q.length >= 2) enterWaiting.current = q;
      return;
    }
    if (!rows.length) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); setOpen(true); setActive(i => (i + 1) % rows.length); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setOpen(true); setActive(i => (i <= 0 ? rows.length : i) - 1); }
  }
  return <div ref={box} className="it-search" role="search">
    <Search aria-hidden="true" />
    <input ref={input} type="search" role="combobox" aria-label="Search errors, emails, accounts or an error ID" aria-expanded={shown} aria-controls={list} aria-autocomplete="list"
      aria-activedescendant={shown && active >= 0 && rows[active] ? list + '-' + active : undefined}
      placeholder="Search errors, emails, accounts or an error ID" value={text} maxLength={80} autoComplete="off" spellCheck={false}
      onChange={e => { setText(e.target.value); setOpen(true); enterWaiting.current = ''; }} onFocus={() => setOpen(true)} onKeyDown={onKey} />
    <kbd aria-hidden="true">⌘K</kbd>
    {shown && <div className="it-search-pop">
      {!current ? <p className="it-search-note" role="status">Searching…</p>
        : current.error ? <p className="it-search-note is-bad" role="alert">Couldn&apos;t search. {current.error}</p>
          : !rows.length ? <p className="it-search-note" role="status">No matches for “{q}”.</p>
            : <ul id={list} role="listbox" aria-label="Search results">
              {rows.map((row, i) => <li key={row.screen + row.ref + i} id={list + '-' + i} role="option" aria-selected={i === active} className={i === active ? 'is-active' : ''}
                onPointerDown={e => e.preventDefault()} onClick={() => pick(row)} onPointerEnter={() => setActive(i)}>
                <b>{row.label}</b>{row.screen === 'errors' && <span className="it-id">{row.ref}</span>}<small>{labels[row.screen]}</small>
              </li>)}
            </ul>}
    </div>}
  </div>;
}
