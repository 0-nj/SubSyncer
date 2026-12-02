import { afterEach, describe, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomBytes } from 'node:crypto';
import { AITranslationService, PUBLIC_SCOPE } from '../src/ai/service.js';
import { parseAISubtitles, sha256, timingHash } from '../src/ai/subtitles.js';
import type { AIArtifact } from '../src/ai/types.js';

const dirs: string[] = [];
afterEach(async () => { for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true }); });
const srt = Array.from({ length: 40 }, (_, i) => `${i + 1}\n00:00:${String(i).padStart(2, '0')},000 --> 00:00:${String(i).padStart(2, '0')},900\nهذا حوار عربي واضح رقم ${i + 1}`).join('\n\n') + '\n';

async function setup() {
  const dir = await mkdtemp(join(tmpdir(), 'subsyncer-upload-review-')); dirs.push(dir);
  const service = new AITranslationService({ cacheDir: dir });
  const cache = (service as unknown as { cache: { put(a: AIArtifact): Promise<void> } }).cache;
  const upload = async (scope: string) => {
    const cues = parseAISubtitles(srt);
    const artifact: AIArtifact = { id: randomBytes(24).toString('base64url'), key: randomBytes(32).toString('hex'), srt, createdAt: Date.now(), provider: 'gemini', model: 'auto', sourceLanguage: 'auto', targetLanguage: 'ar', public: false,
      metadata: { mediaId: 'tt123:1:2', mediaType: 'series', title: 'Show.S01E02.1080p.srt', source: 'upload' }, cueCount: cues.length, contentHash: sha256(srt), timingHash: timingHash(cues), scopeHash: sha256(scope), cacheHit: false };
    await cache.put(artifact);return artifact;
  };
  return { service, upload };
}

describe('private uploads', () => {
  it('reach only their owner until an admin makes them public', async () => {
    const { service, upload } = await setup();
    const own = await upload('owner-scope');
    expect((await service.ownForMedia('owner-scope', 'tt123:1:2', 'series')).map(a => a.id)).toEqual([own.id]);
    expect(await service.ownForMedia('someone-else', 'tt123:1:2', 'series')).toEqual([]);
    expect(await service.ownForMedia('owner-scope', 'tt123:1:3', 'series')).toEqual([]);
    expect(await service.publicForMedia('tt123:1:2', 'series')).toEqual([]);

    const published = await service.publishArtifact(own.id);
    expect(published).toMatchObject({ id: own.id, public: true, scopeHash: sha256(PUBLIC_SCOPE) });
    expect((await service.publicForMedia('tt123:1:2', 'series')).map(a => a.id)).toEqual([own.id]);
    expect(await service.ownForMedia('owner-scope', 'tt123:1:2', 'series')).toEqual([]);
    // The download link stays the same file.
    expect((await service.lookup(own.id))?.srt).toBe(srt);
  });

  it('refuses unknown files', async () => {
    const { service } = await setup();
    await expect(service.publishArtifact('x'.repeat(32))).rejects.toThrow('Cached subtitle not found');
  });
});
