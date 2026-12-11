import { parse as parseDomain } from 'tldts';
import { createWorker } from './worker.mjs';

const ownHosts = new Set(['apicrasher.com', 'nolim-crash-test.a-voronkovpro.workers.dev']);
const directVendors = new Set(['api.openai.com', 'api.anthropic.com', 'generativelanguage.googleapis.com', 'aiplatform.googleapis.com']);

// Cloudflare's strictly-public global fetch is the egress boundary. Do not run
// this entrypoint on self-hosted workerd or attach any private network bindings.
export function publicGatewayFetcher(fetcher = (...args) => fetch(...args)) {
  return (url, options) => {
    const target = new URL(url);
    const host = target.hostname;
    const { domain, isIcann } = parseDomain(host, { extractHostname: false, validateHostname: true });
    if (target.protocol !== 'https:' || target.port || target.username || target.password ||
      !domain || !isIcann || host === 'openrouter.ai' || domain === 'apicrasher.com' || ownHosts.has(host) ||
      directVendors.has(host) || host.endsWith('-aiplatform.googleapis.com')) {
      return new Response(null, { status: 421 });
    }
    return fetcher(target.href, { ...options, redirect: 'manual', cache: 'no-store' });
  };
}

const worker = createWorker({ gatewayFetcher: publicGatewayFetcher() });

export default {
  fetch(request, env, ctx) {
    if (!ownHosts.has(new URL(request.url).hostname) || !request.cf?.colo) {
      return new Response(null, { status: 404 });
    }
    return worker.fetch(request, env, ctx);
  },
};
