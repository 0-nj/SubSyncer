import { isPrimarySubtitleSource, isTrustedSubtitleOrigin } from '../source-priority.js';
import { timingReady } from '../label/timing.js';
import { isAmbiguous } from '../verify/cues.js';
import { canonicalLanguage } from '../languages.js';
/** Candidate scoring (Subliminal-style weighted matches). The hash weight exceeds all others combined. */
import type { Candidate, ParsedRelease, RawSubtitle, RequestExtras } from '../types.js';

export const WEIGHTS = {
  group: 40,
  source: 18,
  resolution: 10,
  videoCodec: 6,
  audioCodec: 3,
  streamingService: 5,
  edition: 20,
  broadcastRegion: 20,
  episode: 14,
  season: 10,
  year: 8,
  title: 4,
} as const;

/** Strictly greater than the sum of all other weights, so a hash match wins. */
export const HASH_WEIGHT =
  // Covers identity, timing, boosts and mismatch penalties as well as name matches.
  1000 + Object.values(WEIGHTS).reduce((a, b) => a + b, 0);

/** OpenSubtitles' `moviehash_match` is hand-linked and sometimes wrong, so it weighs like a name match. Our own stored hashes keep HASH_WEIGHT. */
export const PROVIDER_HASH_WEIGHT = 60;

/** Applied only when at least one non-SDH candidate survives. */
export const SDH_PENALTY = 25;

/** Penalties when both sides state a value and it differs; silence stays free. */
export const MISMATCH_PENALTIES = {
  source: 16,
  resolution: 8,
  videoCodec: 6,
} as const;

/** Release names the requested episode title: near-definitive, weighted above a group match. */
export const IDENTITY_WEIGHT = 50;

/** Shortest title worth matching on; shorter ones invite coincidental hits. */
const MIN_IDENTITY_LENGTH = 8;

/** True when the release text contains the episode title, ignoring punctuation. */
export function matchesEpisodeTitle(releaseText: string, episodeTitle: string | undefined): boolean {
  if (!episodeTitle) return false;
  const t = normalise(episodeTitle);
  if (t.length < MIN_IDENTITY_LENGTH) return false;
  return normalise(releaseText).includes(t);
}

/** Every name an upstream gave a subtitle, for release matching. */
export function subtitleNames(raw: RawSubtitle): string[] {
  return [raw.releaseName, raw.fileName, raw.title, raw.label].filter(
    (s): s is string => typeof s === 'string' && s.trim().length > 0,
  );
}

/** Whether any subtitle's name carries the episode title — i.e. an anchor exists. */
export function hasTitleBearingSub(subs: RawSubtitle[], episodeTitle: string | undefined): boolean {
  if (!episodeTitle) return false;
  return subs.some((s) => subtitleNames(s).some((n) => matchesEpisodeTitle(n, episodeTitle)));
}

/** Shortest arc keyword worth matching; arc names are curated, so shorter than the episode-title floor. */
const MIN_ARC_LENGTH = 6;

/** Whether any of the names carries one of the keywords (punctuation ignored). */
function matchesAnyKeyword(names: string[], keywords: string[] | undefined): boolean {
  if (!keywords || keywords.length === 0) return false;
  const haystacks = names.map(normalise);
  return keywords.some((k) => {
    const needle = normalise(k);
    return needle.length >= MIN_ARC_LENGTH && haystacks.some((h) => h.includes(needle));
  });
}

/** Whether any subtitle's name carries one of the requested arc's keywords. */
export function hasArcBearingSub(subs: RawSubtitle[], arcKeywords: string[] | undefined): boolean {
  return subs.some((s) => matchesAnyKeyword(subtitleNames(s), arcKeywords));
}

/** Max bonus for agreeing with the consensus timeline; the main signal when the name has no release group. */
export const TIMING_BONUS = 34;

/** Boost for the other name properties when the target names no release group. */
const NO_GROUP_MULTIPLIER = 1.6;

