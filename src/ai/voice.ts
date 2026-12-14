/**
 * Voice pitch per subtitle line (2026-12-09, self-hosted servers only, VOICE_GENDER=true). The video's audio is heard
 * once (video-sync/voice-pitch.ts) as a pitch track; this lines the subtitle up with it and calls each single-speaker
 * line's voice low (almost always a man) or high (a woman or a child). Text cannot tell who speaks "I'm sorry"; the voice
 * can. It says nothing about who is addressed.
 */
import type { AICue } from './subtitles.js';

/** f0 in Hz per frame of `step` seconds; 0 = no voice in that frame. */
export interface VoiceTrack { step: number; f0: ArrayLike<number> }

/** Below LOW_HZ a voice is low, above HIGH_HZ high; between, no call. Read from the centre channel (voice-pitch.ts), calm
 *  men sat at 85–135 Hz and most women at 175–240 Hz in The Day of the Jackal S01E03/E05 (2026-12-14, 387 lines with a
 *  known speaker); women with low voices (135–150 Hz) are the band left uncalled. */
export const LOW_HZ = 135, HIGH_HZ = 165;
/** A line whose pitch spreads wider than this (upper quartile over lower) is shouted, sung or two voices: no call. Men
 *  shouting read 200–300 Hz (Paul S01E05 172–269 Hz), so a spread line is not trusted either way. */
const MAX_SPREAD = 1.4;
/** Shouted lines and song lyrics: the pitch is not the speaking voice. */
const NO_CALL = /!|[♪#*]/;
/** Voiced time a line needs before its voice is called. */
const MIN_VOICED_SECONDS = 0.3;
const RATIOS = [1, 25 / (24000 / 1001), (24000 / 1001) / 25];

const twoSpeakers = (text: string) => text.split('\n').filter(line => /^\s*(?:<[^<>]*>)*\s*[-–]/.test(line)).length >= 2;

/**
 * The subtitle may be timed for another release: the offset (±60 s) and frame-rate ratio that put the most cue time on
 * voiced audio; undefined when no placement stands out from the rest (music video, wrong file).
 * MIN_PLACED_VOICED is low on purpose: in a 5.1 mix with music and effects the tracker hears a voice in only 10–20% of
 * the cue time (From S04E10 AMZN, 2026-12-14: 0.147 at the right offset, median 0.102); standing out is what counts.
 */
const MIN_PLACED_VOICED = 0.1, MIN_STAND_OUT = 1.3;
export function voiceAlignment(cues: Array<Pick<AICue, 'start' | 'end'>>, track: VoiceTrack): { ratio: number; offset: number } | undefined {
  const n = track.f0.length, step = track.step;
  if (n < 100 || !cues.length || !(step > 0)) return undefined;
  const prefix = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) prefix[i + 1] = prefix[i]! + (track.f0[i]! > 0 ? 1 : 0);
  const voiced = (from: number, to: number) => { const a = Math.max(0, Math.min(n, Math.floor(from / step))), b = Math.max(0, Math.min(n, Math.ceil(to / step))); return b > a ? (prefix[b]! - prefix[a]!) / (b - a) : 0; };
  let best: { ratio: number; offset: number; score: number } | undefined;
  const scores: number[] = [];
  for (const ratio of RATIOS) for (let offset = -60; offset <= 60.0001; offset += 0.2) {
    let score = 0;
    for (const cue of cues) score += voiced(cue.start / 1000 * ratio + offset, cue.end / 1000 * ratio + offset);
    score /= cues.length; scores.push(score);
    if (!best || score > best.score) best = { ratio, offset: Math.round(offset * 10) / 10, score };
  }
  scores.sort((a, b) => a - b);
  const median = scores[scores.length >> 1]!;
  return best && best.score >= MIN_PLACED_VOICED && best.score >= median * MIN_STAND_OUT ? { ratio: best.ratio, offset: best.offset } : undefined;
}

