import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { DailyBudget, DailyLimitError } from '../src/daily-budget.js';
import { SyncDailyBudget, DailySyncLimitError } from '../src/sync-budget.js';
import { bypassAppLimits, testingConfig } from '../src/testing-limits.js';
import { loadConfig } from '../src/config.js';

const owner = 'a'.repeat(32), other = 'b'.repeat(32);
const dirs: string[] = [];
afterEach(() => { vi.unstubAllEnvs(); dirs.splice(0).forEach(dir => rmSync(dir, { recursive: true, force: true })); });
const enable = () => vi.stubEnv('TEST_LIMIT_BYPASS_INSTALL_HASHES', createHash('sha256').update(owner).digest('hex'));

it('requires an operator exemption for the exact installation', () => {
  expect(bypassAppLimits(owner)).toBe(false);
  enable();
  expect(bypassAppLimits(owner)).toBe(true);
  expect(bypassAppLimits(other)).toBe(false);
  expect(bypassAppLimits('instance')).toBe(false);
  const base = loadConfig({ PUBLIC_MODE: 'true' });
  expect(testingConfig(owner, base).testingLimitBypass).toBe(true);
  expect(testingConfig(other, base).testingLimitBypass).toBeUndefined();
});

it('counts AI reservations past the cap without changing displayed limits', () => {
  const budget = new DailyBudget(2);
  for (let i = 0; i < 4; i++) budget.reserve('account', Date.now(), true);
  expect(budget.status('account')).toMatchObject({ limit: 2, used: 4, remaining: 0 });
  expect(() => budget.reserve('account')).toThrow(DailyLimitError);
});

it('persists extra sync usage and safely re-enforces the cap when testing is disabled', () => {
  const dir = mkdtempSync(join(tmpdir(), 'subsyncer-testing-limits-')); dirs.push(dir);
  enable(); vi.stubEnv('SYNC_DAILY_LIMIT','3'); const budget = new SyncDailyBudget(dir);
  for (let i = 0; i < 5; i++) budget.reserve(owner);
  expect(new SyncDailyBudget(dir).status(owner)).toMatchObject({ limit: 3, used: 5, remaining: 0, enforced: false });
  for (let i = 0; i < 3; i++) budget.reserve(other);
  expect(() => budget.reserve(other)).toThrow(DailySyncLimitError);
  vi.stubEnv('TEST_LIMIT_BYPASS_INSTALL_HASHES', '');
  expect(budget.status(owner)).toMatchObject({ used: 5, remaining: 0 });
  expect(() => budget.reserve(owner)).toThrow(DailySyncLimitError);
});

it('does not impose a local daily provider download cap', async () => {
  const { ProviderHub } = await import('../src/providers.js');
  const hub = new ProviderHub((async url => String(url).includes('api.subdl.com')
    ? Response.json({ subtitles: [{ url: '/subtitle/test.zip', language: 'ar' }] })
    : new Response('1\n00:00:01,000 --> 00:00:03,000\nHello\n')) as typeof fetch, '');
  const base = { ...loadConfig({ PUBLIC_MODE: 'true', PUBLIC_URL: 'https://subs.example' }), subdlApiKey: 'test-key' };
  const download = async (episode: number, bypass = false) => {
    const result = await hub.search({ ...base, testingLimitBypass: bypass }, 'series', `tt1:1:${episode}`);
    expect(result.subtitles).toHaveLength(1);
    const token = new URL(result.subtitles[0]!.url).pathname.split('/')[2]!.replace('.srt', '');
    return hub.download(token);
  };
  for (let i = 1; i <= 100; i++) await download(i);
  await expect(download(101)).resolves.toContain('Hello');
  await expect(download(102, true)).resolves.toContain('Hello');
});
