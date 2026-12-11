import assert from 'node:assert/strict';
import { once } from 'node:events';
import { PassThrough, Readable } from 'node:stream';
import { test } from 'node:test';
import { prompt, tasks } from '../src/benchmark.mjs';
import { coreTasks } from '../src/core-benchmark.mjs';
import { connect } from '../src/provider.mjs';
import { createRelay, isPublicAddress, resolvePublicHost, validateRelayCall } from '../src/relay.mjs';
import { createWorker } from '../src/worker.mjs';

const token = 'relay-test-only-token-with-more-than-32-characters';
const host = 'gateway.example.com';
const target = `https://${host}/v1/models`;
const record = { address: '93.184.216.34', family: 4 };
const list = { target, method: 'GET', authorization: 'Bearer testkey123' };

test('only public HTTPS hostname endpoints are accepted in the connection form', () => {
  for (const baseUrl of ['https://127.0.0.1/v1', 'https://[::1]/v1', 'http://example.com/v1',
    'https://example.com:8443/v1', 'https://user@example.com/v1', 'https://example.com/v1?foo=bar',
    'https://example.com/v1#fragment', 'https://service.localhost/v1']) {
    assert.throws(() => connect({ baseUrl, apiKey: 'secret' }), { code: 'unsupported_provider' });
  }
  assert.equal(connect({ baseUrl: 'https://Gateway.Example.com/v1/', apiKey: 'token' }).baseUrl, `https://${host}/v1`);
});

test('egress filters non-public addresses and fails closed on mixed DNS answers', async () => {
  for (const address of ['127.0.0.1', '10.0.0.1', '192.168.10.1', '169.254.169.254', '100.64.1.1',
    '168.63.129.16', '224.0.0.1', '::', '::1', '::ffff:127.0.0.1', 'fe80::1', 'fc00::1', '2002:c0a8:101::', '2001:db8::1']) {
    assert.equal(isPublicAddress(address), false, address);
  }
  assert.equal(isPublicAddress('2606:4700:4700::1111'), true);
  assert.deepEqual(await resolvePublicHost(host, async () => [record]), record);
  await assert.rejects(resolvePublicHost(host, async () => [record, { address: '10.1.0.1', family: 4 }]));
  await assert.rejects(resolvePublicHost('test.internal', async () => { assert.fail('Unexpected DNS lookup'); }));
});

test('relay accepts only standard model discovery and the fixed benchmark requests', () => {
  assert.equal(validateRelayCall(list).target.href, target);
  const chat = { ...list, target: `https://${host}/v1/chat/completions`, method: 'POST' };
  const payload = { model: 'plain-model', messages: [{ role: 'user', content: prompt(tasks[0]) }], stream: false, max_tokens: 128, temperature: 0 };
  assert.ok(validateRelayCall({ ...chat, payload: JSON.stringify(payload) }));
  const task = coreTasks.find(({ topic }) => topic === 'json');
  const { max_tokens, ...request } = payload;
  const coreRequest = { ...request, messages: [{ role: 'user', content: task.text }], max_completion_tokens: task.settings.max_completion_tokens };
  const validate = body => validateRelayCall({ ...chat, payload: JSON.stringify(body) });
  assert.deepEqual(JSON.parse(validate(coreRequest).payload), coreRequest);
  assert.throws(() => validate({ ...coreRequest, max_tokens }));
  assert.throws(() => validate({ ...coreRequest, max_completion_tokens: max_tokens }));
  assert.throws(() => validate({ ...coreRequest, messages: [{ role: 'user', content: 'Not a benchmark prompt' }] }));
  assert.throws(() => validateRelayCall({ ...chat, payload: JSON.stringify({ ...payload, max_tokens: 9999 }) }));
  assert.throws(() => validateRelayCall({ ...list, target: `https://${host}/internal` }));
});

test('authenticated relay preserves TLS hostname and dials only the validated address; never follows redirects', async () => {
  let dialed = 0;
  const server = createRelay({ token, resolve: async () => [record], dial(url, options, onResponse) {
    dialed++;
    assert.equal(url.hostname, host);
    assert.equal(options.headers.authorization, list.authorization);
    options.lookup(host, {}, (error, address, family) => assert.deepEqual([error, address, family], [null, record.address, 4]));
    const req = new PassThrough();
    queueMicrotask(() => {
      const response = Readable.from(['{"data":[]}']);
      response.statusCode = dialed === 1 ? 200 : 307;
      onResponse(response);
    });
    return req;
  } }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const url = `http://127.0.0.1:${server.address().port}/gateway`;
    const post = (body, key = token) => fetch(url, { method: 'POST', body: JSON.stringify(body), headers: {
      authorization: `Bearer ${key}`, 'content-type': 'application/json',
    } });
    assert.equal((await post(list, 'wrong')).status, 403);
    assert.equal((await post({ ...list, target: 'https://127.0.0.1/models' })).status, 421);
    assert.equal(dialed, 0);
    assert.deepEqual(await (await post(list)).json(), { data: [] });
    assert.equal((await post(list)).status, 502);
    assert.equal(dialed, 2);
  } finally { server.closeAllConnections(); server.close(); }
});

test('Worker sends generic discovery through the authenticated relay and rejects an absent catalog', async () => {
  let dialed = 0;
  const server = createRelay({ token, resolve: async () => [record], dial(url, options, onResponse) {
    assert.equal(url.href, target);
    assert.equal(options.headers.authorization, list.authorization);
    const req = new PassThrough();
    const status = ++dialed === 1 ? 200 : 404;
    queueMicrotask(() => {
      const response = Readable.from(['{"data":[{"id":"plain-model"}]}']);
      response.statusCode = status;
      onResponse(response);
    });
    return req;
  } }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const relay = `http://127.0.0.1:${server.address().port}/gateway`;
    const worker = createWorker({ fetcher(url, options) {
      assert.equal(url, relay);
      return fetch(url, options);
    } });
    const origin = 'http://127.0.0.1:8788';
    const discover = () => worker.fetch(new Request(origin + '/api/models', {
      method: 'POST', headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify({ baseUrl: `https://${host}/v1`, apiKey: 'testkey123' }),
    }), { GATEWAY_RELAY_URL: relay, GATEWAY_RELAY_TOKEN: token, LIVE_ENABLED: 'true',
      LIVE_LIMIT: { limit: async () => ({ success: true }) } }, {});
    const catalog = await (await discover()).json();
    assert.equal(catalog.providerName, host);
    assert.deepEqual(catalog.models, [{ id: 'plain-model', supported: true, baseline: false }]);
    const missing = await discover();
    assert.equal(missing.status, 422);
    assert.deepEqual(await missing.json(), { error: 'catalog_unavailable' });
    assert.equal(dialed, 2);
  } finally { server.closeAllConnections(); server.close(); }
});
