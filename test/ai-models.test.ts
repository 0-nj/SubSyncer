import {mockNetwork} from './mock-network.js';
import { Readable } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createApp } from '../src/server.js';
import { loadConfig } from '../src/config.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createOpenRouterCatalog, parseOpenRouterModels, recommendedOpenRouterModels, OPENROUTER_RECOMMENDED_IDS, GEMINI_FREE_MODELS } from '../src/ai-models.js';
const model = (id: string, overrides = {}) => ({ id, name: id, architecture: { input_modalities: ['text'], output_modalities: ['text'] }, supported_parameters: ['response_format'], pricing: { prompt: '0', completion: '0' }, ...overrides });

describe('OpenRouter model catalog', () => {
  it('lists unique text/JSON models with safe IDs, sorted names and accurate free labels', () => {
    expect(parseOpenRouterModels({ data: [
      model('z/model', { name: 'Zulu', pricing: { prompt: '0.001', completion: '0.002' } }),
      model('a/model'), model('a/model'), model('request/model', { pricing: { prompt: '0', completion: '0', request: '1' } }),
      model('image/model', { architecture: { input_modalities: ['text'], output_modalities: ['image'] } }),
      model('no-json/model', { supported_parameters: [] }), model('bad?id'), null,
      model('bad-shape/model', { architecture: { input_modalities: 2 } }),
    ] })).toEqual([
      { id: 'a/model', name: 'a/model', free: true }, { id: 'request/model', name: 'request/model', free: false }, { id: 'z/model', name: 'Zulu', free: false },
    ]);
    expect(() => parseOpenRouterModels({ data: [] })).toThrow();
    expect(() => parseOpenRouterModels(null)).toThrow();
  });
  it('lists every provider that can translate, newest first, without batch-only, media, tiny and other-job models', () => {
    const chat = ['/api/v1/chat/completions', '/api/v1/responses'];
    expect(parseOpenRouterModels({ data: [
      model('old/model', { created: 1, endpoints: chat }), model('new/model', { created: 3, endpoints: chat }), model('mid/model:free', { created: 2, endpoints: chat }),
      model('new/model:batch', { created: 3, endpoints: ['/api/v1/batches'] }),
      model('google/lyria-4', { architecture: { input_modalities: ['text'], output_modalities: ['text', 'audio'] } }),
      model('tiny/model', { context_length: 8192 }), model('big/model', { context_length: 16384 }),
      ...['openai/gpt-6.2-cyber', 'openai/gpt-5.1-codex-max', 'qwen/qwen3-coder', 'moonshotai/kimi-k2.7-code', 'z-ai/glm-5.3-flashx-legal', 'mistralai/codestral-2508', 'openai/gpt-oss-safeguard-20b', 'relace/relace-search', 'morph/morph-v3', 'typesafe/jev-router'].map(id => model(id)),
      model('openrouter/free'), model('vendor/decoder-1'),
    ] }).map(m => m.id)).toEqual(['new/model', 'mid/model:free', 'old/model', 'big/model', 'openrouter/free', 'vendor/decoder-1']);
  });
  it('shares concurrent refreshes, caches for 15 minutes, and sends no credentials or generation request', async () => {
    let time = 0;
    const fetcher = vi.fn<typeof fetch>(async () => Response.json({ data: [model('a/model')] }));
    const catalog = createOpenRouterCatalog(fetcher, () => time);
    const [a, b] = await Promise.all([catalog(), catalog()]); expect(a).toEqual(b); expect(fetcher).toHaveBeenCalledTimes(1);
    time = 899999; await catalog(); expect(fetcher).toHaveBeenCalledTimes(1);
    time = 900000; await catalog(); expect(fetcher).toHaveBeenCalledTimes(2);
    expect(fetcher.mock.calls[0]?.[0]).toBe('https://openrouter.ai/api/v1/models');
    expect(fetcher.mock.calls[0]?.[1]).not.toHaveProperty('headers');
    expect(fetcher.mock.calls[0]?.[1]).not.toHaveProperty('body');
  });
  it('allows retry after network errors, malformed responses, and an oversized body', async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockRejectedValueOnce(Error('network'))
      .mockResolvedValueOnce(new Response('', { status: 503 }))
      .mockResolvedValueOnce(Response.json({ data: [] }))
      .mockResolvedValueOnce(new Response('x'.repeat(8 * 1024 * 1024 + 1)))
      .mockImplementation(async () => Response.json({ data: [model('a/model')] }));
    const catalog = createOpenRouterCatalog(fetcher);
    for (let i = 0; i < 4; i++) await expect(catalog()).rejects.toThrow();
    await expect(catalog()).resolves.toEqual([{ id: 'a/model', name: 'a/model', free: true }]);
  });
});

