// What an approver is shown before a proposal goes out, for the checks that both the server (submit) and the browser (the Head / Supervisor
// "release without a second approval" confirmation, PO 2026-12-12) can compute. Client-safe: no Node modules.
import { proposalChecks } from './proposal-fields';
import { LABELS } from './types';
import type { CatalogTemplate, FormFields, GeneratedPackage } from './types';

/** Shown to the approver when the PDF has no readable text (a scan): the AI check cannot read it. */
export const NO_TEXT_WARNING = 'AI check did not run: no readable text';
/** Shown to the approver when the inquiry details were edited after the PDF was attached: the PDF itself does not follow them. */
export const ATTACHED_FIELDS_CHANGED = 'Details changed after the PDF was attached: check the PDF matches them';
export const ATTACHED_REVIEW = 'Attached proposal — review the attached PDF itself; template checks do not apply to it';
/** Whether the inquiry details differ from those recorded when the PDF was attached (a blank and a missing value are the same). */
export function attachedFieldsChanged(current: Record<string, unknown>, attachedWith: Record<string, unknown>) {
  return [...new Set([...Object.keys(current), ...Object.keys(attachedWith)])].some(key => JSON.stringify(current[key] ?? '') !== JSON.stringify(attachedWith[key] ?? ''));
}
/** The release-time notes for a prepared package: attached-PDF notes, the template's own warnings and every detail changed from the submitted form. */
export function releaseChecks({ fields, sourceFields, template, generated }: { fields: FormFields; sourceFields: FormFields; template?: CatalogTemplate; generated?: GeneratedPackage }): string[] {
  const attached = generated?.attached;
  return [
    ...(attached ? [ATTACHED_REVIEW, ...(attached.text === 'none' ? [NO_TEXT_WARNING] : []), ...(attachedFieldsChanged(fields, generated!.fields) ? [ATTACHED_FIELDS_CHANGED] : [])] : (template?.warnings || [])),
    ...proposalChecks(fields, sourceFields, template).filter(check => check.kind === 'changed').map(check => 'Verify ' + (LABELS[check.field] || check.field) + ': ' + (check.original || '(blank)') + ' → ' + (check.current || '(blank)')),
  ];
}
