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
 * Hidden thinking is billed and counted as output: room for it on top of what the dialogue needs, by the number of lines.
 * Measured 2026-12-16 (DeepSeek V4.1 Flash 1214): 60-115 tokens a line at low, 85-125 at high, 75-290 at max when it ends by
 * itself; now and then it never ends, which this limit stops while there is still time to ask again (provider.ts).
 */
const ROOM_TOKENS: Record<ThinkingLevel, [base: number, line: number]> = { minimal: [4000, 60], low: [6000, 150], medium: [6000, 175], high: [6000, 200], xhigh: [12000, 250], max: [16000, 250] };
export const thinkingHeadroom = (level: ThinkingLevel | undefined, lines: number): number => level ? Math.min(65536, ROOM_TOKENS[level][0] + ROOM_TOKENS[level][1] * lines) : 0;
/** 8 ms a token: 125 tokens a second. OpenRouter answers the headers at once and may think longer. Others stay below Node's
 *  own five-minute wait for them, so a slow model counts as a timeout and not as a lost connection. */
export const thinkingTimeoutMs = (base: number, level: ThinkingLevel | undefined, lines: number, openRouter = false): number => level ? Math.min(openRouter ? 400_000 : 290_000, base + Math.max(60_000, thinkingHeadroom(level, lines) * 8)) : base;
/** After thinking that did not end: the same lines once more at low, and only then without thinking. */
export const calmerThinking = (level: ThinkingLevel): ThinkingLevel | undefined => level === 'low' || level === 'minimal' ? undefined : 'low';
/** The level to try after a model refused this one; undefined = translate without thinking. */
export const lowerThinking = (level: ThinkingLevel): ThinkingLevel | undefined => level === 'max' || level === 'xhigh' ? 'high' : level === 'minimal' ? 'low' : undefined;

/** Gemini's field for a chosen level: 2.5 takes a token budget, 3+ a level that ends at "high" (Helium: at "xhigh"). */
export function geminiThinkingFor(model: string, level: ThinkingLevel): Record<string, unknown> | undefined {
  const id = model.replace(/^models\//, '').toLowerCase();
  if (/^gemini-2\.5-/.test(id)) return { thinkingBudget: { minimal: 512, low: 2048, medium: 8192, high: 24576, xhigh: 24576, max: 24576 }[level] };
  if (/^gemini-helium\b/.test(id)) return { thinkingLevel: level === 'max' ? 'xhigh' : level };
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
