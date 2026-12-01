// Rule-based reader for guest replies. Always runs: on its own when no AI key is set,
// and next to the AI as a second opinion (opt-outs and yes/no disagreements).

const NUM = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, couple: 2, pair: 2, both: 2, single: 1 };
const toNum = (w) => (w == null ? null : /^\d+$/.test(w) ? Number(w) : NUM[w.toLowerCase()] ?? null);

const SINGULAR = ['wife', 'husband', 'partner', 'spouse', 'fiance', 'fiancee', 'fiancé', 'fiancée', 'girlfriend', 'boyfriend', 'colleague', 'friend', 'son', 'daughter', 'kid', 'child', 'mother', 'mom', 'mum', 'father', 'dad', 'brother', 'sister', 'assistant', 'guest', 'cousin', 'boss', 'manager', 'teammate', 'co-founder', 'cofounder', 'plus one', 'plus-one', 'date', 'nephew', 'niece', 'uncle', 'aunt', 'grandmother', 'grandfather', 'baby', 'person', 'associate', 'deputy', 'secretary', 'chauffeur', 'driver', 'nanny', 'mother-in-law', 'father-in-law'];
const PLURAL = { wives: 'wife', husbands: 'husband', partners: 'partner', colleagues: 'colleague', friends: 'friend', sons: 'son', daughters: 'daughter', kids: 'kid', children: 'child', brothers: 'brother', sisters: 'sister', guests: 'guest', cousins: 'cousin', people: 'person', persons: 'person', others: 'person', teammates: 'teammate', associates: 'associate', nephews: 'nephew', nieces: 'niece', babies: 'baby' };
const FIXED_GROUP = { parents: 2, twins: 2, 'in-laws': 2, inlaws: 2 };
const VAGUE_GROUP = ['family', 'team', 'gang', 'folks', 'the kids', 'my kids', 'my children', 'some friends', 'a few friends', 'few friends', 'a few people', 'some people', 'some colleagues', 'others', 'people'];

export function stripQuoted(text) {
  let t = String(text || '').replace(/\r/g, '');
  const cut = [
    /^\s*On .{3,200}wrote:\s*$/im, /^-{2,}\s*Original Message\s*-{2,}/im, /^\s*From:\s.+$/im,
    /^\s*Sent from my .+$/im, /^_{5,}/m, /^\s*-- ?\s*$/m,
  ];
  for (const re of cut) { const m = t.match(re); if (m && m.index > 0) t = t.slice(0, m.index); }
  t = t.split('\n').filter((l) => !/^\s*>/.test(l)).join('\n');
  return t.trim();
}

function find(t, patterns) {
  for (const p of patterns) { const m = t.match(p); if (m) return m; }
  return null;
}

const OPT_OUT = [
  /\bstop (e-?mailing|emailing|sending|contacting|messaging|writing|reminding|chasing|bothering)\b/, /\b(don'?t|do not|please don'?t|never) (e-?mail|contact|message|send|write to|remind|chase) me\b/,
  /\bunsubscribe\b/, /\bremove me\b/, /\btake me off\b/, /\bleave me alone\b/, /\bno more (e-?mails|reminders|messages|mails)\b/,
  /\b(quit|stop) (spamming|pestering)\b/, /\bthis is spam\b/, /\bopt(ing)? out\b/, /\bdon'?t (want|need) (any )?(more )?(e-?mails|reminders)\b/,
];

