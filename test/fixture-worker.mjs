import { createWorker } from '../src/worker.mjs';
import { customFetch, fixtureFetch, now } from './fixture.mjs';

const worker = createWorker({ fetcher: fixtureFetch, gatewayFetcher: customFetch, now: () => now });
export default {
  fetch(request, env, ctx) {
    return worker.fetch(request, { ...env, LIVE_LIMIT: { limit: async () => ({ success: true }) } }, ctx);
  },
};
