// The headcount engine: one "run" per uploaded roster. It sends, chases, reads, seats and reports.
// State is saved after every change (files locally, Neon on Vercel), so a restart picks up where it left off.
import crypto from 'node:crypto';
import { config } from './config.js';
import { T, partyText, dietText } from './templates.js';
import { interpretReply } from './interpret.js';
import { snapshot, buildFinalReport } from './report.js';
import { deliver, fetchReplies, mailReady } from './mailer.js';
import { loadRuns, saveRun, markClean, removeRun, kvGet, kvSet } from './store.js';

let runs = new Map();
const queues = new Map(); // per-run promise chain so replies are processed one at a time, in order

// ---------- persistence ----------
const save = (run) => saveRun(run);
export async function loadAll() {
  const docs = await loadRuns();
  const fresh = new Map();
  for (const r of docs) { markClean(r); fresh.set(r.id, r); }
  runs = fresh; // swap, so a loop already walking the old map isn't disturbed
}
export const listRuns = () => [...runs.values()].sort((a, b) => b.createdAt - a.createdAt);
export const getRun = (id) => runs.get(id);
export async function deleteRun(id) {
  runs.delete(id);
  await removeRun(id);
}

function enqueue(run, fn) {
  const prev = queues.get(run.id) || Promise.resolve();
  const next = prev.then(fn, fn).catch((e) => log(run, 'error', null, `Internal error: ${e.message}`));
  queues.set(run.id, next);
  return next;
}

// ---------- clock (rehearsal can run faster than real time) ----------
export function now(run) {
  const c = run.clock;
  return c.simBase + (Date.now() - c.realBase) * c.speed + c.skip;
}
export function setSpeed(run, speed) {
  const t = now(run);
  run.clock = { simBase: t, realBase: Date.now(), speed, skip: 0 };
  log(run, 'clock', null, `Clock speed set to ${speed}× (${speed === 1 ? 'real time' : `1 real second = ${speed / 60} minute${speed === 60 ? '' : 's'}`})`);
  save(run);
}
export function skipMinutes(run, minutes) {
  run.clock.skip += minutes * 60000;
  log(run, 'clock', null, `Jumped ${minutes} minutes ahead`);
  save(run);
  return tick(run);
}

function log(run, type, guestId, text) {
  run.log.push({ at: now(run), type, guestId, text });
  if (run.log.length > 3000) run.log.splice(0, run.log.length - 3000);
}

// ---------- outbound firewall: the only way an email can leave ----------
async function send(run, { kind, guest, to, subject, body, key, force = false }) {
  const tag = `[${run.event.eventId || 'EVENT-ID MISSING'}]`;
  const msg = {
    key: `${run.id}:${key}`, kind, guestId: guest?.id || null, to: (to || guest?.email || '').toLowerCase(),
    subject: subject.startsWith(tag) ? subject : `${tag} ${subject}`, body, at: now(run), status: 'queued',
  };
  // 1. never send the same message twice (crash-safe idempotency)
  if (run.outbox.some((m) => m.key === msg.key && m.status !== 'failed')) return null;
  // 2. recipient allowlist: guests on this roster + the host. The caterer (or anyone else) is unreachable.
  const allowed = new Set([...(run.guests || []).map((g) => g.email.toLowerCase()), (run.event.hostEmail || '').toLowerCase()].filter(Boolean));
  if (!allowed.has(msg.to)) { msg.status = 'blocked'; msg.error = 'recipient is not on the roster or the host'; }
  // 3. contact policy, re-checked at the moment of sending
  if (guest && msg.status === 'queued') {
    const s = guest.state;
    if (s.optedOut) { msg.status = 'blocked'; msg.error = 'guest asked not to be contacted'; }
    else if (s.lockedDeclined || (s.intent === 'no' && kind !== 'none')) { msg.status = 'blocked'; msg.error = 'guest declined, never emailed again'; }
    else if (kind === 'reminder' && s.reminders >= 2) { msg.status = 'blocked'; msg.error = 'already sent 2 reminders'; }
    else if (kind === 'clarify' && s.clarifications >= 1 && !force) { msg.status = 'blocked'; msg.error = 'already sent the one clarifying email'; }
  }
  if (msg.status === 'blocked') {
    run.outbox.push(msg);
    log(run, 'blocked', msg.guestId, `Blocked ${kind} email to ${msg.to}: ${msg.error}`);
    save(run);
    return null;
  }
  if (guest?.state.threadId) msg.inReplyTo = guest.state.threadId;
  run.outbox.push(msg);
  try {
    const r = await deliver(msg, run.mode);
    msg.status = 'sent'; msg.transport = r.transport; msg.messageId = r.messageId;
    if (guest && !guest.state.threadId) guest.state.threadId = r.messageId;
    log(run, 'sent', msg.guestId, `Sent ${kind}: "${msg.subject}" → ${msg.to}`);
  } catch (e) {
    msg.status = 'failed'; msg.error = String(e.message || e).slice(0, 200);
    log(run, 'error', msg.guestId, `Failed to send ${kind} to ${msg.to}: ${msg.error}`);
  }
  save(run);
  return msg;
}

