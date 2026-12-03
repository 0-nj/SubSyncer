import { describe, expect, it } from 'vitest';
import { SUBTITLE_LANGUAGE_CODES, canonicalLanguage, stremioLanguage, supportedLanguage, subdlLanguage, wyzieLanguage, openSubtitlesLanguage, subsourceLanguage } from '../src/languages.js';
import { keepGenderMarks, dropFinalStop, formatArabic } from '../src/shift/arabic.js';
import { stripHearingImpaired } from '../src/shift/cleanup.js';
import { dropCopiedSpeakers } from '../src/ai/provider.js';

describe('subtitle languages', () => {
  it('lists every language once, most spoken first', () => {
    expect(SUBTITLE_LANGUAGE_CODES.slice(0, 6)).toEqual(['en', 'zh', 'hi', 'es', 'ar', 'fr']);
    expect(new Set(SUBTITLE_LANGUAGE_CODES).size).toBe(SUBTITLE_LANGUAGE_CODES.length);
    expect(SUBTITLE_LANGUAGE_CODES.length).toBeGreaterThan(175);
    for (const code of ['pt-br', 'zh-tw', 'yo', 'ku', 'he', 'sw']) expect(SUBTITLE_LANGUAGE_CODES).toContain(code);
  });
  it('keeps the codes Stremio already received', () => {
    expect(stremioLanguage('ar')).toBe('ara'); expect(stremioLanguage('fr')).toBe('fra'); expect(stremioLanguage('pt-br')).toBe('pob');
    expect(stremioLanguage('yo')).toBe('yor');
  });
  it('reads provider spellings back as the right language', () => {
    expect(canonicalLanguage('farsi_persian')).toBe('fa'); expect(canonicalLanguage('BR_PT')).toBe('pt-br');
    expect(canonicalLanguage('brazillian portuguese')).toBe('pt-br'); expect(canonicalLanguage('zt')).toBe('zh-tw');
    expect(canonicalLanguage('pt-pt')).toBe('pt'); expect(canonicalLanguage('zh-cn')).toBe('zh');
    expect(supportedLanguage('nope')).toBeUndefined();
  });
  it('asks each keyed provider in its own code', () => {
    expect(subdlLanguage('pt-br')).toBe('BR_PT'); expect(subdlLanguage('ar')).toBe('AR');
    expect(wyzieLanguage('pt-br')).toBe('pb'); expect(wyzieLanguage('zh-tw')).toBe('zt');
    expect(openSubtitlesLanguage('zh')).toBe('zh-cn'); expect(openSubtitlesLanguage('pt')).toBe('pt-pt'); expect(openSubtitlesLanguage('pt-br')).toBe('pt-br');
    expect(subsourceLanguage('fa')).toBe('farsi_persian'); expect(subsourceLanguage('ar')).toBe('arabic'); expect(subsourceLanguage('pt-br')).toBe('brazilian_portuguese');
  });
});

describe('gender hints', () => {
  it('keeps only the gender mark on a word-final ت or ك', () => {
    expect(keepGenderMarks('أؤكدُ لكِ أنَّ الخطةَ ستنجحُ')).toBe('أؤكد لكِ أن الخطة ستنجح');
    expect(keepGenderMarks('أنتَ قلتِ')).toBe('أنتَ قلتِ');
    expect(keepGenderMarks('كَتَبَ الكِتابَ')).toBe('كتب الكتاب');
    expect(keepGenderMarks('أخبرتكُ')).toBe('أخبرتك');
  });
  it('ends AI Arabic lines without a full stop, keeping ellipses and other text', () => {
    expect(dropFinalStop('كنتُ في العمل.')).toBe('كنتُ في العمل');
    expect(dropFinalStop('انتظر...')).toBe('انتظر...');
    expect(dropFinalStop('I was at work.')).toBe('I was at work.');
    expect(formatArabic('1\n00:00:01,000 --> 00:00:02,000\nأخبرتُكِ.\n', { diacritics: true, genderMarks: true })).toBe('1\n00:00:01,000 --> 00:00:02,000\nأخبرتكِ\n');
  });
  it('keeps speaker labels for the AI source while sound descriptions go', () => {
    expect(stripHearingImpaired('MARIA: [sighs] Where were you?', true)).toBe('MARIA: Where were you?');
    expect(stripHearingImpaired('MARIA: [sighs] Where were you?')).toBe('Where were you?');
    expect(stripHearingImpaired('[door slams]', true)).toBeNull();
  });
  it('takes off a speaker label the model copied', () => {
    expect(dropCopiedSpeakers('MARIA: Where were you?', 'MARIA: أين كنتَ؟')).toBe('أين كنتَ؟');
    expect(dropCopiedSpeakers('- JOHN: Go.\n- MARIA: No.', '- JOHN: اذهب\n- MARIA: لا')).toBe('- اذهب\n- لا');
    expect(dropCopiedSpeakers('Where were you?', 'TIME: 5')).toBe('TIME: 5');
  });
});

