/**
 * Per-anime arc keywords. Databases number arcs differently, so a season query returns a mix of arcs.
 * Each Cinemeta season maps to place/event keywords (romaji and English, punctuation ignored) that
 * name its arc, so matching subtitles are kept and other arcs dropped. Avoid character names.
 */

export type ArcMap = Record<number, string[]>;

const ARCS: Record<string, ArcMap> = {
  // Demon Slayer: Kimetsu no Yaiba (tt9335498). Cinemeta season → arc keywords.
  tt9335498: {
    1: ['unwavering resolve', 'kamado tanjirou risshi', 'tanjiro kamado risshi', 'risshi hen'],
    2: ['mugen train', 'mugen ressha', 'ressha hen', 'infinity train'],
    3: ['entertainment district', 'yuukaku', 'yukaku', 'yukaku hen'],
    4: ['swordsmith village', 'swordsmith', 'katanakaji', 'sato hen'],
    5: ['hashira training', 'hashira geiko', 'geiko hen', 'pillar training'],
    6: ['infinity castle', 'mugenjou', 'mugen jou', 'mugenjo'],
  },
};

/** Arc keywords for the requested season, or [] when the anime is not mapped. */
export function arcKeywords(imdbId: string, season: number): string[] {
  return ARCS[imdbId]?.[season] ?? [];
}

/** Arc keywords for every *other* season of the same anime. */
export function foreignArcKeywords(imdbId: string, season: number): string[] {
  const map = ARCS[imdbId];
  if (!map) return [];
  const out: string[] = [];
  for (const [s, kws] of Object.entries(map)) {
    if (Number(s) !== season) out.push(...kws);
  }
  return out;
}

