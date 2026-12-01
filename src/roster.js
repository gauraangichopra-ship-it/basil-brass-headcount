// Reads one event's Excel roster and checks that it makes sense.
// Nothing is sent to guests unless validate() returns no errors.
import ExcelJS from 'exceljs';

const EMAIL_RE = /^[^\s@<>()",;]+@[^\s@<>()",;]+\.[a-z]{2,}$/i;

// Header synonyms: sheets and columns are found by what they contain, not by exact names.
const GUEST_COLS = {
  id: ['guest id', 'guestid', 'id', 'guest no', 'guest number', 'guest code'],
  name: ['name', 'guest name', 'full name'],
  email: ['email', 'e-mail', 'email address', 'mail', 'guest email'],
  vip: ['vip', 'is vip', 'vip?', 'vip (yes/no)', 'vip status'],
};
const EVENT_COLS = {
  eventId: ['event id', 'eventid', 'event code', 'id'],
  eventName: ['event name', 'name', 'event', 'event title'],
  capacity: ['venue capacity', 'capacity', 'max capacity', 'seats'],
  hostEmail: ['host email', 'email of the host', 'host', 'report to', 'host e-mail', 'report email'],
  reminderMinutes: ['reminder', 'reminder minutes', 'minutes before reminder', 'reminder gap', 'reminder after', 'wait before reminder'],
  windowMinutes: ['rsvp window', 'window', 'rsvp window minutes', 'rsvp close', 'window closes', 'close after', 'minutes until close'],
};

const norm = (s) => String(s ?? '').toLowerCase().replace(/\(.*?\)/g, ' ').replace(/[_\-:]+/g, ' ').replace(/\s+/g, ' ').trim();

function cellText(v) {
  if (v === null || v === undefined) return '';
  if (typeof v === 'object') {
    if (v.text !== undefined) return String(v.text).trim();             // hyperlink
    if (v.richText) return v.richText.map((r) => r.text).join('').trim();
    if (v.result !== undefined) return String(v.result).trim();          // formula
    if (v instanceof Date) return v.toISOString();
    if (v.hyperlink) return String(v.hyperlink).replace(/^mailto:/i, '').trim();
  }
  return String(v).trim();
}

function matchColumn(header, synonyms) {
  const h = norm(header);
  if (!h) return -1;
  // exact first, then "contains" (longest synonym wins), so "host email" never matches "email" wrongly
  let best = -1;
  synonyms.forEach((s, i) => { if (h === s) best = Math.max(best, 1000 - i); });
  if (best >= 0) return best;
  synonyms.forEach((s) => { if (s.length > 2 && h.includes(s)) best = Math.max(best, s.length); });
  return best;
}

function mapHeaders(headers, spec) {
  const map = {};
  for (const [key, syns] of Object.entries(spec)) {
    let bestCol = -1, bestScore = -1;
    headers.forEach((h, col) => {
      const sc = matchColumn(h, syns);
      if (sc > bestScore) { bestScore = sc; bestCol = col; }
    });
    if (bestScore >= 0) map[key] = bestCol;
  }
  return map;
}

function sheetRows(ws) {
  const rows = [];
  ws.eachRow({ includeEmpty: false }, (row) => {
    const vals = [];
    for (let c = 1; c <= Math.max(row.cellCount, ws.columnCount); c++) vals.push(cellText(row.getCell(c).value));
    if (vals.some((v) => v !== '')) rows.push(vals);
  });
  return rows;
}

// Finds the header row: the first row (within the top 6) that matches at least 2 expected columns.
function findTable(rows, spec, required) {
  for (let i = 0; i < Math.min(rows.length, 6); i++) {
    const map = mapHeaders(rows[i], spec);
    const hits = required.filter((k) => map[k] !== undefined).length;
    if (hits >= 2) return { headerRow: i, map, hits };
  }
  return null;
}

function parseBool(v) {
  const s = norm(v);
  if (['yes', 'y', 'true', '1', 'vip', '✓', 'x'].includes(s)) return true;
  if (['no', 'n', 'false', '0', '', '-'].includes(s)) return false;
  return null;
}

function parseNumber(v) {
  const s = String(v ?? '').replace(/,/g, '').replace(/(minutes?|mins?|guests?|seats?|people|pax)/gi, '').trim();
  if (s === '') return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : NaN;
}

