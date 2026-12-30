/**
 * Minimal per-model price tables used to derive `actual_cost_usd` for harness
 * contribution rows when a harness reports token counts instead of a measured
 * dollar cost.
 *
 * Prices are US dollars per 1,000,000 tokens, taken from provider-published
 * model pricing. Keep these tables small and easy to update: add or adjust a
 * row and bump the relevant `*_AS_OF` constant. Models absent from the table
 * yield no cost (the caller omits `actual_cost_usd` and the row stays
 * telemetry-only) rather than a fabricated value.
 *
 * @module pricing
 */

/** ISO date the price table below was last verified against Anthropic pricing. */
export const ANTHROPIC_MODEL_PRICING_AS_OF = '2026-12-30';

/**
 * Rates above a prompt-size threshold (OpenAI: more than 272K input tokens;
 * Claude Haiku 5.5: more than 100K).
 */
export interface LongContextPrice {
  /** Requests with more input tokens than this (cached included) use these rates. */
  thresholdInputTokens: number;
  inputPerMTokUsd: number;
  outputPerMTokUsd: number;
  /** `null`: the model has no cached-input rate in this tier. */
  cachedInputPerMTokUsd?: number | null;
  /** Absent or `null`: cache writes in this tier are unpriced. */
  cacheWritePerMTokUsd?: number | null;
}

export interface ModelPrice {
  /** USD per 1,000,000 input tokens. */
  inputPerMTokUsd: number;
  /** USD per 1,000,000 output tokens. */
  outputPerMTokUsd: number;
  /**
   * USD per 1,000,000 cache-read (cached input) tokens. `undefined`: derive it
   * from the provider multiplier (Anthropic, and OpenAI rows the current page
   * no longer lists). `null`: the model has no cached-input rate, so non-zero
   * cache reads leave the usage unpriced.
   */
  cachedInputPerMTokUsd?: number | null;
  /**
   * USD per 1,000,000 cache-write tokens, with the same `undefined` / `null`
   * rule. `null` where the write rate depends on a cache TTL the usage
   * does not record (OpenAI gpt-6 / gpt-5.6: 30m vs 12h).
   */
  cacheWritePerMTokUsd?: number | null;
  /** Higher rates for large prompts, applied per request only. */
  longContext?: LongContextPrice;
}

/**
 * Prompt-cache pricing multipliers relative to the base input rate, per
 * Anthropic's published pricing. Cache writes (5-minute TTL, which Claude Code
 * uses by default) bill at 1.25x input; cache reads bill at 0.1x input. Applied
 * in {@link computeActualCostUsd} when cache token counts are supplied. These
 * multipliers remain Anthropic-specific; non-Anthropic callers should omit cache
 * token counts unless they know the same rates apply.
 */
export const CACHE_WRITE_INPUT_MULTIPLIER = 1.25;
export const CACHE_READ_INPUT_MULTIPLIER = 0.1;

/**
 * Per-model prices keyed by canonical Anthropic model id. Date-suffixed ids
 * (e.g. `claude-haiku-4-5-20251001`) resolve to their base id via
 * {@link resolveModelPrice}, so only base ids need entries here.
 */
