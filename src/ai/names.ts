import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AICue } from './subtitles.js';

/**
 * The same character spelled the same way in every episode (AMS Localization's "carry-from" idea, MIT). After an
 * episode is translated, each cast name (from the TMDB list) is paired with the target-language word that appears in
 * nearly every line naming it and rarely elsewhere; the next episodes of that show get those spellings in their
 * prompt. One small file per show and language, shared by every install (names are not private); first spelling wins.
 */
export const MAX_SHOW_NAMES = 300;
const STOP = new Set('the and you your for not but are was his her she him they them this that with from have what when where who why how mr mrs ms miss sir dr'.split(' '));

/** Name words from "Walter White (m), Skyler White (f)": each first name and surname of three letters or more. */
export function nameWords(characters: string | undefined): string[] {
  const out = new Set<string>();
  for (const part of (characters ?? '').split(', ')) {
    const name = part.replace(/\s*\([mf]\)$/, '');
    for (const word of name.split(/[\s.-]+/)) if (/^\p{Lu}[\p{L}']{2,}$/u.test(word) && !STOP.has(word.toLowerCase())) out.add(word);
  }
  return [...out];
}

const DIACRITICS = /[ً-ٰٟـ]/g;
const PREFIX = /^(?:و|ف|ب|ل|ك|ال)(?=[ء-ي]{3,})/;
/** The words of a translated line, each also without one attached prefix (و ف ب ل ك ال). */
function variants(text: string): Set<string> {
  const out = new Set<string>();
  for (const raw of text.replace(/<[^<>]*>|\{[^{}]*\}/g, ' ').replace(DIACRITICS, '').split(/[^\p{L}]+/u)) {
    if (raw.length < 2) continue;
    out.add(raw);
    const bare = raw.replace(PREFIX, '');
    if (bare !== raw) out.add(bare);
  }
  return out;
}

/** English name word → its spelling in the translation, from lines that name it (at least two) and lines that do not. */
export function learnNames(words: string[], source: AICue[], translated: string[]): Record<string, string> {
  const learned: Record<string, string> = {};
  const lineWords = translated.map(variants);
  const total = new Map<string, number>();
  for (const set of lineWords) for (const w of set) total.set(w, (total.get(w) ?? 0) + 1);
  for (const name of words) {
    const re = new RegExp(`(?<![\\p{L}])${name}(?![\\p{L}])`, 'u');
    const lines = source.map((cue, i) => re.test(cue.text) ? i : -1).filter(i => i >= 0 && translated[i]?.trim());
    if (lines.length < 2) continue;
    const counts = new Map<string, number>();
    for (const i of lines) for (const w of lineWords[i]!) if (!/^[A-Za-z]/.test(w)) counts.set(w, (counts.get(w) ?? 0) + 1);
    let best: string | undefined, bestCount = 0;
    for (const [w, count] of counts) {
      if (count < Math.max(2, Math.ceil(lines.length * 0.6)) || count / total.get(w)! < 0.7) continue;
      if (count > bestCount || (count === bestCount && best !== undefined && w.length > best.length)) { best = w; bestCount = count; }
    }
    if (best) learned[name] = best;
  }
  return learned;
}

/** Series id (tt123) of an episode id (tt123:1:2); undefined for anything else. */
export function showOf(mediaId: string | undefined, mediaType: string | undefined): string | undefined {
  return mediaType === 'series' ? /^(tt\d{1,10}):\d+:\d+$/.exec(mediaId ?? '')?.[1] : undefined;
}

export class ShowNames {
  constructor(private readonly dir?: string) { if (dir) mkdirSync(dir, { recursive: true }); }
  private file(show: string, language: string) { return join(this.dir!, createHash('sha256').update(show + '|' + language).digest('hex').slice(0, 32) + '.json'); }
  get(show: string, language: string): Record<string, string> {
    if (!this.dir) return {};
    try { const data = JSON.parse(readFileSync(this.file(show, language), 'utf8')); return data && typeof data === 'object' && !Array.isArray(data) ? data : {}; } catch { return {}; }
  }
  /** Adds names not known yet; a known name keeps its first spelling. */
  remember(show: string, language: string, learned: Record<string, string>): void {
    if (!this.dir || !Object.keys(learned).length) return;
    const known = this.get(show, language);
    let changed = false;
    for (const [name, spelling] of Object.entries(learned)) if (!(name in known) && Object.keys(known).length < MAX_SHOW_NAMES && spelling.length <= 40) { known[name] = spelling; changed = true; }
    if (!changed) return;
    const target = this.file(show, language);
    try { writeFileSync(target + '.tmp', JSON.stringify(known)); renameSync(target + '.tmp', target); } catch { /* best effort */ }
  }
}
/** Known spellings for the names that occur in these lines: "Walter → والتر". */
export function namesIn(known: Record<string, string>, cues: Array<{ text: string }>): string[] {
  const text = cues.map(c => c.text).join(' ');
  return Object.entries(known).filter(([name]) => new RegExp(`(?<![\\p{L}])${name}(?![\\p{L}])`, 'u').test(text)).slice(0, 40).map(([name, spelling]) => `${name} → ${spelling}`);
}
