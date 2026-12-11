import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { JSDOM } from 'jsdom';
import { catalogMakerMark } from '../public/model-branding.js';
import { candidateModels, snapshotDate } from '../public/model-candidates.js';
import { auditSnapshot, buildSnapshot, fetchCommunity } from '../scripts/refresh-candidates.mjs';
import { tasks } from '../src/benchmark.mjs';
import { coreTasks } from '../src/core-benchmark.mjs';

const exactIds = [
  'openai/gpt-4o-2024-05-13', 'openai/gpt-4o-2024-08-06', 'openai/gpt-4o-2024-11-20', 'openai/gpt-4o-mini-2024-07-18',
];

test('only exact supported IDs from the OpenRouter adapter get maker marks', () => {
  for (const id of exactIds) {
    assert.equal(catalogMakerMark('openrouter', { id, supported: true }), '/assets/model-marks/openai-blossom.svg');
    assert.equal(catalogMakerMark('compatible_gateway', { id, supported: true }), null);
    assert.equal(catalogMakerMark('OpenRouter', { id, supported: true }), null);
    assert.equal(catalogMakerMark(undefined, { id, supported: true }), null);
    assert.equal(catalogMakerMark('openrouter', { id, supported: false }), null);
    assert.equal(catalogMakerMark('openrouter', { id, supported: 'true' }), null);
  }
  const id = exactIds[0];
  for (const variant of [id.toUpperCase(), `alias/${id}`, `${id}:free`, `${id}:batch`, `${id} `,
    'openai/gpt-4o', 'openai/gpt-4o-mini', 'openai/future-model', 'router/auto', '__proto__']) {
    assert.equal(catalogMakerMark('openrouter', { id: variant, supported: true, name: id, canonical_slug: id }), null);
  }
});

test('the official maker mark is served as a pinned, self-contained local SVG', async () => {
  const path = catalogMakerMark('openrouter', { id: exactIds[0], supported: true });
  assert.match(path, /^\/assets\/model-marks\/[a-z-]+\.svg$/);
  const svg = await readFile(new URL(`../public${path}`, import.meta.url), 'utf8');
  assert.match(svg, /^<svg\b/);
  assert.doesNotMatch(svg, /<!DOCTYPE|<(?:script|foreignObject)\b|\b(?:href|src|on[a-z]+)\s*=/i);
  assert.equal(createHash('sha256').update(svg).digest('hex'), '75c1e9fffa5e8c437bec1d67197a73992bca45d166c6ff23215185dea8fae92a');
});

test('landing profile counts match the suites and the strip identifies model developers', async () => {
  const contents = file => readFile(new URL(`../${file}`, import.meta.url));
  const html = await contents('public/index.html');
  const { window } = new JSDOM(html.toString());
  const { document } = window;
  const toNumbers = nodes => [...nodes].map(node => {
    assert.equal(node.textContent, node.dataset.checkCount);
    return Number(node.dataset.checkCount);
  });
  assert.deepEqual(toNumbers(document.querySelectorAll('.method-score [data-check-count]')), [coreTasks.length + tasks.length]);
  assert.deepEqual(toNumbers(document.querySelectorAll('.profile-summary [data-check-count]')), [coreTasks.length, tasks.length]);
  for (const [id, suite] of [['core-short/v1', coreTasks], ['mmlu-short/v1', tasks]]) {
    const categories = new Map();
    for (const { topic } of suite) categories.set(topic, (categories.get(topic) ?? 0) + 1);
    assert.deepEqual(toNumbers(document.querySelectorAll(`[data-check-profile="${id}"] dd`)), [...categories.values()]);
  }
  const developers = [...document.querySelectorAll('.model-strip-list > li')];
  assert.deepEqual(developers.map(item => item.textContent), ['OpenAI', 'Google', 'Qwen', 'Mistral AI']);
  assert.equal(developers[1].querySelector('img'), null);
  const marks = [...document.querySelectorAll('.model-strip-list img')];
  const hashes = {
    'openai-blossom.svg': '75c1e9fffa5e8c437bec1d67197a73992bca45d166c6ff23215185dea8fae92a',
    'qwen.png': 'a98b91d365fba5f08370d8d8755aa60692be0e6c64124cc33bb282c9fb2432cb',
    'mistral.png': 'e3426d84d7b2665ea6842aa39c62d25c11c046ce0a1ebd5faabf4683df5199ba',
  };
  assert.equal(marks.length, Object.keys(hashes).length);
  for (const img of marks) {
    const src = img.getAttribute('src');
    assert.match(src, /^\/assets\/model-marks\/[a-z-]+\.(svg|png)$/);
    assert.equal(img.alt, '');
    const bytes = await contents(`public${src}`);
    assert.equal(createHash('sha256').update(bytes).digest('hex'), hashes[src.split('/').at(-1)]);
  }
  window.close();
});