// ---------- creating a run ----------
function newGuestState() {
  return { intent: null, plusOnes: 0, dietary: [], optedOut: false, lockedDeclined: false, invitedAt: null, lastSentAt: null, reminders: 0, clarifications: 0, replied: false, yesAt: null, replies: [], flags: [], threadId: null };
}

export async function createRun({ parsed, fileName, speed = 1, live = false }) {
  const id = crypto.randomBytes(5).toString('hex');
  const t = Date.now();
  const mode = live ? mailReady().mode : 'rehearsal';
  const run = {
    id, fileName, createdAt: t, mode,
    clock: { simBase: t, realBase: t, speed: mode === 'rehearsal' ? speed : 1, skip: 0 },
    status: parsed.ok ? 'running' : 'quarantined',
    issues: parsed.issues,
    event: parsed.roster?.event || {},
    guests: (parsed.roster?.guests || []).map((g) => ({ ...g, state: newGuestState() })),
    outbox: [], inbox: [], log: [], startedAt: null, closesAt: null, closedAt: null, report: null,
  };
  runs.set(id, run);
  log(run, 'upload', null, `Roster "${fileName}" uploaded: ${run.guests.length} guests, ${parsed.issues.filter((i) => i.level === 'error').length} problems, ${parsed.issues.filter((i) => i.level === 'warning').length} warnings`);

  if (!parsed.ok) {
    // Preflight gate: tell the host what's wrong, and send nothing to guests.
    log(run, 'quarantine', null, 'Roster quarantined: no guest will be emailed');
    const host = run.event.hostEmail;
    if (host && /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(host)) {
      const m = T.quarantine(run.event, parsed.issues, fileName);
      await send(run, { kind: 'quarantine', to: host, ...m, key: 'quarantine' });
    } else {
      log(run, 'quarantine', null, 'No valid host email in the file, so the problems are shown on screen only');
    }
    save(run);
    return run;
  }

  run.startedAt = now(run);
  run.closesAt = run.startedAt + run.event.windowMinutes * 60000;
  log(run, 'start', null, `RSVP window open: ${run.event.windowMinutes} min, reminders every ${run.event.reminderMinutes} min (max 2), capacity ${run.event.capacity}`);
  save(run);
  await enqueue(run, () => sendInvites(run));
  return run;
}

async function sendInvites(run) {
  for (const g of run.guests) {
    if (g.state.invitedAt) continue;
    const m = T.invite(run.event, g);
    const sent = await send(run, { kind: 'invite', guest: g, ...m, key: `invite:${g.id}` });
    if (sent) { g.state.invitedAt = sent.at; g.state.lastSentAt = sent.at; }
  }
  save(run);
}

// ---------- the scheduler tick ----------
export function tick(run) {
  if (run.status !== 'running') return Promise.resolve();
  return enqueue(run, async () => {
    if (run.status !== 'running') return;
    const t = now(run);
    if (t >= run.closesAt) return closeWindow(run);
    const gap = run.event.reminderMinutes * 60000;
    for (const g of run.guests) {
      const s = g.state;
      if (!s.invitedAt || s.replied || s.optedOut || s.lockedDeclined || s.reminders >= 2) continue;
      if (t - s.lastSentAt < gap) continue;
      const n = s.reminders + 1;
      const m = T.reminder(run.event, g, n);
      const sent = await send(run, { kind: 'reminder', guest: g, ...m, key: `reminder${n}:${g.id}` });
      if (sent) { s.reminders = n; s.lastSentAt = sent.at; }
    }
    save(run);
  });
}

// ---------- inbound replies ----------
export function matchGuest(run, { from, subject }) {
  const f = String(from || '').toLowerCase();
  let g = run.guests.find((x) => x.email.toLowerCase() === f);
  let how = 'sender email';
  if (!g && subject) {
    const m = subject.match(/\(ref ([^)]+)\)/i) || subject.match(/\[(G[\w-]+)\]/i);
    if (m) { g = run.guests.find((x) => x.id.toLowerCase() === m[1].trim().toLowerCase()); how = 'guest ID in subject'; }
  }
  return g ? { g, how } : null;
}

