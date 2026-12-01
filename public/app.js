// Headcount Desk front end. No framework: hash routes, polling, small render functions.
const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const api = async (url, opts = {}) => {
  const r = await fetch(url, opts);
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `Request failed (${r.status})`);
  return j;
};
const fmtClock = (ms) => new Date(ms).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: false });
const fmtDur = (ms) => { if (ms <= 0) return '0:00'; const m = Math.floor(ms / 60000), s = Math.floor((ms % 60000) / 1000); return m >= 60 ? `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m` : `${m}:${String(s).padStart(2, '0')}`; };
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

const state = { status: null, runs: [], run: null, runId: null, tab: 'guests', filter: 'all', q: '', openMail: new Set(), drawerGuest: null, speed: 60, live: false, poll: null, busy: false };

function toast(msg, ms = 2600) { const t = $('#toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove('show'), ms); }

// ---------- guest status (live view) ----------
function guestStatus(g, run) {
  const s = g.state;
  if (run.status === 'closed' && g.final) {
    const map = { ATTENDING: ['ok', 'Attending'], DECLINED: [s.intent === 'unclear' ? 'warn' : 'bad', s.intent === 'unclear' ? 'Not attending · unclear' : s.optedOut ? 'Declined · opted out' : 'Declined'], WAITLISTED: ['vip', 'Waitlisted'], NO_REPLY: [g.vip ? 'bad' : '', g.vip ? 'No reply · escalated' : 'No reply'] };
    const [c, l] = map[g.final.status]; return { cls: c, label: l, key: g.final.status.toLowerCase() };
  }
  if (s.intent === 'no' || s.lockedDeclined) return { cls: 'bad', label: s.optedOut ? 'Opted out' : 'Declined', key: 'declined' };
  if (s.intent === 'yes') return g.seat === 'waitlisted' ? { cls: 'vip', label: 'Over capacity · waitlist', key: 'waitlisted' } : { cls: 'ok', label: 'Coming · seat held', key: 'attending' };
  if (s.intent === 'unclear') return { cls: 'warn', label: s.clarifications ? 'Unclear · asked once' : 'Unclear', key: 'unclear' };
  if (!s.invitedAt) return { cls: '', label: 'Not sent', key: 'awaiting' };
  return { cls: 'info', label: s.reminders ? `No reply · reminded ${s.reminders}×` : 'Invited', key: 'awaiting' };
}

// ---------- top bar + sidebar ----------
function renderPills() {
  const st = state.status; if (!st) return;
  const mail = st.mail.mode !== 'rehearsal'
    ? `<span class="pill ${st.mail.ok ? 'live' : 'warn'}" title="${esc(st.mail.why || (st.mail.testRecipient ? 'Every email goes to ' + st.mail.testRecipient : ''))}"><span class="dot"></span>Live email · ${st.mail.mode === 'resend' ? 'Resend' : 'Gmail'}${st.mail.testRecipient ? ' · test inbox' : ''}${st.mail.canReceive ? '' : ' · replies off'}</span>`
    : `<span class="pill ok" title="All emails stay inside this app. Set MAIL_MODE=resend or gmail in .env to send real email."><span class="dot"></span>Rehearsal mailbox</span>`;
  const ai = st.ai === 'gemini' ? `<span class="pill ok"><span class="dot"></span>Reader: AI + rules</span>` : `<span class="pill warn" title="Set GEMINI_API_KEY in .env to add the AI reader"><span class="dot"></span>Reader: rules only</span>`;
  $('#pills').innerHTML = mail + ai + `<span class="pill"><span class="dot" style="background:var(--brass)"></span>Never contacts the caterer</span>`;
}

function renderSide() {
  const el = $('#runList');
  if (!state.runs.length) { el.innerHTML = `<div class="empty-side">No events yet. Upload a roster to start.</div>`; return; }
  el.innerHTML = state.runs.map((r) => {
    const chip = r.status === 'running' ? `<span class="chip info">Live</span>` : r.status === 'closed' ? `<span class="chip ok">${r.total} final</span>` : r.status === 'quarantined' ? `<span class="chip bad">Blocked</span>` : `<span class="chip">${esc(r.status)}</span>`;
    return `<a class="run-item ${r.id === state.runId ? 'active' : ''}" href="#/run/${r.id}"><div class="r1"><span class="mono">${esc(r.event?.eventId || '—')}</span>${chip}</div><div class="r2">${esc(r.event?.eventName || r.fileName)}${r.mode !== 'rehearsal' ? ' · live' : ''}</div></a>`;
  }).join('');
}

async function refreshRuns() { state.runs = await api('/api/runs'); renderSide(); }
// On Vercel nothing runs between requests: while any event is open, this page's requests are what move it along.
setInterval(() => { if (!state.runId && state.runs.some((r) => r.status === 'running')) refreshRuns().catch(() => {}); }, 10000);

// ---------- new event page ----------
const SAMPLE_INFO = {
  '01': ['ok', 'Client dinner · 40 guests · 4 VIPs', 'capacity 50 · reminder 30 min · window 110 min'],
  '02': ['ok', 'Tight venue · 14 guests, 10 seats', 'shows VIP priority and the waitlist · window 40 min'],
  '03': ['bad', 'Broken: missing email, bad email, duplicate ID, no host', 'should be blocked, nothing sent'],
  '04': ['bad', 'Broken: no event sheet', 'should be blocked, nothing sent'],
  '05': ['bad', 'Broken: empty guest list', 'blocked; the host is emailed what is wrong'],
  '06': ['ok', 'Live smoke test · 3 guests', 'reminder 4 min · window 12 min · use with the test inbox'],
};

function renderNew() {
  state.runId = null; state.run = null; renderSide();
  const st = state.status || { samples: [], mail: { mode: 'rehearsal' } };
  const liveAvail = st.mail.mode !== 'rehearsal' && st.mail.ok;
  if (!liveAvail) state.live = false;
  const rehearsal = !state.live;
  const samples = st.samples.filter((f) => /^\d\d-/.test(f));
  $('#main').innerHTML = `
  <section class="hero">
    <div class="eyebrow">New event</div>
    <h1>Upload the guest list. Get a headcount you can trust.</h1>
    <p class="lede">The desk emails every guest, chases the quiet ones, reads replies like <i>"will bring my wife"</i> or <i>"maybe, let me check"</i>, seats VIPs first, and sends you one <b>Final headcount</b> email when the RSVP window closes.</p>
  </section>
  <div class="new-grid">
    <div>
      <label class="drop" id="drop" tabindex="0">
        <input type="file" id="file" accept=".xlsx" hidden>
        <span class="icon"><svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 16V4M7 9l5-5 5 5"/><path d="M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3"/></svg></span>
        <h3>Drop the event's .xlsx here</h3>
        <p>or click to choose a file · the guest sheet and the event sheet are found automatically</p>
        <div class="opts" onclick="event.preventDefault()">
          ${liveAvail ? `<span>Mailbox</span><div class="seg" id="modeSeg"><button type="button" data-live="0" class="${rehearsal ? 'on' : ''}">Rehearsal</button><button type="button" data-live="1" class="${rehearsal ? '' : 'on'}">Live email</button></div>` : ''}
          ${rehearsal ? `<span>Rehearsal clock</span><div class="seg" id="speedSeg">${[[1, 'Real time'], [60, '1 sec = 1 min'], [300, '1 sec = 5 min']].map(([v, l]) => `<button type="button" data-speed="${v}" class="${state.speed === v ? 'on' : ''}">${l}</button>`).join('')}</div>` : (st.mail.testRecipient ? `<span class="chip warn">Live test: every email goes to ${esc(st.mail.testRecipient)}</span>` : `<span class="chip bad">Live: real emails go to real guests</span>`)}
        </div>
      </label>
      <div class="how">
        ${[['Check', 'Missing sheet, empty list, guest without email, no host email? You get told, and no guest is emailed.'], ['Invite & chase', 'One invite, then up to 2 reminders at the event\'s gap. Declined or "leave me alone" means never emailed again.'], ['Read & seat', 'Every reply is read, then read back to the guest so they can correct it. VIPs first, then reply order.'], ['Report', 'One "Final headcount" email to the host, plus an ESCALATION for each VIP who didn\'t reply.']].map(([b, p], i) => `<div class="card step"><div class="num">${i + 1}</div><b>${b}</b><p>${p}</p></div>`).join('')}
      </div>
    </div>
    <div>
      <div class="card card-pad">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;margin-bottom:12px">
          <div><b>Try a sample roster</b><div class="muted" style="font-size:12.5px">${rehearsal ? 'Runs in the rehearsal mailbox; you play the guests' : 'Careful: live mode'}</div></div>
          <a class="btn small" href="/template.xlsx">Template ↓</a>
        </div>
        <div class="samples">${samples.map((f) => { const k = f.slice(0, 2); const [c, t, s] = SAMPLE_INFO[k] || ['ok', f, '']; return `<button class="sample" data-sample="${esc(f)}"><span class="tag ${c}">${c === 'ok' ? 'VALID' : 'BROKEN'}</span><span><b>${esc(t)}</b><small>${esc(s)}</small></span></button>`; }).join('')}</div>
      </div>
    </div>
  </div>
  <div class="card rules">
    <div><b>Capacity includes plus-ones</b>Anyone a guest brings takes a seat. A party gets all its seats or none.</div>
    <div><b>Unclear gets one question</b>"Maybe" gets one clarifying email. Still unclear at close means counted as not attending.</div>
    <div><b>The caterer is unreachable</b>Emails can only go to guests on the roster and the host. You forward the count.</div>
  </div>`;

  const drop = $('#drop'), file = $('#file');
  drop.addEventListener('click', (e) => { if (e.target.closest('.opts')) return; file.click(); });
  drop.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); file.click(); } });
  ['dragenter', 'dragover'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('over'); }));
  ['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove('over'); }));
  drop.addEventListener('drop', (e) => { const f = e.dataTransfer.files[0]; if (f) upload(f); });
  file.addEventListener('change', () => file.files[0] && upload(file.files[0]));
  $('#modeSeg')?.addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; e.stopPropagation(); state.live = b.dataset.live === '1'; renderNew(); });
  $('#speedSeg')?.addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; e.stopPropagation(); state.speed = Number(b.dataset.speed); renderNew(); });
  document.querySelectorAll('.sample').forEach((b) => b.addEventListener('click', () => upload(null, b.dataset.sample)));
}

