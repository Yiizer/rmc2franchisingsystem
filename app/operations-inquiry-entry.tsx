'use client';
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { AlertCircle, ArrowLeft, ArrowRight, Check, Info, RefreshCw } from 'lucide-react';
import { philippinePhone } from '@/lib/operations/proposal-fields';
import { isStrictEmail } from '@/lib/operations/types';
import { api } from './operations-common';
import { OwnerTemplatePicker, useOwnerTemplates } from './operations-owner-template-picker';
import './operations-inquiry-entry.css';

// Item 7: "Upload form" (the existing file flow, passed in) or "Fill in details" (typed fields, POST intake-fields). The server turns the typed
// fields into a real franchise-form workbook and runs the unchanged intake, so the response is the same as for an uploaded form.
type Spec = {
  key: string;
  label: string;
  kind?: 'text' | 'select' | 'pills' | 'date' | 'email' | 'tel' | 'numeric';
  options?: string[];
  wide?: boolean;
  hint?: string;
  placeholder?: string;
  auto?: string;
};

const GROUPS: { title: string; fields: Spec[] }[] = [
  {
    title: 'Account',
    fields: [
      { key: 'company', label: 'Account name', auto: 'organization', placeholder: 'e.g. Acme Logistics Corp.' },
      { key: 'sector', label: 'Sector', kind: 'select', options: ['Private', 'DepEd', 'Government'] },
      { key: 'industry', label: 'Nature of business', placeholder: 'e.g. Manufacturing, Logistics, Retail' },
      { key: 'branch', label: 'Branch', placeholder: 'Branch name' },
      { key: 'address', label: 'Address', wide: true, placeholder: 'Street, barangay, city, province' },
      { key: 'requestDate', label: 'Request date', kind: 'date' },
    ],
  },
  {
    title: 'Agent and contact',
    fields: [
      { key: 'agentName', label: 'Agent name', placeholder: 'Full name' },
      { key: 'agentEmail', label: 'Agent email', kind: 'email', auto: 'email', placeholder: 'agent@example.com' },
      { key: 'agentPhone', label: 'Agent mobile', kind: 'tel', hint: 'For example 0917 123 4567', placeholder: '0917 123 4567' },
      { key: 'contactName', label: 'Client contact', placeholder: 'Full name' },
      { key: 'contactPosition', label: 'Client position', placeholder: 'e.g. HR Manager' },
      { key: 'contactEmail', label: 'Client email', kind: 'email', placeholder: 'name@company.com' },
      { key: 'contactPhone', label: 'Client mobile', kind: 'tel', hint: 'For example 0917 123 4567', placeholder: '0917 123 4567' },
      { key: 'addressee', label: 'Proposal addressee', placeholder: 'Person addressed on the proposal' },
      { key: 'addresseePosition', label: 'Addressee position', placeholder: 'Title or role' },
    ],
  },
  {
    title: 'Coverage',
    fields: [
      { key: 'requestedPlan', label: 'Requested plan', placeholder: 'e.g. Comprehensive HMO' },
      { key: 'existingProvider', label: 'Existing provider', placeholder: 'Current HMO or insurer, if any' },
      { key: 'payment', label: 'Payment schedule', kind: 'select', options: ['Annual', 'Semiannual'] },
      { key: 'employees', label: 'Regular employees', kind: 'numeric', placeholder: 'e.g. 120' },
      { key: 'dependents', label: 'Dependents', kind: 'numeric', placeholder: 'e.g. 45' },
      { key: 'employeeAges', label: 'Employee age range', placeholder: 'e.g. 22–58' },
      { key: 'dependentAges', label: 'Dependent age range', placeholder: 'e.g. 1–60' },
      { key: 'hospitals', label: 'Preferred hospitals / clinics', placeholder: 'e.g. Makati Med, St. Luke’s' },
      { key: 'dental', label: 'Preferred dental clinics', placeholder: 'Preferred clinics, if any' },
    ],
  },
];

const OWNER_STEPS = [
  { id: 0, short: 'Account', title: '1. Account details', subtitle: 'Who the client is and where they are based.', total: 6 },
  { id: 1, short: 'People', title: '2. Agent, client contact & addressee', subtitle: 'Split clearly so nothing gets mixed up on the proposal.', total: 8 },
  { id: 2, short: 'Coverage', title: '3. Coverage & headcount', subtitle: 'Tap N/A for anything the client hasn’t shared yet.', total: 9 },
  { id: 3, short: 'Ref & Template', title: '4. Reference & template preference', subtitle: 'Character reference is staff-only and never appears on the proposal.', total: 2 },
] as const;

