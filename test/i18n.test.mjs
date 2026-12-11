import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { JSDOM } from 'jsdom';
import { languages } from '../public/locales/languages.js';
import { coreLabels } from '../public/locales/core-labels.js';
import { landingLabels } from '../public/locales/landing-labels.js';

const asset = path => new URL(`../public/${path}`, import.meta.url);
const translations = async language => JSON.parse(await readFile(asset(`locales/${language}.json`), 'utf8'));
const placeholders = text => (text.match(/\{[a-z]+\}/g) ?? []).sort();

test('all 40 languages include every UI string with exactly the same interpolation variables', async () => {
  assert.equal(languages.length, 40);
  assert.equal(new Set(languages.map(([code]) => code)).size, languages.length);
  assert.deepEqual(Object.keys(coreLabels).sort(), languages.map(([code]) => code).sort());
  assert.deepEqual(Object.keys(landingLabels).sort(), Object.keys(coreLabels).sort());
  const english = await translations('en');
  for (const [code, , flag] of languages) {
    assert.match(flag, /^[a-z]{2}$/);
    assert.match(await readFile(asset(`flags/${flag}.svg`), 'utf8'), /<svg\b/);
    const locale = await translations(code);
    assert.deepEqual(Object.keys(locale).sort(), Object.keys(english).sort(), code);
    assert.deepEqual(Object.keys(coreLabels[code]), Object.keys(coreLabels.en), code);
    assert.deepEqual(Object.keys(landingLabels[code]), Object.keys(landingLabels.en), code);
    for (const [key, text] of Object.entries({ ...locale, ...coreLabels[code], ...landingLabels[code] })) {
      assert.equal(typeof text, 'string', `${code}:${key}`);
      assert.ok(text.trim().length, `${code}:${key}`);
      assert.deepEqual(placeholders(text), placeholders(english[key] ?? coreLabels.en[key] ?? landingLabels.en[key]), `${code}:${key}`);
      assert.doesNotMatch(text, /\bZX[QRST]\b|⁇|(?:^|\s)([^\s]+)(?:\s+\1){3,}/u, `${code}:${key}`);
    }
  }
});