export interface ScoreOptions {
  /** Preference for the original audio with translated subtitles. */
  preferSubbed: boolean;
  /** Rank SDH releases below plain ones (default). SubSyncer turns it off: SDH stays equal unless the install filters it. */
  demoteSdh?: boolean;
  /** Remove candidates judged clear mismatches instead of ranking them low. */
  dropMismatches: boolean;
  /** The requested episode's authoritative title, when it could be resolved. */
  episodeTitle?: string;
  /** Keywords that name the requested arc (anime filed across season numbers). */
  arcKeywords?: string[];
  /** Keywords that name a *different* arc of the same anime. */
  foreignArcKeywords?: string[];
  /** Titles of the series' other episodes: a release naming one (and not the requested title) is another episode. */
  otherEpisodeTitles?: string[];
  /** Accepted language codes for the preferred language, e.g. ['en','eng']. */
  langPref?: string[];
  /** Drop non-preferred languages instead of demoting them. Default true. */
  dropOtherLangs?: boolean;
  /** Episode counted from the series start, for absolutely numbered anime releases. */
  absoluteEpisode?: number;
  /** Season and number the subtitle sites file this episode under, when they cut the anime differently. */
  alternate?: {season:number;episode:number};
  /** The title is anime: its arcs are filed under conflicting season numbers, so seasons are not compared. */
  anime?: boolean;
}

/** Penalty for a release naming another episode's title when mismatches are only demoted. */
export const OTHER_EPISODE_PENALTY = 200;

/** Penalty for a live-action episode file naming another season when mismatches are only demoted. */
export const SEASON_MISMATCH_PENALTY = 30;

/** 'match', 'mismatch', or 'unknown' (possibly absolute anime numbering); multi-episode releases match their range. */
export function episodeMatch(p: Pick<ParsedRelease,'parser'|'season'|'episode'|'episodeEnd'>, target: Pick<ParsedRelease,'season'|'episode'>, absoluteEpisode?: number, alternate?: {season:number;episode:number}): 'match'|'mismatch'|'unknown'|undefined {
  if (target.episode === undefined || p.episode === undefined) return undefined;
  const covers = (n: number) => n >= p.episode! && n <= Math.max(p.episode!, p.episodeEnd ?? p.episode!);
  if (covers(target.episode)) return 'match';
  // Where the subtitle sites file this episode (Black Clover S1E119 is their S3E17), or its running number under season 1.
  if (alternate && p.season === alternate.season && covers(alternate.episode)) return 'match';
  if (p.season === 1 && absoluteEpisode !== undefined && absoluteEpisode > target.episode && covers(absoluteEpisode)) return 'match';
  // A fansub "- 29" with no season marker may count from the first season.
  const maybeAbsolute = p.parser === 'anime' && p.season === undefined && p.episode > target.episode && (target.season ?? 1) > 1;
  if (!maybeAbsolute) return 'mismatch';
  if (absoluteEpisode === undefined || !Number.isSafeInteger(absoluteEpisode) || absoluteEpisode <= target.episode) return 'unknown';
  return covers(absoluteEpisode) ? 'match' : 'mismatch';
}

/** Sinks other languages below every preferred one (demote mode only; drop mode removes them). */
export const OTHER_LANG_PENALTY = 100_000;

/** True when `lang` is one of the accepted preferred codes (or no preference). */
export function langMatches(lang: string | undefined, pref: string[] | undefined): boolean {
  if (!pref || pref.length === 0) return true;
  const l = canonicalLanguage(lang ?? '');
  return pref.some((p) => l === canonicalLanguage(p));
}

export const DEFAULT_SCORE_OPTIONS: ScoreOptions = {
  preferSubbed: true,
  dropMismatches: true,
};

export function hasHashMatch(raw: Candidate['raw'], extras: RequestExtras): boolean {
  // Only our own adapters may vouch for an exact file; addon rows could forge it.
  if (!extras.videoHash || !isTrustedSubtitleOrigin(raw)) return false;
  const h = raw.moviehash;
  if (h === true) return true;
  if (typeof h === 'string' && h.toLowerCase() === extras.videoHash.toLowerCase()) return true;
  return false;
}

/** Score added for a hash match; zero when there is none. */
export function hashBonus(raw: Candidate['raw'], extras: RequestExtras): number {
  if (!hasHashMatch(raw, extras)) return 0;
  return raw.moviehash === true ? PROVIDER_HASH_WEIGHT : HASH_WEIGHT;
}