const OWNER_PEOPLE_SUBS: { title: string; keys: string[]; sameToggle?: boolean }[] = [
  { title: 'Agent who found this client', keys: ['agentName', 'agentPhone'] },
  { title: 'Client contact', keys: ['contactName', 'contactPosition', 'contactEmail', 'contactPhone'] },
  { title: 'Proposal addressee', keys: ['addressee', 'addresseePosition'], sameToggle: true },
];

const manilaToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const isNaText = (value: string) => /^n\/a$/i.test(value.trim());
const NO_NA = new Set(['company', 'sector', 'branch', 'requestDate', 'agentName']);

const uuid = (): string => {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const b = new Uint8Array(16); // non-secure origins (plain http on a LAN address) have no randomUUID
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) crypto.getRandomValues(b); else for (let i = 0; i < 16; i++) b[i] = Math.floor(Math.random() * 256);
  b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map(x => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
};

type DraftPayload = {
  values?: Record<string, string>;
  reference?: { referenceName?: string; referencePhone?: string };
  preferred?: string;
  sameAsContact?: boolean;
  step?: number;
};

const OWNER_DRAFT_PREFIXES = ['rmc2.submitDraft.', 'rmc2.borDraft.'];

export function clearInquiryDraft(draftKey?: string) {
  if (!draftKey || typeof window === 'undefined') return;
  try { window.sessionStorage.removeItem(draftKey); } catch { /* storage blocked */ }
  try { window.localStorage.removeItem(draftKey); } catch { /* scrub legacy localStorage copy */ }
}

export function clearAllOwnerInquiryDrafts() {
  if (typeof window === 'undefined') return;
  for (const store of [window.sessionStorage, window.localStorage]) {
    try {
      const keys: string[] = [];
      for (let i = 0; i < store.length; i++) {
        const k = store.key(i);
        if (k && OWNER_DRAFT_PREFIXES.some(prefix => k.startsWith(prefix))) keys.push(k);
      }
      for (const k of keys) store.removeItem(k);
    } catch { /* storage blocked */ }
  }
}

