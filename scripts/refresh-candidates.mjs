import { readFile, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { connect, gateway, validModelId } from '../src/provider.mjs';

const openRouterUrl = 'https://openrouter.ai/api/v1/models?output_modalities=all&limit=1000';
const featherlessUrl = page => `https://api.featherless.ai/v1/models?status=active&conversational=true&sort=-popularity&page=${page}&per_page=1000`;
// Editorial shortlist from the route research. Never invent IDs or promote an expired entry.
const featured = [
  'openai/gpt-6.2-sol', 'anthropic/claude-opus-5.5', 'google/gemini-4-neon',
  'anthropic/claude-sonnet-5.5', 'qwen/qwen4-35b-a3b', 'deepseek/deepseek-v4.1-flash-1017',
];
const pinned = id => (featured.indexOf(id) + 1 || Infinity);
const created = row => Number.isSafeInteger(row?.created) && row.created > 0 ? row.created : 0;
const byRecent = (a, b) => created(b) - created(a) || a.id.localeCompare(b.id, 'en');

async function catalogRows({ data, httpDate }) {
  const date = new Date(httpDate ?? NaN).toISOString();
  if (!Array.isArray(data) || !data.length) throw new Error('Empty public catalog');
  const apiKey = 'catalog-fixture-placeholder';
  const adapter = gateway({ connection: connect({ baseUrl: 'https://openrouter.ai/api/v1', apiKey }), apiKey,
    signal: new AbortController().signal, fetcher: () => Response.json({ data }) });
  return { date, rows: await adapter.models() };
}

export async function auditSnapshot(input) {
  const { date, rows } = await catalogRows(input);
  const standard = rows.filter(row => row.supported).map(row => row.id);
  const reasoningPilot = rows.filter(row => row.reasoningTokenLimitField).map(row => row.id);
  return { date, publicIds: new Set(input.data.map(row => row?.id).filter(id => typeof id === 'string')).size,
    standard, reasoningPilot, combined: new Set([...standard, ...reasoningPilot]).size };
}

export async function buildSnapshot(input, community) {
  const { data } = input;
  const { date, rows } = await catalogRows(input);
  const contracts = new Map(rows.map(row => [row.id, row]));
  const ids = new Set();
  const overlap = new Set();
  const openRouter = [];
  for (const model of data) {
    const { id, name, architecture, endpoints, supported_parameters: params, expiration_date: expires } = model ?? {};
    for (const value of [id, model?.canonical_slug, model?.hugging_face_id]) {
      if (typeof value === 'string' && value) overlap.add(value.toLowerCase());
    }
    if (!contracts.has(id) || ids.has(id) || id.toLowerCase().startsWith('openrouter/') ||
        (typeof expires === 'string' && expires && expires.slice(0, 10) <= date.slice(0, 10)) ||
        !Array.isArray(architecture?.input_modalities) || !architecture.input_modalities.includes('text') ||
        !Array.isArray(architecture?.output_modalities) || !architecture.output_modalities.includes('text') ||
        !Array.isArray(endpoints) || !endpoints.some(endpoint => typeof endpoint === 'string' && endpoint.endsWith('/chat/completions')) ||
        !Array.isArray(params) || !params.some(param => param === 'max_tokens' || param === 'max_completion_tokens')) continue;
    ids.add(id);
    const { supported, reasoningTokenLimitField } = contracts.get(id);
    openRouter.push({ id, name: typeof name === 'string' && name.trim() ? name.trim() : id, created: created(model),
      status: supported ? 'standard' : reasoningTokenLimitField ? 'pilot' : 'listed' });
  }
  if (!openRouter.some(row => row.status === 'standard')) throw new Error('No models passed the standard catalog filter');
  openRouter.sort((a, b) => (pinned(a.id) - pinned(b.id)) || byRecent(a, b));
  const communityDate = community ? new Date(community.httpDate ?? NaN).toISOString() : null;
  const communityRows = [];
  const classes = new Map();
  // The feed is ordered by popularity; keep at most 50 entries per declared class.
  for (const row of community?.data ?? []) {
    const { id, model_class: family } = row ?? {};
    if (!validModelId(id) || !id.includes('/') || typeof family !== 'string' || !family ||
        row.is_gated !== false || row.features?.audio_output || row.features?.classifier ||
        !Number.isSafeInteger(row.context_length) || row.context_length < 1024 ||
        !Number.isSafeInteger(row.max_completion_tokens) || row.max_completion_tokens < 256 || overlap.has(id.toLowerCase())) continue;
    const count = classes.get(family) ?? 0;
    if (count >= 50) continue;
    classes.set(family, count + 1);
    overlap.add(id.toLowerCase());
    communityRows.push(row);
  }
  const models = openRouter.map(row => [row.id, row.name, 'or', row.status]);
  for (const row of communityRows.sort(byRecent)) models.push([row.id, row.id.split('/').at(-1), 'fl', 'listed']);
  return { date, communityDate, models };
}

async function getCatalog(url) {
  const response = await fetch(url, { headers: { 'user-agent': 'API-Crasher-Catalog/1.0 (+https://apicrasher.com)', 'cache-control': 'no-cache' },
    redirect: 'error', signal: AbortSignal.timeout(20_000) });
  if (!response.ok) throw new Error(`Catalog HTTP ${response.status}: ${url}`);
  return { body: await response.json(), httpDate: response.headers.get('date') };
}

export async function fetchCommunity(load = getCatalog) {
  const first = await load(featherlessUrl(1));
  const { total_items: total, total_pages: pages } = first.body.pagination ?? {};
  if (!Number.isSafeInteger(total) || total < 1 || pages !== Math.ceil(total / 1000) || pages > 25) {
    throw new Error('Invalid Featherless pagination');
  }
  const snapshots = [first, ...await Promise.all(Array.from({ length: pages - 1 }, (_, index) => load(featherlessUrl(index + 2))))];
  const data = snapshots.flatMap(({ body }, index) => {
    const pagination = body.pagination ?? {};
    if (pagination.current_page !== index + 1 || pagination.total_pages !== pages || pagination.total_items !== total ||
        !Array.isArray(body.data) || body.data.length !== Math.min(1000, total - index * 1000)) {
      throw new Error('Incomplete Featherless catalog');
    }
    return body.data;
  });
  if (data.some(row => typeof row?.id !== 'string' || !row.id) || new Set(data.map(row => row.id.toLowerCase())).size !== total) {
    throw new Error('Overlapping or invalid Featherless catalog pages');
  }
  return { data, httpDate: first.httpDate };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [mode, arg, second] = process.argv.slice(2);
  const audit = mode === '--audit';
  let input, community;
  if ((audit && arg) || (mode === '--from-files' && arg && second)) {
    const file = arg;
    input = JSON.parse(await readFile(file, 'utf8'));
    if (Array.isArray(input.records)) input = { data: input.records.map(record => record.catalog), httpDate: input.snapshot_http_date_utc };
    if (!audit) community = JSON.parse(await readFile(second, 'utf8'));
  } else {
    if (mode && !audit) throw new Error('Usage: refresh-candidates.mjs [--audit [snapshot.json] | --from-files openrouter.json featherless.json]');
    const { body, httpDate } = await getCatalog(openRouterUrl);
    if (!Array.isArray(body.data) || body.links?.next || body.total_count !== body.data.length ||
        body.data.some(row => typeof row?.id !== 'string' || !row.id) || new Set(body.data.map(row => row.id)).size !== body.total_count) {
      throw new Error('Incomplete public catalog');
    }
    input = { data: body.data, httpDate };
    if (!audit) community = await fetchCommunity();
  }
  if (audit) {
    console.log(JSON.stringify(await auditSnapshot(input), null, 2));
  } else {
    const { date, communityDate, models } = await buildSnapshot(input, community);
    if (!models.some(row => row[2] === 'fl')) throw new Error('No qualifying Featherless entries');
    const output = `// Generated by scripts/refresh-candidates.mjs from public catalogs.\nexport const snapshotDate = ${JSON.stringify(date)};\nexport const communityDate = ${JSON.stringify(communityDate)};\nexport const candidateModels = [\n${models.map(row => `  ${JSON.stringify(row)},`).join('\n')}\n];\n`;
    await writeFile(new URL('../public/model-candidates.js', import.meta.url), output);
    console.log({ openRouter: date, featherless: communityDate, total: models.length,
      standard: models.filter(row => row[3] === 'standard').length, pilot: models.filter(row => row[3] === 'pilot').length });
  }
}