export const ANTHROPIC_MODEL_PRICING: Readonly<Record<string, ModelPrice>> = {
  'claude-fable-5-2': {
    inputPerMTokUsd: 8,
    outputPerMTokUsd: 40,
    cachedInputPerMTokUsd: 0.2,
  },
  'claude-fable-5': { inputPerMTokUsd: 10, outputPerMTokUsd: 50 },
  'claude-opus-5-6': {
    inputPerMTokUsd: 4,
    outputPerMTokUsd: 20,
    cachedInputPerMTokUsd: 0.2,
  },
  'claude-opus-5-5': {
    inputPerMTokUsd: 4,
    outputPerMTokUsd: 20,
    cachedInputPerMTokUsd: 0.2,
  },
  'claude-opus-5': { inputPerMTokUsd: 5, outputPerMTokUsd: 25 },
  'claude-sonnet-4-5': { inputPerMTokUsd: 3, outputPerMTokUsd: 15 },
  'claude-opus-4-8': { inputPerMTokUsd: 5, outputPerMTokUsd: 25 },
  'claude-opus-4-7': { inputPerMTokUsd: 5, outputPerMTokUsd: 25 },
  'claude-opus-4-6': { inputPerMTokUsd: 5, outputPerMTokUsd: 25 },
  'claude-sonnet-5-6': {
    inputPerMTokUsd: 2,
    outputPerMTokUsd: 10,
    cachedInputPerMTokUsd: 0.1,
  },
  'claude-sonnet-5-5': {
    inputPerMTokUsd: 2,
    outputPerMTokUsd: 10,
    cachedInputPerMTokUsd: 0.1,
  },
  'claude-sonnet-5': { inputPerMTokUsd: 2, outputPerMTokUsd: 10 },
  'claude-sonnet-4-6': { inputPerMTokUsd: 3, outputPerMTokUsd: 15 },
  // Prompts over 100K tokens (cache reads and writes included) cost 5x.
  'claude-haiku-5-5': {
    inputPerMTokUsd: 0.1,
    outputPerMTokUsd: 0.5,
    cachedInputPerMTokUsd: 0.01,
    longContext: {
      thresholdInputTokens: 100_000,
      inputPerMTokUsd: 0.5,
      outputPerMTokUsd: 2.5,
      cachedInputPerMTokUsd: 0.05,
      cacheWritePerMTokUsd: 0.625,
    },
  },
  'claude-haiku-4-5': { inputPerMTokUsd: 1, outputPerMTokUsd: 5 },
};

/** ISO date the OpenAI table was last verified against the pricing page. */
export const OPENAI_MODEL_PRICING_AS_OF = '2026-12-30';

/**
 * OpenAI service tiers this table can price. `standard` is the table itself.
 * `fast` (formerly Priority) is exactly 2x Standard on every rate, including
 * the long-context rates, for the models in {@link OPENAI_FAST_TIER_MODELS}.
 * Flex, Batch and Ultrafast are not represented.
 */
export type OpenAiServiceTier = 'standard' | 'fast';

/** Fast-mode rates relative to Standard, per the pricing page's Fast table. */
export const OPENAI_FAST_TIER_MULTIPLIER = 2;

/** ISO date the Fast tier rates were verified against the pricing page. */
export const OPENAI_SERVICE_TIER_PRICING_AS_OF = '2026-12-30';

/**
 * Models whose Fast rates were checked against the page and equal 2x Standard.
 * A Fast-tier usage on any other model is unpriced, never billed at Standard
 * or at an assumed multiple.
 */
export const OPENAI_FAST_TIER_MODELS: readonly string[] = [
  'gpt-6.3-astra',
  'gpt-6.2-astra',
  'gpt-6.2-sol',
  'gpt-6-astra',
  'gpt-6.1-sol',
  'gpt-6.1-terra',
  'gpt-6-sol',
  'gpt-6-luna',
  'gpt-5.6-sol',
  'gpt-5.6-terra',
  'gpt-5.6-luna',
];

/** OpenAI bills prompts above this many input tokens at the long-context rates. */
export const OPENAI_LONG_CONTEXT_THRESHOLD_TOKENS = 272_000;

function openAiLong(
  inputPerMTokUsd: number,
  cachedInputPerMTokUsd: number | null,
  outputPerMTokUsd: number,
): LongContextPrice {
  return {
    thresholdInputTokens: OPENAI_LONG_CONTEXT_THRESHOLD_TOKENS,
    inputPerMTokUsd,
    cachedInputPerMTokUsd,
    outputPerMTokUsd,
  };
}

/**
 * OpenAI pricing source, Standard tier:
 * https://developers.openai.com/api/docs/pricing (read 2026-12-30).
 * Fast (formerly Priority) is priced as a multiple of these rows for the models
 * in `OPENAI_FAST_TIER_MODELS` (read 2026-12-30). Batch / Flex / Ultrafast are
 * not represented: a usage source that knows its tier must leave those unpriced.
 * Regional and FedRAMP uplifts are out of scope.
 *
 * - `cachedInputPerMTokUsd` is per model (the ratio to input varies: 0.05x for
 *   gpt-6.1-sol, 0.1x for most, 0.25x for gpt-4.1 / o3, 0.5x for gpt-4o). `null`
 *   means the page lists no cached rate.
 * - gpt-6 / gpt-5.6 list cache-write rates by TTL (30m = 1.25x input, 12h =
 *   2.5x). Usage does not say which TTL applied, so `cacheWritePerMTokUsd`
 *   is `null`: a non-zero cache write leaves the usage unpriced, never guessed.
 * - `longContext` (more than 272K input tokens) applies per request only (see
 *   `TokenCostInput.requestScoped`).
 *
 * Rows not on the current page (the retired `gpt-5`, `gpt-5-mini`,
 * `gpt-5-nano`, `gpt-5-pro`, `gpt-5-codex`, `codex-mini-latest`, `gpt-4-turbo`,
 * `o1*`, `o3*` and `o4-mini`, and the deprecated `gpt-5.3-codex`) keep the last
 * published rates so past usage stays priced. `codex-auto-review` is not on
 * the page and is deliberately unpriced.
 */
