import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createWorker } from '../src/worker.mjs';
import { gradeReasoning, reasoning, reasoningTasks } from '../src/reasoning-benchmark.mjs';
import { baseUrl, fakeKey, keyInfo, now } from './fixture.mjs';

const origin = 'https://api-crasher.test';
const sample = 'test/low';
const other = 'test/unknown-effort';
const row = {
  architecture: { input_modalities: ['text'], output_modalities: ['text'] },
  endpoints: ['/api/v1/chat/completions'], supported_parameters: ['reasoning', 'max_tokens'],
};

test('reasoning answer keys agree with independently computed solutions', () => {
  function* permutations(values) {
    if (!values.length) yield '';
    for (const [index, value] of values.entries()) {
      for (const tail of permutations(values.filter((_, i) => i !== index))) yield value + tail;
    }
  }
  const letters = [...'ABCDEF'];
  const arrangements = [...permutations(letters)].filter(order => {
    const [a, b, c, d, e, f] = letters.map(letter => order.indexOf(letter));
    return a < d && d < f && b === e + 1 && Math.abs(c - d) !== 1 && f !== 5;
  }).length;
  const edges = {
    S: [['A', 2], ['B', 1], ['C', 4]], A: [['B', 1], ['D', 3], ['T', 7]], B: [['C', 2], ['D', 4], ['T', 6]],
    C: [['D', 1], ['T', 4]], D: [['T', 2]],
  };
  const cheapest = node => node === 'T' ? 0 : Math.min(...edges[node].map(([next, weight]) => weight + cheapest(next)));
  const residues = Array.from({ length: 500 }, (_, i) => i + 1).filter(n => n % 7 === 3 && [1, 4].includes(n % 5) && n % 3 !== 0);
  const series = [2, 5];
  for (let n = 2; n <= 30; n++) series.push((3 * series[n - 1] + 2 * series[n - 2] + n) % 97);
  assert.deepEqual(reasoningTasks.map(task => task.expected), [arrangements, cheapest('S'), residues.length, series[30]]);
});

function fixture({ enabled = true, unknown = false, cap = 'max_tokens' } = {}) {
  const outbound = [];
  const writes = [];
  const worker = createWorker({ now: () => now, fetcher: async (url, options) => {
    assert.equal(options.headers.authorization, `Bearer ${fakeKey}`);
    if (url === baseUrl + '/key') return Response.json({ data: keyInfo });
    if (url === baseUrl + '/models/user?output_modalities=all') return Response.json({ data: [
      { ...row, id: sample, supported_parameters: ['reasoning', cap], reasoning: { mandatory: true, supported_efforts: ['low', 'high'] } },
      { ...row, id: other, reasoning: { mandatory: true } },
      { ...row, id: 'test/classic', supported_parameters: ['temperature', 'max_completion_tokens'] },
      { ...row, id: 'openrouter/auto', reasoning: { supported_efforts: ['low'] } },
    ] });
    assert.equal(url, baseUrl + '/chat/completions');
    const body = JSON.parse(options.body);
    const task = reasoningTasks[outbound.length];
    assert.deepEqual(body, { model: sample, messages: [{ role: 'user', content: task.text }], stream: false,
      reasoning: { effort: 'low', exclude: true }, [cap]: 2048,
      provider: { allow_fallbacks: false, require_parameters: true } });
    outbound.push(body);
    if (unknown && outbound.length === 2) return Response.json({ error: 'unavailable' }, { status: 502 });
     return Response.json({ model: sample, usage: outbound.length === 1 ? { prompt_tokens: 55, completion_tokens: 13, raw: 'synthetic-private-output' } : undefined,
       choices: [{ finish_reason: outbound.length === 4 ? 'length' : 'stop',
      message: { content: `Answer: ${task.expected + Number(outbound.length === 2)}`, reasoning: 'synthetic-private-output' } }] });
  } });
  const env = { LIVE_ENABLED: 'true', REASONING_PILOT_ENABLED: String(enabled), LIVE_LIMIT: { limit: async () => ({ success: true }) },
    RESULTS: { prepare: () => ({ bind: (...params) => ({ run: async () => {
      writes.push(params);
      return { success: true, meta: { changes: 1 } };
    } }) }) } };
  function post(path, body) {
    return worker.fetch(new Request(origin + path, { method: 'POST', headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify({ baseUrl, apiKey: fakeKey, ...body }) }), env, { waitUntil() {} });
  }
  const run = body => post('/api/run', { runId: crypto.randomUUID(), modelIds: [sample], confirmed: true, shareAggregates: false, benchmarkId: reasoning.id, ...body });
  return { outbound, writes, post, run };
}

