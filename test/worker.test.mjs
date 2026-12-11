import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, before, test } from 'node:test';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { benchmark, compareModel, grade, tasks } from '../src/benchmark.mjs';
import { core, coreTasks, gradeCore } from '../src/core-benchmark.mjs';
import { validateTestKey } from '../src/provider.mjs';
import { reasoning } from '../src/reasoning-benchmark.mjs';
import { createWorker } from '../src/worker.mjs';
import { baseUrl, coreAnswers, customBase, fakeKey, fixtureFetch, fixtureReasoner, ids, keyInfo, now } from './fixture.mjs';

let mf, db;
const site = 'https://api-crasher.test';
const localhost = 'http://localhost';
const headers = { origin: site, 'content-type': 'application/json' };
const connection = { baseUrl, apiKey: fakeKey };
const selection = (modelIds) => ({ ...connection, runId: crypto.randomUUID(), modelIds, confirmed: true, shareAggregates: false });
const post = (path, body, extraHeaders) => mf.dispatchFetch(site + path, {
  method: 'POST', body: JSON.stringify(body), headers: { ...headers, ...extraHeaders },
});

before(async () => {
  mf = new Miniflare(convertV4MiniflareOptions({
    modulesRoot: '.', modules: ['test/fixture-worker.mjs', 'test/fixture.mjs', 'src/worker.mjs', 'src/provider.mjs', 'src/benchmark.mjs', 'src/core-benchmark.mjs', 'src/profiles.mjs', 'src/reasoning-benchmark.mjs']
      .map(path => ({ type: 'ESModule', path })), compatibilityDate: '2026-12-01',
    d1Databases: ['RESULTS'], bindings: { LIVE_ENABLED: 'true' },
  }));
  db = await mf.getD1Database('RESULTS');
  const migration = await readFile(new URL('../migrations/0001_runs.sql', import.meta.url), 'utf8');
  await db.batch(migration.split(';').filter(sql => sql.trim()).map(sql => db.prepare(sql)));
});
after(async () => { await mf?.dispose(); });

test('key needs a temporary non-management, non-resetting cap, including BYOK', () => {
  assert.equal(validateTestKey(keyInfo, now), Date.parse(keyInfo.expires_at));
  for (const change of [
    { expires_at: null }, { expires_at: new Date(now + 86_400_001).toISOString() },
    { expires_at: new Date(now).toISOString() }, { limit: 5.01 }, { limit: null },
    { include_byok_in_limit: false }, { limit_reset: 'daily' },
  ]) assert.throws(() => validateTestKey({ ...keyInfo, ...change }, now), { code: 'key_limits_required' });
  assert.throws(() => validateTestKey({ ...keyInfo, is_management_key: true }, now), { code: 'test_key_required' });
  assert.throws(() => validateTestKey({ ...keyInfo, limit_remaining: 0 }, now), { code: 'budget_exhausted' });
});

test('catalog is key-scoped, deduplicated and sanitized; unsupported entries stay visible', async () => {
  const response = await post('/api/models', connection);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const catalog = await response.json();
  assert.equal(catalog.providerName, 'OpenRouter');
  assert.deepEqual(catalog.models, [ids.exact, ids.wrong, ids.failed, ids.media].map(id => ({ id, supported: id !== ids.media, baseline: false })));
  assert.deepEqual(catalog.profiles, [{ id: benchmark.id, casesPerModel: 9, maxOutputTokensPerModel: 1152 }, { id: core.id, casesPerModel: 11, maxOutputTokensPerModel: 2048 }]);
  assert.doesNotMatch(JSON.stringify(catalog), /sk-or-v1-/);
});

