export type AIProvider = 'gemini' | 'openrouter' | 'compatible';
export interface AIConfig {
  provider: AIProvider;
  apiKey: string;
  apiKeys?: string[];
  model: string;
  /** OpenAI-compatible provider: the service's base URL (normalizeCompatibleBaseUrl). */
  baseUrl?: string;
  targetLanguage: string;
  sourceLanguage?: string;
  arabic?:import('../shift/arabic.js').ArabicOptions;
  /** Arabic dialect country code (sa, eg, …); absent = Modern Standard Arabic. Dialect files stay private. */
  dialect?: string;
  /** Arabic: read the episode once first for who is who (show-card.ts); the install's choice, off by default. */
  showCard?: boolean;
  /** Thinking before translating (ai-thinking.ts); absent = off. */
  thinking?: import('../ai-thinking.js').ThinkingLevel;
}
export interface AIMetadata {
  title?: string;
  mediaId?: string;
  mediaType?: 'movie' | 'series';
  season?: number;
  episode?: number;
  release?: string;
  source?: string;
  /** Cleanup preference captured when this artifact was generated. */
  removeCredits?: boolean;
  /** The title itself (title-ids.ts). Filled in when a file is stored; never part of the cache key. */
  name?: string;
  year?: number;
  imdbId?: string;
  tmdbId?: number;
  tvdbId?: number;
}
export interface AITranslateRequest {
  /** Internal deadline shared with queue admission and source loading. */
  deadlineAt?:number;
  subtitle: string;
  config: AIConfig;
  /** Stable per-installation/user identifier, never persisted in plaintext. */
  scope: string;
  metadata?: AIMetadata;
  /** Named characters with gender for the prompt ("Walter White (m), Skyler White (f)"); never stored. */
  characters?: string;
  /** TMDB genres, year and anime flag: which film-term packs the prompt draws on (terms/genre-terms.ts). */
  titleFacts?: import('./terms/genre-terms.js').TitleFacts;
  /** Subtitles of the same title in ORACLE_LANGUAGES order for gender and number hints (oracle.ts): the first that lines
   *  up is used. One object is taken as a list of one. Never stored. */
  oracle?: { language: string; subtitle: string } | Array<{ language: string; subtitle: string }>;
  /** Publish to the shared catalog (trusted sources only); the filter or per-owner cap can still keep it private. */
  sharePublic?: boolean;
  /** Website translations (Translate page, Queue): an existing public file still answers, a new result stays private
   *  until an admin publishes it from the Uploads tab. */
  keepPrivate?: boolean;
  beforeGenerate?: () => void | Promise<void>;
  /** Called (and may throw) once no cached result can answer, before any provider call: a held-back key never blocks a cache hit. */
  beforeProvider?: () => void;
  onProgress?: (progress:{completed:number;total:number;provider:AIProvider;model:string})=>void;
  /** The translated SRT so far (the unbroken run of finished batches from the start), while more remain. */
  onPartial?: (srt:string)=>void;
  shouldCancel?:()=>boolean;
}
export interface AIArtifact {
  id: string;
  key: string;
  srt: string;
  createdAt: number;
  provider: AIProvider;
  model: string;
  sourceLanguage: string;
  targetLanguage: string;
  public: boolean;
  metadata: AIMetadata;
  cueCount: number;
  contentHash: string;
  timingHash: string;
  scopeHash: string;
  cacheHit: boolean;
  providersUsed?:Array<{provider:AIProvider;model:string}>;
  /** Set on lookups of a public file that reports from distinct installs hid; never stored. */
  reportHidden?: boolean;
}
export type AICatalogItem = Omit<AIArtifact, 'srt' | 'key' | 'contentHash' | 'timingHash' | 'scopeHash' | 'cacheHit'>;
export interface AILatestQuery {
  limit?: number;
  cursor?: string;
  language?: string;
  /** Include this account's private records as well as public records. */
  scope?: string;
  mediaId?: string;
  mediaType?: 'movie' | 'series';
  release?: string;
  source?: string;
  provider?: AIProvider;
  model?: string;
}
export interface AILatestPage { items: AICatalogItem[]; nextCursor?: string }
