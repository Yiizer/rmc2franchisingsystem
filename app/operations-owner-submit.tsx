'use client';
import { useEffect, useRef, useState } from 'react';
import { CheckCircle2, TriangleAlert, Upload } from 'lucide-react';
import { manilaDate } from './operations-owner-chip';
import InquiryEntry from './operations-inquiry-entry';
import { BorUploadModal } from './operations-owner-bor';
import type { OwnerClientWithBor } from './operations-owner-bor';

type Result = { client: OwnerClientWithBor; alreadyProtected: boolean; message?: string };

export default function SubmitInquiry({ division, branch, branches, onDone, onOpenClient }: { division?: string; branch?: string; branches?: string[]; onDone: () => void; onOpenClient: (id: string) => void }) {
  // Division Heads and SOAs fill in the details here; uploading a form is for Franchising staff (PO, 2026-11-09).
  const [result, setResult] = useState<Result | null>(null);
  const [borOpen, setBorOpen] = useState(false);
  const [borSent, setBorSent] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const borOpener = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (result && (!result.alreadyProtected || borSent)) heading.current?.focus(); }, [result, borSent]);
  const reset = () => { setResult(null); setBorOpen(false); setBorSent(false); };
  return <div className="ops-oc-page ops-oc-submit">
    <header className="ops-oc-heading"><div><h1 ref={heading} tabIndex={-1}>Submit inquiry</h1><p>Fill in the client’s details. Franchising will take it from there.</p></div></header>
    {result && !result.alreadyProtected && <section className="ops-message green ops-oc-result" role="status"><CheckCircle2 size={22} aria-hidden="true" /><div><b>Inquiry submitted</b><p>{result.client.client} was received on {manilaDate(result.client.createdAt)}. You can follow it in My Clients.</p><div className="ops-actions"><button className="ops-btn primary" onClick={() => onOpenClient(result.client.id)}>View client</button><button className="ops-btn" onClick={reset}>Submit another</button></div></div></section>}
    {result?.alreadyProtected && !borSent && <section className="ops-message amber ops-oc-result" role="alert"><TriangleAlert size={22} aria-hidden="true" /><div><b>This client is already protected.</b>{result.client.canUploadBor && <p>If the client signed a BOR letter for you, upload it for Franchising to check.</p>}<div className="ops-actions">{result.client.canUploadBor && <button ref={borOpener} className="ops-btn primary" onClick={() => setBorOpen(true)}><Upload size={16} aria-hidden="true" />Upload BOR letter</button>}<button className="ops-btn" onClick={reset}>Submit a different client</button></div></div></section>}
    {result?.alreadyProtected && borSent && <section className="ops-message green ops-oc-result" role="status"><CheckCircle2 size={22} aria-hidden="true" /><div><b>BOR sent to Franchising</b><p>Franchising will check the BOR for {result.client.client}. You can follow the decision in My Clients.</p><div className="ops-actions"><button className="ops-btn primary" onClick={() => onOpenClient(result.client.id)}>View client</button><button className="ops-btn" onClick={reset}>Submit another</button></div></div></section>}
    {!result && <div className="ops-card ops-pad"><InquiryEntry variant="owner" branch={branch ? { locked: branch } : branches?.length ? { options: branches } : undefined} onCreated={r => { setResult(r as Result); setBorSent(false); onDone(); }} extra={division ? <p className="ops-oc-muted">Filed under: {division}</p> : undefined} /></div>}
    {borOpen && result && <BorUploadModal client={result.client} onClose={() => { setBorOpen(false); setTimeout(() => borOpener.current?.focus(), 0); }} onSent={next => { setResult(prev => prev ? { ...prev, client: next } : prev); setBorOpen(false); setBorSent(true); onDone(); }} />}
  </div>;
}
