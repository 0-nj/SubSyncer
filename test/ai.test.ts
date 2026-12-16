import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { AITranslationService, type AIConfig, type AITranslateRequest } from '../src/ai/service.js';
import { MAX_OUTPUT_TOKENS, REQUIRED_REASONING_HEADROOM_TOKENS } from '../src/ai/provider.js';
import { parseAISubtitles, sha256, timingHash } from '../src/ai/subtitles.js';

const dirs: string[] = [];
async function directory(): Promise<string> { const dir = await mkdtemp(join(tmpdir(), 'subsyncer-ai-test-')); dirs.push(dir); return dir; }
afterEach(async () => { await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true }))); });
const subtitle = '1\n00:00:01,123 --> 00:00:02,456\nHello\n\n2\n00:00:03,000 --> 00:00:04,000\n123\n';
const config: AIConfig = { provider: 'gemini', apiKey: 'test-api-secret', model: 'gemini-test', sourceLanguage: 'en', targetLanguage: 'ar' };
const request: AITranslateRequest = { subtitle, config, scope: 'account-one', metadata: { title: 'Example', mediaId: 'tt123', mediaType: 'movie', release: 'WEB-DL-A', source: 'subdl' } };
/** Fake translator output: Arabic script, so results pass the public catalog's language check. */
const ARABIC_LETTERS = 'ابتثجحخدذرزسشصضطظعغفقكلمنهو';
const arabicize = (text: string) => text.replace(/[A-Za-z]/g, ch => ARABIC_LETTERS[(ch.toLowerCase().charCodeAt(0) - 97) % ARABIC_LETTERS.length]!);
const translated = (text: string) => 'مترجم ' + arabicize(text);
function responseFor(init: RequestInit | undefined): Response {
  const body = JSON.parse(String(init?.body));
  const gemini = Boolean(body.contents);
  const input = JSON.parse(gemini ? body.contents[0].parts[0].text : body.messages[1].content);
  const text = JSON.stringify({ translations: input.cues.map((cue: { id: number; text: string }) => ({ id: cue.id, text: translated(cue.text) })).reverse() });
  return Response.json(gemini ? { candidates: [{ finishReason: 'STOP', content: { parts: [{ text }] } }] } : { choices: [{ finish_reason: 'stop', message: { content: text } }] });
}
const successfulFetch = () => vi.fn<typeof fetch>(async (_url, init) => responseFor(init));

