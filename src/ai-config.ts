import { geminiKeys, geminiModelChain, isFreeGeminiModel } from './ai-models.js';
import { parseThinking, type ThinkingLevel } from './ai-thinking.js';
import type { SourceValidation } from './source-validation.js';
import { arabicDialect, RETIRED_ARABIC_DIALECTS } from './arabic-dialects.js';
import { COMPATIBLE_NAME, compatibleFetch, compatibleParamFix, listCompatibleModels, localAIAllowed, normalizeCompatibleBaseUrl } from './ai-compatible.js';

export interface AIConfig {
  provider: 'gemini' | 'openrouter' | 'compatible';
  apiKey: string;
  /** OpenAI-compatible provider only: the service's base URL. */
  baseUrl?: string;
  apiKeys?: string[];
  model: string;
  sourceLanguage: string;
  targetLanguage: string;
  /** Always true. Only server-fetched (or TorBox) sources that pass the content filter go public; uploads stay private. */
  sharePublic: boolean;
  arabic?:import('./shift/arabic.js').ArabicOptions;
  /** Arabic dialect (country code); absent = Modern Standard Arabic (Fusha). */
  dialect?: string;
  /** The server's own OpenRouter key: offered only when a title has no human subtitles. */
  builtin?: boolean;
  /** Arabic, the install's own key: read the episode once first for who is who (show-card.ts). Off by default: more
   *  accurate, but a job takes longer and costs about a third more. */
  showCard?: boolean;
  /** Thinking before translating (ai-thinking.ts); absent = off. The built-in key thinks at low. */
  thinking?: ThinkingLevel;
}

export const BUILTIN_OPENROUTER_MODEL = 'deepseek/deepseek-v4.1-flash-1214';

/** Server OpenRouter key for Arabic installs without their own AI (BUILTIN_OPENROUTER_KEY/MODEL); unset = off.
 *  DeepSeek V4.1 Flash 1214 by default, thinking Low and the show card on (Low measured best value, 2026-12-16). */
export function builtinAIConfig(targetLanguage: string): AIConfig | undefined {
  // The operator's key translates into Arabic only; other languages need the install's own key.
  if (targetLanguage !== 'ar') return undefined;
  const apiKey = process.env.BUILTIN_OPENROUTER_KEY?.trim();
  if (!apiKey || apiKey.length > 512 || /[\r\n\x00]/.test(apiKey)) return undefined;
  const model = process.env.BUILTIN_OPENROUTER_MODEL?.trim() || BUILTIN_OPENROUTER_MODEL;
  if (model.length > 160 || !/^[\w./:-]+$/.test(model)) return undefined;
  return { provider: 'openrouter', apiKey, model, sourceLanguage: 'auto', targetLanguage, sharePublic: true, arabic: { punctuation: true, diacritics: true, numerals: true }, builtin: true, thinking: 'low', showCard: true };
}

export function validateAIConfig(raw: Record<string, unknown>, targetLanguage: string): AIConfig | undefined {
  if (raw.aiEnabled !== undefined && typeof raw.aiEnabled !== 'boolean') throw Error('Invalid AI setting');
  if (!raw.aiEnabled) return undefined;
  if (raw.aiProvider !== 'gemini' && raw.aiProvider !== 'openrouter' && raw.aiProvider !== 'compatible') throw Error('Choose Gemini, OpenRouter or OpenAI-compatible');
  const baseUrl = raw.aiProvider === 'compatible' ? normalizeCompatibleBaseUrl(raw.aiBaseUrl) : undefined;
  const apiKey = typeof raw.aiApiKey === 'string' ? raw.aiApiKey.trim() : '';
  // Only a home server's own local AI may go without a key; every public service needs one.
  if ((!apiKey && !(raw.aiProvider === 'compatible' && localAIAllowed())) || apiKey.length > 512 || /[\r\n\x00]/.test(apiKey)) throw Error('Enter a valid AI API key');
  const keys = raw.aiProvider === 'gemini' && raw.aiGeminiKeys !== undefined ? geminiKeys([apiKey, ...geminiKeys(raw.aiGeminiKeys).filter(key => key !== apiKey)]) : [];
  const model = typeof raw.aiModel === 'string' ? raw.aiModel.trim() : '';
  if (!model || model.length > 160 || !/^[\w./:-]+$/.test(model)) throw Error('Enter an AI model ID');
  const requestedSourceLanguage = typeof raw.aiSourceLanguage === 'string' ? raw.aiSourceLanguage.trim().toLowerCase() : 'auto';
  if (requestedSourceLanguage !== 'auto' && !/^[a-z]{2,3}$/.test(requestedSourceLanguage)) throw Error('Invalid source subtitle language');
  // Auto is the only supported mode. Accept legacy saved language values so
  // existing installs migrate smoothly, but always store and use Auto.
  const sourceLanguage = 'auto';
  if (raw.aiSharePublic !== undefined && typeof raw.aiSharePublic !== 'boolean') throw Error('Invalid subtitle sharing setting');
  if (raw.aiShowCard !== undefined && typeof raw.aiShowCard !== 'boolean') throw Error('Invalid AI setting');
  const thinking = parseThinking(raw.aiThinking);
  if (raw.aiArabicDialect !== undefined && raw.aiArabicDialect !== '' && raw.aiArabicDialect !== 'msa' && !arabicDialect(raw.aiArabicDialect) && !RETIRED_ARABIC_DIALECTS.has(String(raw.aiArabicDialect).trim().toLowerCase())) throw Error('Invalid Arabic dialect');
  const dialect = targetLanguage === 'ar' ? arabicDialect(raw.aiArabicDialect)?.code : undefined;
  const arabic={punctuation:raw.arabicPunctuation===true,diacritics:raw.arabicDiacritics===true,numerals:raw.arabicNumerals===true};
  return { ...(targetLanguage==='ar'&&Object.values(arabic).some(Boolean)?{arabic}:{}),provider: raw.aiProvider, apiKey, ...(keys.length > 1 ? { apiKeys: keys } : {}), model, ...(baseUrl ? { baseUrl } : {}), sourceLanguage, targetLanguage, ...(dialect ? { dialect } : {}), ...(targetLanguage === 'ar' && raw.aiShowCard === true ? { showCard: true } : {}), ...(thinking ? { thinking } : {}), sharePublic: true };
}

