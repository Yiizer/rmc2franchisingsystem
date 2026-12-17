// Static AST scan (PO 2026-12-10/11, portal-round Task 8): with proposal email OFF (the default),
// no user-facing string literal or JSX text in app/** or lib/operations/** may describe emailing
// or replying to the agent for proposals, declines, or details requests.
//
// This scan is static (not env-aware): it always checks the default OFF path by skipping branches
// guarded by emailOn / proposalEmailOn() / mail?.proposalEmail and explicit allowlisted entries.
// Run: node scripts/test-no-email-wording.mjs
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

const AVOIDED = /\b(email|emailed|emails|emailing|reply|replies|replied|replying|inbox|mailbox)\b|sent to (?:the )?agent|\b(?:missing details|details request)\s+(?:from|to)\s+the\s+agent\b/i;

/** Only password-reset, IT console / IT mail settings, and inbound-import files may be excluded whole-file. */
export const EXCLUDED_FILES = [
  { file: 'app/operations-password-reset.tsx', reason: 'Password reset UI (the only remaining outbound email flow)' },
  { file: 'lib/operations/password-reset.ts', reason: 'Password reset email sender and audit text (the only remaining outbound email flow)' },
  { file: 'app/it-console-app.tsx', reason: 'IT console monitors mail settings for password resets' },
  { file: 'app/it-console-format.ts', reason: 'IT console labels for mail settings and delivery health' },
  { file: 'app/it-console-overview.tsx', reason: 'IT console overview of mail settings and delivery health' },
  { file: 'app/it-console-problems.tsx', reason: 'IT console problem categories for mail service health' },
  { file: 'app/it-console-screens.tsx', reason: 'IT console mail settings and email delivery log screen' },
  { file: 'app/it-console-search.tsx', reason: 'IT console search placeholder includes mail logs' },
  { file: 'app/it-console-shell.tsx', reason: 'IT console shell badges for mail settings' },
  { file: 'lib/operations/it-console.ts', reason: 'IT console backend queries mail and inbox health logs' },
  { file: 'lib/operations/mail-config.ts', reason: 'IT SMTP configuration parser (still needed for password reset)' },
  { file: 'lib/operations/mail-transport.ts', reason: 'IT SMTP transport error copy (still needed for password reset)' },
  { file: 'lib/operations/monitoring.ts', reason: 'IT Admin service health check reports mail service status' },
  { file: 'app/operations-requests.tsx', reason: 'Inbound email import screen (hidden by default behind RMC2_INBOX_IMPORT)' },
  { file: 'lib/operations/inbound.ts', reason: 'Inbound email import service (off by default behind RMC2_INBOX_IMPORT)' },
];