const NEGATIVE = [
  /\b(can'?t|cannot|can not|won'?t be able to|will not be able to|unable to|not able to|couldn'?t|won'?t|will not|wont) (make it|come|attend|join|be there|be attending|be coming|make the|do (it|this))\b/,
  /\bnot (coming|attending|joining|going to (make|come|attend))\b/, /\bwon'?t be (there|coming|attending|joining)\b/,
  /\b(decline|declining|regret(fully)?|i regret|must regret)\b/, /\bcount me out\b/, /\b(i'?ll|i will|have to|must|going to|gonna) (pass|skip)\b/,
  /\bnot this time\b/, /\bno,? thank(s| you)\b/, /\bsorry,? (but )?no\b/, /^\s*(no|nope|nah)\b(?![- ](dietary|plus|restrict|allerg|requirement|preference|guest|one|problem|worries|issue|special|food|extra|thanks?))/,
  /\bout of (town|station|the country|office)\b/, /\bwill be travel(l)?ing\b/, /\bwon'?t make it\b/, /\bgive it a miss\b/,
];
// "my wife can't come" is about the companion, not the guest.
const COMPANION_SUBJECT = /\b(wife|husband|partner|spouse|he|she|they|son|daughter|kids|children|friend|colleague|fiance|fianc[ée]e?|girlfriend|boyfriend|mother|father)\s*(also\s*)?$/;

const MAYBE = [
  /\bmaybe\b/, /\bmay be\b(?! (there|attending|coming)\b)/, /\bnot (sure|certain|confirmed)\b/, /\bunsure\b/, /\b(let me|i'?ll|i will|need to|have to|must) (check|confirm|see|get back|revert|think)\b/,
  /\b(might|possibly|perhaps|tentative(ly)?|probably|likely)\b/, /\bwill (confirm|revert|let you know|get back)\b/, /\bconfirm (later|soon|by)\b/, /\bget back to you\b/,
  /\bdepend(s|ing)\b/, /\b(try|trying|hope|hoping) to\b/, /\bhopefully\b/, /\b50 ?[-/] ?50\b/, /\bfingers crossed\b/, /\bif i can\b/, /\b(tbc|tbd)\b/, /\bsee if\b/, /\bnot yet\b/, /\bcan'?t say\b/, /\bdon'?t know\b/,
];

const YES = [
  /\byes\b/, /\b(yep|yeah|yup|ya|sure|absolutely|definitely|certainly|of course|for sure)\b/, /\bcount (me|us) in\b/, /\b(i'?m|i am|we'?re|we are) in\b/,
  /\b(will|shall|i'?ll|we'?ll) (be )?(attend|attending|come|coming|join|joining|be there|make it)\b/, /\b(i'?m|i am|we'?re|we are) (attending|coming|joining)\b/, /\bwill be (there|attending|coming|joining)\b/,
  /\bsee you\b/, /\blooking forward\b/, /\b(confirm|confirmed|confirming)\b/, /\baccept(ed|ing)?\b/, /\b(delighted|happy|glad|pleased|thrilled) to (join|attend|come|be there)\b/,
  /\bwouldn'?t miss\b/, /\bwon'?t miss\b/, /\bcan (make it|attend|come|join)\b/, /\b(i|we) can come\b/, /\bcan'?t wait\b/, /\bsounds (good|great)\b/, /\bcount on me\b/, /\bthere with bells\b/, /\bpresent\b/,
];

const ASKING = /\b(can|could|may|is it (ok|okay|fine|alright) (if|to)|am i allowed to|would it be (ok|okay|fine)( if| to)?) i (bring|get|come with)\b|\bcan (my )?(wife|husband|partner|spouse|friend|colleague) (come|join)\b/;

const ZERO = /\b(just me|only me|me alone|alone|by myself|on my own|solo|no plus[- ]?ones?|no guests?|not bringing anyone|not bringing any(one|body| guests?)|no one else|nobody else|without (a )?(guest|plus[- ]?one)|myself only|only myself|single entry|just one|one person|1 person|party of (one|1))\b/;

const DIETS = [
  { label: 'Vegan', re: /\bvegan\b/ },
  { label: 'Jain', re: /\bjain\b/ },
  { label: 'Vegetarian', re: /(?<!non[- ]?)\b(vegetarian|veggie|veg)\b(?!an)/ },
  { label: 'Eggless', re: /\b(eggless|egg[- ]free|no eggs?|egg allerg\w*|allergic to eggs?)\b/ },
  { label: 'Gluten-free', re: /\b(gluten|celiac|coeliac)\b/ },
  { label: 'Nut allergy', re: /\b(nut[- ]?(allergy|free|allergic)|peanuts?|tree nuts?|allergic to nuts|no nuts)\b/ },
  { label: 'Dairy-free', re: /\b(dairy|lactose)\b/ },
  { label: 'Shellfish allergy', re: /\b(shellfish|prawns?|shrimps?|seafood allerg\w*|no seafood|allergic to seafood)\b/ },
  { label: 'Halal', re: /\bhalal\b/ },
  { label: 'Kosher', re: /\bkosher\b/ },
  { label: 'Diabetic', re: /\b(diabetic|sugar[- ]free|no sugar)\b/ },
  { label: 'No beef', re: /\bno beef\b|\bdon'?t eat beef\b/ },
  { label: 'No pork', re: /\bno pork\b|\bdon'?t eat pork\b/ },
];
const WHOLE_PARTY = /\b(both|all of us|we('re| are) (all|both)|everyone|the whole (party|family)|all \d+|all (two|three|four|five)|both of us|us both|we all)\b/;

function countCompanions(t) {
  // explicit numbers
  let m = t.match(/(?:^|\s)\+\s?(\d{1,2})\b/);
  if (m) return { n: Number(m[1]), why: `"+${m[1]}"` };
  m = t.match(/\bplus (one|two|three|four|five|\d)\b(?! (person|people))/);
  if (m && !/plus one'?s? (is|are) not/.test(t)) return { n: toNum(m[1]), why: `"plus ${m[1]}"` };
  m = t.match(/\b(?:party|table|group) of (\w+)\b/) || t.match(/\b(\w+) of us\b/) || t.match(/\bwe('ll| will)? be (\w+)\b(?! (there|attending|coming|joining|late|happy|delighted))/) || t.match(/\bwe are (\w+)\b(?! (there|attending|coming|in|joining|delighted|happy))/);
  if (m) {
    const w = m[m.length - 1] && toNum(m[m.length - 1]) !== null ? m[m.length - 1] : m[1];
    const total = toNum(w);
    if (total !== null && total >= 1 && !(m[0].startsWith('both') )) return { n: total - 1, why: `"${m[0].trim()}"` };
  }
  if (/\b(the two of us|both of us|me and my \w+|my \w+ and (i|me)|me \+ \w+)\b/.test(t) && !/\band (my|our) \w+ and\b/.test(t)) {
    // handled below by noun counting when a noun follows "my"; this is the fallback
  }
  if (ZERO.test(t)) return { n: 0, why: `"${t.match(ZERO)[0]}"` };

  // "bring/with/joined by …" phrases
  const triggers = /\b(?:bring(?:ing)?|will bring|brings|with|joined by|accompanied by|along with|come with|coming with|me and|my \w+ and i|plus)\b(.{0,80})/g;
  let total = 0, found = false, vague = null, why = [];
  const seen = new Set();
  let tm;
  while ((tm = triggers.exec(t))) {
    const seg = tm[1].split(/[.!?;\n]| but | though | however /)[0];
    for (const part of seg.split(/,| and | & | as well as /)) {
      const p = part.trim();
      if (!p) continue;
      const fg = Object.keys(FIXED_GROUP).find((k) => new RegExp(`\\b${k}\\b`).test(p));
      if (fg && !seen.has(p)) { seen.add(p); total += FIXED_GROUP[fg]; found = true; why.push(p); continue; }
      const nm = p.match(/^(?:my|our|a|an|the|one|two|three|four|five|six|\d+|couple of|a couple of|few|some)?\s*(?:(\w+)\s+)?(?:of )?(?:my |our )?([a-z\-é]+(?: one)?)\b/);
      // number + plural noun
      const pl = p.match(/\b(\d+|one|two|three|four|five|six|seven|eight|nine|ten|a couple of|couple of|a pair of)\s+(?:\w+\s+)?([a-z]+)\b/);
      if (pl) {
        const noun = pl[2];
        const n = toNum(pl[1].replace(/^a /, '').replace(/ of$/, '').trim());
        if ((PLURAL[noun] || SINGULAR.includes(noun)) && n !== null && !seen.has(p)) { seen.add(p); total += n; found = true; why.push(p); continue; }
      }
      const sing = SINGULAR.find((s) => new RegExp(`\\b(my|our|a|an|one|the)\\s+(?:\\w+\\s+)?${s.replace('-', '[- ]')}\\b`).test(p) || new RegExp(`^${s}\\b`).test(p));
      if (sing && !seen.has(p)) { seen.add(p); total += 1; found = true; why.push(p); continue; }
      const plural = Object.keys(PLURAL).find((s) => new RegExp(`\\b${s}\\b`).test(p));
      if (plural) { vague = p; continue; }
      const vg = VAGUE_GROUP.find((s) => new RegExp(`\\b${s}\\b`).test(p));
      if (vg) { vague = p; continue; }
      void nm;
    }
  }
  if (vague && !found) return { n: null, why: `"${vague}" doesn't say how many` };
  if (found) return { n: total, why: why.map((w) => `"${w}"`).join(', ') };
  if (/\bwe\b|\bus\b|\bour\b/.test(t) && !/\b(let us know|thank us|for us|to us)\b/.test(t)) return { n: null, why: '"we" doesn\'t say how many people' };
  return { n: 0, why: 'nobody else mentioned' };
}

function readDietary(t, partySize) {
  if (/\b(no (dietary|food|special) (requirements?|restrictions?|preferences?|needs?)|no restrictions?|eat (anything|everything)|no preferences?|nothing special|no allergies|none)\b/.test(t)
      && !DIETS.some((d) => d.re.test(t))) return [];
  const out = [];
  // split into sentences / clauses so "I'm veg, my wife is vegan" counts 1 + 1
  const clauses = t.split(/[.;\n]|,(?= *(my|and my|i|we|he|she|our)\b)| but /);
  const counts = new Map();
  for (const c of clauses) {
    for (const d of DIETS) {
      if (!d.re.test(c)) continue;
      if (d.label === 'Vegetarian' && /\bvegan\b/.test(c) && !/\bveg(etarian)?\b/.test(c.replace(/vegan/g, ''))) continue;
      let n = 1;
      if (WHOLE_PARTY.test(c)) n = partySize ?? 2;
      else { const m = c.match(/\b(\d+|two|three|four|five) (of us|of them|are|people|vegetarians|vegans)\b/); if (m) n = toNum(m[1]); }
      counts.set(d.label, Math.max(counts.get(d.label) || 0, 0) + n);
    }
  }
  for (const [label, count] of counts) out.push({ label, count: Math.min(count, partySize ?? count) });
  return out;
}

export function readReplyRules(raw) {
  const text = stripQuoted(raw);
  const t = ' ' + text.toLowerCase().replace(/[’`]/g, "'").replace(/\s+/g, ' ') + ' ';
  const res = { intent: 'unclear', plusOnes: null, dietary: [], optOut: false, evidence: text.slice(0, 240), notes: [], source: 'rules' };
  if (!text) { res.notes.push('empty reply'); return res; }

  const opt = find(t, OPT_OUT);
  if (opt) { res.optOut = true; res.notes.push(`asked not to be contacted: "${opt[0].trim()}"`); }

  // Remove positive idioms that contain negative words before checking negatives.
  const tn = t.replace(/\b(can'?t|cannot) wait\b/g, ' ').replace(/\b(wouldn'?t|won'?t) miss\b/g, ' ').replace(/\bno (problem|worries|issues?)\b/g, ' ');
  let neg = null;
  for (const p of NEGATIVE) {
    const re = new RegExp(p.source, 'g');
    let m;
    while ((m = re.exec(tn))) {
      const before = tn.slice(Math.max(0, m.index - 30), m.index);
      if (COMPANION_SUBJECT.test(before.trim())) continue; // "my wife can't come"
      neg = m; break;
    }
    if (neg) break;
  }
  const maybe = find(t, MAYBE);
  const asking = t.match(ASKING);
  const yesM = find(tn, YES);
  const bringsSomeone = /\b(bring(ing)?|will bring|coming with|come with)\b/.test(t) && !asking;
  const yes = yesM || (bringsSomeone ? ['bringing someone'] : null) || (/(^|\s)\+\s?\d\b|\bplus one\b/.test(t) && !asking ? ['+1'] : null);

  if (neg && yes && !neg[0].match(/^\s*no\b/)) { res.intent = 'unclear'; res.notes.push(`says both "${yes[0].trim()}" and "${neg[0].trim()}"`); }
  else if (neg) { res.intent = 'no'; res.plusOnes = 0; res.notes.push(`declined: "${neg[0].trim()}"`); return finish(res); }
  else if (maybe) { res.intent = 'unclear'; res.notes.push(`not definite: "${maybe[0].trim()}"`); }
  else if (asking && !yesM) { res.intent = 'unclear'; res.notes.push(`asked a question ("${asking[0].trim()}") without saying whether they are coming`); }
  else if (yes) { res.intent = 'yes'; res.notes.push(`coming: "${String(yes[0]).trim()}"`); }
  else if (res.optOut) { res.intent = 'no'; res.plusOnes = 0; res.notes.push('asked to be left alone without saying they are coming → treated as not attending'); return finish(res); }
  else { res.notes.push('no clear yes or no'); }

  const comp = countCompanions(t);
  res.plusOnes = comp.n;
  if (comp.n === null) res.notes.push(`plus-ones unclear: ${comp.why}`);
  else if (comp.n > 0) res.notes.push(`bringing ${comp.n}: ${comp.why}`);
  if (comp.n !== null && comp.n > 8) { res.notes.push(`${comp.n} plus-ones looks unrealistic`); res.plusOnes = null; }
  if (res.intent === 'yes' && res.plusOnes === null) { res.intent = 'unclear'; }

  res.dietary = readDietary(t, res.plusOnes === null ? null : res.plusOnes + 1);
  return finish(res);
}

function finish(res) {
  if (res.intent !== 'yes') res.dietary = res.intent === 'no' ? [] : res.dietary;
  return res;
}