export const OPENAI_MODEL_PRICING: Readonly<Record<string, ModelPrice>> = {
  'gpt-6.3-astra': {
    inputPerMTokUsd: 8,
    cachedInputPerMTokUsd: 0.4,
    outputPerMTokUsd: 40,
    cacheWritePerMTokUsd: null,
    longContext: openAiLong(16, 0.8, 60),
  },
  'gpt-6.2-astra': {
    inputPerMTokUsd: 8,
    cachedInputPerMTokUsd: 0.4,
    outputPerMTokUsd: 40,
    cacheWritePerMTokUsd: null,
    longContext: openAiLong(16, 0.8, 60),
  },
  'gpt-6.2-sol': {
    inputPerMTokUsd: 2,
    cachedInputPerMTokUsd: 0.1,
    outputPerMTokUsd: 10,
    cacheWritePerMTokUsd: null,
    longContext: openAiLong(4, 0.2, 15),
  },
  'gpt-6-astra': {
    inputPerMTokUsd: 10,
    cachedInputPerMTokUsd: 1,
    outputPerMTokUsd: 50,
    cacheWritePerMTokUsd: null,
    longContext: openAiLong(20, 2, 75),
  },
  'gpt-6.1-sol': {
    inputPerMTokUsd: 2,
    cachedInputPerMTokUsd: 0.1,
    outputPerMTokUsd: 10,
    cacheWritePerMTokUsd: null,
    longContext: openAiLong(4, 0.2, 15),
  },
  'gpt-6.1-terra': {
    inputPerMTokUsd: 1,
    cachedInputPerMTokUsd: 0.05,
    outputPerMTokUsd: 5,
    cacheWritePerMTokUsd: null,
    longContext: openAiLong(2, 0.1, 7.5),
  },
  'gpt-6-sol': {
    inputPerMTokUsd: 2,
    cachedInputPerMTokUsd: 0.2,
    outputPerMTokUsd: 10,
    cacheWritePerMTokUsd: null,
    longContext: openAiLong(4, 0.4, 15),
  },
  'gpt-6-luna': {
    inputPerMTokUsd: 0.1,
    cachedInputPerMTokUsd: 0.01,
    outputPerMTokUsd: 0.5,
    cacheWritePerMTokUsd: null,
    longContext: openAiLong(0.2, 0.02, 0.75),
  },
  'gpt-5.6-sol': {
    inputPerMTokUsd: 5,
    cachedInputPerMTokUsd: 0.5,
    outputPerMTokUsd: 30,
    cacheWritePerMTokUsd: null,
    longContext: openAiLong(10, 1, 45),
  },
  'gpt-5.6-terra': {
    inputPerMTokUsd: 2,
    cachedInputPerMTokUsd: 0.2,
    outputPerMTokUsd: 12,
    cacheWritePerMTokUsd: null,
    longContext: openAiLong(4, 0.4, 18),
  },
  'gpt-5.6-luna': {
    inputPerMTokUsd: 0.2,
    cachedInputPerMTokUsd: 0.02,
    outputPerMTokUsd: 1.2,
    cacheWritePerMTokUsd: null,
    longContext: openAiLong(0.4, 0.04, 1.8),
  },
  'gpt-5.5': {
    inputPerMTokUsd: 5,
    cachedInputPerMTokUsd: 0.5,
    outputPerMTokUsd: 30,
    longContext: openAiLong(10, 1, 45),
  },
  'gpt-5.5-pro': {
    inputPerMTokUsd: 30,
    cachedInputPerMTokUsd: null,
    outputPerMTokUsd: 180,
    longContext: openAiLong(60, null, 270),
  },
  'gpt-5.4': {
    inputPerMTokUsd: 2.5,
    cachedInputPerMTokUsd: 0.25,
    outputPerMTokUsd: 15,
    longContext: openAiLong(5, 0.5, 22.5),
  },
  'gpt-5.4-pro': {
    inputPerMTokUsd: 30,
    cachedInputPerMTokUsd: null,
    outputPerMTokUsd: 180,
    longContext: openAiLong(60, null, 270),
  },
  'gpt-5.4-mini': {
    inputPerMTokUsd: 0.75,
    cachedInputPerMTokUsd: 0.075,
    outputPerMTokUsd: 4.5,
  },
  'gpt-5.4-nano': {
    inputPerMTokUsd: 0.2,
    cachedInputPerMTokUsd: 0.02,
    outputPerMTokUsd: 1.25,
  },
  'gpt-5.3-codex': {
    inputPerMTokUsd: 1.75,
    cachedInputPerMTokUsd: 0.175,
    outputPerMTokUsd: 14,
  },
  'gpt-5.2': {
    inputPerMTokUsd: 1.75,
    cachedInputPerMTokUsd: 0.175,
    outputPerMTokUsd: 14,
  },
  'gpt-5.2-pro': {
    inputPerMTokUsd: 21,
    cachedInputPerMTokUsd: null,
    outputPerMTokUsd: 168,
  },
  'gpt-5.1': {
    inputPerMTokUsd: 1.25,
    cachedInputPerMTokUsd: 0.125,
    outputPerMTokUsd: 10,
  },
  'gpt-5': {
    inputPerMTokUsd: 1.25,
    cachedInputPerMTokUsd: 0.125,
    outputPerMTokUsd: 10,
  },
  'gpt-5-mini': {
    inputPerMTokUsd: 0.25,
    cachedInputPerMTokUsd: 0.025,
    outputPerMTokUsd: 2,
  },
  'gpt-5-nano': {
    inputPerMTokUsd: 0.05,
    cachedInputPerMTokUsd: 0.005,
    outputPerMTokUsd: 0.4,
  },
  'gpt-5-pro': {
    inputPerMTokUsd: 15,
    cachedInputPerMTokUsd: null,
    outputPerMTokUsd: 120,
  },
  'gpt-4.1': {
    inputPerMTokUsd: 2,
    cachedInputPerMTokUsd: 0.5,
    outputPerMTokUsd: 8,
  },
  'gpt-4.1-mini': {
    inputPerMTokUsd: 0.4,
    cachedInputPerMTokUsd: 0.1,
    outputPerMTokUsd: 1.6,
  },
  'gpt-4o': {
    inputPerMTokUsd: 2.5,
    cachedInputPerMTokUsd: 1.25,
    outputPerMTokUsd: 10,
  },
  'gpt-4o-mini': {
    inputPerMTokUsd: 0.15,
    cachedInputPerMTokUsd: 0.075,
    outputPerMTokUsd: 0.6,
  },
  o3: { inputPerMTokUsd: 2, cachedInputPerMTokUsd: 0.5, outputPerMTokUsd: 8 },
  'o3-pro': {
    inputPerMTokUsd: 20,
    cachedInputPerMTokUsd: null,
    outputPerMTokUsd: 80,
  },
  // Not on the current page: earlier per-model pages, legacy cache multipliers.
  'gpt-5-codex': { inputPerMTokUsd: 1.25, outputPerMTokUsd: 10 },
  'codex-mini-latest': { inputPerMTokUsd: 1.5, outputPerMTokUsd: 6 },
  'gpt-4-turbo': { inputPerMTokUsd: 10, outputPerMTokUsd: 30 },
  o1: { inputPerMTokUsd: 15, outputPerMTokUsd: 60 },
  'o1-mini': { inputPerMTokUsd: 1.1, outputPerMTokUsd: 4.4 },
  'o3-mini': { inputPerMTokUsd: 1.1, outputPerMTokUsd: 4.4 },
  'o4-mini': { inputPerMTokUsd: 1.1, outputPerMTokUsd: 4.4 },
};

