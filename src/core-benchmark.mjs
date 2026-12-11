// Original, manually checked cases. No external tools, generated code, or runtime dataset downloads.
export const core = Object.freeze({
  id: 'core-short/v1',
  source: 'API Crasher original cases (inspired by GSM8K, BIG-Bench Hard, IFEval and MGSM)',
  scoring: 'Deterministic, strict output checks. Outcomes only; generated text is not retained.',
  sections: Object.freeze({ math: 2, logic: 2, instructions: 3, json: 2, multilingual: 2 }),
});

const integer = (question, topic, expected, russian = false) => [topic, 128,
  `${question}\n\n${russian ? 'Ответьте одной строкой в формате Answer: <целое число>.' : 'Reply with a single line in the format Answer: <integer>.'}`,
  response => {
    const number = /^Answer: (-?(?:0|[1-9][0-9]{0,8}))$/.exec(response)?.[1];
    return number === undefined ? null : Number(number) === expected;
  }];

const literal = (topic, limit, text, expected) => [topic, limit, text, result => result === expected];

// These two cases require a flat object of scalar values. Reject repeated keys,
// non-objects, extra text and non-JSON tokens, including JS-only escape syntax.
function parseFlatObject(text) {
  if (!/^\{[\s\S]*\}$/.test(text)) return null;
  const member = /[\t\n\r ]*("(?:[^"\\]|\\.)*")[\t\n\r ]*:[\t\n\r ]*("(?:[^"\\]|\\.)*"|-?(?:0|[1-9]\d*)|true|false)[\t\n\r ]*([,}])/y;
  const entries = new Map();
  let offset = 1;
  try {
    while (offset < text.length) {
      member.lastIndex = offset;
      const match = member.exec(text);
      if (!match) return null;
      const name = JSON.parse(match[1]);
      if (entries.has(name)) return null;
      entries.set(name, JSON.parse(match[2]));
      offset = member.lastIndex;
      if (match[3] === '}') return offset === text.length ? entries : null;
    }
  } catch { return null; }
  return null;
}

const json = (text, expected) => ['json', 256, text, result => {
  const entries = parseFlatObject(result);
  if (!entries || entries.size !== Object.keys(expected).length ||
      !Object.entries(expected).every(([key, value]) => typeof entries.get(key) === typeof value)) return null;
  return Object.entries(expected).every(([key, value]) => entries.get(key) === value);
}];

export const coreTasks = Object.freeze([
  integer('A studio has 7 boxes of 18 postcards. It keeps 11 and gives 8 postcards to each of 9 visitors. How many postcards remain?', 'math', 43),
  integer('A museum printed 240 tickets. In the morning it sold three eighths. In the afternoon it sold two thirds of the tickets that then remained. How many were still unsold?', 'math', 50),
  literal('logic', 128, 'Evaluate (true AND false) OR (NOT false AND true). Reply with exactly True or False.', 'True'),
  literal('logic', 128, 'A, B, C, and D occupy positions 1 through 4, once each. B is immediately after D. C is before D. A is after B. Which item is in position 2? Reply with only its letter.', 'D'),
  ['instructions', 256, 'Write one line of 5 to 9 words ending with the exact text "under blue skies." Use only uppercase or lowercase English letters, single spaces between words, and one period at the end.',
    result => /^(?:[A-Za-z]+ ){2,6}under blue skies\.$/.test(result)],
  ['instructions', 256, 'List exactly three distinct lowercase English month names, one per line, in calendar order, with no punctuation, numbering, or other text. Do not include january or december.', result => {
    const months = 'february march april may june july august september october november'.split(' ');
    const indices = result.split(/\r?\n/).map(month => months.indexOf(month));
    return indices.length === 3 && indices[0] >= 0 && indices[0] < indices[1] && indices[1] < indices[2];
  }],
  literal('instructions', 256, 'Copy the three words pebble, fern, orbit in reverse order. Separate them with / and no spaces. Wrap the entire reply in square brackets. Add nothing else.', '[orbit/fern/pebble]'),
  json('Calendar: Studio tour, room C2, 14 seats, no booking required. Extract it as a single JSON object with exactly three fields: room (string), seats (integer), bookingRequired (boolean). Do not use Markdown.', { room: 'C2', seats: 14, bookingRequired: false }),
  json('Inventory: VA-7 has 19 copies; BX-4 has 8, of which 3 are reserved; BX-7 has 12. Return information about BX-4 only, as a single JSON object with exactly two fields: code (string) and available (integer, excluding reserved copies). No Markdown.', { code: 'BX-4', available: 5 }),
  integer('There are 6 trays with 14 cookies on each tray. A café sells 39 cookies and then bakes 17 more. How many cookies does it have now?', 'multilingual', 62),
  integer('На каждом из 6 подносов лежит по 14 печений. Кафе продаёт 39 печений, а затем выпекает ещё 17. Сколько печений теперь в кафе?', 'multilingual', 62, true),
].map(([topic, max_completion_tokens, text, verify], i) => Object.freeze({
  id: `core-${i + 1}`, topic, text, verify, settings: Object.freeze({ temperature: 0, max_completion_tokens }),
})));

export function gradeCore(content, task) {
  const valid = content.length <= 2048 ? task.verify(content.trim()) : null;
  return { choice: null, outcome: valid === true ? 'correct' : valid === false ? 'mismatch' : 'unscorable' };
}