/** Explicit per-phrase allowlist for non-outbound contexts, PO-approved negative reassurances, and unreachable email-only helpers. */
export const ALLOWLIST = [
  // Account email addresses (login, account settings, team management)
  { file: 'app/operations-accounts.tsx', phrase: 'Search name, email or username', reason: 'Account search placeholder in Users & Roles (account email address)' },
  { file: 'app/operations-administration.tsx', phrase: 'Email', reason: 'Staff account email address field in CreateAccount' },
  { file: 'app/operations-app.tsx', phrase: 'Username or email', reason: 'Login identifier field (account email address)' },
  { file: 'app/operations-owner-team.tsx', phrase: 'Email', reason: 'SOA account email address field in Division Head team management' },
  { file: 'app/operations-owner-team.tsx', phrase: 'Search name, email or branch', reason: 'SOA search placeholder in Division Head My team (account email address)' },
  { file: 'app/operations-owner-team.tsx', phrase: 'Try a different name, email, or branch.', reason: 'Empty search hint in Division Head My team (account email address)' },
  { file: 'app/operations-settings.tsx', phrase: '3 to 50 characters. You can also sign in with your email.', reason: 'Account settings sign-in email help text' },
  { file: 'app/operations-settings.tsx', phrase: 'Name, role and email are managed by your administrator.', reason: 'Account settings profile email notice' },
  { file: 'lib/operations/accounts.ts', phrase: 'That username or email is already in use.', reason: 'Account creation/update uniqueness check for account email' },
  { file: 'lib/operations/division-team.ts', phrase: 'Choose a different username or email.', reason: 'SOA account creation uniqueness check for account email' },

  // Contact email address fields on the franchise inquiry form (data fields, not outbound email delivery)
  { file: 'app/operations-inquiry-entry.tsx', phrase: 'Agent email', reason: 'Contact email address field on the franchise form' },
  { file: 'app/operations-inquiry-entry.tsx', phrase: 'Client email', reason: 'Client contact email address field on the franchise form' },
  { file: 'app/operations-inquiry-entry.tsx', phrase: 'Enter a full email address.', reason: 'Client/agent contact email address format validation' },
  { file: 'app/operations-inquiry-list.tsx', phrase: 'Agent email', reason: 'Contact email address row in InquiryPreview facts list' },
  { file: 'app/operations-submission-status.tsx', phrase: 'Agent email', reason: 'Contact email address row in SubmissionStatus metadata' },
  { file: 'app/operations-app.tsx', phrase: 'Agent email', reason: 'Contact email address field on the staff form upload modal' },
  { file: 'lib/operations/owner-details.ts', phrase: 'Enter a valid client contact email.', reason: 'Client contact email address validation on owner details answer' },
  { file: 'lib/operations/types.ts', phrase: 'Agent email', reason: 'Contact email address field label in FORM_GROUPS' },
  { file: 'lib/operations/types.ts', phrase: 'Client contact email', reason: 'Client contact email address field label in FORM_GROUPS' },
  { file: 'lib/operations/types.ts', phrase: 'Valid agent email', reason: 'Contact email address format check in documentIssues' },
  { file: 'lib/operations/service.ts', phrase: 'agent email', reason: 'Contact email address validation label in saveDraft' },
  { file: 'lib/operations/service.ts', phrase: 'Client email', reason: 'Client contact email address field label in owner Submit inquiry validation' },
  { file: 'lib/operations/service.ts', phrase: 'Enter a valid agent email address.', reason: 'Contact email address validation in intake and intakeFields' },

  // Owner progress-report reference hint (refers to the owner's own correspondence with their client)
  { file: 'app/operations-owner-client.tsx', phrase: 'An email subject, meeting title or other reference we can look up.', reason: 'Owner progress-report reference hint about their own client correspondence' },

  // PO-approved negative reassurances ("no email is sent" / "switched off")
  { file: 'lib/operations/delivery-mode.ts', phrase: 'Decline emails are switched off. The owner is told in the app.', reason: 'PO-approved Task 7 refusal message stating decline emails are off' },
  { file: 'lib/operations/service.ts', phrase: 'Proposal email is off. The Head releases this proposal in the owner portal.', reason: 'API refusal when retry/confirm is called while proposal email is off' },
  { file: 'app/operations-related-decision.tsx', phrase: 'No email is sent.', reason: 'Explicitly reassures staff that no email is sent on related-org decline' },
  { file: 'app/operations-related-decision.tsx', phrase: 'The existing agent’s Division Head or SOA is told in the app if one is linked. No email is sent.', reason: 'Explicitly reassures staff that no email is sent on related-org transfer' },
  { file: 'app/operations-related-decision.tsx', phrase: 'is told in the app. No email is sent.', reason: 'Explicitly reassures staff that no email is sent on related-org transfer' },
  { file: 'app/operations-request-details.tsx', phrase: 'Tick what you need. They see a form in My Clients with only these items. No email is sent.', reason: 'Explicitly reassures staff that details requests happen in the app with no email' },
  { file: 'app/operations-submission-status.tsx', phrase: 'The owner was notified in the app. No email was sent.', reason: 'Explicitly reassures staff that portal release sent no email' },
  { file: 'app/operations-workspace.tsx', phrase: 'Released in the owner portal · no email was sent', reason: 'Explicitly reassures staff that portal release sent no email' },
  { file: 'app/operations-workspace.tsx', phrase: 'Ask the Division Head or SOA to complete or confirm the form. They answer in the app, no email.', reason: 'Explicitly reassures staff that details requests happen in the app with no email' },

  // IT Integrations panel (password reset mail settings only when proposalEmail is off)
  { file: 'app/operations-integrations.tsx', phrase: 'Email:', reason: 'IT Integrations panel showing SMTP mail status (still needed for password reset)' },
  { file: 'app/operations-integrations.tsx', phrase: 'Live email', reason: 'IT console mail connection mode label (still needed for password reset)' },
  { file: 'app/operations-integrations.tsx', phrase: 'Test email', reason: 'IT console mail connection mode label (still needed for password reset)' },
  { file: 'app/operations-integrations.tsx', phrase: 'Live email is active for password resets. Proposals are released in the portal.', reason: 'IT Integrations panel clarifying email is for password resets only' },
  { file: 'app/operations-integrations.tsx', phrase: 'Test email is active for password resets. Proposals are released in the portal.', reason: 'IT Integrations panel clarifying test email is for password resets only' },
  { file: 'app/operations-integrations.tsx', phrase: 'Test mode: password reset emails go to', reason: 'IT Integrations panel explaining password reset test redirect' },
  { file: 'app/operations-integrations.tsx', phrase: 'the test inbox', reason: 'IT Integrations panel explaining password reset test redirect target' },
  { file: 'app/operations-integrations.tsx', phrase: 'Email is used for password resets only. Approved proposals are released in the Division Head or SOA portal.', reason: 'IT Integrations panel clarifying email is for password resets only' },

  // Historical records delivered via email before the portal switch, and email-only modals/helpers unreachable when emailOn is false
  { file: 'app/operations-workspace.tsx', phrase: 'Manually confirmed · no email file to download', reason: 'Only renders for historical emailed deliveries (delivery.mode !== in-app) with manual confirmation' },
  { file: 'app/operations-workspace.tsx', phrase: 'Download email', reason: 'Only renders for historical emailed deliveries (delivery.mode !== in-app) with a saved .eml file' },
  { file: 'app/operations-workspace.tsx', phrase: 'Download dry-run email', reason: 'Only renders when record has a dry-run mail entry (never created when emailOn is off)' },
  { file: 'app/operations-workspace.tsx', phrase: 'Edit email', reason: 'Inside email preview tab, which is only reachable via the emailOn-gated tab button' },
  { file: 'app/operations-workspace.tsx', phrase: 'Edit agent email', reason: 'Modal only opened from the emailOn-gated Edit email button' },
  { file: 'app/operations-workspace.tsx', phrase: 'Email recipient', reason: 'Modal only opened from the emailOn-gated Edit email button' },
  { file: 'app/operations-workspace.tsx', phrase: 'No reply address on this inquiry', reason: 'Modal only opened from the emailOn-gated Edit email button' },
  { file: 'app/operations-workspace.tsx', phrase: 'The reply always goes to the original sender.', reason: 'Modal only opened from the emailOn-gated Edit email button' },
  { file: 'app/operations-workspace.tsx', phrase: 'Email message', reason: 'Modal only opened from the emailOn-gated Edit email button' },
  { file: 'app/operations-workspace.tsx', phrase: 'Email subject', reason: 'Modal only opened from the emailOn-gated Edit email button' },
  { file: 'app/operations-workspace.tsx', phrase: 'Save email', reason: 'Modal only opened from the emailOn-gated Edit email button' },
  { file: 'app/operations-workspace.tsx', phrase: 'Confirm the email was sent', reason: 'Modal only opened when uncertain (emailOn && record.mailUncertain) is true' },
  { file: 'app/operations-workspace.tsx', phrase: 'Only confirm after you have seen this email in the sending account’s Sent folder. The record will say it was manually confirmed and not verified by Gmail.', reason: 'Modal only opened when uncertain (emailOn && record.mailUncertain) is true' },
  { file: 'app/operations-workspace.tsx', phrase: 'Mark the email as not received', reason: 'Modal only opened when uncertain (emailOn && record.mailUncertain) is true' },
  { file: 'app/operations-workspace.tsx', phrase: 'Use this only after checking the sending account’s Sent folder and finding no copy. Marking it not received lets the approved reply be retried, which may send a duplicate email if it did go out.', reason: 'Modal only opened when uncertain (emailOn && record.mailUncertain) is true' },
  { file: 'app/operations-workspace.tsx', phrase: 'Marked as not received. You can now retry the approved reply.', reason: 'Toast inside notReceivedOpen modal, only reachable when uncertain (emailOn) is true' },
  { file: 'app/operations-submission-status.tsx', phrase: 'Reply sent to the test inbox', reason: 'Only renders for historical emailed deliveries (deliveryMode !== in-app)' },
  { file: 'app/operations-submission-status.tsx', phrase: 'Reply sent', reason: 'Only renders for historical emailed deliveries (deliveryMode !== in-app)' },
  { file: 'app/operations-submission-status.tsx', phrase: '. Reply sent to the test inbox (redirected from', reason: 'Only renders for historical emailed deliveries (deliveryMode !== in-app)' },
  { file: 'app/operations-submission-status.tsx', phrase: '). Use Download email in the action bar below.', reason: 'Only renders for historical emailed deliveries (deliveryMode !== in-app)' },
  { file: 'app/operations-submission-status.tsx', phrase: '. Reply sent. Use Download email in the action bar below.', reason: 'Only renders for historical emailed deliveries (deliveryMode !== in-app)' },
  { file: 'app/operations-submission-status.tsx', phrase: '. Saved to the local test mailbox. Use Download email in the action bar below.', reason: 'Only renders for historical emailed deliveries (deliveryMode !== in-app)' },
  { file: 'app/operations-submission-status.tsx', phrase: 'In test mode the agent is not emailed. Download a copy of the reply with its approved PDF.', reason: 'Only renders for historical emailed deliveries (deliveryMode !== in-app)' },
  { file: 'app/operations-submission-status.tsx', phrase: 'The agent has the approved PDF. Download a copy of the reply if needed.', reason: 'Only renders for historical emailed deliveries (deliveryMode !== in-app)' },
  { file: 'app/operations-submission-status.tsx', phrase: 'Gmail is not connected. Download the reply with its approved PDF.', reason: 'Only renders for historical emailed deliveries (deliveryMode !== in-app)' },

  // API route strings for historical .eml file downloads and inbound-import feature (behind RMC2_INBOX_IMPORT)
  { file: 'app/api/operations/[[...path]]/route.ts', phrase: 'New email on Requests', reason: 'Inbound email import push hook (off behind RMC2_INBOX_IMPORT)' },
  { file: 'app/api/operations/[[...path]]/route.ts', phrase: 'Your role cannot review incoming email.', reason: 'Inbound email import route permission error (off behind RMC2_INBOX_IMPORT)' },
  { file: 'lib/operations/push.ts', phrase: 'New inquiries and emails', reason: 'Push notification label only shown when inbound email import (RMC2_INBOX_IMPORT=on) is enabled' },
  { file: 'app/api/operations/[[...path]]/route.ts', phrase: 'No email file for this dry run.', reason: '404 on historical/dry-run .eml download endpoint' },
  { file: 'app/api/operations/[[...path]]/route.ts', phrase: 'No delivered email exists for this version.', reason: '404 on historical .eml download endpoint' },
  { file: 'app/api/operations/[[...path]]/route.ts', phrase: 'No email file for this delivery.', reason: '404 on historical .eml download endpoint' },

  // Server email-only delivery helpers (only invoked when proposalEmailOn() is true, or for legacy stuck outbox rows)
  { file: 'lib/operations/email-templates.ts', phrase: 'Dear {agentName}, Thank you for your inquiry for {company}. To prepare the proposal we still need a few details. Please reply to this email with the missing information. Best regards, {myName} Franchising Operations RMC2 — Rose Managed Care', reason: 'Legacy details email template default (not shown in UI; kept for API compatibility)' },
  { file: 'lib/operations/reply-recipient.ts', phrase: 'No reply address on this inquiry.', reason: 'Only called by outbound email paths (deliver / decline email) when proposalEmailOn() is true' },
  { file: 'lib/operations/service.ts', phrase: 'Enter one valid recipient email address', reason: 'mailSchema only parsed when proposalEmailOn() is true' },
  { file: 'lib/operations/service.ts', phrase: 'Email subject must be one line', reason: 'mailSchema only parsed when proposalEmailOn() is true' },
  { file: 'lib/operations/service.ts', phrase: 'Email', reason: 'Audit field prefix ("Email " + key) only recorded when emailOverrides is non-empty (emailOn path)' },
  { file: 'lib/operations/service.ts', phrase: 'Edited email', reason: 'Submission warning only added when emailOverrides is non-empty (emailOn path)' },
  { file: 'lib/operations/service.ts', phrase: 'Dry run — email built and checked, not sent', reason: 'deliveryText only called from deliver() / decline email when proposalEmailOn() is true' },
  { file: 'lib/operations/service.ts', phrase: 'delivered to the local test mailbox', reason: 'deliveryText only called when proposalEmailOn() is true' },
  { file: 'lib/operations/service.ts', phrase: 'Approved reply sent — local test', reason: 'deliveryText only called when proposalEmailOn() is true' },
  { file: 'lib/operations/service.ts', phrase: 'sent by email to the agent', reason: 'deliveryText only called when proposalEmailOn() is true' },
  { file: 'lib/operations/service.ts', phrase: 'Approved reply sent', reason: 'deliveryText only called when proposalEmailOn() is true' },
  { file: 'lib/operations/service.ts', phrase: 'Sent to the agent.', reason: 'deliveryText only called when proposalEmailOn() is true' },
  { file: 'lib/operations/service.ts', phrase: 'sent by email to the TEST inbox (', reason: 'deliveryText only called when proposalEmailOn() is true' },
  { file: 'lib/operations/service.ts', phrase: 'Approved reply sent — test inbox', reason: 'deliveryText only called when proposalEmailOn() is true' },
  { file: 'lib/operations/service.ts', phrase: 'Approved email delivery was interrupted — outcome unknown. The Head must confirm it after checking the mailbox.', reason: 'recoverStuckMail only runs on outbox rows created when proposalEmailOn() is true' },
  { file: 'lib/operations/service.ts', phrase: 'The outcome of this email is unknown. Check the mailbox, then ask the Head to confirm it. It is not retried automatically to avoid a duplicate.', reason: 'claimOutbox only called from deliver() when proposalEmailOn() is true' },
  { file: 'lib/operations/service.ts', phrase: 'This approved reply was already sent.', reason: 'claimOutbox only called from deliver() when proposalEmailOn() is true' },
  { file: 'lib/operations/service.ts', phrase: 'This approved reply is already being delivered.', reason: 'claimOutbox only called from deliver() when proposalEmailOn() is true' },
  { file: 'lib/operations/service.ts', phrase: 'Approved email outcome is unknown:', reason: 'recordFailure only called from deliver() when proposalEmailOn() is true' },
  { file: 'lib/operations/service.ts', phrase: 'Not retried automatically; the Head must confirm after checking the mailbox.', reason: 'recordFailure only called from deliver() when proposalEmailOn() is true' },
  { file: 'lib/operations/service.ts', phrase: 'Approved email could not be delivered:', reason: 'recordFailure only called from deliver() when proposalEmailOn() is true' },
  { file: 'lib/operations/service.ts', phrase: 'Approved email outcome unknown', reason: 'recordFailure only called from deliver() when proposalEmailOn() is true' },
  { file: 'lib/operations/service.ts', phrase: 'Approved email needs attention', reason: 'recordFailure only called from deliver() when proposalEmailOn() is true' },
  { file: 'lib/operations/service.ts', phrase: 'Approved email package not found.', reason: 'deliver() only called when proposalEmailOn() is true' },
  { file: 'lib/operations/service.ts', phrase: 'The email was sent but the result could not be saved. Check the mailbox, then ask the Head to confirm it.', reason: 'deliver() only called when proposalEmailOn() is true' },
  { file: 'lib/operations/service.ts', phrase: 'Only an approved reply with an unknown outcome can be confirmed.', reason: 'uncertainRow() only called from confirmSent/confirmNotSent after needProposalEmail()' },
  { file: 'lib/operations/registration-actions.ts', phrase: '— decline email:', reason: 'applyDecline email param only passed from the proposalEmailOn()-guarded decline email path' },
];

