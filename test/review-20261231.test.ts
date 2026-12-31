// Fixes from the production review of 2026-12-31.
import { expect, it } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { strToU8, zipSync } from 'fflate';
import { dropNotation } from '../src/ai/provider.js';
import { extractSubtitle } from '../src/archive.js';
import { storageIndex } from '../src/storage-index.js';

it('takes the gender code out of translated text', () => {
  expect(dropNotation('Get lost!', 'g:m>f\nاغرب عن وجهي')).toBe('اغرب عن وجهي');
  expect(dropNotation('- What?', '- g:m>m\nماذا؟')).toBe('ماذا؟');
  expect(dropNotation('Be sure.', 'g:m>m أريدك أن تكون متأكدا')).toBe('أريدك أن تكون متأكدا');
  expect(dropNotation('Wait.', 'g:m>p,f\nانتظروا')).toBe('انتظروا');
  expect(dropNotation('Oh.', 'g:f')).toBe('');
});
it('turns a line break written as text into a line break', () => {
  expect(dropNotation('One two', 'واحد\\nاثنان')).toBe('واحد\nاثنان');
  expect(dropNotation('C:\\new', 'C:\\new')).toBe('C:\\new');
});
it('leaves ordinary text alone', () => {
  for (const t of ['Doug: hello', 'g: force', 'هل تعرف G: ؟', '- نعم\n- لا']) expect(dropNotation('x', t)).toBe(t);
});
it('names what an archive without a subtitle held', async () => {
  await expect(extractSubtitle(zipSync({ 'a/readme.txt': strToU8('x') }))).rejects.toThrow('no subtitle file (readme.txt)');
});
it('does not wait for the disk on every save', () => {
  expect(storageIndex(mkdtempSync(join(tmpdir(), 'idx-')), 'x').prepare('PRAGMA synchronous').get()).toEqual({ synchronous: 1 });
});
