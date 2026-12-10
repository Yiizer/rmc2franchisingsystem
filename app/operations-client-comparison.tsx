'use client';

import { useEffect, useState } from 'react';

import { ArrowUpRight, RefreshCw } from 'lucide-react';

import type { DuplicateClientMatch, InquiryRecord } from '@/lib/operations/types';

import { manilaTime } from '@/lib/operations/types';

import { normalizeClient, protectionDaysLeft } from '@/lib/operations/client-rules';

import { api } from './operations-common';
import { hasSharedMobile } from '@/lib/operations/phone';
import { SkeletonText } from './operations-skeleton';



export default function ClientComparison({ record, match, onOpen, onRecheck, busy, onExisting }: {

  record: InquiryRecord; match: DuplicateClientMatch; onOpen: (id: string) => void; onRecheck?:()=>void;busy?:boolean;onExisting?:(inquiry:InquiryRecord)=>void;

}) {

  const [retry, setRetry] = useState(0);
  // The fetched record is kept with the key it was fetched for, so a new match (or Retry) shows "loading" without resetting state in the effect.
  const key = match.inquiryId + ':' + retry;
  const [loaded, setLoaded] = useState<{ key: string; inquiry?: InquiryRecord; failed?: true } | null>(null);
  const existing = loaded?.key === key ? loaded.inquiry ?? null : null;
  const error = loaded?.key === key && !!loaded.failed;
  const [now] = useState(() => Date.now());
  useEffect(() => {
    let active = true;
    api<{ inquiry: InquiryRecord }>('inquiries/' + encodeURIComponent(match.inquiryId))
      .then(result => { if (active) { setLoaded({ key, inquiry: result.inquiry }); onExisting?.(result.inquiry); } })
      .catch(() => { if (active) setLoaded({ key, failed: true }); });
    return () => { active = false; };
  // eslint-disable-next-line react-hooks/exhaustive-deps -- onExisting is a plain callback; the fetch must only follow the match.
  }, [key, match.inquiryId]);

  const shortDate = (value: string) => new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'Asia/Manila' }).format(new Date(value));

  const client = (item: InquiryRecord) => [...new Set([item.fields.addressee, item.fields.contactName].filter(Boolean))].join(' / ') || '';

  const rows: { label: string; here: string; there: string; matched: boolean; empty?: string }[] = [

    { label: 'Client', here: client(record), there: existing ? client(existing) : '', matched: match.reasons.some(reason => /client|addressee/i.test(reason)) },

    { label: 'Account', here: record.fields.company, there: match.company, matched: match.reasons.some(reason => /account|company/i.test(reason)) },

    { label: 'Agent', here: record.fields.agentName, there: match.agentName, matched: match.sameAgent },

    { label: 'Status', here: 'On hold', there: existing?.status||'', matched: false },
    ...(match.related?[{ label: 'Account owner', here: record.ownerAgent?.name||'', there: existing?(existing.ownerAgent?.name||''):'', empty: 'Not linked', matched: false }]:[]),
    { label: 'Protection', here: record.protection?protectionDaysLeft(record.protection,now)+' days left':'Not started', there: match.related?(existing?.protection?(match.expired?'Expired '+shortDate(existing.protection.expiresAt):protectionDaysLeft(existing.protection,now)+' days left · until '+shortDate(existing.protection.expiresAt)):existing?'Not started':''):match.expired?'Expired':existing?.protection?protectionDaysLeft(existing.protection,now)+' days left':'Not started', matched: false },

  ];

  return <div className="ops-client-comparison">



    <table aria-label={'Compare this request with ' + match.inquiryId}>

      <thead><tr><th scope="col"><span className="ops-sr-only">Detail</span></th><th scope="col">This request<small>{record.id}</small></th><th scope="col">Existing registration<small>{match.inquiryId}</small></th></tr></thead>

      <tbody>{rows.map(row => {const unavailable=!existing;const supplied=!!row.here&&!!row.there;const same=supplied&&normalizeClient(row.here)===normalizeClient(row.there);const label=unavailable?'Loading comparison':!supplied?'Not supplied':same?'Same':'Different';return <tr key={row.label} className={row.label==='Agent'?'agent-row':same?'matched':supplied?'different':''}>

        <th scope="row">{row.label}<small className={'ops-comparison-label '+(same?'same':supplied?'different':'missing')}>{['Status','Protection','Account owner'].includes(row.label)?'':error?'Unavailable':unavailable?<SkeletonText label="Loading comparison" width={70}/>:(same?'✓ ':'⚠ ')+label}</small></th>

        <td>{row.here || row.empty || 'Not supplied'}</td><td>{row.there || (error ? 'Unavailable' : existing?row.empty||'Not supplied':<SkeletonText width={120}/>)}</td>

      </tr>;})}</tbody>

    </table>

    <p className="ops-comparison-evidence">Matched on: {match.reasons.join(" · ")}.{match.related&&' These are different accounts of one organization, not the same account, so nothing is declined automatically.'}{match.related&&match.expired&&existing?.protection&&' The earlier protection ended on '+shortDate(existing.protection.expiresAt)+'. This still needs a decision because it is a different unit.'}</p>
    {hasSharedMobile(record) && <p className="ops-comparison-evidence" role="note">Note: the client’s mobile number is the same as the agent’s. Check that the client details are the client’s own. This does not block the review.</p>}

    <div className="ops-comparison-footer">



      <a className="ops-link" href={'#inquiry/' + encodeURIComponent(match.inquiryId)} onClick={event => { event.preventDefault(); onOpen(match.inquiryId); }}>Open existing inquiry <ArrowUpRight size={14}/></a>

      {onRecheck&&<button className="ops-btn" disabled={busy} onClick={onRecheck}><RefreshCw size={14}/>Recheck availability</button>}
    </div>

    {error && <p className="ops-inline-error" role="alert">Could not load the full comparison. <button className="ops-link" onClick={() => setRetry(value => value + 1)}><RefreshCw size={14}/>Try again</button></p>}

  </div>;

}

