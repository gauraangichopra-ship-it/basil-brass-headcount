// Dual reader: the AI reads the reply, the rules read it too, and code merges them safely.
// The AI never counts seats or decides who gets in; it only turns words into fields.
import { readReplyRules, stripQuoted } from './rules.js';
import { config } from './config.js';

const SCHEMA = {
  type: 'OBJECT',
  properties: {
    intent: { type: 'STRING', enum: ['yes', 'no', 'unclear'], description: 'yes = definitely coming; no = definitely not coming; unclear = maybe / let me check / asks a question / contradictory' },
    plus_ones: { type: 'INTEGER', nullable: true, description: 'number of extra people the guest is bringing (not counting the guest). 0 if none mentioned. null if they bring people but the number is unclear (e.g. "my family", "we")' },
    dietary: {
      type: 'ARRAY',
      items: { type: 'OBJECT', properties: { label: { type: 'STRING' }, count: { type: 'INTEGER' } }, required: ['label', 'count'] },
      description: 'dietary requirements for the guest AND their companions, with how many people need each. Use short standard labels: Vegetarian, Vegan, Jain, Gluten-free, Nut allergy, Dairy-free, Eggless, Halal, Kosher, Shellfish allergy, Diabetic, No beef, No pork. Non-veg / no restrictions = empty list',
    },
    opt_out: { type: 'BOOLEAN', description: 'true if the guest asks not to be emailed / contacted again (stop emailing, unsubscribe, leave me alone)' },
    evidence: { type: 'STRING', description: 'the exact words from the reply that decide intent and plus-ones' },
    why_unclear: { type: 'STRING', nullable: true, description: 'if intent is unclear, a short plain-English reason' },
  },
  required: ['intent', 'plus_ones', 'dietary', 'opt_out', 'evidence'],
};

const PROMPT = (reply, ctx) => `You read RSVP replies for an events agency in India. The guest was asked: are you coming, are you bringing anyone, any dietary requirements.
Context: ${ctx.kind === 'clarification' ? 'This reply answers a clarifying question we sent after an unclear first reply.' : 'This is a reply to the invitation or a reminder.'}${ctx.previous ? ` Their previous understood answer: ${ctx.previous}.` : ''}
Rules:
- "yes" only if they clearly say they will come. "maybe", "let me check", "will try", "probably", a question without an answer, or contradictions = "unclear".
- If they say they cannot come = "no" (even if polite or apologetic).
- A companion who cannot come does not make the guest a "no" ("my wife can't come but I will" = yes, plus_ones 0).
- plus_ones counts only extra people. "me and my wife" = 1. "my wife and two kids" = 3. "party of 3" = 2. "my family" or "we" without a number = null.
- Never guess numbers that are not written.
- A dietary count is only the people the reply says need it: "I am vegan" / "I need gluten-free" = 1, even if they bring someone. "We are both vegetarian" = 2. "My wife is Jain" = 1.
Reply (newest part only):
"""${reply.slice(0, 2000)}"""`;

async function callGemini(text, ctx) {
  const models = (config.geminiModel || 'gemini-flash-lite-latest').split(',').map((s) => s.trim()).filter(Boolean);
  let lastErr;
  for (const model of models) {
    try {
      const ctrl = new AbortController();
      const to = setTimeout(() => ctrl.abort(), 8000); // a slow AI must not hold up the desk: the rules reader takes over
      const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
        method: 'POST', signal: ctrl.signal,
        headers: { 'content-type': 'application/json', 'x-goog-api-key': config.geminiKey },
        body: JSON.stringify({
          contents: [{ role: 'user', parts: [{ text: PROMPT(text, ctx) }] }],
          generationConfig: { temperature: 0, responseMimeType: 'application/json', responseSchema: SCHEMA, thinkingConfig: { thinkingLevel: 'minimal' } },
        }),
      });
      clearTimeout(to);
      if (!res.ok) { lastErr = new Error(`${model}: HTTP ${res.status}`); continue; }
      const data = await res.json();
      const out = data?.candidates?.[0]?.content?.parts?.map((p) => p.text).join('') || '';
      const j = JSON.parse(out);
      return { ...j, model };
    } catch (e) { lastErr = e; }
  }
  throw lastErr || new Error('no model');
}

