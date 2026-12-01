// Checks the live setup without sending anything to guests: Gmail SMTP login, IMAP login, Gemini.
// Run: npm run check            (add --send to email one test message to TEST_RECIPIENT_EMAIL)
import nodemailer from 'nodemailer';
import { ImapFlow } from 'imapflow';
import { config } from '../src/config.js';
import { interpretReply } from '../src/interpret.js';
import { deliver, listResendReceived, mailReady } from '../src/mailer.js';

const ok = (m) => console.log(`  ✓ ${m}`);
const bad = (m) => { console.log(`  ✗ ${m}`); process.exitCode = 1; };

console.log('\nBasil & Brass live setup check\n');
console.log(`MAIL_MODE = ${config.mailMode}`);
if (!['gmail', 'resend'].includes(config.mailMode)) bad('MAIL_MODE is not "resend" or "gmail", so the desk will still use the rehearsal mailbox');

if (config.mailMode === 'resend') {
  const r = mailReady();
  if (!r.ok) bad(r.why);
  else {
    ok(`Resend key found · sender ${r.from}`);
    try {
      const list = await listResendReceived(5);
      ok(`Resend receiving inbox is readable (${(list.data || []).length} recent received emails)`);
    } catch (e) { bad(`Can't read received emails: ${e.message}. The key may be "sending access" only. Create a "Full access" key in Resend → API Keys.`); }
    if (config.resendReplyTo) ok(`Replies go to ${config.resendReplyTo}`);
    else bad('RESEND_REPLY_TO is empty: emails will send, but guest replies have nowhere to go. Copy the receiving address from Resend → Emails → Receiving → ⋯ → Receiving address');
    if (process.argv.includes('--send')) {
      try {
        const m = await deliver({ key: `check-${Date.now()}`, to: config.testRecipient, subject: '[TEST] Basil & Brass headcount desk: live email works', body: 'If you can read this, the desk can send email through Resend.\n\nReply to this email with "Yes, with my wife" to check that replies arrive too.' });
        ok(`Test email sent to ${m.to}`);
      } catch (e) { bad(`Resend send failed: ${e.message}`); }
    }
  }
} else if (!config.gmailUser || !config.gmailAppPassword) bad('GMAIL_USER or GMAIL_APP_PASSWORD is empty in .env');
else {
  try {
    const t = nodemailer.createTransport({ service: 'gmail', auth: { user: config.gmailUser, pass: config.gmailAppPassword } });
    await t.verify();
    ok(`Gmail sending works for ${config.gmailUser}`);
    if (process.argv.includes('--send')) {
      const to = config.testRecipient || config.gmailUser;
      await t.sendMail({ from: { name: config.fromName, address: config.gmailUser }, to, subject: '[TEST] Basil & Brass headcount desk: live email works', text: 'If you can read this, the desk can send email.\n\nReply to this email with "Yes, with my wife" to check that replies arrive too.' });
      ok(`Test email sent to ${to}`);
    }
  } catch (e) { bad(`Gmail sending failed: ${e.message.split('\n')[0]}. Use a 16-letter App Password, not your normal password.`); }
  try {
    const c = new ImapFlow({ host: 'imap.gmail.com', port: 993, secure: true, auth: { user: config.gmailUser, pass: config.gmailAppPassword }, logger: false });
    await c.connect();
    const box = await c.mailboxOpen('INBOX');
    ok(`Gmail inbox reading works (${box.exists} messages in INBOX)`);
    await c.logout();
  } catch (e) { bad(`Gmail inbox reading failed: ${e.message}. In Gmail settings, check that IMAP is on.`); }
}

if (config.testRecipient) ok(`Safety net on: every email goes to ${config.testRecipient}, not to real guests`);
else console.log('  ! TEST_RECIPIENT_EMAIL is empty: emails will go to the real addresses in the roster');

if (!config.geminiKey) console.log('  ! GEMINI_API_KEY is empty: replies are read by the rules only');
else {
  const r = await interpretReply('Count me in, coming with my wife and our two kids. My wife is vegan.');
  if (r.readers.startsWith('AI')) ok(`Gemini reader works (${r.readers}): read as ${r.intent}, +${r.plusOnes}`);
  else bad(`Gemini didn't answer: ${r.readers}`);
}
console.log(process.exitCode ? '\nFix the ✗ lines, then run this again.\n' : '\nAll good. Restart the desk (npm start) and upload a roster.\n');
