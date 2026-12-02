import type { RawSubtitle } from './types.js';

/** OpenSubtitles API is primary; the keyless V3 addon remains a fallback. */
export function isPrimarySubtitleSource(raw: RawSubtitle): boolean {
  if (raw.origin === 'user-addon') return false;
  const source = String(raw.upstream ?? raw.source ?? '').toLowerCase();
  return source === 'subdl' || source === 'subsource' || source === 'opensubtitles-api' || source === 'wyzie' || source.startsWith('wyzie-');
}

/** Rows built by our own code; only these may claim a hash match or feed automatic sync (addons can forge flags). */
export function isTrustedSubtitleOrigin(raw: Pick<RawSubtitle,'origin'>): boolean {
  return raw.origin === 'first-party' || raw.origin === 'builtin';
}
