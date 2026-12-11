// Exact OpenRouter `id` values that matched `canonical_slug` when reviewed.
// Recheck the upstream catalog and mark usage terms before extending this list.
const openAiCatalogIds = new Set([
  'openai/gpt-4o-2024-05-13',
  'openai/gpt-4o-2024-08-06',
  'openai/gpt-4o-2024-11-20',
  'openai/gpt-4o-mini-2024-07-18',
]);

export function catalogMakerMark(provider, { id, supported }) {
  // `provider` comes from our /api/models adapter, not the gateway display name.
  if (provider !== 'openrouter' || supported !== true || !openAiCatalogIds.has(id)) return null;
  return '/assets/model-marks/openai-blossom.svg';
}
