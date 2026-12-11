'use client';
import { useCallback, useEffect, useState } from 'react';
import { FileText, RefreshCw } from 'lucide-react';
import { api } from './operations-common';
import './operations-report-queue.css';

// Division Head / SOA: the proposal templates by name and description only. No viewing, downloading or customizing (PO, 2026-12-10).
type Template = { id: string; name: string; description: string };

export default function OwnerTemplates() {
  const [templates, setTemplates] = useState<Template[] | null>(null), [error, setError] = useState(''), [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => { setError(''); setAttempt(n => n + 1); }, []);
  useEffect(() => {
    let active = true;
    api<{ templates: Template[] }>('my-templates').then(r => { if (active) setTemplates(r.templates); }).catch(e => { if (active) setError((e as Error).message); });
    return () => { active = false; };
  }, [attempt]);
  return <div className="ops-oc-page ops-oc-templates">
    <header className="ops-oc-heading"><div><h1>Templates</h1><p>The proposal templates Franchising uses. You can choose a preferred one when you submit an inquiry; Franchising makes the final choice.</p></div></header>
    {error && !templates ? <div className="ops-card ops-pad ops-oc-empty" role="alert"><h2>We couldn’t load the templates</h2><p>{error}</p><button className="ops-btn primary" onClick={retry}><RefreshCw size={15} aria-hidden="true" />Try again</button></div>
      : !templates ? <div className="ops-oc-skeletons ops-card" aria-busy="true"><span className="sr-only" role="status">Loading templates…</span>{[0, 1, 2].map(i => <div key={i} className="ops-skeleton" />)}</div>
      : !templates.length ? <section className="ops-card ops-oc-empty"><FileText size={28} aria-hidden="true" /><h2>No templates available</h2><p>Franchising has not published any templates yet.</p></section>
      : <section className="ops-card" aria-label="Proposal templates"><ul className="ops-oc-template-list" style={{ listStyle: 'none', margin: 0, padding: 0 }}>{templates.map(t => <li key={t.id} style={{ padding: '14px 20px', borderTop: '1px solid var(--ops-line)' }}><b>{t.name}</b><p style={{ margin: '4px 0 0', color: 'var(--ops-muted)', fontSize: 'var(--ops-text-sm)' }}>{t.description}</p></li>)}</ul></section>}
  </div>;
}