it('limits setup suggestions to reviewed live text/JSON models in the recommended order', () => {
 const [first, second] = OPENROUTER_RECOMMENDED_IDS;
 const models = parseOpenRouterModels({data:[model(second),model('unrelated/model'),model(first)]});
 expect(recommendedOpenRouterModels(models).map(model=>model.id)).toEqual([first,second]);
 expect(OPENROUTER_RECOMMENDED_IDS.length).toBeGreaterThanOrEqual(5);
 expect(OPENROUTER_RECOMMENDED_IDS.length).toBeLessThanOrEqual(10);
});

async function catalogRequest(app: ReturnType<typeof createApp>, method = 'GET', provider = 'openrouter', mode = 'simple') {
  const req = Readable.from([]) as unknown as IncomingMessage;
  req.method = method; req.url = '/api/ai/models/' + provider+'?mode='+mode; req.headers = {};
  let status = 0, body = '';
  const res = { setHeader: () => {}, writeHead: (code: number) => { status = code; }, end: (text: string) => { body = text; } } as unknown as ServerResponse;
  await app(req, res); return { status, body: JSON.parse(body) };
}
describe('model catalog HTTP boundary', () => {
  afterEach(() => vi.unstubAllGlobals());
  it('serves a keyless same-origin catalog and rejects POST without upstream calls', async () => {
    const fetcher = vi.fn<typeof fetch>(async () => Response.json({ data: [model('google/gemini-3.8-flash')] }));
    mockNetwork( fetcher); const app = createApp(loadConfig({ PUBLIC_MODE: 'true', PUBLIC_URL: 'https://subs.example' }));
    expect(await catalogRequest(app, 'POST')).toMatchObject({ status: 405 });
    expect(fetcher).not.toHaveBeenCalled();
    expect(await catalogRequest(app)).toEqual({ status: 200, body: { models: [{ id: 'google/gemini-3.8-flash', name: 'google/gemini-3.8-flash', free: true }] } });
    await catalogRequest(app); expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it('serves only free-tier Gemini choices without upstream calls and rejects POST', async () => {
    const fetcher = vi.fn<typeof fetch>();mockNetwork( fetcher);
    const app = createApp(loadConfig({ PUBLIC_MODE: 'true' }));
    const result = await catalogRequest(app, 'GET', 'gemini');
    expect(result.status).toBe(200);expect(result.body.models).toHaveLength(4);
    expect(result.body.models.every((model: { free: boolean }) => model.free)).toBe(true);
    expect(await catalogRequest(app, 'POST', 'gemini')).toMatchObject({ status: 405 });
    expect(fetcher).not.toHaveBeenCalled();
  });
  it('returns a retryable sanitized error instead of upstream diagnostics', async () => {
    mockNetwork( vi.fn<typeof fetch>(async () => { throw Error('private upstream diagnostics'); }));
    const result = await catalogRequest(createApp(loadConfig({ PUBLIC_MODE: 'true', PUBLIC_URL: 'https://subs.example' })));
    expect(result.status).toBe(503); expect(JSON.stringify(result.body)).not.toContain('private upstream');
  });
});


it('keeps simple catalogs curated and serves all supported models in advanced without refetching',async()=>{
 const fetcher=vi.fn<typeof fetch>(async()=>Response.json({data:[model(OPENROUTER_RECOMMENDED_IDS[0]),model('other/full-catalog-model')]}));
 mockNetwork(fetcher);
 try{
  const app=createApp(loadConfig({PUBLIC_MODE:'true',PUBLIC_URL:'https://subs.example'}));
  expect((await catalogRequest(app,'GET','gemini')).body.models).toEqual(GEMINI_FREE_MODELS);
  expect((await catalogRequest(app,'GET','gemini','advanced')).body.models).toEqual(GEMINI_FREE_MODELS);
  expect((await catalogRequest(app)).body.models).toHaveLength(1);
  const advanced=await catalogRequest(app,'GET','openrouter','advanced');
  expect(advanced.body.models.map((m:{id:string})=>m.id)).toContain('other/full-catalog-model');
  expect(advanced.body.models).toHaveLength(2);
  expect((await catalogRequest(app)).body.models).toHaveLength(1);
  expect(fetcher).toHaveBeenCalledTimes(1);
 }finally{vi.unstubAllGlobals();}
});