const excludedSet = new Set(EXCLUDED_FILES.map(e => e.file));
const allowSet = new Set(ALLOWLIST.map(e => `${e.file}::${e.phrase}`));

const IGNORED_JSX_ATTRS = new Set(['className', 'type', 'autoComplete', 'name', 'id', 'htmlFor', 'href', 'src', 'key', 'role']);
const STORED_STATUS_ENUM = 'Approved — email failed';
const SWITCH_EXPR = /\b(emailOn|proposalEmailOn\s*\(\s*\)|mail\??\.proposalEmail|showEmail)(?!\w)/;
const NEGATED_SWITCH_EXPR = /!\s*(emailOn|proposalEmailOn\s*\(\s*\)|mail\??\.proposalEmail|showEmail)(?!\w)/;

function walkFiles(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkFiles(full));
    else if (/\.(ts|tsx)$/.test(entry.name)) out.push(full.split(path.sep).join('/'));
  }
  return out;
}

function isTechnicalToken(node, text) {
  const p = node.parent;
  if (!p) return false;
  if (ts.isImportDeclaration(p) || ts.isExportDeclaration(p) || ts.isLiteralTypeNode(p)) return true;
  if (ts.isCaseClause(p) && p.expression === node) return true;
  if (ts.isPropertyAssignment(p) && p.name === node) return true;
  if (ts.isJsxAttribute(p) && IGNORED_JSX_ATTRS.has(p.name.text)) return true;
  if (ts.isJsxExpression(p) && p.parent && ts.isJsxAttribute(p.parent) && IGNORED_JSX_ATTRS.has(p.parent.name.text)) return true;
  if (text === STORED_STATUS_ENUM) return true;
  // SQL strings & route-word registries & internal redaction/log markers
  if (/^\s*(SELECT\s|INSERT\s+(?:INTO|OR)\s|UPDATE\s+\w+\s+SET\s|DELETE\s+FROM\s|CREATE\s+(?:TABLE|INDEX)\s|PRAGMA\s)/.test(text)) return true;
  if (/^\[email\]$|^unreadable reply key=|^details directory dismiss\b/.test(text)) return true;
  // Single lowercase/kebab/colon/slash identifier tokens in non-JSX code (route segments, API keys, enum tags, input types)
  if (!ts.isJsxText(node) && /^[a-z0-9_/:.-]+$/.test(text)) return true;
  return false;
}