/** cue id → low/high for single-speaker lines with enough voiced audio and a clear pitch. */
export function cueVoices(cues: AICue[], track: VoiceTrack): Map<number, 'low' | 'high'> {
  const out = new Map<number, 'low' | 'high'>();
  const placed = voiceAlignment(cues, track);
  if (!placed) return out;
  const n = track.f0.length, step = track.step;
  for (const cue of cues) {
    if (twoSpeakers(cue.text) || NO_CALL.test(cue.text.replace(/<[^<>]*>/g, ''))) continue;
    const from = cue.start / 1000 * placed.ratio + placed.offset + 0.15, to = cue.end / 1000 * placed.ratio + placed.offset - 0.1;
    const values: number[] = [];
    for (let i = Math.max(0, Math.floor(from / step)); i < Math.min(n, Math.ceil(to / step)); i++) if (track.f0[i]! > 0) values.push(track.f0[i]!);
    if (values.length * step < MIN_VOICED_SECONDS) continue;
    values.sort((a, b) => a - b);
    const median = values[values.length >> 1]!, low = values[values.length >> 2]!, high = values[(values.length * 3) >> 2]!;
    if (low > 0 && high / low > MAX_SPREAD) continue;
    if (median < LOW_HZ) out.set(cue.id, 'low'); else if (median > HIGH_HZ) out.set(cue.id, 'high');
  }
  return out;
}

/**
 * Arabic shows the speaker's own gender only in what the speaker says about themself (أنا متأكد / متأكدة, كنت خائفاً /
 * خائفة): an English line in the first person with "am/was/feel/be…". Elsewhere a speaker's voice changes nothing in the
 * Arabic, and sent anyway the model took it for the addressee's (2026-12-14, Jackal S01E05: a woman's voice made her
 * husband عملكِ). English sources only.
 */
const SPEAKER_SHOWS = /\b(?:I'?m|I am|I was|I wasn'?t|am I|was I|I'?ve been|I have been|I'?ll be|I will be|I'?d be|I would be|I feel|I felt|I get|I got|I became|I become|I seem|I look|I sound|I ain'?t|I'?m not)\b/i;
export const speakerShows = (text: string) => SPEAKER_SHOWS.test(text.replace(/<[^<>]*>/g, ' '));
const YOU = /\b(?:you|your|yours|yourself|ya)\b/i;
const YOU_MANY = /\b(?:you guys|you two|you three|you all|all of you|y'?all|yourselves|both of you|(?:two|three|four|rest|each|any|some|none) of you|you lot|you people|everyone|everybody|ladies and gentlemen|passengers)\b/i;
/** The neighbour's voice is taken as the person addressed when the two lines are this close and the voices differ. */
const ANSWER_GAP_MS = 2000;

/**
 * What the model is told (English sources): the speaker's voice only on lines where Arabic shows the speaker's gender,
 * and on a line that says "you" to one person, the voice of the line just before or after when the two voices differ (a
 * man and a woman in a back-and-forth): probably the person addressed. Measured on Jackal S01E03/E05 against reviewers'
 * speaker names: 13 of 14 right; a wider window (any other voice within 8 s) was right only 30 of 37, under what the
 * model gets alone, so it is not used.
 */
export function voiceHints(cues: AICue[], calls: Map<number, 'low' | 'high'>, sourceLanguage?: string): { voices: Map<number, 'low' | 'high'>; to: Map<number, 'low' | 'high'> } {
  const voices = new Map<number, 'low' | 'high'>(), to = new Map<number, 'low' | 'high'>();
  if (!calls.size || (sourceLanguage && !/^en(?:-|$)/i.test(sourceLanguage))) return { voices, to };
  cues.forEach((cue, index) => {
    const own = calls.get(cue.id);
    if (!own) return;
    if (speakerShows(cue.text)) voices.set(cue.id, own);
    if (!YOU.test(cue.text) || YOU_MANY.test(cue.text) || twoSpeakers(cue.text)) return;
    for (const other of [cues[index - 1], cues[index + 1]]) {
      if (!other) continue;
      const gap = other.start < cue.start ? cue.start - other.end : other.start - cue.end, theirs = calls.get(other.id);
      if (gap <= ANSWER_GAP_MS && theirs && theirs !== own) { to.set(cue.id, theirs); break; }
    }
  });
  return { voices, to };
}