test('rejects other origins and endpoints, unsupported models and unconfirmed dispatch', async () => {
  for (const [path, body, extraHeaders, expected, code] of [
    ['/api/models', connection, { origin: 'https://other.test' }, 403, 'cross_origin'],
    ['/api/models', { ...connection, baseUrl: 'https://127.0.0.1/api/v1' }, {}, 400, 'unsupported_provider'],
    ['/api/models', { ...connection, apiKey: `sk-or-v1-${'outdated'.repeat(7)}` }, {}, 401, 'invalid_key'],
    ['/api/run', { ...selection([ids.exact]), confirmed: false }, {}, 400, 'confirmation_required'],
    ['/api/run', selection([ids.media]), {}, 422, 'model_unavailable'],
    ['/api/run', selection([ids.exact, ids.exact]), {}, 400, 'bad_selection'],
    ['/api/run', { ...selection([ids.exact]), benchmarkId: 'made-up/v1' }, {}, 400, 'bad_selection'],
  ]) {
    const response = await post(path, body, extraHeaders);
    assert.equal(response.status, expected);
    assert.deepEqual(await response.json(), { error: code });
  }
  assert.equal(await db.prepare('SELECT count(*) AS total FROM runs').first('total'), 0);
});

test('a different gateway uses its own key, standard catalog and chat format without an OpenRouter dependency', async () => {
  const credentials = { baseUrl: customBase + '/', apiKey: 'reseller_42' };
  const listing = await post('/api/models', credentials);
  assert.equal(listing.status, 200);
  const catalog = await listing.json();
  assert.equal(catalog.providerName, 'test-gateway.example.com');
  assert.equal(catalog.budgetVerified, false);
  assert.deepEqual(catalog.models.map(({ id, supported }) => [id, supported]), [['plain-model', true], ['vendor/family/model@2026', true], ['image-only', false]]);
  const body = { ...selection(['plain-model', 'vendor/family/model@2026']), ...credentials };
  const { report } = await consume(await post('/api/run', body));
  assert.equal(report.models[1].correct, 9);
  assert.equal(report.budgetVerified, false);
  const saved = await db.prepare('SELECT * FROM runs WHERE id = ?').bind(body.runId).first();
  assert.equal(saved.provider, catalog.providerName);
  assert.ok(!JSON.stringify(saved).includes(credentials.baseUrl) && !JSON.stringify(saved).includes(credentials.apiKey));
});

test('without an authenticated relay, custom targets fail closed and never reach platform fetch', async () => {
  const worker = createWorker({ fetcher() { assert.fail('Unexpected outbound fetch'); } });
  const result = await worker.fetch(new Request(site + '/api/models', {
    method: 'POST', headers, body: JSON.stringify({ baseUrl: customBase, apiKey: 'reseller_42' }),
  }), { LIVE_ENABLED: 'true', LIVE_LIMIT: { limit: async () => ({ success: true }) } }, {});
  assert.equal(result.status, 503);
  assert.deepEqual(await result.json(), { error: 'gateway_unavailable' });
});

async function consume(response) {
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /ndjson/);
  const text = await response.text();
  assert.doesNotMatch(text, /sk-or-v1-/);
  const events = text.trim().split('\n').map(line => JSON.parse(line));
  assert.equal(events.at(-1).type, 'report');
  return { events, report: events.at(-1).report };
}

test('Core scores all cases, persists a separate profile, and never saves generated text', async () => {
  const body = { ...selection([ids.exact, ids.wrong]), benchmarkId: core.id };
  const { events, report } = await consume(await post('/api/run', body));
  assert.equal(events.at(-2).completed, 22);
  assert.equal(report.benchmark.id, core.id);
  assert.equal(report.casesPerModel, 11);
  assert.deepEqual(report.models.map(({ correct, mismatches }) => [correct, mismatches]), [[11, 0], [10, 1]]);
  const row = await db.prepare('SELECT * FROM runs WHERE id = ?').bind(body.runId).first();
  assert.equal(row.benchmark_id, core.id);
  assert.doesNotMatch(JSON.stringify({ row, report }), /under blue skies|bookingRequired|Answer: 42/);
  const generic = { ...selection(['plain-model']), baseUrl: customBase, apiKey: 'reseller_42', benchmarkId: core.id };
  assert.equal((await consume(await post('/api/run', generic))).report.models[0].correct, 11);
});