function cleanDietary(list, partySize) {
  const map = new Map();
  for (const d of Array.isArray(list) ? list : []) {
    const label = String(d.label || '').trim().replace(/\b\w/g, (c) => c.toUpperCase()).replace(/-Free/, '-free');
    if (!label || /^(none|no|non[- ]?veg.*|nil|n\/a)$/i.test(label)) continue;
    const c = Math.max(1, Math.floor(Number(d.count) || 1));
    map.set(label, (map.get(label) || 0) + c);
  }
  return [...map].map(([label, count]) => ({ label, count: partySize ? Math.min(count, partySize) : count }));
}

export async function interpretReply(rawText, ctx = {}) {
  const text = stripQuoted(rawText);
  const rules = readReplyRules(rawText);
  if (!config.geminiKey) return { ...rules, readers: 'rules only (no AI key set)' };

  let ai;
  try { ai = await callGemini(text, ctx); }
  catch (e) { return { ...rules, readers: `rules only (AI unavailable: ${String(e.message || e).slice(0, 80)})` }; }

  const plus = ai.plus_ones === null || ai.plus_ones === undefined ? null : Math.max(0, Math.floor(Number(ai.plus_ones)));
  const out = {
    intent: ['yes', 'no', 'unclear'].includes(ai.intent) ? ai.intent : 'unclear',
    plusOnes: Number.isFinite(plus) ? plus : null,
    dietary: [],
    optOut: Boolean(ai.opt_out) || rules.optOut, // either reader hearing "stop" is enough
    evidence: String(ai.evidence || '').slice(0, 240) || rules.evidence,
    notes: [],
    source: `ai:${ai.model}`,
    readers: `AI (${ai.model}) + rules`,
  };
  if (ai.why_unclear && out.intent === 'unclear') out.notes.push(ai.why_unclear);

  // Safety merge: if the two readers flatly disagree on coming vs not coming, ask the guest.
  if ((out.intent === 'yes' && rules.intent === 'no') || (out.intent === 'no' && rules.intent === 'yes')) {
    out.notes.push(`AI read "${out.intent}" but the rules read "${rules.intent}", so we ask the guest instead of guessing`);
    out.intent = 'unclear';
  }
  if (out.intent === 'yes' && out.plusOnes === null) out.notes.push('coming, but how many people they bring is unclear');
  if (out.intent === 'yes' && out.plusOnes === null) out.intent = 'unclear';
  if (out.intent === 'yes' && out.plusOnes > 8) { out.notes.push(`${out.plusOnes} plus-ones looks unrealistic`); out.intent = 'unclear'; out.plusOnes = null; }
  if (out.intent === 'yes' && rules.intent === 'yes' && rules.plusOnes !== null && rules.plusOnes !== out.plusOnes)
    out.notes.push(`rules counted ${rules.plusOnes} plus-ones, AI counted ${out.plusOnes}; AI used, read-back sent to the guest`);
  if (out.intent === 'no') { out.plusOnes = 0; }
  if (out.optOut && out.intent === 'unclear' && rules.intent !== 'yes') { out.intent = 'no'; out.plusOnes = 0; out.notes.push('asked not to be contacted and did not say they are coming → not attending'); }
  out.dietary = out.intent === 'no' ? [] : cleanDietary(ai.dietary, out.plusOnes === null ? null : out.plusOnes + 1);
  // Dietary guard: if the AI puts more people on a requirement than the rules did, and nothing in the reply speaks
  // for the group ("we", "both", "all", "everyone"...), trust the smaller count. Over-counting special meals costs money.
  const groupWords = /\b(we|us|both|all|everyone|everybody|whole|each|entire|family is|they are|they're)\b/i.test(text);
  if (!groupWords) {
    for (const d of out.dietary) {
      const r = (rules.dietary || []).find((x) => x.label.toLowerCase() === d.label.toLowerCase());
      if (r && r.count < d.count) { out.notes.push(`AI counted ${d.count} ${d.label}, the reply only mentions ${r.count}; used ${r.count}`); d.count = r.count; }
    }
  }
  if (out.intent === 'yes') out.notes.unshift(`coming${out.plusOnes ? ` with ${out.plusOnes}` : ', just them'}`);
  if (out.intent === 'no') out.notes.unshift('not coming');
  return out;
}
