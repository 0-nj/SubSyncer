// 2026-12-09 follow-up: voice pitch (self-hosted), speaker map, conversation flips, second hint file, title check.
import { describe, expect, it } from 'vitest';
import { conversationFlips, titleProblems, voiceProblems, arabicProblems } from '../src/ai/arabic-qa.js';
import { cueVoices, voiceAlignment, type VoiceTrack } from '../src/ai/voice.js';
import { framePitch, pitchTracker, VOICE_RATE } from '../src/video-sync/voice-pitch.js';
import { cardSpeakers, parseShowCard } from '../src/ai/show-card.js';
import { translateBatch } from '../src/ai/provider.js';
import { pickOracle } from '../src/ai/oracle.js';
import type { AICue } from '../src/ai/subtitles.js';

const cue = (id: number, startSeconds: number, text: string, length = 2): AICue => ({ id, start: startSeconds * 1000, end: (startSeconds + length) * 1000, text });
const orText = (content: string) => Response.json({ choices: [{ finish_reason: 'stop', message: { content } }] });
const config = { provider: 'openrouter' as const, apiKey: 'k', model: 'test/voice-model', sourceLanguage: 'en', targetLanguage: 'ar' };

describe('voice pitch', () => {
  const tone = (hz: number, seconds: number, harmonics = true) => Float32Array.from({ length: Math.round(seconds * VOICE_RATE) }, (_, i) => {
    const t = i / VOICE_RATE; return 0.3 * Math.sin(2 * Math.PI * hz * t) + (harmonics ? 0.2 * Math.sin(4 * Math.PI * hz * t) + 0.1 * Math.sin(6 * Math.PI * hz * t) : 0);
  });
  it('reads a man\'s and a woman\'s pitch, not an octave off, and silence as no voice', () => {
    for (const hz of [110, 130, 210, 240]) expect(Math.abs(framePitch(tone(hz, 0.1), 0) - hz)).toBeLessThan(hz * 0.04);
    expect(framePitch(new Float32Array(800), 0)).toBe(0);
  });
  it('tracks a stream in pieces at 20 ms a frame', () => {
    const tracker = pitchTracker(), all = tone(220, 2);
    for (let i = 0; i < all.length; i += 1234) tracker.push(all.subarray(i, i + 1234));
    const track = tracker.end();
    expect(track.step).toBe(0.02);
    expect(track.f0.length).toBeGreaterThan(90);
    expect(Math.abs(track.f0[50]! - 220)).toBeLessThan(10);
  });
  // a minute of audio: a woman speaks at 10–12 s and 30–32 s, a man at 20–22 s and 40–42 s; the subtitle is 3 s late
  const f0 = new Uint16Array(3000), voiced = (from: number, to: number, hz: number) => { for (let i = from / 0.02; i < to / 0.02; i++) f0[i] = hz; };
  voiced(10, 12, 220); voiced(30, 32, 230); voiced(20, 22, 115); voiced(40, 42, 120); voiced(50, 52, 165);
  const track: VoiceTrack = { step: 0.02, f0 };
  const cues = [cue(1, 13, 'I am sorry.'), cue(2, 23, 'Why?'), cue(3, 33, 'Because.'), cue(4, 43, 'Fine.'), cue(5, 53, 'Maybe.'), cue(6, 33, '- You?\n- Me.')];
  it('lines the subtitle up with the voices and calls each line low or high', () => {
    expect(voiceAlignment(cues, track)).toEqual({ ratio: 1, offset: -3 });
    const voices = cueVoices(cues, track);
    expect(voices.get(1)).toBe('high'); expect(voices.get(3)).toBe('high');
    expect(voices.get(2)).toBe('low'); expect(voices.get(4)).toBe('low');
    // between the ranges: no call; two speakers: no call
    expect(voices.has(5)).toBe(false); expect(voices.has(6)).toBe(false);
  });
  it('lines up a busy mix where only part of each line is heard as voice', () => {
    // 5.1 mix: 15% of each line voiced, and scattered voicing elsewhere (music, effects)
    const sparse = new Uint16Array(6000);
    for (let i = 0; i < sparse.length; i += 97) sparse[i] = 140;
    const lines = Array.from({ length: 30 }, (_, k) => cue(k + 1, 5 + k * 3.7, 'Line.'));
    for (const line of lines) for (let i = (line.start / 1000 + 2) / 0.02; i < (line.end / 1000 + 2) / 0.02; i += 7) sparse[Math.round(i)] = 120;
    expect(voiceAlignment(lines, { step: 0.02, f0: sparse })).toEqual({ ratio: 1, offset: 2 });
  });
  it('gives nothing when the audio does not fit the subtitle', () => {
    expect(cueVoices(cues, { step: 0.02, f0: new Uint16Array(3000) }).size).toBe(0);
  });
  it('flags a high voice speaking as a man for the quality pass', () => {
    expect(voiceProblems('high', 'm>f')).toHaveLength(1);
    expect(voiceProblems('low', 'f>m')).toHaveLength(1);
    expect(voiceProblems('high', 'f>m')).toEqual([]);
    expect(voiceProblems(undefined, 'm>f')).toEqual([]);
  });
});

