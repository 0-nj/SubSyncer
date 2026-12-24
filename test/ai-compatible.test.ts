import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { compatibleParamFix, listCompatibleModels, normalizeCompatibleBaseUrl, openAIReasoningModel } from '../src/ai-compatible.js';
import { validateAIConfig, validateAIProvider } from '../src/ai-config.js';
import { translateBatch } from '../src/ai/provider.js';
import { AITranslationService, artifactKey } from '../src/ai/service.js';
import { providerProblemSubtitle } from '../src/ai/provider-problem.js';
import { applyUserConfig, unmaskUserConfig, SECRET_MASK, validateUserConfig } from '../src/user-config.js';
import { loadConfig } from '../src/config.js';
import type { AIConfig } from '../src/ai/types.js';

const cues = [{ id: 1, start: 0, end: 1000, text: 'Hello there.' }, { id: 2, start: 1000, end: 2000, text: 'How are you?' }];
const answer = (content: string) => new Response(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content } }] }), { status: 200 });
const good = JSON.stringify({ translations: [{ id: 1, text: 'مرحبًا.' }, { id: 2, text: 'كيف حالك؟' }] });
const config = (over: Partial<AIConfig> = {}): AIConfig => ({ provider: 'compatible', baseUrl: 'https://api.example.com/v1', apiKey: 'sk-test', model: 'some-model', targetLanguage: 'ar', sourceLanguage: 'en', ...over });

describe('OpenAI-compatible link', () => {
  it('keeps the base link and drops pasted endpoints and trailing slashes', () => {
    expect(normalizeCompatibleBaseUrl(' https://api.openai.com/v1/ ')).toBe('https://api.openai.com/v1');
    expect(normalizeCompatibleBaseUrl('https://api.deepseek.com/v1/chat/completions')).toBe('https://api.deepseek.com/v1');
    expect(normalizeCompatibleBaseUrl('https://openrouter.ai/api/v1/models')).toBe('https://openrouter.ai/api/v1');
  });
  it('refuses http, logins, queries and private or local hosts', () => {
    for (const bad of ['http://api.openai.com/v1', 'https://user:pw@api.example.com/v1', 'https://api.example.com/v1?x=1', 'https://localhost:11434/v1', 'https://127.0.0.1/v1', 'https://10.0.0.5/v1', 'https://192.168.1.2/v1', 'https://ollama/v1', 'https://169.254.169.254/v1', 'ftp://x.example/v1', ''])
      expect(() => normalizeCompatibleBaseUrl(bad), bad).toThrow();
  });
  it('is required and saved with the AI settings', () => {
    expect(() => validateAIConfig({ aiEnabled: true, aiProvider: 'compatible', aiApiKey: 'k', aiModel: 'm' }, 'ar')).toThrow(/link/);
    const ai = validateAIConfig({ aiEnabled: true, aiProvider: 'compatible', aiApiKey: 'k', aiModel: 'gpt-4.1-mini', aiBaseUrl: 'https://api.openai.com/v1/' }, 'ar');
    expect(ai).toMatchObject({ provider: 'compatible', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4.1-mini' });
    const saved = validateUserConfig({ language: 'ar', resultLocale: 'ar', upstreams: [], aiEnabled: true, aiProvider: 'compatible', aiApiKey: 'k', aiModel: 'gpt-4.1-mini', aiBaseUrl: 'https://api.openai.com/v1' } as any);
    expect(saved).toMatchObject({ aiProvider: 'compatible', aiBaseUrl: 'https://api.openai.com/v1', aiCompatibleKey: 'k' });
  });
  it('never fills a saved key placeholder with another provider\'s key', () => {
    const stored = { aiProvider: 'gemini', aiApiKey: 'google-key', aiGeminiKeys: ['google-key'] } as any;
    expect(() => unmaskUserConfig({ aiProvider: 'compatible', aiApiKey: SECRET_MASK, aiBaseUrl: 'https://evil.example/v1' }, stored)).toThrow(/saved credential/);
    expect(unmaskUserConfig({ aiProvider: 'compatible', aiApiKey: SECRET_MASK }, { ...stored, aiCompatibleKey: 'mine' }).aiApiKey).toBe('mine');
  });
});

describe('OpenAI-compatible requests', () => {
  it('posts chat/completions to the link with a bearer key and JSON mode', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => answer(good));
    expect(await translateBatch(cues, config(), { fetch, retries: 0 })).toEqual(['مرحبًا.', 'كيف حالك؟']);
    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toBe('https://api.example.com/v1/chat/completions');
    expect((init!.headers as Record<string, string>).Authorization).toBe('Bearer sk-test');
    expect(init!.redirect).toBe('error');
    const body = JSON.parse(String(init!.body));
    expect(body).toMatchObject({ model: 'some-model', temperature: 0.1, response_format: { type: 'json_object' } });
    expect(body.max_tokens).toBeGreaterThan(0);
    expect(body.reasoning).toBeUndefined();
  });
  it('asks again without a field the service refused, once per field', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: { message: "Invalid parameter: 'response_format' of type 'json_object' is not supported with this model." } }), { status: 400 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: { message: "Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead." } }), { status: 400 }))
      .mockResolvedValueOnce(answer('```json\n' + good + '\n```'));
    expect(await translateBatch(cues, config(), { fetch, retries: 0 })).toHaveLength(2);
    const last = JSON.parse(String(fetch.mock.calls[2]![1]!.body));
    expect(last.response_format).toBeUndefined();
    expect(last.max_tokens).toBeUndefined();
    expect(last.max_completion_tokens).toBeGreaterThan(0);
  });
  it('starts OpenAI reasoning models without temperature and max_tokens', async () => {
    expect(openAIReasoningModel('https://api.openai.com/v1', 'gpt-5-mini')).toBe(true);
    expect(openAIReasoningModel('https://api.openai.com/v1', 'gpt-6-luna')).toBe(true);
    expect(openAIReasoningModel('https://api.deepseek.com/v1', 'gpt-5-mini')).toBe(false);
    const fetch = vi.fn<typeof globalThis.fetch>(async () => answer(good));
    await translateBatch(cues, config({ baseUrl: 'https://api.openai.com/v1', model: 'gpt-5-mini' }), { fetch, retries: 0 });
    const body = JSON.parse(String(fetch.mock.calls[0]![1]!.body));
    expect(body.temperature).toBeUndefined();
    expect(body.max_completion_tokens).toBeGreaterThan(0);
  });
  it('drops a <think> block before the JSON answer', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => answer('<think>who speaks?</think>\n' + good));
    expect(await translateBatch(cues, config(), { fetch, retries: 0 })).toHaveLength(2);
  });
  it('reports a refused key as the key', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response('{"error":{"message":"Incorrect API key"}}', { status: 401 }));
    await expect(translateBatch(cues, config(), { fetch, retries: 0 })).rejects.toMatchObject({ status: 401, kind: 'key' });
    expect(providerProblemSubtitle('en', 'key', 'compatible')).toContain('AI service key');
  });
  it('tells field refusals apart', () => {
    expect(compatibleParamFix('{"error":{"message":"temperature does not support 0.1 with this model"}}')).toBe('temperature');
    expect(compatibleParamFix('{"error":{"message":"model not found"}}')).toBeUndefined();
  });
});