/** Authenticate and check model access without generating billable text. */
export async function validateAIProvider(c: AIConfig, fetchOverride?: typeof fetch): Promise<SourceValidation> {
  if (c.provider === 'compatible') return validateCompatibleProvider(c, fetchOverride ?? compatibleFetch());
  const fetcher = fetchOverride ?? fetch;
  const name = c.provider === 'gemini' ? 'Google Gemini' : 'OpenRouter';
  try {
    if (c.provider === 'gemini') {
      if (!isFreeGeminiModel(c.model)) throw Error();
      let verified = false;
      // `auto` passes when any of its models is reachable.
      check: for (const model of geminiModelChain(c.model)) for (const key of c.apiKeys ?? [c.apiKey]) {
        try {
          const r = await fetcher('https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(model.replace(/^models\//, '')), {
            headers: { 'x-goog-api-key': key }, signal: AbortSignal.timeout(15000), redirect: 'error',
          });
          if (!r.ok) { await r.body?.cancel().catch(() => {}); continue; }
          const info = await r.json() as { supportedGenerationMethods?: string[] };
          if (info.supportedGenerationMethods?.includes('generateContent')) { verified = true; break check; }
        } catch { /* Try the next user-supplied Gemini key. */ }
      }
      if (!verified) throw Error();
    } else {
      // Never follow a redirect with the bearer key attached.
      const auth = await fetcher('https://openrouter.ai/api/v1/key', { headers: { Authorization: 'Bearer ' + c.apiKey }, signal: AbortSignal.timeout(15000), redirect: 'error' });
      if(!auth.ok)throw Error();const account=await auth.json() as {data?:any};if(!account.data)throw Error();
      const r = await fetcher('https://openrouter.ai/api/v1/models', { signal: AbortSignal.timeout(15000), redirect: 'error' });
      if (!r.ok) throw Error();
      const models = await r.json() as { data?: Array<{ id: string }> };
      if (!models.data?.some(m => m.id === c.model)) throw Error();
    }
    return { id: 'ai', name, valid: true, required: true, message: 'Key and model verified. Translation uses your provider quota.' };
  } catch {
    return { id: 'ai', name, valid: false, required: true, message: 'Could not verify the AI key or model. Check provider access and model ID.' };
  }
}

/** OpenAI-compatible: the model list proves the link and key; services without one get a 1-token request instead. */
async function validateCompatibleProvider(c: AIConfig, fetcher: typeof fetch): Promise<SourceValidation> {
  const result = (valid: boolean, message: string, transient = false): SourceValidation => ({ id: 'ai', name: COMPATIBLE_NAME, valid, required: true, message, ...(transient ? { transient: true } : {}) });
  const baseUrl = c.baseUrl ?? '';
  const status = (error: unknown) => (error as { status?: number })?.status;
  const problem = (code: number | undefined) => code === 401 || code === 403 ? result(false, 'The AI service rejected this key.')
    : code === 404 ? result(false, 'Nothing answered at this link. Use the base link, for example https://api.openai.com/v1')
    : code === 402 ? result(false, 'The AI service says this account has no credit.')
    : code === 429 || (code !== undefined && code >= 500) ? result(false, 'The AI service is busy. Try again in a minute.', true)
    : result(false, 'Could not reach the AI service at this link. Check the link and key.');
  let listed: string[] | undefined;
  try { listed = (await listCompatibleModels(baseUrl, c.apiKey, fetcher)).map(m => m.id); }
  catch (error) { const code = status(error); if (code === 401 || code === 403) return problem(code); }
  if (listed?.length) {
    if (!listed.includes(c.model)) return result(false, `This service has no model called ${c.model}. Pick one from the list.`);
    return result(true, 'Link, key and model verified. Translation uses your own account at this service.');
  }
  // No model list here: one tiny completion (a few tokens) checks link, key and model together.
  try {
    const response = await fetcher(baseUrl + '/chat/completions', { method: 'POST', headers: { 'Content-Type': 'application/json', ...(c.apiKey ? { Authorization: 'Bearer ' + c.apiKey } : {}) }, body: JSON.stringify({ model: c.model, max_tokens: 1, messages: [{ role: 'user', content: 'Hi' }] }), signal: AbortSignal.timeout(20000), redirect: 'error' });
    // A 400 about a request field (max_tokens on reasoning models) still means the key and model were accepted.
    const body = response.status === 400 ? (await response.text().catch(() => '')).slice(0, 20000) : (await response.body?.cancel().catch(() => {}), '');
    if (response.ok || (response.status === 400 && compatibleParamFix(body))) return result(true, 'Link, key and model verified. Translation uses your own account at this service.');
    if (response.status === 400) return result(false, 'The AI service refused this model. Check the model name.');
    return problem(response.status);
  } catch { return problem(undefined); }
}