describe('AI subtitle translation and durable cache', () => {
  it('preserves every cue and exact millisecond timing, including numeric dialogue, and never sends timestamps to AI', async () => {
    const fetcher = successfulFetch();
    const service = new AITranslationService({ cacheDir: await directory(), fetch: fetcher });
    const artifact = await service.translate(request);
    const cues = parseAISubtitles(artifact.srt);
    expect(cues.map(cue => cue.text)).toEqual([translated('Hello'), translated('123')]);
    expect(timingHash(cues)).toBe(timingHash(parseAISubtitles(subtitle)));
    expect(artifact.cacheHit).toBe(false);
    expect(String(fetcher.mock.calls[0]?.[1]?.body)).not.toContain('00:00:01');
    expect(fetcher.mock.calls[0]?.[1]?.headers).toMatchObject({ 'x-goog-api-key': config.apiKey });
  });

  it('reads a completed translation after restart without a provider call or budget charge', async () => {
    const cacheDir = await directory(), fetcher = successfulFetch(), budget = vi.fn();
    const first = await new AITranslationService({ cacheDir, fetch: fetcher }).translate({ ...request, beforeGenerate: budget });
    const second = await new AITranslationService({ cacheDir, fetch: fetcher }).translate({ ...request, beforeGenerate: budget });
    expect(second.id).toBe(first.id);
    expect(second.cacheHit).toBe(true);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(budget).toHaveBeenCalledTimes(1);
    const files = (await readdir(cacheDir)).filter(name=>name.endsWith('.json'));
    expect(files).toEqual([first.key + '.json']);
    const stored = await readFile(join(cacheDir, files[0]!), 'utf8');
    expect(stored).not.toContain(config.apiKey);
    expect(stored).not.toContain('account-one');
  });

  it('disables optional OpenRouter reasoning for subtitle translation', async () => {
    const fetcher = successfulFetch();
    const service = new AITranslationService({ cacheDir: await directory(), fetch: fetcher });
    await service.translate({ ...request, config: { ...config, provider: 'openrouter', model: 'deepseek/test-model' } });
    const body = JSON.parse(String(fetcher.mock.calls[0]![1]!.body));
    expect(body.reasoning).toEqual({ enabled: false });
    expect(body.response_format).toEqual({ type: 'json_object' });
  });

  it('allows mandatory-reasoning models after an unbilled parameter rejection', async () => {
    const fetcher = successfulFetch();
    fetcher.mockResolvedValueOnce(Response.json({ error: { message: 'Reasoning is mandatory for this model' } }, { status: 400 }));
    const service = new AITranslationService({ cacheDir: await directory(), fetch: fetcher, retries: 0 });
    const artifact = await service.translate({ ...request, config: { ...config, provider: 'openrouter', model: 'mandatory-reasoning-model' } });
    expect(artifact.cueCount).toBe(2);
    expect(fetcher).toHaveBeenCalledTimes(2);
    const first = JSON.parse(String(fetcher.mock.calls[0]![1]!.body)), retry = JSON.parse(String(fetcher.mock.calls[1]![1]!.body));
    // The retry keeps reasoning low and leaves room for it, so hidden reasoning cannot use up the dialogue's tokens.
    expect(retry.reasoning).toEqual({ effort: 'low' });
    expect(retry.max_tokens).toBe(Math.min(MAX_OUTPUT_TOKENS, first.max_tokens + REQUIRED_REASONING_HEADROOM_TOKENS));
  });

  it('deduplicates simultaneous jobs within one service and across server instances', async () => {
    const cacheDir = await directory(), fetcher = successfulFetch(), budget = vi.fn();
    const one = new AITranslationService({ cacheDir, fetch: fetcher }), two = new AITranslationService({ cacheDir, fetch: fetcher });
    const artifacts = await Promise.all([one.translate({ ...request, beforeGenerate: budget }), one.translate({ ...request, beforeGenerate: budget }), two.translate({ ...request, beforeGenerate: budget })]);
    expect(new Set(artifacts.map(artifact => artifact.id)).size).toBe(1);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(budget).toHaveBeenCalledTimes(1);
  });

  it('keeps private accounts isolated, uses opaque capabilities, and lists private items only for their owner', async () => {
    const fetcher = successfulFetch(), service = new AITranslationService({ cacheDir: await directory(), fetch: fetcher });
    const first = await service.translate(request);
    const second = await service.translate({ ...request, scope: 'account-two' });
    expect(first.key).not.toBe(second.key);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(await service.latest()).toEqual({ items: [] });
    expect((await service.latest({ scope: 'account-one' })).items.map(item => item.id)).toEqual([first.id]);
    expect((await service.latest({ scope: 'stranger' })).items).toEqual([]);
    expect(first.id).toMatch(/^[A-Za-z0-9_-]{32}$/);
    expect((await service.lookup(first.id))?.srt).toBe(first.srt);
    expect(await service.lookup('../' + first.key)).toBeNull();
    expect(await service.lookup(first.key)).toBeNull();
  });

  it('shares and reuses only explicitly published files and paginates the latest catalog', async () => {
    let now = 1000000;
    const service = new AITranslationService({ cacheDir: await directory(), fetch: successfulFetch(), now: () => now });
    const a = await service.translate({ ...request, sharePublic: true });
    const sharedHit = await service.translate({ ...request, sharePublic: true, scope: 'different-account', config: { ...config, apiKey: 'another-api-key' } });
    expect(sharedHit.id).toBe(a.id);
    now++;
    const b = await service.translate({ ...request, sharePublic: true, metadata: { ...request.metadata, release: 'BluRay-B' } });
    const first = await service.latest({ limit: 1 });
    expect(first.items.map(item => item.id)).toEqual([b.id]);
    expect(first.items[0]).not.toHaveProperty('scopeHash');
    expect(first.items[0]).not.toHaveProperty('srt');
    expect((await service.latest({ limit: 1, cursor: first.nextCursor })).items.map(item => item.id)).toEqual([a.id]);
    expect((await service.latest({ mediaId: 'tt123', release: 'WEB-DL-A', provider: 'gemini', model: 'gemini-test', language: 'ar' })).items.map(item => item.id)).toEqual([a.id]);
    expect((await service.latest({ release: 'wrong-release' })).items).toEqual([]);
    await expect(service.latest({ cursor: 'not-a-cursor' })).rejects.toThrow('Invalid catalog cursor');
  });

  it('paginates every record with identical creation timestamps exactly once', async () => {
    const service = new AITranslationService({ cacheDir: await directory(), fetch: successfulFetch(), now: () => 1000000 });
    const expected: string[] = [];
    for (let i = 0; i < 5; i++) expected.push((await service.translate({ ...request, sharePublic: true, scope: `account-${i}`, metadata: { ...request.metadata, release: `release-${i}` } })).id);
    const ids: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await service.latest({ limit: 1, cursor });
      ids.push(...page.items.map(item => item.id)); cursor = page.nextCursor;
    } while (cursor);
    expect(ids).toEqual(expected.sort().reverse());
  });

  it('does not reuse a private translation when provider, model, language, release, or source content changes', async () => {
    const fetcher = successfulFetch(), service = new AITranslationService({ cacheDir: await directory(), fetch: fetcher });
    const inputs: AITranslateRequest[] = [request,
      { ...request, config: { ...config, model: 'gemini-other' } },
      { ...request, config: { ...config, targetLanguage: 'es' } },
      { ...request, config: { ...config, provider: 'openrouter', model: 'google/gemini-test' } },
      { ...request, metadata: { ...request.metadata, release: 'BluRay-B' } },
      { ...request, subtitle: subtitle.replace('Hello', 'Goodbye') }];
    const artifacts = [];
    for (const input of inputs) artifacts.push(await service.translate(input));
    expect(new Set(artifacts.map(artifact => artifact.key)).size).toBe(inputs.length);
    expect(fetcher).toHaveBeenCalledTimes(inputs.length);
    expect(fetcher.mock.calls[3]?.[0]).toBe('https://openrouter.ai/api/v1/chat/completions');
    expect(fetcher.mock.calls[3]?.[1]?.headers).toMatchObject({ Authorization: `Bearer ${config.apiKey}` });
  });

  it('translates WebVTT short timestamps and skips explicit metadata blocks', async () => {
    const service = new AITranslationService({ cacheDir: await directory(), fetch: successfulFetch() });
    const vtt = 'WEBVTT\n\nNOTE description\ncomment\n\nscene-a\n00:01.123 --> 00:02.456 align:start\nHello\n';
    const artifact = await service.translate({ ...request, subtitle: vtt });
    expect(artifact.srt).toContain('00:00:01,123 --> 00:00:02,456');
    expect(artifact.cueCount).toBe(1);
    expect(artifact.srt).not.toContain('comment');
  });

  it('retries rate limits and malformed cue coverage with a bounded retry count', async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('', { status: 429, headers: { 'Retry-After': '9999' } }))
      .mockResolvedValueOnce(Response.json({ candidates: [{ content: { parts: [{ text: '{"translations":[{"id":1,"text":"Only one"}]}' }] } }] }))
      .mockImplementation(async (_url, init) => responseFor(init));
    const sleep = vi.fn(async (_ms: number) => {});
    const service = new AITranslationService({ cacheDir: await directory(), fetch: fetcher, sleep });
    expect((await service.translate(request)).cueCount).toBe(2);
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(sleep.mock.calls[0]?.[0]).toBe(5000);
  });

  it('rejects duplicate cue IDs, never persists partial results, and permits a clean retry', async () => {
    const cacheDir = await directory();
    const badFetch = vi.fn<typeof fetch>(async () => Response.json({ candidates: [{ content: { parts: [{ text: '{"translations":[{"id":1,"text":"x"},{"id":1,"text":"y"}]}' }] } }] }));
    const service = new AITranslationService({ cacheDir, fetch: badFetch, sleep: async () => {} });
    await expect(service.translate(request)).rejects.toThrow('duplicate cue IDs');
    // the answer, then the repair request and its two retries: a repair round does not use up the request's retries
    expect(badFetch).toHaveBeenCalledTimes(4);
    expect((await readdir(cacheDir)).filter(name=>name.endsWith('.json'))).toEqual([]);
    badFetch.mockImplementation(async (_url, init) => responseFor(init));
    expect((await service.translate(request)).cueCount).toBe(2);
  });

  it('aborts slow provider requests without caching a completed file', async () => {
    const cacheDir = await directory();
    const fetcher = vi.fn<typeof fetch>(async (_url, init) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(Error('Aborted')), { once: true });
    }));
    const service = new AITranslationService({ cacheDir, fetch: fetcher, timeoutMs: 5, retries: 0 });
    await expect(service.translate(request)).rejects.toThrow('timed out');
    // the two-cue batch, then its first half on its own (the job stops there)
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect((await readdir(cacheDir)).filter(name=>name.endsWith('.json'))).toEqual([]);
  });

  it('moves auto to the next Gemini model after a timeout and starts there for the next batches', async () => {
    const models: string[] = [];
    const fetcher = vi.fn<typeof fetch>(async (url, init) => {
      const model = /models\/([^:]+):/.exec(String(url))![1]!;models.push(model);
      if (model === 'gemini-3.8-flash') return new Promise((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(Error('Aborted')), { once: true }));
      return responseFor(init);
    });
    const service = new AITranslationService({ cacheDir: await directory(), fetch: fetcher, timeoutMs: 5, retries: 0 });
    expect((await service.translate({ ...request, config: { ...config, model: 'auto' } })).cueCount).toBe(2);
    expect(models).toEqual(['gemini-3.8-flash', 'gemini-3.5-flash-lite']);
    await service.translate({ ...request, subtitle: subtitle.replace(/Hello/g, 'Hi'), config: { ...config, model: 'auto' } });
    expect(models.slice(2)).toEqual(['gemini-3.5-flash-lite']);
  });

  it('does not retry bad credentials and refuses budget exhaustion before a provider request', async () => {
    const fetcher = vi.fn<typeof fetch>(async () => new Response('sensitive provider error', { status: 401 }));
    const service = new AITranslationService({ cacheDir: await directory(), fetch: fetcher, sleep: async () => {} });
    await expect(service.translate(request)).rejects.toThrow('rejected credentials');
    expect(fetcher).toHaveBeenCalledTimes(1);
    fetcher.mockClear();
    await expect(service.translate({ ...request, beforeGenerate: () => { throw Error('Daily limit reached'); } })).rejects.toThrow('Daily limit reached');
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('keeps completed translations for years, including after restart and subsequent writes, without another AI call', async () => {
    let now = 1000000;
    const cacheDir = await directory(), fetcher = successfulFetch();
    const first = await new AITranslationService({ cacheDir, fetch: fetcher, now: () => now }).translate({ ...request, sharePublic: true });
    now += 10 * 365 * 86400000;
    const service = new AITranslationService({ cacheDir, fetch: fetcher, now: () => now });
    expect((await service.translate({ ...request, sharePublic: true })).id).toBe(first.id);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect((await service.lookup(first.id))?.id).toBe(first.id);
    expect((await service.publicForMedia('tt123', 'movie')).map(item => item.id)).toEqual([first.id]);
    await service.translate({ ...request, sharePublic: true, metadata: { ...request.metadata, release: 'new release' }, subtitle: subtitle.replace('Hello', 'New dialogue') });
    expect((await service.lookup(first.id))?.id).toBe(first.id);
    expect((await service.latest()).items).toHaveLength(2);
  });

  it('keeps more than 2048 completed files when a new translation is written', async () => {
    const cacheDir = await directory(), fetcher = successfulFetch();
    const service = new AITranslationService({ cacheDir, fetch: fetcher });
    const first = await service.translate(request);
    const stored = JSON.parse(await readFile(join(cacheDir, first.key + '.json'), 'utf8'));
    for (let offset = 0; offset < 2048; offset += 128) {
      await Promise.all(Array.from({ length: 128 }, async (_, n) => {
        const key = sha256(first.key + ':' + (offset + n));
        await writeFile(join(cacheDir, key + '.json'), JSON.stringify({ ...stored, key, id: randomBytes(24).toString('base64url') }));
      }));
    }
    const second = await service.translate({ ...request, metadata: { ...request.metadata, release: 'new release' } });
    expect((await readdir(cacheDir)).filter(name => name.endsWith('.json'))).toHaveLength(2050);
    expect((await service.lookup(first.id))?.id).toBe(first.id);
    expect((await service.lookup(second.id))?.id).toBe(second.id);
  }, 15000);

  it('still removes the oldest file when the configured byte capacity is reached', async () => {
    let now = 1000000;
    const cacheDir = await directory(), fetcher = successfulFetch();
    const first = await new AITranslationService({ cacheDir, fetch: fetcher, now: () => now }).translate(request);
    const capacity = (await stat(join(cacheDir, first.key + '.json'))).size + 32;
    now++;
    const service = new AITranslationService({ cacheDir, fetch: fetcher, now: () => now, maxBytes: capacity });
    const second = await service.translate({ ...request, metadata: { ...request.metadata, release: 'next' } });
    expect(await service.lookup(first.id)).toBeNull();
    expect((await service.lookup(second.id))?.id).toBe(second.id);
    expect((await readdir(cacheDir)).filter(name => name.endsWith('.json'))).toHaveLength(1);
  });

  it('honors explicit finite expiry and entry limits and rejects disk corruption', async () => {
    let now = 1000000;
    const cacheDir = await directory(), fetcher = successfulFetch();
    const service = new AITranslationService({ cacheDir, fetch: fetcher, now: () => now, ttlMs: 1000, maxEntries: 1 });
    const first = await service.translate(request);
    now++;
    const second = await service.translate({ ...request, metadata: { ...request.metadata, release: 'second' } });
    expect(await service.lookup(first.id)).toBeNull();
    expect((await readdir(cacheDir)).filter(name => name.endsWith('.json'))).toHaveLength(1);
    const path = join(cacheDir, second.key + '.json');
    const stored = JSON.parse(await readFile(path, 'utf8'));
    stored.srt = stored.srt.replace('مترجم', 'Corrupted');
    await writeFile(path, JSON.stringify(stored));
    expect(await service.lookup(second.id)).toBeNull();
    const replacement = await service.translate({ ...request, metadata: { ...request.metadata, release: 'second' } });
    expect(replacement.id).not.toBe(second.id);
    now += 1001;
    expect(await service.lookup(replacement.id)).toBeNull();
  });

  it('rejects malformed ASS, oversized input and invalid models before calling AI', async () => {
    const fetcher = successfulFetch(), service = new AITranslationService({ cacheDir: await directory(), fetch: fetcher });
    await expect(service.translate({ ...request, subtitle: '[Script Info]\nDialogue: malformed' })).rejects.toThrow('ASS dialogue');
    await expect(service.translate({ ...request, subtitle: 'x'.repeat(2000001) })).rejects.toThrow('2 MB');
    // One stray block is skipped (see ai-parser-20261113.test.ts); a mostly damaged file is still refused.
    await expect(service.translate({ ...request, subtitle: '1\n00:00:01,000 --> 00:00:02,000\nHi\n\n' + 'cast list\nname two\nname three\n\n'.repeat(5) })).rejects.toThrow('Malformed subtitle cue');
    await expect(service.translate({ ...request, config: { ...config, model: '../bad?key=secret' } })).rejects.toThrow('Invalid AI model');
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('limits batch concurrency while returning complete ordered movie cues', async () => {
    let active = 0, maximum = 0;
    const fetcher = vi.fn<typeof fetch>(async (_url, init) => {
      active++; maximum = Math.max(maximum, active);
      await new Promise(resolve => setTimeout(resolve, 2));
      active--; return responseFor(init);
    });
    const service = new AITranslationService({ cacheDir: await directory(), fetch: fetcher });
    const source = Array.from({ length: 351 }, (_, index) => `${index + 1}\n00:00:01,000 --> 00:00:02,000\nLine ${index + 1}`).join('\n\n');
    const artifact = await service.translate({ ...request, subtitle: source });
    expect(artifact.cueCount).toBe(351);
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(maximum).toBeLessThanOrEqual(2);
    expect(parseAISubtitles(artifact.srt).at(-1)?.text).toBe(translated('Line 351'));
    const inputs=fetcher.mock.calls.map(([,init])=>JSON.parse(JSON.parse(String(init?.body)).contents[0].parts[0].text));
    expect(inputs.map(input=>input.cues.length)).toEqual([175,175,1]);
    expect(inputs[0].context.before).toEqual([]);
    expect(inputs[0].context.after.map((cue:{id:number})=>cue.id)).toEqual([176,177,178,179,180,181,182,183,184,185]);
    expect(inputs[1].context.before.map((cue:{id:number})=>cue.id)).toEqual([166,167,168,169,170,171,172,173,174,175]);
    expect(inputs[1].context.after.map((cue:{id:number})=>cue.id)).toEqual([351]);
  });
});


it.each(['gemini','openrouter'] as const)('detects source dialogue language in Auto mode with %s and preserves timings',async provider=>{
 const fetcher=successfulFetch(),service=new AITranslationService({cacheDir:await directory(),fetch:fetcher});
 const artifact=await service.translate({...request,config:{...config,provider,sourceLanguage:'auto'}});
 const body=JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body));
 const prompt=provider==='gemini'?body.systemInstruction.parts[0].text:body.messages[0].content;
 expect(prompt).toContain('Detect the source language from the subtitle dialogue');
 expect(prompt).not.toContain('from auto');expect(timingHash(parseAISubtitles(artifact.srt))).toBe(timingHash(parseAISubtitles(subtitle)));
});

