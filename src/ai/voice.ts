/**
 * Voice pitch per subtitle line (2026-12-09, self-hosted servers only, VOICE_GENDER=true). The video's audio is heard
 * once (video-sync/voice-pitch.ts) as a pitch track; this lines the subtitle up with it and calls each single-speaker
 * line's voice low (almost always a man) or high (a woman or a child). Text cannot tell who speaks "I'm sorry"; the voice
 * can. It says nothing about who is addressed.
 */
import type { AICue } from './subtitles.js';

/** f0 in Hz per frame of `step` seconds; 0 = no voice in that frame. */
export interface VoiceTrack { step: number; f0: ArrayLike<number> }

/** Below LOW_HZ a voice is low, above HIGH_HZ high; between, no call (adult ranges meet around 150–180 Hz). */
export const LOW_HZ = 150, HIGH_HZ = 180;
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
    if (twoSpeakers(cue.text)) continue;
    const from = cue.start / 1000 * placed.ratio + placed.offset + 0.15, to = cue.end / 1000 * placed.ratio + placed.offset - 0.1;
    const values: number[] = [];
    for (let i = Math.max(0, Math.floor(from / step)); i < Math.min(n, Math.ceil(to / step)); i++) if (track.f0[i]! > 0) values.push(track.f0[i]!);
    if (values.length * step < MIN_VOICED_SECONDS) continue;
    values.sort((a, b) => a - b);
    const median = values[values.length >> 1]!;
    if (median < LOW_HZ) out.set(cue.id, 'low'); else if (median > HIGH_HZ) out.set(cue.id, 'high');
  }
  return out;
}
