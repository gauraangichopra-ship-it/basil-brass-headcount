// Basil & Brass Headcount Desk: the HTTP handler, shared by the local server (server.js) and Vercel (api/index.js).
import fs from 'node:fs';
import path from 'node:path';
import { config, ROOT } from './config.js';
import { parseRosterBuffer } from './roster.js';
import { loadAll, listRuns, getRun, createRun, receiveReply, setSpeed, skipMinutes, view, now, deleteRun, tick, serviceDue } from './engine.js';
import { mailReady } from './mailer.js';
import { acquireLock, flush, storeKind } from './store.js';

const PUBLIC = path.join(ROOT, 'public');
const SAMPLES = path.join(ROOT, 'samples');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', '.ico': 'image/x-icon' };

const json = (res, code, obj) => { res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(obj)); };
const readBody = (req, limit = 10 * 1024 * 1024) => new Promise((resolve, reject) => {
  const chunks = []; let size = 0;
  req.on('data', (c) => { size += c.length; if (size > limit) { reject(new Error('File too large (max 10 MB)')); req.destroy(); } else chunks.push(c); });
  req.on('end', () => resolve(Buffer.concat(chunks))); req.on('error', reject);
});
const readJson = async (req) => { const b = await readBody(req, 200000); return b.length ? JSON.parse(b.toString('utf8')) : {}; };

function serveFile(res, file, download) {
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404); return res.end('Not found'); }
  const headers = { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache' };
  if (download) headers['content-disposition'] = `attachment; filename="${path.basename(file)}"`;
  res.writeHead(200, headers);
  fs.createReadStream(file).pipe(res);
}


