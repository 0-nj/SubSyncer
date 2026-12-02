import { describe, expect, it } from 'vitest';
import { premiumizeCloudFile, premiumizeTorrentFile, validateTimingConnections, findVideoFiles } from '../src/video-sync/sources.js';
import { loadConfig } from '../src/config.js';
import { applyUserConfig, validateUserConfig, maskUserConfig } from '../src/user-config.js';

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
const hint = { filename: 'Show.S01E02.1080p.WEB.mkv', videoSize: 2_000_000_000 };

describe('Premiumize video timing', () => {
  it('finds the playing file in the cloud and asks for its link with the bearer key', async () => {
    const asked: string[] = [];
    const fetcher = (async (url: string, init?: RequestInit) => {
      asked.push(String(url)); expect((init?.headers as Record<string, string>).Authorization).toBe('Bearer pm-key-1234567890');
      if (String(url).endsWith('/item/listall')) return json({ status: 'success', files: [
        { id: 'a1', name: 'Show.S01E01.1080p.WEB.mkv', path: 'Show/Show.S01E01.1080p.WEB.mkv', size: 1_900_000_000 },
        { id: 'b2', name: 'Show.S01E02.1080p.WEB.mkv', path: 'Show/Show.S01E02.1080p.WEB.mkv', size: 2_000_000_000 },
      ] });
      if (String(url).includes('/item/details?id=b2')) return json({ status: 'success', id: 'b2', link: 'https://cdn.pm.example/dl/b2/Show.S01E02.mkv' });
      throw Error('unexpected ' + url);
    }) as typeof fetch;
    const file = await premiumizeCloudFile('pm-key-1234567890', hint, fetcher, true);
    expect(file).toEqual({ url: 'https://cdn.pm.example/dl/b2/Show.S01E02.mkv', name: 'Show.S01E02.1080p.WEB.mkv', size: 2_000_000_000, source: 'premiumize' });
    expect(asked.some(u => u.includes('apikey'))).toBe(false);
  });
  it('opens a cached torrent through directdl and keeps only the playing file', async () => {
    const fetcher = (async (url: string, init?: RequestInit) => {
      expect(String(url)).toBe('https://www.premiumize.me/api/transfer/directdl'); expect(init?.method).toBe('POST');
      expect(String(init?.body)).toBe('src=magnet%3A%3Fxt%3Durn%3Abtih%3A' + 'a'.repeat(40));
      return json({ status: 'success', content: [
        { path: 'Show/Show.S01E01.1080p.WEB.mkv', size: 1_900_000_000, link: 'https://cdn.pm.example/1' },
        { path: 'Show/Show.S01E02.1080p.WEB.mkv', size: 2_000_000_000, link: 'https://cdn.pm.example/2' },
      ] });
    }) as typeof fetch;
    expect((await premiumizeTorrentFile('k', 'A'.repeat(40), hint, fetcher))?.url).toBe('https://cdn.pm.example/2');
    expect(await premiumizeTorrentFile('k', 'not-a-hash', hint, fetcher)).toBeNull();
  });
  it('uses a stream row\'s info hash with the install\'s Premiumize key, never the addon link', async () => {
    const config = { ...applyUserConfig(loadConfig({ PUBLIC_MODE: 'true' }), validateUserConfig({ language: 'ar', premiumizeApiKey: 'pm-key-1234567890', streamAddons: ['https://aio.example/x/manifest.json'] })) };
    const fetcher = (async (url: string) => {
      if (String(url).endsWith('/item/listall')) return json({ status: 'success', files: [] });
      if (String(url).startsWith('https://aio.example/x/stream/')) return json({ streams: [{ name: '[PM+] AIO', url: 'https://aio.example/play/1', infoHash: 'b'.repeat(40), behaviorHints: { filename: hint.filename, videoSize: hint.videoSize } }] });
      if (String(url).endsWith('/transfer/directdl')) return json({ status: 'success', content: [{ path: hint.filename, size: hint.videoSize, link: 'https://cdn.pm.example/2' }] });
      throw Error('unexpected ' + url);
    }) as typeof fetch;
    const files = await findVideoFiles(config, hint, 'series', 'tt1:1:2', { fetch: fetcher, skipImmediateRefresh: true });
    expect(files).toEqual([{ url: 'https://cdn.pm.example/2', name: hint.filename, size: hint.videoSize, source: 'premiumize' }]);
  });
  it('checks the key on account/info and keeps it secret in saved settings', async () => {
    const fetcher = (async () => json({ status: 'success', customer_id: '123', premium_until: 1999999999 })) as unknown as typeof fetch;
    const config = applyUserConfig(loadConfig({ PUBLIC_MODE: 'true' }), validateUserConfig({ language: 'ar', premiumizeApiKey: 'pm-key-1234567890' }));
    expect(await validateTimingConnections(config, fetcher)).toEqual([expect.objectContaining({ id: 'premiumize', valid: true })]);
    const bad = (async () => json({ status: 'error', message: 'not logged in' })) as unknown as typeof fetch;
    expect((await validateTimingConnections(config, bad))[0]?.valid).toBe(false);
    expect(JSON.stringify(maskUserConfig(validateUserConfig({ premiumizeApiKey: 'pm-key-1234567890' })))).not.toContain('pm-key-1234567890');
  });
});
