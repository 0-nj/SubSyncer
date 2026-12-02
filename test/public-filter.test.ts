import { describe, it, expect } from 'vitest';
import { publicRejection } from '../src/ai/public-filter.js';
import { parseAISubtitles } from '../src/ai/subtitles.js';

// What may enter the shared AI catalog: same timing as the source, Arabic, and no promotion or contact details.
const srt = (lines: string[]) => lines.map((text, i) => `${i + 1}\n00:00:0${i},000 --> 00:00:0${i},900\n${text}`).join('\n\n') + '\n';
const source = parseAISubtitles(srt(['Hello there.', 'Where are you going?', 'Home.']));
const check = (lines: string[], target = 'ar') => publicRejection(srt(lines), source, target);

describe('publicRejection', () => {
  it('accepts a clean Arabic translation with the same timing', () => {
    expect(check(['مرحبًا.', 'إلى أين أنت ذاهب؟', 'إلى البيت.'])).toBeUndefined();
  });
  it('keeps other target languages private', () => {
    expect(check(['Bonjour.', 'Où vas-tu ?', 'À la maison.'], 'fr')).toBe('language');
  });
  it('rejects a file whose timing differs from the source', () => {
    expect(publicRejection(srt(['مرحبًا.', 'إلى أين؟']), source, 'ar')).toBe('timing_mismatch');
  });
  it.each([
    ['تابعونا على تيليجرام', 'promotion'],
    ['زوروا www.example.com', 'url'],
    ['راسلنا على name@example.com', 'email'],
    ['حساب @subsmaker للمزيد', 'handle'],
    ['اتصل ٠٥٥١٢٣٤٥٦٧', 'phone'],
  ] as const)('rejects "%s" (%s)', (line, reason) => {
    expect(check(['مرحبًا.', line, 'إلى البيت.'])).toBe(reason);
  });
  it('rejects a result that is mostly not Arabic', () => {
    expect(check(['Hello there.', 'Where are you going?', 'إلى البيت.'])).toBe('not_arabic');
  });
});
