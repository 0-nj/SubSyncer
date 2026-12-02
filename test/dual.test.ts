import { describe, expect, it } from 'vitest';
import { buildDualPath, dualCues, dualLayoutFor, dualSourcePath, mergeDual, parseDualPath } from '../src/dual.js';
import { validateUserConfig, applyUserConfig } from '../src/user-config.js';
import { requestKind } from '../src/request-rate.js';
import { loadConfig } from '../src/config.js';

const ar = '1\n00:00:01,000 --> 00:00:03,000\nمرحبا\n\n2\n00:00:05,000 --> 00:00:07,000\nكيف حالك؟\n';
const en = '1\n00:00:01,500 --> 00:00:03,500\nHello\n\n2\n00:00:05,000 --> 00:00:07,000\n<i>How are you?</i>\n';
const ass = `[Script Info]
ScriptType: v4.00+

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
Dialogue: 0,0:00:01.00,0:00:03.00,Default,,0,0,0,,Hello {\\i1}there{\\i0}\\Nfriend
Dialogue: 0,0:00:02.00,0:00:04.00,Sign,,0,0,0,,{\\an8}BANK
`;

describe('dual subtitles', () => {
  it('signs paths and refuses tampered ones', () => {
    const path = buildDualPath('https://x.test/shift/a.srt', 'https://x.test/file/b.srt', 'a');
    expect(parseDualPath(path)).toEqual({ layout: 'a', main: 'https://x.test/shift/a.srt', learning: 'https://x.test/file/b.srt' });
    expect(parseDualPath(path.replace('/dual/a/', '/dual/s/'))).toBeNull();
    expect(parseDualPath('/dual/a/aaaa/bbbb.' + 'x'.repeat(22) + '.srt')).toBeNull();
    expect(requestKind(path, 'GET')).toBe('download');
  });

  it('only combines own subtitle links, never AI jobs or other dual links', () => {
    const own = 'https://subs.test';
    expect(dualSourcePath(own + '/shift/p0_000/p1_000/0/abc.' + 'x'.repeat(22) + '.srt', own)).toMatch(/^\/shift\//);
    expect(dualSourcePath(own + '/select/' + 'a'.repeat(32) + '.srt', own)).toBeDefined();
    expect(dualSourcePath(own + '/ai/job/' + 'a'.repeat(32) + '.srt', own)).toBeUndefined();
    expect(dualSourcePath(own + '/dual/a/x/y.' + 'x'.repeat(22) + '.srt', own)).toBeUndefined();
    expect(dualSourcePath('https://evil.test/shift/x.srt', own)).toBeUndefined();
    expect(dualSourcePath(own + '/api/config/x.srt', own)).toBeUndefined();
    expect(dualSourcePath(own + '/file/' + 'a'.repeat(32) + '.srt?x=1', own)).toBeUndefined();
  });

  it('reads ASS dialogue and drops signs', () => {
    expect(dualCues(ass)).toEqual([{ start: 1, end: 3, text: 'Hello there\nfriend' }]);
  });

  it('ASS layout: learning style on top, main style at the bottom', () => {
    const out = mergeDual(ar, en, 'a');
    expect(out).toContain('Style: Learning,Arial,56,&H00FFFFFF');
    expect(out).toMatch(/Style: Learning(?:,[^,]*){17},8,/);
    expect(out).toMatch(/Style: Main(?:,[^,]*){17},2,/);
    expect(out).toContain('Dialogue: 0,0:00:01.00,0:00:03.00,Main,,0,0,0,,مرحبا');
    expect(out).toContain('Dialogue: 0,0:00:05.00,0:00:07.00,Learning,,0,0,0,,{\\i1}How are you?{\\i0}');
  });

  it('SRT top layout marks learning cues with {\\an8}', () => {
    const out = mergeDual(ar, en, 't');
    expect(out).toContain('00:00:01,500 --> 00:00:03,500\n{\\an8}Hello');
    expect(out).toContain('00:00:01,000 --> 00:00:03,000\nمرحبا');
    expect(out.split('\n\n')).toHaveLength(4);
  });

  it('stacked layout: one block per main line with its learning line above, both white', () => {
    const out = mergeDual(ar, en, 's');
    expect(out).toBe([
      '1\n00:00:01,000 --> 00:00:03,000\nHello\nمرحبا',
      '2\n00:00:05,000 --> 00:00:07,000\nHow are you?\nكيف حالك؟',
    ].join('\n\n') + '\n');
    expect(out).not.toContain('<font');
  });

  it('stacked layout keeps a learning line with no main line beside it on its own', () => {
    const extra = en + '\n3\n00:00:10,000 --> 00:00:11,000\nGoodbye\n';
    expect(mergeDual(ar, extra, 's')).toContain('3\n00:00:10,000 --> 00:00:11,000\nGoodbye');
    // two learning lines inside one long main line both sit above it
    const twoEn = '1\n00:00:01,000 --> 00:00:02,000\nHi.\n\n2\n00:00:02,000 --> 00:00:03,000\nHow are you?\n';
    expect(mergeDual('1\n00:00:01,000 --> 00:00:03,000\nمرحبا، كيف حالك؟\n', twoEn, 's')).toBe('1\n00:00:01,000 --> 00:00:03,000\nHi.\nHow are you?\nمرحبا، كيف حالك؟\n');
  });

  it('picks the layout from the settings', () => {
    expect(dualLayoutFor(undefined, false)).toBe('a');
    expect(dualLayoutFor('top', true)).toBe('t');
    expect(dualLayoutFor('stacked', false)).toBe('s');
  });

  it('setup accepts another language and refuses the install language', () => {
    const c = validateUserConfig({ language: 'ar', dualLanguage: 'en', dualLayout: 'stacked' });
    expect(c.dualLanguage).toBe('en');
    expect(c.dualLayout).toBe('stacked');
    expect(validateUserConfig({ language: 'ar', dualLanguage: 'en' }).dualLayout).toBe('top');
    expect(validateUserConfig({ language: 'ar' }).dualLanguage).toBeUndefined();
    expect(() => validateUserConfig({ language: 'ar', dualLanguage: 'ar' })).toThrow(/other than/);
    expect(() => validateUserConfig({ language: 'ar', dualLanguage: 'xx-nope' })).toThrow(/dual subtitle language/);
    expect(() => validateUserConfig({ language: 'ar', dualLanguage: 'en', dualLayout: 'side' })).toThrow(/layout/);
    const applied = applyUserConfig(loadConfig({ PUBLIC_MODE: 'true', PUBLIC_URL: 'https://subs.test' } as NodeJS.ProcessEnv), c);
    expect(applied.dualLanguage).toBe('en');
    expect(applied.dualLayout).toBe('stacked');
  });

  it('both languages are white; links issued with colours still open', () => {
    const ass = mergeDual(ar, en, 'a');
    expect(ass).toContain('Style: Main,Arial,64,&H00FFFFFF,');
    expect(ass).toContain('Style: Learning,Arial,56,&H00FFFFFF,');
    expect(mergeDual(ar, en, 't')).not.toContain('<font');
    expect(buildDualPath('https://x.test/a', 'https://x.test/b', 's')).toMatch(/^\/dual\/s\//);
    // old colour settings in a saved install are dropped, not refused
    expect(validateUserConfig({ language: 'ar', dualLanguage: 'en', dualMainColor: 'red' } as never)).not.toHaveProperty('dualMainColor');
  });
});
