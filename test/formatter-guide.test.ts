import { afterEach, describe, expect, it } from 'vitest';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/server.js';
import { loadConfig } from '../src/config.js';
import { UserConfigStore } from '../src/user-config.js';
import { documentedNames, formatterNames, formatterGuidePage, formatterGuideText, guideExamples } from '../src/formatter-guide.js';
import { renderAioTemplate, validAioTemplate } from '../src/label/aio-format.js';
import { formatResultLabel, formatterHidesResult } from '../src/label/label.js';
import type { Candidate } from '../src/types.js';

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

const row = (filenameMatch: number | undefined, verified = false): Candidate => ({
  raw: { id: 'x', lang: 'ar', url: '', fileName: 'Movie.2024.1080p.WEB-DL.srt', source: 'SubDL' },
  parsed: { sdh: false, dub: false, parser: 'none', confidence: 0 }, releaseText: 'Movie.2024.1080p.WEB-DL', score: 0, reasons: [], filenameMatch,
  ...(verified ? { verification: { ok: true, status: 'verified', agreement: .96, timingAnchored: true } as never } : {}),
});

describe('formatter guide', () => {
  it('documents every variable and tool the formatter accepts, and nothing else', () => {
    expect([...documentedNames.variables].sort()).toEqual([...formatterNames.variables].sort());
    expect([...documentedNames.tools].sort()).toEqual([...formatterNames.tools].sort());
  });
  it('only shows examples setup accepts, rendered by the real formatter', () => {
    for (const e of guideExamples()) expect(validAioTemplate(e.template), e.template).toBe(true);
    expect(guideExamples().find(e => e.template.includes('>=66'))!.result).toBe('🟢 66% file match');
    const text = formatterGuideText();
    expect(text).toContain('subtitle.filenameMatch');
    expect(text).toContain('{tools.hideResult}');
    expect(formatterGuidePage()).toContain('data-locale="ar"');
    expect(formatterGuidePage()).not.toMatch(/aiostreams/i);
    expect(formatterGuideText()).not.toMatch(/aiostreams/i);
    expect(formatterGuideText().indexOf('Instructions for the AI')).toBeLessThan(formatterGuideText().indexOf('## Syntax'));
  });
  it('serves the page and the plain text', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'subsyncer-fmt-')); dirs.push(dir);
    const server = createServer(createApp(loadConfig({ PUBLIC_MODE: 'true', PUBLIC_URL: 'https://subs.example' }), { users: new UserConfigStore(dir) }));
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    try {
      const origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
      const page = await fetch(origin + '/formatter');
      expect(page.status).toBe(200);
      expect(await page.text()).toContain('Copy for AI');
      const text = await fetch(origin + '/formatter.txt');
      expect(text.headers.get('content-type')).toContain('text/plain');
      expect(await text.text()).toContain('# SubSyncer result formatter');
      expect((await fetch(origin + '/ui/formatter.css')).status).toBe(200);
      expect((await fetch(origin + '/ui/formatter.js')).status).toBe(200);
    } finally { await new Promise<void>(resolve => server.close(() => resolve())); }
  });
});

describe('66% filename match rules', () => {
  const hide = '{subtitle.filenameMatch::<66["{tools.hideResult}"||""]}{subtitle.language}';
  it('hides rows below the threshold and keeps the rest', () => {
    expect(formatterHidesResult(row(40), 0, 2, 'en', hide)).toBe(true);
    expect(formatterHidesResult(row(66), 0, 2, 'en', hide)).toBe(false);
    expect(formatterHidesResult(row(undefined), 0, 2, 'en', hide)).toBe(false);
    expect(formatterHidesResult(row(40), 0, 2, 'en', '{subtitle.language}')).toBe(false);
    expect(renderAioTemplate('{tools.hideResult}x', {})).toBe('x');
  });
  it('keeps filenameMatch when the timing percent is measured', () => {
    expect(formatResultLabel(row(70, true), 0, 2, 'en', '{subtitle.filenameMatch::>=66["🟢"||"🟡"]} {subtitle.filenameMatch}%')).toBe('🟢 70%');
  });
  it('accepts hideResult and provider in setup', () => {
    expect(validAioTemplate(hide)).toBe(true);
    expect(validAioTemplate('{subtitle.provider}')).toBe(true);
    expect(validAioTemplate('{tools.nope}')).toBe(false);
  });
});
