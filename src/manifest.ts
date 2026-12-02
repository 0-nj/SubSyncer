/** Manifest, declared locally: the upstream's would leak identifiers (AIOStreams ids embed the config UUID). */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** Version from package.json, so the manifest cannot drift from the release. */
function readVersion(): string {
  try {
    const pkg = fileURLToPath(new URL('../package.json', import.meta.url));
    return (JSON.parse(readFileSync(pkg, 'utf8')) as { version?: string }).version ?? '0.0.0';
  } catch {
    return '0.0.0';
  }
}

const VERSION = readVersion();

export interface ManifestOptions {
  name: string;
  /** When set, this instance serves only the nth-ranked subtitle. */
  rank?: number | null;
  /** Public origin, used to point at the icon this server serves itself. */
  publicUrl?: string;
  streamWrapper?: boolean;
}

/** Names for rank-pinned instances; static, so they describe the position, not the release. */
export function rankName(base: string, rank: number): string {
  if (rank === 1) return `${base} 1 · best match`;
  return `${base} ${rank}`;
}

export function buildManifest({ name, rank, publicUrl, streamWrapper }: ManifestOptions): Record<string, unknown> {
  const pinned = typeof rank === 'number';
  const streaming=!!streamWrapper&&!pinned;
  return {
    id: pinned ? `${process.env.ADDON_ID ?? 'com.subsyncar'}.r${rank}` : (process.env.ADDON_ID ?? 'com.subsyncar'),
    version: VERSION,
    name: pinned ? rankName(name, rank!) : name,
    description: pinned
      ? `Position ${rank} of SubSyncer's ranked subtitles. Install several of these to tell rows apart on clients that show only the addon name.`
      : 'Ranks, verifies and repairs subtitles so the best match for the release you are playing is first.',
    // Served by this instance so the icon cannot go missing. PNG, not SVG:
    // native clients (Nuvio) cannot render SVG logos.
    ...(publicUrl ? { logo: `${publicUrl}/logo.png?v=${VERSION}` } : {}),
    resources: ['subtitles'], types: ['movie', 'series'], idPrefixes: ['tt', 'tmdb:', 'kitsu', 'mal:', 'myanimelist:', 'anilist:', 'anidb:', 'tvdb:', 'tvmaze:'], catalogs: [],
    ...(streaming?{resources:[
      {name:'subtitles',types:['movie','series'],idPrefixes:['tt','tmdb:','kitsu','mal:','myanimelist:','anilist:','anidb:','tvdb:','tvmaze:']},
      {name:'stream',types:['movie','series'],idPrefixes:['tt','tmdb:','kitsu','mal:','myanimelist:']},
    ]}:{}),
    behaviorHints: { configurable: true, configurationRequired: false },
    // stremio-addons.net ownership claim (public signature it issued), on the main manifest only.
    ...(!pinned && /^[A-Za-z0-9._-]{20,2000}$/.test(process.env.STREMIO_ADDONS_SIGNATURE ?? '')
      ? { stremioAddonsConfig: { issuer: 'https://stremio-addons.net', signature: process.env.STREMIO_ADDONS_SIGNATURE } } : {}),
  };
}
