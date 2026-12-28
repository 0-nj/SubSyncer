import { canonicalLanguage } from '../languages.js';
/**
 * Character-encoding repair (3 of 22 sampled files were not UTF-8 and showed as mojibake). Handles
 * legacy encodings (CP1252, Shift_JIS, CP1256, ...) and double encoding (valid UTF-8, mangled text).
 */

/** Legacy encodings to try, most likely first (Windows-1252, then Asian encodings for fansubs). */
const CANDIDATE_ENCODINGS = [
  'windows-1252',
  'windows-1251', // Cyrillic
  'windows-1256', // Arabic
  'shift_jis',
  'euc-kr',
  'gb18030',
  'big5',
  'iso-8859-7', // Greek
  'windows-1254', // Turkish
] as const;

export interface DecodeResult {
  text: string;
  /** The encoding the bytes were interpreted as. */
  encoding: string;
  /** True when anything had to be repaired. */
  repaired: boolean;
}

/** Signature of UTF-8 that was decoded as Latin-1 somewhere upstream. */
const MOJIBAKE_RE = /[ØÙ][\x80-\xbf]|Ã[\x80-\xbf]|â€[\x80-\xbf™]|Â[\xa0-\xbf]|ï¿½/;

function stripBom(buf: Buffer): Buffer {
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) return buf.subarray(3);
  return buf;
}

function isValidUtf8(buf: Buffer): boolean {
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(buf);
    return true;
  } catch {
    return false;
  }
}

/** Implausibility of decoded text (lower is better); any legacy table decodes any bytes. */
function implausibility(text: string): number {
  let score = 0;
  for (const ch of text) {
    const c = ch.codePointAt(0)!;
    if (c === 0xfffd) score += 10; // replacement character
    else if (c < 0x09) score += 5; // control characters
    else if (c >= 0x80 && c <= 0x9f) score += 3; // C1 range, rare in real text
  }
  if (MOJIBAKE_RE.test(text)) score += 50;
  return score + scriptIncoherence(text);
}

/** Per-letter script incoherence: Arabic read as CP1252/1251 mixes accented cases inside words (`ãÑÍÈÇ`). */
function scriptIncoherence(text: string): number {
  let score = 0, accentedRun = 0, previousLower = false;
  for (const ch of text) {
    const c = ch.codePointAt(0)!;
    const latinAccent = c >= 0xc0 && c <= 0x24f && c !== 0xd7 && c !== 0xf7;
    accentedRun = latinAccent ? accentedRun + 1 : 0;
    if (accentedRun >= 3) score += 2;
    const lower = ch !== ch.toUpperCase(), upper = ch !== ch.toLowerCase();
    // A capital straight after a small letter, inside a word.
    if (upper && previousLower) score += 3;
    previousLower = lower;
  }
  return score;
}

/** UTF-16 from its byte-order mark, or from NUL bytes in alternate positions (ASCII markup in UTF-16). */
function utf16(buf: Buffer): 'utf-16le' | 'utf-16be' | undefined {
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) return 'utf-16le';
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) return 'utf-16be';
  const sample = Math.min(buf.length - (buf.length % 2), 4096);
  if (sample < 8) return undefined;
  let even = 0, odd = 0;
  for (let i = 0; i < sample; i++) if (buf[i] === 0) { if (i % 2) odd++; else even++; }
  const pairs = sample / 2;
  // Subtitle markup (digits, colons, arrows, newlines) is ASCII: its high byte is NUL.
  if (odd >= pairs * 0.3 && even <= pairs * 0.02) return 'utf-16le';
  if (even >= pairs * 0.3 && odd <= pairs * 0.02) return 'utf-16be';
  return undefined;
}

/** Windows-1252's 0x80–0x9F block (`€`, `™`, ...), which Latin-1 cannot express, needed to undo mangling. */
const CP1252_HIGH: Record<string, number> = {
  '€': 0x80, '‚': 0x82, 'ƒ': 0x83, '„': 0x84, '…': 0x85,
  '†': 0x86, '‡': 0x87, 'ˆ': 0x88, '‰': 0x89, 'Š': 0x8a,
  '‹': 0x8b, 'Œ': 0x8c, 'Ž': 0x8e, '‘': 0x91, '’': 0x92,
  '“': 0x93, '”': 0x94, '•': 0x95, '–': 0x96, '—': 0x97,
  '˜': 0x98, '™': 0x99, 'š': 0x9a, '›': 0x9b, 'œ': 0x9c,
  'ž': 0x9e, 'Ÿ': 0x9f,
};

/** Re-encode text as Windows-1252 bytes, or fail if a character cannot be. */
function toCp1252(text: string): Buffer | null {
  const out: number[] = [];
  for (const ch of text) {
    const code = ch.codePointAt(0)!;
    if (code <= 0xff) {
      out.push(code);
      continue;
    }
    const mapped = CP1252_HIGH[ch];
    if (mapped === undefined) return null;
    out.push(mapped);
  }
  return Buffer.from(out);
}

/** Undo double encoding (CP1252 bytes read as UTF-8); kept only when the result is more plausible. */
function repairDoubleEncoding(text: string): string | null {
  try {
    const bytes = toCp1252(text);
    if (bytes === null || !isValidUtf8(bytes)) return null;
    const fixed = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return implausibility(fixed) < implausibility(text) ? fixed : null;
  } catch {
    return null;
  }
}

