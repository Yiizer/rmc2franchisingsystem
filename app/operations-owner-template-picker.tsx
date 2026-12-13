'use client';
import { useCallback, useEffect, useId, useMemo, useState } from 'react';
import { Check, RefreshCw } from 'lucide-react';
import { api } from './operations-common';

/** What a Division Head / SOA may see of a template: its plan family, variant, name and a short description. No preview, file or customizing (PO, 2026-12-10/12). */
export type OwnerTemplate = { id: string; name: string; family: string; variant: string; description: string };

/** Loads GET my-templates once when `enabled`; `retry` loads it again after a failure. */
export function useOwnerTemplates(enabled = true, route = 'my-templates') {
  const [templates, setTemplates] = useState<OwnerTemplate[] | null>(null), [error, setError] = useState(''), [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => { setError(''); setAttempt(n => n + 1); }, []);
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    api<{ templates: OwnerTemplate[] }>(route)
      .then(r => { if (active) setTemplates(r.templates); })
      .catch(e => { if (!active) return; const status = (e as { status?: number }).status; setError(!status || status >= 500 || status === 401 ? 'We couldn’t load the templates. Please try again.' : (e as Error).message); });
    return () => { active = false; };
  }, [enabled, attempt, route]);
  return { templates, error, retry };
}

/**
 * Plan-family chips + compact variant cards (radio group, so arrow keys and focus work without inner scrolling).
 * `allowNone` renders a separate "No preference" option above the family chips (Submit inquiry).
 * `currentTemplateId` starts on that template's family and marks its card "Current" and disabled (Request a revision).
 */
export function OwnerTemplatePicker({ templates, error, onRetry, value, onChange, legend, hint, allowNone = false, noneLabel = 'No preference', noneHint = 'Franchising chooses the template.', currentTemplateId, suggestedId, disabled = false, invalid = false }: {
  templates: OwnerTemplate[] | null; error?: string; onRetry?: () => void; value: string; onChange: (id: string) => void;
  legend: string; hint?: string; allowNone?: boolean; noneLabel?: string; noneHint?: string; currentTemplateId?: string | null; disabled?: boolean; invalid?: boolean;
  /** Marks one card "Suggested" (staff MOA picker: the MOA paired with the released proposal's template). */
  suggestedId?: string;
}) {
  const name = useId(), hintId = useId();
  const [chosenFamily, setChosenFamily] = useState('');
  const groups = useMemo(() => {
    if (!templates) return [];
    const byFamily = new Map<string, OwnerTemplate[]>();
    for (const template of templates) {
      const family = template.family || 'Other';
      const bucket = byFamily.get(family);
      if (bucket) bucket.push(template);
      else byFamily.set(family, [template]);
    }
    return [...byFamily.entries()].map(([family, items]) => ({ family, items }));
  }, [templates]);

  if (error && !templates) return <div className="ops-oc-picker-state" role="alert"><p>{error}</p>{onRetry && <button type="button" className="ops-btn" onClick={onRetry}><RefreshCw size={15} aria-hidden="true" />Try again</button>}</div>;
  if (!templates) return <div className="ops-oc-picker-state" aria-busy="true"><span role="status">Loading templates…</span></div>;

  const defaultFamily =
    (currentTemplateId ? templates.find(t => t.id === currentTemplateId)?.family : undefined) ||
    (value ? templates.find(t => t.id === value)?.family : undefined) ||
    groups[0]?.family || '';
  const activeFamily = chosenFamily && groups.some(g => g.family === chosenFamily) ? chosenFamily : defaultFamily;
  const visible = groups.find(g => g.family === activeFamily)?.items || [];
  const selectedTemplate = value ? templates.find(t => t.id === value) : undefined;
  const selectionHidden = !!selectedTemplate && (selectedTemplate.family || 'Other') !== activeFamily;

  return <fieldset className={'ops-oc-picker' + (invalid ? ' invalid' : '')} aria-describedby={hint ? hintId : undefined} aria-invalid={invalid || undefined}>
    <legend>{legend}</legend>
    {hint && <p id={hintId} className="ops-oc-picker-hint">{hint}</p>}
    {!templates.length && !allowNone ? <p className="ops-oc-picker-hint">Franchising has not published any templates yet.</p> : <>
      {allowNone && (
        <label className={'ops-oc-picker-card none' + (value === '' ? ' selected' : '')}>
          <input className="sr-only" type="radio" name={name} value="" checked={value === ''} disabled={disabled} onChange={() => onChange('')} />
          <span className="ops-oc-picker-card-head">
            <b>{noneLabel}</b>
            {value === '' && <span className="ops-oc-picker-check" aria-hidden="true"><Check size={13} /></span>}
          </span>
          <small>{noneHint}</small>
        </label>
      )}
      {groups.length > 0 && <>
        <div className="ops-oc-picker-chips" role="group" aria-label="Filter by plan family">
          {groups.map(group => {
            const active = group.family === activeFamily;
            return <button key={group.family} type="button" className={'ops-oc-picker-chip' + (active ? ' is-active' : '')} aria-pressed={active} onClick={() => setChosenFamily(group.family)}>
              <span>{group.family}</span>
              <span className="ops-oc-picker-chip-count">{group.items.length}</span>
            </button>;
          })}
        </div>
        {selectionHidden && <p className="ops-oc-picker-chosen" role="status">
          <Check size={14} aria-hidden="true" />
          <span>Selected: <b>{selectedTemplate.family} · {selectedTemplate.variant || selectedTemplate.name}</b></span>
        </p>}
        <div className="ops-oc-picker-grid">
          {visible.map(t => {
            const isCurrent = !!currentTemplateId && t.id === currentTemplateId;
            const selected = !isCurrent && value === t.id;
            return <label key={t.id} className={'ops-oc-picker-card' + (selected ? ' selected' : '') + (isCurrent ? ' is-current' : '')} aria-disabled={isCurrent || undefined}>
              <input className="sr-only" type="radio" name={name} value={t.id} checked={selected} disabled={disabled || isCurrent} onChange={() => { if (!isCurrent) onChange(t.id); }} />
              <span className="ops-oc-picker-card-head">
                <b>{t.variant || t.name}</b>
                {suggestedId === t.id && <span className="ops-oc-picker-suggested">Suggested</span>}
                {isCurrent ? <span className="ops-oc-picker-current">Current</span> : selected ? <span className="ops-oc-picker-check" aria-hidden="true"><Check size={13} /></span> : null}
              </span>
              <small>{t.description}</small>
            </label>;
          })}
        </div>
      </>}
    </>}
  </fieldset>;
}