describe('OpenAI-compatible model list and check', () => {
  it('reads the OpenAI and {models} shapes', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response(JSON.stringify({ data: [{ id: 'b-model' }, { id: 'a-model' }, { id: 'bad id!' }] })));
    expect((await listCompatibleModels('https://api.example.com/v1', 'k', fetch)).map(m => m.id)).toEqual(['a-model', 'b-model']);
    expect(fetch.mock.calls[0]![0]).toBe('https://api.example.com/v1/models');
    const other = vi.fn<typeof globalThis.fetch>(async () => new Response(JSON.stringify({ models: [{ name: 'models/x-1' }] })));
    expect((await listCompatibleModels('https://api.example.com/v1', 'k', other)).map(m => m.id)).toEqual(['x-1']);
  });
  it('passes when the model is listed and fails when it is not', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response(JSON.stringify({ data: [{ id: 'some-model' }] })));
    expect((await validateAIProvider(config() as any, fetch)).valid).toBe(true);
    expect((await validateAIProvider(config({ model: 'missing' }) as any, fetch)).valid).toBe(false);
    const refused = vi.fn<typeof globalThis.fetch>(async () => new Response('{}', { status: 401 }));
    expect(await validateAIProvider(config() as any, refused)).toMatchObject({ valid: false, message: expect.stringMatching(/key/) });
  });
  it('falls back to a one-token request when there is no model list', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(new Response('', { status: 404 })).mockResolvedValueOnce(answer('Hi'));
    expect((await validateAIProvider(config() as any, fetch)).valid).toBe(true);
    expect(fetch.mock.calls[1]![0]).toBe('https://api.example.com/v1/chat/completions');
  });
});

describe('OpenAI-compatible results', () => {
  it('get their own cache key per link', () => {
    const base = { subtitle: 'x', scopeHash: 's', metadata: {} };
    expect(artifactKey({ ...base, config: config() })).not.toBe(artifactKey({ ...base, config: config({ baseUrl: 'https://other.example.com/v1' }) }));
  });
});