test('reasoning is opt-in and advertises only explicit low-effort text chat without changing legacy support', async () => {
  const disabled = fixture({ enabled: false });
  assert.equal((await (await disabled.post('/api/models')).json()).profiles.length, 2);
  assert.equal((await disabled.run()).status, 400);
  assert.equal(disabled.outbound.length, 0);

  const { post, run, outbound, writes } = fixture();
  const { profiles, models } = await (await post('/api/models')).json();
  assert.deepEqual(profiles.at(-1), { id: reasoning.id, casesPerModel: 4, maxOutputTokensPerModel: 8192, maxModels: 1 });
  assert.deepEqual(models.find(({ id }) => id === sample), { id: sample, supported: false, baseline: false, supportedProfiles: [reasoning.id] });
  assert.deepEqual(models.find(({ id }) => id === other).supportedProfiles, []);
  assert.deepEqual(models.find(({ id }) => id === 'openrouter/auto').supportedProfiles, []);
  assert.deepEqual(models.find(({ id }) => id === 'test/classic').supportedProfiles, ['mmlu-short/v1', 'core-short/v1']);
  assert.equal((await run({ benchmarkId: undefined })).status, 422);
  assert.equal((await run({ modelIds: [other] })).status, 422);
  assert.equal((await run({ modelIds: [sample, other] })).status, 400);
  assert.equal(outbound.length, 0);
  assert.equal(writes.length, 0);
});

test('enabling the pilot does not send reasoning payloads to generic gateways', async () => {
  let fetches = 0;
  const worker = createWorker({ gatewayFetcher: async (_url, options) => {
    fetches++;
    assert.equal(options.method, 'GET');
    return Response.json({ data: [{ ...row, id: sample, reasoning: { supported_efforts: ['low'] } }] });
  } });
  const env = { LIVE_ENABLED: 'true', REASONING_PILOT_ENABLED: 'true', LIVE_LIMIT: { limit: async () => ({ success: true }) } };
  const post = (path, body) => worker.fetch(new Request(origin + path, { method: 'POST', headers: { origin, 'content-type': 'application/json' },
    body: JSON.stringify({ baseUrl: 'https://reseller.example.com/v1', apiKey: 'fixture-only', ...body }) }), env, {});
  const response = await post('/api/models');
  assert.equal(response.status, 200);
  assert.equal((await response.json()).profiles.length, 2);
  const run = await post('/api/run', { runId: crypto.randomUUID(), modelIds: [sample], confirmed: true, shareAggregates: false, benchmarkId: reasoning.id });
  assert.equal(run.status, 400);
  assert.equal(fetches, 1);
});

test('reasoning scores only visible final answers, separates truncation, and does not store generated text', async () => {
  const { run, outbound, writes } = fixture({ cap: 'max_completion_tokens' });
  const response = await run();
  assert.equal(response.status, 200);
  const text = await response.text();
  const { report } = JSON.parse(text.trim().split('\n').at(-1));
  assert.equal(report.benchmark.id, reasoning.id);
  assert.deepEqual(report.benchmark.settings, { reasoningEffort: 'low', max_completion_tokens: 2048 });
  assert.equal(report.status, 'complete');
  assert.equal(report.models[0].comparison.status, 'no_baseline');
  assert.deepEqual(report.provenance, { status: 'not_verified', servingEndpointPinned: false });
  assert.deepEqual(report.models[0].taskResults, { planned: 4, scorable: 3, correct: 2, accuracy: 2 / 3 });
  assert.deepEqual(report.models[0].cases.map(({ usage }) => usage), [{ inputTokens: 55, outputTokens: 13 }, null, null, null]);
  assert.deepEqual(report.models[0].cases.map(({ outcome }) => outcome), ['correct', 'mismatch', 'correct', 'unscorable']);
  assert.deepEqual(report.models[0].cases.map(({ finishReason }) => finishReason), ['stop', 'stop', 'stop', 'length']);
  assert.equal(outbound.length, 4);
  assert.doesNotMatch(text + JSON.stringify(writes), /synthetic-private-output|Answer: [0-9]|sk-or-v1-/);
  assert.equal(gradeReasoning('Answer: 06', reasoningTasks[0]).outcome, 'unscorable');
});

test('reasoning stops on an unknown outcome without retry or running the next question', async () => {
  const { run, outbound } = fixture({ unknown: true });
  const response = await run();
  const { report } = JSON.parse((await response.text()).trim().split('\n').at(-1));
  assert.equal(report.stopped, 'outcome_unknown');
  assert.equal(report.status, 'partial');
  assert.deepEqual(report.interruptedCase, { model: sample, task: reasoningTasks[1].id });
  assert.equal(outbound.length, 2);
});