/**
 * Gemini pricing source:
 * https://ai.google.dev/gemini-api/docs/pricing
 *
 * Gemini 2.5 Pro varies by prompt size; the fallback uses the standard <=200k
 * prompt tier because aggregate token totals do not preserve per-request prompt
 * boundaries. Hosts with measured billing should pass `explicitActualCostUsd`.
 */
export const GOOGLE_MODEL_PRICING: Readonly<Record<string, ModelPrice>> = {
  'gemini-2.5-pro': { inputPerMTokUsd: 1.25, outputPerMTokUsd: 10 },
  'gemini-2.5-flash': { inputPerMTokUsd: 0.3, outputPerMTokUsd: 2.5 },
  'gemini-2.0-flash': { inputPerMTokUsd: 0.1, outputPerMTokUsd: 0.4 },
  'gemini-2.0-flash-001': { inputPerMTokUsd: 0.1, outputPerMTokUsd: 0.4 },
};

/** Pinned OpenRouter catalog, 2026-11-02; USD per million tokens. */
export const OPENROUTER_MODEL_PRICING: Readonly<Record<string, ModelPrice>> = {
  // Moonshot AI provider list rate, verified 2026-11-16; not a routing-floor quote.
  'kimi-k3.1-pro': {
    inputPerMTokUsd: 2,
    outputPerMTokUsd: 10,
    cachedInputPerMTokUsd: 0.2,
    cacheWritePerMTokUsd: null,
  },
  'deepseek-chat': {
    inputPerMTokUsd: 0.2574,
    outputPerMTokUsd: 1.0287,
    cachedInputPerMTokUsd: null,
    cacheWritePerMTokUsd: null,
  },
  'deepseek-v3.2': {
    inputPerMTokUsd: 0.26,
    outputPerMTokUsd: 0.38,
    cachedInputPerMTokUsd: 0.13,
    cacheWritePerMTokUsd: null,
  },
  'deepseek-v4-flash': {
    inputPerMTokUsd: 0.091,
    outputPerMTokUsd: 0.182,
    cachedInputPerMTokUsd: 0.0182,
    cacheWritePerMTokUsd: null,
  },
  'deepseek-v4-pro': {
    inputPerMTokUsd: 1.6,
    outputPerMTokUsd: 3.2,
    cachedInputPerMTokUsd: 0.135,
    cacheWritePerMTokUsd: null,
  },
  'gemini-3.1-pro-preview': {
    inputPerMTokUsd: 2.0,
    outputPerMTokUsd: 12.0,
    cachedInputPerMTokUsd: 0.2,
    cacheWritePerMTokUsd: 0.375,
  },
  'llama-3.3-70b-instruct': {
    inputPerMTokUsd: 0.2,
    outputPerMTokUsd: 0.52,
    cachedInputPerMTokUsd: 0.1,
    cacheWritePerMTokUsd: null,
  },
  'minimax-m3': {
    inputPerMTokUsd: 0.3,
    outputPerMTokUsd: 1.2,
    cachedInputPerMTokUsd: 0.06,
    cacheWritePerMTokUsd: null,
  },
  'mistral-large-2407': {
    inputPerMTokUsd: 2.0,
    outputPerMTokUsd: 6.0,
    cachedInputPerMTokUsd: 0.2,
    cacheWritePerMTokUsd: null,
  },
  'mistral-small-2603': {
    inputPerMTokUsd: 0.15,
    outputPerMTokUsd: 0.6,
    cachedInputPerMTokUsd: 0.015,
    cacheWritePerMTokUsd: null,
  },
  'kimi-k2': {
    inputPerMTokUsd: 0.57,
    outputPerMTokUsd: 2.3,
    cachedInputPerMTokUsd: null,
    cacheWritePerMTokUsd: null,
  },
  'kimi-k2-thinking': {
    inputPerMTokUsd: 0.6,
    outputPerMTokUsd: 2.5,
    cachedInputPerMTokUsd: 0.15,
    cacheWritePerMTokUsd: null,
  },
  'kimi-k2.6': {
    inputPerMTokUsd: 0.65,
    outputPerMTokUsd: 3.41,
    cachedInputPerMTokUsd: 0.15,
    cacheWritePerMTokUsd: null,
  },
  'kimi-k2.7-code': {
    inputPerMTokUsd: 0.6,
    outputPerMTokUsd: 3.5,
    cachedInputPerMTokUsd: 0.15,
    cacheWritePerMTokUsd: null,
  },
  'kimi-k3': {
    inputPerMTokUsd: 0.192,
    outputPerMTokUsd: 15.0,
    cachedInputPerMTokUsd: 0.182,
    cacheWritePerMTokUsd: null,
  },
  'qwen-2.5-coder-32b-instruct': {
    inputPerMTokUsd: 0.66,
    outputPerMTokUsd: 1.0,
    cachedInputPerMTokUsd: null,
    cacheWritePerMTokUsd: null,
  },
  'qwen3-235b-a22b-2507': {
    inputPerMTokUsd: 0.09,
    outputPerMTokUsd: 0.55,
    cachedInputPerMTokUsd: null,
    cacheWritePerMTokUsd: null,
  },
  'qwen3-coder': {
    inputPerMTokUsd: 0.3,
    outputPerMTokUsd: 1.0,
    cachedInputPerMTokUsd: 0.1,
    cacheWritePerMTokUsd: null,
  },
  'qwen3.7-max': {
    inputPerMTokUsd: 1.475,
    outputPerMTokUsd: 4.425,
    cachedInputPerMTokUsd: 0.295,
    cacheWritePerMTokUsd: 1.84375,
  },
  'qwen3.7-plus': {
    inputPerMTokUsd: 0.32,
    outputPerMTokUsd: 1.28,
    cachedInputPerMTokUsd: 0.064,
    cacheWritePerMTokUsd: 0.4,
  },
  'glm-5.2': {
    inputPerMTokUsd: 0.006,
    outputPerMTokUsd: 6.8,
    cachedInputPerMTokUsd: 0.005,
    cacheWritePerMTokUsd: null,
  },
  'glm-5.3': {
    inputPerMTokUsd: 0.08,
    outputPerMTokUsd: 3.6,
    cachedInputPerMTokUsd: 0.076,
    cacheWritePerMTokUsd: null,
  },
  'glm-5.3-flash': {
    inputPerMTokUsd: 0.0285,
    outputPerMTokUsd: 0.0923,
    cachedInputPerMTokUsd: 0.0285,
    cacheWritePerMTokUsd: null,
  },
};

