import type { ThinkingLevel } from './ai-thinking.js';
import { THINKING_LEVELS } from './ai-thinking.js';
/** Public OpenRouter catalog; no API keys or completion requests are needed. */
export interface OpenRouterModel { id: string; name: string; free: boolean;
  /** Thinking levels the model takes; absent = it cannot think. `always`: thinking cannot be switched off, only kept low. */
  thinking?: { levels: ThinkingLevel[]; always?: boolean }; }
/** A model that thinks without naming its levels takes OpenRouter's usual three (turned into a token budget there). */
function catalogThinking(reasoning: any): OpenRouterModel['thinking'] {
  if (!reasoning || typeof reasoning !== 'object') return undefined;
  const named = Array.isArray(reasoning.supported_efforts) ? THINKING_LEVELS.filter(level => reasoning.supported_efforts.includes(level)) : [];
  return { levels: named.length ? named : ['low', 'medium', 'high'], ...(reasoning.mandatory === true ? { always: true } : {}) };
}
/** Built for another job (code, security, law, search, moderation): they answer, but are no translators. */
const OTHER_JOB = /^(?:morph|relace)\/|[/-](?:codex|coder?|codestral|cyber|legal|guard|safeguard|search|router)(?=$|[-:])/;
/** Instructions, a batch of lines and its answer do not fit in less. */
const MIN_CONTEXT_TOKENS = 16_000;
/** Every model that can translate here, from every provider, newest first. */
export function parseOpenRouterModels(raw: unknown): OpenRouterModel[] {
  const data = (raw as { data?: unknown })?.data;
  if (!Array.isArray(data)) throw Error('Invalid model catalog');
  const models = new Map<string, OpenRouterModel>(), created = new Map<string, number>();
  for (const m of data) {
    if (!m || typeof m.id !== 'string' || m.id.length > 160 || !/^[\w./:-]+$/.test(m.id) || typeof m.name !== 'string') continue;
    if (!Array.isArray(m.architecture?.input_modalities) || !m.architecture.input_modalities.includes('text') || !Array.isArray(m.architecture?.output_modalities) || !m.architecture.output_modalities.includes('text')) continue;
    // Image, music and speech models also list text.
    if (m.architecture.output_modalities.some((kind: unknown) => kind !== 'text') || OTHER_JOB.test(m.id)) continue;
    // ":batch" entries are served by the batch endpoint only and refuse a normal request.
    if (Array.isArray(m.endpoints) && !m.endpoints.includes('/api/v1/chat/completions')) continue;
    if (typeof m.context_length === 'number' && m.context_length < MIN_CONTEXT_TOKENS) continue;
    // Translation requests require JSON mode for strict cue validation.
    if (!Array.isArray(m.supported_parameters) || !m.supported_parameters.includes('response_format')) continue;
    const thinking = catalogThinking(m.reasoning);
    created.set(m.id, typeof m.created === 'number' ? m.created : 0);
    models.set(m.id, { id: m.id, name: m.name.slice(0, 200), free: m.pricing?.prompt === '0' && m.pricing?.completion === '0' && (!m.pricing?.request || m.pricing.request === '0'), ...(thinking ? { thinking } : {}) });
  }
  if (!models.size) throw Error('No compatible models available');
  return [...models.values()].sort((a, b) => created.get(b.id)! - created.get(a.id)! || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

export function createOpenRouterCatalog(fetcher: typeof fetch = fetch, now = Date.now) {
  let cached: { at: number; models: OpenRouterModel[] } | undefined;
  let pending: Promise<OpenRouterModel[]> | undefined;
  return async (): Promise<OpenRouterModel[]> => {
    if (cached && now() - cached.at < 15 * 60 * 1000) return cached.models;
    if (pending) return pending;
    pending = (async () => {
      const response = await fetcher('https://openrouter.ai/api/v1/models', { signal: AbortSignal.timeout(15000) });
      if (!response.ok) throw Error('Model catalog unavailable');
      const reader = response.body?.getReader();
      if (!reader) throw Error('Empty model catalog');
      const chunks: Uint8Array[] = []; let size = 0;
      try {
        for (;;) {
          const { done, value } = await reader.read(); if (done) break;
          size += value.byteLength; if (size > 8 * 1024 * 1024) throw Error('Model catalog too large');
          chunks.push(value);
        }
      } finally { await reader.cancel().catch(() => {}); }
      const models = parseOpenRouterModels(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      cached = { at: now(), models }; return models;
    })();
    try { return await pending; } finally { pending = undefined; }
  };
}

/**
 * `auto`: Gemini 3.8 Flash, then Gemini Helium (2026-12-18, free tier, own quota) once 3.8 Flash's free daily quota is
 * used up (or it stays busy), then 3.5 Flash-Lite, then the older 3.1 Flash-Lite as a last resort with its own free quota: on 2026-11-23..25 both newer models answered
 * busy (503) for three days and failed about 220 Auto translations. Google shuts 3.1 Flash-Lite down on 2027-05-07.
 */
export const GEMINI_AUTO_CHAIN = ['gemini-3.8-flash', 'gemini-helium', 'gemini-3.5-flash-lite', 'gemini-3.1-flash-lite'];
/** Auto models Google answered as unknown or not allowed: skipped by Auto for a day (until the next restart at most). */
const goneUntil = new Map<string, number>();
export function markGeminiModelGone(model: string, now = Date.now()): void { if (GEMINI_AUTO_CHAIN.includes(model) && model !== GEMINI_AUTO_CHAIN[0]) goneUntil.set(model, now + 86_400_000); }
export const geminiModelChain = (model: string, now = Date.now()): string[] => model === 'auto' ? GEMINI_AUTO_CHAIN.filter(m => (goneUntil.get(m) ?? 0) <= now) : [model];
/** Gemini models offered in setup, every mode (free tier, Google's pricing page 2026-12-24). */
export const GEMINI_FREE_MODELS: OpenRouterModel[] = [
  ['auto', 'Auto (recommended)'],
  ['gemini-3.8-flash', 'Gemini 3.8 Flash'],
  ['gemini-helium', 'Gemini Helium'],
  ['gemini-3.5-flash-lite', 'Gemini 3.5 Flash-Lite'],
].map(([id, name]) => ({ id: id!, name: name!, free: true }));
/** No longer offered, but saved installs that use them keep working. */
const GEMINI_LEGACY_MODELS = ['gemini-3.6-flash', 'gemini-3.1-flash-lite', 'gemini-2.5-flash', 'gemini-2.5-flash-lite'];
export const GEMINI_ALLOWED_MODELS = [...GEMINI_FREE_MODELS.map(m => m.id), ...GEMINI_LEGACY_MODELS];

/** OpenRouter translation candidates, everyday to premium; checked against the live catalog before showing.
 *  Reviewed 2026-12-24. Claude Haiku 5.5 is left out on purpose (57/100 in the 2026-12-08 Arabic comparison). */
export const OPENROUTER_RECOMMENDED_IDS = [
  'google/gemini-3.8-flash',
  'google/gemini-helium',
  'google/gemini-3.5-flash-lite',
  'openai/gpt-6-luna',
  'deepseek/deepseek-v4.1-flash-1214',
  'qwen/qwen3.8-flash',
  'anthropic/claude-sonnet-5.6',
  'openai/gpt-6.2-sol',
] as const;
export function recommendedOpenRouterModels(models: OpenRouterModel[]): OpenRouterModel[] {
  return OPENROUTER_RECOMMENDED_IDS.flatMap(id => { const model = models.find(model => model.id === id); return model ? [model] : []; });
}

export const isFreeGeminiModel = (id: string): boolean => GEMINI_ALLOWED_MODELS.includes(id.replace(/^models\//, ''));

/** Bounded, ordered user-supplied keys; never sent in URLs or persisted in browser drafts. */
export function geminiKeys(value: unknown): string[] {
  if (!Array.isArray(value) || value.length > 5) throw Error('Use at most 5 Gemini API keys');
  const keys = value.map(key => {
    if (typeof key !== 'string' || !key.trim() || key.length > 512 || /[\r\n\x00]/.test(key)) throw Error('Enter valid Gemini API keys');
    return key.trim();
  });
  return [...new Set(keys)];
}
