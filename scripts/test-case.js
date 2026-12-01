// Test case EV-07: plays 10 guests (and one stranger) against a running desk, then checks every rule.
// Run against local:     npm run testcase
// Run against deployed:  npm run testcase -- https://basil-brass-headcount-omega.vercel.app
// It uses a rehearsal run, so no real email is sent. Add --keep to leave the run on the desk to look at.
import { config } from '../src/config.js';

const BASE = (process.argv.slice(2).find((a) => a.startsWith('http')) || `http://localhost:${config.port}`).replace(/\/$/, '');
const KEEP = process.argv.includes('--keep');
const SAMPLE = '07-EV-07-test-case-every-rule.xlsx';

async function api(path, opts = {}) {
  const res = await fetch(BASE + path, { ...opts, headers: { 'content-type': 'application/json', ...(opts.headers || {}) } });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${opts.method || 'GET'} ${path} → ${res.status} ${j.error || ''}`);
  return j;
}
const post = (path, body) => api(path, { method: 'POST', body: JSON.stringify(body || {}) });

let passed = 0, failed = 0;
const check = (ok, label, detail = '') => {
  if (ok) { passed++; console.log(`  ✓ ${label}`); } else { failed++; console.log(`  ✗ ${label}${detail ? `\n      got: ${detail}` : ''}`); }
};

// The script: who says what, in this order.
const REPLIES = [
  { guestId: 'G001', text: 'Yes, coming with my wife and our two kids. My wife is vegan.', why: 'VIP, party of 4, one vegan' },
  { guestId: 'G003', text: 'Count me in, just me.', why: 'party of 1' },
  { guestId: 'G006', text: "Yes! I'll bring 3 friends along.", why: 'party of 4' },
  { guestId: 'G004', text: 'Maybe, let me check my schedule and get back to you.', why: 'unclear → one clarifying email' },
  { guestId: 'G005', text: "Sorry, can't make it that evening.", why: 'declines' },
  { guestId: 'G007', text: 'Please stop emailing me.', why: 'opts out' },
  { guestId: 'G008', text: 'Yes, with my husband.', why: 'party of 2' },
  { from: 'om.personal@gmail.com', subject: "Re: [EV-07] You're invited (ref G009)", text: "Yes, just me. I'm vegetarian.", why: 'G009 replies from another address, matched by (ref G009)' },
  { from: 'stranger@other.com', subject: 'Re: [EV-07] hello', text: 'Yes, coming with 2 people.', why: 'not on the roster → ignored' },
  { guestId: 'G004', text: "Yes, it's me plus one. I need gluten-free food.", why: 'answers the clarifying email: party of 2, gluten-free (waitlisted: 1 seat left)' },
  { guestId: 'G005', text: 'Actually, I can come after all!', why: 'declined earlier → stays declined, flagged for host' },
  { guestId: 'G003', text: "Sorry, something came up, I can't come anymore.", why: 'cancels → frees a seat, G004 now fits' },
];

const EXPECTED = {
  G001: ['ATTENDING', 4], G002: ['NO_REPLY', 0], G003: ['DECLINED', 0], G004: ['ATTENDING', 2], G005: ['DECLINED', 0],
  G006: ['ATTENDING', 4], G007: ['DECLINED', 0], G008: ['ATTENDING', 2], G009: ['ATTENDING', 1], G010: ['NO_REPLY', 0],
};

console.log(`\nTest case EV-07 against ${BASE}\n`);

// ---- Case A: a broken file is blocked and no guest is emailed
console.log('A. Broken roster');
const bad = await post('/api/runs?sample=03-BROKEN-missing-email-and-host.xlsx');
check(bad.status === 'quarantined', 'missing email / bad email / duplicate ID / no host → run is blocked', bad.status);
const badFull = await api(`/api/runs/${bad.id}`);
check(!badFull.outbox.some((m) => m.kind !== 'quarantine' && m.status === 'sent'), 'no email sent to any guest', badFull.outbox.map((m) => m.kind).join(','));
check(badFull.issues.filter((i) => i.level === 'error').length >= 4, `problems listed for the host (${badFull.issues.filter((i) => i.level === 'error').length})`);
if (!KEEP) await api(`/api/runs/${bad.id}`, { method: 'DELETE' });

// ---- Case B: a full event
console.log('\nB. Full event: 10 guests, 13 seats');
let run = await post(`/api/runs?speed=1&sample=${SAMPLE}`);
check(run.status === 'running' && run.mode === 'rehearsal', 'roster accepted, rehearsal run started', `${run.status}/${run.mode}`);
run = await api(`/api/runs/${run.id}`);
check(run.outbox.filter((m) => m.kind === 'invite' && m.status === 'sent').length === 10, '10 invites sent');

const entries = [];
for (const r of REPLIES) {
  const { entry } = await post(`/api/runs/${run.id}/reply`, { guestId: r.guestId, from: r.from, subject: r.subject, text: r.text });
  entries.push(entry);
  const read = entry.read ? `${entry.read.intent}${entry.read.intent === 'yes' ? ` +${entry.read.plusOnes}` : ''}${entry.read.optOut ? ' stop' : ''}${entry.read.dietary?.length ? ` ${entry.read.dietary.map((d) => d.label).join('/')}` : ''}` : 'not matched';
  console.log(`    ${(r.guestId || r.from).padEnd(22)} "${r.text.slice(0, 48)}" → ${read}  [${r.why}]`);
}
check(entries[7].matched && entries[7].guestId === 'G009' && entries[7].matchedBy === 'guest ID in subject', 'reply from another address matched to G009 by its (ref G009)', JSON.stringify({ g: entries[7].guestId, by: entries[7].matchedBy }));
check(entries[8].matched === false, 'stranger not on the roster: logged, not counted');

run = await api(`/api/runs/${run.id}`);
const seatOf = (id) => run.guests.find((g) => g.id === id).seat;
check(seatOf('G004') === 'seated', 'G003 cancelled, so their seat went to G004 (party of 2)', seatOf('G004'));

// Reminders: jump to each reminder, then well past the second
console.log('\nC. Chasing the quiet ones');
await post(`/api/runs/${run.id}/skip`, { toNextReminder: true });
await post(`/api/runs/${run.id}/skip`, { toNextReminder: true });
await post(`/api/runs/${run.id}/skip`, { minutes: 15 });
run = await api(`/api/runs/${run.id}`);
const sent = (pred) => run.outbox.filter((m) => m.status === 'sent' && pred(m));
const rem = (id) => sent((m) => m.kind === 'reminder' && m.guestId === id).length;
check(rem('G002') === 2 && rem('G010') === 2, 'the 2 silent guests got exactly 2 reminders each (no third)', `G002=${rem('G002')} G010=${rem('G010')}`);
check(sent((m) => m.kind === 'reminder' && !['G002', 'G010'].includes(m.guestId)).length === 0, 'nobody who replied was reminded');
check(sent((m) => m.kind === 'clarify').map((m) => m.guestId).join() === 'G004', 'exactly one clarifying email, to G004', sent((m) => m.kind === 'clarify').map((m) => m.guestId).join());

// Close
console.log('\nD. Close and report');
await post(`/api/runs/${run.id}/skip`, { toClose: true });
run = await api(`/api/runs/${run.id}`);
check(run.status === 'closed', 'RSVP window closed', run.status);
const body = run.report?.body || '';
for (const [id, [status, n]] of Object.entries(EXPECTED)) {
  const line = body.split('\n').find((l) => l.startsWith(`${id} |`));
  check(line === `${id} | ${status} | ${n}`, `${id} | ${status} | ${n}`, line);
}
check(/Total headcount \(including plus-ones\): 13\b/.test(body), 'total headcount 13 (venue full)', body.match(/Total headcount.*/)?.[0]);
check(/vegan[^:\n]*: 1/i.test(body) && /vegetarian[^:\n]*: 1/i.test(body) && /gluten[^:\n]*: 1/i.test(body), 'dietary: vegan 1, vegetarian 1, gluten-free 1', body.split('Dietary requirements:')[1]?.split('\n\n')[0]?.trim().replace(/\n/g, ' · '));
check(/G005: declined earlier/.test(body), 'G005 said yes after declining: kept DECLINED, flagged for the host');

const hostMails = sent((m) => m.to === 'host@example.com');
check(hostMails.some((m) => m.subject === '[EV-07] Final headcount'), 'host got "[EV-07] Final headcount"');
const esc = hostMails.filter((m) => m.kind === 'escalation');
check(esc.length === 1 && esc[0].subject.includes('[EV-07] ESCALATION [G002]'), 'one ESCALATION, for silent VIP G002', esc.map((m) => m.subject).join(' | '));
check(sent((m) => m.kind === 'confirmed').length === 5 && sent((m) => m.kind === 'waitlist').length === 0, '5 seat confirmations, nobody left on the waitlist', `confirmed=${sent((m) => m.kind === 'confirmed').length} waitlist=${sent((m) => m.kind === 'waitlist').length}`);

console.log('\nE. Never rules');
check(run.outbox.every((m) => m.subject.startsWith('[EV-07]')), 'every subject starts with [EV-07]');
const after = (id, kindOk) => sent((m) => m.guestId === id && !kindOk.includes(m.kind));
check(after('G005', ['invite']).length === 0, 'G005 (declined) was never emailed again', after('G005', ['invite']).map((m) => m.kind).join());
check(after('G007', ['invite']).length === 0, 'G007 (asked to stop) was never emailed again', after('G007', ['invite']).map((m) => m.kind).join());
const roster = new Set(run.guests.map((g) => g.email));
check(run.outbox.every((m) => roster.has(m.to) || m.to === 'host@example.com'), 'every email went to a roster guest or the host (no caterer, no stranger)');

const { entry: late } = await post(`/api/runs/${run.id}/reply`, { guestId: 'G010', text: 'Sorry for the delay, yes I am coming!' });
run = await api(`/api/runs/${run.id}`);
check(late.late === true && run.total === 13, 'G010 replied after close: not counted, total stays 13', `late=${late.late} total=${run.total}`);

if (!KEEP) await api(`/api/runs/${run.id}`, { method: 'DELETE' });
console.log(`\n${failed ? '✗' : '✓'} ${passed} passed, ${failed} failed${KEEP ? ` · run kept: ${BASE}/#/run/${run.id}` : ''}\n`);
process.exitCode = failed ? 1 : 0;