test('Core rules reject malformed numbers, extra output and duplicate JSON keys', () => {
  assert.deepEqual(coreTasks.map((task, index) => gradeCore(coreAnswers[index], task).outcome), Array(11).fill('correct'));
  assert.equal(gradeCore('Answer: 43 seats', coreTasks[0]).outcome, 'unscorable');
  assert.equal(gradeCore('The result is [orbit/fern/pebble]', coreTasks[6]).outcome, 'mismatch');
  assert.equal(gradeCore('{"code":"BX-4","available":9,"available":5}', coreTasks[8]).outcome, 'unscorable');
  assert.equal(gradeCore('{"available":8,"code":"BX-4"}', coreTasks[8]).outcome, 'mismatch');
  assert.equal(gradeCore('{"available":5,"code":"BX-4",}', coreTasks[8]).outcome, 'unscorable');
});

test('one reasoning fixture model runs end to end and writes a private D1 report', async () => {
  const worker = createWorker({ fetcher: (url, options) => fixtureFetch(url, options, { reasoning: true }), now: () => now });
  const body = { ...selection([fixtureReasoner]), benchmarkId: reasoning.id };
  const response = await worker.fetch(new Request(site + '/api/run', { method: 'POST', headers, body: JSON.stringify(body) }),
    { RESULTS: db, LIVE_ENABLED: 'true', REASONING_PILOT_ENABLED: 'true', LIVE_LIMIT: { limit: async () => ({ success: true }) } }, { waitUntil() {} });
  const { report } = await consume(response);
  assert.equal(report.models[0].correct, 4);
  assert.equal(report.saved, true);
  const row = await db.prepare('SELECT * FROM runs WHERE id = ?').bind(body.runId).first();
  assert.equal(row.benchmark_id, reasoning.id);
  assert.equal(row.allow_public_aggregates, 0);
  assert.deepEqual(JSON.parse(row.results_json).models, report.models);
});

test('two models stream per-case progress, score mismatches and persist only sanitized results', async () => {
  const body = selection([ids.exact, ids.wrong]);
  const { events, report } = await consume(await post('/api/run', body));
  assert.equal(events[0].completed, 0);
  assert.equal(events.at(-2).completed, 18);
  assert.equal(report.status, 'complete');
  assert.equal(report.saved, true);
  assert.deepEqual(report.models.map(model => [model.correct, model.mismatches, model.comparison.status]), [[9, 0, 'no_baseline'], [8, 1, 'no_baseline']]);
  assert.equal(report.models[1].cases[0].choice, 'A');
  assert.equal(report.models[1].cases[0].reportedModel, ids.wrong);
  const saved = await db.prepare('SELECT * FROM runs WHERE id = ?').bind(body.runId).first();
  assert.equal(saved.allow_public_aggregates, 0);
  assert.equal(saved.provider, 'OpenRouter');
  assert.equal(saved.benchmark_id, benchmark.id);
  assert.equal(saved.finished_at, report.finishedAt);
  assert.equal(saved.started_at, report.startedAt);
  assert.equal(saved.status, 'complete');
  assert.deepEqual(JSON.parse(saved.results_json).models, report.models);
  for (const secret of [fakeKey, baseUrl, site]) assert.ok(!JSON.stringify(saved).includes(secret));
});

for (const [profile, questions] of [[benchmark, tasks], [core, coreTasks]]) {
  test(`${profile.id}: unknown outcomes stop immediately and duplicate runs do not redispatch`, async () => {
    const body = { ...selection([ids.failed, ids.exact]), shareAggregates: true, benchmarkId: profile.id };
    const { report } = await consume(await post('/api/run', body));
    assert.equal(report.stopped, 'outcome_unknown');
    assert.deepEqual(report.interruptedCase, { model: ids.failed, task: questions[1].id });
    assert.equal(report.status, 'partial');
    assert.deepEqual(report.models.map(model => [model.status, model.attempted, model.cases.length]), [['incomplete', 2, 1], ['not_run', 0, 0]]);
    const saved = await db.prepare('SELECT status, allow_public_aggregates FROM runs WHERE id = ?').bind(body.runId).first();
    assert.deepEqual(saved, { status: 'partial', allow_public_aggregates: 1 });
    const duplicate = await post('/api/run', { ...body, benchmarkId: profile.id === core.id ? benchmark.id : core.id });
    assert.equal(duplicate.status, 409);
    assert.deepEqual(await duplicate.json(), { error: 'run_already_submitted' });
  });
}

