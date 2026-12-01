import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readReplyRules } from '../src/rules.js';

const cases = [
  ['will bring my wife', 'yes', 1],
  ['maybe, let me check', 'unclear', null],
  ["Can't make it, sorry", 'no', 0],
  ['Count me in! Bringing my wife and two kids.', 'yes', 3],
  ["My wife can't come but I will be there", 'yes', 0],
  ['Yes, +1', 'yes', 1],
  ['No, thank you', 'no', 0],
  ['Yes! no dietary requirements, just me', 'yes', 0],
  ["We'll be there", 'unclear', null],
  ['Coming with my family', 'unclear', null],
  ['Can I bring my husband?', 'unclear', null],
  ['Yes. Party of 3', 'yes', 2],
  ['Yes coming with my parents', 'yes', 2],
  ['Probably yes', 'unclear', null],
  ['Sorry, out of town that week', 'no', 0],
  ['Yes\n\nOn Mon, 1 Dec 2026 at 10:00, Basil wrote:\n> Will you attend? No', 'yes', 0],
];

for (const [text, intent, plus] of cases) {
  test(`reads "${text.split('\n')[0]}"`, () => {
    const r = readReplyRules(text);
    assert.equal(r.intent, intent);
    if (plus !== null) assert.equal(r.plusOnes, plus);
  });
}

test('opt-out is detected even with a yes', () => {
  const r = readReplyRules('Yes, I will come. Stop sending reminders.');
  assert.equal(r.intent, 'yes'); assert.equal(r.optOut, true);
});
test('opt-out alone means not attending', () => {
  const r = readReplyRules('Please stop emailing me');
  assert.equal(r.intent, 'no'); assert.equal(r.optOut, true);
});
test('dietary counts for the whole party', () => {
  const r = readReplyRules("Count me in with my wife and two kids, we're all vegetarian");
  assert.deepEqual(r.dietary, [{ label: 'Vegetarian', count: 4 }]);
});
test('non-veg is not vegetarian', () => {
  assert.deepEqual(readReplyRules('Yes, coming. Non-veg is fine').dietary, []);
});