export const MODEL_PRICE_ALIASES: Readonly<Record<string, string>> = {
  'kimi-k3-1-pro': 'kimi-k3.1-pro',
  'qwen-3-coder': 'qwen3-coder',
  'llama-3.3-70b': 'llama-3.3-70b-instruct',
  'mistral-large-2': 'mistral-large-2407',
};

export const MODEL_PRICING: Readonly<Record<string, ModelPrice>> = {
  ...OPENROUTER_MODEL_PRICING,
  ...ANTHROPIC_MODEL_PRICING,
  ...OPENAI_MODEL_PRICING,
  ...GOOGLE_MODEL_PRICING,
};

/** ISO date the merged multi-provider price table was last verified. */
export const MODEL_PRICING_AS_OF = '2026-12-30';

const COMPACT_DATE_SUFFIX = /-\d{8}$/;
const DASHED_DATE_SUFFIX = /-\d{4}-\d{2}-\d{2}$/;
const GEMINI_STABLE_SUFFIX = /-001$/;

/**
 * Provider prefixes stripped by {@link normalizeModelId}. Case-insensitive, and
 * applied repeatedly so nested ids such as `openrouter/anthropic/...` collapse
 * to the base model id used in {@link MODEL_PRICING}.
 */
const KNOWN_PROVIDER_PREFIXES = [
  'openrouter/',
  'litellm/',
  'openai/',
  'anthropic/',
  'google/',
  'gemini/',
  'deepseek/',
  'meta-llama/',
  'meta/',
  'mistralai/',
  'moonshotai/',
  'qwen/',
  'x-ai/',
  'z-ai/',
] as const;

