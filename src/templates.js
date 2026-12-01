// Every email the system can send. Subjects always start with the event tag, e.g. [EV-01].
const first = (g) => (g.name ? g.name.split(/\s+/)[0] : 'there');
const evName = (ev) => ev.eventName || ev.eventId;
const ref = (g) => `(ref ${g.id})`;
const SIGN = '\nWarm regards,\nBasil & Brass Events, Pune';
const ASK = `Just reply to this email in your own words and tell us:
  1. Are you coming?
  2. Are you bringing anyone? If so, how many people?
  3. Any dietary requirements (for you or your guests)?`;

export function partyText(n) { return n === 0 ? 'just you' : `you + ${n}`; }
export function dietText(list) { return list?.length ? list.map((d) => `${d.count} ${d.label.toLowerCase()}`).join(', ') : 'no dietary requirements'; }

export const T = {
  invite: (ev, g) => ({
    subject: `You're invited: ${evName(ev)} ${ref(g)}`,
    body: `Hi ${first(g)},\n\nYou're invited to ${evName(ev)}${g.vip ? ', and we would especially love to have you there' : ''}.\n\n${ASK}\n\nPlease reply within ${ev.windowMinutes} minutes so we can confirm numbers with the venue.\n\nIf you'd rather not get emails about this event, just say so and we'll stop.\n${SIGN}`,
  }),
  reminder: (ev, g, n) => ({
    subject: `${n === 2 ? 'Last reminder' : 'Reminder'}: are you coming to ${evName(ev)}? ${ref(g)}`,
    body: `Hi ${first(g)},\n\nWe haven't heard from you yet about ${evName(ev)}. ${n === 2 ? 'This is our last reminder.' : ''}\n\n${ASK}\n\nA one-line reply is perfect, for example "Yes, with my wife, both vegetarian" or "Sorry, can't make it".\n${SIGN}`,
  }),
  clarify: (ev, g, why, read) => ({
    subject: `Quick question about your RSVP for ${evName(ev)} ${ref(g)}`,
    body: `Hi ${first(g)},\n\nThank you for your reply. We want to get the numbers exactly right, and we weren't sure how to read it${why ? ` (${why})` : ''}.\n\n${read?.plusOnes === null && read?.intent !== 'no' ? 'Could you tell us how many people in total, including you, will come?' : 'Could you confirm with a clear yes or no whether you will attend?'}\n\nFor example: "Yes, 2 of us, one vegetarian" or "No, can't make it".\n\nPlease note: if we don't get a clear answer before RSVPs close, we won't be able to hold a seat for you.\n${SIGN}`,
  }),
  ack: (ev, g, st) => ({
    subject: `Got it: ${partyText(st.plusOnes)} for ${evName(ev)} ${ref(g)}`,
    body: `Hi ${first(g)},\n\nThank you! Here is what we've noted:\n\n  Coming:   yes\n  People:   ${1 + st.plusOnes} (${partyText(st.plusOnes)})\n  Dietary:  ${dietText(st.dietary)}\n\nIf any of that is wrong, just reply and correct it. Seats are confirmed when RSVPs close, and we'll write to you then.\n${SIGN}`,
  }),
  confirmed: (ev, g, st) => ({
    subject: `Your seat is confirmed: ${evName(ev)}`,
    body: `Hi ${first(g)},\n\nGood news, RSVPs are closed and your place at ${evName(ev)} is confirmed for ${1 + st.plusOnes} ${st.plusOnes ? 'people' : 'person'} (${partyText(st.plusOnes)}). Dietary noted: ${dietText(st.dietary)}.\n\nWe look forward to seeing you.\n${SIGN}`,
  }),
  waitlist: (ev, g, st) => ({
    subject: `You're on the waitlist for ${evName(ev)}`,
    body: `Hi ${first(g)},\n\nThank you for wanting to join ${evName(ev)}. More people said yes than the venue can hold, so you are on the WAITLIST.\n\nThis means you do not have a seat yet${st.plusOnes ? ` (for your party of ${1 + st.plusOnes})` : ''}. Please don't plan to attend unless the host contacts you to say a place has opened up.\n\nWe're sorry we couldn't fit everyone in.\n${SIGN}`,
  }),
  escalation: (ev, g, ctx) => ({
    subject: `ESCALATION [${g.id}]`,
    body: `VIP guest ${g.id} (${g.name || 'no name'}, ${g.email}) did not reply before RSVPs for ${evName(ev)} closed.\n\nWhat the system did: ${g.id} is NOT counted in the final headcount. This is your call.\n\nContact attempts: invitation + ${g.state.reminders} reminder(s), last one at ${ctx.lastSent}.\nSeats still free: ${ctx.free} of ${ev.capacity}. ${ctx.free >= 1 ? `If you add ${g.id}, the headcount becomes ${ctx.total + 1} (more if they bring someone).` : `The venue is full. Adding ${g.id} means taking a seat from someone else.`}\n\nIf you add them, tell the caterer the updated number yourself. The system never contacts the caterer.`,
  }),
  quarantine: (ev, issues, fileName) => ({
    subject: `Guest list problem: nothing has been sent`,
    body: `Hello,\n\nThe guest list "${fileName}"${ev?.eventName ? ` for ${ev.eventName}` : ''} could not be used, so NO emails have gone to any guest.\n\nPlease fix the following and upload it again:\n\n${issues.filter((i) => i.level === 'error').map((i, n) => `  ${n + 1}. ${i.where}: ${i.message}`).join('\n')}\n${issues.some((i) => i.level === 'warning') ? `\nAlso worth checking:\n${issues.filter((i) => i.level === 'warning').map((i) => `  - ${i.where}: ${i.message}`).join('\n')}\n` : ''}\nBasil & Brass Headcount Desk`,
  }),
};
