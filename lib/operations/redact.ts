// Free text from browsers and servers (error messages, stack lines, page names) before the IT Admin sees it. Shared by the IT
// console views (it-console.ts) and the problem-report list (problem-reports.ts), so both hide the same things.
export const maskEmail = (text: string, max = 300) => String(text || '').replace(/\S+@\S+/g, '[email]').slice(0, max);
/** First line only, quoted parts and long digit runs removed (they can hold names, phone numbers or form values), email
 * addresses masked, 160 characters at most. */
export const redact = (text: unknown, max = 160) => maskEmail(String(text ?? '').split(/\r?\n/)[0]
  .replace(/"[^"]*"/g, '"…"').replace(/'[^']*'/g, "'…'").replace(/`[^`]*`/g, '`…`').replace(/\d{6,}/g, '#'), 10000).slice(0, Math.min(max, 160));
/** A stack trace line by line, so every frame (and the repeated message on its first line) is treated the same way. */
export const redactStack = (stack: unknown) => String(stack ?? '').split(/\r?\n/).map(line => redact(line)).join('\n');
/** A page name as the IT Admin may see and copy it: nothing after "?" or "#" (they can carry search text or record ids), then
 * redacted like a message. Shared by the console views and the console's "Copy details for the developer". */
export const cleanPage = (page: unknown, max = 80) => redact(String(page ?? '').split(/[?#]/)[0].trim(), max);
