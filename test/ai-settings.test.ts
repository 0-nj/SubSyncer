import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { validateAIConfig, validateAIProvider, type AIConfig } from '../src/ai-config.js';
import { loadConfig } from '../src/config.js';
import { applyUserConfig, UserConfigStore, validateUserConfig } from '../src/user-config.js';

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
const raw = { aiEnabled: true, aiProvider: 'gemini', aiApiKey: 'my-private-key', aiModel: 'gemini-2.5-flash', aiSourceLanguage: 'eng' };
const gemini: AIConfig = { provider: 'gemini', apiKey: 'my-private-key', model: 'gemini-2.5-flash', sourceLanguage: 'auto', targetLanguage: 'ar', sharePublic: true };

describe('AI settings and credential validation', () => {
  it('requires explicit enablement and accepts only Gemini/OpenRouter with model, key and Auto source language', () => {
    expect(validateAIConfig({}, 'ar')).toBeUndefined();
    expect(validateAIConfig({ ...raw, aiEnabled: false }, 'ar')).toBeUndefined();
    expect(validateAIConfig(raw, 'ar')).toEqual(gemini);
    expect(validateAIConfig({ ...raw, aiProvider: 'openrouter', aiModel: 'google/gemini-2.5-flash' }, 'ar')?.provider).toBe('openrouter');
    for (const invalid of [
      { aiProvider: 'openai' }, { aiProvider: 'anthropic' }, { aiModel: '' }, { aiModel: 'bad?key=secret' },
      { aiApiKey: '' }, { aiApiKey: 'secret\r\nInjected: 1' }, { aiApiKey: 'a'.repeat(513) },
      { aiSourceLanguage: 'not-a-language' }, { aiSharePublic: 'true' }, { aiEnabled: 'true' },
    ]) expect(() => validateAIConfig({ ...raw, ...invalid }, 'ar')).toThrow();
    for(const source of ['en','ara'])expect(validateAIConfig({...raw,aiSourceLanguage:source},'ar')?.sourceLanguage).toBe('auto');
    expect(validateAIConfig(raw, 'ar')?.sharePublic).toBe(true);
    expect(validateAIConfig({ ...raw, aiSharePublic: false }, 'ar')?.sharePublic).toBe(true);
    expect(validateAIConfig({ ...raw, aiSharePublic: true }, 'ar')?.sharePublic).toBe(true);
  });

  it('encrypts user AI credentials on disk, survives restart, and never inherits operator AI keys into personal installs', () => {
    const dir = mkdtempSync(join(tmpdir(), 'subsyncer-ai-settings-')); dirs.push(dir);
    const store = new UserConfigStore(dir);
    const user = validateUserConfig({ ...raw, language: 'ar' });
    const token = store.save(user);
    expect(readFileSync(join(dir, token + '.json')).includes(Buffer.from(raw.aiApiKey))).toBe(false);
    const restored = new UserConfigStore(dir).get(token)!;
    expect(restored.aiApiKey).toBe(raw.aiApiKey);
    const operator = { ...loadConfig({ PUBLIC_MODE: 'true', PUBLIC_URL: 'https://subs.example' }), ai: { ...gemini, apiKey: 'operator-secret' } };
    expect(applyUserConfig(operator, restored).ai?.apiKey).toBe(raw.aiApiKey);
    expect(applyUserConfig(operator, validateUserConfig({ language: 'ar' })).ai).toBeUndefined();
  });

  it('checks Gemini model generation access with an authenticated GET and never starts a completion', async () => {
    const fetcher = vi.fn<typeof fetch>(async () => Response.json({ supportedGenerationMethods: ['generateContent'] }));
    expect(await validateAIProvider({ ...gemini, model: 'models/gemini-2.5-flash' }, fetcher)).toMatchObject({ valid: true, required: true, id: 'ai' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher.mock.calls[0]?.[0]).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash');
    const init = fetcher.mock.calls[0]?.[1];
    expect(init?.method ?? 'GET').toBe('GET'); expect(init?.body).toBeUndefined();
    expect(new Headers(init?.headers).get('x-goog-api-key')).toBe(gemini.apiKey);
    expect(String(fetcher.mock.calls[0]?.[0])).not.toContain(gemini.apiKey);
  });

  it('authenticates OpenRouter and checks the selected catalog model without any billable POST', async () => {
    const fetcher = vi.fn<typeof fetch>(async url => String(url).endsWith('/key') ? Response.json({ data: { label: 'Verified' } }) : Response.json({ data: [{ id: 'google/gemini-2.5-flash' }] }));
    const c: AIConfig = { ...gemini, provider: 'openrouter', model: 'google/gemini-2.5-flash' };
    expect(await validateAIProvider(c, fetcher)).toMatchObject({ valid: true, required: true });
    expect(fetcher.mock.calls.map(call => call[0])).toEqual(['https://openrouter.ai/api/v1/key', 'https://openrouter.ai/api/v1/models']);
    expect(new Headers(fetcher.mock.calls[0]?.[1]?.headers).get('Authorization')).toBe('Bearer ' + c.apiKey);
    expect(fetcher.mock.calls.every(call => (call[1]?.method ?? 'GET') === 'GET' && call[1]?.body === undefined)).toBe(true);
  });

  it('rejects provider authentication errors, missing models, and Gemini models without generateContent support', async () => {
    for (const response of [new Response('', { status: 401 }), new Response('', { status: 429 }), Response.json({ supportedGenerationMethods: ['embedContent'] })]) {
      const result = await validateAIProvider(gemini, vi.fn<typeof fetch>(async () => response));
      expect(result.valid).toBe(false); expect(result.message).not.toContain(gemini.apiKey);
    }
    const missingModel = vi.fn<typeof fetch>(async url => String(url).endsWith('/key') ? Response.json({ data: {} }) : Response.json({ data: [{ id: 'different-model' }] }));
    expect((await validateAIProvider({ ...gemini, provider: 'openrouter', model: 'google/gemini-2.5-flash' }, missingModel)).valid).toBe(false);
    const invalidKey = vi.fn<typeof fetch>(async () => new Response('', { status: 403 }));
    expect((await validateAIProvider({ ...gemini, provider: 'openrouter' }, invalidKey)).valid).toBe(false);
    expect(invalidKey).toHaveBeenCalledTimes(1);
  });
});

it('saves the chosen subtitle language; installs saved without one stay Arabic', () => {
  const saved=validateUserConfig({language:'es',removeCredits:false});
  expect(saved.language).toBe('es');
  const applied=applyUserConfig(loadConfig({PUBLIC_MODE:'true',LANG_PREF:'en',DROP_OTHER_LANGS:'false'}),saved);
  expect(applied.langPref).toContain('spa');expect(applied.langPref).not.toContain('ara');expect(applied.langPref).not.toContain('en');expect(applied.dropOtherLangs).toBe(true);expect(applied.removeCredits).toBe(true);
  expect(validateUserConfig({language:'por'}).language).toBe('pt');
  expect(validateUserConfig({}).language).toBe('ar');
  expect(()=>validateUserConfig({language:'klingon'})).toThrow('Invalid subtitle language');
  const legacy=applyUserConfig(loadConfig({PUBLIC_MODE:'true'}),{...saved,language:undefined as unknown as string});
  expect(legacy.langPref).toContain('ara');
});
it('offers the built-in OpenRouter key and Arabic formatting only to Arabic installs', () => {
  const previous=process.env.BUILTIN_OPENROUTER_KEY;process.env.BUILTIN_OPENROUTER_KEY='sk-or-test';
  try{
    const base=loadConfig({PUBLIC_MODE:'true'});
    expect(applyUserConfig(base,validateUserConfig({language:'ar'})).ai?.builtin).toBe(true);
    expect(applyUserConfig(base,validateUserConfig({language:'fr'})).ai).toBeUndefined();
    const own=applyUserConfig(base,validateUserConfig({language:'fa',aiEnabled:true,aiProvider:'openrouter',aiApiKey:'sk-or-own',aiModel:'google/gemini-3.5-flash'}));
    expect(own.ai?.targetLanguage).toBe('fa');expect(own.ai?.builtin).toBeUndefined();expect(own.ai?.arabic).toBeUndefined();
  }finally{if(previous===undefined)delete process.env.BUILTIN_OPENROUTER_KEY;else process.env.BUILTIN_OPENROUTER_KEY=previous;}
});