async function route(req, res) {
  try {
    const url = new URL(req.url, 'http://x');
    const p = url.pathname;
    const m = p.match(/^\/api\/runs\/([a-f0-9]+)(\/[a-z-]+)?$/);

    if (p === '/api/status' && req.method === 'GET') {
      const mail = mailReady();
      return json(res, 200, { mail, store: storeKind, ai: config.geminiKey ? 'gemini' : 'rules', aiModel: config.geminiModel || 'gemini-flash-lite-latest', samples: fs.existsSync(SAMPLES) ? fs.readdirSync(SAMPLES).filter((f) => f.endsWith('.xlsx')).sort() : [] });
    }
    if (p === '/api/cron') return json(res, 200, { ok: true, at: new Date().toISOString() });
    if (p === '/api/runs' && req.method === 'GET') return json(res, 200, listRuns().map((r) => view(r, false)));
    if (p === '/api/runs' && req.method === 'POST') {
      const live = url.searchParams.get('mode') === 'live';
      const mail = mailReady();
      if (live && (mail.mode === 'rehearsal' || !mail.ok)) return json(res, 400, { error: `Live email isn't set up: ${mail.why || 'MAIL_MODE is rehearsal'}` });
      const name = decodeURIComponent(req.headers['x-file-name'] || 'roster.xlsx');
      let buf;
      const sample = url.searchParams.get('sample');
      if (sample) {
        const f = path.join(SAMPLES, path.basename(sample));
        if (!fs.existsSync(f)) return json(res, 404, { error: 'Sample not found' });
        buf = fs.readFileSync(f);
      } else buf = await readBody(req);
      const parsed = await parseRosterBuffer(buf, sample || name);
      const speed = Math.max(1, Math.min(600, Number(url.searchParams.get('speed') || 1)));
      const run = await createRun({ parsed, fileName: sample || name, speed, live });
      return json(res, 200, view(run));
    }
    if (m) {
      const run = getRun(m[1]);
      if (!run) return json(res, 404, { error: 'Run not found' });
      const action = m[2];
      if (!action && req.method === 'GET') return json(res, 200, view(run));
      if (!action && req.method === 'DELETE') { await deleteRun(run.id); return json(res, 200, { ok: true }); }
      if (action === '/reply' && req.method === 'POST') {
        if (run.mode !== 'rehearsal') return json(res, 400, { error: 'Typing replies is only for rehearsal runs. Live replies arrive by email.' });
        const b = await readJson(req);
        const g = run.guests.find((x) => x.id === b.guestId);
        if (!b.text || !String(b.text).trim()) return json(res, 400, { error: 'Reply text is empty' });
        const from = b.from || g?.email;
        if (!from) return json(res, 400, { error: 'Pick a guest or give a sender email' });
        const entry = await receiveReply(run, { from, subject: b.subject || `Re: [${run.event.eventId}] RSVP${g ? ` (ref ${g.id})` : ''}`, text: String(b.text) });
        return json(res, 200, { entry, run: view(run) });
      }
      if (action === '/speed' && req.method === 'POST') {
        if (run.mode !== 'rehearsal') return json(res, 400, { error: 'Live runs always use real time' });
        const b = await readJson(req); setSpeed(run, Math.max(1, Math.min(600, Number(b.speed) || 1))); return json(res, 200, view(run));
      }
      if (action === '/skip' && req.method === 'POST') {
        if (run.mode !== 'rehearsal') return json(res, 400, { error: 'Live runs always use real time' });
        const b = await readJson(req);
        let minutes = Number(b.minutes) || 0;
        if (b.toClose && run.closesAt) minutes = Math.max(0, (run.closesAt - now(run)) / 60000 + 0.01);
        if (b.toNextReminder && run.event.reminderMinutes) {
          const due = run.guests.filter((g) => g.state.invitedAt && !g.state.replied && !g.state.optedOut && g.state.reminders < 2).map((g) => g.state.lastSentAt + run.event.reminderMinutes * 60000);
          if (due.length) minutes = Math.max(0, (Math.min(...due) - now(run)) / 60000 + 0.01);
        }
        await skipMinutes(run, Math.min(minutes, 24 * 60));
        await tick(run);
        return json(res, 200, view(run));
      }
      if (action === '/report.txt' && req.method === 'GET') {
        res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
        return res.end(run.report ? `Subject: ${run.report.subject}\n\n${run.report.body}` : 'Not closed yet');
      }
    }
    if (p === '/template.xlsx') return serveFile(res, path.join(SAMPLES, 'Basil-Brass-roster-template.xlsx'), true);
    if (p.startsWith('/samples/')) return serveFile(res, path.join(SAMPLES, path.basename(p)), true);
    if (p === '/' || p === '/index.html') return serveFile(res, path.join(PUBLIC, 'index.html'));
    const f = path.join(PUBLIC, path.normalize(p).replace(/^(\.\.[/\\])+/, ''));
    if (f.startsWith(PUBLIC)) return serveFile(res, f);
    res.writeHead(404); res.end('Not found');
  } catch (e) {
    console.error(e);
    json(res, 500, { error: e.message || 'Server error' });
  }
}


// On Vercel nothing runs between requests, so each API request first reloads the runs and, if it can take the lock,
// does any due work (reminders, closing, reading the inbox). Saves finish before the response is sent.
export async function handle(req, res) {
  if (!process.env.VERCEL) return route(req, res);
  const p = new URL(req.url, 'http://x').pathname;
  if (!p.startsWith('/api/')) return route(req, res);
  const changes = req.method !== 'GET' || p === '/api/cron';
  const lock = await acquireLock(changes ? 20000 : 0).catch((e) => { console.error('Lock failed:', e.message); return null; });
  if (changes && !lock) return json(res, 503, { error: 'The desk is busy. Try again in a moment.' });
  const end = res.end.bind(res);
  let finished;
  const done = new Promise((r) => { finished = r; });
  res.end = (...args) => {
    (async () => {
      try { await flush(); } catch (e) { console.error('Save failed:', e.message); }
      if (lock) await lock.release().catch(() => {});
      end(...args);
      finished();
    })();
    return res;
  };
  try {
    await loadAll();
    if (lock) await serviceDue();
    await route(req, res);
  } catch (e) {
    console.error(e);
    if (!res.headersSent) json(res, 500, { error: e.message || 'Server error' }); else res.end();
  }
  await done;
}
