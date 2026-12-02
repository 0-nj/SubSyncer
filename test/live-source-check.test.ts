import { afterEach, describe, expect, it } from 'vitest';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/server.js';
import { loadConfig } from '../src/config.js';
import { SECRET_MASK, UserConfigStore, validateUserConfig } from '../src/user-config.js';
import { ProviderHub } from '../src/providers.js';

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

async function serve(run: (origin: string) => Promise<void>) {
  const dir = mkdtempSync(join(tmpdir(), 'subsyncer-live-check-')); dirs.push(dir);
  const server = createServer(createApp(loadConfig({ PUBLIC_MODE: 'true', PUBLIC_URL: 'https://subs.example' }), { users: new UserConfigStore(dir) }));
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  try { await run('http://127.0.0.1:' + (server.address() as AddressInfo).port); }
  finally { await new Promise<void>(resolve => server.close(() => resolve())); }
}
const ask = (origin: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(origin + '/api/validate/source', { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });

describe('live connection checks', () => {
  it('refuses other origins and unknown connections', async () => serve(async origin => {
    expect((await ask(origin, { kind: 'subdl', values: { subdlApiKey: 'x' } }, { Origin: 'https://another.example' })).status).toBe(403);
    const unknown = await ask(origin, { kind: 'admin', values: {} });
    expect(unknown.status).toBe(400);
    expect(await unknown.json()).toMatchObject({ valid: false, err: 'Unknown connection' });
  }));

  it('never resolves a saved-key placeholder without the matching install', async () => serve(async origin => {
    const response = await ask(origin, { kind: 'subdl', values: { subdlApiKey: SECRET_MASK } });
    expect(response.status).toBe(400);
    expect(((await response.json()) as { valid: boolean }).valid).toBe(false);
  }));

  it('checks one streaming manifest at a time and never fetches private addresses', async () => serve(async origin => {
    expect((await ask(origin, { kind: 'stream-addon', values: { streamAddons: ['https://a.example/manifest.json', 'https://b.example/manifest.json'] } })).status).toBe(400);
    const local = await ask(origin, { kind: 'stream-addon', values: { streamAddons: [origin + '/manifest.json'] } });
    expect(local.status).toBe(200);
    expect(await local.json()).toMatchObject({ kind: 'stream-addon', valid: false });
  }));

  it('returns saved keys only for an existing install and its own site', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'subsyncer-keys-')); dirs.push(dir);
    const users = new UserConfigStore(dir);
    const token = users.save(validateUserConfig({ subdlApiKey: 'stored-subdl-key', streamAddons: ['https://video.example/private/manifest.json'] }));
    const server = createServer(createApp(loadConfig({ PUBLIC_MODE: 'true', PUBLIC_URL: 'https://subs.example' }), { users }));
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
    try {
      const keys = await fetch(origin + '/api/config/' + token + '/keys');
      expect(keys.status).toBe(200);
      expect(((await keys.json()) as { keys: Record<string, unknown> }).keys).toMatchObject({ subdlApiKey: 'stored-subdl-key', streamAddons: ['https://video.example/private/manifest.json'] });
      expect((await fetch(origin + '/api/config/' + 'z'.repeat(32) + '/keys')).status).toBe(404);
      expect((await fetch(origin + '/api/config/' + token + '/keys', { headers: { Origin: 'https://another.example' } })).status).toBe(403);
    } finally { await new Promise<void>(resolve => server.close(() => resolve())); }
  });

  it('saves with keys that just passed their live check without checking them again', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'subsyncer-passed-')); dirs.push(dir);
    const providers = new ProviderHub(); let calls = 0;
    providers.validate = (async c => { calls++; return [{ id: 'subdl', name: 'SubDL', valid: c.subdlApiKey === 'good-key', message: '' }]; }) as ProviderHub['validate'];
    const server = createServer(createApp(loadConfig({ PUBLIC_MODE: 'true', PUBLIC_URL: 'https://subs.example' }), { users: new UserConfigStore(dir), providers }));
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
    const validate = (subdlApiKey: string) => fetch(origin + '/api/validate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ subdlApiKey, language: 'ar', resultLocale: 'en' }) });
    try {
      expect(await (await ask(origin, { kind: 'subdl', values: { subdlApiKey: 'good-key' } })).json()).toMatchObject({ valid: true });
      expect(await (await ask(origin, { kind: 'subdl', values: { subdlApiKey: 'bad-key' } })).json()).toMatchObject({ valid: false });
      calls = 0;
      const passed = await validate('good-key');
      expect(passed.status).toBe(200);
      expect(await passed.json()).toMatchObject({ valid: true, validationToken: expect.any(String) });
      expect(calls).toBe(0);
      // A key that failed (or was never checked) still gets the full check, and is still refused.
      expect((await validate('bad-key')).status).toBe(422);
      expect(calls).toBe(1);
    } finally { await new Promise<void>(resolve => server.close(() => resolve())); }
  });

  it('allows only Ko-fi in frames', async () => serve(async origin => {
    const csp = (await fetch(origin + '/')).headers.get('content-security-policy') ?? '';
    expect(csp).toContain('frame-src https://ko-fi.com;');
    expect(csp).toContain("frame-ancestors 'none'");
  }));
});