test('public directory keeps exact IDs, separates support levels and removes obvious overlap', async () => {
  const { models } = JSON.parse(await readFile(new URL('./openrouter-landing-fixture.json', import.meta.url), 'utf8'));
  const gpt = models.find(({ id }) => id === 'openai/gpt-4.1');
  const multimodal = { ...gpt, id: 'vendor/multimodal', name: 'Multi', architecture: { ...gpt.architecture, output_modalities: ['audio', 'text'] } };
  const frontier = { ...gpt, id: 'openai/gpt-6.2-sol', name: 'GPT-6.2 Sol', supported_parameters: ['reasoning', 'max_tokens'], reasoning: { supported_efforts: ['low'] } };
  const community = { id: 'Member/Checkpoint', model_class: 'chat', is_gated: false, context_length: 1024, max_completion_tokens: 256 };
  const snapshot = await buildSnapshot({ httpDate: snapshotDate, data: [multimodal, { ...gpt, name: 'GPT-4.1', hugging_face_id: 'Member/Overlap' }, frontier,
    { ...gpt, id: 'vendor/reasoning', supported_parameters: [...gpt.supported_parameters, 'reasoning'] },
    { ...gpt, id: 'vendor/batch', endpoints: ['/api/v1/batches'] }, { ...gpt, id: 'openrouter/auto' },
    { ...gpt, id: 'vendor/expired', expiration_date: snapshotDate.slice(0, 10) },
    { ...gpt, id: '~openai/latest' }, { ...gpt, name: 'Duplicate should not win' }] },
  { httpDate: snapshotDate, data: [community, { ...community, id: 'MEMBER/Overlap' }, { ...community, id: 'member/checkpoint' },
    { ...community, id: 'Member/NoCap', max_completion_tokens: null }, { ...community, id: 'Member/Audio', features: { audio_output: true } },
    { ...community, id: 'Member/Gated', is_gated: true }] });
  assert.equal(snapshot.date, snapshotDate);
  assert.deepEqual(snapshot.models, [['openai/gpt-6.2-sol', 'GPT-6.2 Sol', 'or', 'pilot'], ['openai/gpt-4.1', 'GPT-4.1', 'or', 'standard'],
    ['vendor/multimodal', 'Multi', 'or', 'standard'], ['vendor/reasoning', 'vendor/reasoning', 'or', 'listed'], ['Member/Checkpoint', 'Checkpoint', 'fl', 'listed']]);
  const published = new Map(candidateModels.map(row => [row[0].toLowerCase(), row]));
  assert.equal(published.size, candidateModels.length);
  assert.ok(published.size >= 1000);
  assert.deepEqual(candidateModels.slice(0, 3).map(([id]) => id), ['openai/gpt-6.2-sol', 'anthropic/claude-opus-5.5', 'google/gemini-4-neon']);
  assert.ok(candidateModels.some(row => row[2] === 'fl' && row[3] === 'listed'));
  assert.ok(published.has('qwen/qwen3-coder-next'));
  assert.ok(published.has('mistralai/mistral-small-3.2-24b-instruct'));
  assert.ok(!published.has('openrouter/auto'));
});

test('community refresh rejects partial or overlapping catalog pages', async () => {
  const data = Array.from({ length: 1000 }, (_, i) => ({ id: `vendor/model-${i}` }));
  const feed = next => async url => {
    const page = Number(new URL(url).searchParams.get('page'));
    return { body: { pagination: { current_page: page, total_items: 1001, total_pages: 2 }, data: page === 1 ? data : next }, httpDate: snapshotDate };
  };
  assert.equal((await fetchCommunity(feed([{ id: 'vendor/last' }]))).data.length, 1001);
  await assert.rejects(fetchCommunity(feed([])), /Incomplete/);
  await assert.rejects(fetchCommunity(feed([{ id: 'VENDOR/model-0' }])), /Overlapping/);
});

test('the public methodology distinguishes the 12 research methods from available results', async () => {
  const { window } = new JSDOM(await readFile(new URL('../public/methodology.html', import.meta.url), 'utf8'));
  try {
    assert.equal(window.document.querySelectorAll('.methodology-methods > li').length, 12);
    assert.match(window.document.querySelector('.method-evidence').textContent, /No matched references yet/);
    assert.match(window.document.querySelector('.method-evidence').textContent, /Not verified/);
    assert.match(window.document.body.textContent, /not enabled on the public site/);
  } finally { window.close(); }
});

test('the offline audit separates legacy and reasoning candidates without changing the public snapshot', async () => {
  const row = { architecture: { input_modalities: ['text'], output_modalities: ['text'] }, endpoints: ['/api/v1/chat/completions'] };
  const classic = { ...row, id: 'vendor/classic', supported_parameters: ['temperature', 'max_tokens'] };
  const frontier = { ...row, id: 'vendor/frontier', supported_parameters: ['reasoning', 'max_tokens'], reasoning: { supported_efforts: ['low'] } };
  const summary = await auditSnapshot({ httpDate: snapshotDate, data: [classic, frontier, classic,
    { ...frontier, id: 'vendor/unknown', reasoning: {} }, { ...frontier, id: 'openrouter/auto' }] });
  assert.deepEqual(summary, { date: snapshotDate, publicIds: 4, standard: ['vendor/classic'], reasoningPilot: ['vendor/frontier'], combined: 2 });
});
