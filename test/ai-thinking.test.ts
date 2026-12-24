import { afterEach, describe, expect, it, vi } from 'vitest';
import { compatibleThinking, geminiThinkingFor, parseThinking, thinkingHeadroom, thinkingTimeoutMs } from '../src/ai-thinking.js';
import { compatibleParamFix } from '../src/ai-compatible.js';
import { validateAIConfig } from '../src/ai-config.js';
import { parseOpenRouterModels } from '../src/ai-models.js';
import { openRouterMaxTokens, translateBatch } from '../src/ai/provider.js';
import { artifactKey } from '../src/ai/service.js';
import type { AIConfig } from '../src/ai/types.js';
import { aiModelPickerScript } from '../src/ai-model-picker.js';
import { validateUserConfig } from '../src/user-config.js';

const cues = [{ id: 1, start: 0, end: 1000, text: 'Hello there.' }] as any;
const base: AIConfig = { provider: 'openrouter', apiKey: 'k', model: 'test/think', targetLanguage: 'fr' };
const answer = (finish = 'stop') => Response.json({ choices: [{ finish_reason: finish, message: { content: JSON.stringify({ translations: [{ id: 1, src: 'Hello', text: 'Bonjour.' }] }) } }] });
const gemini = () => Response.json({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify({ translations: [{ id: 1, text: 'Bonjour.' }] }) }] } }] });
const refuse = (message: string, status = 400) => Response.json({ error: { message } }, { status });
const run = async (config: AIConfig, answers: Array<() => Response>, options = {}) => {
  const fetcher = vi.fn<typeof fetch>(async () => (answers.length > 1 ? answers.shift()! : answers[0]!)());
  const out = await translateBatch(cues, config, { fetch: fetcher, sleep: async () => {}, ...options });
  expect(out).toEqual(['Bonjour.']);
  return fetcher.mock.calls.map(call => JSON.parse(String(call[1]!.body)));
};
afterEach(() => vi.restoreAllMocks());

