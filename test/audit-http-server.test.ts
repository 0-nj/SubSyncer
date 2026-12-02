import { afterEach, describe, expect, it } from 'vitest';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/server.js';
import { loadConfig } from '../src/config.js';
import { SECRET_MASK, UserConfigStore, unmaskUserConfig, validateUserConfig } from '../src/user-config.js';

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

async function serve(run: (origin: string, users: UserConfigStore) => Promise<void>, env: Record<string, string> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'subsyncer-audit-http-')); dirs.push(dir);
  const users = new UserConfigStore(dir);
  const server = createServer(createApp(loadConfig({ PUBLIC_MODE: 'true', PUBLIC_URL: 'https://subs.example', ...env }), { users }));
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  try { await run('http://127.0.0.1:' + (server.address() as AddressInfo).port, users); }
  finally { await new Promise<void>(resolve => server.close(() => resolve())); }
}

describe('saved credentials', () => {
  it('round-trips placeholders on a preference-only save and keeps every stored secret', async () => serve(async (origin, users) => {
    const saved = validateUserConfig({ subdlApiKey: 'stored-subdl-key', torboxApiKey: 'stored-torbox-key', streamAddons: ['https://video.example/private-path/manifest.json'] });
    const token = users.save(saved);
    const loaded = await (await fetch(origin + '/api/config/' + token)).json() as { config: Record<string, unknown> };
    expect(JSON.stringify(loaded)).not.toContain('stored-subdl-key');
    expect(JSON.stringify(loaded)).not.toContain('private-path');
    const { savedSecrets: _saved, ...form } = loaded.config;
    const response = await fetch(origin + '/api/config/' + token, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...form, preferSynced: true }) });
    expect(response.status).toBe(201);
    expect(users.get(token)).toMatchObject({ preferSynced: true, subdlApiKey: 'stored-subdl-key', torboxApiKey: 'stored-torbox-key', streamAddons: ['https://video.example/private-path/manifest.json'] });
  }));

  it('refuses a placeholder that has no stored value or points a saved URL at another host', () => {
    const stored = validateUserConfig({ subdlApiKey: 'stored-key', streamAddons: ['https://video.example/secret/manifest.json'] });
    expect(unmaskUserConfig({ subdlApiKey: SECRET_MASK }, stored).subdlApiKey).toBe('stored-key');
    expect(() => unmaskUserConfig({ subsourceApiKey: SECRET_MASK }, stored)).toThrow('Enter it again');
    expect(() => unmaskUserConfig({ subdlApiKey: SECRET_MASK }, null)).toThrow('Enter it again');
    expect(() => unmaskUserConfig({ streamAddons: ['https://attacker.example/' + SECRET_MASK + '0/manifest.json'] }, stored)).toThrow('Enter it again');
  });
});

describe('deleting an installation', () => {
  it('checks the origin, reports a missing install and removes the configuration', async () => serve(async (origin, users) => {
    const token = users.save(validateUserConfig({}));
    expect((await fetch(origin + '/api/config/' + token, { method: 'DELETE', headers: { Origin: 'https://another.example' } })).status).toBe(403);
    expect(users.get(token)).not.toBeNull();
    const missing = await fetch(origin + '/api/config/' + 'z'.repeat(32), { method: 'DELETE' });
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ err: 'Configuration not found' });
    expect((await fetch(origin + '/api/config/' + token, { method: 'DELETE' })).status).toBe(200);
    expect(users.get(token)).toBeNull();
  }));
});

describe('response headers', () => {
  it('sends security headers and a CSP on public pages', async () => serve(async origin => {
    for (const path of ['/', '/faq', '/configure']) {
      const response = await fetch(origin + path);
      expect(response.headers.get('x-content-type-options'), path).toBe('nosniff');
      expect(response.headers.get('x-frame-options'), path).toBe('DENY');
      expect(response.headers.get('content-security-policy'), path).toContain("frame-ancestors 'none'");
    }
  }));

  it('serves an install manifest that always revalidates by ETag and answers a matching revalidation with 304', async () => serve(async (origin, users) => {
    const token = users.save(validateUserConfig({}));
    const first = await fetch(origin + '/u/' + token + '/manifest.json');
    expect(first.status).toBe(200);
    expect(first.headers.get('cache-control')).toBe('private, no-cache');
    const etag = first.headers.get('etag')!;
    expect(etag).toMatch(/^".+"$/);
    expect((await first.json() as { id: string }).id).toBeTruthy();
    expect((await fetch(origin + '/u/' + token + '/manifest.json', { headers: { 'If-None-Match': etag } })).status).toBe(304);
  }));
});

describe('authenticating proxy', () => {
  it('ignores a remote-user header that does not come from a trusted proxy peer', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'subsyncer-audit-proxy-')); dirs.push(dir);
    const users = new UserConfigStore(dir), token = users.save(validateUserConfig({}));
    const app = createApp(loadConfig({ PUBLIC_MODE: 'true', PUBLIC_URL: 'https://subs.example', TRUST_AUTH_PROXY: 'true' }), { users });
    const call = async (remoteAddress: string) => {
      const req = Readable.from([]) as unknown as IncomingMessage;
      Object.assign(req, { method: 'GET', url: '/api/config/' + token, headers: { 'remote-user': 'owner', host: 'subs.example' }, socket: { remoteAddress } });
      let status = 0;
      const res = { setHeader: () => {}, writeHead: (code: number) => { status = code; }, end: () => {} } as unknown as ServerResponse;
      await app(req, res); return status;
    };
    expect(await call('203.0.113.9')).toBe(401);
    expect(await call('127.0.0.1')).toBe(200);
  });
});