async function upload(file, sample) {
  if (state.busy) return;
  if (state.live && !confirm(state.status.mail.testRecipient ? `Live test: real emails will go to ${state.status.mail.testRecipient} (not to guests). Continue?` : 'Live mode: this will email real guests now. Continue?')) return;
  state.busy = true; toast(sample ? 'Starting sample event…' : `Reading ${file.name}…`);
  try {
    const url = `/api/runs?speed=${state.speed}${state.live ? '&mode=live' : ''}${sample ? `&sample=${encodeURIComponent(sample)}` : ''}`;
    const run = await api(url, { method: 'POST', headers: { 'x-file-name': encodeURIComponent(file?.name || sample) }, body: file || undefined });
    await refreshRuns();
    location.hash = `#/run/${run.id}`;
    toast(run.status === 'quarantined' ? 'Roster blocked: nothing was sent to guests' : `Invites sent to ${run.guestCount} guests`);
  } catch (e) { toast(e.message, 5000); }
  finally { state.busy = false; }
}

// ---------- run page ----------
function mountRun() {
  $('#main').innerHTML = `<div id="rHead"></div><div id="rKpis"></div><div id="rTabs"></div>
    <div id="rToolbar" class="panel"></div><div id="rPanel"></div>`;
}

function renderRun() {
  const run = state.run; if (!run) return;
  if (run.status === 'quarantined') return renderQuarantine(run);
  renderHead(run); renderKpis(run); renderTabs(run); renderToolbar(run); renderPanel(run);
  if (state.drawerGuest) renderDrawer(true);
}

