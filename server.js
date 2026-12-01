// Basil & Brass Headcount Desk: local server. On Vercel, api/index.js serves the same handler.
import http from 'node:http';
import { config } from './src/config.js';
import { handle } from './src/http.js';
import { loadAll, startLoop } from './src/engine.js';
import { mailReady } from './src/mailer.js';
import { storeKind } from './src/store.js';

await loadAll();
startLoop();
http.createServer(handle).listen(config.port, () => {
  const mail = mailReady();
  console.log(`Basil & Brass Headcount Desk on http://localhost:${config.port} · runs saved in ${storeKind === 'neon' ? 'Neon' : 'data/'}`);
  console.log(`Live email: ${mail.mode !== 'rehearsal' ? `${mail.mode} as ${mail.from}${mail.testRecipient ? ` (all mail redirected to ${mail.testRecipient})` : ''}` : 'off (rehearsal only)'} · Reader: ${config.geminiKey ? 'Gemini + rules' : 'rules only'}`);
});