/**
 * Normalize a caller-supplied model id to the base key used by
 * {@link MODEL_PRICING}. Unknown prefixes are preserved so unrelated vendor ids
 * cannot collide with known table rows.
 */
export function normalizeModelId(id: string): string {
  let normalized = id
    .trim()
    .toLowerCase()
    .replace(/^openrouter:/, '');

  for (let index = 0; index < 5; index += 1) {
    const prefix = KNOWN_PROVIDER_PREFIXES.find((candidate) =>
      normalized.startsWith(candidate),
    );
    if (!prefix) {
      break;
    }
    normalized = normalized.slice(prefix.length);
  }

  if (normalized.startsWith('claude-')) {
    normalized = normalized.replaceAll('.', '-');
  }

  return MODEL_PRICE_ALIASES[normalized] ?? normalized;
}

function stripKnownSnapshotSuffixes(model: string): string {
  const compactDate = model.replace(COMPACT_DATE_SUFFIX, '');
  if (compactDate !== model) {
    return compactDate;
  }

  const dashedDate = model.replace(DASHED_DATE_SUFFIX, '');
  if (dashedDate !== model) {
    return dashedDate;
  }

  if (model.startsWith('gemini-')) {
    return model.replace(GEMINI_STABLE_SUFFIX, '');
  }

  return model;
}

