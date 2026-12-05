import { describe, expect, it } from 'vitest';
import { isAioTemplate, renderAioTemplate, validAioTemplate } from '../src/label/aio-format.js';
import { formatResultLabel } from '../src/label/label.js';
import { validateUserConfig } from '../src/user-config.js';
import type { Candidate } from '../src/types.js';

const data = { rank: '1', total: 6, language: 'French', languageCode: 'fr', languageEmoji: '🇫🇷', filename: 'Movie.2024.1080p.WEB-DL.srt', source: 'SubDL',
  quality: 'WEB-DL 1080p', sync: '🟢 in sync', synced: true, percent: 97, ai: false, hearingImpaired: true, hashMatch: false, title: undefined };

describe('AIOStreams-style result formatter', () => {
  it('tells new templates from old ones', () => {
    expect(isAioTemplate('{rank}. {language} · {sync}')).toBe(false);
    expect(isAioTemplate('{subtitle.language}')).toBe(true);
    expect(isAioTemplate('{? {subtitle.quality}?}')).toBe(true);
  });
  it('renders values, modifiers and quoted literals', () => {
    expect(renderAioTemplate('{subtitle.rank}. {subtitle.language::upper} · {subtitle.filename::truncate(10)}', data)).toBe('1. FRENCH · Movie.2024…');
    expect(renderAioTemplate("{subtitle.title::default('No title')} {subtitle.source::lower}", data)).toBe('No title subdl');
    expect(renderAioTemplate("{subtitle.filename::replace('.srt','')}", data)).toBe('Movie.2024.1080p.WEB-DL');
  });
  it('evaluates conditions, three branches and and/or chains left to right', () => {
    expect(renderAioTemplate('{subtitle.percent::>=90["🟢"||"🟡"]} {subtitle.percent}%', data)).toBe('🟢 97%');
    expect(renderAioTemplate('{subtitle.title::exists["{subtitle.title}"||"none"||"absent"]}', data)).toBe('absent');
    expect(renderAioTemplate('{subtitle.ai["🤖"||"✍"]}', data)).toBe('✍');
    expect(renderAioTemplate('{subtitle.hearingImpaired::istrue::and::subtitle.synced::istrue["SDH synced"||"other"]}', data)).toBe('SDH synced');
    expect(renderAioTemplate('{subtitle.ai::istrue::or::subtitle.source::=subdl["x"||"y"]}', data)).toBe('x');
    expect(renderAioTemplate('{subtitle.languageCode::in(\'ar\',\'fr\')["listed"||"not"]}', data)).toBe('listed');
    expect(renderAioTemplate('{subtitle.synced["{subtitle.percent::>=95["great"||"ok"]}"||"no"]}', data)).toBe('great');
  });
  it('drops an optional group with a missing value, and handles lines', () => {
    expect(renderAioTemplate('{subtitle.language}{? · {subtitle.title}?}{? · {subtitle.quality}?}', data)).toBe('French · WEB-DL 1080p');
    expect(renderAioTemplate('{subtitle.language}{tools.newLine}{subtitle.sync}', data)).toBe('French\n🟢 in sync');
    expect(renderAioTemplate('{subtitle.language}{tools.newLine}{subtitle.ai::isfalse["{tools.removeLine}"||"AI"]} line', data)).toBe('French');
  });
  it('accepts only known variables and closed braces', () => {
    expect(validAioTemplate('{subtitle.language::upper} {subtitle.percent::>=90["a"||"b"]}')).toBe(true);
    expect(validAioTemplate('{subtitle.password}')).toBe(false);
    expect(validAioTemplate('{subtitle.language')).toBe(false);
    expect(validAioTemplate('{stream.title}')).toBe(false);
    expect(validateUserConfig({ resultFormat: '{subtitle.languageEmoji} {subtitle.language} · {subtitle.percent::exists["{subtitle.percent}%"||"?"]}' }).resultFormat).toContain('subtitle.languageEmoji');
    expect(() => validateUserConfig({ resultFormat: '{subtitle.nope}' })).toThrow('Unknown variable "subtitle.nope"');
  });
  it('formats a real row, and old templates still work', () => {
    const c: Candidate = { raw: { id: 'x', lang: 'fr', url: '', fileName: 'Movie.2024.1080p.WEB-DL.srt', source: 'SubDL' }, parsed: { sdh: false, dub: false, parser: 'none', confidence: 0 }, releaseText: 'Movie.2024.1080p.WEB-DL', score: 0, reasons: [] };
    expect(formatResultLabel(c, 0, 2, 'en', '{subtitle.languageEmoji} {subtitle.language} · {subtitle.source}')).toBe('🇫🇷 French · SubDL');
    expect(formatResultLabel(c, 0, 2, 'en', '{rank}. {language} · {source}')).toContain('French');
  });
});
