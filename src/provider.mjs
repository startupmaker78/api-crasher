const OPENROUTER = Object.freeze({ id: 'openrouter', name: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1' });
export const maxModels = 3;
const MAX_CATALOG_BYTES = 5 * 1024 * 1024;

export class HttpError extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

export async function readJson(body, maxBytes, error) {
  if (!body) throw error;
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let text = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return JSON.parse(text + decoder.decode());
      bytes += value.byteLength;
      if (bytes > maxBytes) {
        void reader.cancel().catch(() => {});
        throw error;
      }
      text += decoder.decode(value, { stream: true });
    }
  } catch {
    throw error;
  } finally {
    reader.releaseLock();
  }
}

export function connect({ baseUrl, apiKey }) {
  if (typeof baseUrl !== 'string' || baseUrl.length > 512 || !/^https:\/\/[a-z\d.-]+(?::443)?(?:\/[a-z\d_./~-]*)?$/i.test(baseUrl.trim())) {
    throw new HttpError(400, 'unsupported_provider');
  }
  if (typeof apiKey !== 'string' || !/^[\x21-\x7e]{1,512}$/.test(apiKey)) {
    throw new HttpError(401, 'invalid_key');
  }
  let url;
  try { url = new URL(baseUrl); } catch { throw new HttpError(400, 'unsupported_provider'); }
  const host = url.hostname;
  if (!/^(?:[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?\.)+[a-z](?:[a-z\d-]{0,61}[a-z\d])?$/i.test(host) ||
      host.length > 253 || host === 'localhost' || host.endsWith('.localhost') ||
      (apiKey.length >= 8 && host.includes(apiKey.toLowerCase()))) {
    throw new HttpError(400, 'unsupported_provider');
  }
  const normalized = url.href.replace(/\/+$/, '');
  return normalized === OPENROUTER.baseUrl ? OPENROUTER : { id: 'compatible_gateway', name: host, baseUrl: normalized };
}

export function validateTestKey(info, now) {
  if (!info || info.is_management_key !== false || info.is_provisioning_key === true) {
    throw new HttpError(403, 'test_key_required');
  }
  const expiry = Date.parse(info.expires_at);
  if (!Number.isFinite(expiry) || expiry <= now || expiry - now > 86_400_000 ||
    !Number.isFinite(info.limit) || info.limit <= 0 || info.limit > 5 || info.limit_reset !== null ||
    info.include_byok_in_limit !== true) {
    throw new HttpError(403, 'key_limits_required');
  }
  if (!Number.isFinite(info.limit_remaining) || info.limit_remaining <= 0 || info.effective_budget?.remaining_usd <= 0) {
    throw new HttpError(402, 'budget_exhausted');
  }
  return expiry;
}

export function validModelId(id) {
  return typeof id === 'string' && /^[a-z0-9_][a-z0-9_.:@-]*(?:\/[a-z0-9_][a-z0-9_.:@-]*)*$/i.test(id) && id.length <= 160;
}

function safeId(id, key) {
  return validModelId(id) && id !== key && !(key.length >= 8 && id.includes(key));
}

function modelsFrom(data, apiKey, isOpenRouter) {
  if (!Array.isArray(data)) throw new HttpError(502, 'provider_response');
  const models = new Map();
  for (const model of data) {
    if (!safeId(model?.id, apiKey) || models.has(model.id)) continue;
    const text = modalities => Array.isArray(modalities) ? modalities.includes('text') : !isOpenRouter;
    const chat = Array.isArray(model.endpoints) ? model.endpoints.some(path => typeof path === 'string' && path.endsWith('/chat/completions')) : !isOpenRouter;
    const parameters = model.supported_parameters;
    let tokenLimitField = !isOpenRouter && !Array.isArray(parameters) ? 'max_tokens' : null;
    if (Array.isArray(parameters) && parameters.includes('temperature') &&
        !parameters.some(param => ['reasoning', 'include_reasoning', 'reasoning_effort'].includes(param))) {
      const fields = isOpenRouter ? ['max_completion_tokens', 'max_tokens'] : ['max_tokens', 'max_completion_tokens'];
      tokenLimitField = fields.find(field => parameters.includes(field)) ?? null;
    }
    const textChat = text(model.architecture?.input_modalities) && text(model.architecture?.output_modalities) && chat &&
      (!isOpenRouter || !model.id.toLowerCase().startsWith('openrouter/'));
    const supported = textChat && Boolean(tokenLimitField);
    const reasoningTokenLimitField = isOpenRouter && textChat && Array.isArray(parameters) && parameters.includes('reasoning') &&
      Array.isArray(model.reasoning?.supported_efforts) && model.reasoning.supported_efforts.includes('low')
      ? ['max_completion_tokens', 'max_tokens'].find(field => parameters.includes(field)) ?? null : null;
    models.set(model.id, { id: model.id, supported, tokenLimitField, reasoningTokenLimitField });
  }
  return [...models.values()].sort((a, b) => Number(b.supported) - Number(a.supported) || a.id.localeCompare(b.id));
}

function errorFor(status) {
  if (status === 401) return new HttpError(401, 'invalid_key');
  if (status === 402) return new HttpError(402, 'budget_exhausted');
  if (status === 403 || status === 404) return new HttpError(403, 'provider_denied');
  if (status === 429) return new HttpError(429, 'provider_rate_limit');
  return new HttpError(502, 'provider_response');
}

function safeUsage(usage) {
  const count = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
  const inputTokens = count(usage?.prompt_tokens);
  const outputTokens = count(usage?.completion_tokens);
  return inputTokens === null && outputTokens === null ? null : { inputTokens, outputTokens };
}

export function gateway({ connection, apiKey, signal, fetcher, now }) {
  const isOpenRouter = connection === OPENROUTER;
  async function send(path, payload, maxBytes) {
    const timeout = AbortSignal.timeout(payload ? 20_000 : 10_000);
    try {
      const response = await fetcher(connection.baseUrl + path, {
        method: payload ? 'POST' : 'GET', redirect: 'manual', cache: 'no-store', signal: AbortSignal.any([signal, timeout]),
        headers: { authorization: `Bearer ${apiKey}`, accept: 'application/json', 'content-type': 'application/json' },
        ...(payload ? { body: JSON.stringify(payload) } : {}),
      });
      if (!response.ok) {
        void response.body?.cancel().catch(() => {});
        if (!isOpenRouter && response.status === 421) throw new HttpError(400, 'unsupported_provider');
        if (!isOpenRouter && response.status === 404 && !payload) throw new HttpError(422, 'catalog_unavailable');
        if (payload && (response.status >= 500 || response.status < 400 || response.status === 408)) {
          throw new HttpError(502, 'outcome_unknown');
        }
        throw errorFor(response.status);
      }
      return await readJson(response.body, maxBytes, new HttpError(502, payload ? 'outcome_unknown' : 'provider_response'));
    } catch (error) {
      signal.throwIfAborted();
      if (timeout.aborted) throw new HttpError(504, 'outcome_unknown');
      if (error instanceof HttpError) throw error;
      throw new HttpError(502, 'outcome_unknown');
    }
  }
  return {
    async verifyKey() {
      if (!isOpenRouter) return null;
      const { data } = await send('/key', null, 65_536) ?? {};
      return validateTestKey(data, now());
    },
    async models() {
      const { data, error } = await send(isOpenRouter ? '/models/user?output_modalities=all' : '/models', null, MAX_CATALOG_BYTES) ?? {};
      if (error || !Array.isArray(data)) throw new HttpError(502, isOpenRouter ? 'provider_response' : 'catalog_unavailable');
      return modelsFrom(data, apiKey, isOpenRouter);
    },
    async complete(model, task, settings, tokenLimitField) {
      if (tokenLimitField !== 'max_tokens' && tokenLimitField !== 'max_completion_tokens') throw new HttpError(422, 'model_unavailable');
      const wantsReasoning = settings.reasoningEffort !== undefined;
      if (wantsReasoning && (!isOpenRouter || settings.reasoningEffort !== 'low')) throw new HttpError(422, 'model_unavailable');
      const data = await send('/chat/completions', {
        model, messages: [{ role: 'user', content: task }], stream: false,
        ...(wantsReasoning ? { reasoning: { effort: settings.reasoningEffort, exclude: true } } : { temperature: settings.temperature }),
        [tokenLimitField]: settings.max_completion_tokens,
        ...(isOpenRouter ? { provider: { allow_fallbacks: false, require_parameters: true } } : {}),
      }, 65_536);
      const choice = data?.choices?.[0];
      if (!choice || data.error || choice.error || !['stop', 'length', 'content_filter'].includes(choice.finish_reason) ||
        (choice.finish_reason === 'stop' && !choice.message)) {
        throw new HttpError(502, 'outcome_unknown');
      }
      const reportedModel = safeId(data.model, apiKey) ? data.model : null;
      return { content: typeof choice.message?.content === 'string' ? choice.message.content : '', finish: choice.finish_reason,
        reportedModel, usage: safeUsage(data.usage) };
    },
  };
}