/** Score one candidate; `dropped` means remove it rather than rank it low. */
export function scoreCandidate(
  candidate: Candidate,
  target: ParsedRelease,
  extras: RequestExtras,
  options: ScoreOptions,
): { score: number; reasons: string[]; dropped?: string; identity?: boolean } {
  const reasons: string[] = [];
  const p = candidate.parsed;
  // Prefer direct providers; exact-file and measured video timing evidence
  // remain stronger than a provider preference.
  let score = isPrimarySubtitleSource(candidate.raw) ? 200 : 0;

  // --- disqualifications -------------------------------------------------

  // Wrong language: drop it, or in demote mode sink it below every preferred-language candidate.
  if (options.langPref && !langMatches(candidate.raw.lang, options.langPref)) {
    if (options.dropOtherLangs ?? true) {
      return { score: -1, reasons: ['other language'], dropped: 'other language' };
    }
    score -= OTHER_LANG_PENALTY;
    reasons.push('other language');
  }

  // A dub-timed track is not a taste mismatch but a sync failure: a dub is a
  // different vocal performance, so its cues drift against the original audio.
  if (options.preferSubbed && p.dub && !target.dub) {
    if (options.dropMismatches) return { score: -1, reasons: ['dub-timed'], dropped: 'dub-timed' };
    score -= 200;
    reasons.push('dub-timed');
  }

  // Wrong episode is never recoverable, however well everything else matches.
  const episode = episodeMatch(p, target, options.absoluteEpisode, options.alternate);
  if (episode === 'mismatch' && options.dropMismatches) {
    return { score: -1, reasons: ['wrong episode'], dropped: 'wrong episode' };
  }

  // --- positive evidence -------------------------------------------------

  // A release naming the episode title is the right episode whatever its season. Search every name field.
  const names = [...subtitleNames(candidate.raw), candidate.releaseText];

  // Arc identity: naming a different arc drops it, naming the requested arc anchors it; neither is left
  // to the title anchor and consensus timeline.
  const inRequestedArc = matchesAnyKeyword(names, options.arcKeywords);
  const inForeignArc = matchesAnyKeyword(names, options.foreignArcKeywords);
  if (inForeignArc && !inRequestedArc && options.dropMismatches) {
    return { score: -1, reasons: ['wrong arc'], dropped: 'wrong arc' };
  }

  const titleMatch = names.some((n) => matchesEpisodeTitle(n, options.episodeTitle));
  // Named after another episode of the series: the number in the name is off by one (pilot counted as 0) or wrong.
  if (!titleMatch && !inRequestedArc && options.otherEpisodeTitles?.length &&
    names.some((n) => options.otherEpisodeTitles!.some((t) => matchesEpisodeTitle(n, t)))) {
    if (options.dropMismatches) return { score: -1, reasons: ['other episode title'], dropped: 'wrong episode' };
    score -= OTHER_EPISODE_PENALTY;
    reasons.push('other episode title');
  }
  const identity = titleMatch || inRequestedArc;
  if (identity) {
    score += IDENTITY_WEIGHT;
    reasons.push(titleMatch ? 'episode match' : 'arc match');
  }

  // Anime arcs are filed under conflicting seasons, so only a live-action episode file (general parser, an
  // explicit episode) naming another season is a different episode; season packs stay ambiguous.
  if (!options.anime && !identity && p.parser === 'general' && p.episode !== undefined &&
    target.season !== undefined && p.season !== undefined && p.season !== target.season) {
    if (options.dropMismatches) return { score: -1, reasons: ['wrong season'], dropped: 'wrong season' };
    score -= SEASON_MISMATCH_PENALTY;
    reasons.push('other season');
  }

  const hash = hashBonus(candidate.raw, extras);
  if (hash > 0) {
    score += hash;
    reasons.push('exact file match');
  }

  // With no group on the target, the group weight can never fire, so the other
  // name-derived properties carry the decision.
  const boost = target.group ? 1 : NO_GROUP_MULTIPLIER;

  if (target.group && p.group && target.group === p.group) {
    score += WEIGHTS.group;
    reasons.push(p.group);
  }
  if (target.source && p.source) {
    if (target.source === p.source) {
      score += WEIGHTS.source * boost;
      reasons.push(p.source.toUpperCase());
    } else {
      score -= MISMATCH_PENALTIES.source;
    }
  }
  if (target.resolution && p.resolution) {
    if (target.resolution === p.resolution) {
      score += WEIGHTS.resolution * boost;
    } else {
      score -= MISMATCH_PENALTIES.resolution;
    }
  }
  if (target.videoCodec && p.videoCodec) {
    score += target.videoCodec === p.videoCodec ? WEIGHTS.videoCodec * boost : -MISMATCH_PENALTIES.videoCodec;
  }
  for (const field of ['audioCodec','streamingService','edition','broadcastRegion'] as const) {
    if (!target[field] || !p[field]) continue;
    if (target[field] === p[field]) {
      score += WEIGHTS[field] * boost;
      reasons.push(field === 'audioCodec' || field === 'broadcastRegion' ? p[field]!.toUpperCase() : p[field]!);
    } else {
      score -= WEIGHTS[field];
    }
  }
  if (episode === 'match') {
    score += WEIGHTS.episode;
  }
  if (target.season !== undefined && p.season === target.season) {
    score += WEIGHTS.season;
  }
  if (target.year !== undefined && p.year === target.year) {
    score += WEIGHTS.year;
  }
  if (target.title && p.title && normalise(target.title) === normalise(p.title)) {
    score += WEIGHTS.title;
  }

  if (p.sdh) reasons.push('SDH');

  return { score, reasons, identity };
}