/**
 * Resolve the price for a model id. Tries an exact match first, then strips a
 * known snapshot/version suffix. Returns `undefined` when the model is not in
 * the table.
 */
export function resolveModelPrice(
  model: string | undefined,
): ModelPrice | undefined {
  if (typeof model !== 'string') {
    return undefined;
  }

  const normalized = normalizeModelId(model);
  if (normalized.length === 0) {
    return undefined;
  }

  return (
    MODEL_PRICING[normalized] ??
    MODEL_PRICING[stripKnownSnapshotSuffixes(normalized)]
  );
}

export interface TokenCostInput {
  /** Resolved model actually run. */
  model: string;
  /** Uncached prompt/input tokens consumed. */
  inputTokens: number;
  /** Completion/output tokens produced. */
  outputTokens: number;
  /**
   * Prompt-cache write tokens (`cache_creation_input_tokens`). Billed at
   * {@link CACHE_WRITE_INPUT_MULTIPLIER}x the input rate. Defaults to 0.
   */
  cacheCreationTokens?: number;
  /**
   * Prompt-cache read tokens (`cache_read_input_tokens`). Billed at the
   * model's cached-input rate (else {@link CACHE_READ_INPUT_MULTIPLIER}x the
   * input rate). Defaults to 0.
   */
  cacheReadTokens?: number;
  /**
   * The counts are **one provider request**, so a model's long-context tier
   * applies when its prompt (input + cache read + cache write) exceeds the
   * threshold. Leave unset for aggregates (a session or task total), which
   * cannot be split back into requests and are billed at the standard rates.
   */
  requestScoped?: boolean;
  /**
   * The OpenAI service tier the usage ran on. Default `standard`. `fast` is
   * priced only for {@link OPENAI_FAST_TIER_MODELS}; any other model yields no
   * cost rather than a Standard-rate one.
   */
  serviceTier?: OpenAiServiceTier;
}

/** A finite, non-negative number, or 0 when the value is absent/invalid-as-zero. */
function nonNegativeOrNull(value: number | undefined): number | null {
  if (value === undefined) {
    return 0;
  }
  return Number.isFinite(value) && value >= 0 ? value : null;
}

/** The per-token rates that apply to one priced usage. */
export interface AppliedRates {
  input: number;
  output: number;
  /** `undefined`: no rate, so non-zero tokens of this kind are unpriceable. */
  cacheRead: number | undefined;
  cacheWrite: number | undefined;
}

function cacheRate(
  explicit: number | null | undefined,
  inputRate: number,
  multiplier: number,
  legacyEligible: boolean,
): number | undefined {
  if (explicit === null) return undefined;
  if (explicit !== undefined) return explicit;
  return legacyEligible ? inputRate * multiplier : undefined;
}

export function appliedRates(
  model: string,
  price: ModelPrice,
  promptTokens: number,
  requestScoped: boolean,
): AppliedRates {
  // Anthropic, and OpenAI rows without an explicit cache rate, keep the
  // legacy multipliers; any other provider has no cache pricing here.
  const legacyEligible = isAnthropicModel(model) || isOpenAIModel(model);
  const long =
    requestScoped &&
    price.longContext &&
    promptTokens > price.longContext.thresholdInputTokens
      ? price.longContext
      : undefined;
  if (long) {
    return {
      input: long.inputPerMTokUsd,
      output: long.outputPerMTokUsd,
      cacheRead: cacheRate(
        long.cachedInputPerMTokUsd,
        long.inputPerMTokUsd,
        CACHE_READ_INPUT_MULTIPLIER,
        false,
      ),
      // OpenAI long-context cache writes share the TTL ambiguity, so those
      // rows set no rate and stay unpriced.
      cacheWrite: long.cacheWritePerMTokUsd ?? undefined,
    };
  }
  return {
    input: price.inputPerMTokUsd,
    output: price.outputPerMTokUsd,
    cacheRead: cacheRate(
      price.cachedInputPerMTokUsd,
      price.inputPerMTokUsd,
      CACHE_READ_INPUT_MULTIPLIER,
      legacyEligible,
    ),
    cacheWrite: cacheRate(
      price.cacheWritePerMTokUsd,
      price.inputPerMTokUsd,
      CACHE_WRITE_INPUT_MULTIPLIER,
      legacyEligible,
    ),
  };
}

