import { benchmark, prompt, tasks } from '../src/benchmark.mjs';
import { coreTasks } from '../src/core-benchmark.mjs';
import { reasoningTasks } from '../src/reasoning-benchmark.mjs';

export const now = 1_800_000_000_000;
export const baseUrl = 'https://openrouter.ai/api/v1';
export const customBase = 'https://test-gateway.example.com/v1';
export const fakeKey = `sk-or-v1-${'fixture'.repeat(7)}`;
export const keyInfo = {
  expires_at: new Date(now + 3_600_000).toISOString(), is_management_key: false, is_provisioning_key: false,
  limit: 5, limit_remaining: 5, limit_reset: null, include_byok_in_limit: true,
};
export const ids = { exact: 'test/exact', wrong: 'test/mismatch', failed: 'test/unknown', media: 'test/media' };
export const fixtureReasoner = 'test/reasoning';
const text = {
  architecture: { input_modalities: ['text'], output_modalities: ['text'] },
  endpoints: ['/api/v1/chat/completions'], supported_parameters: ['temperature', 'max_tokens'],
};
export const coreAnswers = ['Answer: 43', 'Answer: 50', 'True', 'D', 'We walked under blue skies.', 'february\njune\naugust', '[orbit/fern/pebble]', '{"room":"C2","seats":14,"bookingRequired":false}', '{"code":"BX-4","available":5}', 'Answer: 62', 'Answer: 62'];

export function fixtureFetch(url, options, { reasoning = false } = {}) {
  function check(condition) { if (!condition) throw new Error('Unmatched fixture request'); }
  check(url.startsWith(baseUrl + '/') && options.redirect === 'manual' && options.cache === 'no-store');
  if (options.headers.authorization !== `Bearer ${fakeKey}`) return Response.json({ secret: fakeKey }, { status: 401 });
  const path = url.slice(baseUrl.length);
  if (path === '/key' && options.method === 'GET') return Response.json({ data: { ...keyInfo, label: fakeKey } });
  if (path === '/models/user?output_modalities=all' && options.method === 'GET') {
    return Response.json({ data: [
      ...[ids.exact, ids.wrong, ids.failed].map(id => ({ ...text, id, name: fakeKey,
        ...(id === ids.wrong ? { supported_parameters: ['temperature', 'max_completion_tokens'] } : {}) })),
      { ...text, id: ids.media, endpoints: ['/api/v1/videos'] },
      { ...text, id: `test/${fakeKey}` }, { ...text, id: ids.exact },
      ...(reasoning ? [{ ...text, id: fixtureReasoner, supported_parameters: ['reasoning', 'max_tokens'], reasoning: { supported_efforts: ['low'] } }] : []),
    ] });
  }
  check(path === '/chat/completions' && options.method === 'POST');
  const payload = JSON.parse(options.body);
  check(payload.messages.length === 1 && payload.messages[0].role === 'user' && payload.stream === false);
  check(payload.provider.allow_fallbacks === false && payload.provider.require_parameters === true);
  if (reasoning && payload.model === fixtureReasoner) {
    const task = reasoningTasks.find(candidate => candidate.text === payload.messages[0].content);
    check(task && payload.max_tokens === task.settings.max_completion_tokens && !('max_completion_tokens' in payload) && !('temperature' in payload) &&
      payload.reasoning?.effort === task.settings.reasoningEffort && payload.reasoning?.exclude === true);
    return Response.json({ model: payload.model, choices: [{ message: { content: `Answer: ${task.expected}` }, finish_reason: 'stop' }] });
  }
  const field = payload.model === ids.wrong ? 'max_completion_tokens' : 'max_tokens';
  check(!((field === 'max_tokens' ? 'max_completion_tokens' : 'max_tokens') in payload));
  const coreTask = coreTasks.find(candidate => candidate.text === payload.messages[0].content);
  const settings = coreTask?.settings ?? benchmark.settings;
  check(payload.temperature === settings.temperature && payload[field] === settings.max_completion_tokens);
  if (coreTask) {
    const index = coreTasks.indexOf(coreTask);
    if (payload.model === ids.failed && index === 1) return Response.json(null, { status: 502 });
    const content = payload.model === ids.wrong && index === 0 ? 'Answer: 42' : coreAnswers[index];
    return Response.json({ model: payload.model, choices: [{ message: { content }, finish_reason: 'stop' }] });
  }
  const task = tasks.find(candidate => prompt(candidate) === payload.messages[0].content);
  check(task);
  if (payload.model === ids.failed && task === tasks[1]) return Response.json({ error: { message: fakeKey } }, { status: 502 });
  const letter = payload.model === ids.wrong && task === tasks[0] ? 'A' : task.expected;
  return Response.json({ model: payload.model, choices: [{ message: { content: `${fakeKey}\nAnswer: ${letter}` }, finish_reason: 'stop' }] });
}

export function customFetch(url, options) {
  if (options.headers.authorization !== 'Bearer reseller_42' || options.redirect !== 'manual') throw new Error('Unmatched credential');
  if (url === customBase + '/models' && options.method === 'GET') return Response.json({ data: [
    { id: 'plain-model' }, { id: 'vendor/family/model@2026' }, { id: 'reseller_42' },
    { id: 'image-only', architecture: { output_modalities: ['image'] } },
  ] });
  if (url !== customBase + '/chat/completions' || options.method !== 'POST') throw new Error('Unmatched route');
  const body = JSON.parse(options.body);
  const coreTask = coreTasks.find(candidate => candidate.text === body.messages[0]?.content);
  if (body.max_tokens !== (coreTask?.settings ?? benchmark.settings).max_completion_tokens || 'provider' in body || 'max_completion_tokens' in body || body.stream !== false) throw new Error('Incompatible body');
  if (coreTask) return Response.json({ model: body.model, choices: [{ message: { content: coreAnswers[coreTasks.indexOf(coreTask)] }, finish_reason: 'stop' }] });
  const task = tasks.find(candidate => prompt(candidate) === body.messages[0]?.content);
  return Response.json({ model: body.model, choices: [{ message: { content: `Answer: ${task.expected}` }, finish_reason: 'stop' }] });
}
