import { arabicRtl } from './rtl.js';
import { convertSubtitle } from './formats.js';
import { isAssContent } from './timestamps.js';

/** What a player gets, right-to-left lines kept right to left. A styled (ASS/SSA) file keeps its styling unless the
 *  install turned on "Convert styled subtitles to SRT" (`convert`, the `s` link flag): SRT-only players (webOS,
 *  ExoPlayer) show nothing for ASS, styled players keep positions, fonts and signs. Off by default (owner 2026-12-02).
 *  A file the converter cannot read is sent as it is. */
export function playerBody(body: string, convert = false): string {
  let out = body;
  if (convert && isAssContent(body)) try { out = convertSubtitle(body).content; } catch { /* sent as it came */ }
  return arabicRtl(out);
}
/** WebVTT starts with `WEBVTT` (after an optional BOM and blank space). */
export function isVttContent(body: string): boolean {
  return /^\uFEFF?\s*WEBVTT(?:[ \t]|\r?\n|$)/.test(body);
}
/** The file extension for what playerBody returns. */
export function subtitleExtension(body: string): 'ass' | 'vtt' | 'srt' {
  return isAssContent(body) ? 'ass' : isVttContent(body) ? 'vtt' : 'srt';
}
/** The content type for what playerBody returns. */
export function subtitleContentType(body: string): string {
  return { ass: 'text/x-ssa', vtt: 'text/vtt', srt: 'application/x-subrip' }[subtitleExtension(body)];
}
