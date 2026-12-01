// End-to-end rehearsal of a whole event, plus the edge cases from the brief.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'bb-test-'));
process.env.MAIL_MODE = 'rehearsal';
process.env.STORE = 'file'; // never touch the real database from tests
process.env.GEMINI_API_KEY = ''; // deterministic: rules reader only

const ROOT = path.resolve(import.meta.dirname, '..');
const { parseRosterBuffer } = await import('../src/roster.js');
const E = await import('../src/engine.js');
const sample = (f) => fs.readFileSync(path.join(ROOT, 'samples', f));

async function start(file) {
  const parsed = await parseRosterBuffer(sample(file), file);
  return E.createRun({ parsed, fileName: file, speed: 1 });
}
const reply = (run, id, text) => E.receiveReply(run, { from: run.guests.find((g) => g.id === id).email, subject: `Re: [${run.event.eventId}] (ref ${id})`, text });
const mailsTo = (run, id) => run.outbox.filter((m) => m.guestId === id && m.status === 'sent');

test('tight venue: VIPs first, reply order, waitlist, escalation, contact limits', async () => {
  const run = await start('02-EV-02-tight-venue-waitlist.xlsx');
  assert.equal(run.status, 'running');
  assert.equal(run.outbox.filter((m) => m.kind === 'invite').length, 14);

  await reply(run, 'G001', 'Yes, will bring my wife');
  await reply(run, 'G003', 'Yes, +2');
  await reply(run, 'G004', 'maybe, let me check');
  await reply(run, 'G005', "Sorry, can't make it");
  await reply(run, 'G006', 'Yes, me and my husband, both vegetarian');
  await reply(run, 'G007', 'Please stop emailing me');
  await E.skipMinutes(run, 10.1); // reminder 1 for the quiet ones
  await reply(run, 'G008', 'Yes just me');
  await reply(run, 'G009', 'Yes coming with my partner. I am vegan'); // VIP
  await reply(run, 'G010', 'Yes, party of 3');
  await reply(run, 'G004', 'still not sure, sorry'); // unclear twice → not attending
  await E.skipMinutes(run, 10.1); // reminder 2
  await reply(run, 'G002', 'Yes'); // VIP replies late but still gets priority
  await E.skipMinutes(run, 10.1); // no third reminder
  await reply(run, 'G005', 'Actually I can come now!'); // declined → stays declined, flagged
  await E.skipMinutes(run, 15); // past the 40-minute window
  await E.tick(run);

  assert.equal(run.status, 'closed');
  const final = run.outbox.find((m) => m.kind === 'final');
  assert.equal(final.subject, '[EV-02] Final headcount');
  assert.equal(final.to, 'host@example.com');
  const lines = Object.fromEntries(final.body.split('\n').filter((l) => /^G\d+ \|/.test(l)).map((l) => { const [id, st, n] = l.split(' | '); return [id, `${st} ${n}`]; }));
  assert.deepEqual(lines, {
    G001: 'ATTENDING 2', G002: 'ATTENDING 1', G003: 'ATTENDING 3', G004: 'DECLINED 0', G005: 'DECLINED 0', G006: 'ATTENDING 2', G007: 'DECLINED 0',
    G008: 'WAITLISTED 0', G009: 'ATTENDING 2', G010: 'WAITLISTED 0', G011: 'NO_REPLY 0', G012: 'NO_REPLY 0', G013: 'NO_REPLY 0', G014: 'NO_REPLY 0',
  });
  assert.match(final.body, /Total headcount \(including plus-ones\): 10\b/);
  assert.match(final.body, /Vegetarian: 2/);
  assert.match(final.body, /Vegan: 1/);
  assert.match(final.body, /G005: declined earlier/);

  // escalation for the silent VIP, separate email, right subject
  const esc = run.outbox.filter((m) => m.kind === 'escalation');
  assert.deepEqual(esc.map((m) => m.subject), ['[EV-02] ESCALATION [G013]']);
  // waitlisted guests are told
  assert.ok(mailsTo(run, 'G008').some((m) => m.kind === 'waitlist'));
  assert.ok(mailsTo(run, 'G010').some((m) => m.kind === 'waitlist'));
  // declined and opted-out guests got nothing after the invite
  assert.deepEqual(mailsTo(run, 'G005').map((m) => m.kind), ['invite']);
  assert.deepEqual(mailsTo(run, 'G007').map((m) => m.kind), ['invite']);
  // unclear guest got exactly one clarifying email and no reminders
  assert.deepEqual(mailsTo(run, 'G004').map((m) => m.kind), ['invite', 'clarify']);
  // never more than 2 reminders
  for (const g of run.guests) assert.ok(mailsTo(run, g.id).filter((m) => m.kind === 'reminder').length <= 2);
  assert.equal(mailsTo(run, 'G011').filter((m) => m.kind === 'reminder').length, 2);
  // every email starts with the event tag, and only goes to roster or host
  const allowed = new Set([...run.guests.map((g) => g.email), 'host@example.com']);
  for (const m of run.outbox.filter((x) => x.status === 'sent')) { assert.ok(m.subject.startsWith('[EV-02]'), m.subject); assert.ok(allowed.has(m.to)); }
});

test('broken files: nothing goes to guests, host is told when reachable', async () => {
  for (const f of ['03-BROKEN-missing-email-and-host.xlsx', '04-BROKEN-no-event-sheet.xlsx', '05-BROKEN-empty-guest-list.xlsx']) {
    const run = await start(f);
    assert.equal(run.status, 'quarantined', f);
    assert.equal(run.outbox.filter((m) => m.guestId).length, 0, f);
    const toGuests = run.outbox.filter((m) => run.guests.some((g) => g.email === m.to));
    assert.equal(toGuests.length, 0, f);
  }
  const empty = await start('05-BROKEN-empty-guest-list.xlsx');
  const q = empty.outbox.find((m) => m.kind === 'quarantine');
  assert.equal(q.to, 'host@example.com');
  assert.match(q.subject, /^\[EV-05\] Guest list problem/);
  assert.match(q.body, /guest list is empty/);
});

test('a decline frees seats for the next in line before close', async () => {
  const run = await start('02-EV-02-tight-venue-waitlist.xlsx');
  await reply(run, 'G001', 'Yes, party of 5');
  await reply(run, 'G003', 'Yes, party of 5');
  await reply(run, 'G004', 'Yes, just me');
  const { snapshot } = await import('../src/report.js');
  assert.equal(snapshot(run).seats.G004, 'waitlisted');
  await reply(run, 'G003', "Sorry, something came up, I can't make it");
  assert.equal(snapshot(run).seats.G004, 'seated');
});

test('outbound firewall blocks anyone not on the roster (e.g. the caterer)', async () => {
  const run = await start('02-EV-02-tight-venue-waitlist.xlsx');
  const unknown = await E.receiveReply(run, { from: 'orders@caterer.example.com', subject: 'Re: numbers?', text: 'What is the final count?' });
  assert.equal(unknown.matched, false);
  assert.equal(run.outbox.filter((m) => m.to.includes('caterer')).length, 0);
});

test('a reply that only gives the guest ID in the subject is still matched', async () => {
  const run = await start('02-EV-02-tight-venue-waitlist.xlsx');
  const e = await E.receiveReply(run, { from: 'someone.else@gmail.com', subject: 'Re: [EV-02] Reminder (ref G012)', text: 'Yes, coming with my brother' });
  assert.equal(e.guestId, 'G012');
  assert.equal(run.guests.find((g) => g.id === 'G012').state.plusOnes, 1);
});