test('switches the form, errors, model selection, live progress and results without losing state', async () => {
  const html = await readFile(asset('index.html'), 'utf8');
  const dom = new JSDOM(html, { url: 'https://api-crasher.test', pretendToBeVisual: true });
  const { window } = dom;
  const originalFetch = globalThis.fetch;
  for (const key of ['document', 'MutationObserver']) globalThis[key] = window[key];
  globalThis.innerHeight = 900;
  globalThis.addEventListener = window.addEventListener.bind(window);
  window.HTMLElement.prototype.scrollIntoView = () => {};
  // jsdom does not implement the modal/close steps. Browser checks cover native behavior.
  window.HTMLDialogElement.prototype.showModal ??= function () { this.open = true; };
  window.HTMLDialogElement.prototype.close ??= function () {
    this.open = false;
    this.dispatchEvent(new window.Event('close'));
  };
  const by = selector => window.document.querySelector(selector);
  let sends = 0;
  const calls = [];
  let freeRun;
  const brandedId = 'openai/gpt-4o-2024-11-20';
  const report = {
    providerName: 'reseller.example.com', finishedAt: '2026-12-11T12:00:00Z', saved: true,
    benchmark: { id: 'core-short/v1', sections: { math: 2, instructions: 3 } },
    models: [{ id: 'plain-model', correct: 0, mismatches: 1, unscorable: 0, comparison: { status: 'no_baseline' }, cases: [
      { id: 'core-1', topic: 'math', outcome: 'mismatch', choice: null },
    ] }],
  };
  globalThis.fetch = async (path, request) => {
    if (path.startsWith('/locales/')) return Response.json(await translations(path.slice(9, -5)));
    calls.push({ path, data: JSON.parse(request.body) });
    if (path === '/api/models' && sends++ === 0) return Response.json({ error: 'invalid_key' }, { status: 401 });
    if (path === '/api/models') {
      const direct = calls.at(-1).data.baseUrl === 'https://openrouter.ai/api/v1';
      return Response.json({ provider: direct ? 'openrouter' : 'compatible_gateway',
        providerName: direct ? 'OpenRouter' : report.providerName, budgetVerified: direct, maxModels: 3,
        casesPerModel: 9, profiles: [{ id: 'mmlu-short/v1', casesPerModel: 9, maxOutputTokensPerModel: 1152 },
          { id: 'core-short/v1', casesPerModel: 11, maxOutputTokensPerModel: 2048 }], models: direct ? [
          { id: brandedId, supported: true },
          { id: 'openai/gpt-4o-mini', supported: true, name: 'OpenAI: GPT-4o mini' },
          { id: 'openai/gpt-4o-mini-2024-07-18', supported: false },
        ] : [{ id: 'plain-model', supported: true }, { id: brandedId, supported: true }] });
    }
    if (path === '/api/run') return new Response(new ReadableStream({ start(controller) {
      controller.enqueue(new TextEncoder().encode('{"type":"progress","completed":1,"total":11}\n'));
      freeRun = () => {
        controller.enqueue(new TextEncoder().encode(JSON.stringify({ type: 'report', report }) + '\n'));
        controller.close();
      };
    } }));
    assert.fail(`Unexpected fetch ${path}`);
  };
  async function until(check) {
    for (let attempt = 0; attempt < 30; attempt++) {
      if (check()) return;
      await new Promise(resolve => setImmediate(resolve));
    }
    assert.fail('Expected state did not render');
  }
  const language = async code => {
    by('#language').click();
    assert.ok(by('#language-dialog').open);
    assert.equal(window.document.activeElement, by('.language-option[aria-current]'));
    by(`[data-locale="${code}"]`).click();
    await until(() => window.document.documentElement.lang === code && !by('#language-dialog').open);
    assert.equal(by('.language-option[aria-current]').dataset.locale, code);
    assert.equal(by('#current-language').lang, code);
    assert.equal(by('#current-flag').src, by(`[data-locale="${code}"] img`).src);
    await until(() => window.document.activeElement === by('#language'));
  };
  const submit = () => by('#connect').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
  try {
    await import('../public/app.js');
    assert.equal(window.document.querySelectorAll('.language-option img').length, 40);
    assert.equal(by('.language-option[aria-current]').dataset.locale, 'en');
    const ru = await translations('ru');
    const ar = await translations('ar');
    await language('ru');
    assert.equal(by('#hero-h').textContent, ru.headline);
    assert.equal(by('.method h2').textContent, ru.measure);
    assert.equal(by('[data-t="sharedProfiles"]').textContent, landingLabels.ru.sharedProfiles);
    assert.equal(by('#model-examples-title').textContent, landingLabels.ru.modelExamples);
    assert.equal(by('#workspace [data-fx]'), null);
    assert.ok(by('#model-strip').hasAttribute('data-motion-ready'));
    assert.equal(by('.model-examples button'), null);
    const [original, duplicate] = window.document.querySelectorAll('.model-strip-list');
    assert.equal(original.children.length, 70);
    assert.equal(duplicate.innerHTML, original.innerHTML);
    assert.equal(duplicate.getAttribute('aria-hidden'), 'true');
    const star = by('#language + .github-star');
    assert.equal(star.getAttribute('aria-label'), landingLabels.ru.githubStar);
    assert.equal(star.title, landingLabels.ru.githubStar);
    assert.equal(star.href, by('.utility-footer > a').href);
    assert.equal(star.href, 'https://github.com/startupmaker78/api-crasher');
    assert.equal(by('.language-close').getAttribute('aria-label'), ru.close);
    by('#key').value = 'dummy-test-key';
    submit();
    assert.equal(by('#endpoint-error').textContent, ru.unsupported_provider);
    assert.equal(calls.length, 0);
    by('#endpoint').value = 'https://reseller.example.com/v1';
    submit();
    await until(() => !by('#key-error').hidden);
    assert.equal(by('#key-error').textContent, ru.invalid_key);
    submit();
    await until(() => by('#active-title')?.textContent === ru.choose);
    assert.equal(window.document.querySelectorAll('.model-mark:empty').length, 2);
    assert.equal(by('#model-mark-note'), null);
    by('#model-search').value = 'plain';
    by('#model-search').dispatchEvent(new window.Event('input'));
    assert.equal(window.document.querySelectorAll('.model-row:not([hidden])').length, 1);
    by('.model-row input').click();
    by('.check-row input').click();
    const profile = by('#benchmark-profile');
    assert.equal(profile.value, 'core-short/v1');
    assert.match(by('#run-budget').textContent, /2[\s\u00a0]?048/);
    const changeProfile = id => {
      profile.value = id;
      profile.dispatchEvent(new window.Event('change'));
    };
    changeProfile('mmlu-short/v1');
    assert.equal(by('.check-row input').checked, false);
    assert.equal(by('#view .full-button').disabled, true);
    assert.match(by('#run-budget').textContent, /1[\s\u00a0]?152/);
    assert.equal(by('.model-row small').textContent, `9 ${ru.fixedQuestions}`);
    changeProfile('core-short/v1');
    assert.equal(by('.model-row small').textContent, `11 ${ru.fixedQuestions}`);
    by('.check-row input').click();
    await language('ar');
    assert.equal(window.document.documentElement.dir, 'rtl');
    assert.equal(by('#active-title').textContent, ar.choose);
    assert.ok(by('.model-row input').checked && by('.check-row input').checked);
    assert.equal(profile.value, 'core-short/v1');
    assert.equal(by('.model-row small').textContent, `${new Intl.NumberFormat('ar').format(11)} ${ar.fixedQuestions}`);
    assert.equal(by('#model-search').value, 'plain');
    by('#view .full-button').click();
    await until(() => freeRun && by('progress').value === 1);
    assert.equal(by('progress').max, 11);
    await language('ru');
    assert.equal(by('#active-title').textContent, ru.running);
    assert.deepEqual(calls.at(-1).data.modelIds, ['plain-model']);
    assert.equal(calls.at(-1).data.benchmarkId, 'core-short/v1');
    freeRun();
    await until(() => by('#active-title')?.textContent === ru.report);
    assert.match(by('.case-item').textContent, /Расхождение/);
    assert.ok(by('.case-item[data-alert]'));
    assert.match(by('.core-scores').textContent, /Следование инструкциям/);
    assert.doesNotMatch(by('.case-item').textContent, /undefined/);
    assert.equal(by('#view .full-button').textContent, ru.download);
    await language('en');
    assert.equal(window.document.documentElement.dir, 'ltr');
    assert.equal(by('#active-title').textContent, 'Benchmark results');
    assert.match(by('.case-item').textContent, /Mismatch/);
    assert.equal(by('#view .model-mark'), null);

    by('#view .back').click();
    by('#endpoint').value = 'https://openrouter.ai/api/v1';
    by('#key').value = 'dummy-test-key';
    submit();
    await until(() => by('#model-mark-note'));
    const logos = window.document.querySelectorAll('.model-mark img');
    assert.equal(logos.length, 1);
    const [logo] = logos;
    assert.equal(logo.closest('.model-row').querySelector('code').textContent, brandedId);
    assert.equal(logo.getAttribute('src'), '/assets/model-marks/openai-blossom.svg');
    assert.equal(logo.alt, '');
    assert.equal(logo.parentElement.getAttribute('aria-hidden'), 'true');
    const notice = by('#model-mark-note');
    assert.equal(notice.hidden, false);
    assert.equal(by('.live-models').getAttribute('aria-describedby'), 'model-mark-note');
    assert.equal(by('#model-mark-note span').textContent, (await translations('en')).catalogMakerMarks);
    assert.equal(by('#model-mark-note a').getAttribute('href'), '/assets/model-marks/NOTICE.txt');
    await language('ar');
    assert.equal(by('#model-mark-note span').textContent, ar.catalogMakerMarks);
    assert.equal(by('.model-row code').dir, 'ltr');
    const search = by('#model-search');
    search.value = 'gpt-4o-mini';
    search.dispatchEvent(new window.Event('input'));
    assert.equal(notice.hidden, true);
    assert.equal(by('.live-models').hasAttribute('aria-describedby'), false);
    search.value = '';
    search.dispatchEvent(new window.Event('input'));
    assert.equal(notice.hidden, false);
    logo.dispatchEvent(new window.Event('error'));
    assert.equal(window.document.querySelectorAll('.model-mark:empty').length, 3);
    assert.equal(notice.hidden, true);
    assert.equal(by('.model-row input').disabled, false);
    assert.deepEqual(calls.map(call => call.path), ['/api/models', '/api/models', '/api/run', '/api/models']);
  } finally {
    await Promise.resolve(); // Let the workspace MutationObserver handle the last UI update.
    window.close();
    await Promise.resolve();
    globalThis.fetch = originalFetch;
    for (const key of ['document', 'MutationObserver', 'innerHeight', 'addEventListener']) delete globalThis[key];
  }
});
