// Builds the roster template and sample files in samples/. Run: npm run samples
import ExcelJS from 'exceljs';
import path from 'node:path';
import fs from 'node:fs';
import { ROOT } from '../src/config.js';

const OUT = path.join(ROOT, 'samples');
fs.mkdirSync(OUT, { recursive: true });

const FIRST = ['Aarav', 'Priya', 'Rohan', 'Ananya', 'Vikram', 'Meera', 'Kabir', 'Isha', 'Arjun', 'Neha', 'Siddharth', 'Kavya', 'Rahul', 'Tara', 'Aditya', 'Riya', 'Nikhil', 'Pooja', 'Karan', 'Sneha', 'Manish', 'Divya', 'Yash', 'Shreya', 'Varun', 'Aditi', 'Harsh', 'Nisha', 'Dev', 'Anjali', 'Omkar', 'Gauri', 'Sameer', 'Ritu', 'Akash', 'Lavanya', 'Pranav', 'Sanya', 'Tejas', 'Mira', 'Kunal', 'Swati', 'Rajat', 'Bhavna', 'Farhan', 'Zoya'];
const LAST = ['Kulkarni', 'Deshpande', 'Joshi', 'Patil', 'Mehta', 'Shah', 'Iyer', 'Rao', 'Gokhale', 'Nair', 'Kapoor', 'Bhat', 'Sethi', 'Menon', 'Pawar', 'Chitale', 'Reddy', 'Banerjee'];

async function book(file, { guests, event, guestSheet = 'Guests', eventSheet = 'Event', skipEvent = false, skipGuests = false }) {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Basil & Brass';
  const head = { font: { bold: true, color: { argb: 'FFFFFFFF' } }, fill: { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1F3A2E' } } };
  if (!skipGuests) {
    const ws = wb.addWorksheet(guestSheet);
    ws.columns = [{ header: 'Guest ID', width: 11 }, { header: 'Name', width: 24 }, { header: 'Email', width: 34 }, { header: 'VIP', width: 8 }];
    ws.getRow(1).eachCell((c) => Object.assign(c, head));
    for (const g of guests) ws.addRow([g.id, g.name, g.email, g.vip]);
    ws.views = [{ state: 'frozen', ySplit: 1 }];
    ws.getColumn(4).eachCell((c, r) => { if (r > 1) c.dataValidation = { type: 'list', allowBlank: true, formulae: ['"Yes,No"'] }; });
  }
  if (!skipEvent) {
    const es = wb.addWorksheet(eventSheet);
    es.columns = [{ header: 'Event ID', width: 11 }, { header: 'Event Name', width: 34 }, { header: 'Venue Capacity', width: 15 }, { header: 'Host Email', width: 30 }, { header: 'Reminder After (minutes)', width: 24 }, { header: 'RSVP Window (minutes)', width: 22 }];
    es.getRow(1).eachCell((c) => Object.assign(c, head));
    if (event) es.addRow([event.id, event.name, event.capacity, event.host, event.reminder, event.window]);
  }
  await wb.xlsx.writeFile(path.join(OUT, file));
  console.log('wrote', file);
}

function makeGuests(n, vipIds = [], prefix = 'G') {
  return Array.from({ length: n }, (_, i) => {
    const f = FIRST[i % FIRST.length], l = LAST[(i * 7) % LAST.length];
    const id = `${prefix}${String(i + 1).padStart(3, '0')}`;
    return { id, name: `${f} ${l}`, email: `${f}.${l}${i > 45 ? i : ''}@example.com`.toLowerCase(), vip: vipIds.includes(id) ? 'Yes' : 'No' };
  });
}

await book('Basil-Brass-roster-template.xlsx', {
  guests: [{ id: 'G001', name: 'Guest name', email: 'guest@example.com', vip: 'No' }],
  event: { id: 'EV-01', name: 'Event name', capacity: 60, host: 'host@example.com', reminder: 30, window: 120 },
});
await book('01-EV-01-client-dinner-40-guests.xlsx', {
  guests: makeGuests(40, ['G001', 'G004', 'G010', 'G022']),
  event: { id: 'EV-01', name: 'Kalyani Steel Client Dinner', capacity: 50, host: 'host@example.com', reminder: 30, window: 110 },
});
await book('02-EV-02-tight-venue-waitlist.xlsx', {
  guests: makeGuests(14, ['G002', 'G009', 'G013']),
  event: { id: 'EV-02', name: 'Founders Offsite, Lonavala', capacity: 10, host: 'host@example.com', reminder: 10, window: 40 },
});
await book('03-BROKEN-missing-email-and-host.xlsx', {
  guests: [...makeGuests(6, ['G001']).map((g, i) => (i === 2 ? { ...g, email: '' } : i === 4 ? { ...g, email: 'meera.shah@example' } : g)), { id: 'G003', name: 'Duplicate ID', email: 'dup@example.com', vip: 'No' }],
  event: { id: 'EV-03', name: 'Pharma Leaders Lunch', capacity: 40, host: '', reminder: 20, window: 90 },
});
await book('04-BROKEN-no-event-sheet.xlsx', { guests: makeGuests(8), skipEvent: true });
await book('05-BROKEN-empty-guest-list.xlsx', {
  guests: [], event: { id: 'EV-05', name: 'Board Offsite', capacity: 30, host: 'host@example.com', reminder: 15, window: 60 },
});
await book('06-EV-06-live-smoke-test-3-guests.xlsx', {
  guests: [
    { id: 'G001', name: 'Test Guest One', email: 'guest.one@example.com', vip: 'Yes' },
    { id: 'G002', name: 'Test Guest Two', email: 'guest.two@example.com', vip: 'No' },
    { id: 'G003', name: 'Test Guest Three', email: 'guest.three@example.com', vip: 'No' },
  ],
  event: { id: 'EV-06', name: 'Live Email Smoke Test', capacity: 3, host: 'host@example.com', reminder: 4, window: 12 },
});
// Test case 07: every rule in one event. scripts/test-case.js plays the guests and checks the result.
await book('07-EV-07-test-case-every-rule.xlsx', {
  guests: [
    { id: 'G001', name: 'Anil Mehra', email: 'anil.mehra@example.com', vip: 'Yes' },
    { id: 'G002', name: 'Sunita Rao', email: 'sunita.rao@example.com', vip: 'Yes' },
    { id: 'G003', name: 'Kiran Joshi', email: 'kiran.joshi@example.com', vip: 'No' },
    { id: 'G004', name: 'Maya Iyer', email: 'maya.iyer@example.com', vip: 'No' },
    { id: 'G005', name: 'Rohit Shah', email: 'rohit.shah@example.com', vip: 'No' },
    { id: 'G006', name: 'Farah Khan', email: 'farah.khan@example.com', vip: 'No' },
    { id: 'G007', name: 'Dev Patil', email: 'dev.patil@example.com', vip: 'No' },
    { id: 'G008', name: 'Leela Nair', email: 'leela.nair@example.com', vip: 'No' },
    { id: 'G009', name: 'Om Bhat', email: 'om.bhat@example.com', vip: 'No' },
    { id: 'G010', name: 'Tanvi Sethi', email: 'tanvi.sethi@example.com', vip: 'No' },
  ],
  event: { id: 'EV-07', name: 'Test Case: Anniversary Dinner', capacity: 13, host: 'host@example.com', reminder: 10, window: 60 },
});
