// 2026-12-09: Hebrew-first hint chain, gender from names, and the Pass 0 show card (Honey S01E05 report follow-up).
import { validateAIConfig } from '../src/ai-config.js';
import { describe, expect, it } from 'vitest';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AI_PROMPT_VERSION, translateBatch } from '../src/ai/provider.js';
import { ORACLE_LANGUAGES, pickOracle } from '../src/ai/oracle.js';
import { cardDialogue, cardText, mergeCharacters, mergeNames, parseShowCard, showCard } from '../src/ai/show-card.js';
import { AITranslationService, batches, partCues, partsAtOnce } from '../src/ai/service.js';
import type { AICue } from '../src/ai/subtitles.js';

const cue = (id: number, startSeconds: number, text: string): AICue => ({ id, start: startSeconds * 1000, end: startSeconds * 1000 + 1500, text });
const orText = (content: string) => Response.json({ choices: [{ finish_reason: 'stop', message: { content } }] });
const config = { provider: 'openrouter' as const, apiKey: 'k', model: 'test/card-model', sourceLanguage: 'en', targetLanguage: 'ar' };
const CARD = { characters: [
  { name: 'Kamilla Akhmedova', arabic: 'كاميلا أحمدوفا', gender: 'f', sure: 'high', evidence: '#141 "she is my fiancée"', role: "Mikhail's fiancée" },
  { name: 'Mikhail', arabic: 'ميخائيل', gender: 'm', sure: 'high', role: 'groom' },
  { name: 'Dana', gender: 'f', sure: 'medium' },
  { name: 'Alex', gender: 'm', sure: 'low' },
  { name: 'Martha', arabic: 'مارثا', gender: 'm', sure: 'high' },
], relationships: ['Mikhail and Kamilla are engaged'], notes: ['The bar scene is all women'] };

describe('hint languages', () => {
  it('asks Hebrew first, then the Slavic past-tense languages, and no longer Spanish or Portuguese', () => {
    expect([...ORACLE_LANGUAGES]).toEqual(['he', 'pl', 'ru', 'uk', 'hr', 'sr', 'cs']);
  });
  const source = Array.from({ length: 40 }, (_, i) => cue(i + 1, i * 4, i % 2 ? 'Are you ready?' : 'The car is outside.'));
  const aligned = Array.from({ length: 40 }, (_, i) => cue(i + 1, i * 4, i % 2 ? 'את מוכנה?' : 'המכונית בחוץ.'));
  const polish = Array.from({ length: 40 }, (_, i) => cue(i + 1, i * 4, i % 2 ? 'Jesteś gotowa?' : 'Samochód stoi.'));
  const otherRelease = Array.from({ length: 40 }, (_, i) => cue(i + 1, (i * 37) % 160 + 0.13 * i, 'x'));
  const parse = (text: string) => JSON.parse(text) as AICue[];
  it('takes the first file that lines up and moves past one that does not', () => {
    const picked = pickOracle(source, [{ language: 'he', subtitle: JSON.stringify(otherRelease) }, { language: 'pl', subtitle: JSON.stringify(polish) }, { language: 'ru', subtitle: JSON.stringify(aligned) }], parse)!;
    expect(picked.language).toBe('pl');
    expect(picked.tried).toEqual(['he', 'pl', 'ru']);
    expect(picked.used).toEqual(['pl', 'ru']);
    expect(picked.hints.get(2)).toBe('Jesteś gotowa?');
    expect(pickOracle(source, [{ language: 'he', subtitle: JSON.stringify(aligned) }], parse)!.hints.get(2)).toBe('את מוכנה?');
  });
  it('gives no hints when nothing lines up, and survives a broken file', () => {
    const none = pickOracle(source, [{ language: 'he', subtitle: JSON.stringify(otherRelease) }, { language: 'cs', subtitle: 'not json' }], parse)!;
    expect(none).toEqual({ language: '', hints: new Map(), tried: ['he', 'cs'] });
    expect(pickOracle(source, [], parse)).toBeUndefined();
  });
  it('service: a list of hint files, the aligned one used', async () => {
    let input: any;
    const fetcher = (async (_u: string, init: RequestInit) => { input = JSON.parse(JSON.parse(String(init.body)).messages[1].content); return orText(JSON.stringify({ translations: input.cues.map((c: any) => ({ id: c.id, text: 'جاهزة؟' })) })); }) as unknown as typeof fetch;
    const service = new AITranslationService({ cacheDir: await mkdtemp(join(tmpdir(), 'card-oracle-')), fetch: fetcher, sleep: async () => {} });
    const srt = (cues: AICue[]) => cues.map(c => { const t = (s: number) => `00:${String(Math.floor(s / 60)).padStart(2, '0')}:${String(Math.floor(s % 60)).padStart(2, '0')},${String(Math.round((s % 1) * 1000)).padStart(3, '0')}`; return `${c.id}\n${t(c.start / 1000)} --> ${t(c.start / 1000 + 1.5)}\n${c.text}`; }).join('\n\n') + '\n';
    await service.translate({ subtitle: srt(source.slice(0, 20)), config, scope: 's', oracle: [{ language: 'he', subtitle: srt(otherRelease.slice(0, 20)) }, { language: 'pl', subtitle: srt(polish.slice(0, 20)) }] });
    expect(input.cues.find((c: any) => c.id === 2).hint).toBe('Jesteś gotowa?');
  });
});