function loadDraft(draftKey?: string): DraftPayload | null {
  if (!draftKey || typeof window === 'undefined') return null;
  try { window.localStorage.removeItem(draftKey); } catch { /* scrub any legacy localStorage draft */ }
  try {
    const raw = window.sessionStorage.getItem(draftKey);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as DraftPayload;
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

/** Without `upload`, only the fill-in form is shown (no tabs), as on the Division Head / SOA Submit inquiry page. */
type Props = {
  variant: 'staff' | 'owner';
  emailOn?: boolean;
  upload?: ReactNode;
  onCreated: (result: unknown) => void | Promise<void>;
  ownerId?: string | null;
  extra?: ReactNode;
  onCancel?: () => void;
  onBusyChange?: (busy: boolean) => void;
  submitLabel?: string;
  initial?: Record<string, string>;
  endpoint?: string;
  /** Division Head / SOA (PO, 2026-11-19): `locked` is the SOA's own branch (shown, not editable); `options` are a Division Head's branches to pick from. */
  branch?: { locked?: string; options?: string[] };
  /** Owner Submit inquiry: sessionStorage key for user-scoped draft persistence (cleared on tab close or sign-out). */
  draftKey?: string;
  onDraftChange?: (hasDraft: boolean) => void;
  division?: string;
  /** Optional pre-submit guard (e.g. BOR transfer page validates the attached BOR file before creating the inquiry). */
  beforeSubmit?: () => boolean;
};

export default function InquiryEntry({ variant, emailOn = false, upload, onCreated, ownerId, extra, onCancel, onBusyChange, submitLabel, initial, endpoint = 'intake-fields', branch, draftKey, onDraftChange, division, beforeSubmit }: Props) {
  const owner = variant === 'owner';
  const locked = branch?.locked;
  const picks = branch?.options?.length ? branch.options : undefined;
  const initialDraft = useMemo(() => (owner ? loadDraft(draftKey) : null), [owner, draftKey]);

  const [tab, setTab] = useState<'upload' | 'fill'>(upload ? 'upload' : 'fill');
  const [step, setStep] = useState<number>(() => {
    const s = initialDraft?.step;
    return typeof s === 'number' && s >= 0 && s <= 3 ? s : 0;
  });
  const [values, setValues] = useState<Record<string, string>>(() => ({
    requestDate: manilaToday(),
    ...initial,
    ...(initialDraft?.values || {}),
    ...(locked ? { branch: locked } : {}),
  }));
  const [reference, setReference] = useState<{ referenceName: string; referencePhone: string }>(() => ({
    referenceName: initialDraft?.reference?.referenceName || '',
    referencePhone: initialDraft?.reference?.referencePhone || '',
  }));
  const [preferred, setPreferred] = useState<string>(() => initialDraft?.preferred || '');
  const [sameAsContact, setSameAsContact] = useState<boolean>(() => !!initialDraft?.sameAsContact);

  const [shown, setShown] = useState(false);
  const [shownSteps, setShownSteps] = useState<Record<number, boolean>>({});
  const [blurred, setBlurred] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [key] = useState(uuid); // once per time the form is opened: a double click or a retry replays the same inquiry

  const base = useId();
  const form = useRef<HTMLFormElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const prevValues = useRef<Record<string, string>>({});

  const groups = useMemo(() => GROUPS.map(g => ({
    ...g,
    fields: g.fields
      .filter(f => !(owner && f.key === 'agentEmail'))
      .map(f => {
        if (f.key === 'agentEmail') return { ...f, label: emailOn ? 'Agent email (replies go here)' : 'Agent email' };
        if (f.key === 'branch' && picks) return { ...f, kind: 'select' as const, options: picks };
        if (owner && f.key === 'sector') return { ...f, kind: 'pills' as const };
        if (owner && f.key === 'agentName') return { ...f, hint: 'The agent who found this client. A real name is required (N/A is not accepted).' };
        if (owner && f.key === 'payment') return { ...f, kind: 'pills' as const, wide: true, options: ['Annual', 'Semiannual', 'N/A'] };
        return f;
      }),
  })), [owner, picks, emailOn]);

  const fieldMap = useMemo(() => {
    const map = new Map<string, Spec>();
    for (const g of groups) for (const f of g.fields) map.set(f.key, f);
    return map;
  }, [groups]);

  const required = (spec: Spec) => spec.key === 'company' || spec.key === 'agentName' || owner || (spec.key === 'branch' && !!picks) || spec.key === 'agentEmail'; // owner form: every field is required (PO 2026-12-13); agentName cannot be N/A (PO 2026-12-11)
  const strictlyRequired = (spec: Spec) => owner ? NO_NA.has(spec.key) : required(spec);
  const supportsNaButton = (spec: Spec) => owner && !NO_NA.has(spec.key) && spec.kind !== 'pills' && spec.kind !== 'select' && !(spec.key === 'branch' && locked);

  const problem = (spec: Spec): string => {
    const value = (values[spec.key] || '').trim();
    if (!value) {
      if (!required(spec)) return '';
      if (owner && !NO_NA.has(spec.key)) {
        return spec.kind === 'select' || spec.kind === 'pills'
          ? `Choose ${spec.label.toLowerCase()}, or choose N/A if there is none.`
          : `Fill in ${spec.label}, or tap N/A if there is none.`;
      }
      return spec.kind === 'select' || spec.kind === 'pills' ? 'Choose a value.' : 'Required.';
    }
    if (owner && isNaText(value)) {
      if (spec.key === 'agentName') return 'Enter the name of the agent who found this client.';
      if (spec.key === 'company') return 'Enter the account name.';
      if (spec.key === 'branch') return 'Fill in Branch.';
      if (spec.key === 'sector') return 'Choose a value.';
      if (spec.key === 'requestDate') return 'Enter a valid date.';
      return '';
    }
    if (spec.kind === 'email' && !(owner ? isStrictEmail(value) : EMAIL.test(value))) return 'Enter a full email address.';
    if (spec.kind === 'tel' && !philippinePhone(value).valid) return 'Check the Philippine mobile number.';
    if (spec.kind === 'numeric' && !/^\d{1,6}$/.test(value)) return 'Use digits only.';
    if (owner && spec.kind === 'date' && !/^\d{4}-\d{2}-\d{2}$/.test(value)) return 'Enter a valid date.';
    return '';
  };

  // Picked by plan family and variant (PO 2026-12-12); no preview or file download.
  const picker = useOwnerTemplates(owner);
  const referenceProblem = (refKey: 'referenceName' | 'referencePhone'): string => {
    if (!owner) return '';
    const value = reference[refKey].trim();
    if (refKey === 'referenceName') return value.length < 2 ? 'Enter the reference’s name (at least 2 characters).' : value.length > 120 ? 'Use 120 characters or fewer.' : '';
    const phone = philippinePhone(value);
    return phone.valid && phone.national.startsWith('9') ? '' : 'Enter the reference’s Philippine mobile number.';
  };

  const errors: Record<string, string> = Object.fromEntries([
    ...groups.flatMap(g => g.fields).map(f => [f.key, problem(f)] as const),
    ...(['referenceName', 'referencePhone'] as const).map(k => [k, referenceProblem(k)] as const),
  ].filter(([, message]) => message));

  // Per-step stats & error buckets for owner wizard
  const stepFieldKeys = useMemo(() => [
    groups[0].fields.map(f => f.key),
    groups[1].fields.map(f => f.key),
    groups[2].fields.map(f => f.key),
    ['referenceName', 'referencePhone'],
  ], [groups]);

  const stepStats = stepFieldKeys.map((keys, idx) => {
    const answered = keys.filter(k => {
      if (idx === 3) return !!(reference[k as 'referenceName' | 'referencePhone'] || '').trim();
      return !!(values[k] || '').trim();
    }).length;
    const stepErrors = keys.filter(k => !!errors[k]);
    return { total: keys.length, answered, valid: stepErrors.length === 0, errorKeys: stepErrors };
  });

  const totalAnswered = stepStats.reduce((sum, s) => sum + s.answered, 0);
  const totalFields = stepStats.reduce((sum, s) => sum + s.total, 0);

  // Detect meaningful draft changes (beyond default requestDate + locked branch)
  const hasUserContent = useMemo(() => {
    if (!owner) return false;
    const today = manilaToday();
    const hasField = Object.entries(values).some(([k, v]) => {
      const trimmed = v.trim();
      if (!trimmed) return false;
      if (k === 'requestDate' && trimmed === today) return false;
      if (k === 'branch' && locked && trimmed === locked) return false;
      return true;
    });
    return hasField || !!reference.referenceName.trim() || !!reference.referencePhone.trim() || !!preferred;
  }, [owner, values, reference, preferred, locked]);

  useEffect(() => { onBusyChange?.(busy); }, [busy, onBusyChange]);

  // Persist user-scoped draft in sessionStorage (cleared on tab close or sign-out) + notify parent
  useEffect(() => {
    if (!owner || !draftKey) return;
    onDraftChange?.(hasUserContent);
    if (typeof window === 'undefined') return;
    try {
      if (hasUserContent) {
        const payload: DraftPayload = { values, reference, preferred, sameAsContact, step };
        window.sessionStorage.setItem(draftKey, JSON.stringify(payload));
      } else {
        window.sessionStorage.removeItem(draftKey);
      }
    } catch { /* private mode / quota */ }
  }, [owner, draftKey, hasUserContent, values, reference, preferred, sameAsContact, step, onDraftChange]);

  // Warn before accidental page unload when a draft is in progress
  useEffect(() => {
    if (!owner || !hasUserContent || busy || typeof window === 'undefined') return;
    const onUnload = (e: BeforeUnloadEvent) => { e.preventDefault(); };
    window.addEventListener('beforeunload', onUnload);
    return () => window.removeEventListener('beforeunload', onUnload);
  }, [owner, hasUserContent, busy]);

  const set = (name: string, value: string) => {
    setValues(prev => {
      const next = { ...prev, [name]: value };
      if (owner && sameAsContact) {
        if (name === 'contactName') next.addressee = value;
        if (name === 'contactPosition') next.addresseePosition = value;
      }
      return next;
    });
    if (owner && (name === 'addressee' || name === 'addresseePosition')) {
      setSameAsContact(false);
    }
  };

  const toggleNa = (fieldKey: string) => {
    const cur = values[fieldKey] || '';
    if (isNaText(cur)) {
      const restored = prevValues.current[fieldKey] || '';
      set(fieldKey, restored);
      requestAnimationFrame(() => form.current?.querySelector<HTMLElement>('[name="' + fieldKey + '"]')?.focus());
    } else {
      prevValues.current[fieldKey] = cur;
      set(fieldKey, 'N/A');
    }
  };

  const toggleSame = (checked: boolean) => {
    setSameAsContact(checked);
    if (checked) {
      setValues(prev => ({
        ...prev,
        addressee: prev.contactName || '',
        addresseePosition: prev.contactPosition || '',
      }));
    } else {
      setValues(prev => ({ ...prev, addressee: '', addresseePosition: '' }));
    }
  };

  const markBlurred = (fieldKey: string) => {
    setBlurred(prev => (prev[fieldKey] ? prev : { ...prev, [fieldKey]: true }));
  };

  const shouldShowError = (fieldKey: string, stepIdx: number) => {
    const message = errors[fieldKey];
    if (!message) return '';
    if (shown || shownSteps[stepIdx]) return message;
    // Show format errors immediately after blur, without nagging about blank fields before Continue/Submit.
    const raw = stepIdx === 3
      ? (reference[fieldKey as 'referenceName' | 'referencePhone'] || '').trim()
      : (values[fieldKey] || '').trim();
    if (blurred[fieldKey] && raw) return message;
    return '';
  };

  const focusField = (fieldKey: string) => {
    requestAnimationFrame(() => {
      const el = form.current?.querySelector<HTMLElement>('[name="' + fieldKey + '"], [data-focus-key="' + fieldKey + '"]');
      el?.focus();
    });
  };

  const goToStep = (nextStep: number, focusKey?: string) => {
    const clamped = Math.max(0, Math.min(3, nextStep));
    setStep(clamped);
    if (focusKey) {
      focusField(focusKey);
    } else {
      requestAnimationFrame(() => cardRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }));
    }
  };

  const handleContinue = () => {
    const bad = stepStats[step]?.errorKeys || [];
    if (bad.length > 0) {
      setShownSteps(prev => ({ ...prev, [step]: true }));
      focusField(bad[0]);
      return;
    }
    goToStep(step + 1);
  };

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (busy) return;
    setShown(true);
    setError('');

    if (owner) {
      const firstBadStep = stepStats.findIndex(s => s.errorKeys.length > 0);
      if (firstBadStep !== -1) {
        const firstBadKey = stepStats[firstBadStep].errorKeys[0];
        setShownSteps({ 0: true, 1: true, 2: true, 3: true });
        if (firstBadStep !== step) {
          goToStep(firstBadStep, firstBadKey);
        } else {
          focusField(firstBadKey);
        }
        return;
      }
    } else {
      const firstBad = Object.keys(errors)[0];
      if (firstBad) {
        focusField(firstBad);
        return;
      }
    }

    if (beforeSubmit && !beforeSubmit()) return;

    setBusy(true);
    try {
      const fields = Object.fromEntries(
        Object.entries(values)
          .map(([k, v]) => [k, v.trim()])
          .filter(([k, v]) => v && !(owner && k === 'agentEmail')),
      );
      const result = await api<unknown>(endpoint, {
        fields,
        ...(!owner && ownerId ? { ownerId } : {}),
        ...(owner ? { referenceName: reference.referenceName.trim(), referencePhone: reference.referencePhone.trim(), ...(preferred ? { preferredTemplateId: preferred } : {}) } : {}),
        idempotencyKey: key,
      });
      await onCreated(result);
    } catch (e) {
      const status = (e as { status?: number }).status;
      setError(owner && (!status || status >= 500 || status === 401) ? 'We couldn’t submit your inquiry. Nothing was sent. Please try again.' : (e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const renderField = (spec: Spec, stepIdx: number) => {
    const id = base + '-' + spec.key;
    const message = owner ? shouldShowError(spec.key, stepIdx) : (shown ? errors[spec.key] || '' : '');
    const req = required(spec);
    const showStar = strictlyRequired(spec);
    const val = values[spec.key] || '';
    const isNa = owner && isNaText(val);
    const hasNaBtn = supportsNaButton(spec);
    const describedBy = [message && id + '-err', spec.hint && id + '-hint'].filter(Boolean).join(' ') || undefined;

    if (spec.kind === 'pills' && spec.options) {
      return (
        <div key={spec.key} className={'ops-entry-field' + (spec.wide ? ' wide' : '') + (message ? ' invalid' : '')}>
          <div className="ops-entry-field-top">
            <span id={id + '-label'} className="ops-entry-label">{spec.label}{showStar && <span className="ops-entry-req" aria-hidden="true"> *</span>}{req && <span className="sr-only"> (required)</span>}</span>
          </div>
          <div className="ops-entry-pills" role="radiogroup" aria-labelledby={id + '-label'} aria-required={req} aria-invalid={!!message} aria-describedby={describedBy}>
            {spec.options.map((opt, idx) => {
              const selected = val === opt;
              return (
                <button
                  key={opt}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  data-focus-key={idx === 0 ? spec.key : undefined}
                  className={'ops-entry-pill' + (selected ? ' is-selected' : '')}
                  disabled={busy}
                  onClick={() => set(spec.key, opt)}
                >
                  {opt}
                </button>
              );
            })}
          </div>
          {spec.hint && <small id={id + '-hint'}>{spec.hint}</small>}
          {message && <small id={id + '-err'} className="ops-entry-error" role="alert">{message}</small>}
        </div>
      );
    }

    return (
      <div key={spec.key} className={'ops-entry-field' + (spec.wide ? ' wide' : '') + (message ? ' invalid' : '')}>
        <div className="ops-entry-field-top">
          <label htmlFor={id}>{spec.label}{showStar && <span className="ops-entry-req" aria-hidden="true"> *</span>}{req && <span className="sr-only"> (required)</span>}</label>
          {hasNaBtn && (
            <button
              type="button"
              className={'ops-entry-na' + (isNa ? ' is-active' : '')}
              aria-pressed={isNa}
              aria-label={isNa ? `Clear N/A for ${spec.label}` : `Mark ${spec.label} as N/A`}
              disabled={busy}
              onClick={() => toggleNa(spec.key)}
            >
              {isNa ? <><Check size={11} aria-hidden="true" />N/A</> : 'N/A'}
            </button>
          )}
        </div>
        {spec.key === 'branch' && locked
          ? <>
            <input id={id} name={spec.key} type="text" className="is-locked" value={locked} readOnly aria-readonly="true" aria-describedby={id + '-locked'} />
            <small id={id + '-locked'} className="ops-entry-locked">Your branch, from your account. Your Division Head can change it.</small>
          </>
          : spec.kind === 'select'
            ? <select id={id} name={spec.key} value={val} aria-required={req} aria-invalid={!!message} aria-describedby={describedBy} disabled={busy} onChange={e => set(spec.key, e.target.value)} onBlur={() => markBlurred(spec.key)}>
              <option value="">Choose…</option>
              {spec.options!.map(o => <option key={o}>{o}</option>)}
            </select>
            : <input
              id={id}
              name={spec.key}
              className={isNa ? 'is-na' : undefined}
              type={spec.kind === 'date' ? 'date' : spec.kind === 'email' ? 'email' : spec.kind === 'tel' ? 'tel' : 'text'}
              inputMode={spec.kind === 'numeric' ? 'numeric' : undefined}
              autoComplete={spec.auto || 'off'}
              placeholder={owner ? spec.placeholder : undefined}
              maxLength={spec.key === 'address' ? 300 : 200}
              value={val}
              aria-required={req}
              aria-invalid={!!message}
              aria-describedby={describedBy}
              disabled={busy}
              onChange={e => set(spec.key, e.target.value)}
              onBlur={() => markBlurred(spec.key)}
            />}
        {spec.hint && <small id={id + '-hint'}>{spec.hint}</small>}
        {message && <small id={id + '-err'} className="ops-entry-error" role="alert">{message}</small>}
      </div>
    );
  };

  // ==================== OWNER GUIDED 4-STEP FLOW ====================
  if (owner) {
    const activeStep = OWNER_STEPS[step];
    const activeStat = stepStats[step];
    const activeErrorCount = shown || shownSteps[step] ? activeStat.errorKeys.length : 0;
    const earlierIssues = step === 3 ? stepStats.slice(0, 3).map((s, idx) => ({ idx, short: OWNER_STEPS[idx].short, count: s.errorKeys.length, firstKey: s.errorKeys[0] })).filter(x => x.count > 0) : [];
    const chosenTemplate = preferred ? picker.templates?.find(t => t.id === preferred) : null;

    return (
      <div className="ops-entry ops-entry-owner">
        <nav className="ops-entry-stepper" aria-label="Submit inquiry steps">
          {OWNER_STEPS.map((s, idx) => {
            const stat = stepStats[idx];
            const isActive = idx === step;
            const isDone = stat.valid && !isActive;
            const hasWarn = !isActive && (shown || shownSteps[idx]) && !stat.valid;
            return (
              <button
                key={s.id}
                type="button"
                className={'ops-step-btn' + (isActive ? ' is-active' : '') + (isDone ? ' is-done' : '') + (hasWarn ? ' has-warn' : '')}
                aria-current={isActive ? 'step' : undefined}
                disabled={busy}
                onClick={() => goToStep(idx)}
              >
                <span className="ops-step-num" aria-hidden="true">
                  {isDone ? <Check size={13} strokeWidth={2.5} /> : idx + 1}
                </span>
                <span className="ops-step-meta">
                  <strong>{s.short}</strong>
                  <small>{stat.answered} / {stat.total}</small>
                </span>
              </button>
            );
          })}
        </nav>

        <div ref={cardRef} className="ops-card ops-entry-card">
          <form ref={form} noValidate onSubmit={submit} className="ops-entry-form ops-entry-owner-form" aria-busy={busy}>
            <div className="ops-entry-card-head">
              <div>
                <h2>{activeStep.title}</h2>
                <p>{activeStep.subtitle}</p>
              </div>
              <span className={'ops-entry-count' + (activeStat.valid ? ' is-complete' : '')}>
                {activeStat.answered} of {activeStat.total} {step === 3 ? 'required' : 'answered'}
              </span>
            </div>

            <div className="ops-entry-card-body">
              {step === 0 && (
                <fieldset className="ops-entry-group">
                  <legend className="sr-only">Account details</legend>
                  <div className="ops-entry-grid">
                    {groups[0].fields.map(spec => renderField(spec, 0))}
                  </div>
                </fieldset>
              )}

              {step === 1 && (
                <div className="ops-entry-sublist">
                  {OWNER_PEOPLE_SUBS.map(sub => (
                    <fieldset key={sub.title} className="ops-entry-sub">
                      <div className="ops-entry-sub-head">
                        <legend>{sub.title}</legend>
                        {sub.sameToggle && (
                          <label className="ops-entry-same">
                            <input
                              type="checkbox"
                              checked={sameAsContact}
                              disabled={busy}
                              onChange={e => toggleSame(e.target.checked)}
                            />
                            <span>Same as client contact</span>
                          </label>
                        )}
                      </div>
                      <div className="ops-entry-grid">
                        {sub.keys.map(k => {
                          const spec = fieldMap.get(k);
                          return spec ? renderField(spec, 1) : null;
                        })}
                      </div>
                    </fieldset>
                  ))}
                </div>
              )}

              {step === 2 && (
                <fieldset className="ops-entry-group">
                  <legend className="sr-only">Coverage and headcount</legend>
                  <div className="ops-entry-grid">
                    {groups[2].fields.map(spec => renderField(spec, 2))}
                  </div>
                </fieldset>
              )}

              {step === 3 && (
                <div className="ops-entry-sublist">
                  <div className="ops-entry-callout">
                    <Info size={16} aria-hidden="true" />
                    <span>Someone who can vouch for this client. Only Franchising staff see this; it never appears on the proposal.</span>
                  </div>

                  <fieldset className="ops-entry-group">
                    <legend className="sr-only">Character reference</legend>
                    <div className="ops-entry-grid">
                      {([
                        { key: 'referenceName', label: 'Reference name', type: 'text', max: 120, placeholder: 'Full name' },
                        { key: 'referencePhone', label: 'Reference mobile', type: 'tel', max: 40, placeholder: '0917 123 4567', hint: 'For example 0917 123 4567' },
                      ] as const).map(spec => {
                        const id = base + '-' + spec.key;
                        const message = shouldShowError(spec.key, 3);
                        const describedBy = [message && id + '-err', 'hint' in spec && id + '-hint'].filter(Boolean).join(' ') || undefined;
                        return (
                          <div key={spec.key} className={'ops-entry-field' + (message ? ' invalid' : '')}>
                            <div className="ops-entry-field-top">
                              <label htmlFor={id}>{spec.label}<span className="ops-entry-req" aria-hidden="true"> *</span><span className="sr-only"> (required)</span></label>
                            </div>
                            <input
                              id={id}
                              name={spec.key}
                              type={spec.type}
                              autoComplete="off"
                              placeholder={spec.placeholder}
                              maxLength={spec.max}
                              value={reference[spec.key]}
                              aria-required="true"
                              aria-invalid={!!message}
                              aria-describedby={describedBy}
                              disabled={busy}
                              onChange={e => setReference(prev => ({ ...prev, [spec.key]: e.target.value }))}
                              onBlur={() => markBlurred(spec.key)}
                            />
                            {'hint' in spec && <small id={id + '-hint'}>{spec.hint}</small>}
                            {message && <small id={id + '-err'} className="ops-entry-error" role="alert">{message}</small>}
                          </div>
                        );
                      })}
                    </div>
                  </fieldset>

                  <div className="ops-entry-sub">
                    <OwnerTemplatePicker
                      allowNone
                      templates={picker.templates}
                      error={picker.error ? 'The template list could not be loaded. You can still submit without a preference.' : ''}
                      onRetry={picker.retry}
                      value={preferred}
                      onChange={setPreferred}
                      disabled={busy}
                      legend="Preferred template (optional)"
                      hint="Franchising staff make the final choice and may change it."
                    />
                  </div>

                  {earlierIssues.length > 0 ? (
                    <div className="ops-entry-readiness warn" role="status">
                      <AlertCircle size={16} aria-hidden="true" />
                      <div className="ops-entry-readiness-body">
                        <b>Earlier steps still have blank or invalid fields</b>
                        <div className="ops-entry-jump-row">
                          {earlierIssues.map(issue => (
                            <button
                              key={issue.idx}
                              type="button"
                              className="ops-entry-jump"
                              onClick={() => {
                                setShownSteps(prev => ({ ...prev, [issue.idx]: true }));
                                goToStep(issue.idx, issue.firstKey);
                              }}
                            >
                              {issue.short}: {issue.count} {issue.count === 1 ? 'field' : 'fields'} →
                            </button>
                          ))}
                        </div>
                      </div>
                    </div>
                  ) : (
                    <div className="ops-entry-readiness ok">
                      <div className="ops-entry-review-head">
                        <b>Ready to submit</b>
                        {division && <span>Filed under {division}</span>}
                      </div>
                      <dl className="ops-entry-review-grid">
                        <div><dt>Account</dt><dd>{values.company || '—'} · {values.sector || '—'}</dd></div>
                        <div><dt>Branch</dt><dd>{values.branch || '—'}</dd></div>
                        <div><dt>Agent</dt><dd>{values.agentName || '—'}</dd></div>
                        <div><dt>Client contact</dt><dd>{values.contactName || '—'}</dd></div>
                        <div><dt>Plan / Payment</dt><dd>{values.requestedPlan || '—'} · {values.payment || '—'}</dd></div>
                        <div><dt>Template</dt><dd>{chosenTemplate ? `${chosenTemplate.family} · ${chosenTemplate.variant || chosenTemplate.name}` : 'No preference'}</dd></div>
                      </dl>
                    </div>
                  )}
                </div>
              )}

              {extra}
              {error && <p role="alert" className="ops-message amber">{error}</p>}
              {activeErrorCount > 0 && (
                <p role="status" className="ops-entry-summary">
                  {activeErrorCount} {activeErrorCount === 1 ? 'field needs' : 'fields need'} a look on this step before you can continue.
                </p>
              )}
            </div>

            <div className="ops-entry-card-foot">
              <span className="ops-entry-progress-text">
                Step {step + 1} of 4 · {totalAnswered} of {totalFields} fields answered
              </span>
              <div className="ops-actions">
                {step > 0 && (
                  <button type="button" className="ops-btn" disabled={busy} onClick={() => goToStep(step - 1)}>
                    <ArrowLeft size={15} aria-hidden="true" />Back
                  </button>
                )}
                {step < 3 ? (
                  <button type="button" className="ops-btn primary" disabled={busy} onClick={handleContinue}>
                    Continue to {OWNER_STEPS[step + 1].short}<ArrowRight size={15} aria-hidden="true" />
                  </button>
                ) : (
                  <button type="submit" className="ops-btn primary" disabled={busy}>
                    {busy
                      ? <><RefreshCw size={16} className="ops-spin" aria-hidden="true" />Submitting…</>
                      : <>{submitLabel || 'Submit inquiry'}<ArrowRight size={15} aria-hidden="true" /></>}
                  </button>
                )}
              </div>
            </div>
          </form>
        </div>
      </div>
    );
  }

  // ==================== STAFF VARIANT (COMPACT SINGLE-VIEW + UPLOAD TABS) ====================
  const tabs: ['upload' | 'fill', string][] = [['upload', 'Upload form'], ['fill', 'Fill in details']];
  const move = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const next = event.key === 'Home' ? 'upload' : event.key === 'End' ? 'fill' : tab === 'upload' ? 'fill' : 'upload';
    setTab(next); document.getElementById(base + '-tab-' + next)?.focus();
  };

  return <div className="ops-entry">
    {upload && <div className="ops-entry-tabs" role="tablist" aria-label="How to add the inquiry">{tabs.map(([id, label]) => <button key={id} id={base + '-tab-' + id} role="tab" type="button" aria-selected={tab === id} aria-controls={base + '-panel-' + id} tabIndex={tab === id ? 0 : -1} className={tab === id ? 'is-active' : ''} onClick={() => setTab(id)} onKeyDown={move}>{label}</button>)}</div>}
    {upload && <div id={base + '-panel-upload'} role="tabpanel" aria-labelledby={base + '-tab-upload'} hidden={tab !== 'upload'}>{upload}</div>}
    <div id={base + '-panel-fill'} {...(upload ? { role: 'tabpanel', 'aria-labelledby': base + '-tab-fill' } : {})} hidden={!!upload && tab !== 'fill'}>
      <form ref={form} noValidate onSubmit={submit} className="ops-entry-form" aria-busy={busy}>
        <p className="ops-entry-note">Type the details from the agent’s request. <span aria-hidden="true">*</span><span className="sr-only">Fields marked required</span> Only the fields marked with an asterisk are needed now; the review step flags anything else that is missing.</p>
        {groups.map((group, idx) => (
          <fieldset key={group.title} className="ops-entry-group">
            <legend>{group.title}</legend>
            <div className="ops-entry-grid">{group.fields.map(spec => renderField(spec, idx))}</div>
          </fieldset>
        ))}
        {extra}
        {error && <p role="alert" className="ops-message amber">{error}</p>}
        {shown && Object.keys(errors).length > 0 && <p role="status" className="ops-entry-summary">{Object.keys(errors).length} {Object.keys(errors).length === 1 ? 'field needs' : 'fields need'} a look before you can continue.</p>}
        <div className="ops-actions">{onCancel && <button type="button" className="ops-btn" onClick={onCancel} disabled={busy}>Cancel</button>}<button className="ops-btn primary" disabled={busy}>{busy ? <><RefreshCw size={16} className="ops-spin" aria-hidden="true" />Submitting…</> : <>{submitLabel || 'Create inquiry'}<ArrowRight size={15} aria-hidden="true" /></>}</button></div>
      </form>
    </div>
  </div>;
}