/**
 * Compute `actual_cost_usd` from token counts and the resolved model. Cache
 * reads and writes are billed at the model's own rates when the table has them
 * (OpenAI), else at the {@link CACHE_WRITE_INPUT_MULTIPLIER} /
 * {@link CACHE_READ_INPUT_MULTIPLIER} multipliers (Anthropic, and OpenAI rows
 * the current page no longer lists). A `requestScoped` usage whose prompt
 * exceeds the model's long-context threshold uses the long-context rates.
 * Returns `undefined` — never a fabricated value — when the model is unknown,
 * when any supplied token count is not a finite, non-negative number, or when
 * non-zero cache tokens are supplied with no rate for them (Gemini, OpenAI
 * models without a cached rate, TTL-dependent cache writes). Adapters should
 * pass a measured charge for those.
 */
export function computeActualCostUsd(
  input: TokenCostInput,
): number | undefined {
  const price = resolveModelPrice(input.model);
  if (!price) {
    return undefined;
  }
  const inputTokens = nonNegativeOrNull(input.inputTokens);
  const outputTokens = nonNegativeOrNull(input.outputTokens);
  const cacheCreationTokens = nonNegativeOrNull(input.cacheCreationTokens);
  const cacheReadTokens = nonNegativeOrNull(input.cacheReadTokens);
  if (
    inputTokens === null ||
    outputTokens === null ||
    cacheCreationTokens === null ||
    cacheReadTokens === null
  ) {
    return undefined;
  }

  const tierMultiplier = serviceTierMultiplier(input.model, input.serviceTier);
  if (tierMultiplier === undefined) {
    return undefined;
  }
  const standard = appliedRates(
    input.model,
    price,
    inputTokens + cacheReadTokens + cacheCreationTokens,
    input.requestScoped === true,
  );
  const scale = (rate: number | undefined): number | undefined =>
    rate === undefined ? undefined : rate * tierMultiplier;
  const rates: AppliedRates = {
    input: standard.input * tierMultiplier,
    output: standard.output * tierMultiplier,
    cacheRead: scale(standard.cacheRead),
    cacheWrite: scale(standard.cacheWrite),
  };
  if (
    (cacheReadTokens > 0 && rates.cacheRead === undefined) ||
    (cacheCreationTokens > 0 && rates.cacheWrite === undefined)
  ) {
    return undefined;
  }

  const cost =
    (inputTokens / 1_000_000) * rates.input +
    (cacheCreationTokens / 1_000_000) * (rates.cacheWrite ?? 0) +
    (cacheReadTokens / 1_000_000) * (rates.cacheRead ?? 0) +
    (outputTokens / 1_000_000) * rates.output;
  // Round to 6 decimal places (micro-dollar) to avoid floating-point noise.
  return Math.round(cost * 1_000_000) / 1_000_000;
}

/** The rate multiple for a service tier, or `undefined` when the tier is not priced for the model. */
function serviceTierMultiplier(
  model: string,
  tier: OpenAiServiceTier | undefined,
): number | undefined {
  if (tier === undefined || tier === 'standard') {
    return 1;
  }
  if (tier !== 'fast') {
    return undefined;
  }
  const normalized = normalizeModelId(model);
  return OPENAI_FAST_TIER_MODELS.includes(normalized) ||
    OPENAI_FAST_TIER_MODELS.includes(stripKnownSnapshotSuffixes(normalized))
    ? OPENAI_FAST_TIER_MULTIPLIER
    : undefined;
}

function isAnthropicModel(model: string): boolean {
  const normalized = normalizeModelId(model);
  if (ANTHROPIC_MODEL_PRICING[normalized]) {
    return true;
  }
  return Boolean(
    ANTHROPIC_MODEL_PRICING[stripKnownSnapshotSuffixes(normalized)],
  );
}

function isOpenAIModel(model: string): boolean {
  const normalized = normalizeModelId(model);
  if (OPENAI_MODEL_PRICING[normalized]) {
    return true;
  }
  return Boolean(OPENAI_MODEL_PRICING[stripKnownSnapshotSuffixes(normalized)]);
}
