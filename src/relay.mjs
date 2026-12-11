import { timingSafeEqual } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { createServer } from 'node:http';
import { request } from 'node:https';
import { pipeline } from 'node:stream/promises';
import { pathToFileURL } from 'node:url';
import ipaddr from 'ipaddr.js';
import { parse as parseDomain } from 'tldts';
import { benchmark, prompt, tasks } from './benchmark.mjs';
import { coreTasks } from './core-benchmark.mjs';
import { connect, validModelId } from './provider.mjs';

const prompts = new Map([...tasks.map(task => [prompt(task), benchmark.settings]), ...coreTasks.map(task => [task.text, task.settings])]);
const globalV6 = ipaddr.parse('2000::');

export function isPublicAddress(address) {
  if (!ipaddr.isValid(address) || address.includes('%')) return false;
  const parsed = ipaddr.parse(address);
  if (parsed.range() !== 'unicast') return false;
  if (parsed.kind() === 'ipv4') return address !== '168.63.129.16';
  return parsed.match(globalV6, 3);
}

export async function resolvePublicHost(host, resolve = lookup) {
  const { domain, isIcann } = parseDomain(host, { extractHostname: false, validateHostname: true });
  if (!domain || !isIcann) throw new Error('Public hostname required');
  const records = await resolve(host, { all: true, verbatim: true });
  if (!records.length || records.some(({ address, family }) => !isPublicAddress(address) || ipaddr.parse(address).kind() !== `ipv${family}`)) {
    throw new Error('Public address required');
  }
  return records.find(record => record.family === 4) ?? records[0];
}

export function validateRelayCall(body) {
  if (typeof body?.target !== 'string' || typeof body.authorization !== 'string' || !body.authorization.startsWith('Bearer ')) throw new Error();
  const match = /^(.*)(\/chat\/completions|\/models)$/.exec(body.target);
  if (!match) throw new Error();
  const [, baseUrl, route] = match;
  const connection = connect({ baseUrl, apiKey: body.authorization.slice(7) });
  const target = new URL(connection.baseUrl + route);
  if (target.href !== body.target) throw new Error();
  if (route === '/models' && body.method === 'GET' && body.payload === undefined) return { target, payload: null };
  if (route !== '/chat/completions' || body.method !== 'POST' || typeof body.payload !== 'string') throw new Error();
  const { model, messages, temperature, max_tokens, max_completion_tokens, stream } = JSON.parse(body.payload);
  const settings = prompts.get(messages?.[0]?.content);
  const cap = max_tokens === undefined ? { max_completion_tokens } : { max_tokens };
  if (!validModelId(model) || !Array.isArray(messages) || messages.length !== 1 || messages[0]?.role !== 'user' ||
    !settings || temperature !== settings.temperature || (max_tokens !== undefined && max_completion_tokens !== undefined) ||
    (max_tokens ?? max_completion_tokens) !== settings.max_completion_tokens || stream !== false) throw new Error();
  return { target, payload: JSON.stringify({ model, messages: [{ role: 'user', content: messages[0].content }], temperature, ...cap, stream }) };
}

export function createRelay({ token, resolve, dial = request }) {
  if (typeof token !== 'string' || !/^[\x21-\x7e]{32,512}$/.test(token)) throw new Error('Set GATEWAY_RELAY_TOKEN (32+ characters)');
  const expected = Buffer.from(`Bearer ${token}`);
  return createServer({ requestTimeout: 10_000, headersTimeout: 5_000 }, async (req, res) => {
    const fail = status => { if (!res.headersSent) res.writeHead(status, { 'cache-control': 'no-store' }).end(); else res.destroy(); };
    if (req.method !== 'POST' || req.url !== '/gateway') return fail(404);
    const given = Buffer.from(req.headers.authorization ?? '');
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) return fail(403);
    if (req.headers['content-type'] !== 'application/json') return fail(415);
    try {
      let size = 0;
      const chunks = [];
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 8192) return fail(413);
        chunks.push(chunk);
      }
      let body, call, pinned;
      try {
        body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        call = validateRelayCall(body);
        pinned = await resolvePublicHost(call.target.hostname, resolve);
      } catch { return fail(421); }
      if (res.destroyed) return;
      const abort = new AbortController();
      res.once('close', () => abort.abort());
      const timeout = AbortSignal.timeout(call.payload ? 18_000 : 8_000);
      const upstream = dial(call.target, {
        method: body.method, agent: false, autoSelectFamily: false, family: pinned.family,
        // Preserve the hostname for SNI and certificate validation, but connect only to the vetted IP.
        lookup: (_host, options, done) => options.all ? done(null, [pinned]) : done(null, pinned.address, pinned.family),
        signal: AbortSignal.any([abort.signal, timeout]),
        headers: { authorization: body.authorization, accept: 'application/json', 'accept-encoding': 'identity',
          ...(call.payload ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(call.payload) } : {}) },
      }, async response => {
        const status = response.statusCode;
        if (status === 421 || (status >= 300 && status < 400)) { response.destroy(); return fail(502); }
        res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
        await pipeline(response, res).catch(() => res.destroy());
      });
      upstream.once('error', () => { if (!res.destroyed) fail(502); });
      upstream.end(call.payload ?? undefined);
    } catch { if (!res.destroyed) fail(502); }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.GATEWAY_RELAY_PORT ?? 8790);
  createRelay({ token: process.env.GATEWAY_RELAY_TOKEN }).listen(port, '127.0.0.1', () => {
    process.stdout.write(`Gateway relay listening on 127.0.0.1:${port}\n`);
  });
}
