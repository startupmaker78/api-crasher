# API Crasher

**Open source · [MIT licensed](LICENSE) · Self-hostable**

Run API Crasher on your own infrastructure with your own gateway and API keys. Your deployment stores its own benchmark reports and does not depend on apicrasher.com. See [Self-hosting](#self-hosting).

Standalone benchmark for AI gateway and token-reseller APIs. Try it at [apicrasher.com](https://apicrasher.com/). Enter the gateway's public HTTPS API base URL and its own Bearer key. It supports the OpenAI-compatible `GET /models` and `POST /chat/completions` contract, plus OpenRouter's key-specific catalog. There is no per-gateway allowlist. It does not infer a gateway from the key or support proprietary APIs without a compatible catalog. Direct OpenAI, Anthropic, and Google keys are not needed. Live dispatch is disabled in the default local configuration.

## Local verification (no external API calls)

Requires Node.js 22.19 or newer.

```sh
npm ci
npm test
npm run db:fixture
npm run dev:fixture
```

Open `http://127.0.0.1:8788/`. To test a generic reseller, enter `https://test-gateway.example.com/v1` and the fixture key `reseller_42`. Choose `plain-model` and `vendor/family/model@2026` and download the report. To test the OpenRouter adapter, enter `https://openrouter.ai/api/v1` and the offline key printed by `node --input-type=module -e "import {fakeKey} from './test/fixture.mjs'; console.log(fakeKey)"`. Choose `test/exact` and `test/mismatch` for a two-model report, `test/unknown` to see the benchmark stop at the second question, or the Reasoning pilot and `test/reasoning` for a reasoning report. Never use a real key with this fixture: both gateways are simulated and use local D1.

## How a run works

1. The Worker loads `/models` at the supplied base URL using the gateway key. For OpenRouter it checks `/key` and uses the key-scoped `/models/user` catalog. A catalog entry does not guarantee inference access; models explicitly marked incompatible cannot be selected. Other gateways may return a global catalog even when a limited key is used.
2. Select up to three models and a benchmark. The picker shows the maximum request count and requested output caps (not an estimate of cost, and not including input tokens). Confirm the token-cost warning. The Worker rechecks the catalog and any available key metadata, then reserves a run ID in D1 and refuses to reuse it.
3. Each model receives the profile's fixed prompts sequentially. Core and MMLU use temperature `0` and exclude models that advertise reasoning controls. The Worker chooses `max_tokens` or `max_completion_tokens` from the catalog contract; if a compatible gateway omits parameter metadata, it uses `max_tokens`. OpenRouter fallbacks are disabled; routing inside generic gateways is controlled by the gateway. The run stops on the first provider error, disconnect, or timeout, without retry. A request already sent can still be billed. The browser receives NDJSON progress and a downloadable report.

The service itself does not charge users. The gateway may charge for tokens. Use a separate standard key expiring within 24 hours, with a non-resetting limit of at most $5 USD. OpenRouter metadata is verified (including BYOK usage); most other gateways expose no standard budget or expiry metadata. Their UI shows an explicit unverified warning. API Crasher does not guarantee billing limits.

## Benchmark and model baselines

[`core-short/v1`](src/core-benchmark.mjs) is the default in the picker: 11 fixed original tasks on math, logic, instruction following, JSON extraction and one paired English–Russian question. It requests up to 2,048 output tokens per model in total and reports scores by category without retaining generated text. It checks JSON text, not the gateway's native structured-output support. There is no model baseline for Core.

`mmlu-short/v1` is a nine-question diagnostic subset from the [MMLU CSV used by OpenAI simple-evals](https://github.com/openai/simple-evals/blob/652c89d0ca9df547706735883097e9537d40dc47/mmlu_eval.py). The snapshot hash and zero-based CSV row numbers are in [`src/benchmark.mjs`](src/benchmark.mjs). The prompt and grading are specific to API Crasher; the result is not an official MMLU score. See [third-party notices](THIRD_PARTY_NOTICES.md).

`POST /api/models` lists the available `profiles`. `POST /api/run` accepts a `benchmarkId`; omitting it keeps the original MMLU profile. The profiles are scored and stored separately.

[`reasoning-pilot/v1`](src/reasoning-benchmark.mjs) is an experimental transport and scoring check, **disabled by default** and exercised against synthetic responses in `npm test`. It is only offered for OpenRouter when `REASONING_PILOT_ENABLED=true`. It selects one model whose key-specific catalog advertises text Chat Completions, a token cap, and `reasoning` with `low` effort. It sends four original logic and math questions with explicit `low` effort and no `temperature`, requesting up to 2,048 output tokens per question (8,192 in total, not a billing guarantee). Only visible final answers are graded; truncation is unscorable. Neither generated text nor reasoning is saved. When the pilot is enabled, `supportedProfiles` lists eligible profile IDs per model; the legacy `supported` field still refers to Core and MMLU. There are no live compatibility results or model baselines for this pilot. The generic gateway relay does not accept its requests.

The landing page shows **model developers** beside the benchmark console. The separate **model directory** highlights a frontier shortlist and shows exact IDs, source, and search/filters. It labels OpenRouter text-chat entries with an advertised output cap as Core/MMLU candidates, private reasoning-pilot candidates, or catalog only. Featherless community entries are **catalog only**: the snapshot screens for active conversational listings, ungated IDs, a context window of at least 1,024 and a declared numeric output cap of at least 256. It excludes obvious overlap against OpenRouter IDs and public canonical/repository references and keeps at most 50 entries per Featherless model-class label. The count is catalog entries, not unique weight sets or verified runs. The directory does not control selection: connect to your gateway to check eligibility for your key.

Run `node scripts/refresh-candidates.mjs` to refresh both dated snapshots with anonymous public GETs. Incomplete pages or duplicate IDs in paged feeds fail the refresh instead of replacing the published list. Use `--from-files openrouter.json featherless.json` for a repeatable build from normalized `{data,httpDate}` inputs. No catalog fetch occurs in the visitor’s browser. The [public methodology](https://apicrasher.com/methodology) links the 12 research methods and distinguishes what is in use from what is not implemented.

`node scripts/refresh-candidates.mjs --audit [snapshot.json]` prints the exact public IDs passing each catalog filter without changing the gallery. With a saved snapshot, the audit is fully offline. The reported counts are public metadata candidates, not key-visible models or successful inference requests.

The dataset answer key is not a model baseline. The baseline registry is deliberately empty. Before adding an entry, collect independent direct runs through the model vendor against the same immutable version, prompts, parameters, and grading. Record the vendor endpoint, resolved snapshot, date, repeats and their variability, and complete per-case profile. Do not use a moving alias, public aggregate score, or a provider's self-reported version as proof of identity. The comparison checks changes in correctness per case, including when total scores are equal; even a real difference is a signal, not proof of substitution.

## Storage and privacy

D1 stores the run ID, API provider name (the hostname for unbranded gateways, not the connection URL or its path), benchmark ID, UTC timestamps, status, model IDs (requested and, when valid, provider-reported), scored choices, finish reason, available input/output token counts and optional consent for future aggregate use. The report separates task results (`correct`, `scorable`, and `planned`) from reference comparison and response provenance, which is not independently verified. The application does not persist API keys, connection URLs, raw model responses, or IP addresses. The key is held in memory during the active browser/Worker flow and sent only to the same-origin Worker, the trusted outbound relay for generic gateways, and the selected gateway. No results are published; there is no public retrieval endpoint. If a Worker terminates before saving, a row may remain `running`; it is not replayed.

## Self-hosting

The included setup runs on your machine or a host you control with Node.js 22.19+, Wrangler's local Workers runtime, and local D1. No account on apicrasher.com or Cloudflare cloud service is needed for this setup. Start with the [offline fixture](#local-verification-no-external-api-calls) if you don't want to send requests to a gateway.

1. Clone this repository, run `npm ci`, then `npm run db:local` to initialize your local database.
2. Set an operator-generated `GATEWAY_RELAY_TOKEN` (at least 32 characters) in the relay process's environment and run `npm run relay`. In the Worker's git-ignored `.dev.vars`, set the same `GATEWAY_RELAY_TOKEN`, `GATEWAY_RELAY_URL=http://127.0.0.1:8790/gateway`, and `LIVE_ENABLED=true`.
3. Run `npm run dev -- --ip 127.0.0.1` and open `http://127.0.0.1:8787/`. Enter the short-lived *gateway* key only in the browser form, never in chat, config files, shell commands, or logs. Start with one model and check usage on your gateway.

Keep the included local setup on loopback; it is not a hardened multi-user deployment. Live benchmarks require outbound HTTPS to the selected gateway and may incur token charges. The generic relay rejects private and mixed public/private addresses, so an API reachable only on your internal network is not supported by this configuration. The relay accepts only fixed benchmark requests and model discovery from the authenticated Worker, pins connections to a vetted public address, and does not follow redirects.

## Public deployment

The public service uses a dedicated D1 database and Cloudflare's [`global_fetch_strictly_public`](https://developers.cloudflare.com/workers/configuration/compatibility-flags/#global-fetch-strictly-public) egress instead of the local relay. For a separate instance, copy [`wrangler.public.example.toml`](wrangler.public.example.toml) to `wrangler.public.toml`, set your own Worker name, D1 database ID and rate-limit namespace, and replace the production host allowlist in [`src/public-worker.mjs`](src/public-worker.mjs) with the hostnames of your own instance. Keep `LIVE_ENABLED` off until the database and deployment are ready. Keep this entrypoint on Cloudflare with no private network, VPC, or tunnel egress and with request/body logging disabled. HTTPS requests do not follow redirects, and the app does not open a general HTTP proxy. Production configuration and run data are not included.

The header's GitHub star count comes from the public GitHub repository API. That request does not include cookies, a referrer, or benchmark data. If GitHub cannot return a count, the repository link stays available without a number.

## Interface languages

English is the default on every fresh page load. The selector in the header offers 40 languages and switches interface states without resetting selections or the run. Arabic, Hebrew, Persian, and Urdu use a right-to-left layout. New report and directory labels are available in English, Russian and Arabic, with English fallback in other locales. The linked methodology article is in English. API identifiers, the JSON schema, and benchmark prompts remain unchanged so benchmarks stay comparable. Dictionaries are static assets: there is no third-party translation service in the runtime path. See `scripts/translate-ui.py` for draft generation with a local M2M100 CTranslate2 model; `python3 scripts/translate-ui.py --review-only` reapplies the edits without loading the model.

## License and contributions

The original API Crasher code and documentation are released under the [MIT License](LICENSE), copyright [startupmaker78](https://github.com/startupmaker78). Bundled third-party materials have their own [notices and terms](THIRD_PARTY_NOTICES.md); the MIT license does not grant rights to third-party trademarks.

Issues and pull requests are welcome. Use the local fixture to test changes without a live gateway key, and never include keys or private run data in an issue or pull request.
