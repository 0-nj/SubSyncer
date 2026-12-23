/** Shared types. Stremio only guarantees `id`, `url` and `lang` on a subtitle; other extras are optional. */
export type SubtitleOrigin = 'first-party' | 'builtin' | 'user-addon';

export interface RawSubtitle {
  id: string;
  url: string;
  lang: string;
  /** Non-standard extras. Present on some addons, absent on others. */
  label?: string;
  /** The provider marks this file hearing-impaired (SDH): OpenSubtitles, SubDL, SubSource, Wyzie, addon rows. */
  hearingImpaired?: boolean;
  releaseName?: string;
  fileName?: string;
  source?: string;
  moviehash?: string | boolean;
  title?: string;
  /** Which configured upstream produced this entry. */
  upstream?: string;
  /**
   * Who built this row (set by our code, never read from a payload): 'first-party' adapters, 'builtin'
   * server data, or 'user-addon' rows, which never anchor timing by hash or feed automatic sync.
   */
  origin?: SubtitleOrigin;
  /** How often the provider says this file was downloaded (OpenSubtitles, SubSource): a tiebreak within one provider. */
  downloads?: number;
  [key: string]: unknown;
}

/** The extras Stremio may append to a subtitle request. All optional. */
export interface RequestExtras {
  /** OpenSubtitles moviehash of the file being played. */
  videoHash?: string;
  /** Size of the file being played, in bytes. */
  videoSize?: number;
  /** Filename of the stream being played, e.g. "[Erai-raws] Kimetsu no Yaiba-01-1080p.mkv". */
  filename?: string;
  /** Episode of a kitsu:/mal: id the player asked for (kitsu:12:748): an anime's own running number. Set by us, never read from a request. */
  animeEpisode?: number;
  /** Set by us when the app named no file and the video was guessed from the TorBox account (video-sync/guess.ts). */
  videoGuess?: 'size' | 'recent' | 'only' | 'log';
  /** Set by us, never read from a request: the file AIOStreams' log says was clicked (aio-logs.ts), for an app that named none.
   *  Part of every timing key, so a viewer who switches versions is not given the previous click's file. */
  clickedFile?: string;
  /** Set by us, never read from a request: the media id whose downloads teach the ad memory (shift/ad-memory.ts). */
  adLearnId?: string;
}

/** Structured properties extracted from a release name. */
export interface ParsedRelease {
  title?: string;
  season?: number;
  episode?: number;
  /** Last episode of a multi-episode release (`S01E01-E02`, `01-02`); `episode` is the first. */
  episodeEnd?: number;
  year?: number;
  resolution?: string;
  /** Broad provenance: bluray | web | hdtv | dvd | cam. */
  source?: string;
  /** Release group / fansub group, normalised to lowercase. */
  group?: string;
  videoCodec?: string;
  audioCodec?: string;
  streamingService?: string;
  /** Explicit cut/edition, e.g. extended or theatrical. */
  edition?: string;
  /** Broadcaster cut of a UK show: `uk` (ITV, BBC, Channel 4, Sky) or `us` (PBS Masterpiece), which can differ in length. */
  broadcastRegion?: 'uk' | 'us';
  /** True when the name advertises SDH / closed captions. */
  sdh: boolean;
  /** True when the name advertises that it is timed to a dub. */
  dub: boolean;
  /** Which parser produced this, for debugging and confidence comparison. */
  parser: 'anime' | 'general' | 'none';
  /** How many meaningful fields were extracted. Used to pick between parsers. */
  confidence: number;
}

/** A subtitle candidate with everything we have learned about it. */
export interface Candidate {
  raw: RawSubtitle;
  parsed: ParsedRelease;
  /** The best human-readable release string we could find for this candidate. */
  releaseText: string;
  /** Display-only filename similarity, 0–100; never timing evidence or a ranking score. */
  filenameMatch?: number;
  score: number;
  /** Human-readable reasons, highest-impact first. Surfaced in the label. */
  reasons: string[];
  /** Release name carries the requested episode's title; anchors the consensus on the correct arc. */
  identity?: boolean;
  /** Set when the candidate is removed rather than ranked. */
  dropped?: string;
  /** Timed like most other subtitles while nothing came from the video: a small ranking bonus only (pipeline.ts CONSENSUS_BONUS). */
  consensus?: boolean;
  verification?: Verification;
}

/** Result of downloading and inspecting a candidate's actual file. */
export interface Verification {
  /** Whether the URL served a usable subtitle file. */
  ok: boolean;
  /** HTTP status, or null when the request failed before a response. */
  status: number | null;
  /** Reason it was unusable, when `ok` is false. */
  error?: string;
  bytes?: number;
  cueCount?: number;
  /** Seconds at which the first real dialogue cue starts. */
  firstCue?: number;
  /** Seconds at which the last cue starts. */
  lastCue?: number;
  /** Offset in seconds relative to the reference timeline (positive = late). */
  offset?: number;
  /** Ratio to the reference; ~1.0427 means a 23.976 vs 25 fps mismatch. */
  rate?: number;
  /** Fraction of cues that line up with the reference after alignment. */
  agreement?: number;
  /** The reference matches the video hash or a matching release group/source. */
  timingAnchored?: boolean;
  timingSource?: 'embedded' | 'hash' | 'identity' | 'release';
  contentHash?: string;
  /** The words alone, without times or numbering: one translation re-timed for another release shares it. */
  textHash?: string;
  providerStatus?: number;
  failureCode?: string;
  retryAt?: number;
  /** Strength of the best competing offset; see Alignment.runnerUp. */
  runnerUp?: number;
  /** A substantial section needs a different timing correction. */
  differentCut?: boolean;
  /** Largest first/last-cue movement under the measured transform, seconds. */
  maxMovement?: number;
  /** Whether cue interval/group matching supports the uniform transform. */
  groupConsistent?: boolean;
  groupCoverage?: number;
  /** Unshifted lines sit within one second of the trusted embedded track throughout the video, well above chance. */
  withinSecond?: boolean;
  /** The measured correction puts clearly more lines within 0.3 s of the trusted track. */
  shiftImproves?: boolean;
  /** A clear, unambiguous correction that puts the subtitle within one second throughout; authorizes applying it. */
  shiftVerified?: boolean;
  /** Timed by the voices in the video's audio (it has no subtitle track of its own). */
  speechTiming?: boolean;
  /** The voices suggest step-wise drift (ad-break edits) but are too few to prove it: more audio windows are worth reading. */
  speechNeedsMore?: boolean;
  /** Follows the video line for line but drifts in steps (e.g. ad-break gaps); retimed per stretch when opened. */
  lineRetime?: boolean;
  /** Times a cue starts more than 0.5 s before the previous one, in file order. */
  backwardCues?: number;
  /** Promotional cues detected in the file. */
  adCues?: number;
  /** Encoding the bytes were actually in. */
  encoding?: string;
  /** True when the text had to be repaired to be readable. */
  encodingRepaired?: boolean;
  /** Cues carrying hearing-impaired annotations. */
  hiCues?: number;
  /** True when the file is written entirely in capitals. */
  allCaps?: boolean;
  /** Cues containing repairable OCR damage. */
  ocrCues?: number;
  /** Pairs of cues that share screen time. */
  overlapCues?: number;
}
