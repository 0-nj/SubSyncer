import {PrivateRecords} from '../private-records.js';
import {join} from 'node:path';
import {formatArabic} from '../shift/arabic.js';
import {normalizeSubtitle} from '../shift/formats.js';
import { randomBytes } from 'node:crypto';
import { WorkLimiter } from '../work-limit.js';
import { AIArtifactCache, type AICacheOptions } from './cache.js';
import { AI_PROMPT_VERSION, AIOmissionError, AITimeoutError, AITruncatedError, estimateOutputTokens, soundOnlyCue, translateBatch, validateAIConfig, type AIProviderOptions } from './provider.js';
import { publicRejection } from './public-filter.js';
import { cleanTitleIds, type TitleIdLookup, type TitleIds } from './title-ids.js';
import { MAX_SUBTITLE_BYTES, parseAISubtitles, renderAISrt, sha256, timingHash, type AICue } from './subtitles.js';
import type { AIArtifact, AIConfig, AILatestPage, AILatestQuery, AIMetadata, AITranslateRequest } from './types.js';
import { dropLaqad, arabicLettersOnly, balanceLines, persianLetters } from './arabic-qa.js';
import { learnNames, nameWords, namesIn, showOf, ShowNames } from './names.js';
import { pickOracle } from './oracle.js';
import { cardSpeakers, cardText, mergeCharacters, mergeNames, showCard, SHOW_CARD_TIMEOUT_MS } from './show-card.js';
import { shiftedRanges } from './alignment.js';
import { termHint, termPacksFor, termsFor, termsInCues, type Term } from './terms/genre-terms.js';

/** What a job adds to each batch's prompt besides the title and cast: film terms, name spellings, oracle hints. */
type JobContext = { title?: string; characters?: string; terms?: Term[]; names?: Record<string, string>; hints?: Map<number, string>; show?: string;
  /** who speaks to whom (show card) */ who?: Map<number, string> };
/** AI Arabic lines: Persian letters fixed and long lines split in two (arabic-qa.ts); other languages unchanged. */
const finishLine = (config: AIConfig, text: string) => /^ar(?:-|$)/i.test(config.targetLanguage) && text ? balanceLines(persianLetters(text)) : text;
/** Fusha only: a needless لقد is dropped (arabic-qa.ts). */
const fushaLine = (config: AIConfig, source: AICue, text: string) => config.dialect ? text : dropLaqad(source.text, text);
/** A cue that is only a sound description is dropped even when the model translated it (Haiku kept all 72, 2026-12-08). */
const finishCue = (config: AIConfig, source: AICue, text: string) => soundOnlyCue(source.text) ? '' : finishLine(config, /^ar(?:-|$)/i.test(config.targetLanguage) && text ? fushaLine(config, source, arabicLettersOnly(source.text, text)) : text);
export type { AIArtifact, AIConfig, AITranslateRequest, AILatestPage, AILatestQuery, AIMetadata, AIProvider } from './types.js';

