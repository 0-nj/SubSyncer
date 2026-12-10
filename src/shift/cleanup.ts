/** Cue-text cleanup (as in Bazarr): hearing-impaired tags, shouting capitals and OCR damage. */
import { isAssContent } from './timestamps.js';
import { repairMojibakeRuns } from './encoding.js';

/** Fully bracketed sound descriptions only; unbalanced brackets are left alone. One bounded class between the
 *  brackets (no `\s*` on either side of a class that also takes spaces), so a lone `(` plus a long run of spaces
 *  cannot backtrack. */
const BRACKETED = /[[(][^[\]()]{0,80}[\])]/g;

/** Lines longer than this are left as they are (as in arabic.ts): no real subtitle line is this long and every rule
 *  here is a per-line regex. */
const MAX_CLEAN_LINE = 2000;

/** Capitalised speaker label (`DOCTOR:`). `(?=\S)` is required so title cards like `EPISODE 1:` survive. */
const SPEAKER_LABEL = /^\s*(?:[-–]\s*)?[A-Z][A-Z0-9 .'#-]{1,24}:[ \t]+(?=\S)/;

/** Musical-note markers that wrap song lyrics, trimmed from both ends (a loop: `[…]+$` backtracks on long runs). */
const MUSIC_CHARS = /[\s♪♫#*]/;
function trimMusic(line: string): string {
  let start = 0;
  let end = line.length;
  while (start < end && MUSIC_CHARS.test(line[start]!)) start++;
  while (end > start && MUSIC_CHARS.test(line[end - 1]!)) end--;
  return line.slice(start, end);
}

function stripTags(line: string): string {
  return line.replace(/<[^<>]+>/g, '').replace(/\{\\[^{}]*\}/g, '');
}

/** Remove hearing-impaired annotations from one cue; null when nothing meaningful remains. */
/** `keepSpeakers`: `DOCTOR:` labels stay (the AI's source: who speaks decides gender forms); sound descriptions still go. */
export function stripHearingImpaired(text: string, keepSpeakers = false): string | null {
  const lines = text.split('\n').map((line) => {
    if (line.length > MAX_CLEAN_LINE) return line;
    // Arabic dialogue often puts names in parentheses, so keep those; square brackets can still go.
    const arabicDialogue = /\p{Script=Arabic}/u.test(stripTags(line));
    let out = line.replace(BRACKETED, span => arabicDialogue &&
      (span.startsWith('(') || /\p{Script=Arabic}/u.test(span)) ? span : ' ');
    if (!keepSpeakers) out = out.replace(SPEAKER_LABEL, '');
    return out.replace(/\s{2,}/g, ' ').trim();
  });

  const kept = lines.filter((l) => {
    if (l.length > MAX_CLEAN_LINE) return l.trim().length > 0;
    const bare = trimMusic(stripTags(l));
    return bare.length > 0;
  });

  return kept.length > 0 ? kept.join('\n') : null;
}

/** Whether the whole file is written in capitals (one capitalised line is just emphasis). */
export function isAllCaps(lines: string[]): boolean {
  let upper = 0;
  let lower = 0;
  for (const line of lines) {
    for (const ch of line) {
      if (ch >= 'a' && ch <= 'z') lower += 1;
      else if (ch >= 'A' && ch <= 'Z') upper += 1;
    }
  }
  const letters = upper + lower;
  if (letters < 200) return false; // too little text to judge
  return lower / letters < 0.05;
}

/** Convert a shouting line to sentence case, preserving `I` and acronyms. */
export function toSentenceCase(line: string): string {
  const lowered = line.toLowerCase();
  // Capitalise the first letter of the line and after sentence punctuation.
  const cased = lowered.replace(/(^|[.!?]\s+|\n)([a-z])/g, (_m, pre: string, ch: string) => pre + ch.toUpperCase());
  return cased.replace(/\bi\b/g, 'I').replace(/\bi'/g, "I'");
}

/** OCR confusions, each anchored to word context so real words are never rewritten. */
const OCR_FIXES: Array<[RegExp, string]> = [
  [/\bl'm\b/g, "I'm"],
  [/\bl'll\b/g, "I'll"],
  [/\bl've\b/g, "I've"],
  [/\bl'd\b/g, "I'd"],
  [/\bl\b(?=\s)/g, 'I'], // lone lowercase L used as the pronoun
  [/\blt's\b/g, "It's"],
  [/\blt\b(?=\s+(?:is|was|will|would|has|had|can|could))/g, 'It'],
  [/\bthe rn\b/gi, 'the m'],
  [/\brnore\b/g, 'more'],
  [/\brnan\b/g, 'man'],
  [/\brny\b/g, 'my'],
  [/\bsorne\b/g, 'some'],
  [/\bcorne\b/g, 'come'],
  [/\btirne\b/g, 'time'],
  [/\bhorne\b/g, 'home'],
  [/\bnarne\b/g, 'name'],
  [/\bfrorn\b/g, 'from'],
  [/\bwe'II\b/g, "we'll"],
  [/\byou'II\b/g, "you'll"],
  [/\bAII\b/g, 'All'],
  [/\bWeII\b/g, 'Well'],
];

export function fixOcrErrors(line: string): string {
  let out = line;
  for (const [re, to] of OCR_FIXES) out = out.replace(re, to);
  return out;
}

/** ASS override codes left in SRT/VTT text, and font colours; italics, bold and the `{\\anN}` position (a line moved to the top over on-screen text) stay. */
const ASS_CODE = /\{\\[^{}]*\}/g;
const POSITION = /^\{\\an[1-9]\}$/;
const FONT_TAG = /<\/?font\b[^<>]*>/gi;

/** Typing and encoding slips (as Subtitle Edit's "Fix common errors"): stray codes, broken accents, `#` lyrics, `....`, `--`. */
export function tidyLine(line: string): string {
  if (line.length > MAX_CLEAN_LINE) return line;
  let out = repairMojibakeRuns(line.replace(ASS_CODE, code => POSITION.test(code) ? code : '').replace(FONT_TAG, ''));
  // `donīt`: a right quote from another code page, only where an English contraction follows.
  out = out.replace(/([A-Za-z])ī(?=(?:t|s|m|d|ll|re|ve)\b)/g, '$1’');
  // `# lyrics #` -> `♪ lyrics ♪`; a hashtag (`#1`) has no space after it and stays.
  if (/^\s*#+\s+\S/.test(out)) {
    out = out.replace(/^(\s*)#+\s+/, '$1♪ ');
    // Trailing ` #`: found with trimEnd and a loop, not /\s+#+\s*$/ (which backtracks on long space runs).
    const t = out.trimEnd();
    let j = t.length;
    while (j > 0 && t[j - 1] === '#') j--;
    if (j < t.length && j > 0 && /\s/.test(t[j - 1]!)) out = t.slice(0, j).trimEnd() + ' ♪';
  }
  out = out.replace(/\.{4,}/g, '...');
  // `I--` -> `I—`; Arabic lines keep their dashes, their display order is handled by formatArabic.
  if (!/\p{Script=Arabic}/u.test(out)) out = out.replace(/(?<=[^\s-])--(?!-)/g, '—');
  return out.replace(/[ \t]{2,}/g, ' ').trim();
}

/** A markup tag: `<i>`, `</c>`, `<c.yellow>`, `<v Bob>`, or a WebVTT karaoke time `<00:01.500>`. A `<` that does not
 *  start a tag (`<3`, `a < b`) is text. */
const TAG = /<(\/?)([A-Za-z][\w-]{0,30})(?:[ \t.][^<>\n]{0,200})?>|<\d{1,2}:\d{2}(?::\d{2})?\.\d{3}>/g;
const KEPT_TAGS = new Set(['i', 'b', 'u']);
/** Close `<i>`/`<b>`/`<u>` left open, drop closing tags with no opening, and drop every other tag (WebVTT class,
 *  voice and karaoke tags, `<custom>`) keeping its text; `<br>` becomes a line break. Per cue, so a tag opened on
 *  one line may close on the next. */
export function balanceTags(text: string): string {
  if (text.length > MAX_CLEAN_LINE * 4 || !text.includes('<')) return text;
  const open: string[] = [];
  let out = text.replace(TAG, (_all, closing: string | undefined, rawName: string | undefined) => {
    const name = rawName?.toLowerCase() ?? '';
    if (name === 'br') return '\n';
    if (!KEPT_TAGS.has(name)) return '';
    if (!closing) { open.push(name); return `<${name}>`; }
    const at = open.lastIndexOf(name);
    if (at < 0) return '';
    // `<i><b>x</i>`: close the inner tags first so the markup stays nested.
    return open.splice(at).reverse().map(n => `</${n}>`).join('');
  });
  for (const name of open.reverse()) out += `</${name}>`;
  out = out.replace(/<(i|b|u)>(\s*)<\/\1>/g, '$2');
  return out.split('\n').map(line => line.replace(/[ \t]{2,}/g, ' ').trim()).filter(Boolean).join('\n');
}

export interface CleanupOptions {
  removeHearingImpaired: boolean;
  fixUppercase: boolean;
  fixOcr: boolean;
  /** With removeHearingImpaired: keep `NAME:` speaker labels. */
  keepSpeakerLabels?: boolean;
}

export interface CleanupResult {
  content: string;
  hiCuesChanged: number;
  uppercaseFixed: boolean;
  ocrFixed: number;
}

/** Apply enabled cleanups to SRT/VTT; ASS is untouched so its typesetting survives (cf. bazarr#2175). */
export function cleanupCues(content: string, options: CleanupOptions): CleanupResult {
  const untouched: CleanupResult = { content, hiCuesChanged: 0, uppercaseFixed: false, ocrFixed: 0 };
  if (isAssContent(content)) return untouched;
  if (!options.removeHearingImpaired && !options.fixUppercase && !options.fixOcr) return untouched;

  const normalised = content.replace(/\r\n/g, '\n');
  const blocks = normalised.split(/\n\s*\n/);

  const textLines: string[] = [];
  for (const b of blocks) {
    const lines=b.split('\n'),timing=lines.findIndex(l=>/-->/.test(l));
    if(timing>=0)textLines.push(...lines.slice(timing+1));
  }
  const shouting = options.fixUppercase && isAllCaps(textLines);

  let hiCuesChanged = 0;
  let ocrFixed = 0;
  const out: string[] = [];
  let index = 0;
  const isVtt = /^\s*WEBVTT/.test(normalised);

  for (const block of blocks) {
    const lines = block.split('\n');
    const timing = lines.filter((l) => /-->/.test(l) || /^\s*WEBVTT/.test(l));
    const timingIndex=lines.findIndex(l=>/-->/.test(l));
    const body = timingIndex<0?[]:lines.slice(timingIndex+1);

    if (timingIndex < 0) {
      if (block.trim()) out.push(block.trim());
      continue;
    }

    let text = body.join('\n');
    if (options.removeHearingImpaired) {
      const stripped = stripHearingImpaired(text, options.keepSpeakerLabels === true);
      if (stripped !== text) hiCuesChanged += 1;
      if (stripped === null) continue; // nothing but sound description: drop the cue
      text = stripped;
    }
    if (shouting) text = text.split('\n').map(toSentenceCase).join('\n');
    if (options.fixOcr) {
      const fixed = balanceTags(text.split('\n').map(l => fixOcrErrors(tidyLine(l))).filter(Boolean).join('\n'));
      if (fixed !== text) ocrFixed += 1;
      text = fixed;
      if (!text) continue; // only codes or markup: drop the cue
    }

    index += 1;
    out.push((isVtt ? '' : `${index}\n`) + timing.join('\n') + '\n' + text);
  }

  return {
    content: out.join('\n\n') + '\n',
    hiCuesChanged,
    uppercaseFixed: shouting,
    ocrFixed,
  };
}