it.each(['gemini', 'openrouter'] as const)('uses the revised Arabic translation instructions and preserves multiline JSON output through %s', async provider => {
  const fetcher = vi.fn<typeof fetch>(async (_url, init) => {
    const body = JSON.parse(String(init?.body));
    const prompt = provider === 'gemini' ? body.systemInstruction.parts[0].text : body.messages[0].content;
    expect(prompt).toContain('professional subtitle translator for film and TV');
    expect(prompt).toContain('especially when translating into Arabic');
    expect(prompt).toContain('Do not invent identities or relationships');
    expect(prompt).toContain('Remove existing SDH annotations');
    expect(prompt).toContain('Do not return a glossary or any other fields');
    expect(prompt).toContain('escaped \\n');
    if (provider === 'gemini') expect(body.generationConfig.responseSchema.properties).not.toHaveProperty('glossary');
    const input = JSON.parse(provider === 'gemini' ? body.contents[0].parts[0].text : body.messages[1].content);
    expect(input.cues.map((cue: any) => cue.id)).toEqual([1, 2]);
    expect(input.cues[0]).not.toHaveProperty('start');
    const output = JSON.stringify({translations: [{id: 1, text: 'السطر الأول\nالسطر الثاني'}, {id: 2, text: '123'}]});
    return Response.json(provider === 'gemini' ? {candidates: [{finishReason: 'STOP', content: {parts: [{text: output}]}}]} : {choices: [{finish_reason: 'stop', message: {content: output}}]});
  });
  const service = new AITranslationService({cacheDir: await directory(), fetch: fetcher});
  const artifact = await service.translate({...request, config: {...config, provider}});
  const cues = parseAISubtitles(artifact.srt);
  expect(cues.map(cue => cue.text)).toEqual(['السطر الأول\nالسطر الثاني', '123']);
  expect(timingHash(cues)).toBe(timingHash(parseAISubtitles(subtitle)));
});

