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
    ['اشتركوا في قناتنا: www.example.com', 'promotion'],
    ['للتواصل واتساب ٠٥٥١٢٣٤٥٦٧', 'promotion'],
    ['زوروا www.example.com', 'promotion'],
    ['تابعونا على name@example.com', 'promotion'],
    ['الترجمة والمراجعة بواسطة n١٧t٠١ / www.addic7ed.com', 'credit'],
    ['ترجمة: نزار عز الدين', 'credit'],
    ['انضموا إلينا للحصول على ترجمات مجانية لأنمي صيني', 'credit'],
    ['Subtitles by someone', 'credit'],
  ] as const)('rejects the ad "%s" (%s)', (line, reason) => {
    expect(check(['مرحبًا.', line, 'إلى البيت.'])).toBe(reason);
  });
  it('rejects a bare @handle at either end of the file (a credit)', () => {
    expect(check(['laxoro / @soullandsh27', 'إلى أين أنت ذاهب؟', 'إلى البيت.'])).toBe('handle');
  });
  // Lines from real files the old filter kept private (2026-12-15): story, not ads.
  const many = (line: string) => Array.from({ length: 9 }, (_, i) => i === 4 ? line : 'مرحبا بك في البيت يا صديقي');
  const longSource = (n: number) => parseAISubtitles(srt(Array.from({ length: n }, () => 'Hello there.')));
  it.each([
    'نحن لا نغزو أفغانستان.',
    'الحلقة القادمة: "سنابل القمح".',
    'أرأيت صفحتها على إنستغرام؟',
    'تبا، ألا يمكننا استخدام واتساب إذن؟',
    'تابعونا الأسبوع القادم أيضا!',
    'حسنا، إنه ٠٧٠٠-٩٠٠-٩١٧.',
    'على BlackVoices@gmail.com.',
    'حسابي على تويتر هو @LA...',
    'لقد نفدت نسخه على موقع Amazon.com.',
    'لا، لا. انضم إلينا.',
    'هذه كيم يو جين من شركة "كوريا للتأمين".إليك الترجمة:',
    'بابو، هل يمكنك جعله يترجمها؟',
    'نحن نجمع التبرعات حاليا. نشكركم على دعمكم\nللتواصل: مستشار فريق الكرة الطائرة للفتيان، تاكيدا',
  ])('keeps the story line "%s" public', line => {
    expect(publicRejection(srt(many(line)), longSource(9), 'ar')).toBeUndefined();
  });
  it('rejects a result that is mostly not Arabic', () => {
    expect(check(['Hello there.', 'Where are you going?', 'إلى البيت.'])).toBe('not_arabic');
  });
});
