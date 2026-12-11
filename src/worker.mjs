import { benchmark, baselineFor, compareModel, grade, prompt, tasks } from './benchmark.mjs';
import { core, coreTasks, gradeCore } from './core-benchmark.mjs';
import { connect, gateway, HttpError, maxModels, readJson, validModelId } from './provider.mjs';

const headers = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer' };
const json = (data, status = 200) => Response.json(data, { status, headers });
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const runTimeoutMs = 180_000;
const profiles = new Map([[benchmark.id, { benchmark, tasks }], [core.id, { benchmark: core, tasks: coreTasks }]]);

function checkSelection({ runId, modelIds, confirmed, shareAggregates }) {
  if (!uuid.test(typeof runId === 'string' ? runId : '') || !Array.isArray(modelIds) || modelIds.length < 1 ||
    modelIds.length > maxModels || new Set(modelIds).size !== modelIds.length || !modelIds.every(validModelId)) {
    throw new HttpError(400, 'bad_selection');
  }
  if (confirmed !== true || typeof shareAggregates !== 'boolean') throw new HttpError(400, 'confirmation_required');
}

function store(db) {
  return {
    async claim(report, shareAggregates) {
      const inserted = await db.prepare(`INSERT INTO runs (id, provider, benchmark_id, started_at, status, allow_public_aggregates)
        VALUES (?, ?, ?, ?, 'running', ?) ON CONFLICT(id) DO NOTHING`)
        .bind(report.id, report.providerName, report.benchmark.id, report.startedAt, Number(shareAggregates)).run();
      if (!inserted.success) throw new HttpError(503, 'storage_unavailable');
      if (inserted.meta.changes !== 1) throw new HttpError(409, 'run_already_submitted');
    },
    async save(report) {
      // This structure contains only result fields built by the Worker, never an upstream body, key, URL, or user identity.
      const results = { stopped: report.stopped, interruptedCase: report.interruptedCase ?? null, models: report.models };
      const saved = await db.prepare(`UPDATE runs SET finished_at = ?, status = ?, results_json = ? WHERE id = ? AND status = 'running'`)
        .bind(report.finishedAt, report.status, JSON.stringify(results), report.id).run();
      if (!saved.success || saved.meta.changes !== 1) throw new HttpError(503, 'storage_unavailable');
    },
  };
}

function runStream(report, provider, signal, storage, now, ctx, abort, selectedTasks, eligible) {
  const { readable, writable } = new TransformStream();
  const writer = writable.getWriter();
  const encoder = new TextEncoder();
  const send = (type, payload) => writer.write(encoder.encode(`${JSON.stringify({ type, ...payload })}\n`));
  let disconnected = false;
  void writer.closed.catch(() => { disconnected = true; abort.abort(); });
  const emit = async (type, payload) => {
    if (!disconnected) await send(type, payload).catch(() => { disconnected = true; abort.abort(); });
  };

  const total = selectedTasks.length * report.models.length;
  const legacy = report.benchmark.id === benchmark.id;
  const execute = async () => {
    let completed = 0;
    let current = null;
    try {
      await emit('progress', { completed, total });
      for (const model of report.models) {
        for (const task of selectedTasks) {
          signal.throwIfAborted();
          await emit('progress', { model: model.id, task: task.id, completed, total });
          signal.throwIfAborted();
          current = { model: model.id, task: task.id };
          model.attempted++;
          const result = await provider.complete(model.id, legacy ? prompt(task) : task.text, legacy ? benchmark.settings : task.settings, eligible.get(model.id).tokenLimitField);
          const score = result.finish !== 'stop' ? { choice: null, outcome: 'unscorable' }
            : legacy ? grade(result.content, task.expected) : gradeCore(result.content, task);
          model.cases.push({ id: task.id, topic: task.topic, ...(legacy ? { expected: task.expected } : {}), reportedModel: result.reportedModel, ...score });
          current = null;
          completed++;
        }
      }
      await emit('progress', { completed, total });
    } catch (error) {
      report.stopped = signal.aborted ? 'run_interrupted' : error instanceof HttpError ? error.code : 'outcome_unknown';
      report.interruptedCase = current;
    }
    for (const model of report.models) {
      model.correct = model.cases.filter(({ outcome }) => outcome === 'correct').length;
      model.mismatches = model.cases.filter(({ outcome }) => outcome === 'mismatch').length;
      model.unscorable = model.cases.length - model.correct - model.mismatches;
      model.status = model.cases.length === selectedTasks.length ? (model.unscorable ? 'unscorable_cases' : 'scored')
        : model.attempted ? 'incomplete' : 'not_run';
      model.comparison = legacy ? compareModel(model.cases, baselineFor(model.id)) : { status: 'no_baseline' };
    }
    report.finishedAt = new Date(now()).toISOString();
    report.status = report.stopped ? 'partial' : 'complete';
    try {
      await storage.save(report);
      report.saved = true;
    } catch {
      report.saved = false;
    }
    await emit('report', { report });
  };
  ctx.waitUntil(execute().finally(() => writer.close().catch(() => {})).catch(() => {}));
  return new Response(readable, { headers: { ...headers, 'content-type': 'application/x-ndjson; charset=utf-8' } });
}