it.each(['gemini','openrouter'] as const)('omits explicitly marked SDH cues and keeps dialogue timing through %s and cache reload',async provider=>{
 const cacheDir=await directory();
 const fetcher=vi.fn<typeof fetch>(async(_url,init)=>{
  const body=JSON.parse(String(init?.body)),prompt=provider==='gemini'?body.systemInstruction.parts[0].text:body.messages[0].content;
  expect(prompt).toContain('Remove existing SDH annotations');expect(prompt).toContain('Never skip actual dialogue');
  const text=JSON.stringify({translations:[{id:1,text:'',skip:'sdh'},{id:2,text:'مرحبا'}]});
  return Response.json(provider==='gemini'?{candidates:[{content:{parts:[{text}]}}]}:{choices:[{message:{content:text}}]});
 });
 const req={...request,subtitle:subtitle.replace('Hello','[RADIO CHATTER]'),config:{...config,provider}};
 const service=new AITranslationService({cacheDir,fetch:fetcher});
 const artifact=await service.translate(req),cues=parseAISubtitles(artifact.srt);
 expect(cues).toEqual([{id:1,start:3000,end:4000,text:'مرحبا'}]);expect(artifact.cueCount).toBe(1);
 expect((await new AITranslationService({cacheDir,fetch:fetcher}).translate(req)).id).toBe(artifact.id);
 expect(fetcher).toHaveBeenCalledTimes(1);
});
// Out of repair rounds, a batch that will not be split again keeps going: a one- or two-word line answered empty is
// dropped (an interjection the model saw as nothing to say), a line answered with an invalid marker keeps its source text.
it.each([[{id:1,text:''},['مرحبا']],[{id:1,text:'',skip:'unknown'},['مرحبا']],[{id:1,text:'dialogue',skip:'sdh'},['Hello','مرحبا']]] as const)('settles invalid omission markers after the repair rounds without failing the job: %j',async(row,texts)=>{
 const fetcher=vi.fn<typeof fetch>(async()=>Response.json({candidates:[{content:{parts:[{text:JSON.stringify({translations:[row,{id:2,text:'مرحبا'}]})}]}}]}));
 const service=new AITranslationService({cacheDir:await directory(),fetch:fetcher,retries:0});
 expect(parseAISubtitles((await service.translate(request)).srt).map(cue=>cue.text)).toEqual(texts);
 expect(fetcher).toHaveBeenCalledTimes(1);
});
it('still fails a batch whose answer keeps blanking three or more spoken lines',async()=>{
 const three='1\n00:00:01,000 --> 00:00:02,000\nWhere are you going now?\n\n2\n00:00:03,000 --> 00:00:04,000\nI told you to stay here.\n\n3\n00:00:05,000 --> 00:00:06,000\nNobody listens to me anymore.\n';
 const fetcher=vi.fn<typeof fetch>(async(_url,init)=>{const ids=JSON.parse(JSON.parse(String(init?.body)).contents[0].parts[0].text).cues.map((cue:any)=>cue.id);return Response.json({candidates:[{content:{parts:[{text:JSON.stringify({translations:ids.map((id:number)=>({id,text:''}))})}]}}]});});
 await expect(new AITranslationService({cacheDir:await directory(),fetch:fetcher,sleep:async()=>{}}).translate({...request,subtitle:three})).rejects.toThrow('explicitly mark');
 expect(fetcher).toHaveBeenCalledTimes(3);
});
it('keeps the source text of one spoken line the model keeps blanking, logs it, and gives that line its leftover pass',async()=>{
 const two='1\n00:00:01,000 --> 00:00:02,000\nWhere are you going now?\n\n2\n00:00:03,000 --> 00:00:04,000\nCome back.\n';
 const log=vi.spyOn(console,'log').mockImplementation(()=>{});
 try{
  const prompts:string[]=[];
  const fetcher=vi.fn<typeof fetch>(async(_url,init)=>{const body=JSON.parse(String(init?.body)),ids=JSON.parse(body.contents[0].parts[0].text).cues.map((cue:any)=>cue.id);prompts.push(body.systemInstruction.parts[0].text);
   // the leftover pass for the source-text line answers it as a sound label: the line must not be blanked
   const leftover=prompts.at(-1)!.includes('left the requested cue IDs untranslated');
   return Response.json({candidates:[{content:{parts:[{text:JSON.stringify({translations:ids.map((id:number)=>leftover?{id,text:'',skip:'sdh'}:{id,text:id===1?'':'عد'})})}]}}]});});
  const artifact=await new AITranslationService({cacheDir:await directory(),fetch:fetcher,sleep:async()=>{}}).translate({...request,subtitle:two});
  expect(parseAISubtitles(artifact.srt).map(cue=>cue.text)).toEqual(['Where are you going now?','عد']);
  expect(fetcher).toHaveBeenCalledTimes(4);
  expect(log.mock.calls.map(call=>String(call[0])).some(line=>line.includes('"event":"ai_cue_fallback"')&&line.includes('"cues":1'))).toBe(true);
 }finally{log.mockRestore();}
});
it('rejects an entirely SDH-only output rather than caching an empty subtitle',async()=>{
 const fetcher=vi.fn<typeof fetch>(async()=>Response.json({candidates:[{content:{parts:[{text:JSON.stringify({translations:[{id:1,text:'',skip:'sdh'},{id:2,text:'',skip:'sdh'}]})}]}}]}));
 await expect(new AITranslationService({cacheDir:await directory(),fetch:fetcher}).translate(request)).rejects.toThrow('no spoken dialogue');
});
it('drops a one-word line the model keeps answering empty only after the bounded repair rounds',async()=>{
 let attempt=0;
 const fetcher=vi.fn<typeof fetch>(async(_url,init)=>{
  const input=JSON.parse(JSON.parse(String(init?.body)).contents[0].parts[0].text);
  expect(input.cues.map((cue:any)=>cue.id)).toEqual(attempt++?[1]:[1,2]);
  const rows=input.cues.map((cue:any)=>({id:cue.id,text:cue.id===1?'':'123'}));
  return Response.json({candidates:[{content:{parts:[{text:JSON.stringify({translations:rows})}]}}]});
 });
 const cacheDir=await directory();
 const artifact=await new AITranslationService({cacheDir,fetch:fetcher,sleep:async()=>{}}).translate(request);
 expect(fetcher).toHaveBeenCalledTimes(3);
 expect(parseAISubtitles(artifact.srt)).toEqual([{id:1,start:3000,end:4000,text:'123'}]);
});