/** What another SubSyncer server sends for one AI subtitle (ai/share.ts): no keys, no installation, no address. */
export interface SharedSubtitleInput { srt: string; provider: string; model: string; sourceLanguage: string; targetLanguage: string; metadata?: AIMetadata }
export class SharedSubtitleRejected extends Error { constructor(readonly reason: string) { super('Shared subtitle rejected: ' + reason); this.name = 'SharedSubtitleRejected'; } }
export interface AIServiceOptions extends AICacheOptions, AIProviderOptions {
  /** Pass 0 show card (show-card.ts): made only when the install turned it on (AIConfig.showCard, off by default);
   *  false here turns it off for every job. */
  showCard?: boolean;
  /** Name and ids of a title, kept with every stored file (title-ids.ts); absent = none are added. */
  titleIds?: TitleIdLookup;
}
function metadata(raw: AIMetadata | undefined, apiKeys: string[]): AIMetadata {
  const result: AIMetadata = {};
  for (const name of ['title', 'mediaId', 'release', 'source'] as const) {
    const value = raw?.[name];
    if (typeof value === 'string' && !apiKeys.some(key => value.includes(key)) && !/[\u0000-\u001f]/.test(value) && !/https?:\/\//i.test(value)) result[name] = value.slice(0, 300);
  }
  if (raw?.mediaType === 'movie' || raw?.mediaType === 'series') result.mediaType = raw.mediaType;
  for (const name of ['season', 'episode'] as const) if (Number.isInteger(raw?.[name]) && raw![name]! >= 0 && raw![name]! <= 100000) result[name] = raw![name];
  if (typeof raw?.removeCredits === 'boolean') result.removeCredits = raw.removeCredits;
  return result;
}
/** Cache identity. Do not reorder: existing artifact keys depend on this exact JSON shape. */
export function artifactKey(input: { subtitle: string; scopeHash: string; config: AIConfig; metadata: AIMetadata }): string {
  const { config } = input;
  return sha256(JSON.stringify({ content: sha256(input.subtitle), scopeHash: input.scopeHash, provider: config.provider, model: config.model, sourceLanguage: config.sourceLanguage, targetLanguage: config.targetLanguage, prompt: AI_PROMPT_VERSION, temperature: 0.1, format: 'srt', metadata: input.metadata, arabic: config.arabic, ...(config.dialect ? { dialect: config.dialect } : {}), ...(config.provider === 'compatible' ? { baseUrl: config.baseUrl } : {}), ...(config.thinking ? { thinking: config.thinking } : {}) }));
}
export const PUBLIC_SCOPE = 'public-ai-v1';
/** Public artifacts one installation may publish for a single movie or episode. */
export const PUBLIC_ARTIFACTS_PER_OWNER_MEDIA = 2;
/** Dialogue characters per job; well above a long film, far below abuse. */
export const MAX_JOB_INPUT_BYTES = 600_000;
export const TRANSLATION_BATCH_CUES = 175;
/** Estimated output tokens per request: half the provider ceiling, leaving room for JSON and drift. */
export const TRANSLATION_BATCH_OUTPUT_TOKENS = 8000;
/**
 * Lines per request. A model that thinks spends time on every line before it writes the first, so its parts are small and
 * run side by side; OpenRouter takes many at once. Gemini keys count requests per day, so they keep the long parts.
 */
export const partCues = (config: Pick<AIConfig, 'provider' | 'thinking'>): number => config.provider === 'gemini' ? TRANSLATION_BATCH_CUES : config.thinking ? 60 : config.provider === 'openrouter' ? 90 : TRANSLATION_BATCH_CUES;
/** Requests one job keeps open. A server on the home network answers one at a time, so more would only time out there. */
export const partsAtOnce = (config: Pick<AIConfig, 'provider' | 'baseUrl'>): number => config.provider === 'openrouter' ? 6 : config.provider === 'compatible' && !/^http:/i.test(config.baseUrl ?? '') ? 4 : 2;
/** Parts of about the same length, each ending at the longest pause near its end: a scene is rarely cut in two. */
function evenParts(cues: AICue[], size: number): AICue[][] {
  const result: AICue[][] = [];
  for (let from = 0, left = Math.ceil(cues.length / size); from < cues.length; left--) {
    const rest = cues.length - from;
    let end = cues.length;
    if (left > 1) {
      const target = from + Math.round(rest / left), reach = Math.min(Math.floor(size / 6), size - Math.round(rest / left) + Math.floor(size / 6));
      end = target;
      for (let i = Math.max(from + 1, target - reach); i <= Math.min(cues.length - 1, target + reach); i++) if (cues[i]!.start - cues[i - 1]!.end > cues[end]!.start - cues[end - 1]!.end) end = i;
    }
    result.push(cues.slice(from, end)); from = end;
  }
  return result;
}
export function batches(cues: AICue[], size = TRANSLATION_BATCH_CUES): AICue[][] {
  if (size < TRANSLATION_BATCH_CUES) return evenParts(cues, size).flatMap(part => batches(part));
  const result: AICue[][] = [];
  let batch: AICue[] = [], tokens = 0;
  for (const cue of cues) {
    const cost = estimateOutputTokens([cue]);
    if (batch.length && (batch.length >= TRANSLATION_BATCH_CUES || tokens + cost > TRANSLATION_BATCH_OUTPUT_TOKENS)) { result.push(batch); batch = []; tokens = 0; }
    batch.push(cue); tokens += cost;
  }
  if (batch.length) result.push(batch);
  return result;
}

/** Lines shown on either side of a part, not translated there. */
const CONTEXT_CUES = 10;
type Checkpoint={completed:Record<string,string[]>;chargedScopes?:string[];providersUsed?:Array<{provider:'gemini'|'openrouter'|'compatible';model:string}>};
const DIALECT_TTL_MS=6*3600000,DIALECT_MAX=300;
/** `{\\anN}` at the start of a cue (a line moved off the bottom, over on-screen text): taken out of the text the model
 *  sees and put back on the translation, so the model can neither drop nor move it. */
export function takePositions(cues: AICue[]): Map<number, string> {
  const positions = new Map<number, string>();
  for (const cue of cues) { const m = /^\{\\an[1-9]\}/.exec(cue.text); if (m) { positions.set(cue.id, m[0]); cue.text = cue.text.slice(m[0].length).trimStart(); } }
  return positions;
}
export const withPosition = (positions: Map<number, string>, id: number, text: string): string => text.trim() ? (positions.get(id) ?? '') + text : text;
export class AITranslationService {
  private checkpoints:PrivateRecords<Checkpoint>;
  /** Dialect jobs resume from memory only: nothing of a dialect translation is written to disk. */
  private dialectCheckpoints=new PrivateRecords<Checkpoint>();
  /** Dialect results (any Arabic but Fusha) are served, never saved: kept in memory for the install that asked, a few hours. */
  private dialectResults=new Map<string,{artifact:AIArtifact;expires:number}>();
  private dialectGet(match:(a:AIArtifact)=>boolean):AIArtifact|null{
    const now=Date.now();for(const [id,row] of this.dialectResults){if(row.expires<=now){this.dialectResults.delete(id);continue;}if(match(row.artifact))return row.artifact;}return null;
  }
  private dialectPut(artifact:AIArtifact){this.dialectResults.set(artifact.id,{artifact,expires:Date.now()+DIALECT_TTL_MS});while(this.dialectResults.size>DIALECT_MAX)this.dialectResults.delete(this.dialectResults.keys().next().value!);}
  private readonly cache: AIArtifactCache;
  private readonly jobs = new WorkLimiter(2, 24);
  private readonly providerWork = new WorkLimiter(12, 48);
  private readonly inFlight = new Map<string, Promise<AIArtifact>>();
  /** Opening batches translated (or being translated) while their source was still being read, keyed by exact batch content
   *  and bound to the install (scope), the credential that paid for it and the prompt's context title: only the same
   *  install's own job with the same key and context may take it. */
  private readonly previews = new Map<string, { text: Promise<string[]>; expires: number }>();
  private previewKey(batch: AICue[], config: AIConfig, context: { scope: string; title?: string; characters?: string }): string { return sha256(JSON.stringify([sha256(context.scope), sha256(JSON.stringify([config.apiKey, config.apiKeys ?? []])), context.title ?? '', context.characters ?? '', config.provider, config.model, config.targetLanguage, config.sourceLanguage ?? '', config.dialect ?? '', config.thinking ?? '', batch.map(cue => [cue.id, cue.start, cue.end, cue.text])])); }
  /** A matching preview, waiting for it if it is still running, so the batch is never requested twice. */
  private async takePreview(batch: AICue[], config: AIConfig, context: { scope: string; title?: string; characters?: string }): Promise<string[] | undefined> {
    const key = this.previewKey(batch, config, context), hit = this.previews.get(key);
    this.previews.delete(key);
    if (!hit || hit.expires <= Date.now()) return undefined;
    const text = await hit.text.catch(() => undefined);
    return text?.length === batch.length ? text : undefined;
  }
  /**
   * Translate the first batch of a source whose remaining lines are still being read.
   * Needs at least one line past that batch, so the full source splits the same way;
   * translate() then reuses the result instead of asking the provider again.
   */
  async preview(subtitle: string, rawConfig: AIConfig, context: { scope: string; title?: string; characters?: string }, deadlineAt = Date.now() + 300000): Promise<string | undefined> {
    const config = validateAIConfig(rawConfig), title = { title: context.title, characters: context.characters };
    if (typeof context.scope !== 'string' || !context.scope || context.scope.length > 256) throw Error('AI cache scope is required');
    const cues = parseAISubtitles(normalizeSubtitle(subtitle)), positions = takePositions(cues), chunks = batches(cues, partCues(config));
    if (chunks.length < 2) return undefined;
    // Every part waits for the show card, which needs the whole episode: an early opening would be thrown away (and paid).
    if (this.cardWanted(config)) return undefined;
    const first = chunks[0]!, now = Date.now();
    for (const [key, value] of this.previews) if (value.expires <= now || this.previews.size > 200) this.previews.delete(key);
    const pending = this.translateSplitting(first, cues, config, title, deadlineAt);
    this.previews.set(this.previewKey(first, config, context), { text: pending, expires: now + 1800000 });
    const text = await pending;
    const output = first.map((cue, i) => ({ ...cue, text: withPosition(positions, cue.id, finishCue(config, cue, text[i]!)) })).filter(cue => cue.text.trim());
    return output.length ? formatArabic(renderAISrt(output), { ...config.arabic, genderMarks: true, punctuation: false, display: false }) : undefined;
  }
  private cardWanted(config: AIConfig): boolean { return config.showCard === true && this.options.showCard !== false && /^ar(?:-|$)/i.test(config.targetLanguage); }
  private readonly names: ShowNames;
  constructor(private readonly options: AIServiceOptions) { this.names = new ShowNames(options.cacheDir ? join(options.cacheDir, 'names') : undefined); this.cache = new AIArtifactCache(options);this.checkpoints=new PrivateRecords(options.cacheDir?join(options.cacheDir,'checkpoints'):undefined); }
  /** Translate one batch; a truncated completion (or one that keeps timing out or dropping cues) is retried as two halves, never as the same request. */
  /** `title`: the title and cast list the prompt carries as context. */
  private async translateSplitting(batch: AICue[], cues: AICue[], config: AIConfig, title: JobContext, deadline: number, depth = 0, job: Pick<AIProviderOptions,'keyState'|'onModel'> = {}): Promise<string[]> {
    const start = batch[0]!.id - 1, before = cues.slice(Math.max(0, start - CONTEXT_CUES), start), after = cues.slice(start + batch.length, start + batch.length + CONTEXT_CUES);
    const found = termsInCues(title.terms ?? [], batch, [...before, ...after]), names = title.names ? namesIn(title.names, batch) : [];
    const context = { title: title.title, characters: title.characters, ...(title.show ? { show: title.show } : {}), before, after, ...(found.length ? { terms: found.map(f => termHint(f.term)) } : {}), ...(names.length ? { names } : {}) };
    const sent = title.hints?.size || title.who?.size ? batch.map(cue => {
      const hint = title.hints?.get(cue.id), who = title.who?.get(cue.id);
      return hint || who ? { ...cue, ...(hint ? { hint } : {}), ...(who ? { who } : {}) } : cue;
    }) : batch;
    // A batch that would not be split on an omission accepts a few unusable cues instead of failing the job.
    const splits = (length: number) => length >= 8 && depth < 2;
    try { return await this.realign(batch, await this.providerWork.run(() => translateBatch(sent, config, { ...this.options, ...job, context, quality: { terms: found.map(f => f.term) }, deadlineAt: deadline, acceptOmissions: !splits(batch.length) }), { deadline }), cues, config, title, deadline, depth, job); }
    catch (error) {
      // A long batch whose answer keeps dropping, repeating or blanking cues is asked for again as two smaller halves.
      const split = error instanceof AITruncatedError ? depth < 6 : (error instanceof AITimeoutError && depth < 2) || (error instanceof AIOmissionError && splits(batch.length));
      if (!split || batch.length < 2) throw error;
      const middle = Math.ceil(batch.length / 2);
      const first = await this.translateSplitting(batch.slice(0, middle), cues, config, title, deadline, depth + 1, job);
      return [...first, ...await this.translateSplitting(batch.slice(middle), cues, config, title, deadline, depth + 1, job)];
    }
  }
  /** A run of lines answered one cue off (alignment.ts) is translated again on its own; the new lines are kept only if
   *  they fit their own cues better. Best effort: a failed retry keeps the first answer. */
  private async realign(batch: AICue[], text: string[], cues: AICue[], config: AIConfig, title: JobContext, deadline: number, depth: number, job: Pick<AIProviderOptions,'keyState'|'onModel'>): Promise<string[]> {
    if (depth >= 2) return text;
    const ranges = shiftedRanges(batch, text);
    if (!ranges.length) return text;
    const fixed = [...text];
    for (const [first, last] of ranges) {
      const from = Math.max(0, first - 2), to = Math.min(batch.length - 1, last + 2), part = batch.slice(from, to + 1);
      const before = shiftedRanges(batch, fixed).length;
      try {
        const again = await this.translateSplitting(part, cues, config, title, deadline, depth + 1, job);
        const trial = [...fixed]; again.forEach((line, i) => { trial[from + i] = line; });
        const better = shiftedRanges(batch, trial).length < before;
        if (better) again.forEach((line, i) => { fixed[from + i] = line; });
        console.log(JSON.stringify({ event: 'ai_shifted_lines', model: config.model, cues: part.length, fixed: better }));
      } catch (error) {
        console.log(JSON.stringify({ event: 'ai_shifted_lines', model: config.model, cues: part.length, fixed: false, error: error instanceof Error ? error.message : String(error) }));
      }
    }
    return fixed;
  }
  /** Publish an owner's private result without another AI call once it qualifies and passes the content filter. */
  private async promote(own: AIArtifact, publicKey: string, publicScope: string, ownerHash: string): Promise<AIArtifact> {
    const rejected = publicRejection(own.srt, parseAISubtitles(own.srt), own.targetLanguage);
    if (rejected) return own;
    const artifact: AIArtifact = { ...own, id: randomBytes(24).toString('base64url'), key: publicKey, public: true, scopeHash: publicScope, createdAt: (this.options.now ?? Date.now)(), cacheHit: false };
    await this.cache.put(artifact, { ownerHash });
    return artifact;
  }
  async translate(request: AITranslateRequest): Promise<AIArtifact> {
    const deadline=Math.min(Date.now()+15*60000,Number.isFinite(request.deadlineAt)?request.deadlineAt!:Infinity);
    const config = validateAIConfig(request.config);
    if (typeof request.scope !== 'string' || !request.scope || request.scope.length > 256) throw Error('AI cache scope is required');
    const cues = parseAISubtitles(normalizeSubtitle(request.subtitle));
    const positions = takePositions(cues);
    if (cues.reduce((sum, cue) => sum + Buffer.byteLength(cue.text), 0) > MAX_JOB_INPUT_BYTES) throw Error('Subtitle has too much dialogue text for one translation job');
    const credentials=config.apiKeys??[config.apiKey];
    const meta = metadata(request.metadata, credentials);
    const titleIds = this.titleIds(meta);
    const ownerHash = sha256(request.scope), privateScope = ownerHash, publicScope = sha256(PUBLIC_SCOPE);
    // Film terms (by genre), name spellings from earlier episodes and oracle hints: Arabic only, each optional.
    const arabicTarget = /^ar(?:-|$)/i.test(config.targetLanguage), show = showOf(meta.mediaId, meta.mediaType);
    let hints: Map<number, string> | undefined;
    // Hint files in ORACLE_LANGUAGES order: the first that lines up with this source; none that does, no hints.
    const oracles = request.oracle ? (Array.isArray(request.oracle) ? request.oracle : [request.oracle]).filter(o => typeof o?.subtitle === 'string').slice(0, 8) : [];
    const picked = arabicTarget && oracles.length ? pickOracle(cues, oracles, text => parseAISubtitles(normalizeSubtitle(text))) : undefined;
    if (picked?.hints.size) hints = picked.hints;
    if (picked) console.log(JSON.stringify({ event: 'ai_oracle_hints', mediaId: meta.mediaId, language: picked.language || null, used: picked.used ?? [], tried: picked.tried, cues: hints?.size ?? 0 }));
    const jobContext: JobContext = { title: request.metadata?.title, characters: request.characters,
      ...(arabicTarget ? { terms: termsFor(termPacksFor(request.titleFacts), request.titleFacts) } : {}),
      ...(show ? { names: this.names.get(show, config.targetLanguage) } : {}), ...(hints?.size ? { hints } : {}) };
    const privateKey = artifactKey({ subtitle: request.subtitle, scopeHash: privateScope, config, metadata: meta });
    // A dialect translation is for the installs that chose that dialect: never published to the shared Arabic library.
    // A user-chosen OpenAI-compatible link can answer anything: its results stay with the install, never in the public catalog.
    const publicKey = request.sharePublic === true && !config.dialect && config.provider !== 'compatible' ? artifactKey({ subtitle: request.subtitle, scopeHash: publicScope, config, metadata: meta }) : undefined;
    // A shared result is reused by anyone; a private one (including a result the
    // public filter kept private) only by its owner.
    // A public file that reports from distinct installs hid is treated as absent: never handed out as a cache hit, and
    // the job translates privately instead of re-publishing under the same key (an admin restore brings it back).
    let hidden = false;
    if (config.dialect) { const kept = this.dialectGet(a => a.key === privateKey); if (kept) return kept; }
    if (publicKey) { const hit = await this.cache.get(publicKey); if (hit && !(hidden = this.cache.reportStatus(hit.id).hidden)) return hit; }
    const underCap = () => this.cache.publicOwnerCount(ownerHash, meta.mediaId ?? '') < PUBLIC_ARTIFACTS_PER_OWNER_MEDIA;
    const publish = !!publicKey && !hidden && request.keepPrivate !== true && underCap();
    const own = config.dialect ? null : await this.cache.get(privateKey);
    if (own) return publish ? this.promote(own, publicKey!, publicScope, ownerHash) : own;
    const key = publish ? publicKey! : privateKey;
    const flight = key + ':' + privateScope;
    const pending = this.inFlight.get(flight);
    if (pending) return pending;
    // Only now, with no cached result to hand back, may the caller refuse to call the provider (a key held back as refused).
    request.beforeProvider?.();
    const job = this.jobs.run(() => this.cache.withGenerationLock(key, async (): Promise<AIArtifact> => {
      // Batch indices are only reusable with the same partitioning policy.
      const checkpointKey=sha256(JSON.stringify([key,'even-parts-v3',partCues(config),TRANSLATION_BATCH_OUTPUT_TOKENS]));
      const checkpoints=config.dialect?this.dialectCheckpoints:this.checkpoints;
      const checkpoint=checkpoints.get(checkpointKey)??{completed:{}};
      // One charge per installation and job: resuming saved batches after a
      // failure is free. Retries are bounded by the caller's backoff instead.
      const scope=sha256(request.scope);checkpoint.chargedScopes??=[];
      if(request.beforeGenerate&&!checkpoint.chargedScopes.includes(scope)){await request.beforeGenerate();checkpoint.chargedScopes.push(scope);checkpoints.put(checkpointKey,checkpoint);}
      const chunks = batches(cues, partCues(config));
      // Pass 0 (Arabic): the model reads the episode's lines about people once, and every part gets the show card. All wait
      // for it (3-5 s): without it the opening held most of the wrong genders (Attack on Titan S01E01, 2026-12-16), and the
      // parts running side by side win the time back. A job of one part makes no card.
      const cardFor = chunks.length > 1 && this.cardWanted(config) && chunks.some((_, index) => !checkpoint.completed[String(index)]);
      const cardReady = cardFor ? showCard(cues, config, { title: request.metadata?.title, characters: request.characters, hints }, { fetch: this.options.fetch, deadlineAt: Math.min(deadline, Date.now() + SHOW_CARD_TIMEOUT_MS) }).catch(() => undefined) : undefined;
      const useCard = async () => {
        const card = await cardReady;
        if (!card) return;
        const show = cardText(card), characters = mergeCharacters(jobContext.characters, card);
        if (show) jobContext.show = show;
        if (characters) jobContext.characters = characters;
        jobContext.names = mergeNames(jobContext.names, card);
        const who = cardSpeakers(card, new Set(cues.map(cue => cue.id)));
        if (who.size) jobContext.who = who;
      };
      // Keys refused or out of daily quota stay known to every batch of this job; record the model each batch really used.
      const keyState: NonNullable<AIProviderOptions['keyState']> = { bad: new Set<string>(), daily: new Set<string>() };
      let next = 0;
      const translated = cues.map(cue => ({ ...cue }));
      let failed = false;let completed=Object.keys(checkpoint.completed).length;
      const done=new Set<number>();let shown=0;
      const partial=()=>{let end=shown;while(done.has(end))end++;if(end===shown||end>=chunks.length)return;shown=end;
        const output=chunks.slice(0,end).flat().map(cue=>translated[cue.id-1]!).filter(cue=>cue.text.trim());
        if(output.length)request.onPartial?.(formatArabic(renderAISrt(output),{...config.arabic,genderMarks:true,punctuation:false,display:false}));};
      request.onProgress?.({completed,total:chunks.length,provider:config.provider,model:config.model});
      const worker = async () => {
        while (!failed) {
          if (Date.now() >= deadline) { failed = true; throw Error('AI translation exceeded fifteen-minute job limit; retry to resume saved progress'); }
          const batchIndex=next++,batch = chunks[batchIndex];
          if (!batch) return;
          if(request.shouldCancel?.())throw Error('Translation cancelled');
          try {
            const saved=checkpoint.completed[String(batchIndex)];
            const used=new Set<string>();
            const text=saved??await this.takePreview(batch,config,{scope:request.scope,title:request.metadata?.title,characters:request.characters})??await this.translateSplitting(batch,cues,config,jobContext,deadline,0,{keyState,onModel:model=>used.add(model)});
            if(!saved){checkpoint.providersUsed??=[];for(const model of used.size?[...used]:[config.model])if(!checkpoint.providersUsed.some(p=>p.provider===config.provider&&p.model===model))checkpoint.providersUsed.push({provider:config.provider,model});checkpoint.completed[String(batchIndex)]=text;checkpoints.put(checkpointKey,checkpoint);completed++;}
            request.onProgress?.({completed,total:chunks.length,provider:config.provider,model:config.model});
            for (let i = 0; i < batch.length; i++) translated[batch[i]!.id - 1]!.text = withPosition(positions, batch[i]!.id, finishCue(config, batch[i]!, text[i]!));done.add(batchIndex);partial();
          } catch (error) { failed = true; throw error; }
        }
      };
      await useCard();
      const results = await Promise.allSettled(Array.from({ length: partsAtOnce(config) }, () => worker()));
      const failure = results.find(result => result.status === 'rejected');
      if (failure?.status === 'rejected') throw failure.reason;
      // Every input ID was validated, including explicit SDH omissions. Keep the
      // original timestamps for retained dialogue.
      const retained = translated.map((cue,index)=>cue.text.trim()?index:-1).filter(index=>index>=0);
      const expected=retained.map(index=>cues[index]!);
      const output=retained.map(index=>translated[index]!);
      if(!output.length)throw Error('Source contains no spoken dialogue after SDH removal');
      const srt = formatArabic(renderAISrt(output),{...config.arabic,genderMarks:true,punctuation:false,display:false});
      const checked = parseAISubtitles(srt);
      if (checked.length !== expected.length || timingHash(checked) !== timingHash(expected)) throw Error('Translated subtitle failed completeness validation');
      // Name spellings this episode used, for the show's next episodes (first spelling wins).
      if (show && jobContext.characters && !config.dialect) try { this.names.remember(show, config.targetLanguage, learnNames(nameWords(jobContext.characters), expected, output.map(cue => cue.text))); } catch { /* best effort */ }
      let isPublic = publish;
      if (isPublic) {
        const rejected = publicRejection(srt, expected, config.targetLanguage) ?? (underCap() ? undefined : 'owner_cap');
        if (rejected) { isPublic = false; console.log(JSON.stringify({ event: 'ai_public_withheld', reason: rejected, mediaId: meta.mediaId })); }
      }
      const artifact: AIArtifact = { id: randomBytes(24).toString('base64url'), key: isPublic ? key : privateKey, srt, createdAt: (this.options.now ?? Date.now)(), provider: config.provider, model: config.model, sourceLanguage: config.sourceLanguage!, targetLanguage: config.targetLanguage, public: isPublic, metadata: { ...meta, ...await titleIds }, cueCount: expected.length, contentHash: sha256(srt), timingHash: timingHash(expected), scopeHash: isPublic ? publicScope : privateScope, cacheHit: false,providersUsed:checkpoint.providersUsed };
      if (config.dialect) this.dialectPut(artifact); else await this.cache.put(artifact, isPublic ? { ownerHash } : {});
      checkpoints.delete(checkpointKey);
      return artifact;
    },deadline),{deadline});
    this.inFlight.set(flight, job);
    try { return await job; } finally { if (this.inFlight.get(flight) === job) this.inFlight.delete(flight); }
  }
  /** The title's name and ids to keep with a file; the lookup is bounded and never fails a translation. */
  private async titleIds(meta: AIMetadata): Promise<TitleIds> {
    if (!this.options.titleIds || !meta.mediaId || !meta.mediaType) return {};
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<undefined>(resolve => { timer = setTimeout(() => resolve(undefined), 15000); timer.unref(); });
    return cleanTitleIds(await Promise.race([this.options.titleIds(meta.mediaId, meta.mediaType).catch(() => undefined), late]).finally(() => clearTimeout(timer)));
  }
  /** Files stored before 2027-01-01 get their name and ids too: one title every `everyMs`, in the background. */
  startTitleBackfill(everyMs = 3000): () => void {
    const skip = new Set<string>(); let timer: NodeJS.Timeout | undefined, stopped = false, files = 0;
    const next = (ms: number) => { if (!stopped) { timer = setTimeout(() => void step(), ms); timer.unref(); } };
    const step = async () => {
      try {
        const title = this.cache.withoutTitleIds(skip);
        if (!title) { if (files) console.log(JSON.stringify({ event: 'ai_title_ids_filled', files, notFound: skip.size })); files = 0; skip.clear(); return next(6 * 3600_000); }
        const ids = await this.titleIds(title);
        const filled = ids.name ? await this.cache.addTitleIds(title.mediaId, title.mediaType, ids) : 0;
        files += filled;
        if (!filled) skip.add(title.mediaType + ':' + title.mediaId.split(':')[0]);
      } catch (error) { console.warn(JSON.stringify({ event: 'ai_title_ids_failed', error: error instanceof Error ? error.message : String(error) })); return next(600_000); }
      next(everyMs);
    };
    if (this.options.titleIds) next(everyMs);
    return () => { stopped = true; clearTimeout(timer); };
  }
  /** A finished file moved onto another video's times, kept for the one install that asked; no provider call. */
  async keepRetimed(from: AIArtifact, srt: string, scope: string, raw: AIMetadata): Promise<AIArtifact> {
    const cues = parseAISubtitles(srt), body = renderAISrt(cues), scopeHash = sha256(scope), contentHash = sha256(body), key = sha256(JSON.stringify({ retimed: contentHash, scopeHash, mediaId: raw.mediaId }));
    const kept = await this.cache.get(key); if (kept) return kept;
    const artifact: AIArtifact = { ...from, id: randomBytes(24).toString('base64url'), key, srt: body, createdAt: (this.options.now ?? Date.now)(), public: false,
      metadata: { ...metadata(raw, []), ...cleanTitleIds(from.metadata) }, cueCount: cues.length, contentHash, timingHash: timingHash(cues), scopeHash, cacheHit: false };
    await this.cache.put(artifact);
    return { ...artifact, cacheHit: true };
  }
  deleteArtifact(id:string){return this.cache.deleteArtifact(id);}
  /** The installation's own private results (uploads) for one movie or episode. */
  async ownForMedia(scope: string, mediaId: string, mediaType: 'movie' | 'series', language = 'ar'): Promise<AIArtifact[]> {
    const scopeHash = sha256(scope), dialect = this.dialectGet(a => a.scopeHash === scopeHash && a.metadata.mediaId === mediaId && a.metadata.mediaType === mediaType && a.targetLanguage === language);
    return [...(dialect ? [dialect] : []), ...await this.cache.ownForMedia(scopeHash, mediaId, mediaType, language)].slice(0, 4);
  }
  /** Admin approval of a private result; the public content filter still applies. */
  async publishArtifact(id: string): Promise<AIArtifact> {
    const own = await this.cache.lookup(id);
    if (!own) throw Error('Cached subtitle not found');
    const rejected = publicRejection(own.srt, parseAISubtitles(own.srt), own.targetLanguage);
    if (rejected) throw Error('Cached subtitle failed the public content check: ' + rejected);
    const artifact = await this.cache.publish(id, sha256(PUBLIC_SCOPE));
    if (!artifact) throw Error('Cached subtitle not found');
    return artifact;
  }
  /**
   * A finished AI subtitle another SubSyncer server sent (ai/share.ts). Checked like a local result: it must parse, pass the
   * public content filter, and stay under the per-owner cap for the movie or episode. Kept private (waiting in the admin's
   * Uploads tab) unless `publish`; marked metadata.source 'network'. `owner` names the sending server (or the hub, for a
   * file read back from it), never an installation. Throws SharedSubtitleRejected with a short reason.
   */
  async importShared(input: SharedSubtitleInput, owner: string, publish: boolean): Promise<AIArtifact> {
    const reject = (reason: string) => { throw new SharedSubtitleRejected(reason); };
    if (typeof input?.srt !== 'string' || !input.srt || Buffer.byteLength(input.srt) > MAX_SUBTITLE_BYTES) reject('size');
    if (input.provider !== 'gemini' && input.provider !== 'openrouter') reject('provider');
    if (typeof input.model !== 'string' || !/^[\w.:/@+-]{1,120}$/.test(input.model)) reject('model');
    const language = /^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/.test(input.targetLanguage) ? input.targetLanguage : reject('language');
    const sourceLanguage = input.sourceLanguage === 'auto' || /^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/.test(input.sourceLanguage) ? input.sourceLanguage : 'auto';
    const meta = metadata({ ...input.metadata, source: 'network' }, []);
    const mediaId = meta.mediaId ?? '', type = meta.mediaType;
    if (!type || !(type === 'series' ? /^tt\d+:\d+:\d+$/ : /^tt\d+$/).test(mediaId)) reject('media');
    let cues: AICue[] = [];
    try { cues = parseAISubtitles(normalizeSubtitle(input.srt)); } catch { reject('parse'); }
    const srt = renderAISrt(cues);
    const rejected = publicRejection(srt, cues, language as string);
    if (rejected) reject(rejected);
    const contentHash = sha256(srt), ownerHash = sha256('ai-share:' + owner);
    if (this.cache.hasContent(contentHash, mediaId)) reject('duplicate');
    if (this.cache.publicOwnerCount(ownerHash, mediaId) + this.cache.privateOwnerCount(ownerHash, mediaId) >= PUBLIC_ARTIFACTS_PER_OWNER_MEDIA) reject('owner_cap');
    const artifact: AIArtifact = { id: randomBytes(24).toString('base64url'), key: sha256(JSON.stringify({ network: contentHash, mediaId, language })), srt, createdAt: (this.options.now ?? Date.now)(),
      provider: input.provider as 'gemini' | 'openrouter', model: input.model, sourceLanguage: sourceLanguage as string, targetLanguage: language as string, public: false, metadata: { ...meta, ...cleanTitleIds(input.metadata), ...await this.titleIds(meta) },
      cueCount: cues.length, contentHash, timingHash: timingHash(cues), scopeHash: ownerHash, cacheHit: false };
    await this.cache.put(artifact);
    return publish ? (await this.cache.publish(artifact.id, sha256(PUBLIC_SCOPE))) ?? artifact : artifact;
  }
  lookup(id: string): Promise<AIArtifact | null> { const kept = this.dialectGet(a => a.id === id); return kept ? Promise.resolve(kept) : this.cache.lookup(id); }
  publicRevision(): number { return this.cache.publicRevision(); }
  publicForMedia(mediaId: string, mediaType: 'movie' | 'series', language = 'ar'): Promise<AIArtifact[]> { return this.cache.publicForMedia(mediaId, mediaType, language); }
  latest(query: AILatestQuery = {}): Promise<AILatestPage> { return this.cache.latest(query); }
  groupedLatest(query:AILatestQuery={}) { return this.cache.groupedLatest(query); }
  /** One report per installation; enough distinct reports hide a public file from shared listings. */
  report(id: string, reporterScope: string) { return this.cache.report(id, sha256(reporterScope)); }
  clearReports(id: string) { return this.cache.clearReports(id); }
  reportStatus(id: string) { return this.cache.reportStatus(id); }
}