function renderHead(run) {
  const ev = run.event;
  const left = run.closesAt - run.now;
  const total = run.closesAt - run.startedAt;
  const pct = run.status === 'closed' ? 100 : Math.min(100, Math.max(0, ((run.now - run.startedAt) / total) * 100));
  const statusChip = run.status === 'closed' ? '<span class="chip ok">Closed · report sent</span>' : run.status === 'running' ? '<span class="chip info">RSVP window open</span>' : `<span class="chip">${esc(run.status)}</span>`;
  const rehearsal = run.mode === 'rehearsal';
  $('#rHead').innerHTML = `<div class="run-head">
    <div>
      <div class="eyebrow">[${esc(ev.eventId)}] · ${rehearsal ? 'Rehearsal' : 'Live'}</div>
      <h1>${esc(ev.eventName || ev.eventId)}</h1>
      <div class="meta">${statusChip}<span>👥 ${plural(run.guestCount, 'guest')}</span><span>🪑 ${ev.capacity} seats</span><span>✉️ host ${esc(ev.hostEmail)}</span><span>⏱ reminders every ${ev.reminderMinutes} min, max 2</span></div>
    </div>
    <div class="card clock">
      <div class="ring" style="--p:${pct.toFixed(1)}"><span>${Math.round(pct)}%</span></div>
      <div>
        <div class="lbl">${run.status === 'closed' ? 'Closed at' : 'Window closes in'}</div>
        <div class="big">${run.status === 'closed' ? fmtClock(run.closedAt) : fmtDur(left)}</div>
        <div class="lbl">opened ${fmtClock(run.startedAt)} · closes ${fmtClock(run.closesAt)}${rehearsal && run.speed > 1 ? ` · 1 sec = ${run.speed / 60} min` : ''}</div>
        ${rehearsal && run.status === 'running' ? `<div class="clock-ctl">
          <div class="seg" id="runSpeed">${[[1, '1×'], [60, '60×'], [300, '300×']].map(([v, l]) => `<button data-speed="${v}" class="${run.speed === v ? 'on' : ''}">${l}</button>`).join('')}</div>
          <button class="btn small" id="skipRem" title="Jump the clock to the next reminder">⏭ Next reminder</button>
          <button class="btn small brass" id="skipClose" title="Jump the clock to the end of the RSVP window">⏩ Close now</button>
        </div>` : ''}
      </div>
    </div>
  </div>`;
  $('#runSpeed')?.addEventListener('click', async (e) => { const b = e.target.closest('button'); if (!b) return; state.run = await api(`/api/runs/${run.id}/speed`, { method: 'POST', body: JSON.stringify({ speed: Number(b.dataset.speed) }) }); renderRun(); });
  $('#skipRem')?.addEventListener('click', async () => { state.run = await api(`/api/runs/${run.id}/skip`, { method: 'POST', body: JSON.stringify({ toNextReminder: true }) }); renderRun(); toast('Clock moved to the next reminder'); });
  $('#skipClose')?.addEventListener('click', async () => { if (!confirm('Close the RSVP window now and send the final headcount to the host?')) return; state.run = await api(`/api/runs/${run.id}/skip`, { method: 'POST', body: JSON.stringify({ toClose: true }) }); await refreshRuns(); state.tab = 'report'; renderRun(); toast('Window closed. Final headcount sent to the host.'); });
}

