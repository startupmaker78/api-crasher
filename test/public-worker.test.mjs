import assert from 'node:assert/strict';
import { test } from 'node:test';
import worker, { publicGatewayFetcher } from '../src/public-worker.mjs';

test('public egress accepts only public HTTPS gateway targets and never follows a redirect', async () => {
  const calls = [];
  const fetcher = publicGatewayFetcher(async (target, options) => {
    calls.push({ target, options });
    return new Response(null, { status: 307, headers: { location: 'https://other.example.com/models' } });
  });
  for (const host of ['127.0.0.1', 'internal.lan', 'apicrasher.com', 'sub.apicrasher.com', 'openrouter.ai',
    'nolim-crash-test.a-voronkovpro.workers.dev', 'api.openai.com', 'api.anthropic.com', 'generativelanguage.googleapis.com']) {
    assert.equal((await fetcher(`https://${host}/v1/models`, {})).status, 421);
  }
  const target = 'https://gateway.example.com/v1/models';
  assert.equal((await fetcher(target, { method: 'GET', headers: { authorization: 'Bearer fixture-only' } })).status, 307);
  assert.deepEqual(calls, [{ target, options: { method: 'GET', headers: { authorization: 'Bearer fixture-only' }, redirect: 'manual', cache: 'no-store' } }]);
});

test('public Worker refuses execution outside the Cloudflare production entrypoint', async () => {
  assert.equal((await worker.fetch(new Request('https://apicrasher.com/api/models'), {}, {})).status, 404);
  const request = new Request('https://another.example.com/api/models');
  Object.defineProperty(request, 'cf', { value: { colo: 'TEST' } });
  assert.equal((await worker.fetch(request, {}, {})).status, 404);
});
