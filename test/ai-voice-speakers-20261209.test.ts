// 2026-12-09 follow-up: voice pitch (self-hosted), speaker map, conversation flips, second hint file, title check.
import { describe, expect, it } from 'vitest';
import { conversationFlips, titleProblems, voiceProblems, arabicProblems } from '../src/ai/arabic-qa.js';
import { cueVoices, speakerShows, voiceAlignment, voiceHints, type VoiceTrack } from '../src/ai/voice.js';
import { centre, framePitch, pitchTracker, VOICE_RATE } from '../src/video-sync/voice-pitch.js';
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
  it('marks a line said to exactly two people, and drops three or a pair that cannot be', () => {
    const pair = parseShowCard(JSON.stringify({ characters: [{ name: 'Eren', gender: 'm', sure: 'high' }, { name: 'Mikasa', gender: 'f', sure: 'high' }, { name: 'Hannes', gender: 'm', sure: 'high' }], speakers: '1:3>1+2;2:3>1+1;3:1>1+2;4:3>1+9;5:3>1+2+3;6:3>1' }))!;
    expect([...pair.speakers!.entries()]).toEqual([[1, [3, 1, 2]], [6, [3, 1]]]);
    expect(cardSpeakers(pair, new Set([1])).get(1)).toBe('Hannes (m) → two people: Eren (m) and Mikasa (f)');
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

// 2026-12-14 Jackal S01E03/E05 retest: centre channel, no call on shouts/songs/wide spread, speaker voice only where Arabic
// shows it, the answering voice as the likely addressee.
describe('voice hints 2026-12-14', () => {
  const f0 = new Uint16Array(4000), set = (from: number, to: number, hz: (i: number) => number) => { for (let i = from / 0.02; i < to / 0.02; i++) f0[Math.round(i)] = hz(Math.round(i)); };
  const at = (id: number, s: number, text: string) => cue(id, s, text, 2);
  // a calm man (120 Hz), a woman (210 Hz), a woman with a low voice (145 Hz), a man shouting (170–290 Hz), a song at 220 Hz
  set(10, 12, () => 120); set(13, 15, () => 210); set(20, 22, () => 145); set(30, 32, i => i % 2 ? 170 : 290); set(40, 42, () => 220); set(50, 52, () => 220); set(53, 55, () => 115);
  for (let s = 60; s < 79; s += 3) set(s, s + 2, () => (s / 3) % 2 ? 118 : 215);
  const lines = [at(1, 10, "I'm sure he left."), at(2, 13, 'Did you see him?'), at(3, 20, 'Hello.'), at(4, 30, 'What have you done'), at(5, 40, '<i>♪ Trust in me ♪</i>'), at(6, 50, 'Stop that now!'), at(7, 53, 'Are you coming?'),
    ...Array.from({ length: 7 }, (_, k) => at(8 + k, 60 + k * 3, k % 2 ? 'Fine.' : 'Right.'))];
  const track: VoiceTrack = { step: 0.02, f0 };
  it('calls calm voices, leaves a low woman, a shout, a song and an exclamation uncalled', () => {
    const calls = cueVoices(lines, track);
    expect(calls.get(1)).toBe('low'); expect(calls.get(2)).toBe('high'); expect(calls.get(7)).toBe('low');
    for (const id of [3, 4, 5, 6]) expect(calls.has(id)).toBe(false);
  });
  it('gives the speaker voice only where Arabic shows it, and the answering voice as addressee', () => {
    const { voices, to } = voiceHints(lines, cueVoices(lines, track), 'en');
    expect([...voices.keys()]).toEqual([1]);
    expect(to.get(2)).toBe('low');                // a woman asks right after the man spoke
    expect(to.has(7)).toBe(false);                // the line before is 1 s away but uncalled (the "!" line)
    expect(voiceHints(lines, cueVoices(lines, track), 'es').voices.size).toBe(0);
  });
  it('does not guess the addressee of a line to many people or of the same voice', () => {
    const two = [at(1, 10, 'Hello.'), at(2, 13, 'Are you two ready?'), at(3, 53, 'Hi.'), at(4, 55.5, 'Did you eat?'), at(5, 70, 'So?'), at(6, 72.5, 'the two of you do five years.')];
    const calls = new Map<number, 'low' | 'high'>([[1, 'low'], [2, 'high'], [3, 'low'], [4, 'low'], [5, 'low'], [6, 'high']]);
    expect(voiceHints(two, calls, 'en').to.size).toBe(0);
  });
  it('knows first-person lines and surround layouts', () => {
    expect(speakerShows("I'm so sorry.")).toBe(true); expect(speakerShows('<i>I was scared</i>')).toBe(true); expect(speakerShows('Tell me.')).toBe(false);
    expect(centre({ channels: 6, channel_layout: '5.1(side)' })).toBe(true); expect(centre({ channels: 2, channel_layout: 'stereo' })).toBe(false);
    expect(centre({ channels: 6 })).toBe(true); expect(centre({ channels: 3, channel_layout: '2.1' })).toBe(false);
  });
  it('asks for a second look when "you" goes against the answering voice', () => {
    expect(voiceProblems(undefined, 'f>m', 'high')).toHaveLength(1);
    expect(voiceProblems(undefined, 'm>f', 'low')).toHaveLength(1);
    expect(voiceProblems(undefined, 'm>f', 'high')).toEqual([]);
  });
  it('sends voice and to on the cues the model sees', async () => {
    let body = '';
    const fetch = async (_url: string | URL | Request, init?: RequestInit) => { body = String(init?.body); return orText(JSON.stringify({ cues: [{ id: 1, text: 'هل أنتَ قادم؟', g: 'f>m' }] })); };
    await translateBatch([{ ...cue(1, 1, 'Are you coming?'), to: 'low' }], config, { fetch: fetch as typeof globalThis.fetch }).catch(() => undefined);
    expect(body).toContain('\\"to\\":\\"low\\"');
  });
});