function counts(run) {
  const c = { attending: 0, declined: 0, waitlisted: 0, unclear: 0, awaiting: 0, no_reply: 0, replied: 0, vipSeats: 0, seatSeats: 0, overflow: 0 };
  for (const g of run.guests) {
    const k = guestStatus(g, run).key; c[k] = (c[k] || 0) + 1;
    if (g.state.replied) c.replied++;
    if (run.status === 'closed' && g.state.intent === 'unclear' && !g.state.lockedDeclined) c.unclear++;
    if (g.state.intent === 'yes' && !g.state.lockedDeclined) {
      const n = 1 + (g.state.plusOnes || 0);
      if (g.seat === 'seated') { if (g.vip) c.vipSeats += n; else c.seatSeats += n; } else c.overflow += n;
    }
  }
  return c;
}

function renderKpis(run) {
  const c = counts(run); const cap = run.event.capacity;
  const scale = Math.max(cap, c.vipSeats + c.seatSeats + c.overflow);
  const w = (n) => `${Math.min(100, (n / scale) * 100).toFixed(2)}%`;
  const closed = run.status === 'closed';
  const vipSilent = run.guests.filter((g) => g.vip && !g.state.replied).length;
  $('#rKpis').innerHTML = `<div class="kpis">
    <div class="card kpi">
      <div class="k">${closed ? 'Final headcount (incl. plus-ones)' : 'Headcount so far (incl. plus-ones)'}</div>
      <div class="v">${run.total} <small>of ${cap} seats</small></div>
      <div class="meter"><i class="vip" style="width:${w(c.vipSeats)}"></i><i class="seat" style="width:${w(c.seatSeats)}"></i>${c.overflow ? `<i class="over" style="width:${w(c.overflow)}"></i>` : ''}</div>
      <div class="legend"><span><i style="background:var(--vip)"></i>VIP seats ${c.vipSeats}</span><span><i style="background:var(--basil-2)"></i>Others ${c.seatSeats}</span><span><i style="background:var(--panel-2);border:1px solid var(--line-2)"></i>Free ${run.free}</span>${c.overflow ? `<span><i style="background:var(--bad)"></i>Over capacity ${c.overflow}</span>` : ''}</div>
    </div>
    <div class="card kpi"><div class="k">Replies</div><div class="v">${c.replied}<small>/${run.guestCount}</small></div><div class="s">${c.awaiting + (c.no_reply || 0)} ${closed ? 'never replied' : 'still quiet'}</div></div>
    <div class="card kpi"><div class="k">Attending guests</div><div class="v">${c.attending}</div><div class="s">${c.declined} declined</div></div>
    <div class="card kpi"><div class="k">Waitlist</div><div class="v">${c.waitlisted}</div><div class="s">${c.unclear} unclear${c.unclear ? (closed ? ', counted as not attending' : ' (asked once)') : ''}</div></div>
    <div class="card kpi"><div class="k">VIPs silent</div><div class="v" style="${vipSilent ? 'color:var(--bad)' : ''}">${vipSilent}</div><div class="s">${closed ? (vipSilent ? 'escalated to host' : 'all VIPs answered') : 'escalate at close'}</div></div>
  </div>`;
}

function renderTabs(run) {
  const sent = run.outbox.filter((m) => m.status === 'sent').length;
  const tabs = [['guests', 'Guests', run.guestCount], ['emails', 'Emails', sent], ['activity', 'Activity', run.log.length], ['report', run.status === 'closed' ? 'Final report' : 'Report preview', null]];
  $('#rTabs').innerHTML = `<div class="tabs" role="tablist">${tabs.map(([k, l, n]) => `<button class="tab ${state.tab === k ? 'on' : ''}" data-tab="${k}" role="tab">${l}${n !== null ? `<span class="n">${n}</span>` : ''}</button>`).join('')}
    <span style="flex:1"></span><button class="btn ghost small danger" id="delRun" title="Remove this event from the desk">Delete</button></div>`;
  $('#rTabs').querySelectorAll('.tab').forEach((b) => b.addEventListener('click', () => { state.tab = b.dataset.tab; renderRun(); }));
  $('#delRun').addEventListener('click', async () => { if (!confirm(`Delete ${run.event.eventId} from the desk? This removes its log and emails from this app.`)) return; await api(`/api/runs/${run.id}`, { method: 'DELETE' }); await refreshRuns(); location.hash = '#/'; });
}

