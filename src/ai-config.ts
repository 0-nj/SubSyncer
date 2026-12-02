import { geminiKeys, geminiModelChain, isFreeGeminiModel } from './ai-models.js';
import type { SourceValidation } from './source-validation.js';
import { arabicDialect } from './arabic-dialects.js';

export interface AIConfig {
  provider: 'gemini' | 'openrouter';
  apiKey: string;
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
}

/** Server OpenRouter key for Arabic installs without their own AI (BUILTIN_OPENROUTER_KEY/MODEL); unset = off. */
export function builtinAIConfig(targetLanguage: string): AIConfig | undefined {
  // The operator's key translates into Arabic only; other languages need the install's own key.
  if (targetLanguage !== 'ar') return undefined;
  const apiKey = process.env.BUILTIN_OPENROUTER_KEY?.trim();
  if (!apiKey || apiKey.length > 512 || /[\r\n\x00]/.test(apiKey)) return undefined;
  const model = process.env.BUILTIN_OPENROUTER_MODEL?.trim() || 'google/gemini-3.5-flash-lite';
  if (model.length > 160 || !/^[\w./:-]+$/.test(model)) return undefined;
  return { provider: 'openrouter', apiKey, model, sourceLanguage: 'auto', targetLanguage, sharePublic: true, arabic: { punctuation: true, diacritics: true, numerals: true }, builtin: true };
}

export function validateAIConfig(raw: Record<string, unknown>, targetLanguage: string): AIConfig | undefined {
  if (raw.aiEnabled !== undefined && typeof raw.aiEnabled !== 'boolean') throw Error('Invalid AI setting');
  if (!raw.aiEnabled) return undefined;
  if (raw.aiProvider !== 'gemini' && raw.aiProvider !== 'openrouter') throw Error('Choose Gemini or OpenRouter');
  const apiKey = typeof raw.aiApiKey === 'string' ? raw.aiApiKey.trim() : '';
  if (!apiKey || apiKey.length > 512 || /[\r\n\x00]/.test(apiKey)) throw Error('Enter a valid AI API key');
  const keys = raw.aiProvider === 'gemini' && raw.aiGeminiKeys !== undefined ? geminiKeys([apiKey, ...geminiKeys(raw.aiGeminiKeys).filter(key => key !== apiKey)]) : [];
  const model = typeof raw.aiModel === 'string' ? raw.aiModel.trim() : '';
  if (!model || model.length > 160 || !/^[\w./:-]+$/.test(model)) throw Error('Enter an AI model ID');
  const requestedSourceLanguage = typeof raw.aiSourceLanguage === 'string' ? raw.aiSourceLanguage.trim().toLowerCase() : 'auto';
  if (requestedSourceLanguage !== 'auto' && !/^[a-z]{2,3}$/.test(requestedSourceLanguage)) throw Error('Invalid source subtitle language');
  // Auto is the only supported mode. Accept legacy saved language values so
  // existing installs migrate smoothly, but always store and use Auto.
  const sourceLanguage = 'auto';
  if (raw.aiSharePublic !== undefined && typeof raw.aiSharePublic !== 'boolean') throw Error('Invalid subtitle sharing setting');
  if (raw.aiArabicDialect !== undefined && raw.aiArabicDialect !== '' && raw.aiArabicDialect !== 'msa' && !arabicDialect(raw.aiArabicDialect)) throw Error('Invalid Arabic dialect');
  const dialect = targetLanguage === 'ar' ? arabicDialect(raw.aiArabicDialect)?.code : undefined;
  const arabic={punctuation:raw.arabicPunctuation===true,diacritics:raw.arabicDiacritics===true,numerals:raw.arabicNumerals===true};
  return { ...(targetLanguage==='ar'&&Object.values(arabic).some(Boolean)?{arabic}:{}),provider: raw.aiProvider, apiKey, ...(keys.length > 1 ? { apiKeys: keys } : {}), model, sourceLanguage, targetLanguage, ...(dialect ? { dialect } : {}), sharePublic: true };
}

/** Authenticate and check model access without generating billable text. */
export async function validateAIProvider(c: AIConfig, fetcher: typeof fetch = fetch): Promise<SourceValidation> {
  const name = c.provider === 'gemini' ? 'Google Gemini' : 'OpenRouter';
  try {
    if (c.provider === 'gemini') {
      if (!isFreeGeminiModel(c.model)) throw Error();
      let verified = false;
      // `auto` passes when either of its models is reachable.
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
