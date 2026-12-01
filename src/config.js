// Settings come from .env (see .env.example). Defaults run a safe rehearsal with no real email.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

for (const f of ['.env', '.env.local']) {
  const p = path.join(ROOT, f);
  if (!fs.existsSync(p)) continue;
  for (const line of fs.readFileSync(p, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}

const env = process.env;
export const config = {
  port: Number(env.PORT || 3060),
  dataDir: path.resolve(ROOT, env.DATA_DIR || 'data'),
  geminiKey: env.GEMINI_API_KEY || '',
  geminiModel: env.GEMINI_MODEL || '',
  // MAIL_MODE: "rehearsal" (built-in mailbox), "resend" (Resend API send + receiving inbox) or "gmail" (SMTP + IMAP)
  mailMode: (env.MAIL_MODE || 'rehearsal').toLowerCase(),
  gmailUser: env.GMAIL_USER || '',
  gmailAppPassword: env.GMAIL_APP_PASSWORD || '',
  resendKey: env.RESEND_API_KEY || '',
  resendFrom: env.RESEND_FROM || '',
  // The Resend receiving address (Dashboard → Emails → Receiving → ⋯ → Receiving address), e.g. rsvp@abc123.resend.app
  resendReplyTo: env.RESEND_REPLY_TO || '',
  fromName: env.FROM_NAME || 'Basil & Brass RSVPs',
  // Optional safety net in gmail mode: send every email to this one inbox instead of the real guest.
  testRecipient: env.TEST_RECIPIENT_EMAIL || '',
  tickMs: Number(env.TICK_MS || 2000),
  imapPollMs: Number(env.IMAP_POLL_MS || 30000),
};