/** Encode affinity ranks fallback timing clusters; it is not video-timing evidence. */
export function releaseAffinity(p: ParsedRelease, target: ParsedRelease): number {
  let s = 0;
  if (target.group && p.group && target.group === p.group) s += WEIGHTS.group;
  if (target.source && p.source) s += target.source === p.source ? WEIGHTS.source : -MISMATCH_PENALTIES.source;
  if (target.resolution && p.resolution) {
    s += target.resolution === p.resolution ? WEIGHTS.resolution : -MISMATCH_PENALTIES.resolution;
  }
  if (target.videoCodec && p.videoCodec) {
    s += target.videoCodec === p.videoCodec ? WEIGHTS.videoCodec : -MISMATCH_PENALTIES.videoCodec;
  }
  if (target.edition && p.edition) s += target.edition === p.edition ? WEIGHTS.edition : -WEIGHTS.edition;
  if (target.broadcastRegion && p.broadcastRegion) s += target.broadcastRegion === p.broadcastRegion ? WEIGHTS.broadcastRegion : -WEIGHTS.broadcastRegion;
  if (target.year !== undefined && p.year === target.year) s += WEIGHTS.year;
  return s;
}

function normalise(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '');
}

/** Score all candidates, then apply field-wide rules (SDH is demoted only if a non-SDH one survived). */
export function scoreAll(
  candidates: Candidate[],
  target: ParsedRelease,
  extras: RequestExtras,
  options: ScoreOptions = DEFAULT_SCORE_OPTIONS,
): Candidate[] {
  const scored = candidates.map((c) => {
    const { score, reasons, dropped, identity } = scoreCandidate(c, target, extras, options);
    return { ...c, score, reasons, dropped, identity };
  });

  const survivors = scored.filter((c) => !c.dropped);
  const hasNonSdh = survivors.some((c) => !c.parsed.sdh);
  if (hasNonSdh && options.demoteSdh !== false) {
    for (const c of survivors) if (c.parsed.sdh) c.score -= SDH_PENALTY;
  }

  return scored;
}

/** After verification, fold measured timing agreement into the score. */
export function applyTimingScore(candidates: Candidate[], autoShift = false): Candidate[] {
  return candidates.map((c) => {
    const a = c.verification?.agreement;
    if (!c.verification?.ok || a === undefined || c.verification.timingAnchored !== true) return c;
    if (c.verification.differentCut || c.verification.groupConsistent === false) return c;
    if(isAmbiguous({offset:c.verification.offset??0,rate:c.verification.rate??1,agreement:a,
      runnerUp:c.verification.runnerUp,differentCut:c.verification.differentCut,groupConsistent:c.verification.groupConsistent}))return c;

    const bonus = Math.round(TIMING_BONUS * Math.min(Math.max(a, 0), 1));
    const reasons = [...c.reasons];
    if (a >= 0.6) reasons.push('timing confirmed');
    return { ...c, score: c.score + bonus + (timingReady(c.verification, autoShift) ? 300 : 0), reasons };
  });
}

/** Rank survivors best-first; dropped candidates are excluded. */
export function rank(scored: Candidate[]): Candidate[] {
  return scored
    .filter((c) => !c.dropped)
    .sort((a, b) => b.score - a.score || a.raw.id.localeCompare(b.raw.id));
}