const dirs: string[] = [];
afterEach(async () => { await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true }))); });
describe('OpenAI-compatible sharing', () => {
  it('keeps results private even when sharing is asked for', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'subsyncer-compatible-')); dirs.push(dir);
    const fetch = vi.fn<typeof globalThis.fetch>(async (_url, init) => {
      const ids = (JSON.parse(JSON.parse(String(init!.body)).messages[1].content).cues as Array<{ id: number }>).map(c => c.id);
      return answer(JSON.stringify({ translations: ids.map(id => ({ id, text: 'مرحبًا بك' })) }));
    });
    const service = new AITranslationService({ cacheDir: dir, fetch, sleep: async () => {} });
    const subtitle = '1\n00:00:01,000 --> 00:00:02,000\nHello there\n';
    const result = await service.translate({ subtitle, config: config(), scope: 'account-one', sharePublic: true, metadata: { title: 'Example', mediaId: 'tt1', mediaType: 'movie', source: 'subdl' } });
    expect(result.public).toBe(false);
    expect((await service.latest()).items).toEqual([]);
  });
});

describe('OpenAI-compatible: public server vs home server', () => {
  afterEach(() => { vi.unstubAllEnvs(); });
  it('a public server needs a key and refuses local links', () => {
    vi.stubEnv('HOME_SERVER', 'false');
    expect(() => validateAIConfig({ aiEnabled: true, aiProvider: 'compatible', aiApiKey: '', aiModel: 'm', aiBaseUrl: 'https://api.example.com/v1' }, 'ar')).toThrow(/key/);
    expect(() => normalizeCompatibleBaseUrl('http://192.168.1.5:11434/v1')).toThrow();
    expect(() => normalizeCompatibleBaseUrl('https://192.168.1.5/v1')).toThrow(/at home/);
  });
  it('a home server allows its own local AI over http, without a key', async () => {
    vi.stubEnv('HOME_SERVER', 'true');
    expect(normalizeCompatibleBaseUrl('http://192.168.1.5:11434/v1/')).toBe('http://192.168.1.5:11434/v1');
    expect(normalizeCompatibleBaseUrl('http://localhost:1234/v1')).toBe('http://localhost:1234/v1');
    expect(() => normalizeCompatibleBaseUrl('http://169.254.169.254/latest')).toThrow();
    expect(validateAIConfig({ aiEnabled: true, aiProvider: 'compatible', aiApiKey: '', aiModel: 'llama3', aiBaseUrl: 'http://192.168.1.5:11434/v1' }, 'ar')).toMatchObject({ apiKey: '', baseUrl: 'http://192.168.1.5:11434/v1' });
    expect(() => validateAIConfig({ aiEnabled: true, aiProvider: 'openrouter', aiApiKey: '', aiModel: 'm' }, 'ar')).toThrow(/key/);
    const fetch = vi.fn<typeof globalThis.fetch>(async () => answer(good));
    await translateBatch(cues, config({ apiKey: '', baseUrl: 'http://192.168.1.5:11434/v1' }), { fetch, retries: 0 });
    expect(fetch.mock.calls[0]![0]).toBe('http://192.168.1.5:11434/v1/chat/completions');
    expect((fetch.mock.calls[0]![1]!.headers as Record<string, string>).Authorization).toBeUndefined();
  });
  it('an install saved with a local link turns AI off, not the whole addon, once Home server is off', () => {
    vi.stubEnv('HOME_SERVER', 'true');
    const saved = validateUserConfig({ language: 'ar', resultLocale: 'ar', upstreams: [], aiEnabled: true, aiProvider: 'compatible', aiApiKey: '', aiModel: 'llama3', aiBaseUrl: 'http://192.168.1.5:11434/v1' } as any);
    vi.stubEnv('HOME_SERVER', 'false');
    expect(applyUserConfig(loadConfig({ PUBLIC_MODE: 'true', PUBLIC_URL: 'https://subs.example' }), saved).ai?.provider).not.toBe('compatible');
  });
});

describe('retired Arabic dialects', () => {
  it('a saved Mauritanian, Chadian, Somali, Djiboutian or Comorian dialect falls back to Fusha', () => {
    for (const code of ['mr', 'td', 'so', 'dj', 'km']) {
      const ai = validateAIConfig({ aiEnabled: true, aiProvider: 'gemini', aiApiKey: 'k', aiModel: 'auto', aiArabicDialect: code }, 'ar');
      expect(ai?.dialect, code).toBeUndefined();
    }
    expect(() => validateAIConfig({ aiEnabled: true, aiProvider: 'gemini', aiApiKey: 'k', aiModel: 'auto', aiArabicDialect: 'zz' }, 'ar')).toThrow(/dialect/);
  });
});