function relayFetch(env, fetcher, local) {
  const url = env.GATEWAY_RELAY_URL;
  const token = env.GATEWAY_RELAY_TOKEN;
  if (!url || typeof token !== 'string' || token.length < 32) throw new HttpError(503, 'gateway_unavailable');
  try {
    const parsed = new URL(url);
    const localRelay = local && parsed.protocol === 'http:' && parsed.hostname === '127.0.0.1';
    if ((!localRelay && parsed.protocol !== 'https:') || parsed.pathname !== '/gateway' || parsed.username || parsed.password || parsed.search || parsed.hash) throw new Error();
  } catch { throw new HttpError(503, 'gateway_unavailable'); }
  return (target, options) => fetcher(url, {
    method: 'POST', redirect: 'manual', cache: 'no-store', signal: options.signal,
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ target, method: options.method, authorization: options.headers.authorization, payload: options.body }),
  });
}

export function createWorker({ fetcher = (...args) => fetch(...args), gatewayFetcher, now = Date.now } = {}) {
  return {
    async fetch(request, env, ctx) {
      const { pathname, origin, protocol, hostname } = new URL(request.url);
      if (pathname !== '/api/models' && pathname !== '/api/run') return json({ error: 'not_found' }, 404);
      if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);
      if (protocol !== 'https:' && hostname !== '127.0.0.1' && hostname !== 'localhost') return json({ error: 'https_required' }, 400);
      if (env.LIVE_ENABLED !== 'true') return json({ error: 'live_disabled' }, 503);
      if (request.headers.get('origin') !== origin || request.headers.get('sec-fetch-site') === 'cross-site') {
        return json({ error: 'cross_origin' }, 403);
      }
      if (request.headers.get('content-type')?.split(';')[0] !== 'application/json') return json({ error: 'json_required' }, 415);
      try {
        if (!(await env.LIVE_LIMIT.limit({ key: `${pathname}:${request.headers.get('cf-connecting-ip') ?? 'local'}` })).success) {
          return json({ error: 'busy' }, 429);
        }
        const body = await readJson(request.body, 4096, new HttpError(400, 'bad_request'));
        if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'bad_request');
        const connection = connect(body);
        const { id, name } = connection;
        const abort = new AbortController();
        const signal = AbortSignal.any([request.signal, abort.signal, AbortSignal.timeout(runTimeoutMs)]);
        const provider = gateway({ connection, apiKey: body.apiKey, signal, now,
          fetcher: id === 'openrouter' ? fetcher : gatewayFetcher ?? relayFetch(env, fetcher, ['127.0.0.1', 'localhost'].includes(hostname)) });
        const profile = profiles.get(body.benchmarkId === undefined ? benchmark.id : body.benchmarkId);
        if (pathname === '/api/run') {
          checkSelection(body);
          if (!profile) throw new HttpError(400, 'bad_selection');
        }
        const keyExpiry = await provider.verifyKey();
        const models = await provider.models();
        if (pathname === '/api/models') {
          return json({ provider: id, providerName: name, budgetVerified: keyExpiry !== null, models: models.map(({ id, supported }) => ({ id, supported, baseline: Boolean(baselineFor(id)) })), maxModels, benchmark, casesPerModel: tasks.length,
            profiles: [...profiles.values()].map(({ benchmark, tasks }) => ({ id: benchmark.id, casesPerModel: tasks.length,
              maxOutputTokensPerModel: tasks.reduce((sum, task) => sum + (task.settings ?? benchmark.settings).max_completion_tokens, 0) })) });
        }
        if (keyExpiry !== null && keyExpiry - now() < runTimeoutMs) throw new HttpError(403, 'key_expiring');
        const eligible = new Map(models.filter(({ supported }) => supported).map(model => [model.id, model]));
        if (!body.modelIds.every((id) => eligible.has(id))) throw new HttpError(422, 'model_unavailable');
        const report = {
          id: body.runId, provider: id, providerName: name, budgetVerified: keyExpiry !== null,
          startedAt: new Date(now()).toISOString(), benchmark: profile.benchmark,
          allowPublicAggregates: body.shareAggregates, stopped: null, casesPerModel: profile.tasks.length,
          models: body.modelIds.map((id) => ({ id, attempted: 0, cases: [] })),
        };
        const storage = store(env.RESULTS);
        try {
          await storage.claim(report, body.shareAggregates);
        } catch (error) {
          if (error instanceof HttpError) throw error;
          throw new HttpError(503, 'storage_unavailable');
        }
        return runStream(report, provider, signal, storage, now, ctx, abort, profile.tasks, eligible);
      } catch (error) {
        return error instanceof HttpError ? json({ error: error.code }, error.status) : json({ error: 'unavailable' }, 502);
      }
    },
  };
}

export default createWorker();