function renderToolbar(run) {
  const el = $('#rToolbar');
  if (state.tab !== 'guests') { el.innerHTML = ''; el.dataset.for = ''; return; }
  const c = counts(run);
  const f = [['all', 'All', run.guestCount], ['attending', 'Attending', c.attending], ['awaiting', run.status === 'closed' ? 'No reply' : 'Awaiting', c.awaiting + (c.no_reply || 0)], ['unclear', 'Unclear', c.unclear], ['waitlisted', 'Waitlist', c.waitlisted], ['declined', 'Declined', c.declined], ['vip', 'VIP', run.guests.filter((g) => g.vip).length]];
  const filtersHtml = f.map(([k, l, n]) => `<button data-f="${k}" class="${state.filter === k ? 'on' : ''}">${l} · ${n}</button>`).join('');
  if (el.dataset.for === run.id) { $('#filters').innerHTML = filtersHtml; return; }
  el.dataset.for = run.id;
  el.innerHTML = `<div class="toolbar"><input class="search" id="q" placeholder="Search name, ID or email" value="${esc(state.q)}" aria-label="Search guests"><div class="filters" id="filters">${filtersHtml}</div></div>`;
  $('#q').addEventListener('input', (e) => { state.q = e.target.value; renderPanel(state.run); });
  $('#filters').addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; state.filter = b.dataset.f; renderToolbar(state.run); renderPanel(state.run); });
}

function lastSaid(g) {
  const r = g.state.replies[g.state.replies.length - 1];
  if (!r) return '<span class="muted">—</span>';
  const read = r.read.intent === 'yes' ? `coming${r.read.plusOnes ? ` +${r.read.plusOnes}` : ', alone'}` : r.read.intent === 'no' ? 'not coming' : 'unclear';
  return `<q>${esc(r.text.replace(/\s+/g, ' ').slice(0, 90))}${r.text.length > 90 ? '…' : ''}</q><span class="arrow">→</span><b>${read}</b>${r.read.optOut ? ' · <span class="chip warn">stop emailing</span>' : ''}`;
}

function renderPanel(run) {
  const el = $('#rPanel');
  if (state.tab === 'guests') {
    const q = state.q.trim().toLowerCase();
    const rows = run.guests.filter((g) => {
      const k = guestStatus(g, run).key;
      if (state.filter === 'vip' && !g.vip) return false;
      if (!['all', 'vip'].includes(state.filter) && !(k === state.filter || (state.filter === 'awaiting' && k === 'no_reply'))) return false;
      return !q || `${g.id} ${g.name} ${g.email}`.toLowerCase().includes(q);
    });
    el.innerHTML = `<div class="card table-wrap"><table><thead><tr><th>ID</th><th>Guest</th><th>Status</th><th>Seats</th><th>Dietary</th><th>Latest reply → how we read it</th><th>Contact</th></tr></thead><tbody>
      ${rows.map((g) => { const st = guestStatus(g, run); const s = g.state; const seats = run.status === 'closed' ? g.final.count : s.intent === 'yes' && !s.lockedDeclined ? 1 + (s.plusOnes || 0) : 0;
        return `<tr data-g="${esc(g.id)}"><td class="id">${esc(g.id)}</td><td><div class="nm">${esc(g.name || '—')} ${g.vip ? '<span class="chip vip">VIP</span>' : ''}</div><div class="em">${esc(g.email)}</div></td>
        <td><span class="chip ${st.cls}">${esc(st.label)}</span>${s.flags.length ? ' <span class="chip warn" title="Needs the host\'s attention">⚑</span>' : ''}</td>
        <td class="party">${seats || '<span class="muted">0</span>'}</td>
        <td><div class="diet">${(s.intent === 'yes' ? s.dietary : []).map((d) => `<span>${d.count}× ${esc(d.label)}</span>`).join('') || '<span class="muted" style="background:none;padding:0">—</span>'}</div></td>
        <td class="said">${lastSaid(g)}</td>
        <td class="contact">${s.invitedAt ? '✉' : ''}${'↻'.repeat(s.reminders)}${s.clarifications ? ' ?' : ''}${s.optedOut ? ' ⛔' : ''}</td></tr>`; }).join('') || `<tr><td colspan="7" class="empty">No guests match.</td></tr>`}
      </tbody></table></div>
      <p class="muted" style="font-size:12px;margin-top:8px">Contact: ✉ invite · ↻ reminder (max 2) · ? clarifying email (max 1) · ⛔ asked not to be emailed. ${run.mode === 'rehearsal' && run.status === 'running' ? '<b>Click any guest to reply as them.</b>' : 'Click a guest to see their thread.'}</p>`;
    el.querySelectorAll('tbody tr[data-g]').forEach((tr) => tr.addEventListener('click', () => openDrawer(tr.dataset.g)));
  } else if (state.tab === 'emails') {
    const mails = [...run.outbox].reverse();
    el.innerHTML = `<div class="card">${mails.map((m) => `<details class="mail" data-k="${esc(m.key)}" ${state.openMail.has(m.key) ? 'open' : ''}><summary><span class="time">${fmtClock(m.at)}</span><span class="kind ${m.status === 'blocked' ? 'blocked' : m.kind}">${m.status === 'blocked' ? 'blocked' : m.kind}</span><span class="subj">${esc(m.subject)}</span><span class="to">${esc(m.to)}${m.status === 'failed' ? ' · <b style="color:var(--bad)">failed</b>' : ''}</span></summary><pre>${m.status === 'blocked' ? `BLOCKED: ${esc(m.error)}\n\n` : ''}${m.status === 'failed' ? `FAILED: ${esc(m.error)}\n\n` : ''}To: ${esc(m.to)}\nSubject: ${esc(m.subject)}\n\n${esc(m.body)}</pre></details>`).join('') || '<div class="empty">No emails yet.</div>'}</div>`;
    el.querySelectorAll('details').forEach((d) => d.addEventListener('toggle', () => (d.open ? state.openMail.add(d.dataset.k) : state.openMail.delete(d.dataset.k))));
  } else if (state.tab === 'activity') {
    el.innerHTML = `<div class="card feed">${[...run.log].reverse().map((e) => `<div class="ev ${esc(e.type)}"><span class="t">${fmtClock(e.at)}</span><span class="b"></span><span>${esc(e.text)}</span></div>`).join('')}</div>`;
  } else if (state.tab === 'report') {
    renderReport(run, el);
  }
}