export async function parseRosterBuffer(buffer, fileName = 'roster.xlsx') {
  const issues = [];
  const wb = new ExcelJS.Workbook();
  try {
    if (/\.csv$/i.test(fileName)) throw new Error('csv');
    await wb.xlsx.load(buffer);
  } catch {
    return { ok: false, roster: null, issues: [{ level: 'error', where: 'File', message: `"${fileName}" could not be opened as an Excel workbook (.xlsx). Please upload the Basil & Brass template saved as .xlsx.` }] };
  }

  let guestTable = null, eventTable = null;
  for (const ws of wb.worksheets) {
    const rows = sheetRows(ws);
    if (!rows.length) continue;
    const g = findTable(rows, GUEST_COLS, ['id', 'name', 'email', 'vip']);
    const e = findTable(rows, EVENT_COLS, ['eventId', 'capacity', 'hostEmail', 'reminderMinutes', 'windowMinutes']);
    const nameLooksEvent = /event|detail|setting/i.test(ws.name);
    const nameLooksGuest = /guest|roster|list|invite/i.test(ws.name);
    // An event table needs event-specific columns; prefer by sheet name on ties.
    const eScore = e ? e.hits + (nameLooksEvent ? 1 : 0) : -1;
    const gScore = g ? g.hits + (nameLooksGuest ? 1 : 0) : -1;
    if (e && eScore >= 3 && eScore >= gScore && !eventTable) eventTable = { ws, rows, ...e };
    else if (g && !guestTable && (g.map.email !== undefined || g.map.id !== undefined)) guestTable = { ws, rows, ...g };
  }

  if (!guestTable) issues.push({ level: 'error', where: 'Guests sheet', message: 'The guest sheet is missing. Expected a sheet with columns Guest ID, Name, Email and VIP.' });
  if (!eventTable) issues.push({ level: 'error', where: 'Event sheet', message: 'The event details sheet is missing. Expected a sheet with Event ID, Event Name, Venue Capacity, Host Email, Reminder (minutes) and RSVP Window (minutes).' });

  // ---------- Event ----------
  let event = null;
  if (eventTable) {
    const { rows, headerRow, map, ws } = eventTable;
    const data = rows.slice(headerRow + 1);
    for (const k of Object.keys(EVENT_COLS)) {
      if (map[k] === undefined) issues.push({ level: 'error', where: `Sheet "${ws.name}"`, message: `Column for ${labelOf(k)} is missing.` });
    }
    if (data.length === 0) issues.push({ level: 'error', where: `Sheet "${ws.name}"`, message: 'The event details row is empty.' });
    if (data.length > 1) issues.push({ level: 'warning', where: `Sheet "${ws.name}"`, message: `Found ${data.length} event rows; only the first one is used.` });
    const r = data[0] || [];
    const get = (k) => (map[k] === undefined ? '' : r[map[k]] ?? '');
    event = {
      eventId: get('eventId').trim(),
      eventName: get('eventName').trim(),
      capacity: parseNumber(get('capacity')),
      hostEmail: get('hostEmail').replace(/^mailto:/i, '').trim(),
      reminderMinutes: parseNumber(get('reminderMinutes')),
      windowMinutes: parseNumber(get('windowMinutes')),
    };
    if (data.length) {
      if (!event.eventId) issues.push({ level: 'error', where: 'Event', message: 'The event has no Event ID, so emails can\'t be tagged (for example [EV-01]).' });
      if (!event.eventName) issues.push({ level: 'warning', where: 'Event', message: 'The event has no name; the Event ID will be used in emails instead.' });
      if (!event.hostEmail) issues.push({ level: 'error', where: 'Event', message: 'The event has no host email, so there is nobody to send the final headcount to.' });
      else if (!EMAIL_RE.test(event.hostEmail)) issues.push({ level: 'error', where: 'Event', message: `The host email "${event.hostEmail}" is not a valid email address.` });
      if (event.capacity === null) issues.push({ level: 'error', where: 'Event', message: 'Venue capacity is empty.' });
      else if (!Number.isInteger(event.capacity) || event.capacity <= 0) issues.push({ level: 'error', where: 'Event', message: `Venue capacity "${get('capacity')}" must be a whole number above 0.` });
      if (event.reminderMinutes === null) issues.push({ level: 'error', where: 'Event', message: 'Minutes before a reminder is empty.' });
      else if (!(event.reminderMinutes > 0)) issues.push({ level: 'error', where: 'Event', message: `Minutes before a reminder "${get('reminderMinutes')}" must be a number above 0.` });
      if (event.windowMinutes === null) issues.push({ level: 'error', where: 'Event', message: 'RSVP window (minutes) is empty.' });
      else if (!(event.windowMinutes > 0)) issues.push({ level: 'error', where: 'Event', message: `RSVP window "${get('windowMinutes')}" must be a number above 0.` });
      if (event.reminderMinutes > 0 && event.windowMinutes > 0 && event.reminderMinutes >= event.windowMinutes)
        issues.push({ level: 'error', where: 'Event', message: `The reminder (${event.reminderMinutes} min) would go out after the RSVP window has closed (${event.windowMinutes} min). The reminder gap must be shorter than the window.` });
      if (event.windowMinutes > 120) issues.push({ level: 'warning', where: 'Event', message: `The RSVP window is ${event.windowMinutes} minutes, longer than the 2 hours the owner expects. It will still run as set.` });
    }
  }

  // ---------- Guests ----------
  const guests = [];
  if (guestTable) {
    const { rows, headerRow, map, ws } = guestTable;
    for (const k of ['id', 'email']) if (map[k] === undefined) issues.push({ level: 'error', where: `Sheet "${ws.name}"`, message: `Column for ${labelOf(k)} is missing.` });
    if (map.name === undefined) issues.push({ level: 'warning', where: `Sheet "${ws.name}"`, message: 'No Name column; guests will be greeted without a name.' });
    if (map.vip === undefined) issues.push({ level: 'warning', where: `Sheet "${ws.name}"`, message: 'No VIP column; nobody will be treated as a VIP.' });
    const data = rows.slice(headerRow + 1);
    const seenIds = new Map(), seenEmails = new Map();
    data.forEach((r, i) => {
      const rowNo = headerRow + 2 + i;
      const get = (k) => (map[k] === undefined ? '' : (r[map[k]] ?? '').trim());
      const id = get('id'), name = get('name'), email = get('email').replace(/^mailto:/i, ''), vipRaw = get('vip');
      if (!id && !name && !email) return;
      const label = id || name || `row ${rowNo}`;
      if (!id) issues.push({ level: 'error', where: `Guests row ${rowNo}`, message: `${name || 'A guest'} has no Guest ID.` });
      if (!email) issues.push({ level: 'error', where: `Guests row ${rowNo}`, message: `${label}${name && id ? ` (${name})` : ''} has no email address.` });
      else if (!EMAIL_RE.test(email)) issues.push({ level: 'error', where: `Guests row ${rowNo}`, message: `${label} has an invalid email "${email}".` });
      const vip = parseBool(vipRaw);
      if (vip === null) issues.push({ level: 'error', where: `Guests row ${rowNo}`, message: `${label}: VIP value "${vipRaw}" should be Yes or No.` });
      if (id) {
        if (seenIds.has(id.toUpperCase())) issues.push({ level: 'error', where: `Guests row ${rowNo}`, message: `Guest ID ${id} appears twice (rows ${seenIds.get(id.toUpperCase())} and ${rowNo}).` });
        else seenIds.set(id.toUpperCase(), rowNo);
      }
      if (email) {
        const e = email.toLowerCase();
        if (seenEmails.has(e)) issues.push({ level: 'error', where: `Guests row ${rowNo}`, message: `${email} is used by two guests (${seenEmails.get(e)} and ${label}). Replies couldn't be told apart.` });
        else seenEmails.set(e, label);
        if (event?.hostEmail && e === event.hostEmail.toLowerCase()) issues.push({ level: 'warning', where: `Guests row ${rowNo}`, message: `${label} has the host's own email address.` });
      }
      guests.push({ id, name, email, vip: vip === true, row: rowNo });
    });
    if (guests.length === 0) issues.push({ level: 'error', where: `Sheet "${ws.name}"`, message: 'The guest list is empty.' });
    if (event?.capacity > 0 && guests.length > 0 && guests.filter((g) => g.vip).length > event.capacity)
      issues.push({ level: 'warning', where: 'Guests', message: `There are more VIPs (${guests.filter((g) => g.vip).length}) than seats (${event.capacity}).` });
  }

  const errors = issues.filter((i) => i.level === 'error');
  return { ok: errors.length === 0, roster: { event, guests }, issues };
}

function labelOf(k) {
  return ({ id: 'Guest ID', name: 'Name', email: 'Email', vip: 'VIP', eventId: 'Event ID', eventName: 'Event Name', capacity: 'Venue Capacity', hostEmail: 'Host Email', reminderMinutes: 'Minutes before a reminder', windowMinutes: 'RSVP window (minutes)' })[k] || k;
}

export { EMAIL_RE };
