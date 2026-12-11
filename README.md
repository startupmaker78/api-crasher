# API Crasher

Standalone benchmark for AI gateway and token-reseller APIs. Try it at [apicrasher.com](https://apicrasher.com/). Enter the gateway's public HTTPS API base URL and its own Bearer key. It supports the OpenAI-compatible `GET /models` and `POST /chat/completions` contract, plus OpenRouter's key-specific catalog. There is no per-gateway allowlist. It does not infer a gateway from the key or support proprietary APIs without a compatible catalog. Direct OpenAI, Anthropic, and Google keys are not needed. Live dispatch is disabled in the default local configuration.

## Local verification (no external API calls)

Requires Node.js 22.19 or newer.

```sh
npm ci
npm test
npm run db:fixture
npm run dev:fixture
```

Open `http://127.0.0.1:8788/`. To test a generic reseller, enter `https://test-gateway.example.com/v1` and the fixture key `reseller_42`. Choose `plain-model` and `vendor/family/model@2026` and download the report. To test the OpenRouter adapter, enter `https://openrouter.ai/api/v1` and the offline key printed by `node --input-type=module -e "import {fakeKey} from './test/fixture.mjs'; console.log(fakeKey)"`. Choose `test/exact` and `test/mismatch` for a two-model report, or `test/unknown` to see the benchmark stop at the second question. Never use a real key with this fixture: both gateways are simulated and use local D1.

## How a run works

1. The Worker loads `/models` at the supplied base URL using the gateway key. For OpenRouter it checks `/key` and uses the key-scoped `/models/user` catalog. A catalog entry does not guarantee inference access; models explicitly marked incompatible cannot be selected. Other gateways may return a global catalog even when a limited key is used.
2. Select up to three models and a benchmark. The picker shows the maximum request count and requested output caps (not an estimate of cost, and not including input tokens). Confirm the token-cost warning. The Worker rechecks the catalog and any available key metadata, then reserves a run ID in D1 and refuses to reuse it.
3. Each model receives the profile's fixed prompts sequentially at temperature `0`. The Worker chooses `max_tokens` or `max_completion_tokens` from the catalog contract; if a compatible gateway omits parameter metadata, it uses `max_tokens`. Explicitly advertised reasoning parameters remain out of scope. OpenRouter fallbacks are disabled; routing inside generic gateways is controlled by the gateway. The run stops on the first provider error, disconnect, or timeout, without retry. A request already sent can still be billed. The browser receives NDJSON progress and a downloadable report.

The service itself does not charge users. The gateway may charge for tokens. Use a separate standard key expiring within 24 hours, with a non-resetting limit of at most $5 USD. OpenRouter metadata is verified (including BYOK usage); most other gateways expose no standard budget or expiry metadata. Their UI shows an explicit unverified warning. API Crasher does not guarantee billing limits.

## Benchmark and model baselines

[`core-short/v1`](src/core-benchmark.mjs) is the default in the picker: 11 fixed original tasks on math, logic, instruction following, JSON extraction and one paired English–Russian question. It requests up to 2,048 output tokens per model in total and reports scores by category without retaining generated text. It checks JSON text, not the gateway's native structured-output support. There is no model baseline for Core.

`mmlu-short/v1` is a nine-question diagnostic subset from the [MMLU CSV used by OpenAI simple-evals](https://github.com/openai/simple-evals/blob/652c89d0ca9df547706735883097e9537d40dc47/mmlu_eval.py). The snapshot hash and zero-based CSV row numbers are in [`src/benchmark.mjs`](src/benchmark.mjs). The prompt and grading are specific to API Crasher; the result is not an official MMLU score. See [third-party notices](THIRD_PARTY_NOTICES.md).

`POST /api/models` lists the available `profiles`. `POST /api/run` accepts a `benchmarkId`; omitting it keeps the original MMLU profile. The profiles are scored and stored separately.

The landing page shows 70 examples selected from the [public OpenRouter catalog](test/openrouter-landing-fixture.json), newest catalog entries first. The list is checked against catalog metadata, not live inference. It neither limits the model picker nor guarantees access for a specific key. Reasoning models that advertise reasoning controls are outside the current profiles.

The dataset answer key is not a model baseline. The baseline registry is deliberately empty. Before adding an entry, collect independent direct runs through the model vendor against the same immutable version, prompts, parameters, and grading. Record the vendor endpoint, resolved snapshot, date, repeats and their variability, and complete per-case profile. Do not use a moving alias, public aggregate score, or a provider's self-reported version as proof of identity. The comparison checks changes in correctness per case, including when total scores are equal; even a real difference is a signal, not proof of substitution.

## Storage and private pilot

D1 stores the run ID, API provider name (the hostname for unbranded gateways, not the connection URL or its path), benchmark ID, UTC timestamps, status, model IDs (requested and, when valid, reported), scored choices, and optional consent for future aggregate use. The application does not persist API keys, connection URLs, raw model responses, or IP addresses. The key is held in memory during the active browser/Worker flow and sent only to the same-origin Worker, the trusted outbound relay for generic gateways, and the selected gateway. No results are published; there is no public retrieval endpoint. If a Worker terminates before saving, a row may remain `running`; it is not replayed.

For a separately authorized local pilot, apply the real project's local migration with `npm run db:local`. Start `npm run relay` with an operator-generated `GATEWAY_RELAY_TOKEN` (at least 32 characters). Put the matching token, `GATEWAY_RELAY_URL=http://127.0.0.1:8790/gateway`, and `LIVE_ENABLED=true` in the Worker's ignored local `.dev.vars`; start `npm run dev -- --ip 127.0.0.1`. Enter the short-lived *gateway* test key only in the local browser form, never in chat, files, shell commands, or logs. Start with one model, verify catalog compatibility and provider usage, then revoke the key. No paid calls are part of the test suite.

In local and self-hosted mode, generic gateways fail closed without the relay. The relay accepts only fixed benchmark requests or model discovery from the authenticated Worker. It resolves each target, rejects non-public or mixed address answers, pins the outgoing HTTPS connection to a vetted address, and never follows redirects.

## Public deployment

The public service uses a dedicated D1 database and Cloudflare's [`global_fetch_strictly_public`](https://developers.cloudflare.com/workers/configuration/compatibility-flags/#global-fetch-strictly-public) egress instead of the local relay. For a separate instance, copy [`wrangler.public.example.toml`](wrangler.public.example.toml) to `wrangler.public.toml`, set your own Worker name, D1 database ID and rate-limit namespace, and replace the production host allowlist in [`src/public-worker.mjs`](src/public-worker.mjs) with the hostnames of your own instance. Keep `LIVE_ENABLED` off until the database and deployment are ready. Keep this entrypoint on Cloudflare with no private network, VPC, or tunnel egress and with request/body logging disabled. HTTPS requests do not follow redirects, and the app does not open a general HTTP proxy. Production configuration and run data are not included.

## Interface languages

English is the default on every fresh page load. The selector in the header offers 40 languages and switches all interface states, including errors, progress, and results, without resetting selections or the run. Arabic, Hebrew, Persian, and Urdu use a right-to-left layout. API identifiers, the JSON schema, and benchmark prompts remain unchanged so benchmarks stay comparable. Dictionaries are static assets: there is no third-party translation service in the runtime path. English and Russian are authored directly. Other locales are translation drafts, not professionally reviewed. See `scripts/translate-ui.py` for draft generation with a local M2M100 CTranslate2 model; `python3 scripts/translate-ui.py --review-only` reapplies the edits without loading the model.