export function receiveReply(run, { from, subject = '', text, at, messageId }) {
  return enqueue(run, async () => {
    const t = at && at < now(run) ? at : now(run);
    const entry = { id: crypto.randomBytes(4).toString('hex'), at: t, from, subject, text, messageId: messageId || null };
    run.inbox.push(entry);
    const match = matchGuest(run, { from, subject });
    if (!match) {
      entry.matched = false;
      log(run, 'unmatched', null, `Reply from ${from || 'unknown sender'} doesn't match any guest; logged, not counted`);
      save(run); return entry;
    }
    const g = match.g; entry.guestId = g.id; entry.matched = true; entry.matchedBy = match.how;
    if (run.status !== 'running') {
      entry.late = true;
      g.state.flags.push(`replied after RSVPs closed: "${text.slice(0, 120)}"`);
      log(run, 'late', g.id, `${g.id} replied after the window closed; not counted, noted for the host`);
      save(run); return entry;
    }
    await applyReply(run, g, entry);
    save(run);
    return entry;
  });
}

async function applyReply(run, g, entry) {
  const s = g.state;
  const kind = s.clarifications > 0 && s.intent === 'unclear' ? 'clarification' : 'reply';
  const prevText = s.intent === 'yes' ? `coming, ${partyText(s.plusOnes)}` : s.intent === 'no' ? 'not coming' : null;
  const read = await interpretReply(entry.text, { kind, previous: prevText });
  entry.read = read;
  s.replies.push({ at: entry.at, text: entry.text.slice(0, 2000), read: { intent: read.intent, plusOnes: read.plusOnes, dietary: read.dietary, optOut: read.optOut, evidence: read.evidence, notes: read.notes, readers: read.readers } });
  const firstReply = !s.replied;
  s.replied = true;
  const summary = read.intent === 'yes' ? `coming, ${partyText(read.plusOnes)}${read.dietary.length ? `, ${dietText(read.dietary)}` : ''}` : read.intent === 'no' ? 'not coming' : 'unclear';
  log(run, 'reply', g.id, `${g.id} replied${firstReply ? '' : ' again'}: "${entry.text.replace(/\s+/g, ' ').slice(0, 90)}" → ${summary} [${read.readers}]`);

  if (read.optOut && !s.optedOut) {
    s.optedOut = true;
    log(run, 'optout', g.id, `${g.id} asked not to be contacted. No more emails will go to them.`);
  }

  // A declined guest is never emailed again. If they now say yes, it's the host's call, not ours.
  if (s.intent === 'no' || s.lockedDeclined) {
    if (read.intent === 'yes') {
      s.flags.push(`declined earlier, then wrote "${read.evidence || entry.text.slice(0, 100)}". Kept as DECLINED; your call whether to add them`);
      log(run, 'flag', g.id, `${g.id} declined earlier and now says yes. Kept as declined and flagged for the host.`);
    }
    return;
  }

  if (read.intent === 'yes') {
    const wasYes = s.intent === 'yes';
    s.intent = 'yes';
    s.plusOnes = read.plusOnes;
    s.dietary = read.dietary;
    if (!wasYes) s.yesAt = entry.at;
    s.evidence = read.evidence;
    if (!s.optedOut) {
      const m = T.ack(run.event, g, s);
      await send(run, { kind: 'ack', guest: g, ...m, key: `ack${s.replies.length}:${g.id}` });
    }
    return;
  }

  if (read.intent === 'no') {
    const wasSeated = s.intent === 'yes' && snapshot(run).seats[g.id] === 'seated';
    s.intent = 'no'; s.plusOnes = 0; s.dietary = []; s.lockedDeclined = true; s.evidence = read.evidence;
    if (wasSeated) log(run, 'seat', g.id, `${g.id} changed to not coming; their seats go to the next person in line`);
    return;
  }

  // unclear
  if (s.intent === 'yes') {
    // A later message we can't read doesn't undo a clear yes; the host is told.
    s.flags.push(`sent a later message we couldn't read clearly: "${entry.text.replace(/\s+/g, ' ').slice(0, 120)}". Kept as ${partyText(s.plusOnes)}`);
    log(run, 'flag', g.id, `${g.id}'s later message was unclear; kept their earlier yes and flagged it`);
    return;
  }
  s.intent = 'unclear';
  if (s.clarifications === 0 && !s.optedOut) {
    const why = read.notes.find((n) => !/^coming/.test(n)) || '';
    const m = T.clarify(run.event, g, why.replace(/"/g, '\''), read);
    const sent = await send(run, { kind: 'clarify', guest: g, ...m, key: `clarify:${g.id}` });
    if (sent) s.clarifications = 1;
  } else {
    log(run, 'unclear', g.id, `${g.id} is still unclear after the clarifying email, so they count as not attending unless they write clearly before close`);
  }
}

// ---------- closing the window ----------
async function closeWindow(run) {
  if (run.status !== 'running') return;
  run.status = 'closing';
  log(run, 'close', null, 'RSVP window closed. Seats frozen.');
  const report = buildFinalReport(run);
  const snap = report.snap;

  // 1. Escalate silent VIPs straight away, one email each.
  for (const r of snap.rows.filter((x) => x.status === 'NO_REPLY' && x.g.vip)) {
    const last = r.g.state.lastSentAt ? new Date(r.g.state.lastSentAt).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' }) : 'n/a';
    const m = T.escalation(run.event, r.g, { free: snap.free, total: snap.total, lastSent: last });
    await send(run, { kind: 'escalation', to: run.event.hostEmail, ...m, key: `escalation:${r.g.id}` });
  }
  // 2. Tell guests where they stand.
  for (const r of snap.rows) {
    if (r.status === 'WAITLISTED') await send(run, { kind: 'waitlist', guest: r.g, ...T.waitlist(run.event, r.g, r.g.state), key: `waitlist:${r.g.id}` });
    if (r.status === 'ATTENDING') await send(run, { kind: 'confirmed', guest: r.g, ...T.confirmed(run.event, r.g, r.g.state), key: `confirmed:${r.g.id}` });
  }
  // 3. One final email to the host.
  await send(run, { kind: 'final', to: run.event.hostEmail, subject: report.subject, body: report.body, key: 'final' });
  run.report = { subject: `[${run.event.eventId}] ${report.subject}`, body: report.body, total: snap.total, dietary: snap.dietary, at: now(run) };
  run.status = 'closed';
  run.closedAt = now(run);
  log(run, 'done', null, `Final headcount sent to the host: ${snap.total} people`);
  save(run);
}

// ---------- background work: due reminders, closing, reading the inbox ----------
// Locally a timer calls this every couple of seconds. On Vercel it runs at the start of each request and from the cron job.
let polling = false;
export async function serviceDue() {
  for (const run of runs.values()) if (run.status === 'running') await tick(run);
  if (!['gmail', 'resend'].includes(config.mailMode) || polling) return;
  const live = [...runs.values()].filter((r) => r.status === 'running' && r.mode === config.mailMode);
  if (!live.length) return;
  const last = Number(await kvGet('lastInboxPoll', 0)) || 0;
  if (Date.now() - last < config.imapPollMs) return;
  polling = true;
  try {
    await kvSet('lastInboxPoll', Date.now());
    const since = new Date(Math.min(...live.map((r) => r.createdAt)) - 3600e3);
    const mails = await fetchReplies(live.map((r) => r.event.eventId), since);
    for (const m of mails) {
      const run = live.find((r) => m.subject.includes(`[${r.event.eventId}]`) && r.guests.some((g) => g.email.toLowerCase() === m.from))
        || live.find((r) => m.subject.includes(`[${r.event.eventId}]`));
      if (run && !run.inbox.some((x) => x.messageId && x.messageId === m.messageId)) await receiveReply(run, m);
    }
  } catch (e) {
    console.error('Inbox poll failed:', e.message);
    for (const r of live) { if (r.lastPollError !== e.message) { r.lastPollError = e.message; log(r, 'error', null, `Could not read replies: ${e.message}`); save(r); } }
  } finally { polling = false; }
}

let busy = false;
export function startLoop() {
  setInterval(async () => {
    if (busy) return;
    busy = true;
    try { await serviceDue(); } finally { busy = false; }
  }, config.tickMs);
}

// View model for the UI
export function view(run, full = true) {
  const snap = run.status === 'quarantined' ? null : snapshot(run);
  const base = {
    id: run.id, fileName: run.fileName, status: run.status, mode: run.mode, createdAt: run.createdAt, now: now(run), speed: run.clock.speed,
    startedAt: run.startedAt, closesAt: run.closesAt, closedAt: run.closedAt, event: run.event, issues: run.issues,
    guestCount: run.guests.length,
    total: snap?.total ?? 0, used: snap?.used ?? 0, free: snap?.free ?? 0,
  };
  if (!full) return base;
  return {
    ...base,
    dietary: snap?.dietary || [], noRequirement: snap?.noRequirement ?? 0,
    guests: run.guests.map((g) => {
      const r = snap?.rows.find((x) => x.g.id === g.id);
      return { id: g.id, name: g.name, email: g.email, vip: g.vip, row: g.row, state: g.state, final: r ? { status: r.status, count: r.count, why: r.why } : null, seat: snap?.seats[g.id] || null };
    }),
    outbox: run.outbox, inbox: run.inbox, log: run.log.slice(-400), report: run.report,
  };
}