function exprText(node, sf) {
  return node.getText(sf);
}

/** True when `node` sits inside a branch gated on emailOn / proposalEmailOn() / mail?.proposalEmail / showEmail. */
function isGuardedByEmailSwitch(node, sf) {
  let cur = node;
  while (cur && cur.parent) {
    const p = cur.parent;
    if (ts.isConditionalExpression(p)) {
      const cond = exprText(p.condition, sf);
      if (p.whenTrue === cur && SWITCH_EXPR.test(cond) && !NEGATED_SWITCH_EXPR.test(cond)) return true;
      if (p.whenFalse === cur && NEGATED_SWITCH_EXPR.test(cond)) return true;
    }
    if (ts.isBinaryExpression(p) && p.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken && p.right === cur) {
      const left = exprText(p.left, sf);
      if (SWITCH_EXPR.test(left) && !NEGATED_SWITCH_EXPR.test(left)) return true;
    }
    if (ts.isIfStatement(p)) {
      const cond = exprText(p.expression, sf);
      if (p.thenStatement === cur && SWITCH_EXPR.test(cond) && !NEGATED_SWITCH_EXPR.test(cond)) return true;
      if (p.elseStatement === cur && NEGATED_SWITCH_EXPR.test(cond)) return true;
    }
    // Early-throw / early-return guard earlier in the same block (e.g. `needProposalEmail();` or `if (... && !proposalEmailOn()) throw ...`)
    if (ts.isBlock(p)) {
      const idx = p.statements.indexOf(cur);
      if (idx > 0) {
        for (let i = 0; i < idx; i++) {
          const stmt = exprText(p.statements[i], sf);
          if (/\bneedProposalEmail\s*\(\s*\)/.test(stmt)) return true;
          if (/^if\s*\([^)]*!\s*proposalEmailOn\s*\(\s*\)[^)]*\)\s*(throw|return)\b/.test(stmt.trim())) return true;
        }
      }
    }
    cur = p;
  }
  return false;
}

function scan() {
  const files = [...walkFiles('app'), ...walkFiles('lib/operations')].sort();
  const hits = [];
  for (const file of files) {
    if (excludedSet.has(file)) continue;
    const src = readFileSync(file, 'utf8');
    const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    const visit = node => {
      if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node) || ts.isJsxText(node)) {
        const text = node.text.replace(/\s+/g, ' ').trim();
        if (text && AVOIDED.test(text) && !isTechnicalToken(node, text) && !isGuardedByEmailSwitch(node, sf)) {
          if (!allowSet.has(`${file}::${text}`)) {
            const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
            hits.push({ file, line: line + 1, phrase: text });
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  return hits;
}

const hits = scan();
if (hits.length) {
  for (const h of hits) console.log(`${h.file}:${h.line} ${h.phrase}`);
  console.error(`\nFAIL ${hits.length} unguarded email/reply/inbox string${hits.length === 1 ? '' : 's'} found.`);
  process.exit(1);
}
console.log(`PASS no unguarded email/reply/inbox wording found (${EXCLUDED_FILES.length} excluded files, ${ALLOWLIST.length} allowlisted phrases).`);