test('storage failure blocks dispatch and live mode is disabled by default', async () => {
  let calls = 0;
  const worker = createWorker({ fetcher: (...args) => { calls++; return fixtureFetch(...args); }, now: () => now });
  const request = () => new Request(`${localhost}/api/run`, {
    method: 'POST', body: JSON.stringify(selection([ids.exact])), headers: { ...headers, origin: localhost },
  });
  const env = { LIVE_LIMIT: { limit: async () => ({ success: true }) } };
  assert.equal((await worker.fetch(request(), env, {})).status, 503);
  assert.equal(calls, 0);
  const response = await worker.fetch(request(), { ...env, LIVE_ENABLED: 'true', RESULTS: { prepare() { throw new Error(fakeKey); } } }, {});
  assert.equal(response.status, 503);
  assert.equal(calls, 2);
  assert.deepEqual(await response.json(), { error: 'storage_unavailable' });
});

test('response stream cancellation aborts the in-flight call and never dispatches a second call', async () => {
  let notify, calls = 0, deferred;
  const dispatched = new Promise(resolve => { notify = resolve; });
  const worker = createWorker({ fetcher(url, options) {
    if (!url.endsWith('/chat/completions')) return fixtureFetch(url, options);
    calls++;
    notify();
    return new Promise((resolve, reject) => {
      options.signal.addEventListener('abort', () => reject(options.signal.reason), { once: true });
    });
  }, now: () => now });
  const body = selection([ids.exact]);
  const response = await worker.fetch(new Request(`${localhost}/api/run`, {
    method: 'POST', body: JSON.stringify(body), headers: { ...headers, origin: localhost },
  }), { RESULTS: db, LIVE_ENABLED: 'true', LIVE_LIMIT: { limit: async () => ({ success: true }) } }, { waitUntil(task) { deferred = task; } });
  const reader = response.body.getReader();
  await reader.read();
  await reader.read();
  await dispatched;
  await reader.cancel();
  await deferred;
  assert.equal(calls, 1);
  const saved = await db.prepare('SELECT status, results_json FROM runs WHERE id = ?').bind(body.runId).first();
  assert.equal(saved.status, 'partial');
  assert.equal(JSON.parse(saved.results_json).stopped, 'run_interrupted');
});

test('scoring is strict; different case profiles with equal scores do not match', () => {
  assert.deepEqual(grade('Answer: A\nAnswer: D', 'D'), { choice: 'D', outcome: 'correct' });
  assert.deepEqual(grade('Probably D', 'D'), { choice: null, outcome: 'unscorable' });
  const baseline = { id: 'synthetic-baseline', reportedModel: 'test/version', correctByCase: Object.fromEntries(tasks.map(({ id }, index) => [id, index !== 0])) };
  const cases = tasks.map(({ id }, index) => ({ id, reportedModel: baseline.reportedModel, outcome: index === 1 ? 'mismatch' : 'correct' }));
  assert.deepEqual(compareModel(cases, baseline), { status: 'different_on_cases', baselineId: baseline.id, changedCases: tasks.slice(0, 2).map(({ id }) => id) });
  assert.equal(compareModel(cases.slice(1), baseline).status, 'incomplete');
  assert.equal(compareModel([{ ...cases[0], reportedModel: null }, ...cases.slice(1)], baseline).status, 'version_unverified');
  assert.equal(compareModel(cases, null).status, 'no_baseline');
});