describe('conversation flips', () => {
  const lines = [cue(1, 0, 'Did you plant it?', 1.5), cue(2, 2, 'No.', 1), cue(3, 3.5, 'You did.', 1), cue(4, 20, 'Later.', 1)];
  it('flags a line that is neither the same speaker again nor the reply', () => {
    const flips = conversationFlips(lines, new Map([[1, 'm>f'], [2, 'f>m'], [3, 'm>m'], [4, 'f>f']]));
    expect([...flips.keys()]).toEqual([3]);
    expect(flips.get(3)).toContain('m>f');
  });
  it('accepts replies, repeats, unknown genders and a pause', () => {
    expect(conversationFlips(lines, new Map([[1, 'm>f'], [2, 'f>m'], [3, 'm>f'], [4, 'm>m']])).size).toBe(0);
    expect(conversationFlips(lines, new Map([[1, 'm>f'], [2, '?>m'], [3, 'p>m']])).size).toBe(0);
  });
});

describe('on-screen text is dialogue', () => {
  it('does not accept an sdh skip for a plain sentence', async () => {
    const { plainSentenceCue } = await import('../src/ai/provider.js');
    expect(plainSentenceCue('No evidence of the dog\nknown as Moppel in the apartment')).toBe(true);
    expect(plainSentenceCue('[door slams]')).toBe(false);
    expect(plainSentenceCue('HORN BLARES')).toBe(false);
    expect(plainSentenceCue('Swan Lake\nby Tchaikovsky')).toBe(false);
    expect(plainSentenceCue('MARTHA: (on tape) we have to go now')).toBe(false);
    const bodies: any[] = [];
    const fetcher = (async (_u: string, init: RequestInit) => { const body = JSON.parse(String(init.body)); bodies.push(body);
      return orText(JSON.stringify({ translations: bodies.length === 1 ? [{ id: 1, text: '', skip: 'sdh' }] : [{ id: 1, text: 'لا دليل على وجود الكلب' }] })); }) as unknown as typeof fetch;
    const out = await translateBatch([cue(1, 1, 'No evidence of the dog known as Moppel.')], config, { fetch: fetcher, sleep: async () => {} });
    expect(out).toEqual(['لا دليل على وجود الكلب']);
    expect(bodies[0].messages[0].content).toContain('it is never "sdh"');
  });
});

describe('title words', () => {
  it('wants آنسة for "Miss Name"', () => {
    expect(titleProblems('Miss Akhmedova?', 'آنية أحمدوفا؟')).toHaveLength(1);
    expect(titleProblems('Miss Akhmedova?', 'آنسة أحمدوفا؟')).toEqual([]);
    expect(titleProblems('I miss you.', 'أفتقدك')).toEqual([]);
    expect(arabicProblems('Mr. Bauman is here.', 'باومان هنا')).toEqual([expect.stringContaining('السيد')]);
  });
});

describe('speaker map', () => {
  const card = parseShowCard(JSON.stringify({ characters: [{ name: 'Martha', gender: 'f', sure: 'high' }, { name: 'Aaron', gender: 'm', sure: 'high' }, { name: 'Voice', gender: 'm', sure: 'low' }],
    speakers: '259:1>2; 260:2>1;261:1>g;262:0>3;263:2>2;264:9>1;265:?>1;bad' }))!;
  it('reads "id:S>A" and drops impossible rows', () => {
    expect([...card.speakers!.entries()]).toEqual([[259, [1, 2]], [260, [2, 1]], [261, [1, -1]], [262, [0, 3]], [265, [-2, 1]]]);
    expect(cardSpeakers(card, new Set([265])).get(265)).toBe('unknown → Martha (f)');
  });
  it('writes each line\'s "who" with sure genders only', () => {
    const who = cardSpeakers(card, new Set([259, 261, 262]));
    expect(who.get(259)).toBe('Martha (f) → Aaron (m)');
    expect(who.get(261)).toBe('Martha (f) → a group');
    expect(who.get(262)).toBe('someone else → Voice');
    expect(who.has(260)).toBe(false);
  });
  it('sends who and voice with the cue and explains them in the prompt', async () => {
    let body: any;
    const fetcher = (async (_u: string, init: RequestInit) => { body = JSON.parse(String(init.body)); return orText(JSON.stringify({ translations: [{ id: 1, text: 'آسفة' }] })); }) as unknown as typeof fetch;
    await translateBatch([{ ...cue(1, 1, "I'm sorry."), who: 'Martha (f) → Aaron (m)', voice: 'high' }], config, { fetch: fetcher, sleep: async () => {} });
    const input = JSON.parse(body.messages[1].content);
    expect(input.cues[0]).toMatchObject({ who: 'Martha (f) → Aaron (m)', voice: 'high' });
    expect(body.messages[0].content).toContain('"voice"');
    expect(body.messages[0].content).toContain('never add to a line a word');
  });
});

describe('second hint file', () => {
  const source = Array.from({ length: 40 }, (_, i) => cue(i + 1, i * 4, i % 2 ? 'Are you ready?' : 'Did you see it?'));
  it('fills lines the first file has no hint for from the next one that lines up', () => {
    const ru = source.map((c, i) => ({ ...c, text: i % 2 ? 'Ты готова?' : 'Шум.' })).filter((_, i) => i % 4 !== 1);
    const hr = source.map((c, i) => ({ ...c, text: i % 2 ? 'Jesi li spremna?' : 'Jesi li vidjela?' }));
    const picked = pickOracle(source, [{ language: 'ru', subtitle: JSON.stringify(ru) }, { language: 'hr', subtitle: JSON.stringify(hr) }], t => JSON.parse(t))!;
    expect(picked.used).toEqual(['ru', 'hr']);
    expect(picked.hints.get(4)).toBe('Ты готова?');
    expect(picked.hints.get(2)).toBe('Jesi li spremna?');
  });
});
