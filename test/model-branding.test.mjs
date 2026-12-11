import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { JSDOM } from 'jsdom';
import { catalogMakerMark } from '../public/model-branding.js';
import { tasks } from '../src/benchmark.mjs';
import { coreTasks } from '../src/core-benchmark.mjs';
import { connect, gateway } from '../src/provider.mjs';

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

test('landing profile counts match the suites and model examples match the reviewed catalog', async () => {
  const contents = file => readFile(new URL(`../${file}`, import.meta.url));
  const [html, catalog] = await Promise.all([contents('public/index.html'),
    contents('test/openrouter-landing-fixture.json')]);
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
  const examples = [...document.querySelectorAll('.model-strip-list > li')];
  const { models } = JSON.parse(catalog);
  const reviewed = new Map(models.map(model => [model.id, model]));
  const apiKey = 'fixture-only';
  const connection = connect({ baseUrl: 'https://openrouter.ai/api/v1', apiKey });
  const supported = new Set((await gateway({ connection, apiKey, signal: new AbortController().signal,
    fetcher: () => Response.json({ data: models }) }).models()).filter(model => model.supported).map(model => model.id));
  const ids = examples.map(({ dataset }) => dataset.exampleId);
  assert.equal(ids.length, 70);
  assert.equal(new Set(ids).size, ids.length);
  const dates = ids.map(id => {
    const model = reviewed.get(id);
    assert.ok(supported.has(id), id);
    assert.deepEqual(model.architecture.output_modalities, ['text'], id);
    return model.created;
  });
  assert.deepEqual(dates, dates.toSorted((a, b) => b - a));
  const marks = [...document.querySelectorAll('.model-strip-list img')];
  const hashes = {
    'openai-blossom.svg': '75c1e9fffa5e8c437bec1d67197a73992bca45d166c6ff23215185dea8fae92a',
    'gemma.svg': '6e8124788ad93b54be99e45d261c7ceb686f4f4f5434403b73cdc706f6c0362e',
    'perplexity.svg': '56a6f9663ee822076bc567daee11899ff58c2b606da38ffa61946b54db342b42',
    'qwen.png': 'a98b91d365fba5f08370d8d8755aa60692be0e6c64124cc33bb282c9fb2432cb',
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
