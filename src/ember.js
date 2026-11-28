// Muse Ember on the Meta Model API: the address, the model, its list prices
// and how a reply's token counts are read. Shared by the Worker and the
// catalog tagger (scripts/tag-catalog.mjs), so both count money the same way.

export const META_CHAT = 'https://api.meta.ai/v1/chat/completions';
export const EMBER_MODEL = 'muse-ember-1.0';

// Muse Ember list prices in US dollars per million tokens. Used to estimate
// cost; Meta's Usage page is the source of truth for billing.
export const PRICE_PER_MILLION = { input: 0.10, cachedInput: 0.004, output: 0.50 };

export function costUsd(u) {
  const fresh = Math.max(0, u.input - u.cached);
  const usd = (fresh * PRICE_PER_MILLION.input + u.cached * PRICE_PER_MILLION.cachedInput + u.output * PRICE_PER_MILLION.output) / 1e6;
  return Math.round(usd * 1e7) / 1e7;
}

// Token counts from one chat completion. Real counts when the API reports
// them; otherwise a rough estimate from text length, flagged as estimated.
export function usageOf(data, body, message) {
  const u = (data && data.usage) || {};
  const estimated = !(u.prompt_tokens || u.completion_tokens || u.total_tokens);
  const input = u.prompt_tokens || (estimated ? Math.ceil(JSON.stringify(body).length / 4) : 0);
  const output = u.completion_tokens || (estimated ? Math.ceil(JSON.stringify(message).length / 4) : 0);
  // Cached input, if reported the way OpenAI-compatible APIs usually do. Unconfirmed for Meta.
  const cached = (u.prompt_tokens_details && u.prompt_tokens_details.cached_tokens) || 0;
  // Reasoning tokens are part of the output count and billed with it; kept apart only to show them.
  const reasoning = (u.completion_tokens_details && u.completion_tokens_details.reasoning_tokens) || 0;
  return { input, output, cached, reasoning, estimated, tokens: u.total_tokens || input + output };
}