function renderReport(run, el) {
  const closed = run.status === 'closed';
  const esc8 = run.outbox.filter((m) => m.kind === 'escalation' && m.status === 'sent');
  const body = closed ? run.report.body : previewBody(run);
  const subject = closed ? run.report.subject : `[${run.event.eventId}] Final headcount`;
  const maxD = Math.max(1, ...run.dietary.map((d) => d.count));
  el.innerHTML = `<div class="report-grid">
    <div class="card report"><div class="head"><div><b>${closed ? 'Sent to' : 'Will be sent to'} ${esc(run.event.hostEmail)}</b><div class="muted mono" style="font-size:12.5px">Subject: ${esc(subject)}</div></div>
      <div style="display:flex;gap:6px"><button class="btn small" id="copyRep">Copy</button>${closed ? `<a class="btn small" href="/api/runs/${run.id}/report.txt" target="_blank" rel="noopener">.txt</a>` : ''}</div></div>
      <pre id="repBody">${esc(body)}</pre></div>
    <div class="stat-list">
      ${!closed ? `<div class="card card-pad"><span class="chip brass">Preview</span><p style="margin:8px 0 0;color:var(--ink-2);font-size:13.5px">This is what the host would get if the window closed now. It is sent automatically at ${fmtClock(run.closesAt)}.</p></div>` : ''}
      <div class="card card-pad"><b>Dietary (attending only)</b><div style="display:flex;flex-direction:column;gap:8px;margin-top:12px">${run.dietary.length ? run.dietary.map((d) => `<div class="bar-row"><span>${esc(d.label)}</span><span class="bar"><i style="width:${(d.count / maxD) * 100}%"></i></span><b>${d.count}</b></div>`).join('') + `<div class="bar-row muted"><span>No requirement</span><span></span><b>${run.noRequirement}</b></div>` : '<span class="muted">None reported yet</span>'}</div></div>
      <div class="card card-pad"><b>Escalations</b><div style="margin-top:8px;font-size:13.5px;color:var(--ink-2)">${closed ? (esc8.length ? esc8.map((m) => `<div style="margin-top:6px"><span class="kind escalation">sent</span> <span class="mono">${esc(m.subject)}</span></div>`).join('') : 'None: every VIP replied.') : `${run.guests.filter((g) => g.vip && !g.state.replied).map((g) => `<span class="chip vip">${esc(g.id)}</span>`).join(' ') || 'No silent VIPs right now.'}${run.guests.some((g) => g.vip && !g.state.replied) ? '<div class="muted" style="margin-top:6px;font-size:12.5px">These VIPs will get an ESCALATION email at close if they stay silent.</div>' : ''}`}</div></div>
      <div class="card card-pad" style="font-size:13px;color:var(--ink-2)"><b style="color:var(--ink)">Who forwards it?</b><br>The host. The desk can only email guests on this roster and the host, so the caterer never gets a number nobody checked.</div>
    </div></div>`;
  $('#copyRep').addEventListener('click', () => { navigator.clipboard.writeText(`Subject: ${subject}\n\n${body}`).then(() => toast('Report copied')); });
}

function previewBody(run) {
  const lines = run.guests.map((g) => `${g.id} | ${g.final.status} | ${g.final.count}`);
  return [...lines, '', `Total headcount (including plus-ones): ${run.total}`, '', 'Dietary requirements:', ...(run.dietary.length ? run.dietary.map((d) => `${d.label}: ${d.count}`) : ['None reported']), ...(run.dietary.length ? [`No requirement: ${run.noRequirement}`] : [])].join('\n');
}

