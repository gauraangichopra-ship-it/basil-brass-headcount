// Turns guest state into final statuses and the "Final headcount" email. Pure functions.
import { allocateSeats, partySize } from './allocate.js';

export function finalStatus(g, seats) {
  const s = g.state;
  if (s.intent === 'yes' && !s.lockedDeclined) {
    return seats[g.id] === 'seated' ? { status: 'ATTENDING', count: partySize(g) } : { status: 'WAITLISTED', count: 0 };
  }
  if (s.intent === 'no' || s.lockedDeclined) return { status: 'DECLINED', count: 0, why: s.optedOut ? 'asked not to be contacted' : 'declined' };
  if (s.intent === 'unclear') return { status: 'DECLINED', count: 0, why: 'reply stayed unclear after one clarifying email, counted as not attending', unclear: true };
  return { status: 'NO_REPLY', count: 0 };
}

export function snapshot(run) {
  const { seats, used, free } = allocateSeats(run.guests, run.event.capacity);
  const rows = run.guests.map((g) => ({ g, ...finalStatus(g, seats) }));
  const total = rows.reduce((a, r) => a + r.count, 0);
  const diet = new Map();
  for (const r of rows) if (r.status === 'ATTENDING') for (const d of r.g.state.dietary || []) diet.set(d.label, (diet.get(d.label) || 0) + d.count);
  const dietary = [...diet].sort((a, b) => b[1] - a[1]).map(([label, count]) => ({ label, count }));
  const withDiet = rows.filter((r) => r.status === 'ATTENDING').reduce((a, r) => a + Math.min(partySize(r.g), (r.g.state.dietary || []).reduce((x, d) => x + d.count, 0)), 0);
  return { rows, total, used, free, seats, dietary, noRequirement: Math.max(0, total - withDiet) };
}

export function buildFinalReport(run) {
  const snap = snapshot(run);
  const lines = snap.rows.map((r) => `${r.g.id} | ${r.status} | ${r.count}`);
  const counts = (st) => snap.rows.filter((r) => r.status === st).length;
  const silentVips = snap.rows.filter((r) => r.status === 'NO_REPLY' && r.g.vip);
  const unclear = snap.rows.filter((r) => r.unclear);
  const optOuts = run.guests.filter((g) => g.state.optedOut);
  const flags = run.guests.flatMap((g) => (g.state.flags || []).map((f) => `${g.id}: ${f}`));

  const body = [
    ...lines,
    '',
    `Total headcount (including plus-ones): ${snap.total}`,
    '',
    'Dietary requirements:',
    ...(snap.dietary.length ? snap.dietary.map((d) => `${d.label}: ${d.count}`) : ['None reported']),
    ...(snap.dietary.length ? [`No requirement: ${snap.noRequirement}`] : []),
    '',
    '----',
    `Event: ${run.event.eventName || run.event.eventId} · venue capacity ${run.event.capacity} · seats used ${snap.used} · free ${snap.free}`,
    `Guests: ${run.guests.length} · attending ${counts('ATTENDING')} · declined ${counts('DECLINED')} · waitlisted ${counts('WAITLISTED')} · no reply ${counts('NO_REPLY')}`,
    ...(silentVips.length ? [`VIPs with no reply, NOT counted (escalated separately): ${silentVips.map((r) => r.g.id).join(', ')}`] : []),
    ...(unclear.length ? [`Counted as not attending because the reply stayed unclear: ${unclear.map((r) => r.g.id).join(', ')}`] : []),
    ...(optOuts.length ? [`Asked not to be emailed again: ${optOuts.map((g) => g.id).join(', ')}`] : []),
    ...(flags.length ? ['', 'For your attention:', ...flags.map((f) => `- ${f}`)] : []),
    '',
    'This headcount goes to you only. Please forward it to the caterer yourself; the system never contacts the caterer.',
  ].join('\n');
  return { subject: 'Final headcount', body, snap };
}