it('bounds long-dialogue batches by estimated output tokens even below 175 cues',async()=>{
 const fetcher=successfulFetch(),service=new AITranslationService({cacheDir:await directory(),fetch:fetcher});
 const source=Array.from({length:22},(_,i)=>`${i+1}\n00:00:01,000 --> 00:00:02,000\n${'a'.repeat(1000)}`).join('\n\n');
 const artifact=await service.translate({...request,subtitle:source});
 const inputs=fetcher.mock.calls.map(([,init])=>JSON.parse(JSON.parse(String(init?.body)).contents[0].parts[0].text));
 // 1000 characters ≈ 628 estimated output tokens, so 12 cues fit the 8000-token batch.
 expect(inputs.map(input=>input.cues.length)).toEqual([12,10]);
 expect(artifact.cueCount).toBe(22);
});

describe('public catalog guards', () => {
  it('keeps a result private when it carries promotion or is not Arabic, but still serves it to its owner', async () => {
    const spam = vi.fn<typeof fetch>(async (_url, init) => {
      const body = JSON.parse(String(init?.body)), input = JSON.parse(body.contents[0].parts[0].text);
      const text = JSON.stringify({ translations: input.cues.map((cue: { id: number }) => ({ id: cue.id, text: 'تابعونا على تيليجرام' })) });
      return Response.json({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text }] } }] });
    });
    const service = new AITranslationService({ cacheDir: await directory(), fetch: spam });
    const artifact = await service.translate({ ...request, sharePublic: true });
    expect(artifact.public).toBe(false);
    expect(await service.publicForMedia('tt123', 'movie')).toEqual([]);
    expect((await service.translate({ ...request, sharePublic: true })).id).toBe(artifact.id);
    expect(spam).toHaveBeenCalledTimes(1);
  });

  it('publishes an existing private result without another AI call once it becomes eligible', async () => {
    const fetcher = successfulFetch(), service = new AITranslationService({ cacheDir: await directory(), fetch: fetcher });
    const own = await service.translate(request);
    expect(own.public).toBe(false);
    const shared = await service.translate({ ...request, sharePublic: true });
    expect(shared).toMatchObject({ public: true, srt: own.srt });
    expect(shared.id).not.toBe(own.id);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect((await service.publicForMedia('tt123', 'movie')).map(item => item.id)).toEqual([shared.id]);
  });

  it('publishes at most two files per installation for one title', async () => {
    const service = new AITranslationService({ cacheDir: await directory(), fetch: successfulFetch() });
    const results = [];
    for (const release of ['A', 'B', 'C']) results.push(await service.translate({ ...request, sharePublic: true, metadata: { ...request.metadata, release } }));
    expect(results.map(result => result.public)).toEqual([true, true, false]);
    expect((await service.translate({ ...request, sharePublic: true, scope: 'another-account', metadata: { ...request.metadata, release: 'D' } })).public).toBe(true);
  });

  it('hides a public file from shared listings after three distinct reports until reports are cleared', async () => {
    const service = new AITranslationService({ cacheDir: await directory(), fetch: successfulFetch() });
    const artifact = await service.translate({ ...request, sharePublic: true });
    service.report(artifact.id, 'one'); service.report(artifact.id, 'one'); service.report(artifact.id, 'two');
    expect((await service.publicForMedia('tt123', 'movie')).map(item => item.id)).toEqual([artifact.id]);
    expect(service.report(artifact.id, 'three')).toEqual({ reports: 3, hidden: true });
    expect(await service.publicForMedia('tt123', 'movie')).toEqual([]);
    expect((await service.latest({})).items).toEqual([]);
    expect(service.clearReports(artifact.id)).toBe(true);
    expect((await service.publicForMedia('tt123', 'movie')).map(item => item.id)).toEqual([artifact.id]);
  });
});

