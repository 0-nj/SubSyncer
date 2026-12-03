import {it,expect} from 'vitest';
import {previewResultFormat} from '../src/label/formats.js';
import {configurePage} from '../src/configure.js';
import {loadConfig} from '../src/config.js';

it('setup preview rows use the picked subtitle language', () => {
  const out=previewResultFormat('{rank}. {language} · {sync}','en','ro');
  expect(out.valid).toBe(true);
  expect(out.labels.join('\n')).toContain('Romanian');
  expect(out.labels.join('\n')).not.toContain('Arabic');
});
it('setup: missing Customize choices are shown at that step and the guided setup goes back to it', () => {
  const html=configurePage(loadConfig({PUBLIC_MODE:'true'}));
  expect(html).toContain('id="customize-error"');
  expect(html).toContain("subsyncer:goto");
  expect(html).toContain("!=='ar'){aioPreview(format);return;}");
});