describe('the translation prompt', () => {
  const prompt = async () => {
    let system = '';
    const fetcher = (async (_u: string, init: RequestInit) => { system = JSON.parse(String(init.body)).messages[0].content; return orText(JSON.stringify({ translations: [{ id: 1, src: 'Hello', text: 'مرحبا' }] })); }) as unknown as typeof fetch;
    await translateBatch([cue(1, 1, 'Hello.')], config, { fetch: fetcher, sleep: async () => {}, context: { characters: 'Mikhail (m)', show: 'Kamilla (كاميلا): woman, high' } });
    return system;
  };
  it('tells gender from names for people the cast list leaves out, and reads the show card', async () => {
    const system = await prompt();
    expect(AI_PROMPT_VERSION).toMatch(/v10/);
    expect(system).not.toContain('anyone not listed has unknown gender');
    expect(system).toContain('Kamilla');
    expect(system).toContain('-ova/-eva/-ina are women');
    expect(system).toContain('context.show');
    expect(system).toContain('context.characters wins');
  });
  it('names the hint languages with their gender forms', async () => {
    const system = await prompt();
    expect(system).toContain('Hebrew, Polish, Russian, Ukrainian, Croatian, Serbian or Czech');
    expect(system).toContain('את / אתה');
    expect(system).toContain('rekla / rekao');
    expect(system).not.toContain('Spanish');
  });
  it('sends the card in context.show', async () => {
    let input: any;
    const fetcher = (async (_u: string, init: RequestInit) => { input = JSON.parse(JSON.parse(String(init.body)).messages[1].content); return orText(JSON.stringify({ translations: [{ id: 1, text: 'مرحبا' }] })); }) as unknown as typeof fetch;
    await translateBatch([cue(1, 1, 'Hello.')], config, { fetch: fetcher, sleep: async () => {}, context: { show: 'x'.repeat(3000) } });
    expect(input.context.show).toHaveLength(1500);
  });
});