describe('partial translations', () => {
  it('reports the unbroken run of finished batches from the start, never the whole file', async () => {
    const long = Array.from({ length: 400 }, (_, i) => `${i + 1}\n${new Date((i * 3 + 1) * 1000).toISOString().slice(11, 19)},000 --> ${new Date((i * 3 + 2) * 1000).toISOString().slice(11, 19)},000\nLine ${i + 1}\n`).join('\n');
    let release!: () => void;const gate = new Promise<void>(resolve => { release = resolve; });let calls = 0;
    const fetcher = vi.fn<typeof fetch>(async (_url, init) => { if (calls++ > 0) await gate; return responseFor(init); });
    const partials: number[] = [];
    const work = new AITranslationService({ cacheDir: await directory(), fetch: fetcher }).translate({ ...request, subtitle: long, onPartial: srt => partials.push(parseAISubtitles(srt).length) });
    await vi.waitFor(() => expect(partials).toEqual([175]));
    release();const artifact = await work;
    expect(parseAISubtitles(artifact.srt)).toHaveLength(400);
    expect(partials.every(n => n < 400)).toBe(true);expect(partials.slice(1).every(n => n === 350)).toBe(true);
  });

  it('reuses an opening batch translated while the source was still being read', async () => {
    const fetcher = successfulFetch();
    const service = new AITranslationService({ cacheDir: await directory(), fetch: fetcher });
    const srt = (n: number) => Array.from({ length: n }, (_, i) => `${i + 1}\n00:${String(Math.floor(i / 30)).padStart(2, '0')}:${String(i * 2 % 60).padStart(2, '0')},000 --> 00:${String(Math.floor(i / 30)).padStart(2, '0')}:${String(i * 2 % 60 + 1).padStart(2, '0')},000\nLine ${i + 1}\n`).join('\n');
    const partial = await service.preview(srt(200), config, { scope: request.scope, title: 'Example' });
    expect(parseAISubtitles(partial!).map(cue => cue.text).slice(0, 2)).toEqual([translated('Line 1'), translated('Line 2')]);
    expect(parseAISubtitles(partial!)).toHaveLength(175);
    expect(fetcher).toHaveBeenCalledTimes(1);
    const artifact = await service.translate({ ...request, subtitle: srt(400) });
    expect(parseAISubtitles(artifact.srt)).toHaveLength(400);
    // 400 lines are three batches; the first came from the preview.
    expect(fetcher).toHaveBeenCalledTimes(3);
    // Too short to know where the first batch ends: nothing is translated early.
    expect(await service.preview(srt(100), config, { scope: request.scope })).toBeUndefined();
    expect(fetcher).toHaveBeenCalledTimes(3);
  });
});

