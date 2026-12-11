import { createWorker } from '../src/worker.mjs';
import { customFetch, fixtureFetch, now } from './fixture.mjs';

const worker = createWorker({ fetcher: fixtureFetch, gatewayFetcher: customFetch, now: () => now });
const pilotWorker = createWorker({ fetcher: (url, options) => fixtureFetch(url, options, { reasoning: true }), gatewayFetcher: customFetch, now: () => now });
export default {
  fetch(request, env, ctx) {
    const fixture = env.REASONING_PILOT_ENABLED === 'true' ? pilotWorker : worker;
    return fixture.fetch(request, { ...env, LIVE_LIMIT: { limit: async () => ({ success: true }) } }, ctx);
  },
};