describe('AI thinking', () => {
  it('is off unless chosen, and refuses unknown levels', () => {
    const raw = { aiEnabled: true, aiProvider: 'openrouter', aiApiKey: 'k', aiModel: 'a/b' };
    expect(validateAIConfig(raw, 'ar')).not.toHaveProperty('thinking');
    expect(validateAIConfig({ ...raw, aiThinking: '' }, 'ar')).not.toHaveProperty('thinking');
    expect(validateAIConfig({ ...raw, aiThinking: 'high' }, 'fr')!.thinking).toBe('high');
    expect(validateUserConfig({ language: 'fr', ...raw, aiThinking: 'low' }).aiThinking).toBe('low');
    expect(validateUserConfig({ language: 'ar', ...raw }).aiThinking).toBeUndefined();
    expect(() => parseThinking('huge')).toThrow();
  });
  it('sends what it always sent when off', async () => {
    const [body] = await run(base, [answer]);
    expect(body.reasoning).toEqual({ enabled: false });
    expect(body.max_tokens).toBe(openRouterMaxTokens(cues));
  });
  it('asks OpenRouter for the level with room for the thinking', async () => {
    const [body] = await run({ ...base, thinking: 'high' }, [answer]);
    expect(body.reasoning).toEqual({ effort: 'high', exclude: true });
    expect(body.max_tokens).toBe(openRouterMaxTokens(cues) + 6200);
    expect(thinkingHeadroom('max', 60)).toBe(31000); expect(thinkingHeadroom(undefined, 60)).toBe(0);
    expect(thinkingTimeoutMs(45_000, 'max', 60, true)).toBe(293_000); expect(thinkingTimeoutMs(45_000, 'max', 60)).toBe(290_000); expect(thinkingTimeoutMs(45_000, undefined, 60)).toBe(45_000);
  });
  it('asks again at low when the thinking used up the room, and only then without thinking', async () => {
    const bodies = await run({ ...base, thinking: 'max' }, [() => answer('length'), () => answer('length'), answer]);
    expect(bodies.map(b => b.reasoning)).toEqual([{ effort: 'max', exclude: true }, { effort: 'low', exclude: true }, { enabled: false }]);
    expect(bodies[1].max_tokens).toBeLessThan(bodies[0].max_tokens);
  });
  it('lowers the job after two parts failed at its level, not after a retry at low failed', async () => {
    const keyState: any = { bad: new Set<string>(), daily: new Set<string>() }, efforts = async (answers: Array<() => Response>) => (await run({ ...base, thinking: 'max' }, answers, { keyState })).map(b => b.reasoning.effort);
    expect(await efforts([() => answer('length'), () => answer('length'), answer])).toEqual(['max', 'low', undefined]);
    expect(await efforts([() => answer('length'), answer])).toEqual(['max', 'low']);
    expect(await efforts([answer])).toEqual(['low']);
    expect(keyState.thinking).toEqual({ level: 'low', failures: 0 });
  });
  it('translates without thinking when the thinking ran out of time', async () => {
    let calls = 0;
    const fetcher = vi.fn<typeof fetch>((_url, init) => ++calls > 1 ? Promise.resolve(answer()) : new Promise((_, reject) => init!.signal!.addEventListener('abort', () => reject(new Error('aborted')))));
    expect(await translateBatch(cues, { ...base, thinking: 'low' }, { fetch: fetcher, timeoutMs: 30, sleep: async () => {} })).toEqual(['Bonjour.']);
    expect(JSON.parse(String(fetcher.mock.calls[1]![1]!.body)).reasoning).toEqual({ enabled: false });
  });
  it('steps a refused level down and remembers it for the job', async () => {
    const keyState = { bad: new Set<string>(), daily: new Set<string>() };
    const bodies = await run({ ...base, thinking: 'max' }, [() => refuse('Invalid reasoning effort'), answer], { keyState });
    expect(bodies.map(b => b.reasoning.effort)).toEqual(['max', 'high']);
    expect((await run({ ...base, thinking: 'max' }, [answer], { keyState }))[0].reasoning.effort).toBe('high');
  });
  it('keeps thinking, with less room, when the model cannot write that much', async () => {
    const many = Array.from({ length: 60 }, (_, i) => ({ id: i + 1, start: i * 1000, end: i * 1000 + 900, text: 'Hello there.' })) as any, bodies: any[] = [];
    const out = await translateBatch(many, { ...base, thinking: 'max' }, { sleep: async () => {}, fetch: (async (_u: string, init: RequestInit) => { bodies.push(JSON.parse(String(init.body))); return bodies.at(-1).max_tokens > 16384 ? refuse('max_tokens is above the maximum of 16384 tokens') : Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ translations: many.map((c: any) => ({ id: c.id, src: 'Hello', text: 'Bonjour.' })) }) } }] }); }) as any });
    expect(out).toHaveLength(60);
    expect(bodies.at(-1)).toMatchObject({ max_tokens: 16384, reasoning: { effort: 'max' } });
  });
  it('still reaches a model that cannot switch thinking off', async () => {
    const bodies = await run({ ...base, model: 'test/always', thinking: 'low' }, [() => answer('length'), () => refuse('Reasoning is mandatory'), answer]);
    expect(bodies.at(-1).reasoning).toEqual({ effort: 'low' });
  });
  it('uses Gemini levels, budgets for 2.5, and does not blame thinking for a bad key', async () => {
    const config: AIConfig = { ...base, provider: 'gemini', model: 'gemini-3.8-flash', thinking: 'medium' };
    const [body] = await run(config, [gemini]);
    expect(body.generationConfig).toMatchObject({ thinkingConfig: { thinkingLevel: 'medium' }, maxOutputTokens: 22559 });
    expect(geminiThinkingFor('gemini-3.8-flash', 'max')).toEqual({ thinkingLevel: 'high' });
    // Helium has no number in its name, defaults to "high" and goes up to "xhigh"
    expect(geminiThinkingFor('gemini-helium', 'low')).toEqual({ thinkingLevel: 'low' });
    expect(geminiThinkingFor('gemini-helium', 'max')).toEqual({ thinkingLevel: 'xhigh' });
    const [helium] = await run({ ...config, model: 'gemini-helium', thinking: undefined }, [gemini]);
    expect(helium.generationConfig.thinkingConfig).toEqual({ thinkingLevel: 'minimal' });
    expect(geminiThinkingFor('gemini-2.5-flash', 'low')).toEqual({ thinkingBudget: 2048 });
    const bodies = await run({ ...config, apiKeys: ['k', 'k2'] }, [() => refuse('API key not valid'), gemini]);
    expect(bodies[1].generationConfig.thinkingConfig).toEqual({ thinkingLevel: 'medium' });
  });
  it('speaks each OpenAI-compatible service\'s own way, and drops a refused field', async () => {
    expect(compatibleThinking('https://api.openai.com/v1', undefined)).toEqual({});
    expect(compatibleThinking('https://api.openai.com/v1', 'low')).toEqual({ reasoning_effort: 'low' });
    expect(compatibleThinking('https://api.deepseek.com/v1', undefined)).toEqual({ thinking: { type: 'disabled' } });
    expect(compatibleThinking('https://notdeepseek.com/v1', undefined)).toEqual({});
    expect(compatibleThinking('https://openrouter.ai/api/v1', 'max')).toEqual({ reasoning: { effort: 'max', exclude: true } });
    expect(compatibleParamFix('{"error":{"message":"Unrecognized argument: reasoning_effort"}}')).toBe('thinking');
    const service: AIConfig = { ...base, provider: 'compatible', baseUrl: 'https://api.example.com/v1', thinking: 'low' };
    const bodies = await run(service, [() => refuse('Unrecognized argument: reasoning_effort'), answer]);
    expect(bodies[0].reasoning_effort).toBe('low'); expect(bodies[1]).not.toHaveProperty('reasoning_effort');
    const off = await run({ ...service, baseUrl: 'https://api.deepseek.com/v1', thinking: undefined }, [() => refuse('unknown field thinking'), answer]);
    expect(off[0].thinking).toEqual({ type: 'disabled' }); expect(off[1]).not.toHaveProperty('thinking');
  });
  it('lists only the levels a model takes', () => {
    const model = (id: string, reasoning?: object) => ({ id, name: id, architecture: { input_modalities: ['text'], output_modalities: ['text'] }, supported_parameters: ['response_format'], ...(reasoning ? { reasoning } : {}) });
    const models = parseOpenRouterModels({ data: [model('a/ds', { mandatory: false, supported_efforts: ['max', 'high', 'low', 'none'] }), model('b/always', { mandatory: true }), model('c/plain')] });
    expect(models.map(m => m.thinking)).toEqual([{ levels: ['low', 'high', 'max'] }, { levels: ['low', 'medium', 'high'], always: true }, undefined]);
  });
  it('keeps old cached translations when off and separates levels', () => {
    const key = (thinking?: AIConfig['thinking']) => artifactKey({ subtitle: 's', scopeHash: 'h', config: { ...base, ...(thinking ? { thinking } : {}) }, metadata: {} });
    expect(new Set([key(), key('low'), key('high')]).size).toBe(3);
    expect(key()).toBe(artifactKey({ subtitle: 's', scopeHash: 'h', config: { ...base, thinking: undefined }, metadata: {} }));
  });
  it('setup menu: the chosen model\'s levels, the saved choice kept while the list loads, Off when a model cannot think', () => {
    const part = aiModelPickerScript.slice(aiModelPickerScript.indexOf('const THINKING_ALL'), aiModelPickerScript.indexOf('async function compatibleModels'));
    const els: Record<string, any> = { 'ai-provider': { value: 'openrouter' }, 'ai-model': { value: 'a/ds' }, 'ai-thinking-hint': {}, 'ai-thinking': { options: [], on: {}, addEventListener(type: string, fn: () => void) { this.on[type] = fn; }, replaceChildren(...o: any[]) { this.options = o.map(x => x.value); } } };
    const catalogs: Record<string, any> = {};
    const ui = new Function('$', 'document', 'modelCatalogs', 'modelCatalogKey', 'modelText', part + ';return {restoreThinking,thinkingState};')((id: string) => els[id], { createElement: () => ({}) }, catalogs, () => 'key', (en: string) => en);
    const pick = els['ai-thinking'];
    ui.thinkingState(); expect(pick.value).toBe('');
    pick.value = 'low'; pick.on.input(); ui.thinkingState(); expect(pick.value).toBe('low');
    ui.restoreThinking('max'); ui.thinkingState(); expect(pick.value).toBe('max'); expect(pick.options).toHaveLength(7);
    catalogs.key = [{ id: 'a/ds', thinking: { levels: ['low', 'high', 'max'] } }, { id: 'c/plain' }];
    ui.thinkingState(); expect(pick.options).toEqual(['', 'low', 'high', 'max']); expect(pick.value).toBe('max');
    els['ai-model'].value = 'c/plain'; ui.thinkingState(); expect(pick).toMatchObject({ value: '', disabled: true });
    els['ai-provider'].value = 'gemini'; ui.thinkingState(); expect(pick.options).toEqual(['', 'low', 'medium', 'high']); expect(pick.disabled).toBe(false);
  });
});