function renderQuarantine(run) {
  const errs = run.issues.filter((i) => i.level === 'error'), warns = run.issues.filter((i) => i.level === 'warning');
  const mail = run.outbox.find((m) => m.kind === 'quarantine');
  $('#main').innerHTML = `<div class="eyebrow">[${esc(run.event?.eventId || 'no event ID')}] · ${esc(run.fileName)}</div>
  <h1 style="font-size:30px;margin:4px 0 18px">${esc(run.event?.eventName || 'Roster could not be used')}</h1>
  <div class="card quar">
    <div class="top-band"><svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><path d="M4.9 4.9l14.2 14.2"/></svg>
      <div><h2>Blocked. Nothing was sent to any guest.</h2><div style="font-size:13.5px">${plural(errs.length, 'problem')} to fix${warns.length ? `, ${plural(warns.length, 'warning')}` : ''}. Fix the file and upload it again.</div></div></div>
    ${run.issues.map((i) => `<div class="issue ${i.level}"><span class="ico">${i.level === 'error' ? '✕' : '!'}</span><span class="where">${esc(i.where)}</span><span>${esc(i.message)}</span></div>`).join('')}
  </div>
  <div class="card" style="margin-top:16px">${mail ? `<details class="mail" open><summary><span class="time">${fmtClock(mail.at)}</span><span class="kind quarantine">to host</span><span class="subj">${esc(mail.subject)}</span><span class="to">${esc(mail.to)}</span></summary><pre>${esc(mail.body)}</pre></details>` : `<div class="card-pad muted">The file has no valid host email, so these problems are only shown here. No email was sent to anyone.</div>`}</div>
  <div style="display:flex;gap:8px;margin-top:16px"><a class="btn primary" href="#/">Upload a fixed file</a><a class="btn" href="/template.xlsx">Download the template</a><button class="btn ghost danger" id="delQ">Delete</button></div>`;
  $('#delQ').addEventListener('click', async () => { await api(`/api/runs/${run.id}`, { method: 'DELETE' }); await refreshRuns(); location.hash = '#/'; });
}

// ---------- guest drawer ----------
const QUICK = ['Yes, will bring my wife', 'Maybe, let me check', "Yes! Just me. I'm vegetarian", 'Sorry, can\'t make it', 'Count me in with my wife and two kids, we\'re all veg', 'Please stop emailing me', 'We\'ll be there', 'Yes, +1, one Jain and one gluten-free', 'Actually I can\'t come anymore'];

function openDrawer(id) {
  state.drawerGuest = id;
  renderDrawer(false);
  $('#drawer').classList.add('open'); $('#drawer').setAttribute('aria-hidden', 'false'); $('#scrim').hidden = false;
  setTimeout(() => $('#replyText')?.focus(), 230);
}
function closeDrawer() { state.drawerGuest = null; $('#drawer').classList.remove('open'); $('#drawer').setAttribute('aria-hidden', 'true'); $('#scrim').hidden = true; }

