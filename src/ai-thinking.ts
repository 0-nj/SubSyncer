/** How much the model thinks before it translates: the install's choice in the AI section; unset = off. */
export const THINKING_LEVELS = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const;
export type ThinkingLevel = typeof THINKING_LEVELS[number];
/** Saved or submitted value: undefined (or '' / 'off') is off; anything unknown is refused. */
export function parseThinking(value: unknown): ThinkingLevel | undefined {
  if (value === undefined || value === '' || value === 'off') return undefined;
  if (!THINKING_LEVELS.includes(value as ThinkingLevel)) throw Error('Invalid AI thinking setting');
  return value as ThinkingLevel;
}
/** Hidden thinking is billed and counted as output: room for it on top of what the dialogue needs. */
const HEADROOM_TOKENS: Record<ThinkingLevel, number> = { minimal: 2048, low: 8192, medium: 16384, high: 32768, xhigh: 49152, max: 49152 };
export const thinkingHeadroom = (level: ThinkingLevel | undefined): number => level ? HEADROOM_TOKENS[level] : 0;
const EXTRA_MS: Record<ThinkingLevel, number> = { minimal: 30_000, low: 60_000, medium: 120_000, high: 180_000, xhigh: 220_000, max: 220_000 };
/** Below Node's own five-minute wait for an answer's headers, so a slow model counts as a timeout and not as a lost connection. */
export const thinkingTimeoutMs = (base: number, level: ThinkingLevel | undefined): number => level ? Math.min(290_000, base + EXTRA_MS[level]) : base;
/** The level to try after a model refused this one; undefined = translate without thinking. */
export const lowerThinking = (level: ThinkingLevel): ThinkingLevel | undefined => level === 'max' || level === 'xhigh' ? 'high' : level === 'minimal' ? 'low' : undefined;

/** Gemini's field for a chosen level: 2.5 takes a token budget, 3+ a level that ends at "high". */
export function geminiThinkingFor(model: string, level: ThinkingLevel): Record<string, unknown> | undefined {
  const id = model.replace(/^models\//, '').toLowerCase();
  if (/^gemini-2\.5-/.test(id)) return { thinkingBudget: { minimal: 512, low: 2048, medium: 8192, high: 24576, xhigh: 24576, max: 24576 }[level] };
  const major = /^gemini-(\d+)(?:\.\d+)?-/.exec(id);
  if (major && Number(major[1]) >= 3) return { thinkingLevel: level === 'xhigh' || level === 'max' ? 'high' : level };
  return undefined;
}
/**
 * The thinking fields for an OpenAI-compatible service. Most take OpenAI's reasoning_effort; OpenRouter and DeepSeek have
 * their own switch, which also turns thinking off. Other services get nothing when it is off: their own default applies.
 */
export function compatibleThinking(baseUrl: string | undefined, level: ThinkingLevel | undefined): Record<string, unknown> {
  let host = ''; try { host = new URL(baseUrl ?? '').hostname.toLowerCase(); } catch {}
  if (/(^|\.)openrouter\.ai$/.test(host)) return { reasoning: level ? { effort: level, exclude: true } : { enabled: false } };
  if (/(^|\.)deepseek\.com$/.test(host)) return { thinking: { type: level ? 'enabled' : 'disabled' }, ...(level ? { reasoning_effort: level } : {}) };
  return level ? { reasoning_effort: level } : {};
}
