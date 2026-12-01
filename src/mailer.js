// Mail transports. Rehearsal keeps every email inside the app; Resend and Gmail send and read for real.
import nodemailer from 'nodemailer';
import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';
import { config } from './config.js';
import { kvGet, kvSet } from './store.js';

const OWN_ID = '@basilbrass.headcount';

let smtp = null;
function smtpClient() {
  if (!smtp) smtp = nodemailer.createTransport({ service: 'gmail', auth: { user: config.gmailUser, pass: config.gmailAppPassword } });
  return smtp;
}

export function mailReady() {
  if (config.mailMode === 'resend') {
    const from = config.resendFrom || `${config.fromName} <onboarding@resend.dev>`;
    const testSender = !config.resendFrom;
    let why = null;
    if (!config.resendKey) why = 'RESEND_API_KEY must be set in .env';
    else if (testSender && !config.testRecipient) why = 'With the onboarding@resend.dev test sender, Resend only delivers to your own account email. Set TEST_RECIPIENT_EMAIL to it (or verify a domain and set RESEND_FROM)';
    return { ok: !why, mode: 'resend', from, replyTo: config.resendReplyTo || null, canReceive: Boolean(config.resendReplyTo), testRecipient: config.testRecipient || null, why };
  }
  if (config.mailMode !== 'gmail') return { ok: true, mode: 'rehearsal', from: 'rsvp@basilandbrass.rehearsal', canReceive: true };
  const ok = Boolean(config.gmailUser && config.gmailAppPassword);
  return { ok, mode: 'gmail', from: config.gmailUser, canReceive: ok, testRecipient: config.testRecipient || null, why: ok ? null : 'GMAIL_USER and GMAIL_APP_PASSWORD must be set in .env' };
}

const ownId = (key) => `<${key.replace(/[^a-z0-9.-]/gi, '-')}${OWN_ID}>`;

export async function deliver(msg, mode = config.mailMode) {
  if (mode === 'rehearsal' || config.mailMode === 'rehearsal' || !['resend', 'gmail'].includes(config.mailMode)) return { transport: 'rehearsal', messageId: `<${msg.key}@rehearsal.basilbrass>` };
  const to = config.testRecipient || msg.to;
  const subject = config.testRecipient && to !== msg.to ? `${msg.subject} [test: for ${msg.to}]` : msg.subject;
  const messageId = ownId(msg.key);

  if (config.mailMode === 'resend') {
    const headers = { 'Message-ID': messageId };
    if (msg.inReplyTo) { headers['In-Reply-To'] = msg.inReplyTo; headers.References = msg.inReplyTo; }
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { authorization: `Bearer ${config.resendKey}`, 'content-type': 'application/json', 'idempotency-key': msg.key.slice(0, 256) },
      body: JSON.stringify({
        from: config.resendFrom || `${config.fromName} <onboarding@resend.dev>`,
        to: [to], subject, text: msg.body,
        ...(config.resendReplyTo ? { reply_to: config.resendReplyTo } : {}),
        headers,
      }),
    });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`Resend ${res.status}: ${j.message || j.name || 'send failed'}`);
    return { transport: 'resend', messageId, resendId: j.id, to };
  }

  const info = await smtpClient().sendMail({
    from: { name: config.fromName, address: config.gmailUser }, to, subject, text: msg.body,
    inReplyTo: msg.inReplyTo || undefined, references: msg.inReplyTo || undefined, messageId,
  });
  return { transport: 'gmail', messageId: info.messageId, to };
}

// ---------- inbound ----------
// IDs of received emails already handled, kept in the store so a restart (or another Vercel instance) skips them.
async function seenSet() { return new Set(await kvGet('resendSeen', [])); }
async function saveSeen(s) { await kvSet('resendSeen', [...s].slice(-5000)); }

const htmlToText = (h) => String(h || '').replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|blockquote|li|tr)>/gi, '\n').replace(/<blockquote[\s\S]*$/i, '').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"');
const addr = (s) => (String(s || '').match(/<([^>]+)>/)?.[1] || String(s || '')).trim().toLowerCase();

async function resendApi(p) {
  const res = await fetch(`https://api.resend.com${p}`, { headers: { authorization: `Bearer ${config.resendKey}` } });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Resend ${res.status}: ${j.message || j.name || 'request failed'}`);
  return j;
}

export async function listResendReceived(limit = 100) { return resendApi(`/emails/receiving?limit=${limit}`); }

async function fetchResendReplies(tags, sinceDate) {
  const list = await listResendReceived(100);
  const out = [];
  const s = await seenSet();
  for (const item of list.data || []) {
    if (s.has(item.id)) continue;
    if (new Date(item.created_at) < sinceDate) { s.add(item.id); continue; }
    if (!tags.some((t) => (item.subject || '').includes(`[${t}]`))) { s.add(item.id); continue; }
    if ((item.message_id || '').includes(OWN_ID)) { s.add(item.id); continue; }
    const full = await resendApi(`/emails/receiving/${item.id}`);
    s.add(item.id);
    out.push({ subject: item.subject || '', from: addr(item.from), text: full.text || htmlToText(full.html), messageId: item.message_id || item.id, date: new Date(item.created_at).getTime() });
  }
  await saveSeen(s);
  return out.reverse(); // oldest first, so reply order is preserved
}

async function fetchGmailReplies(tags, sinceDate) {
  const client = new ImapFlow({ host: 'imap.gmail.com', port: 993, secure: true, auth: { user: config.gmailUser, pass: config.gmailAppPassword }, logger: false });
  const out = [];
  await client.connect();
  const lock = await client.getMailboxLock('INBOX');
  try {
    const uids = await client.search({ seen: false, since: sinceDate }, { uid: true });
    for (const uid of uids || []) {
      const m = await client.fetchOne(String(uid), { source: true, envelope: true }, { uid: true });
      const subject = m?.envelope?.subject || '';
      if (!tags.some((t) => subject.includes(`[${t}]`))) continue;
      const parsed = await simpleParser(m.source);
      await client.messageFlagsAdd(String(uid), ['\\Seen'], { uid: true });
      // Our own outgoing emails can land in this inbox (e.g. test recipient = sender). Never read them as replies.
      if ((parsed.messageId || '').includes(OWN_ID)) continue;
      out.push({ uid, subject, from: (parsed.from?.value?.[0]?.address || '').toLowerCase(), text: parsed.text || '', messageId: parsed.messageId || '', date: parsed.date ? parsed.date.getTime() : Date.now() });
    }
  } finally { lock.release(); await client.logout().catch(() => {}); }
  return out;
}

// Reads new replies whose subject carries one of the given event tags.
export async function fetchReplies(tags, sinceDate) {
  if (!tags.length) return [];
  if (config.mailMode === 'resend') return config.resendReplyTo ? fetchResendReplies(tags, sinceDate) : [];
  if (config.mailMode === 'gmail') return fetchGmailReplies(tags, sinceDate);
  return [];
}
