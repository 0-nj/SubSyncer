/** How much the model thinks before it translates: the install's choice in the AI section; unset = off. */
export const THINKING_LEVELS = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const;
export type ThinkingLevel = typeof THINKING_LEVELS[number];
/** Saved or submitted value: undefined (or '' / 'off') is off; anything unknown is refused. */
export function parseThinking(value: unknown): ThinkingLevel | undefined {
  if (value === undefined || value === '' || value === 'off') return undefined;
  if (!THINKING_LEVELS.includes(value as ThinkingLevel)) throw Error('Invalid AI thinking setting');
  return value as ThinkingLevel;
}
/**
 * Hidden thinking is billed and counted as output: room for it on top of what the dialogue needs. Measured 2026-12-16
 * (DeepSeek V4.1 Flash 1214, 175 lines): 10-18k tokens at low, 15-19k at high, 13-37k at max when it ends by itself; now
 * and then it never ends (300k tokens, nine minutes, no answer), which this limit stops.
 */
const HEADROOM_TOKENS: Record<ThinkingLevel, number> = { minimal: 8192, low: 32768, medium: 40960, high: 49152, xhigh: 65536, max: 65536 };
export const thinkingHeadroom = (level: ThinkingLevel | undefined): number => level ? HEADROOM_TOKENS[level] : 0;
const EXTRA_MS: Record<ThinkingLevel, number> = { minimal: 60_000, low: 150_000, medium: 200_000, high: 270_000, xhigh: 330_000, max: 330_000 };
/** OpenRouter answers the headers at once and may think longer. Others stay below Node's own five-minute wait for them, so a
 *  slow model counts as a timeout and not as a lost connection. */
export const thinkingTimeoutMs = (base: number, level: ThinkingLevel | undefined, openRouter = false): number => level ? Math.min(openRouter ? 400_000 : 290_000, base + EXTRA_MS[level]) : base;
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
