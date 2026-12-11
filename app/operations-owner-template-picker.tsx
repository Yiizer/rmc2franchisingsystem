'use client';
import { useCallback, useEffect, useId, useState } from 'react';
import { Check, RefreshCw } from 'lucide-react';
import { api } from './operations-common';

/** What a Division Head / SOA may see of a template: its name and a short description. No preview, file or customizing (PO, 2026-12-10/11). */
export type OwnerTemplate = { id: string; name: string; description: string };

/** Loads GET my-templates once when `enabled`; `retry` loads it again after a failure. */
export function useOwnerTemplates(enabled = true) {
  const [templates, setTemplates] = useState<OwnerTemplate[] | null>(null), [error, setError] = useState(''), [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => { setError(''); setAttempt(n => n + 1); }, []);
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    api<{ templates: OwnerTemplate[] }>('my-templates')
      .then(r => { if (active) setTemplates(r.templates); })
      .catch(e => { if (!active) return; const status = (e as { status?: number }).status; setError(!status || status >= 500 || status === 401 ? 'We couldn’t load the templates. Please try again.' : (e as Error).message); });
    return () => { active = false; };
  }, [enabled, attempt]);
  return { templates, error, retry };
}

/**
 * Template cards to pick one from: name, short description and a Select button (a radio group, so arrow keys move between cards).
 * `allowNone` adds a "No preference" card first (Submit inquiry); without it a choice is required (revision request).
 */
export function OwnerTemplatePicker({ templates, error, onRetry, value, onChange, legend, hint, allowNone = false, disabled = false, invalid = false }: {
  templates: OwnerTemplate[] | null; error?: string; onRetry?: () => void; value: string; onChange: (id: string) => void;
  legend: string; hint?: string; allowNone?: boolean; disabled?: boolean; invalid?: boolean;
}) {
  const name = useId(), hintId = useId();
  if (error && !templates) return <div className="ops-oc-picker-state" role="alert"><p>{error}</p>{onRetry && <button type="button" className="ops-btn" onClick={onRetry}><RefreshCw size={15} aria-hidden="true" />Try again</button>}</div>;
  if (!templates) return <div className="ops-oc-picker-state" aria-busy="true"><span role="status">Loading templates…</span></div>;
  const options: OwnerTemplate[] = [...(allowNone ? [{ id: '', name: 'No preference', description: 'Franchising chooses the template.' }] : []), ...templates];
  return <fieldset className={'ops-oc-picker' + (invalid ? ' invalid' : '')} aria-describedby={hint ? hintId : undefined} aria-invalid={invalid || undefined}>
    <legend>{legend}</legend>
    {hint && <p id={hintId} className="ops-oc-picker-hint">{hint}</p>}
    {!templates.length && !allowNone ? <p className="ops-oc-picker-hint">Franchising has not published any templates yet.</p> :
      <div className="ops-oc-picker-grid">{options.map(t => {
        const selected = value === t.id;
        return <label key={t.id || 'none'} className={'ops-oc-picker-card' + (selected ? ' selected' : '') + (t.id ? '' : ' none')}>
          <input className="sr-only" type="radio" name={name} value={t.id} checked={selected} disabled={disabled} onChange={() => onChange(t.id)} />
          <b>{t.name}</b>
          <small>{t.description}</small>
          <span className="ops-oc-picker-select" aria-hidden="true">{selected ? <><Check size={15} />Selected</> : 'Select'}</span>
        </label>;
      })}</div>}
  </fieldset>;
}
