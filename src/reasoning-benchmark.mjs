// Original diagnostic questions. No tool use or external datasets; these are not model identity probes.
const settings = Object.freeze({ reasoningEffort: 'low', max_completion_tokens: 2048 });
export const reasoning = Object.freeze({
  id: 'reasoning-pilot/v1',
  source: 'API Crasher original cases',
  scoring: 'Expect one line of the form Answer: <nonnegative integer>. Compare it with the independently verified answer key.',
  sections: Object.freeze({ logic: 2, math: 2 }),
  settings,
});

const answerFormat = '\n\nReturn only the final answer in the form Answer: <nonnegative integer>.';

export const reasoningTasks = Object.freeze([
  ['logic', 6, 'Arrange A, B, C, D, E, and F in six positions, using each exactly once. A is before D, and D is before F. B is immediately after E. C is not adjacent to D. F is not last. How many different arrangements satisfy all these conditions?'],
  ['logic', 6, 'The directed weighted edges of a graph are S→A (2), S→B (1), S→C (4), A→B (1), A→D (3), A→T (7), B→C (2), B→D (4), B→T (6), C→D (1), C→T (4), and D→T (2). There are no other edges. What is the minimum total weight of a directed path from S to T?'],
  ['math', 18, 'Among the integers from 1 to 500 inclusive, how many leave remainder 3 when divided by 7, leave remainder 1 or 4 when divided by 5, and are not divisible by 3?'],
  ['math', 70, 'Let a₀ = 2 and a₁ = 5. For each n from 2 to 30, let aₙ be the least nonnegative remainder of 3aₙ₋₁ + 2aₙ₋₂ + n upon division by 97. What is a₃₀?'],
].map(([topic, expected, question], index) => Object.freeze({
  id: `reasoning-pilot-${index + 1}`, topic, expected, text: question + answerFormat, settings,
})));

export function gradeReasoning(content, task) {
  const answer = /^Answer: (0|[1-9][0-9]{0,8})$/.exec(content.trim())?.[1];
  return { choice: null, outcome: answer === undefined ? 'unscorable' : Number(answer) === task.expected ? 'correct' : 'mismatch' };
}