/** One UTF-8 character read as CP1252: a lead byte (Â–ô) and 1–3 continuation bytes (0x80–0xBF as CP1252 shows them). */
const MOJIBAKE_RUN = /[\u00c2-\u00f4][\u0080-\u00bf€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ]{1,3}/g;
/** What a repaired run may become: accents, punctuation, ♪ ♫, €/™ and Arabic. Anything else (`É…` -> `Ʌ`) was real text. */
const PLAUSIBLE_REPAIR = /^[\u00a0-\u017f\u0600-\u06ff\u2010-\u2027\u2030-\u203a\u20ac\u2122\u266a\u266b]$/u;

/** Repair mangled characters inside one line (`GarÃ§on`, `â™ª`), for files that are only partly double-encoded. */
export function repairMojibakeRuns(line: string): string {
  return line.replace(MOJIBAKE_RUN, (run) => {
    const bytes = toCp1252(run);
    if (bytes === null) return run;
    try {
      const fixed = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      return PLAUSIBLE_REPAIR.test(fixed) ? fixed : run;
    } catch {
      return run;
    }
  });
}

/** Arabic (Windows-1256) saved as Western text: "ÊÜÑÌãÉ" for «ترجمة». Every letter is an accented one, which no Latin
 *  language does, so half of the letters is enough; kept only when it reads as Arabic (prod 2026-12-25). */
function repairArabicAsLatin(text: string): string | null {
  const visible = text.replace(/<[^<>]*>|\{[^{}]*\}/g, '');
  const letters = visible.match(/\p{L}/gu)?.length ?? 0, accented = visible.match(/[\u00c0-\u00ff]/g)?.length ?? 0;
  if (accented < 40 || accented < letters * 0.5) return null;
  // Direction marks added since are not in Windows-1252 and carry no text.
  const bytes = toCp1252(text.replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, ''));
  if (bytes === null) return null;
  const fixed = new TextDecoder('windows-1256').decode(bytes), shown = fixed.replace(/<[^<>]*>|\{[^{}]*\}/g, '');
  const arabic = shown.match(/\p{Script=Arabic}/gu)?.length ?? 0;
  return arabic >= (shown.match(/\p{L}/gu)?.length ?? 0) * 0.6 ? fixed : null;
}

/** Not text at all: NUL bytes all over its start (a Blu-ray picture track, "PG…", is over 10% NUL). UTF-16 is told apart first. */
export function isBinary(buf: Buffer): boolean {
  if (utf16(buf)) return false;
  const sample = Math.min(buf.length, 4096);
  let nul = 0;
  for (let i = 0; i < sample; i++) if (buf[i] === 0) nul++;
  return sample >= 64 && nul > sample * 0.03;
}

/** Bytes of a very large file that each candidate encoding is judged by. */
const SCORE_BYTES = 500_000;

/** Decode subtitle bytes to correct text, repairing encoding faults. */
export function decodeSubtitle(buf: Buffer, languageHint?: string): DecodeResult {
  // Checked before UTF-8: NUL bytes are valid UTF-8, so UTF-16 text would pass as it.
  const wide = utf16(buf);
  if (wide) {
    const bom = buf.length >= 2 && ((buf[0] === 0xff && buf[1] === 0xfe) || (buf[0] === 0xfe && buf[1] === 0xff)) ? 2 : 0;
    const text = new TextDecoder(wide).decode(buf.subarray(bom)).replace(/^\uFEFF/, '');
    return { text, encoding: wide, repaired: true };
  }
  // Guessing the encoding of a 6 MB picture track held the server for 6.6 s (prod 2026-12-28).
  if (isBinary(buf)) return { text: '', encoding: 'binary', repaired: false };
  const body = stripBom(buf);

  if (isValidUtf8(body)) {
    const text = new TextDecoder('utf-8').decode(body);
    if (MOJIBAKE_RE.test(text)) {
      const fixed = repairDoubleEncoding(text);
      if (fixed !== null) return { text: fixed, encoding: 'utf-8 (double-encoded)', repaired: true };
    }
    const arabic = repairArabicAsLatin(text);
    if (arabic !== null) return { text: arabic, encoding: 'utf-8 (windows-1256 read as 1252)', repaired: true };
    return { text, encoding: 'utf-8', repaired: false };
  }

  let best: DecodeResult | null = null;
  let bestScore = Number.POSITIVE_INFINITY;
  for (const enc of (canonicalLanguage(languageHint ?? '') === 'ar' ? ['windows-1256', ...CANDIDATE_ENCODINGS.filter(e=>e !== 'windows-1256')] : CANDIDATE_ENCODINGS)) {
    let text: string;
    try {
      text = new TextDecoder(enc).decode(body.length > 4 * SCORE_BYTES ? body.subarray(0, SCORE_BYTES) : body);
    } catch {
      continue; // encoding unavailable in this runtime's ICU build
    }
    const score = implausibility(text);
    if (score < bestScore) {
      bestScore = score;
      best = { text, encoding: enc, repaired: true };
    }
  }

  if (best && body.length > 4 * SCORE_BYTES) best.text = new TextDecoder(best.encoding).decode(body);

  // Last resort: lossy UTF-8 rather than failing the request outright.
  return best ?? { text: new TextDecoder('utf-8').decode(body), encoding: 'utf-8 (lossy)', repaired: true };
}
