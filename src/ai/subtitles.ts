import {normalizeSubtitle} from '../shift/formats.js';
import { createHash } from 'node:crypto';

export const MAX_SUBTITLE_BYTES = 2_000_000;
export const MAX_CUES = 12_000;
export interface AICue { id: number; start: number; end: number; text: string; /** Same moment in a Hebrew/Polish/Russian/Ukrainian/Croatian/Serbian/Czech subtitle (gender and number only; see oracle.ts). Never stored. */ hint?: string;
  /** The voice heard during the line, low or high (voice.ts; self-hosted servers only). Never stored. */ voice?: 'low' | 'high';
  /** The voice of the line answered or answering, probably the person addressed (voice.ts voiceHints). Never stored. */ to?: 'low' | 'high';
  /** Who speaks to whom, from the show card's speaker map: "Martha (f) → Aaron (m)". Never stored. */ who?: string }
export const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');

function time(value: string): number {
  const parts = value.replace(',', '.').split(':');
  const seconds = Number(parts.pop());
  const minutes = Number(parts.pop());
  const hours = parts.length ? Number(parts.pop()) : 0;
  if (!Number.isFinite(seconds) || seconds >= 60 || minutes >= 60 || hours > 99) throw Error('Invalid subtitle timestamp');
  return Math.round((hours * 3600 + minutes * 60 + seconds) * 1000);
}

/** One damaged block costs that block, not the file: an empty cue, a lone number, a cast list between cues, or a
 *  banner with a one-digit time field (tvsubtitles.net's "00:00:0,500") failed 517 of 3,687 cached subtitles (2026-11-13).
 *  Text after a blank line inside a cue (one or two lines, no timing) stays with that cue. A file that is more than
 *  a tenth damaged is still refused: that is a broken file, not a stray block. */
export function parseAISubtitles(content: string): AICue[] {
  if (Buffer.byteLength(content) > MAX_SUBTITLE_BYTES) throw Error('Subtitle exceeds 2 MB limit');
  content=normalizeSubtitle(content);
  const normalized = content.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim();
  const vtt = /^WEBVTT(?:\s|$)/.test(normalized);
  const blocks = normalized.split(/\n[ \t]*\n/);
  const cues: AICue[] = [];
  let damaged = 0, timingDamaged = 0;
  for (let index = 0; index < blocks.length; index++) {
    const block = blocks[index]!;
    if (vtt && index === 0 && /^WEBVTT(?:\s|$)/.test(block)) continue;
    if (vtt && /^(?:NOTE(?:\s|$)|STYLE(?:\s|$)|REGION(?:\s|$))/.test(block)) continue;
    const lines = block.split('\n');
    const timingIndex = lines.findIndex(line => line.includes('-->'));
    if (timingIndex < 0) {
      const last = cues.at(-1), text = block.trim();
      if (last && lines.length <= 2 && !/^\d+$/.test(text) && !text.includes('\u0000') && Buffer.byteLength(last.text + text) <= 24_000) last.text += '\n' + text;
      else damaged++;
      continue;
    }
    const match = /^\s*((?:\d{1,2}:)?\d{1,2}:\d{1,2}[.,]\d{1,3})\s+-->\s+((?:\d{1,2}:)?\d{1,2}:\d{1,2}[.,]\d{1,3})(?:[ \t]+[^\n]*)?\s*$/.exec(lines[timingIndex]!);
    let start = NaN, end = NaN;
    try { if (match) { start = time(match[1]!); end = time(match[2]!); } } catch {}
    if (!match || !Number.isFinite(start) || !Number.isFinite(end)) { damaged++; timingDamaged++; continue; }
    const text = lines.slice(timingIndex + 1).join('\n').trim();
    if (!text || end <= start || text.includes('\u0000')) { damaged++; continue; }
    if (Buffer.byteLength(text) > 24_000) throw Error('Subtitle cue is too large');
    cues.push({ id: cues.length + 1, start, end, text });
    if (cues.length > MAX_CUES) throw Error('Subtitle exceeds cue limit');
  }
  if (!cues.length) throw Error(damaged ? (timingDamaged ? 'Malformed subtitle timing' : 'Malformed subtitle cue') : 'No subtitle dialogue cues');
  if (damaged > Math.max(3, cues.length * 0.1)) throw Error(timingDamaged > damaged / 2 ? 'Malformed subtitle timing' : 'Malformed subtitle cue');
  return cues;
}

function formatTime(ms: number): string {
  const pad = (value: number, width = 2) => String(value).padStart(width, '0');
  return `${pad(Math.floor(ms / 3600000))}:${pad(Math.floor(ms / 60000) % 60)}:${pad(Math.floor(ms / 1000) % 60)},${pad(ms % 1000, 3)}`;
}
export function renderAISrt(cues: AICue[]): string {
  const srt = cues.map((cue, index) => `${index + 1}\n${formatTime(cue.start)} --> ${formatTime(cue.end)}\n${cue.text}`).join('\n\n') + '\n';
  if (Buffer.byteLength(srt) > MAX_SUBTITLE_BYTES) throw Error('Translated subtitle exceeds 2 MB limit');
  return srt;
}
export function timingHash(cues: AICue[]): string {
  return sha256(JSON.stringify(cues.map(cue => [cue.start, cue.end])));
}