describe('the show card', () => {
  it('reads a card and drops what is not one', () => {
    const card = parseShowCard('```json\n' + JSON.stringify(CARD) + '\n```')!;
    expect(card.characters).toHaveLength(5);
    expect(card.characters[0]).toMatchObject({ name: 'Kamilla Akhmedova', gender: 'f', sure: 'high', arabic: 'كاميلا أحمدوفا' });
    expect(parseShowCard(JSON.stringify({ characters: [{ name: 'X', gender: 'woman', sure: 'yes', arabic: 'Latin' }] }))!.characters[0]).toEqual({ name: 'X', gender: '?', sure: 'low' });
    expect(parseShowCard('{"translations":[]}')).toBeUndefined();
    expect(parseShowCard('nope')).toBeUndefined();
  });
  it('adds only sure genders the cast list lacks; the cast list wins', () => {
    const card = parseShowCard(JSON.stringify(CARD))!;
    expect(mergeCharacters('Martha Schmitt (f), Mikhail Petrov (m)', card)).toBe('Martha Schmitt (f), Mikhail Petrov (m), Kamilla Akhmedova (f)');
    expect(mergeCharacters(undefined, { characters: [], relationships: [], notes: [] })).toBeUndefined();
  });
  it('adds spellings word by word without overriding earlier episodes', () => {
    const card = parseShowCard(JSON.stringify(CARD))!;
    expect(mergeNames({ Mikhail: 'ميخايل' }, card)).toEqual({ Mikhail: 'ميخايل', Kamilla: 'كاميلا', Akhmedova: 'أحمدوفا', Martha: 'مارثا' });
  });
  it('writes a short card text and thins a very long episode', () => {
    const text = cardText(parseShowCard(JSON.stringify(CARD))!);
    expect(text).toContain("Kamilla Akhmedova (كاميلا أحمدوفا): woman, high; Mikhail's fiancée");
    expect(text).toContain('Alex: gender unknown');
    expect(text).toContain('Mikhail and Kamilla are engaged');
    const long = Array.from({ length: 3000 }, (_, i) => cue(i + 1, i, 'A rather long line of dialogue, said by Walter to someone.'));
    const dialogue = cardDialogue(long, new Map([[1, 'את יודעת?']]));
    expect(dialogue.length).toBeLessThanOrEqual(60_000);
    expect(dialogue.startsWith('1: A rather long line of dialogue, said by Walter to someone. [hint: addressee f]')).toBe(true);
  });
  it('sends the card only the lines about people, with what each hint settles', () => {
    const cues = [cue(1, 1, 'Chemicals.'), cue(2, 2, 'Walter, Junior...'), cue(3, 3, "I don't want him\ndicking you around."), cue(4, 4, 'Okay, see you.'), cue(5, 5, 'Fine.'), cue(6, 6, 'What?')];
    const hints = new Map([[4, 'אתה בא?'], [5, 'בסדר.']]);
    expect(cardDialogue(cues, hints, new Map([[6, 'high' as const]]))).toBe("2: Walter, Junior...\n3: I don't want him / dicking you around.\n4: Okay, see you. [hint: addressee m]\n6: What? [voice: high]");
    // a source in a script the patterns do not read is sent whole
    expect(cardDialogue([cue(1, 1, 'Привет.'), cue(2, 2, 'Пока.')])).toBe('1: Привет.\n2: Пока.');
    expect(cardDialogue([cue(1, 1, 'Chemicals.')])).toBe('');
  });
  it('asks once per subtitle and model, and gives nothing on a failure', async () => {
    let calls = 0;
    const ok = (async () => { calls++; return orText(JSON.stringify(CARD)); }) as unknown as typeof fetch;
    const cues = [cue(1, 1, 'Kamilla, she is my fiancée.')];
    expect((await showCard(cues, config, {}, { fetch: ok }))!.characters).toHaveLength(5);
    await showCard(cues, config, {}, { fetch: ok });
    expect(calls).toBe(1);
    const bad = (async () => new Response('busy', { status: 503 })) as unknown as typeof fetch;
    expect(await showCard([cue(1, 1, 'Other episode, Walter.')], config, {}, { fetch: bad })).toBeUndefined();
  });
  it('asks once more after an answer that is not a card', async () => {
    let calls = 0;
    const fetcher = (async () => orText(++calls === 1 ? '{"oops":' : JSON.stringify(CARD))) as unknown as typeof fetch;
    expect((await showCard([cue(1, 1, 'Retry episode, Walter.')], { ...config, model: 'test/retry-card' }, {}, { fetch: fetcher }))!.characters).toHaveLength(5);
    expect(calls).toBe(2);
    let refused = 0;
    const bad = (async () => { refused++; return new Response('no', { status: 401 }); }) as unknown as typeof fetch;
    expect(await showCard([cue(1, 1, 'Refused episode, Walter.')], { ...config, model: 'test/refused-card' }, {}, { fetch: bad })).toBeUndefined();
    expect(refused).toBe(1);
  });
  it('asks again with reasoning on when the model refuses to switch it off', async () => {
    const bodies: any[] = [];
    const fetcher = (async (_u: string, init: RequestInit) => { const body = JSON.parse(String(init.body)); bodies.push(body);
      return body.reasoning?.enabled === false ? Response.json({ error: { message: 'Reasoning is mandatory for this endpoint' } }, { status: 400 }) : orText(JSON.stringify(CARD)); }) as unknown as typeof fetch;
    const card = await showCard([cue(1, 1, 'Reasoning model, Walter.')], { ...config, model: 'test/reasoning-card' }, {}, { fetch: fetcher });
    expect(card!.characters).toHaveLength(5);
    expect(bodies.map(b => b.reasoning)).toEqual([{ enabled: false }, { effort: 'low' }]);
    // remembered: the next card for that model starts with reasoning on
    await showCard([cue(1, 1, 'Another episode, Walter.')], { ...config, model: 'test/reasoning-card' }, {}, { fetch: fetcher });
    expect(bodies[2].reasoning).toEqual({ effort: 'low' });
  });
  it('service: every part waits for the card and carries it and the merged cast; the parts then run side by side', async () => {
    const bodies: any[] = [];
    let carded = false, open = 0, most = 0;
    const fetcher = (async (_u: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)); bodies.push(body);
      if (body.messages[0].content.startsWith('You prepare a show card')) { await new Promise(resolve => setTimeout(resolve, 30)); carded = true; return orText(JSON.stringify(CARD)); }
      const input = JSON.parse(body.messages[1].content);
      expect(carded).toBe(true);
      most = Math.max(most, ++open); await new Promise(resolve => setTimeout(resolve, 20)); open--;
      return orText(JSON.stringify({ translations: input.cues.map((c: any) => ({ id: c.id, text: 'هي خطيبتي' })) }));
    }) as unknown as typeof fetch;
    const subtitle = Array.from({ length: 200 }, (_, i) => `${i + 1}\n00:${String(Math.floor(i * 3 / 60)).padStart(2, '0')}:${String(i * 3 % 60).padStart(2, '0')},000 --> 00:${String(Math.floor(i * 3 / 60)).padStart(2, '0')}:${String(i * 3 % 60).padStart(2, '0')},900\nKamilla is my fiancée, line ${i + 1}.\n`).join('\n');
    const service = new AITranslationService({ cacheDir: await mkdtemp(join(tmpdir(), 'card-service-')), fetch: fetcher, sleep: async () => {} });
    await service.translate({ subtitle, config: { ...config, model: 'test/card-service', showCard: true }, scope: 's', characters: 'Mikhail (m)' });
    const batches = bodies.filter(b => !b.messages[0].content.startsWith('You prepare a show card')).map(b => JSON.parse(b.messages[1].content));
    expect(bodies.filter(b => b.messages[0].content.startsWith('You prepare a show card'))).toHaveLength(1);
    expect(batches).toHaveLength(3);
    expect(most).toBe(3);
    expect(batches[0].context.show).toContain('Kamilla Akhmedova');
    expect(batches[1].context.show).toContain('Kamilla Akhmedova');
    expect(batches[1].context.characters).toBe('Mikhail (m), Kamilla Akhmedova (f), Martha (m)');
    expect(batches[1].context.names).toEqual(['Kamilla → كاميلا']);
  });
  it('service: no early opening when the show card is on (it would lack the card)', async () => {
    let calls = 0;
    const service = new AITranslationService({ cacheDir: await mkdtemp(join(tmpdir(), 'card-preview-')), fetch: (async () => { calls++; throw Error('no'); }) as any, sleep: async () => {} });
    const subtitle = Array.from({ length: 200 }, (_, i) => `${i + 1}\n00:${String(Math.floor(i * 3 / 60)).padStart(2, '0')}:${String(i * 3 % 60).padStart(2, '0')},000 --> 00:${String(Math.floor(i * 3 / 60)).padStart(2, '0')}:${String(i * 3 % 60).padStart(2, '0')},900\nLine ${i + 1}.\n`).join('\n');
    expect(await service.preview(subtitle, { ...config, showCard: true }, { scope: 's' })).toBeUndefined();
    expect(calls).toBe(0);
  });
  it('splits into even parts that end at a pause, by provider and thinking', () => {
    const cues = Array.from({ length: 277 }, (_, i) => ({ id: i + 1, start: i * 3000 + (i >= 58 ? 20_000 : 0), end: i * 3000 + 2500 + (i >= 58 ? 20_000 : 0), text: `Line ${i + 1}.` }));
    expect(partCues({ provider: 'openrouter', thinking: 'low' })).toBe(60);
    expect(partCues({ provider: 'openrouter' })).toBe(90);
    expect(partCues({ provider: 'gemini', thinking: 'high' })).toBe(175);
    const parts = batches(cues, 60);
    expect(parts).toHaveLength(5);
    expect(parts[0]).toHaveLength(58);
    expect(Math.max(...parts.map(p => p.length))).toBeLessThanOrEqual(70);
    expect(parts.flat()).toEqual(cues);
    expect([partsAtOnce({ provider: 'openrouter' }), partsAtOnce({ provider: 'compatible', baseUrl: 'http://192.168.1.2/v1' }), partsAtOnce({ provider: 'gemini' })]).toEqual([6, 2, 2]);
  });
  it('is off unless the install turns it on, and only for Arabic', async () => {
    const bodies: any[] = [];
    const fetcher = (async (_u: string, init: RequestInit) => { const body = JSON.parse(String(init.body)); bodies.push(body); const input = JSON.parse(body.messages[1].content); return orText(JSON.stringify({ translations: input.cues.map((c: any) => ({ id: c.id, text: 'هي خطيبتي' })) })); }) as unknown as typeof fetch;
    const subtitle = Array.from({ length: 200 }, (_, i) => `${i + 1}\n00:${String(Math.floor(i * 3 / 60)).padStart(2, '0')}:${String(i * 3 % 60).padStart(2, '0')},000 --> 00:${String(Math.floor(i * 3 / 60)).padStart(2, '0')}:${String(i * 3 % 60).padStart(2, '0')},900\nKamilla is my fiancée, line ${i + 1}.\n`).join('\n');
    const service = new AITranslationService({ cacheDir: await mkdtemp(join(tmpdir(), 'card-off-')), fetch: fetcher, sleep: async () => {} });
    await service.translate({ subtitle, config: { ...config, model: 'test/card-off' }, scope: 's' });
    expect(bodies.some(b => b.messages[0].content.startsWith('You prepare a show card'))).toBe(false);
    expect(validateAIConfig({ aiEnabled: true, aiProvider: 'openrouter', aiApiKey: 'k', aiModel: 'a/b' }, 'ar')!.showCard).toBeUndefined();
    expect(validateAIConfig({ aiEnabled: true, aiProvider: 'openrouter', aiApiKey: 'k', aiModel: 'a/b', aiShowCard: true }, 'ar')!.showCard).toBe(true);
    expect(validateAIConfig({ aiEnabled: true, aiProvider: 'openrouter', aiApiKey: 'k', aiModel: 'a/b', aiShowCard: true }, 'fr')!.showCard).toBeUndefined();
    expect(() => validateAIConfig({ aiEnabled: true, aiProvider: 'openrouter', aiApiKey: 'k', aiModel: 'a/b', aiShowCard: 'yes' }, 'ar')).toThrow();
  });
  it('service: no card for a job of one batch', async () => {
    const bodies: any[] = [];
    const fetcher = (async (_u: string, init: RequestInit) => { const body = JSON.parse(String(init.body)); bodies.push(body); const input = JSON.parse(body.messages[1].content); return orText(JSON.stringify({ translations: input.cues.map((c: any) => ({ id: c.id, text: 'هي خطيبتي' })) })); }) as unknown as typeof fetch;
    const service = new AITranslationService({ cacheDir: await mkdtemp(join(tmpdir(), 'card-one-')), fetch: fetcher, sleep: async () => {} });
    await service.translate({ subtitle: '1\n00:00:01,000 --> 00:00:02,000\nKamilla is my fiancée.\n', config: { ...config, model: 'test/card-one', showCard: true }, scope: 's' });
    expect(bodies).toHaveLength(1);
  });
  it('service: no card for a target other than Arabic', async () => {
    let calls = 0;
    const fetcher = (async (_u: string, init: RequestInit) => { calls++; const input = JSON.parse(JSON.parse(String(init.body)).messages[1].content); return orText(JSON.stringify({ translations: input.cues.map((c: any) => ({ id: c.id, text: 'Bonjour' })) })); }) as unknown as typeof fetch;
    const service = new AITranslationService({ cacheDir: await mkdtemp(join(tmpdir(), 'card-fr-')), fetch: fetcher, sleep: async () => {} });
    await service.translate({ subtitle: '1\n00:00:01,000 --> 00:00:02,000\nHello.\n', config: { ...config, targetLanguage: 'fr', showCard: true }, scope: 's' });
    expect(calls).toBe(1);
  });
});
