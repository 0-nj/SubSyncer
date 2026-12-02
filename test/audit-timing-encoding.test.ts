import { describe, expect, it } from 'vitest';
import { decodeSubtitle } from '../src/shift/encoding.js';
import { parseTimeline } from '../src/verify/cues.js';

const srt = '1\r\n00:00:01,000 --> 00:00:02,000\r\nمرحبا بكم في الفيلم\r\n\r\n2\r\n00:00:03,000 --> 00:00:04,000\r\nكيف حالك اليوم؟\r\n';
const utf16be = (text: string) => { const le = Buffer.from(text, 'utf16le'); for (let i = 0; i + 1 < le.length; i += 2) [le[i], le[i + 1]] = [le[i + 1]!, le[i]!]; return le; };
/** Windows-1256 bytes for the Arabic letters used above. */
const CP1256: Record<string, number> = { 'م': 0xe3, 'ر': 0xd1, 'ح': 0xcd, 'ب': 0xc8, 'ا': 0xc7, 'ك': 0xdf, 'ي': 0xed, 'ف': 0xdd, 'ل': 0xe1, 'ى': 0xec, 'ن': 0xe4, 'و': 0xe6, 'ه': 0xe5, 'ت': 0xca, 'ع': 0xda, 'س': 0xd3, '؟': 0xbf };
const cp1256 = (text: string) => Buffer.from([...text].map(ch => CP1256[ch] ?? ch.charCodeAt(0)));

describe('subtitle text encodings', () => {
  it('decodes UTF-16 with a byte-order mark and without one', () => {
    for (const bytes of [Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(srt, 'utf16le')]), Buffer.from(srt, 'utf16le'), Buffer.concat([Buffer.from([0xfe, 0xff]), utf16be(srt)])]) {
      const { text } = decodeSubtitle(bytes);
      expect(text).toContain('مرحبا بكم');
      expect(parseTimeline(text)).toHaveLength(2);
    }
  });

  it('reads windows-1256 Arabic as Arabic without a language hint', () => {
    expect(decodeSubtitle(cp1256(srt)).text).toContain('مرحبا بكم في الفيلم');
  });
});