function renderDrawer(refresh) {
  const run = state.run; const g = run?.guests.find((x) => x.id === state.drawerGuest); if (!g) return;
  const s = g.state; const st = guestStatus(g, run);
  const canReply = run.mode === 'rehearsal';
  const thread = [
    ...run.outbox.filter((m) => m.guestId === g.id).map((m) => ({ at: m.at, out: true, m })),
    ...s.replies.map((r) => ({ at: r.at, out: false, r })),
  ].sort((a, b) => a.at - b.at);
  const threadHtml = thread.map((x) => x.out
    ? `<div class="bubble out"><div class="bt"><span class="kind ${x.m.status === 'blocked' ? 'blocked' : x.m.kind}">${x.m.status === 'blocked' ? 'blocked' : x.m.kind}</span>${fmtClock(x.at)}</div><b style="font-size:13px">${esc(x.m.subject)}</b>${x.m.status === 'blocked' ? `<div class="read">Not sent: ${esc(x.m.error)}</div>` : ''}</div>`
    : `<div class="bubble in"><div class="bt">${esc(g.email)} · ${fmtClock(x.at)}</div>${esc(x.r.text)}<div class="read"><b>Read as:</b> ${x.r.read.intent === 'yes' ? `coming, ${x.r.read.plusOnes ? `+${x.r.read.plusOnes}` : 'alone'}` : x.r.read.intent === 'no' ? 'not coming' : 'unclear'}${x.r.read.dietary?.length ? ` · ${x.r.read.dietary.map((d) => `${d.count} ${esc(d.label)}`).join(', ')}` : ''}${x.r.read.optOut ? ' · <b>stop emailing</b>' : ''}<br>${x.r.read.notes?.length ? `<span class="muted">${esc(x.r.read.notes.join(' · '))}</span><br>` : ''}<span class="muted" style="font-size:11.5px">${esc(x.r.read.readers || '')}</span></div></div>`).join('');

  const body = `<div class="facts">
      <div class="fact"><div class="k">Status</div><div class="v"><span class="chip ${st.cls}">${esc(st.label)}</span></div></div>
      <div class="fact"><div class="k">Seats</div><div class="v mono">${s.intent === 'yes' && !s.lockedDeclined ? 1 + (s.plusOnes || 0) : 0}</div></div>
      <div class="fact"><div class="k">Contacted</div><div class="v" style="font-size:13px">invite${s.reminders ? ` + ${s.reminders} reminder${s.reminders > 1 ? 's' : ''}` : ''}${s.clarifications ? ' + 1 question' : ''}</div></div>
    </div>
    ${s.flags.length ? `<div class="flags"><b>⚑ For the host:</b><br>${s.flags.map(esc).join('<br>')}</div>` : ''}
    <div class="sec-t">Thread</div><div class="thread" id="thread">${threadHtml || '<span class="muted">Nothing sent yet.</span>'}</div>`;

  if (refresh) { const b = $('#drawerBody'); if (b) { b.innerHTML = body; const facts = $('#dTitleChip'); if (facts) facts.innerHTML = `<span class="chip ${st.cls}">${esc(st.label)}</span>`; } return; }

  $('#drawer').innerHTML = `<div class="dh"><div><div class="eyebrow">${esc(g.id)} ${g.vip ? '· VIP' : ''}</div><h2>${esc(g.name || g.email)}</h2><div class="muted" style="font-size:13px">${esc(g.email)}</div></div><button class="btn ghost" id="dClose" aria-label="Close">✕</button></div>
    <div class="db"><div id="drawerBody">${body}</div>
    ${canReply ? `<div class="compose"><div class="sec-t">Reply as ${esc(g.name?.split(' ')[0] || g.id)} (rehearsal)</div>
      <div class="quick">${QUICK.map((q) => `<button data-q="${esc(q)}">${esc(q)}</button>`).join('')}</div>
      <textarea id="replyText" placeholder="Type the guest's reply in their own words…"></textarea>
      <div style="display:flex;justify-content:space-between;align-items:center;margin-top:8px;gap:8px"><span class="muted" style="font-size:12px">${run.status === 'closed' ? 'Window closed: a reply now is noted for the host, not counted.' : 'The reply goes through the same reader as real email.'}</span><button class="btn primary" id="sendReply">Send reply</button></div></div>` : `<p class="muted" style="font-size:12.5px;margin-top:18px">Live event: replies arrive by email and show up here within about 20 seconds.</p>`}
    </div>`;
  $('#dClose').addEventListener('click', closeDrawer);
  $('#drawer').querySelectorAll('.quick button').forEach((b) => b.addEventListener('click', () => { $('#replyText').value = b.dataset.q; $('#replyText').focus(); }));
  $('#sendReply')?.addEventListener('click', sendReply);
  $('#replyText')?.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) sendReply(); });
}

async function sendReply() {
  const ta = $('#replyText'); const text = ta.value.trim(); if (!text) return;
  const btn = $('#sendReply'); btn.disabled = true; btn.innerHTML = '<span class="spin"></span> Reading…';
  try {
    const r = await api(`/api/runs/${state.run.id}/reply`, { method: 'POST', body: JSON.stringify({ guestId: state.drawerGuest, text }) });
    state.run = r.run; ta.value = '';
    const rd = r.entry.read;
    toast(rd ? `Read as: ${rd.intent === 'yes' ? `coming${rd.plusOnes ? ` +${rd.plusOnes}` : ', alone'}` : rd.intent === 'no' ? 'not coming' : 'unclear → clarifying email'}${rd.optOut ? ' · will not email again' : ''}` : 'Noted');
    renderRun();
  } catch (e) { toast(e.message, 4000); }
  finally { btn.disabled = false; btn.textContent = 'Send reply'; }
}

$('#scrim').addEventListener('click', closeDrawer);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && state.drawerGuest) closeDrawer(); });
$('#newBtn').addEventListener('click', () => { location.hash = '#/'; });

// ---------- routing + polling ----------
async function loadRun(id, first) {
  try {
    const run = await api(`/api/runs/${id}`);
    const prevStatus = state.run?.status;
    state.run = run;
    if (first) { mountRun(); state.tab = run.status === 'closed' ? 'report' : 'guests'; state.filter = 'all'; state.q = ''; }
    renderRun();
    if (prevStatus && prevStatus !== run.status) { refreshRuns(); if (run.status === 'closed') toast('RSVP window closed. Final headcount sent to the host.'); }
  } catch (e) { $('#main').innerHTML = `<div class="empty">${esc(e.message)} · <a href="#/">back</a></div>`; state.runId = null; }
}

async function route() {
  clearInterval(state.poll); closeDrawer();
  const m = location.hash.match(/^#\/run\/([a-f0-9]+)/);
  if (m) {
    state.runId = m[1]; renderSide();
    await loadRun(m[1], true);
    state.poll = setInterval(() => { if (state.run && ['running', 'closing'].includes(state.run.status)) loadRun(state.runId); else if (state.run && state.run.mode !== 'rehearsal' && state.run.status === 'closed') { /* nothing more to poll */ } }, 1500);
  } else renderNew();
}

(async function init() {
  try { state.status = await api('/api/status'); } catch { state.status = null; }
  renderPills();
  await refreshRuns();
  window.addEventListener('hashchange', route);
  route();
})();
