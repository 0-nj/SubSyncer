import { describe, expect, it } from 'vitest';
import { runInNewContext } from 'node:vm';
import { FORMAT_PROBLEM_TEXT, FORMAT_TOOLS, SIMPLE_FIELDS, SUBTITLE_VARIABLES, formatProblem, validAioTemplate } from '../src/label/aio-format.js';
import { validateUserConfig } from '../src/user-config.js';
import { configurePage } from '../src/configure.js';
import { loadConfig } from '../src/config.js';

const check = (f: string) => formatProblem(f, SUBTITLE_VARIABLES, FORMAT_TOOLS, SIMPLE_FIELDS);

describe('custom result format problems', () => {
  it('names what is wrong', () => {
    expect(check('')?.code).toBe('empty');
    expect(check('   ')?.code).toBe('empty');
    expect(check('{subtitle.language')?.code).toBe('unclosed');
    expect(check('{subtitle.language}}')?.code).toBe('extraClose');
    expect(check('{subtitle.langauge}')).toEqual({ code: 'unknownVariable', detail: 'langauge' });
    expect(check('{subtitle.}')).toEqual({ code: 'unknownVariable', detail: '' });
    expect(check('{tools.hide}')).toEqual({ code: 'unknownTool', detail: 'hide' });
    expect(check('{stream.name} {subtitle.rank}')).toEqual({ code: 'unknownSection', detail: 'stream' });
    expect(check('{rank} {nope}')).toEqual({ code: 'unknownField', detail: 'nope' });
    expect(check('just text')?.code).toBe('noField');
    expect(check('{subtitle.filename}'.padEnd(1001, 'x'))).toEqual({ code: 'tooLong', detail: '1000' });
    for (const code of Object.keys(FORMAT_PROBLEM_TEXT.en)) expect(FORMAT_PROBLEM_TEXT.ar).toHaveProperty(code);
  });
  it('accepts good formats, incl. every documented example', () => {
    for (const f of ['{rank}. {filename} · {sync}', '{subtitle.language::upper}', '{subtitle.percent::>=90["🟢"||"🟡"]}',
      '{subtitle.filenameMatch::<66["{tools.hideResult}"||""]}', '{? · {subtitle.quality}?}{tools.newLine}{subtitle.filename}'])
      expect(check(f)).toBeUndefined();
  });
  it('agrees with the server template check on templates', () => {
    for (const f of ['{subtitle.nope}', '{subtitle.language', '{tools.x}', '{subtitle.language::upper}'])
      expect(check(f) === undefined).toBe(validAioTemplate(f));
  });
  it('server save says what is wrong', () => {
    expect(() => validateUserConfig({ resultFormat: '{subtitle.language' })).toThrow('A { is not closed');
    expect(() => validateUserConfig({ resultFormat: '{rank} {nope}' })).toThrow('Unknown field "{nope}"');
  });
  it('setup page runs the same check and the hint has no syntax examples', () => {
    const page = configurePage(loadConfig({ PUBLIC_MODE: 'true' }));
    expect(page).not.toContain('Leave blank for the default');
    expect(page).not.toContain('{subtitle.percent::>=90');
    const line = page.slice(page.indexOf('const formatProblemOf='), page.indexOf('\nfunction customFormatProblem'));
    const ctx: Record<string, unknown> = {};
    runInNewContext(line.replace('const formatProblemOf=', 'this.f=').replace(',formatProblemText=', ';this.t='), ctx);
    const f = ctx.f as typeof formatProblem;
    expect(f('', SUBTITLE_VARIABLES, FORMAT_TOOLS, SIMPLE_FIELDS)?.code).toBe('empty');
    expect(f('{subtitle.nope}', SUBTITLE_VARIABLES, FORMAT_TOOLS, SIMPLE_FIELDS)?.code).toBe('unknownVariable');
    expect(f('{subtitle.filename}', SUBTITLE_VARIABLES, FORMAT_TOOLS, SIMPLE_FIELDS)).toBeUndefined();
  });
});