describe('setup choices', () => {
  it('requires a subtitle language and a description language on save', async () => {
    const { createServer } = await import('node:http');
    const { createApp } = await import('../src/server.js');
    const { loadConfig } = await import('../src/config.js');
    const { UserConfigStore } = await import('../src/user-config.js');
    const { mkdtempSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const users = new UserConfigStore(mkdtempSync(join(tmpdir(), 'subsyncer-choices-')));
    const server = createServer(createApp(loadConfig({ PUBLIC_MODE: 'true' }), { users }));
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const origin = 'http://127.0.0.1:' + (server.address() as import('node:net').AddressInfo).port;
    const post = (body: unknown) => fetch(origin + '/api/validate', { method: 'POST', body: JSON.stringify(body) }).then(async r => ({ status: r.status, err: (await r.json() as any).err }));
    try {
      expect(await post({ wyzieApiKey: 'k', resultLocale: 'en' })).toEqual({ status: 400, err: 'Choose a subtitle language' });
      expect(await post({ wyzieApiKey: 'k', language: 'fr' })).toEqual({ status: 400, err: 'Choose a result description language' });
      expect(await post({ wyzieApiKey: 'k', language: 'fr', resultLocale: 'de' })).toEqual({ status: 400, err: 'Choose a result description language' });
    } finally { server.close(); }
  });
  it('offers descriptions in English or the install\'s own language', async () => {
    const { validateUserConfig } = await import('../src/user-config.js');
    expect(validateUserConfig({ language: 'ar', resultLocale: 'ar' }).resultLocale).toBe('ar');
    expect(validateUserConfig({ language: 'fr', resultLocale: 'ar' }).resultLocale).toBe('en');
    expect(validateUserConfig({ language: 'fr', resultLocale: 'fr' }).resultLocale).toBe('fr');
    expect(validateUserConfig({ language: 'ar', resultLocale: 'en' }).resultLocale).toBe('en');
    expect(validateUserConfig({ language: 'en', resultLocale: 'en' }).resultLocale).toBe('en');
  });
  it('has the result phrases in every language but English and Arabic', async () => {
    const { PHRASES } = await import('../src/label/phrases.js');
    const keys = Object.keys(PHRASES.fr!);
    for (const code of SUBTITLE_LANGUAGE_CODES.filter(c => c !== 'en' && c !== 'ar')) {
      expect(Object.keys(PHRASES[code] ?? {}).sort(), code).toEqual([...keys].sort());
      for (const k of keys) expect(PHRASES[code]![k]!.trim(), code + ' ' + k).not.toBe('');
    }
  });
  it('writes result descriptions in the chosen language', async () => {
    const { buildRowLabel, formatResultLabel } = await import('../src/label/label.js');
    const { previewResultFormat } = await import('../src/label/formats.js');
    const c: any = { raw: { id: 'x', lang: 'fr', url: '', title: 'Film', source: 'SubDL' }, parsed: { parser: 'none', confidence: 0, sdh: true, dub: false }, releaseText: 'Film', score: 0, reasons: [], verification: { ok: true, status: 200, timingAnchored: true, timingSource: 'release', withinSecond: true, agreement: .9, offset: 0, rate: 1, maxMovement: 0 } };
    const fr = buildRowLabel(c, 0, 2, 'fr');
    expect(fr).toContain('timing non confirmé'); expect(fr).not.toContain('unconfirmed');
    expect(formatResultLabel(c, 0, 2, 'fr', '{rank}. {language} · {sync}')).toContain('1. français (✍🏻) · 🟡 timing non confirmé');
    expect(formatResultLabel(c, 0, 2, 'de', '{language}', false)).toBe('Französisch');
    expect(buildRowLabel(c, 0, 2, 'en')).toContain('timing unconfirmed');
    const preview = previewResultFormat('{rank}. {language} · {sync} · {percent}', 'tr', 'tr');
    expect(preview.valid).toBe(true); expect(preview.labels[0]).toContain('Türkçe');
    expect(previewResultFormat('', 'ja', 'ja').labels[0]).toContain('サンプル映画');
    expect(previewResultFormat('{nope}', 'ja', 'ja').valid).toBe(false);
  });
});

describe('language flags', () => {
  it('gives each language its country flag, 🌐 without one', async () => {
    const { languageFlag } = await import('../src/languages.js');
    expect(languageFlag('ar')).toBe('🇸🇦'); expect(languageFlag('fr')).toBe('🇫🇷'); expect(languageFlag('pt-br')).toBe('🇧🇷');
    expect(languageFlag('por')).toBe('🇵🇹'); expect(languageFlag('zh-tw')).toBe('🇹🇼'); expect(languageFlag('en')).toBe('🇬🇧');
    expect(languageFlag('eo')).toBe('🌐'); expect(languageFlag('la')).toBe('🌐');
    for (const code of SUBTITLE_LANGUAGE_CODES) expect(languageFlag(code)).toMatch(/^(?:\p{Regional_Indicator}{2}|🌐)$/u);
  });
  it('puts the install language\'s flag on the stream answer and looks for that language inside the file', async () => {
    const { subtitleBadge, hasEmbeddedLanguage } = await import('../src/stream-format.js');
    expect(subtitleBadge(true, undefined, undefined, '🇫🇷')).toBe('🇫🇷 100%');
    expect(subtitleBadge(false, 87, undefined, '🇫🇷')).toBe('🇫🇷 87%');
    expect(subtitleBadge(false, undefined, undefined, '🇸🇦')).toBe('🇸🇦 ✗');
    const facts = (tracks: string[], filename = 'Show.S01E01.1080p.WEB.mkv') => ({ subtitleTracks: tracks, subtitles: [], filename } as any);
    expect(hasEmbeddedLanguage(facts(['French']), {}, 'fr')).toBe(true);
    expect(hasEmbeddedLanguage(facts(['fre']), {}, 'fr')).toBe(true);
    expect(hasEmbeddedLanguage(facts(['English']), {}, 'fr')).toBe(false);
    expect(hasEmbeddedLanguage(facts([], 'Show.S01E01.FRENCH.SUBS.1080p.mkv'), {}, 'fr')).toBe(true);
    expect(hasEmbeddedLanguage(facts([], 'Show.S01E01.FRENCH.1080p.mkv'), {}, 'fr')).toBe(false);
    expect(hasEmbeddedLanguage(facts(['Arabic']), {}, 'ar')).toBe(true);
  });
});
