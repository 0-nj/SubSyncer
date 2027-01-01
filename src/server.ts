import { getHeapSpaceStatistics } from 'node:v8';
import { watchBlocking } from './breathe.js';
import { pathToFileURL } from 'node:url';
import {readRequestBody,RequestBodyLimitError} from './request-body.js';
import {buildRevision} from './build-info.js';
import {StreamBridge,streamClient,type Requester} from './stream-bridge.js';
import {requiresConnectionValidation} from './config-validation.js';
import {orderSubtitleResults} from './result-order.js';
import {buildWyzieAIResultLabel} from './label/label.js';
import {isCustomFormat} from './label/presets.js';
import {VerifiedSubtitleTiming} from './verified-subtitle-timing.js';
import {RequestIdentity as ClientRequestIdentity,RequestRateLimits,requestKind,isLoopback,rateSubject} from './request-rate.js';
import {INTERNAL_LOOPBACK_HEADER,INTERNAL_LOOPBACK_TOKEN} from './public-fetch.js';
import {AdminAuth} from './admin-auth.js';
import {fetchAndInspect,DEFAULT_FETCH_OPTIONS} from './verify/fetch.js';
import {errorDetail} from './video-sync/diagnostics.js';
import {SupportDiagnostics,type SupportDetails} from './support-diagnostics.js';
import {supportSettings} from './support-settings.js';
import {subtitleFailure,subtitleFailureMessage} from './subtitle-failure.js';
import {ExternalTimingService} from './external-timing.js';
import {SelectionRecheck} from './selection-recheck.js';
import {timingReady} from './label/timing.js';
import {MediaIdResolver,parseMediaId} from './media-id.js';
import {WyzieFallback,shouldOfferWyzieAI} from './wyzie-fallback.js';
import {isAnimeImdb} from './animetosho.js';
import {playbackWorkDeadline,PLAYBACK_RESPONSE_MS,PLAYBACK_TARGET_MS,PLAYBACK_WORK_MS} from './playback-budget.js';
import {beforeDeadline} from './search-readiness.js';
import {ProviderSearchBudget} from './provider-search-budget.js';
import {AdminHTTP} from './admin.js';
import {AdminTelemetry} from './admin-telemetry.js';
import { RecentPlayback } from './recent-playback.js';
import { NoDetailsStore, hintFrom, tasteHint, titleOf, type NoDetailsPriors, type ReleaseHint } from './no-details-priors.js';
import { testingConfig } from './testing-limits.js';
import {AutomaticSyncPublisher} from './automatic-sync.js';
import {subtitleDisposition} from './subtitle-filename.js';
import {SharedSyncLibrary,libraryBody} from './shared-sync.js';
import {landingPosters,builtinPosters} from './landing-posters.js';
import {MediaWorkflow} from './media-workflow.js';
import {faqPage} from './faq.js';
import {formatterGuidePage,formatterGuideText} from './formatter-guide.js';
import { GEMINI_FREE_MODELS, createOpenRouterCatalog, recommendedOpenRouterModels } from './ai-models.js';
import { isRemovedSubtitleSource } from './public-sources.js';
import { hiddenAsAi } from './provider-ai.js';
import { restrictSources, sourceAllowed } from './yify.js';
import { AISubtitleHTTP } from './ai-http.js';
import { validateAIProvider, validateAIConfig } from './ai-config.js';
import { listCompatibleModels, localAIAllowed, normalizeCompatibleBaseUrl } from './ai-compatible.js';
import { INCLUDED_OPENSUBTITLES } from './included-sources.js';
import { canonicalLanguage, displayLanguage, languageFlag, providerLanguages, stremioLanguage, supportedLanguage } from './languages.js';
import { expandLangs } from './config.js';
import { readFileSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import { UserConfigStore, validateUserConfig, applyUserConfig, maskUserConfig, unmaskUserConfig, installLanguage } from './user-config.js';
import { ProviderHub, type ProviderResult } from './providers.js';
import { ProviderError } from './provider-error.js';
import { SubtitleRequests } from './subtitle-requests.js';
import { join } from 'node:path';
/**
 * HTTP entry point. Only subtitle routes are proxied; re-serving upstream streams would expose the
 * operator's paid debrid account.
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import {setLogClient,setLogInstall,tagConsoleLogs,withLogContext,logTrail,playerClient} from './log-context.js';
import {keepLogFiles} from './log-file.js';
import {filenameYearConflict,yearNote} from './video-year.js';
import { closeStorageIndexes } from './storage-index.js';
import { loadConfig, type Config } from './config.js';
import { Shield, isAddonRoute, vpnStreams, vpnSubtitles, VPN_FILE, VPN_SRT, SHIELD_NOTICE, SHIELD_ROBOTS } from './shield.js';
import { applyUrlConfig, parseRoute } from './config-url.js';
import { configureAssets } from './configure.js';
import { adminStateDir, audioOnly, homeServer, lockedSelfHostSettings, selfHostLocked } from './runtime-settings.js';
import { aioLogsConfig, aioPlayedFile, clickedFile } from './video-sync/aio-logs.js';
import { ownerAvatarFile } from './site-shell.js';
import { landingPage } from './landing.js';
import { buildManifest } from './manifest.js';
import { logoMarkSvg } from './logo.js';
import { runPipeline, fallbackPipeline, prefetchVerification, type RequestIdentity } from './pipeline.js';
import { absoluteEpisodeFor, episodeTitleFor, otherEpisodeTitlesFor, parseSeriesId } from './meta/episode.js';
import { arcKeywords, foreignArcKeywords } from './meta/arcs.js';
import { hasArcBearingSub, hasTitleBearingSub } from './score/score.js';
import { playerBody, subtitleContentType, subtitleExtension } from './shift/player-body.js';
import { previewResultFormat } from './label/formats.js';
import { fetchShifted, parseShiftPath, rewriteSubtitle, sharedSyncBody } from './shift/route.js';
import { buildDualPath, dualLayoutFor, dualSourcePath, mergeDual, parseDualPath, DUAL_SOURCE_LIMIT } from './dual.js';
import { fetchForRequest } from './upstream/fetch.js';
import { imdbPathFor } from './upstream/kitsu.js';
import { remoteFetch } from './public-fetch.js';
import { siteNumbering, withoutClash, type SiteNumbering } from './site-seasons.js';
import { ResponseCache } from './response-cache.js';
import { PlaybackHints } from './video-sync/context.js';
import { VideoTimingService,hasVideoConnection } from './video-sync/service.js';
import { validateTimingConnections } from './video-sync/sources.js';
import { WorkLimiter } from './work-limit.js';
import { downloadFile, searchByHash, searchByImdb } from './upstream/opensubtitles.js';
import { downloadSubdl, searchSubdl } from './upstream/subdl.js';
import type { RequestExtras } from './types.js';
import { adMemory, openAdMemory } from './shift/ad-memory.js';
import { parseRelease } from './parse/release.js';
import { AIShareReceiver, AIShareSender } from './ai/share.js';

/** Parse Stremio's extras segment (videoHash, videoSize, filename); every field is optional. */
export function parseExtras(segment: string | undefined): RequestExtras {
  if (!segment) return {};
  const extras: RequestExtras = {};
  for (const pair of segment.split('&')) {
    const idx = pair.indexOf('=');
    if (idx <= 0) continue;
    const key = pair.slice(0, idx);
    const value = decodeURIComponent(pair.slice(idx + 1));
    if (key === 'videoHash' && /^[a-f0-9]{16}$/i.test(value)) extras.videoHash = value.toLowerCase();
    else if (key === 'videoSize' && Number.isSafeInteger(Number(value)) && Number(value)>0) extras.videoSize = Number(value);
    else if (key === 'filename' && value.length<=2048 && value.trim() && !/[\x00-\x1f\x7f]/.test(value)) extras.filename = value;
  }
  return extras;
}

/** Decode a media id path segment. Some clients (apple-app) encode it twice
 *  (`tt1%253A2%253A7`), so a second pass runs when an encoded `:` remains. */
export function decodeMediaId(raw: string): string {
  const once = decodeURIComponent(raw);
  if (!/%3A/i.test(once)) return once;
  try { return decodeURIComponent(once); } catch { return once; }
}

/** Split `/subtitles/series/tt1:1:1/extras.json` into its parts. */
export function parseSubtitlePath(
  pathname: string,
): { type: string; id: string; extras: RequestExtras } | null {
  const queryStart=pathname.indexOf('?'),path=queryStart<0?pathname:pathname.slice(0,queryStart);
  const query=new URLSearchParams(queryStart<0?'':pathname.slice(queryStart+1));
  const queryExtras=parseExtras([...query].map(([key,value])=>key+'='+encodeURIComponent(value)).join('&'));
  const m = /^\/subtitles\/([^/]+)\/(.+)\.json$/.exec(path);
  if (!m) return null;
  const type = m[1]!;
  const rest = m[2]!;
  const slash = rest.indexOf('/');
  if (slash === -1) return { type, id: decodeMediaId(rest), extras: queryExtras };
  const pathExtras=parseExtras(rest.slice(slash + 1));
  const conflict=(['filename','videoSize','videoHash'] as const).some(key=>pathExtras[key]!==undefined&&queryExtras[key]!==undefined&&pathExtras[key]!==queryExtras[key]);
  return {
    type,
    id: decodeMediaId(rest.slice(0, slash)),
    extras: conflict?pathExtras:{...queryExtras,...pathExtras},
  };
}

/** The same subtitle path with a different season, for both `:` and `%3A` id forms. */
export function withSeason(
  rest: string,
  imdbId: string,
  fromSeason: number,
  toSeason: number,
  episode: number,
): string {
  const plain = `${imdbId}:${fromSeason}:${episode}`;
  if (rest.includes(plain)) return rest.replace(plain, `${imdbId}:${toSeason}:${episode}`);
  const enc = `${imdbId}%3A${fromSeason}%3A${episode}`;
  return rest.replace(enc, `${imdbId}%3A${toSeason}%3A${episode}`);
}

class ServerBusy extends Error {}
/** Sent on every non-admin response: inline scripts/styles only, no framing except Ko-fi's panel. */
const SECURITY_HEADERS={
  'X-Content-Type-Options':'nosniff',
  'X-Frame-Options':'DENY',
  'Referrer-Policy':'no-referrer',
  'Content-Security-Policy':"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; font-src 'self' data:; connect-src 'self'; media-src 'self' https:; frame-src https://ko-fi.com; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
} as const;

/** Everything about a config that changes the response, so users never share a cache entry wrongly. */
function cacheFingerprint(c: Config): string {
  return createHash('sha256').update(JSON.stringify([c.langPref,c.resultLocale,c.subdlApiKey,c.subsourceApiKey,c.wyzieApiKey,c.opensubtitlesApiKey,c.opensubtitlesUsername,c.opensubtitlesPassword,c.communityToken,c.subtitlecat,c.ai,c.torboxApiKey,c.premiumizeApiKey,c.realdebridApiKey,c.alldebridApiKey,c.titloviUsername,c.titloviPassword,c.subsroApiKey,c.jimakuApiKey,c.altyazidbApiKey,c.streamAddons,c.streamWrapper,c.playbackVideo?.url])+[
    c.upstreamBases.join(','),
    c.maxResults,c.preferSynced===true,c.hideProviderAi===true,
    c.verify ? 1 : 0,
    c.verifyLimit,
    c.dropMismatches ? 1 : 0,
    c.dropOtherLangs ? 1 : 0,
    c.autoShift ? 1 : 0,
    c.removeHearingImpaired ? 1 : 0,
    c.convertAss ? 1 : 0,
    c.secondaryLanguage ?? '',
    c.dualLanguage ?? '', c.dualLayout ?? '',
    c.removeCredits === false ? 0 : 1,
    c.fixUppercase ? 1 : 0,
    c.fixOcr ? 1 : 0,
    c.fixOverlaps ? 1 : 0,
    c.demoteForced ? 1 : 0,
    c.relabel ? 1 : 0,
    JSON.stringify(c.arabic),c.resultFormat,c.searchDeadlineMs,
    c.publicUrl,
  ].join('|')).digest('hex');
}

export function createApp(base: Config, deps: { users?: UserConfigStore; providers?: ProviderHub; ai?: AISubtitleHTTP; syncLibrary?:SharedSyncLibrary; wyzieFallback?:WyzieFallback; mediaIds?:MediaIdResolver; streamBridge?:StreamBridge; noDetails?:NoDetailsStore; shield?:Shield } = {}) {
  const users = deps.users ?? (process.env.PUBLIC_MODE === 'true' ? new UserConfigStore(process.env.CONFIG_DIR ?? './data/configs') : undefined);
  const searchBudget=new ProviderSearchBudget();
  const reserveSearch=(provider:string,key:string)=>{try{searchBudget.reserve(provider,key);return true;}catch{return false;}};
  const providers = deps.providers ?? new ProviderHub();
  // Every quarter hour: how much memory is in use and what for. A cleaning stops the server for longer the more there is.
  setInterval(()=>{try{
    const mb=(n:number)=>Math.round(n/1048576),m=process.memoryUsage(),large=getHeapSpaceStatistics().find(x=>x.space_name==='large_object_space')?.space_used_size??0;
    console.log(JSON.stringify({event:'memory_use',rssMb:mb(m.rss),heapMb:mb(m.heapUsed),largeMb:mb(large),buffersMb:mb(m.arrayBuffers),...(typeof providers.held==='function'?providers.held():{})}));
  }catch{/* Only a log line. */}},15*60_000).unref();
  const mediaIds=deps.mediaIds??new MediaIdResolver();
  const wyzieFallback=deps.wyzieFallback??new WyzieFallback({active:owner=>!!users?.get(owner),beforeGenerate:owner=>{const retry=requestLimits.take('ai',owner,'generation:'+owner);if(retry)throw new ProviderError(429,'ai_request_rate_limit',Date.now()+retry*1000);}});
  const downloadTicket=(token:string)=>wyzieFallback.hasTicket(token)?wyzieFallback.download(token):providers.download(token);
  /** A listed row whose file this server already holds (checked or picked before): checking it costs no download. */
  const isStored=async(value:string):Promise<boolean>=>{
    if(!base.publicUrl)return false;
    const url=new URL(value);if(url.origin!==new URL(base.publicUrl).origin)return false;
    const token=/^\/file\/([\w-]{32})[.]srt$/.exec(url.pathname)?.[1];if(!token)return false;
    return wyzieFallback.hasTicket(token)?wyzieFallback.isStored(token):providers.isStored(token);
  };
  /** The source behind a subtitle link, for the log: our own ticket's source, else the link's host. */
  const sourceOfUrl=(value:string):string=>{
    try{const url=new URL(value),token=/^\/file\/([\w-]{32})[.]srt$/.exec(url.pathname)?.[1];
      return token?providers.sourceOf(token)??(wyzieFallback.hasTicket(token)?'wyzie-fallback':'expired'):url.hostname;}catch{return 'unknown';}
  };
  const readLocal=async(value:string,timeoutMs:number):Promise<string|undefined>=>{
    if(!base.publicUrl)return;
    const url=new URL(value);if(url.origin!==new URL(base.publicUrl).origin)return;
    const token=/^\/file\/([\w-]{32})[.]srt$/.exec(url.pathname)?.[1];
    if(token){
      if((await wyzieFallback.requestInfo(token))?.startsAI)throw new ProviderError(400,'ai_generation_requires_selection');
      const body=await beforeDeadline(downloadTicket(token),Date.now()+timeoutMs,()=>{throw new ProviderError(504,'subtitle_download_timeout');});
      if(body===null)throw new ProviderError(410,'subtitle_ticket_expired');return body;
    }
    const synced=/^\/sync\/download\/([a-f0-9]{64})[.]srt$/.exec(url.pathname)?.[1];
    if(synced){const file=syncLibrary.get(synced);if(!file)throw new ProviderError(404,'subtitle_not_found');return libraryBody(file.body);}
  };

  // Lines learned across titles for ad removal (shift/ad-memory.ts); in memory only without a data folder.
  if(process.env.CONFIG_DIR||process.env.AD_MEMORY_DIR)openAdMemory(process.env.AD_MEMORY_DIR??join(process.env.CONFIG_DIR!,'..','ad-memory'));
  const streamBridge=deps.streamBridge??new StreamBridge({dir:process.env.CONFIG_DIR?join(process.env.CONFIG_DIR,'..','stream-bridge'):undefined});
  // installOwner binds keyed /file tickets to the install whose credentials they spend (ProviderHub.live).
  const workflowResolve=(owner:string):Config|null=>{const saved=users?.get(owner);return saved?{...testingConfig(owner,applyUserConfig(base,saved)),installOwner:owner}:null;};
  providers.bindInstalls(workflowResolve);
  const ai = deps.ai ?? new AISubtitleHTTP(base,providers,{resolve:owner=>owner==='instance' ? base : workflowResolve(owner),wyzieFallback});
  if(!deps.ai)ai.startTitleBackfill();
  const recent=new RecentPlayback();
  const noDetails=deps.noDetails??new NoDetailsStore();
  /** Ranking hints for a play the app described with nothing (no-details-priors.ts); undefined when it named its file. */
  async function noDetailsPriors(owner:string,type:string,id:string,extras:RequestExtras):Promise<NoDetailsPriors|undefined>{
    if(extras.filename||extras.videoHash||!/^[\w-]{32}$/.test(owner)||!(type==='movie'||type==='series'))return undefined;
    const hints:ReleaseHint[]=[],entries=recent.entries(owner),title=titleOf(id);
    const same=entries.find(e=>e.type===type&&titleOf(e.mediaId)===title);
    const named=same?.filename??same?.named?.filename;
    if(named){const h=hintFrom(await parseRelease(named),1,'history');if(h)hints.push(h);}
    const names=entries.map(e=>e.filename??e.named?.filename).filter((n):n is string=>!!n).slice(0,20);
    const taste=tasteHint(await Promise.all(names.map(n=>parseRelease(n))));if(taste)hints.push(taste);
    const crowd=noDetails.crowdHint(owner,id);if(crowd)hints.push(crowd);
    const shown=streamBridge.shownNames(owner,type,id);
    for(const [i,name] of shown.entries()){const h=hintFrom(await parseRelease(name),[.5,.3,.2][i]!,'streams');if(h)hints.push(h);}
    const picks=noDetails.pickStats(owner,id);
    return hints.length||picks.size?{hints,...(picks.size?{picks}:{})}:undefined;
  }
  const syncLibrary=deps.syncLibrary??new SharedSyncLibrary();
  const automaticSync=new AutomaticSyncPublisher(syncLibrary);
  const telemetry=new AdminTelemetry();
  const diagnostics=new SupportDiagnostics();
  // Kept with each support code for 24 hours (admin lookup): the install's settings at that moment (no keys), the player,
  // per-source search results and the problems this request logged.
  const noLinks=(text:string)=>text.replace(/https?:\/\/\S+/gi,'[link]').replace(/[A-Za-z0-9_-]{24,}/g,'[id]').slice(0,200);
  const selectionSource=(row:{sourceUrl?:string;filename?:string;language?:string})=>{let source='kept copy';try{if(row.sourceUrl)source=new URL(row.sourceUrl).hostname;}catch{}return {source,...(row.filename?{filename:noLinks(row.filename)}:{}),...(row.language?{language:row.language}:{})};};
  const supportDetails=(owner:string,req:import('node:http').IncomingMessage,extra:Omit<SupportDetails,'install'|'settings'|'client'|'trail'>={})=>{
    let settings;try{const c=users?.get(owner);if(c)settings=supportSettings(c);}catch{}
    return {...(settings?{settings}:{}),client:playerClient(String(req.headers['user-agent']??''),String(req.headers.origin??'')),trail:logTrail(),
      ...extra,...(extra.providerErrors?.length?{providerErrors:extra.providerErrors.slice(0,30).map(noLinks)}:{providerErrors:undefined})};
  };
  // Bot protection (src/shield.ts), only where the operator set it up.
  const shield=deps.shield??(process.env.SHIELD_DIR?.trim()?new Shield(process.env.SHIELD_DIR.trim()):undefined);
  const requests=new SubtitleRequests(join(process.env.CONFIG_DIR??'./data/configs','..','subtitle-requests'));
  const workflow=new MediaWorkflow(base,providers,ai,workflowResolve,{syncLibrary,recent,readLocal,isStored,wyzieFallback});
  const requestIdentity=new ClientRequestIdentity();
  // AI subtitle sharing (ai/share.ts): a self-hosted server sends its new public files to the hub and reads the hub's back;
  // the hub (AI_SHARE_RECEIVE=true) takes them in. Both stay idle unless switched on.
  const shareDir=adminStateDir()?join(adminStateDir()!,'ai-share'):undefined;
  const shareTarget=typeof ai.shareTarget==='function'?ai.shareTarget():undefined;
  const shareSender=shareTarget?new AIShareSender(shareTarget,{dir:shareDir,version:JSON.parse(readFileSync(new URL('../package.json',import.meta.url),'utf8')).version}).start():undefined;
  const shareReceiver=shareTarget?new AIShareReceiver(shareTarget,{dir:shareDir}):undefined;
  if(shareSender){ai.setArtifactListener(a=>{shareSender.enqueue(a);});ai.setShareReadBack((mediaId,type,language)=>shareSender.readBack(mediaId,type,language));}
  const admin=new AdminHTTP(base,{share:shareSender&&shareReceiver?{sender:shareSender,receiver:shareReceiver}:undefined,support:diagnostics,auth:new AdminAuth(base.publicUrl.startsWith('https:'),undefined,requestIdentity),users,ai,syncLibrary,telemetry,requests,invalidateSync:key=>workflow.adminInvalidateSync(key),invalidateSyncBody:body=>workflow.adminInvalidateSyncBody(body),websiteSyncs:()=>workflow.adminSyncRows(),removeWebsiteSync:id=>workflow.adminRemoveSync(id)});
  const touched=new Map<string,number>();
  const requestLimits=new RequestRateLimits();
  const validations = new Map<string, { fingerprint:string; expires:number }>();
  /** Connections that just passed a live check in setup; saving reuses them instead of asking every provider again. */
  const passedChecks=new Map<string,number>(),PASSED_CHECK_MS=20*60*1000;
  const checkKey=(kind:string,value:unknown)=>createHash('sha256').update(kind+'\0'+JSON.stringify(value)).digest('hex');
  const trimmed=(v:unknown)=>typeof v==='string'?v.trim():'';
  const connectionChecks=(c:Record<string,unknown>,ai?:{provider:string;apiKey:string;apiKeys?:string[];model:string;baseUrl?:string;builtin?:boolean})=>{
    const rows:Array<[string,unknown]>=[];
    for(const kind of ['subdl','subsource','wyzie','torbox','premiumize','realdebrid','alldebrid','subsro','jimaku','altyazidb'])if(trimmed(c[kind+'ApiKey']))rows.push([kind,trimmed(c[kind+'ApiKey'])]);
    const titlovi=['titloviUsername','titloviPassword'].map(k=>trimmed(c[k]));if(titlovi.some(Boolean))rows.push(['titlovi',titlovi]);
    const os=['opensubtitlesApiKey','opensubtitlesUsername','opensubtitlesPassword'].map(k=>trimmed(c[k]));if(os.some(Boolean))rows.push(['opensubtitles',os]);
    for(const url of Array.isArray(c.streamAddons)?c.streamAddons:[])rows.push(['stream-addon',trimmed(url)]);
    if(ai&&!ai.builtin)rows.push(['ai',{provider:ai.provider,keys:ai.apiKeys??[ai.apiKey],model:ai.model,...(ai.baseUrl?{baseUrl:ai.baseUrl}:{})}]);
    return rows;
  };
  /** Validation runs slow outbound checks: a few at once overall, one per client network. */
  let validating=0;const validatingBy=new Set<string>();
  /** Playback searches in flight per installation, below the global MAX_CONCURRENT_REQUESTS. */
  const activeByOwner=new Map<string,number>(),OWNER_SEARCHES=2;
  /** Shift repairs in flight per client network; the shared pool must not fill with one client's slow URLs. */
  const repairsBy=new Map<string,number>(),REPAIRS_PER_CLIENT=4;
  const forgetInstall=(token:string)=>{streamBridge.forget(token);providers.forget(token);requestLimits.forget(token);try{recent.forget(token);}catch{}try{diagnostics.forget(token);}catch{}touched.delete(token);};
  // Installs never used within 30 days, or idle for 365 days, are removed daily.
  if(users){const sweep=()=>{try{for(const token of users.expireUnused())forgetInstall(token);}catch{console.warn(JSON.stringify({event:'install_expiry_failed'}));}};setTimeout(sweep,60000).unref();setInterval(sweep,86400000).unref();}
  const openRouterCatalog = createOpenRouterCatalog();
  let active = 0;
  const cache = new ResponseCache();
  // the list so far for each search still running: every request waiting on it (ranked installs join the same
  // search) can answer with it at the deadline, not just the one that started it
  const partialBodies=new Map<string,string>();
  // a repaired file about to enter the shared library, before Arabic display formatting (see sharedSyncBody)
  const sharedBodies=new Map<string,string>();
  const validateHits=new Map<string,number[]>();     // connection checks per client in the last minute
  const videoTiming=new VideoTimingService({waitMs:20000});
  ai.setSourceTimingService(videoTiming);
  const externalTiming=new ExternalTimingService();
  const verifiedSubtitleTiming=new VerifiedSubtitleTiming();
  const selections=new SelectionRecheck(videoTiming,workflowResolve,undefined,externalTiming,async(url,language,timeoutMs)=>{
    const started=Date.now(),fetched=await fetchAndInspect(url,{...DEFAULT_FETCH_OPTIONS,readLocal,languageHint:language,timeoutMs}),v=fetched.verification;
    // Which source let a pick down, and how (215 picks ended in a bare 504 on 2026-12-20/21).
    if(!v.ok)console.warn(JSON.stringify({event:'selection_file_failed',source:sourceOfUrl(url),...(v.status!==null?{status:v.providerStatus??v.status}:{}),...(v.failureCode?{code:v.failureCode}:{}),...(v.error?{detail:String(v.error).slice(0,80)}:{}),waitedMs:Date.now()-started}));
    return fetched;
  });
  const playbackHints=new PlaybackHints();
  const repairedCache = new ResponseCache(500,32_000_000);
  const repairedNames=new Map<string,{filename:string;expires:number}>();
  const repairWork = new WorkLimiter(24,32);
  // Downloaded OpenSubtitles files, keyed by file id, so verify + shift + play
  // of one subtitle cost a single download against the daily quota.
  const osCache = new Map<string, { at: number; body: string }>();
  const OS_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
  // Only file ids we surfaced recently may be downloaded, under a hard daily cap, so /os is not an open
  // OpenSubtitles proxy on our key.
  const vouchedFiles = new Map<string, number>(); // file id -> expiry (ms)
  const VOUCH_TTL_MS = 60 * 60 * 1000;
  let osDownloads = { day: '', count: 0 };
  const downloadBudgetLeft = (): boolean => {
    const today = new Date().toISOString().slice(0, 10);
    if (osDownloads.day !== today) osDownloads = { day: today, count: 0 };
    return osDownloads.count < base.osDownloadBudget;
  };
  // SubDL — the anime-correct source — mirrors the OpenSubtitles proxy: its
  // zip downloads are quota-limited, so same vouch + daily cap + cache.
  const subdlCache = new Map<string, { at: number; body: string }>();
  const subdlVouched = new Map<string, number>();
  let subdlDownloads = { day: '', count: 0 };
  const subdlBudgetLeft = (): boolean => {
    const today = new Date().toISOString().slice(0, 10);
    if (subdlDownloads.day !== today) subdlDownloads = { day: today, count: 0 };
    return subdlDownloads.count < base.subdlDownloadBudget;
  };
  // SubDL searches also count against the account's daily API limit, so cap
  // them too (generously — repeats are already served from `cache`).
  let subdlSearches = { day: '', count: 0 };
  const SUBDL_SEARCH_CAP = 300;
  const subdlSearchLeft = (): boolean => {
    const today = new Date().toISOString().slice(0, 10);
    if (subdlSearches.day !== today) subdlSearches = { day: today, count: 0 };
    return subdlSearches.count < SUBDL_SEARCH_CAP;
  };

  const send = (res: ServerResponse, status: number, body: string, type = 'application/json', corsOrigin = '*') => {
    res.writeHead(status, {
      'Content-Type': `${type}; charset=utf-8`,
      'Access-Control-Allow-Origin': corsOrigin,
      // Never let an error be cached publicly: a transient upstream failure
      // would otherwise poison shared caches for every viewer.
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
    });
    res.end(body);
  };
  const assetTypes:Record<string,string>={webp:'image/webp',png:'image/png',svg:'image/svg+xml',ico:'image/x-icon',jpeg:'image/jpeg',css:'text/css; charset=utf-8',js:'text/javascript; charset=utf-8',ttf:'font/ttf',woff2:'font/woff2'};
  /** Serves a file under assets/, or 404 when it is missing. */
  const sendAsset=(req:IncomingMessage,res:ServerResponse,file:string,cache:string)=>{
    let body:Buffer;
    try{body=readFileSync(new URL('../assets/'+file,import.meta.url));}catch{return send(res,404,'');}
    res.writeHead(200,{'Content-Type':assetTypes[file.split('.').at(-1)!]!,'X-Content-Type-Options':'nosniff','Cache-Control':cache});
    res.end(req.method==='HEAD'?undefined:body);
  };

  // Evict the oldest entries (Maps iterate in insertion order) once over cap.
  const capMap = <V>(m: Map<string, V>, max: number) => {
    while (m.size > max) {
      const oldest = m.keys().next().value;
      if (oldest === undefined) break;
      m.delete(oldest);
    }
  };
  const MAX_OS_ENTRIES = 500;

  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    try {
    const url = new URL(req.url ?? '/', 'http://localhost');
    let pathname = url.pathname;
    // An authenticating proxy's identity header is honoured only from that proxy itself.
    if(req.headers['remote-user']!==undefined&&!(base.trustAuthProxy&&await requestIdentity.trustedPeer(req)))delete req.headers['remote-user'];
    if(await admin.handle(req,res,url))return;
    for(const [name,value] of Object.entries(SECURITY_HEADERS))res.setHeader(name,value);
    const ip=await requestIdentity.address(req);
    if(shareReceiver&&await shareReceiver.handle(req,res,url,rateSubject(ip)))return;
    const internal=isLoopback(req.socket?.remoteAddress??'')&&req.headers[INTERNAL_LOOPBACK_HEADER]===INTERNAL_LOOPBACK_TOKEN;
    // A player opening a listed subtitle: counted per movie/episode as a pick (no-details-priors.ts).
    if(req.method==='GET'&&!internal)try{noDetails.opened(pathname);}catch{console.warn(JSON.stringify({event:'no_details_pick_failed'}));}
    // A random /u/<token> must not mint its own rate-limit bucket.
    let requestOwner=/^\/u\/([\w-]{32})\//.exec(pathname)?.[1];if(requestOwner&&!users?.exists(requestOwner))requestOwner=undefined;
    const selected=/^\/select\/([\w-]{32})[.]srt$/.exec(pathname)?.[1];
    const wyzieToken=/^\/file\/([\w-]{32})[.]srt$/.exec(pathname)?.[1];
    const aiToken=/^\/ai\/job\/([\w-]{32})[.]srt$/.exec(pathname)?.[1];
    if(selected)requestOwner=selections.ownerOf(selected);
    const wyzieInfo=wyzieToken?await wyzieFallback.requestInfo(wyzieToken):undefined;
    if(wyzieInfo)requestOwner=wyzieInfo.owner;
    const aiInfo=aiToken?ai.requestInfo?.(aiToken):undefined;
    if(aiInfo)requestOwner=aiInfo.owner;
    setLogInstall(requestOwner??/^\/u\/([\w-]{32})\//.exec(pathname)?.[1]);
    setLogClient(String(req.headers['user-agent']??''),String(req.headers.origin??''));
    if(shield&&!internal&&req.method!=='OPTIONS'&&pathname!=='/health'){
      if(pathname==='/robots.txt')return send(res,200,SHIELD_ROBOTS,'text/plain');
      if(pathname==='/llms.txt'||pathname==='/ai.txt')return send(res,200,SHIELD_NOTICE,'text/plain');
      if(pathname===VPN_FILE)return send(res,200,VPN_SRT,'application/x-subrip');
      const rest=pathname.replace(/^\/u\/[\w-]{32}/,'').replace(/^\/r\/\d+/,''),addon=isAddonRoute(pathname);
      const refused=shield.refuse({ip,install:requestOwner,userAgent:String(req.headers['user-agent']??'')},addon,rest.split('/')[1]??'');
      if(refused==='vpn'||refused==='hosting'){
        // Players never show a 403: the reason is given where the viewer looks.
        if(rest.startsWith('/stream/'))return send(res,200,JSON.stringify(vpnStreams(base.publicUrl)));
        if(rest.startsWith('/subtitles/'))return send(res,200,JSON.stringify(vpnSubtitles(base.publicUrl)));
        if(rest.endsWith('.srt'))return send(res,200,VPN_SRT,'application/x-subrip');
      }
      if(refused){res.setHeader('X-Robots-Tag','noindex, nofollow, noai');return send(res,403,SHIELD_NOTICE,'text/plain');}
    }
    const kind=requestKind(pathname,req.method??'GET');
    const rejectRate=(seconds:number,code:string,message:string)=>{res.setHeader('Retry-After',String(seconds));res.setHeader('Access-Control-Expose-Headers','Retry-After');return send(res,429,JSON.stringify({err:message,code,retryAfter:seconds}));};
    if(shield&&!internal&&requestOwner){
      const listed=/^\/u\/[\w-]{32}(?:\/r\/\d+)?\/(?:stream|subtitles)\/[^/]+\/([^/?]+)/.exec(pathname)?.[1];
      // Double-encoded, encoded and plain ids are one title (the player may ask for streams and subtitles differently).
      if(listed){let media=listed.replace(/\.json$/,'');for(let i=0;i<2;i++)try{media=decodeURIComponent(media);}catch{break;}
        const retry=shield.watch({ip,install:requestOwner,userAgent:String(req.headers['user-agent']??'')},media);
        if(retry)return rejectRate(retry,'shield_slowed','Too many titles opened from this install. Retry later.');}
    }
    if(kind&&!internal){const retry=requestLimits.take(kind,requestOwner,ip);if(retry)return rejectRate(retry,'request_rate_limit','Too many requests. Retry shortly.');
      if(req.method==='GET'&&aiInfo?.startsAI){const aiRetry=requestLimits.take('ai',requestOwner,ip);if(aiRetry)return rejectRate(aiRetry,'request_rate_limit','Too many translation requests. Retry shortly.');}}

    if(!kind&&!internal&&req.method!=='OPTIONS'&&(/\/api\//.test(pathname)||/^\/ai\/job\//.test(pathname))){const retry=requestLimits.takeIP(ip);if(retry)return rejectRate(retry,'request_rate_limit','Too many requests. Retry shortly.');}
    const identified=/^\/u\/([\w-]{32})\//.exec(pathname)?.[1];
    // The install's own devices may open its addon-host /play links (stream-bridge open()); a stranger with only the link may not.
    if(identified&&users?.exists(identified))try{streamBridge.noteClient(identified,{address:ip,userAgent:String(req.headers['user-agent']??'')});}catch{}
    if(identified&&users?.exists(identified)&&Date.now()-(touched.get(identified)??0)>60000){
      touched.set(identified,Date.now());try{telemetry.record({kind:'user_active'},identified);}catch{}
      users.touch(identified);
      while(touched.size>10000)touched.delete(touched.keys().next().value!);
    }
    if (pathname === '/api/ai/models/gemini') {
      if (req.method !== 'GET') return send(res, 405, JSON.stringify({ err: 'Use GET' }));
      return send(res, 200, JSON.stringify({ models: GEMINI_FREE_MODELS }));
    }
    if (pathname === '/api/ai/models/openrouter') {
      if (req.method !== 'GET') return send(res, 405, JSON.stringify({ err: 'Use GET' }));
      try { const models=await openRouterCatalog(); return send(res, 200, JSON.stringify({ models: url.searchParams.get('mode')==='advanced'?models:recommendedOpenRouterModels(models) })); }
      catch { return send(res, 503, JSON.stringify({ err: 'Could not load OpenRouter models. Try again.' })); }
    }
    if (req.method === 'OPTIONS') {
      res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, POST, DELETE, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Accept, Range');
      res.setHeader('Access-Control-Max-Age', '600');
      return send(res, 204, '');
    }
    // Behind an authenticating proxy, every setup API (create, validate, read, update, delete) needs its sign-in, checked once
    // here: the install token alone must not replace or wipe a saved configuration.
    if(base.trustAuthProxy&&/^\/api\/(?:config|validate)(?:\/|$)/.test(pathname)&&!req.headers['remote-user'])return send(res,401,JSON.stringify({err:'Sign in to configure this addon'}));
    // One connection at a time, so setup can show a red or green state while someone types.
    // It reuses the full validators and never issues a validation token.
    // Setup preview for an AIOStreams-style result template (no install data, two fixed example rows).
    if(pathname==='/api/format-preview'&&req.method==='POST'){
      const origin=req.headers.origin;
      if(origin&&origin!==base.publicUrl&&origin!=='http://'+req.headers.host&&origin!=='https://'+req.headers.host)return send(res,403,JSON.stringify({err:'Invalid origin'}));
      try{const body=JSON.parse(await readRequestBody(req,4000));const format=typeof body?.format==='string'?body.format.trim():'';
        return send(res,200,JSON.stringify(previewResultFormat(format,supportedLanguage(body?.locale)??'en',supportedLanguage(body?.language)??'ar')));}
      catch{return send(res,400,JSON.stringify({err:'Invalid request'}));}
    }
    if(pathname==='/api/validate/source'&&req.method==='POST'){
      if(!users)return send(res,503,JSON.stringify({err:'Public configuration is disabled'}));
      const origin=req.headers.origin;
      if(origin&&origin!==base.publicUrl&&origin!=='http://'+req.headers.host&&origin!=='https://'+req.headers.host)return send(res,403,JSON.stringify({err:'Invalid origin'}));
      const client=rateSubject(ip);
      // at most 20 checks a minute per client: the wizard checks a connection only when Test or Save is pressed, so this only slows
      // someone using the endpoint to try stolen keys or probe hosts
      const now=Date.now(),recent=(validateHits.get(client)??[]).filter(at=>now-at<60000);
      if(recent.length>=20){res.setHeader('Retry-After','30');return send(res,429,JSON.stringify({err:'Too many checks. Wait a minute.'}));}
      validateHits.set(client,[...recent,now]);capMap(validateHits,5000);
      if(validating>=6||validatingBy.has(client))return send(res,429,JSON.stringify({err:'Validation busy. Retry shortly.'}));
      validating++;validatingBy.add(client);
      try{
        const submitted=JSON.parse(await readRequestBody(req,20000));
        if(!submitted||typeof submitted!=='object'||Array.isArray(submitted))throw Error('Invalid request');
        const kind=String(submitted.kind??''),values=submitted.values&&typeof submitted.values==='object'&&!Array.isArray(submitted.values)?submitted.values as Record<string,unknown>:{};
        const stored=typeof submitted.installToken==='string'&&/^[A-Za-z0-9_-]{32}$/.test(submitted.installToken)?users.get(submitted.installToken):null;
        const fields:Record<string,readonly string[]>={subdl:['subdlApiKey'],subsource:['subsourceApiKey'],wyzie:['wyzieApiKey'],opensubtitles:['opensubtitlesApiKey','opensubtitlesUsername','opensubtitlesPassword'],torbox:['torboxApiKey'],premiumize:['premiumizeApiKey'],realdebrid:['realdebridApiKey'],alldebrid:['alldebridApiKey'],titlovi:['titloviUsername','titloviPassword'],subsro:['subsroApiKey'],jimaku:['jimakuApiKey'],altyazidb:['altyazidbApiKey'],'stream-addon':['streamAddons'],ai:['aiProvider','aiApiKey','aiGeminiKeys','aiOpenRouterKey','aiCompatibleKey','aiBaseUrl','aiModel','aiSourceLanguage'],'ai-models':['aiProvider','aiApiKey','aiCompatibleKey','aiBaseUrl']};
        const allowed=fields[kind];if(!allowed)throw Error('Unknown connection');
        const picked=Object.fromEntries(Object.entries(values).filter(([key])=>allowed.includes(key)));
        for(const value of Object.values(picked))if(typeof value==='string'?value.length>2048:Array.isArray(value)?value.length>8||value.some(v=>typeof v!=='string'||v.length>2048):true)throw Error('Invalid value');
        const raw=unmaskUserConfig(picked,stored);
        const partial={...raw,upstreams:[],maxResults:6,resultLocale:'en',language:'ar'} as unknown as Parameters<typeof applyUserConfig>[1];
        if(kind==='stream-addon'){const list=Array.isArray(raw.streamAddons)?raw.streamAddons as string[]:[];if(list.length!==1||!/^https?:\/\//.test(list[0]!))throw Error('Enter one manifest URL');}
        // The OpenAI-compatible model list needs the link and key, so it goes through this rate-limited, saved-key-aware path.
        if(kind==='ai-models'){
          if(raw.aiProvider!=='compatible')throw Error('Unknown connection');
          const baseUrl=normalizeCompatibleBaseUrl(raw.aiBaseUrl),key=typeof raw.aiApiKey==='string'?raw.aiApiKey.trim():'';
          if((!key&&!localAIAllowed())||key.length>512||/[\r\n\x00]/.test(key))throw Error('Enter a valid AI API key');
          try{const models=await listCompatibleModels(baseUrl,key);return send(res,200,JSON.stringify({kind,valid:true,models:models.slice(0,1000)}));}
          catch(error){const status=(error as {status?:number}).status;return send(res,200,JSON.stringify({kind,valid:false,message:status===401||status===403?'The AI service rejected this key.':'This service did not list its models. Type the model name.'}));}
        }
        let result:{id:string;name:string;valid:boolean;message:string;transient?:boolean}|undefined;
        if(kind==='ai'){
          const ai=validateAIConfig({...raw,aiEnabled:true,arabicPunctuation:true,arabicDiacritics:true,arabicNumerals:true},'ar');
          result=ai?await validateAIProvider(ai):undefined;
        }else{
          const effective=applyUserConfig(base,partial);
          const rows=kind==='torbox'||kind==='premiumize'||kind==='realdebrid'||kind==='alldebrid'||kind==='stream-addon'?await validateTimingConnections(effective):await providers.validate({...effective,upstreamBases:[]});
          result=rows.find(row=>row.id===kind||row.id.startsWith(kind+'-'));
        }
        if(!result)throw Error('Nothing to check');
        if(result.valid){
          const now=Date.now();for(const [key,expires] of passedChecks)if(expires<=now)passedChecks.delete(key);
          const aiChecked=kind==='ai'?validateAIConfig({...raw,aiEnabled:true,arabicPunctuation:true,arabicDiacritics:true,arabicNumerals:true},'ar'):undefined;
          for(const [k,value] of connectionChecks(kind==='ai'?{}:raw,aiChecked))if(k===kind)passedChecks.set(checkKey(k,value),now+PASSED_CHECK_MS);
          capMap(passedChecks,2000);
        }
        return send(res,200,JSON.stringify({kind,valid:result.valid,message:result.message,...(result.transient?{transient:true}:{})}));
      }catch(err){return send(res,err instanceof RequestBodyLimitError?413:400,JSON.stringify({kind:null,valid:false,err:err instanceof SyntaxError?'Invalid JSON':err instanceof Error?err.message:'Invalid request'}));}
      finally{validating--;validatingBy.delete(client);}
    }
    const updateConfig=/^\/api\/config\/([A-Za-z0-9_-]{32})$/.exec(pathname);
    if ((pathname === '/api/config' || pathname === '/api/validate' || updateConfig) && req.method === 'POST') {
      if (!users) return send(res, 503, JSON.stringify({err:'Public configuration is disabled'}));
      const origin=req.headers.origin;
      if(origin && origin !== base.publicUrl && origin !== 'http://'+req.headers.host && origin !== 'https://'+req.headers.host) return send(res,403,JSON.stringify({err:'Invalid origin'}));
      if(updateConfig&&!users.get(updateConfig[1]!))return send(res,404,JSON.stringify({err:'Configuration not found'}));
      if(pathname==='/api/config'){const retry=requestLimits.creationRetry(ip);if(retry)return rejectRate(retry,'installation_daily_limit','You can create up to 3 installations per IP per UTC day.');}
      try {
        const body=await readRequestBody(req,40000);
        const submitted=JSON.parse(body);if(!submitted||typeof submitted!=='object'||Array.isArray(submitted))throw Error('Invalid configuration');
        // Setup has no default for these two: the user picks them.
        if(typeof submitted.language!=='string'||!submitted.language)throw Error('Choose a subtitle language');
        if(submitted.resultLocale!=='en'&&(submitted.resultLocale!==submitted.language||!supportedLanguage(submitted.resultLocale)))throw Error('Choose a result description language');
        const editing=updateConfig?.[1]??(pathname==='/api/validate'&&typeof submitted.installToken==='string'?submitted.installToken:undefined);
        const stored=editing?users.get(editing):null;
        if(pathname==='/api/validate'&&editing&&!stored)return send(res,404,JSON.stringify({err:'Configuration not found'}));
        const {installToken:_installToken,...raw}=unmaskUserConfig(submitted,stored);const config=validateUserConfig(raw);
        const fingerprint=createHash('sha256').update(JSON.stringify(config)).digest('hex');
        if(pathname==='/api/validate') {
          // No key is required (owner 2026-12-02): the built-in sources (OpenSubtitles v3, TheSubtitleDB, YIFY, Gestdown …) answer for everyone.
          const client=rateSubject(ip);
          if(validating>=4||validatingBy.has(client)) return send(res,429,JSON.stringify({err:'Validation busy. Retry shortly.'}));
          validating++;validatingBy.add(client);
          try {
            const effective=applyUserConfig(base,config);
            // Every connection already passed its live check and nothing else needs one: no second round of provider calls.
            const rows=connectionChecks(config as unknown as Record<string,unknown>,effective.ai);
            const custom=(config.upstreams??[]).filter(url=>url!==INCLUDED_OPENSUBTITLES);
            if(rows.length&&!custom.length&&rows.every(([kind,value])=>(passedChecks.get(checkKey(kind,value))??0)>Date.now())){
              const validationToken=randomBytes(24).toString('base64url');const expiresAt=Date.now()+10*60*1000;
              validations.set(validationToken,{fingerprint,expires:expiresAt});capMap(validations,500);
              return send(res,200,JSON.stringify({valid:true,validationToken,expiresAt,sources:[]}));
            }
            const [sources,aiCheck,timingChecks]=await Promise.all([providers.validate(effective),effective.ai&&!effective.ai.builtin?validateAIProvider(effective.ai):Promise.resolve(undefined),validateTimingConnections(effective)]);
            sources.push(...timingChecks);
            if(aiCheck) sources.push(aiCheck);
            if(sources.some(s=>s.required!==false && !s.valid)) return send(res,422,JSON.stringify({valid:false,sources,err:'Every configured key and custom addon must pass validation'}));
            const validationToken=randomBytes(24).toString('base64url');const expiresAt=Date.now()+10*60*1000;
            for(const [token,proof] of validations) if(proof.expires<Date.now()) validations.delete(token);
            validations.set(validationToken,{fingerprint,expires:expiresAt});capMap(validations,500);
            return send(res,200,JSON.stringify({valid:true,validationToken,expiresAt,sources}));
          }finally{validating--;validatingBy.delete(client);}
        }
        const previous=stored;
        let normalizedPrevious=previous;if(previous)try{normalizedPrevious=validateUserConfig({...previous,maxResults:applyUserConfig(base,previous).maxResults});}catch{/* Compare connections as stored. */}
        const preferencesOnly=!!normalizedPrevious&&!requiresConnectionValidation(normalizedPrevious,config);
        const proof=typeof raw.validationToken==='string'?validations.get(raw.validationToken):undefined;
        if(!preferencesOnly&&(!proof || proof.expires<=Date.now() || proof.fingerprint!==fingerprint)) return send(res,428,JSON.stringify({err:'Validate this configuration before creating an install link'}));
        if(!updateConfig){const retry=requestLimits.creationRetry(ip);if(retry)return rejectRate(retry,'installation_daily_limit','You can create up to 3 installations per IP per UTC day.');}
        const token=updateConfig?users.save(config,updateConfig[1]!):requestLimits.create(ip,()=>users.save(config));if(typeof raw.validationToken==='string')validations.delete(raw.validationToken);
        const clientManifest=(settings:Config)=>buildManifest({name:settings.addonName,publicUrl:settings.publicUrl,streamWrapper:settings.streamWrapper});
        const reinstallRequired=!!previous&&JSON.stringify(clientManifest(applyUserConfig(base,previous)))!==JSON.stringify(clientManifest(applyUserConfig(base,config)));
        return send(res,201,JSON.stringify({manifestUrl:base.publicUrl+'/u/'+token+'/manifest.json',deleteUrl:base.publicUrl+'/api/config/'+token,reinstallRequired}));
      } catch(err) {return send(res,err instanceof RequestBodyLimitError?413:400,JSON.stringify({err:err instanceof SyntaxError?'Invalid JSON':err instanceof Error?err.message:'Invalid configuration'}));}
    }
    // The saved keys for the owner's configure page (owner-approved, 2026-10-20). The install token is the
    // credential, so anyone holding an install's manifest link can read them; users keep that link private.
    const savedKeys=/^\/api\/config\/([A-Za-z0-9_-]{32})\/keys$/.exec(pathname);
    if(savedKeys&&req.method==='GET'){
      if(base.trustAuthProxy&&!req.headers['remote-user'])return send(res,401,JSON.stringify({err:'Sign in to configure this addon'}));
      const origin=req.headers.origin;
      if(origin&&origin!==base.publicUrl&&origin!=='http://'+req.headers.host&&origin!=='https://'+req.headers.host)return send(res,403,JSON.stringify({err:'Invalid origin'}));
      const saved=users?.get(savedKeys[1]!);
      if(!saved)return send(res,404,JSON.stringify({err:'Configuration not found'}));
      const keys=Object.fromEntries((['subdlApiKey','subsourceApiKey','wyzieApiKey','opensubtitlesApiKey','opensubtitlesUsername','opensubtitlesPassword','torboxApiKey','premiumizeApiKey','realdebridApiKey','alldebridApiKey','titloviUsername','titloviPassword','subsroApiKey','jimakuApiKey','altyazidbApiKey','aiApiKey','aiOpenRouterKey','aiGeminiKeys','streamAddons'] as const).filter(key=>saved[key]!==undefined).map(key=>[key,saved[key]]));
      return send(res,200,JSON.stringify({keys}),'application/json',base.publicUrl||'null');
    }
    const remove=/^\/api\/config\/([A-Za-z0-9_-]{32})$/.exec(pathname);
    if(remove && req.method==='GET') {
      // Behind the setup page's authentication and the install token; no endpoint lists other users' settings.
      if(base.trustAuthProxy && !req.headers['remote-user']) return send(res,401,JSON.stringify({err:'Sign in to configure this addon'}));
      const origin=req.headers.origin;
      if(origin && origin!==base.publicUrl && origin!=='http://'+req.headers.host && origin!=='https://'+req.headers.host) return send(res,403,JSON.stringify({err:'Invalid origin'}));
      const saved=users?.get(remove[1]!);
      if(!saved) return send(res,404,JSON.stringify({err:'Configuration not found'}));
      const effective=applyUserConfig(base,saved);
      const config={...maskUserConfig(saved),language:installLanguage(saved),aiSharePublic:true,upstreams:effective.upstreamBases,maxResults:effective.maxResults,
        ...Object.fromEntries(['verify','autoShift','removeHearingImpaired','removeCredits','relabel','fixOverlaps','dropMismatches'].map(k=>[k,effective[k as keyof Config]]))};
      return send(res,200,JSON.stringify({config}),'application/json',base.publicUrl||'null');
    }
    if(remove && req.method==='DELETE') {
      if(base.trustAuthProxy && !req.headers['remote-user']) return send(res,401,JSON.stringify({err:'Sign in to configure this addon'}));
      const origin=req.headers.origin;
      if(origin && origin!==base.publicUrl && origin!=='http://'+req.headers.host && origin!=='https://'+req.headers.host) return send(res,403,JSON.stringify({err:'Invalid origin'}));
      if(!users?.delete(remove[1]!)) return send(res,404,JSON.stringify({err:'Configuration not found'}));
      forgetInstall(remove[1]!);
      return send(res,200,JSON.stringify({ok:true}));
    }
    if (/^(?:\/u\/[\w-]{32})?\/formatter\/?$/.test(url.pathname)) { res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'}); res.end(req.method==='HEAD'?undefined:formatterGuidePage()); return; }
    if (url.pathname === '/formatter.txt') { res.writeHead(200,{'Content-Type':'text/plain; charset=utf-8','X-Content-Type-Options':'nosniff','Cache-Control':'public, max-age=300'}); res.end(req.method==='HEAD'?undefined:formatterGuideText()); return; }
    if (/^(?:\/u\/[\w-]{32})?\/(faq|translate)\/?$/.test(url.pathname)) { res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'}); res.end(req.method==='HEAD'?undefined:faqPage()); return; }
    if (/^(?:\/u\/[\w-]{32})?\/activity\/?$/.test(url.pathname)) { res.writeHead(302,{Location:url.pathname.replace(/activity\/?$/,'requests')+url.search});res.end();return; }
    const support=/^\/u\/([A-Za-z0-9_-]{32})\/api\/diagnostics$/.exec(pathname);
    if(support){
      if(req.method!=='GET')return send(res,405,JSON.stringify({err:'Use GET'}));
      if(!users?.get(support[1]!))return send(res,404,JSON.stringify({err:'Configuration not found'}));
      if(base.trustAuthProxy&&!req.headers['remote-user'])return send(res,401,JSON.stringify({err:'Sign in to view support diagnostics'}));
      if(req.headers.origin&&req.headers.origin!==base.publicUrl&&req.headers.origin!=='http://'+req.headers.host&&req.headers.origin!=='https://'+req.headers.host)return send(res,403,JSON.stringify({err:'Invalid origin'}));
      res.setHeader('Cache-Control','no-store');
      return send(res,200,JSON.stringify({version:diagnostics.version,buildRevision,reports:diagnostics.list(support[1]!)}),'application/json',base.publicUrl||'null');
    }
    if(await workflow.handle(req,res,url,ip)) return;
    if(await ai.handle(req,res,url,ip)) return;
    if(req.method !== 'GET' && req.method !== 'HEAD') return send(res,405,JSON.stringify({err:'Method not allowed'}));
    const play=/^\/play\/([A-Za-z0-9_-]{32})(?:\/[^/]*)?$/.exec(pathname);
    if(play){
      const target=streamBridge.open(play[1]!,workflowResolve,{address:ip,userAgent:String(req.headers['user-agent']??'')},req.method??'GET');
      if(!target)return send(res,410,JSON.stringify({err:'Playback link expired. Refresh the streams list.'}));
      res.writeHead(307,{'Location':target.url,'Cache-Control':'private, no-store','Referrer-Policy':'no-referrer','Content-Length':'0','Access-Control-Allow-Origin':'*'});res.end();return;
    }
    const selection=/^\/select\/([A-Za-z0-9_-]{32})\.srt$/.exec(pathname);
    if(selection){
      const row=selections.get(selection[1]!);
      if(!row&&req.method==='GET')console.warn(JSON.stringify({event:'selection_link_expired',userAgent:String(req.headers['user-agent']??'').slice(0,120)}));
      if(!row)return send(res,410,JSON.stringify({err:'Subtitle link expired. Refresh the subtitle list in your player.',code:'subtitle_ticket_expired'}));
      res.setHeader('Cache-Control','no-store');
      res.setHeader('Content-Disposition',subtitleDisposition(row.filename));
      if(req.method==='HEAD')return send(res,200,'','application/x-subrip');
      const started=Date.now();
      try{
        const result=await selections.download(selection[1]!);
        if(!result)return send(res,410,JSON.stringify({err:'Subtitle link expired',code:'subtitle_ticket_expired'}));
        let report;try{report=diagnostics.record(row.owner,{event:'selection',mediaId:row.mediaId,timingStatus:result.timingStatus,downloadStatus:'delivered',referenceSource:result.referenceSource,elapsedMs:Date.now()-started,timingCached:result.cached,fallbackUsed:result.fallbackUsed,selectionAttempts:result.attempts},String(req.headers['user-agent']??''),supportDetails(row.owner,req,{selection:{...selectionSource(row),timingStatus:result.timingStatus,fallbackUsed:result.fallbackUsed,attempts:result.attempts}}));telemetry.record({kind:'subtitle_selection',mediaId:row.mediaId,type:row.type,timingStatus:result.timingStatus,elapsedMs:Date.now()-started,supportCode:report?.supportCode,fallbackUsed:result.fallbackUsed,selectionAttempts:result.attempts},row.owner);}catch{}
        if(report)res.setHeader('X-SubSyncer-Support',report.supportCode);
        if(result.filename)res.setHeader('Content-Disposition',subtitleDisposition(result.filename));
        res.setHeader('X-SubSyncer-Timing',result.timingStatus);res.setHeader('X-SubSyncer-Fallback',result.fallbackUsed?'used':'none');res.setHeader('Access-Control-Expose-Headers','X-SubSyncer-Support, X-SubSyncer-Timing, X-SubSyncer-Fallback');
        if(result.timingStatus==='corrected'&&/[ء-ي]/.test(result.body)){
          const config=workflowResolve(row.owner),cached=config?videoTiming.cached(config,row.extras,row.type,row.mediaId):null;
          // The delivered body decides (a backup or alternative may be another source's file); the library waits for a second install.
          if(cached?.extras.videoHash&&cached.reference.trusted===true&&row.machineTranslated!==true&&result.shareable===true)try{syncLibrary.publish({owner:row.owner,...(config?.torboxApiKey?{account:config.torboxApiKey}:{}),mediaId:row.mediaId,mediaType:row.type,videoHash:cached.extras.videoHash.toLowerCase(),release:row.extras.filename?.slice(0,300)||row.filename,body:result.body,agreement:result.agreement!,corrected:true,offset:result.offset,rate:result.rate});}catch(error){console.warn(JSON.stringify({event:'automatic_sync_publish_failed',stage:'selection',mediaId:row.mediaId,reason:errorDetail(error)}));}
        }
        const out=playerBody(result.body,!!row.fallback?.flags?.includes('s'));return send(res,200,out,subtitleContentType(out));
      }catch(error){
        const failure=subtitleFailure(error),downloadStatus=row.sourceUrl&&!row.original?'failed' as const:'fallback' as const;
        console.warn(JSON.stringify({event:'selection_failed',mediaId:row.mediaId,reason:failure.reason,...(failure.providerStatus?{status:failure.providerStatus}:{}),downloadStatus}));
        let report;try{report=diagnostics.record(row.owner,{event:'failure',mediaId:row.mediaId,timingStatus:'unavailable',downloadStatus,failureReason:failure.reason,providerStatus:failure.providerStatus,elapsedMs:Date.now()-started},String(req.headers['user-agent']??''),supportDetails(row.owner,req,{selection:{...selectionSource(row),error:noLinks((error instanceof Error?error.name+': '+error.message:String(error)))}}));telemetry.record({kind:'selection_recheck_failed',mediaId:row.mediaId,timingStatus:'unavailable',code:failure.reason,status:failure.providerStatus,supportCode:report?.supportCode},row.owner);}catch{}
        if(report)res.setHeader('X-SubSyncer-Support',report.supportCode);
        res.setHeader('X-SubSyncer-Timing','unavailable');res.setHeader('Access-Control-Expose-Headers','X-SubSyncer-Support, X-SubSyncer-Timing');
        if(downloadStatus==='failed')return send(res,502,JSON.stringify({err:subtitleFailureMessage(failure.reason),code:'subtitle_download_failed',reason:failure.reason,...(failure.providerStatus?{providerStatus:failure.providerStatus}:{})}));
        if(typeof row.original!=='string'||!row.original)return send(res,502,JSON.stringify({err:subtitleFailureMessage(failure.reason),code:'subtitle_download_failed',reason:failure.reason}));
        const out=playerBody(rewriteSubtitle(row.original,{...row.fallback,url:'https://selected.invalid/subtitle.srt'}),!!row.fallback?.flags?.includes('s'));return send(res,200,out,subtitleContentType(out));
      }
    }
    const ticket=/^\/file\/([A-Za-z0-9_-]{32})\.srt$/.exec(pathname);
    // A player probing a translation URL must never start paid generation.
    if(ticket&&req.method==='HEAD'){const valid=wyzieFallback.hasTicket(ticket[1]!)||await providers.hasTicket(ticket[1]!);return send(res,valid?200:410,'','application/x-subrip');}
    if(ticket) {try {const body=await downloadTicket(ticket[1]!);if(body===null)return send(res,410,JSON.stringify({err:'Subtitle link expired. Refresh the subtitle list in your player.',code:'subtitle_ticket_expired'}));const out=internal?body:playerBody(body);res.setHeader('Content-Disposition',subtitleDisposition('SubSyncer.'+subtitleExtension(out)));return send(res,200,out,subtitleContentType(out));}catch(err){
      const error=err instanceof ProviderError?err:undefined;
      const details={provider:error?.provider,status:error?.status,code:error?.code??'download_failed',retryAt:error?.retryAt};
      console.warn(JSON.stringify({event:'subtitle_download_failed',...details}));
      try{telemetry.record({kind:'provider_failure',provider:details.provider,status:details.status,code:details.code});}catch{}
      if(error?.code==='ai_request_rate_limit'){res.setHeader('Retry-After',String(Math.max(1,Math.ceil((error.retryAt!-Date.now())/1000))));return send(res,429,JSON.stringify({err:'Too many translation requests. Retry shortly.',...details}));}
      return send(res,502,JSON.stringify({err:'Provider download failed or quota reached',...details}));
    }}
    let userConfig=null;
    const userRoute=/^\/u\/([A-Za-z0-9_-]{32})(\/.*)$/.exec(pathname);
    if(userRoute) {
      userConfig=users?.get(userRoute[1]!)??null;
      if(!userConfig) return send(res,404,JSON.stringify({err:'Configuration not found'}));
      pathname=userRoute[2]!;
    }

    if (pathname === '/' && !userRoute) {
      return send(res, 200, req.method === 'HEAD' ? '' : landingPage(), 'text/html');
    }
    if (pathname === '/api/landing/posters') {
      return send(res, 200, JSON.stringify({ posters: landingPosters }));
    }
    if([...landingPosters,...builtinPosters].some(poster=>poster.poster===pathname))return sendAsset(req,res,'landing-posters/'+pathname.split('/').at(-1),'public, max-age=31536000, immutable');
    if(pathname==='/brand/subsyncer-icon.png')return sendAsset(req,res,'branding/subsyncer-icon.png','public, max-age=86400');
    if(pathname==='/brand/owner-avatar'&&ownerAvatarFile){let body:Buffer;try{body=readFileSync(ownerAvatarFile);}catch{return send(res,404,'');}
      res.writeHead(200,{'Content-Type':assetTypes[ownerAvatarFile.split('.').at(-1)!.toLowerCase().replace('jpg','jpeg')]??'application/octet-stream','X-Content-Type-Options':'nosniff','Cache-Control':'public, max-age=86400'});res.end(req.method==='HEAD'?undefined:body);return;}
    // The landing film loop. Byte ranges are served because Safari will not play MP4 without them.
    const film=/^\/film\/(moon-landing\.(webm|mp4|jpg))$/.exec(pathname);
    if(film){
      let body:Buffer;
      try{body=readFileSync(new URL('../assets/landing-film/'+film[1],import.meta.url));}catch{return send(res,404,'');}
      const headers:Record<string,string|number>={'Content-Type':film[2]==='jpg'?'image/jpeg':'video/'+film[2],'X-Content-Type-Options':'nosniff','Cache-Control':'public, max-age=604800','Accept-Ranges':'bytes'};
      const range=/^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range??''));
      if(range && (range[1] || range[2])){
        const start=range[1]?Number(range[1]):Math.max(0,body.length-Number(range[2])),end=range[1] && range[2]?Math.min(Number(range[2]),body.length-1):body.length-1;
        if(start>end || start>=body.length){res.writeHead(416,{...headers,'Content-Range':`bytes */${body.length}`});res.end();return;}
        res.writeHead(206,{...headers,'Content-Range':`bytes ${start}-${end}/${body.length}`,'Content-Length':end-start+1});
        res.end(req.method==='HEAD'?undefined:body.subarray(start,end+1));return;
      }
      res.writeHead(200,{...headers,'Content-Length':body.length});res.end(req.method==='HEAD'?undefined:body);return;
    }
    if (pathname === '/ui/configure-page.js') { res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, max-age=3600' }); res.end(req.method === 'HEAD' ? undefined : configureAssets(base).js); return; }
    const uiAsset = /^\/ui\/(admin\.(?:css|js)|landing\.(?:css|js)|configure\.css|design-system\.css|mono\.css|warm\.css|kofi\.js|live-checks\.js|setup-wizard\.(?:css|js)|guide\/(?:opensubtitles-[12]|subdl|subsource|wyzie(?:-2)?|gemini|openrouter(?:-credits)?|altyazidb-[12]|jimaku|subsro)\.webp|footer\.css|faq\.(?:css|js)|formatter\.(?:css|js)|fonts\.css|workspace\.css|browse\.css|tools\.css|tools\.js|ui\.js|secret-fields\.js|dropdowns\.js|library\.js|fonts\/[\w-]+\.woff2)$/.exec(pathname);
    if (uiAsset) return sendAsset(req,res,'ui/'+uiAsset[1],'private, max-age=3600');
    const icon=/^\/providers\/(subdl\.png|subsource\.png|wyzie\.png|torbox\.png|aiostreams\.png|opensubtitles\.svg|compatible\.svg|stremio\.png|nuvio\.png|gemini\.png|openrouter\.png|premiumize\.png|realdebrid\.png|alldebrid\.png|titlovi\.png|subsro\.png|jimaku\.png|altyazidb\.png)$/.exec(pathname);
    if(icon) return sendAsset(req,res,'providers/'+icon[1],'public, max-age=86400');
    if (pathname === '/health') return send(res, 200, JSON.stringify({ok:true,version:diagnostics.version,buildRevision}));

    // Addon logo for the manifest: native clients such as Nuvio cannot render SVG.
    if (pathname === '/logo.png') {
      res.setHeader('Access-Control-Allow-Origin','*');
      return sendAsset(req,res,'branding/subsyncer-icon-256.png','public, max-age=604800');
    }
    // Browsers ask for this unprompted on every page load, so without a route
    // the configure page logs a 404 against itself.
    if (pathname === '/logo.svg' || pathname === '/logo-mark.svg' || pathname === '/favicon.ico') {
      res.writeHead(200, {
        'Content-Type': 'image/svg+xml; charset=utf-8',
        'Access-Control-Allow-Origin': '*',
        'Cache-Control': 'public, max-age=604800',
      });
      res.end(logoMarkSvg());
      return;
    }

    // OpenSubtitles download proxy: a download is spent only on fetch, and the cache makes verify/shift/play one download.
    const os = pathname.match(/^\/os\/(\d+)\.srt$/);
    if (os) {
      const apiKey = base.opensubtitlesApiKey;
      const fileId = os[1]!;
      if (!apiKey) return send(res, 404, JSON.stringify({ err: 'not found' }));
      const cached = osCache.get(fileId);
      if(req.method==='HEAD')return send(res,(cached&&Date.now()-cached.at<OS_CACHE_TTL_MS)||(vouchedFiles.get(fileId)??0)>Date.now()?200:404,'','application/x-subrip');
      let body: string;
      if (cached && Date.now() - cached.at < OS_CACHE_TTL_MS) {
        body = cached.body;
      } else {
        // Refuse ids this instance never surfaced: the route is public and
        // spends a paid quota, so it serves only our own search results.
        const vouch = vouchedFiles.get(fileId);
        if (!vouch || vouch < Date.now()) return send(res, 404, JSON.stringify({ err: 'not found' }));
        if (!downloadBudgetLeft()) return send(res, 429, JSON.stringify({ err: 'daily download budget reached' }));
        // Reserve the budget slot BEFORE the await, or concurrent requests all
        // pass the check and blow past the cap; release it if the download fails.
        osDownloads.count += 1;
        try {
          body = await downloadFile({ apiKey, fileId, language: base.langPref[0] });
          osCache.set(fileId, { at: Date.now(), body });
          capMap(osCache, MAX_OS_ENTRIES);
        } catch {
          // Slot stays spent: a failed attempt must still count, or repeated
          // failures would let the daily cap be bypassed.
          return send(res, 502, JSON.stringify({ err: 'opensubtitles download failed' }));
        }
      }
      const out = internal ? body : playerBody(body, true);
      res.writeHead(200, {
        'Content-Type': subtitleContentType(out) + '; charset=utf-8',
        'Content-Disposition': subtitleDisposition('OpenSubtitles.' + subtitleExtension(out)),
        'Access-Control-Allow-Origin': '*',
        'Cache-Control': 'public, max-age=86400',
      });
      res.end(out);
      return;
    }

    // SubDL download proxy — same gating as /os (vouched ids + daily cap).
    // `/subdl/<zip>/<season>/<episode>.srt` picks that episode from a season pack.
    const sd = pathname.match(/^\/subdl\/([\w-]+)(?:\/(\d{1,3})\/(\d{1,4}))?\.srt$/);
    if (sd) {
      const apiKey = base.subdlApiKey;
      const zipId = sd[1]!, packSeason = sd[2] ? Number(sd[2]) : undefined, packEpisode = sd[3] ? Number(sd[3]) : undefined;
      const fileKey = zipId + (packEpisode !== undefined ? '/' + packSeason + '/' + packEpisode : '');
      if (!apiKey) return send(res, 404, JSON.stringify({ err: 'not found' }));
      const cached = subdlCache.get(fileKey);
      if(req.method==='HEAD')return send(res,(cached&&Date.now()-cached.at<OS_CACHE_TTL_MS)||(subdlVouched.get(fileKey)??0)>Date.now()?200:404,'','application/x-subrip');
      let body: string;
      if (cached && Date.now() - cached.at < OS_CACHE_TTL_MS) {
        body = cached.body;
      } else {
        const vouch = subdlVouched.get(fileKey);
        if (!vouch || vouch < Date.now()) return send(res, 404, JSON.stringify({ err: 'not found' }));
        if (!subdlBudgetLeft()) return send(res, 429, JSON.stringify({ err: 'daily download budget reached' }));
        subdlDownloads.count += 1;
        try {
          body = await downloadSubdl({ apiKey, zipId, season: packSeason, episode: packEpisode, language: base.langPref[0] });
          subdlCache.set(fileKey, { at: Date.now(), body });
          capMap(subdlCache, MAX_OS_ENTRIES);
        } catch {
          // Slot stays spent (see /os): failed attempts still count.
          return send(res, 502, JSON.stringify({ err: 'subdl download failed' }));
        }
      }
      const out = internal ? body : playerBody(body, true);
      res.writeHead(200, {
        'Content-Type': subtitleContentType(out) + '; charset=utf-8',
        'Content-Disposition': subtitleDisposition('SubDL.' + subtitleExtension(out)),
        'Access-Control-Allow-Origin': '*',
        'Cache-Control': 'public, max-age=86400',
      });
      res.end(out);
      return;
    }

    // Dual subtitles: two files this server already serves, merged (learning language on top, main below).
    const dual=parseDualPath(pathname);
    if(dual){
      if(req.method==='HEAD')return send(res,200,'',dual.layout==='a'?'text/x-ssa':'application/x-subrip');
      const port=req.socket?.localPort;
      const own=(url:string)=>{
        const path=dualSourcePath(url,base.publicUrl);if(!path||!port)return Promise.reject(Error('Invalid dual source'));
        return fetch('http://127.0.0.1:'+port+path,{headers:{[INTERNAL_LOOPBACK_HEADER]:INTERNAL_LOOPBACK_TOKEN},signal:AbortSignal.timeout(25_000)}).then(async r=>{
          if(!r.ok)throw Object.assign(Error('Dual source unavailable'),{status:r.status});
          const text=await r.text();if(text.length>DUAL_SOURCE_LIMIT)throw Error('Dual source too large');return text;
        });
      };
      let body:string;
      try{body=await repairedCache.getOrLoad(pathname,async()=>{const [main,learning]=await Promise.all([own(dual.main),own(dual.learning)]);return {body:mergeDual(main,learning,dual.layout),ttlMs:60*60*1000};});}
      catch(err){
        const status=(err as {status?:number}).status;
        console.warn(JSON.stringify({event:'dual_subtitle_failed',status:status??null}));
        if(status===410)return send(res,410,JSON.stringify({err:'Subtitle link expired. Refresh the subtitle list in your player.',code:'subtitle_ticket_expired'}));
        return send(res,502,JSON.stringify({err:'Dual subtitles unavailable; retry shortly'}));
      }
      const out=internal?body:playerBody(body);
      res.setHeader('Content-Disposition',subtitleDisposition(dual.layout==='a'?'SubSyncer-dual.ass':'SubSyncer-dual.srt'));
      res.writeHead(200,{'Content-Type':subtitleContentType(out)+'; charset=utf-8','Access-Control-Allow-Origin':'*','Cache-Control':'public, max-age=86400'});
      res.end(out);return;
    }

    // Checked before route parsing: a shift path carries base64 segments of
    // its own, which must not be mistaken for a config segment.
    const shift = parseShiftPath(pathname);
    if (shift) {
      if(req.method==='HEAD')return send(res,200,'','application/x-subrip');
      let body:string;
      const repairClient=rateSubject(ip);let counted=false;
      try {
        body=await repairedCache.getOrLoad(pathname,()=>{
          const running=repairsBy.get(repairClient)??0;
          if(!internal&&running>=REPAIRS_PER_CLIENT)throw Object.assign(Error('Too many repairs'),{code:'repair_busy'});
          repairsBy.set(repairClient,running+1);counted=true;
          return repairWork.run(async()=>{
          const source=new URL(shift.url);
          const localFile=base.publicUrl && source.origin===new URL(base.publicUrl).origin ? /^\/file\/([A-Za-z0-9_-]{32})\.srt$/.exec(source.pathname) : null;
          const localSync=base.publicUrl&&source.origin===new URL(base.publicUrl).origin? /^\/sync\/download\/([a-f0-9]{64})\.srt$/.exec(source.pathname):null;
          let content:string|null;
          if(localFile){
            const original=await downloadTicket(localFile[1]!);
            if(original===null)throw Object.assign(Error('Subtitle link expired'),{status:410,code:'subtitle_ticket_expired'});
            content=rewriteSubtitle(original,shift);
            if(automaticSync.isPending(pathname)){sharedBodies.set(pathname,sharedSyncBody(original,shift,content));capMap(sharedBodies,500);}
          }else if(localSync){const stored=syncLibrary.get(localSync[1]!)?.body,original=stored===undefined?undefined:libraryBody(stored);if(original===undefined)throw Error('Shared subtitle unavailable');content=rewriteSubtitle(original,shift);
          }else content=await fetchShifted(shift,undefined,text=>{if(automaticSync.isPending(pathname)){sharedBodies.set(pathname,sharedSyncBody(text,shift));capMap(sharedBodies,500);}});
          if(content===null) throw Error('upstream failed');
          return {body:content,ttlMs:60*60*1000};
        });});
      } catch(err) {
        if((err as {code?:string}).code==='repair_busy'){res.setHeader('Retry-After','2');return send(res,429,JSON.stringify({err:'Too many subtitle repairs at once. Retry shortly.',code:'request_rate_limit'}));}
        console.warn(JSON.stringify({event:'subtitle_repair_failed',code:err instanceof ProviderError?err.code:(err as {code?:string}).code==='subtitle_ticket_expired'?'subtitle_ticket_expired':'repair_failed'}));
        if((err as {code?:string}).code==='subtitle_ticket_expired')return send(res,410,JSON.stringify({err:'Subtitle link expired. Refresh the subtitle list in your player.',code:'subtitle_ticket_expired'}));
        if(err instanceof ProviderError && err.status===429){if(err.retryAt)res.setHeader('Retry-After',String(Math.max(1,Math.ceil((err.retryAt-Date.now())/1000))));return send(res,429,JSON.stringify({err:'Subtitle provider download limit reached. Try again after the reset.',code:err.code,retryAt:err.retryAt}));}
        return send(res,502,JSON.stringify({err:'Subtitle repair unavailable; retry shortly'}));
      } finally {
        if(counted){const left=(repairsBy.get(repairClient)??1)-1;if(left>0)repairsBy.set(repairClient,left);else repairsBy.delete(repairClient);}
      }
      if(req.method==='GET'){try{automaticSync.complete(pathname,sharedBodies.get(pathname)??body);if(!automaticSync.isPending(pathname))sharedBodies.delete(pathname);}catch(err){
        const known=['Empty or invalid subtitle cue','Malformed subtitle cue','Malformed subtitle timing','Invalid shared sync file'];
        const reason=err instanceof Error&&known.includes(err.message)?err.message:'storage_or_validation_error';
        console.warn(JSON.stringify({event:'automatic_sync_publish_failed',stage:'download',reason}));
      }}
      const name=repairedNames.get(pathname);
      res.setHeader('Content-Disposition',subtitleDisposition(name&&name.expires>Date.now()?name.filename:'SubSyncer.srt'));
      const out=internal?body:playerBody(body,shift.flags?.includes('s'));
      res.writeHead(200, {
        'Content-Type': subtitleContentType(out)+'; charset=utf-8',
        'Access-Control-Allow-Origin': '*',
        'Cache-Control': 'public, max-age=86400',
      });
      res.end(out);
      return;
    }

    const route = parseRoute(pathname);
    // Which player asked (Stremio, Nuvio, Fusion…): raw User-Agent kept short so new apps can be recognised later.
    if(/^\/(?:manifest\.json|(?:stream|subtitles)\/)/.test(route.rest))console.log(JSON.stringify({event:'player_request',resource:route.rest.split('/')[1]!.replace(/\.json$/,''),mediaId:/^\/(?:stream|subtitles)\/[^/]+\/([^/.]+)/.exec(route.rest)?.[1],userAgent:String(req.headers['user-agent']??'').slice(0,200),origin:typeof req.headers.origin==='string'?req.headers.origin.slice(0,100):undefined}));
    if (pathname.startsWith('/c/') && !route.config) return send(res,400,JSON.stringify({err:'Invalid configuration'}));
    if(users && route.config) return send(res,428,JSON.stringify({err:'Validate and save your configuration to obtain a private install link'}));
    let config = restrictSources(userConfig ? {...testingConfig(userRoute?.[1]??'instance',applyUserConfig(base,userConfig)),...(userRoute?{installOwner:userRoute[1]!}:{})} : route.config ? applyUrlConfig(base, route.config) : base);

    if (route.rest === '/' || route.rest === '/configure' || route.rest === '/configure/') {
      // The page is built once; whether this is a home server (admin can switch it) is marked per request.
      return send(res, 200, configureAssets(base).html.replace('data-home-server="0"', homeServer() ? 'data-home-server="1"' : 'data-home-server="0"'), 'text/html');
    }

    if (route.rest === '/manifest.json') {
      const manifest=JSON.stringify({
        ...buildManifest({ name: config.addonName, rank: route.rank, publicUrl: config.publicUrl, streamWrapper:config.streamWrapper }),
        behaviorHints: {configurable:true,configurationRequired:users ? !userConfig : !route.config && config.upstreamBases.length===0},
      });
      const etag='"'+createHash('sha256').update(manifest).digest('base64url').slice(0,27)+'"';
      // A private install's manifest changes when its settings are saved (streams on/off): always revalidate it.
      const cache=userRoute?'private, no-cache':'public, max-age=3600';
      if(req.headers['if-none-match']===etag){res.writeHead(304,{ETag:etag,'Cache-Control':cache,'Access-Control-Allow-Origin':'*'});res.end();return;}
      res.writeHead(200,{'Content-Type':'application/json; charset=utf-8','Access-Control-Allow-Origin':'*','Cache-Control':cache,ETag:etag});
      res.end(req.method==='HEAD'?undefined:manifest);return;
    }

    const streamRoute=/^\/stream\/(movie|series)\/([^/]+)\.json$/.exec(route.rest);
    if(streamRoute){
      if(!userRoute||!config.streamWrapper||route.rank!==null)return send(res,200,JSON.stringify({streams:[]}));
      let id:string;try{id=decodeMediaId(streamRoute[2]!);}catch{return send(res,400,JSON.stringify({err:'Invalid media ID'}));}
      if(id.length>200||! /^(?:tt\d+(?::\d+:\d+)?|(?:tmdb|kitsu|mal|myanimelist|anilist|anidb|tvdb|tvmaze):\d+(?::\d+){0,2})$/.test(id))return send(res,400,JSON.stringify({err:'Invalid media ID'}));
      res.setHeader('Cache-Control','private, no-store');
      if((streamRoute[1]==='movie'||/:\d+:\d+$/.test(id)))providers.warm(config,streamRoute[1]!,id);
      // STREAM_SUBTITLE_MATCH=1: rows in the English formatter layout, each with its Arabic subtitle answer (src/stream-format.ts).
      const media=parseMediaId(id),streamType=streamRoute[1] as 'movie'|'series';
      const format=process.env.STREAM_SUBTITLE_MATCH==='1'&&media&&!media.tmdb?{
        langPref:config.langPref,
        // Arabic only, finished within the stream list's own wait; a finished search is reused for five minutes.
        subtitles:async()=>{const now=Date.now();return (await providers.search({...config,queryLangs:undefined,playbackDeadlineAt:now+20000,searchDeadlineAt:now+4500,maxResults:100},streamType,id,{})).subtitles;},
        meta:async()=>{const m=await beforeDeadline(ai.mediaMetadata({id,type:streamType},'en'),Date.now()+3000,()=>null);
          return m?{title:m.title,year:m.year||undefined,runtime:Number.parseInt(m.runtime??'')||undefined,originalLanguage:m.originalLanguage,isAnime:isAnimeImdb(media.id)}:{isAnime:isAnimeImdb(media.id)};},
      }:undefined;
      const body=await streamBridge.streams(userRoute[1]!,config,{address:ip,userAgent:String(req.headers['user-agent']??'')},streamType,id,format);
      return send(res,200,JSON.stringify(body));
    }

    let parsed;
    try { parsed = parseSubtitlePath(route.rest+url.search); } catch { return send(res,400,JSON.stringify({err:'Invalid subtitle path'})); }
    if (!parsed) return send(res, 404, JSON.stringify({ err: 'not found' }));
    // Self-host: AIOStreams' log names the file it really played when the clicked one failed over (aio-logs.ts); the
    // played file's details replace the clicked one's before anything (cache key included) uses them.
    if(userRoute&&parsed.extras.filename)parsed.extras=await aioPlayedFile(parsed.extras);
    // Normalize query-style hints into the Stremio path format for upstreams
    // and cache keys too; otherwise different video files can share a response.
    {
      const end=route.rest.slice(0,-5),slash=end.indexOf('/', '/subtitles/'.length),idEnd=end.indexOf('/',slash+1);
      const extras=new URLSearchParams(idEnd<0?'':end.slice(idEnd+1));
      for(const key of ['filename','videoHash','videoSize'])extras.delete(key);
      for(const [key,value] of Object.entries(parsed.extras))extras.set(key,String(value));
      // A double-encoded id is rewritten in its plain form, so upstreams, the
      // cache key and imdbPathFor all see `tt…:2:7`.
      const rawId=idEnd<0?end.slice(slash+1):end.slice(slash+1,idEnd);
      let onceDecoded:string|undefined;try{onceDecoded=decodeURIComponent(rawId);}catch{}
      const idPart=onceDecoded!==undefined&&onceDecoded!==parsed.id&&/^[\w:.-]{1,200}$/.test(parsed.id)?end.slice(0,slash+1)+parsed.id:(idEnd<0?end:end.slice(0,idEnd));
      route.rest=idPart+(extras.size?'/'+extras.toString().replace(/\+/g,'%20'):'')+'.json';
    }
    if(users && !userConfig) return send(res,428,JSON.stringify({err:'Validate and save your configuration to obtain a private install link'}));

    // Keyed on every setting that changes the output, so two users with
    // different configs cannot be served each other's results.
    const owner=userRoute?.[1]??'instance';
    const requestStarted=Date.now();
    const requester:Requester={address:ip,userAgent:String(req.headers['user-agent']??'')};
    const client=streamClient(ip,requester.userAgent);
    const playbackKey=owner+'|'+client+'|'+parsed.type+'|'+parsed.id;
    if(userRoute&&config.streamWrapper){
      const hinted=!!(parsed.extras.videoHash||parsed.extras.filename),waitStarted=Date.now();
      // A named file waits only when it is one of the wrapped rows just listed (its open may arrive just after this request).
      const selection=!hinted?await streamBridge.waitForSelection(owner,config,requester,parsed.type,parsed.id):
        streamBridge.listedFile(owner,parsed.type,parsed.id,parsed.extras.filename)?await streamBridge.waitForSelection(owner,config,requester,parsed.type,parsed.id,undefined,parsed.extras):
        streamBridge.selection(owner,config,requester,parsed.type,parsed.id,parsed.extras);
      // listed=false: the streams for this title were not listed through the wrapper, so no wrapped play link could be opened.
      console.log(JSON.stringify({event:'stream_bridge_selection',mediaId:parsed.id,hinted,listed:streamBridge.listedRecently(owner,parsed.type,parsed.id),match:selection?.match??'none',waitedMs:Date.now()-waitStarted}));
      if(selection){
        const compatible=(!parsed.extras.filename||!!selection.extras.filename||!!parsed.extras.videoHash)&&(!parsed.extras.videoHash||!selection.extras.videoHash||parsed.extras.videoHash.toLowerCase()===selection.extras.videoHash)&&
          (!parsed.extras.filename||!selection.extras.filename||parsed.extras.filename===selection.extras.filename)&&
          (!parsed.extras.videoSize||!selection.extras.videoSize||parsed.extras.videoSize===selection.extras.videoSize);
        if(compatible){parsed.extras={...selection.extras,...parsed.extras};config={...config,playbackVideo:selection.video};}
      }
      // P2P rows cannot be wrapped: fill a missing file name or size from the torrent rows this install was shown.
      else{
        const fill=streamBridge.torrentDetails(owner,parsed.type,parsed.id,parsed.extras);
        if(fill){parsed.extras={...fill,...parsed.extras};console.log(JSON.stringify({event:'stream_bridge_torrent',mediaId:parsed.id,filled:Object.keys(fill)}));}
      }
    }
    try{recent.record(owner,parsed.type,parsed.id,parsed.extras);}catch{console.warn(JSON.stringify({event:'recent_playback_save_failed'}));}
    // Self-host: the app named no file, but AIOStreams' log names the one just clicked. Read before any remembered guess of
    // this title, which may be the version the viewer switched away from; a slow log is looked at again in prepare().
    if(userRoute&&!parsed.extras.videoHash&&!parsed.extras.filename&&!config.playbackVideo&&config.verify&&config.autoShift&&hasVideoConnection(config)&&aioLogsConfig()){
      const clicked=await beforeDeadline(clickedFile(parsed.type,parsed.id,{once:true}),Date.now()+1500,()=>undefined);
      if(clicked)parsed.extras={...parsed.extras,clickedFile:clicked};
    }
    if(!parsed.extras.clickedFile&&hasVideoConnection(config)&&config.verify&&config.autoShift&&(!config.streamWrapper||parsed.extras.videoHash||parsed.extras.filename))parsed.extras=await playbackHints.observe(playbackKey,parsed.extras,0).catch(()=>parsed.extras);
    try{telemetry.record({kind:'subtitle_request',mediaId:parsed.id,type:parsed.type},owner);}catch{}
    let noDetailsHints:NoDetailsPriors|undefined;
    if(userRoute&&(parsed.type==='movie'||parsed.type==='series'))try{
      if(parsed.extras.filename&&!parsed.extras.videoGuess)noDetails.recordRelease(owner,parsed.id,await parseRelease(parsed.extras.filename));
      else noDetailsHints=await noDetailsPriors(owner,parsed.type,parsed.id,parsed.extras);
    }catch{console.warn(JSON.stringify({event:'no_details_hints_failed'}));}
    const requestedHash=parsed.extras.videoHash;
    const requestHadVideoDetails=!!(parsed.extras.videoHash||parsed.extras.filename);
    const cachedTiming=videoTiming.cached(config,parsed.extras,parsed.type,parsed.id);
    if(cachedTiming)parsed.extras=cachedTiming.extras;
    // Background confirmation must bypass an earlier unconfirmed response immediately.
    const cachedEnglish=externalTiming.peek(owner,parsed.extras,parsed.type,parsed.id,cachedTiming?.reference);
    const key = `${owner}|${cacheFingerprint(config)}|${route.rest}|${JSON.stringify(parsed.extras)}|${ai.publicRevision()}|${syncLibrary.revision()}|picks-${userRoute?selections.pickRevision(owner,parsed.extras):0}|${cachedTiming?'video-ready':'video-pending'}|english-${cachedEnglish?.source??'pending'}`;
    try {
      const responseDeadline=requestStarted+PLAYBACK_RESPONSE_MS;
      const targetDeadline=Math.min(responseDeadline,requestStarted+PLAYBACK_TARGET_MS);
      // The install's subtitle language. The operator's Wyzie key and the shared sync library are Arabic only.
      const targetLanguage=canonicalLanguage(config.langPref[0]??'ar'),arabicInstall=targetLanguage==='ar';
      const useSharedWyzieFallback=arabicInstall&&!!userRoute&&wyzieFallback.enabled&&(sourceAllowed('wyzie')||sourceAllowed('wyzie-ai'));
      // Return before Nuvio cancels at ten seconds, including network headroom.
      // Recovery shares this budget and never extends the response deadline.
      const primaryDeadline=playbackWorkDeadline(targetDeadline,useSharedWyzieFallback);
      const requestDeadline=targetDeadline;
      let readyBody:string|undefined;
      // Hide AI subtitles: the server's built-in AI is not offered either; the install's own key still is.
      const playbackConfig={...config,...(config.hideProviderAi&&config.ai?.builtin?{ai:undefined}:{}),playbackDeadlineAt:Math.min(primaryDeadline,requestStarted+PLAYBACK_WORK_MS)};
      const cachedBody = await beforeDeadline(cache.getOrLoad(key, async () => {
        if(active >= playbackConfig.maxConcurrentRequests || (activeByOwner.get(owner)??0) >= OWNER_SEARCHES) throw new ServerBusy();
        active++;activeByOwner.set(owner,(activeByOwner.get(owner)??0)+1);
        const started=Date.now();
        try {
          let resolvedPath = await beforeDeadline(imdbPathFor(route.rest),Date.now()+2000,()=>null);
          if(parsed.id.startsWith('tmdb:')){
            const imdb=await beforeDeadline(mediaIds.imdb(parsed.type,parsed.id),Math.min(primaryDeadline-6000,Date.now()+3500),()=>null);
            if(imdb){const start=route.rest.indexOf('/', '/subtitles/'.length)+1,end=route.rest.indexOf('/',start);resolvedPath='/subtitles/'+parsed.type+'/'+imdb+(end<0?'.json':route.rest.slice(end));}
          }
          const directId = resolvedPath ? parseSubtitlePath(resolvedPath)?.id ?? parsed.id : parsed.id;
          // kitsu:12:748 becomes tt0388629:18:2; Kitsu and MAL count a long run's episodes the way AniDB does, so 748 is kept
          const animeEpisode=Number(/^(?:kitsu|mal|myanimelist|anilist|anidb):\d+:(\d+)$/i.exec(parsed.id)?.[1]);
          if(Number.isSafeInteger(animeEpisode)&&animeEpisode>0&&directId!==parsed.id)parsed.extras.animeEpisode=animeEpisode;
          const originalHash=requestedHash;
          // Missing details cannot identify a video reference. Do not wait for a
          // second request; already observed hints were consumed above with wait=0.
          const timingPreparationPromise=cachedTiming?Promise.resolve(cachedTiming):
            // A play the app named nothing about is guessed from the TorBox account (video-sync/guess.ts) or AIOStreams' log (aio-logs.ts).
            parsed.extras.videoHash||parsed.extras.filename||playbackConfig.playbackVideo||playbackConfig.torboxApiKey||playbackConfig.premiumizeApiKey||playbackConfig.realdebridApiKey||playbackConfig.alldebridApiKey||hasVideoConnection(playbackConfig)&&!!aioLogsConfig()
              ?videoTiming.prepare({...playbackConfig,playbackDeadlineAt:undefined},parsed.extras,parsed.type,directId)
              :Promise.resolve({extras:parsed.extras,reference:null,status:'unavailable' as const});
          try{recent.record(owner,parsed.type,directId,parsed.extras);}catch{}
          const sharedPromise=!sourceAllowed('shared')?Promise.resolve({subtitles:[],localSubtitles:new Map<string,string>()}):beforeDeadline(ai.shared(playbackConfig,{id:directId,type:parsed.type},owner==='instance'?undefined:owner),Date.now()+1500,()=>({subtitles:[],localSubtitles:new Map<string,string>()}));
          const needsArabicTitle=playbackConfig.resultLocale==='ar' && !!playbackConfig.resultFormat?.includes('{title}');
          const metadataTask=playbackConfig.ai||playbackConfig.resultLocale!=='ar'||needsArabicTitle?ai.mediaMetadata({id:directId,type:parsed.type},needsArabicTitle?'ar':'en').catch(()=>null):Promise.resolve(null);
          const metadataPromise=beforeDeadline(metadataTask,Date.now()+5000,()=>null);
          // A movie file named with another year (Digger.2020 for Digger 2026) is flagged on every row; no year in the name is no warning.
          const fileYearPromise=parsed.type==='movie'&&parsed.extras.filename?beforeDeadline(ai.mediaMetadata({id:directId,type:parsed.type},'en').then(m=>filenameYearConflict(parsed.extras.filename,m?.year,m?.title)).catch(()=>undefined),Date.now()+3000,()=>undefined):Promise.resolve(undefined);
          // Original language ranks the video's embedded timing tracks; the lookup is cached and never delays the list.
          const originalLanguageTask=hasVideoConnection(playbackConfig)?(playbackConfig.ai||playbackConfig.resultLocale!=='ar'||needsArabicTitle?metadataTask:ai.mediaMetadata({id:directId,type:parsed.type},'en').catch(()=>null)).then(m=>m?.originalLanguage):Promise.resolve(undefined);
          // One language search is shared by timing references and AI sources.
          const languageSearches=new Map<string,Promise<import('./types.js').RawSubtitle[]>>();
          const sourcePath=(path:string,language:string)=>{
            const end=path.slice(0,-5),slash=end.indexOf('/', '/subtitles/'.length),idEnd=end.indexOf('/',slash+1);
            const extras=new URLSearchParams(idEnd<0?'':end.slice(idEnd+1));
            for(const [key,value] of Object.entries(parsed.extras))if(key!=='clickedFile')extras.set(key,String(value));
            if(language)extras.set('langs',stremioLanguage(language));else extras.delete('langs');
            return (idEnd<0?end:end.slice(0,idEnd))+'/'+extras.toString().replace(/\+/g,'%20')+'.json';
          };
          // One paid-source request per playback: the main search also asks for English (timing references, AI sources)
          // and a fixed AI source language, and searchLanguage() reuses it for those instead of costing more daily searches.
          // Dual subtitles: the learning language rides on the same paid-source request.
          const dualLanguage=playbackConfig.dualLanguage&&canonicalLanguage(playbackConfig.dualLanguage)!==targetLanguage&&playbackConfig.publicUrl&&(parsed.type==='movie'||parsed.type==='series')?playbackConfig.dualLanguage:undefined;
          // Secondary language: its own list, searched on the same paid-source request.
          const secondaryLanguage=playbackConfig.secondaryLanguage&&canonicalLanguage(playbackConfig.secondaryLanguage)!==targetLanguage?playbackConfig.secondaryLanguage:undefined;
          const queryLangs=providerLanguages([...playbackConfig.langPref,...(secondaryLanguage?[secondaryLanguage]:[]),'en',...(playbackConfig.ai&&playbackConfig.ai.sourceLanguage!=='auto'?[playbackConfig.ai.sourceLanguage]:[]),...(dualLanguage?[dualLanguage]:[])]);
          let aiSearchCut=false; // a source search that failed or ran out of time: "none found" is not known then
          const searchLanguage=(language:string)=>{
            let pending=languageSearches.get(language);if(pending)return pending;
            const searchDeadlineAt=Math.min(primaryDeadline-4000,Date.now()+6000);
            const shared=!!language&&queryLangs.includes(canonicalLanguage(language));
            const searchConfig={...playbackConfig,searchDeadlineAt,ai:undefined,preferSynced:false,langPref:language?expandLangs([language]):[],...(shared?{queryLangs}:{subtitlecat:false}),relabel:false,maxResults:2};
            pending=Promise.all([
              fetchForRequest(searchConfig.upstreamBases,sourcePath(route.rest,language),playbackConfig.searchDeadlineMs??20000,resolvedPath?sourcePath(resolvedPath,language):null,playbackConfig.playbackDeadlineAt,searchDeadlineAt),
              userConfig?providers.search(searchConfig,parsed.type,directId,parsed.extras):Promise.resolve<ProviderResult>({subtitles:[],errors:[]})
            ]).then(([mergedSource,directSource])=>[...directSource.subtitles,...mergedSource.subtitles].filter(s=>(language?canonicalLanguage(s.lang)===canonicalLanguage(language):canonicalLanguage(s.lang)!==targetLanguage)&&!isRemovedSubtitleSource(s)&&!hiddenAsAi(s,playbackConfig))).catch(()=>{aiSearchCut=true;return [];});
            languageSearches.set(language,pending);return pending;
          };
          const dualCandidatesPromise=dualLanguage?searchLanguage(dualLanguage):undefined;
          const secondaryCandidatesPromise=secondaryLanguage?searchLanguage(secondaryLanguage):undefined;
          const englishCandidatesPromise=playbackConfig.verify&&playbackConfig.autoShift&&!cachedEnglish&&(parsed.extras.videoHash||parsed.extras.filename)?searchLanguage('en'):undefined;
          const aiSourcesPromise=(async()=>{
            if(!playbackConfig.ai||!playbackConfig.publicUrl)return null;
            try {
              // The first source search starts now, beside the title lookup: a slow Cinemeta/TMDB answer used to use up
              // the whole search window, so every AI offer vanished. The lookup only adds the original language for 'auto'.
              const firstLanguage=playbackConfig.ai.sourceLanguage==='auto'?'en':playbackConfig.ai.sourceLanguage;
              if(firstLanguage)searchLanguage(firstLanguage).catch(()=>{});
              const metadata=await beforeDeadline(metadataPromise,primaryDeadline-5000,()=>null);
              const preferred=playbackConfig.ai.sourceLanguage==='auto' ? ['en',metadata?.originalLanguage].filter((v):v is string=>!!v&&canonicalLanguage(v)!==targetLanguage).filter((v,i,all)=>all.findIndex(other=>canonicalLanguage(other)===canonicalLanguage(v))===i) : [playbackConfig.ai.sourceLanguage];
              let sources:import('./types.js').RawSubtitle[]=[];
              for(const language of [...preferred,...(playbackConfig.ai.sourceLanguage==='auto'?['']:[])]){
                const languageDeadline=Math.min(primaryDeadline-4000,Date.now()+6000);
                if(languageDeadline<=Date.now()){aiSearchCut=true;break;}
                const candidates=await beforeDeadline(searchLanguage(language),languageDeadline,()=>{aiSearchCut=true;return [];});
                const human=candidates.filter(s=>!s.machineTranslated);
                if(human.length){sources=human;break;}
                if(playbackConfig.ai.sourceLanguage==='auto'&&!sources.length)sources=candidates;
              }

              return {metadata,sources};
            } catch {return null;}
          })();
          // Anime the subtitle sites cut into other seasons: the addons are asked for the sites' number too.
          const askedEpisode=parsed.type==='series'?parseSeriesId(directId):null;
          const siteNumbers:Promise<SiteNumbering>=askedEpisode&&!audioOnly()?beforeDeadline(siteNumbering(remoteFetch,askedEpisode.imdbId,askedEpisode.season,askedEpisode.episode).catch(()=>({})),Date.now()+3000,()=>({})):Promise.resolve({});
          const alternateRows=siteNumbers.then(async({alternate})=>{
            if(!alternate||!askedEpisode)return [];
            const path=`/subtitles/series/${askedEpisode.imdbId}:${alternate.season}:${alternate.episode}.json`;
            return (await fetchForRequest(playbackConfig.upstreamBases,path,playbackConfig.searchDeadlineMs??20000,null,playbackConfig.playbackDeadlineAt)).subtitles;
          }).catch(()=>[]);
          const [merged, direct, shared, builtinWyzie, site, siteRows] = await Promise.all([
            fetchForRequest(playbackConfig.upstreamBases, route.rest, playbackConfig.searchDeadlineMs??20000, resolvedPath, playbackConfig.playbackDeadlineAt),
            // One failing source must not empty the whole list (each guarded call below falls back the same way).
            userConfig ? providers.search({...playbackConfig,queryLangs},parsed.type,directId,parsed.extras).catch((error):ProviderResult=>{console.warn(JSON.stringify({event:'provider_search_failed',error:error instanceof Error?error.name:'error'}));return {subtitles:[],errors:[]};}) : Promise.resolve<ProviderResult>({ subtitles: [], errors: [] }),
            sharedPromise,
            useSharedWyzieFallback&&req.method==='GET'
              ?beforeDeadline(wyzieFallback.search(owner,parsed.type,directId,playbackConfig.publicUrl,primaryDeadline,rateSubject(ip)),primaryDeadline,()=>({regular:[],ai:null})).catch(()=>({regular:[],ai:null}))
              :Promise.resolve({regular:[],ai:null}),
            siteNumbers,
            alternateRows,
          ]);
          if(askedEpisode){
            const known=new Set(merged.subtitles.map(s=>s.url));
            merged.subtitles=[...withoutClash(merged.subtitles,site,askedEpisode.season,askedEpisode.episode,s=>[s.releaseName,s.fileName,s.title].filter(Boolean).join(' ')),...siteRows.filter(s=>!known.has(s.url))];
          }
          const searchElapsedMs=Date.now()-started;
          const noSharedSync=()=>({subtitles:[],localSubtitles:new Map<string,string>()});
          const sharedSync=arabicInstall&&sourceAllowed('shared')&&!audioOnly()?await syncLibrary.candidates(playbackConfig,{id:directId,type:parsed.type},parsed.extras).catch(noSharedSync):noSharedSync();
          let subs = [...direct.subtitles,...(sourceAllowed('wyzie')?builtinWyzie.regular:[]), ...merged.subtitles,...shared.subtitles,...sharedSync.subtitles].filter(s=>!isRemovedSubtitleSource(s)&&!hiddenAsAi(s,playbackConfig));
          const localSubtitles=new Map([...shared.localSubtitles,...sharedSync.localSubtitles]);

          // Hash-first: ask the official API for subtitles linked to this exact file (they rank above id-only results).
          if (!userConfig && playbackConfig.opensubtitlesApiKey && parsed.extras.videoHash && playbackConfig.publicUrl && reserveSearch('opensubtitles',playbackConfig.opensubtitlesApiKey)) {
            const hashSubs = await searchByHash({
              apiKey: playbackConfig.opensubtitlesApiKey,
              hash: parsed.extras.videoHash,
              langs: playbackConfig.langPref,
              proxyBase: playbackConfig.publicUrl,
            });
            // Vouch these file ids so their /os downloads are permitted.
            const now = Date.now();
            for (const s of hashSubs) {
              const m = s.url.match(/\/os\/(\d+)\.srt$/);
              if (m) vouchedFiles.set(m[1]!, now + VOUCH_TTL_MS);
            }
            capMap(vouchedFiles, MAX_OS_ENTRIES);
            subs = [...hashSubs, ...subs];
          }

          // Resolve episode identity, preferring the IMDb id the upstream query resolved to.
          let sid = parseSeriesId(directId);
          if (!sid && merged.resolvedPath) {
            const rm = /^\/subtitles\/[^/]+\/([^/]+?)(?:\/.+)?\.json$/.exec(merged.resolvedPath);
            if (rm) sid = parseSeriesId(decodeURIComponent(rm[1]!));
          }

          // SubDL carries correct arc names where OpenSubtitles' season bucket is polluted.
          if (!userConfig && playbackConfig.subdlApiKey && playbackConfig.publicUrl && sid && subdlSearchLeft() && reserveSearch('subdl',playbackConfig.subdlApiKey)) {
            subdlSearches.count += 1;
            const sdSubs = await searchSubdl({
              apiKey: playbackConfig.subdlApiKey,
              imdbId: sid.imdbId,
              season: sid.season,
              episode: sid.episode,
              langs: playbackConfig.langPref,
              proxyBase: playbackConfig.publicUrl,
            });
            const now = Date.now();
            for (const s of sdSubs) {
              const m = s.url.match(/\/subdl\/([\w-]+(?:\/\d+\/\d+)?)\.srt$/);
              if (m) subdlVouched.set(m[1]!, now + VOUCH_TTL_MS);
            }
            capMap(subdlVouched, MAX_OS_ENTRIES);
            subs = [...sdSubs, ...subs];
          }

          // Movie enrichment for standalone installs; personal installs already use ProviderHub.
          if(!userConfig&&parsed.type==='movie'&&/^tt\d+$/.test(directId)&&playbackConfig.publicUrl){
            const extra=await Promise.all([
              playbackConfig.opensubtitlesApiKey&&reserveSearch('opensubtitles',playbackConfig.opensubtitlesApiKey)
                ? searchByImdb({apiKey:playbackConfig.opensubtitlesApiKey,imdbId:directId,langs:playbackConfig.langPref,proxyBase:playbackConfig.publicUrl}):[],
              playbackConfig.subdlApiKey&&reserveSearch('subdl',playbackConfig.subdlApiKey)
                ? searchSubdl({apiKey:playbackConfig.subdlApiKey,imdbId:directId,langs:playbackConfig.langPref,proxyBase:playbackConfig.publicUrl}):[],
            ]);
            for(const row of extra.flat()){
              const os=/\/os\/(\d+)\.srt$/.exec(row.url),sd=/\/subdl\/([\w-]+)\.srt$/.exec(row.url);
              if(os)vouchedFiles.set(os[1]!,Date.now()+VOUCH_TTL_MS);
              if(sd)subdlVouched.set(sd[1]!,Date.now()+VOUCH_TTL_MS);
            }
            capMap(vouchedFiles,MAX_OS_ENTRIES);capMap(subdlVouched,MAX_OS_ENTRIES);
            subs=[...extra.flat(),...subs];
          }

          let identity: RequestIdentity = {mediaId:directId,isStored,budgetScope:createHash('sha256').update(owner+'|'+directId).digest('hex'),...(noDetailsHints?{noDetails:noDetailsHints}:{})};
          if (sid) {
            // Both read the same cached Cinemeta series entry.
            const identityDeadline=Math.min(primaryDeadline-6000,Date.now()+2000);
            const [episodeTitle,absoluteEpisode,otherEpisodeTitles] = await Promise.all([beforeDeadline(episodeTitleFor(sid.imdbId, sid.season, sid.episode),identityDeadline,()=>undefined),beforeDeadline(absoluteEpisodeFor(sid.imdbId, sid.season, sid.episode),identityDeadline,()=>undefined),beforeDeadline(otherEpisodeTitlesFor(sid.imdbId, sid.season, sid.episode),identityDeadline,()=>[] as string[])]);
            const arc = arcKeywords(sid.imdbId, sid.season);
            const foreign = foreignArcKeywords(sid.imdbId, sid.season);
            identity = {
              ...identity,
              season: sid.season,
              episode: sid.episode,
              ...(episodeTitle !== undefined ? { episodeTitle } : {}),
              ...(absoluteEpisode !== undefined ? { absoluteEpisode } : {}),
              ...(site.alternate ? { alternate: site.alternate } : {}),
              ...(otherEpisodeTitles.length ? { otherEpisodeTitles } : {}),
              ...(arc.length > 0 ? { arcKeywords: arc } : {}),
              ...(foreign.length > 0 ? { foreignArcKeywords: foreign } : {}),
            };

            // If we can anchor the arc but nothing here names it, it is probably filed under a neighbouring season:
            // fetch the adjacent seasons' same episode so the anchor joins the pool.
            // Only anime is filed under conflicting seasons; live-action neighbours are just wrong episodes, and a
            // season-0 special has no neighbouring season.
            const anime = arc.length > 0 || isAnimeImdb(sid.imdbId) || /^(?:kitsu|mal|myanimelist|anilist|anidb):/i.test(parsed.id);
            if (anime) identity.anime = true;
            const canAnchor = episodeTitle !== undefined || arc.length > 0;
            const haveAnchor =
              hasTitleBearingSub(subs, episodeTitle) || hasArcBearingSub(subs, arc);
            if (anime && sid.season >= 1 && canAnchor && !haveAnchor) {
              const neighbourDeadline = Math.min(primaryDeadline - 4000, Date.now() + 4000);
              const neighbours = [sid.season - 1, sid.season + 1].filter((s) => s >= 1)
                .map((s) => withSeason(route.rest, sid!.imdbId, sid!.season, s, sid!.episode))
                .filter((path) => path !== route.rest);
              const extra = neighbourDeadline > Date.now() ? await Promise.all(
                neighbours.map((path) =>
                  beforeDeadline(
                    fetchForRequest(playbackConfig.upstreamBases, path, playbackConfig.searchDeadlineMs ?? 20000, null, playbackConfig.playbackDeadlineAt, neighbourDeadline),
                    neighbourDeadline + 250,
                    () => ({ subtitles: [] as typeof subs }),
                  ).catch(() => ({ subtitles: [] as typeof subs })),
                ),
              ) : [];
              const seen = new Set(subs.map((s) => s.url));
              for (const r of extra) {
                for (const s of r.subtitles) {
                  // A neighbour row joins only as the anchor it was fetched for; others are other episodes.
                  if (!seen.has(s.url) && (hasTitleBearingSub([s], episodeTitle) || hasArcBearingSub([s], arc))) {
                    seen.add(s.url);
                    subs.push(s);
                  }
                }
              }
            }
          }

          // Download the first files while the video reference is still being read.
          const prefetched=!cachedTiming&&hasVideoConnection(playbackConfig)&&!!(parsed.extras.videoHash||parsed.extras.filename)
            ?prefetchVerification(subs,parsed.extras,playbackConfig,{...identity,localSubtitles,readLocal}).catch(()=>undefined)
            :Promise.resolve(undefined);
          // Start with a four-second reference wait. After inspecting a usable
          // subtitle, the pipeline may briefly catch a just-finished reference.
          const timingDeadline=Math.max(Date.now(),Math.min(primaryDeadline-3500,requestStarted+4000));
          const timingWaitStarted=Date.now();
          const timingPreparation=await beforeDeadline(timingPreparationPromise,timingDeadline,()=>({extras:parsed.extras,reference:null,status:'timeout' as const}));
          const timingWaitMs=Date.now()-timingWaitStarted;
          parsed.extras=timingPreparation.extras;
          if(parsed.extras.videoHash)await playbackHints.observe(playbackKey,parsed.extras,0).catch(()=>undefined);
          let timingReference=videoTiming.peek(playbackConfig,parsed.extras,parsed.type,directId) ?? timingPreparation.reference;
          identity.readLocal=readLocal;
          identity.timingStatus=timingReference?'ready':timingPreparation.status;
          if(timingReference)identity.timingReference=timingReference;
          identity.refreshTimingReference=()=>{
            const latest=videoTiming.cached(playbackConfig,parsed.extras,parsed.type,directId);
            if(latest){
              parsed.extras=latest.extras;
              timingReference=latest.reference;
              identity.timingReference=latest.reference;
              identity.timingStatus='ready';
            }
            return timingReference??undefined;
          };
          identity.waitForTimingReference=async(deadline)=>{
            const prepared=await beforeDeadline(timingPreparationPromise,deadline,()=>null);
            if(prepared?.reference){
              parsed.extras=prepared.extras;
              timingReference=prepared.reference;
              identity.timingReference=prepared.reference;
              identity.timingStatus='ready';
            }
            return identity.refreshTimingReference?.();
          };
          let englishPreparation:Promise<Awaited<ReturnType<typeof externalTiming.prepare>>>;
          const prepareEnglish=(spend:boolean)=>externalTiming.prepare(owner,playbackConfig,parsed.extras,parsed.type,directId,timingReference??undefined,
            ()=>englishCandidatesPromise??searchLanguage('en'),async(row,timeoutMs=3000)=>{
              return fetchAndInspect(row.url,{...DEFAULT_FETCH_OPTIONS,readLocal,timeoutMs,languageHint:'en'});
            },{isStored,spend});
          // Audio-only test: no English reference subtitle stands in for the video.
          if(audioOnly())englishPreparation=Promise.resolve(null);
          else try{englishPreparation=prepareEnglish(false);}catch{englishPreparation=Promise.resolve(null);}
          const englishReference=audioOnly()?null:externalTiming.peek(owner,parsed.extras,parsed.type,directId,timingReference??undefined)??
            await beforeDeadline(englishPreparation.catch(()=>null),Math.min(Date.now()+5000,primaryDeadline-5500),()=>null);
          if(englishReference)identity.externalTimingReference=englishReference;

          if(playbackConfig.resultLocale!=='ar'||needsArabicTitle)identity.mediaTitle=(await metadataPromise)?.title;
          const preferExternalAI=hasVideoConnection(playbackConfig)&&!!(parsed.extras.videoHash||parsed.extras.filename);
          const aiPreparedPromise=preferExternalAI?Promise.resolve(null):aiSourcesPromise.then(async prepared=>{
            if(!prepared)return null;
            const sourceConfig={...playbackConfig,ai:undefined,preferSynced:false,langPref:[...new Set(prepared.sources.map(s=>s.lang))],dropOtherLangs:false,subtitlecat:false,maxResults:2,verifyLimit:4,verifyScanLimit:8,relabel:false};
            return {...prepared,sourceResults:await runPipeline(prepared.sources,parsed.extras,sourceConfig,{...identity,mediaTitle:prepared.metadata?.title})};
          }).catch(()=>null);
          const onPreparedSubtitle=(file:{url:string;body:string;filename:string})=>{
            const url=new URL(file.url);if(url.origin===new URL(playbackConfig.publicUrl).origin&&parseShiftPath(url.pathname)){
              repairedCache.set(url.pathname,file.body,60*60*1000);
              repairedNames.delete(url.pathname);repairedNames.set(url.pathname,{filename:file.filename,expires:Date.now()+3600000});while(repairedNames.size>500)repairedNames.delete(repairedNames.keys().next().value!);
            }
          };
          const onAutomaticSync=(repair:{url:string;agreement:number;bodyHash:string;body:string;offset:number;rate:number})=>{
            if(req.method!=='GET')return;
            // Timing read through the viewer's own stream addon could come from a forged file; it never publishes for others.
            if(timingReference&&timingReference.trusted!==true)return;
            if(!parsed.extras.videoHash||!(parsed.type==='movie'?/^tt\d+$/.test(directId):parsed.type==='series'&&/^tt\d+:\d+:\d+$/.test(directId)))return;
            try{
              const path=new URL(repair.url).pathname;
              automaticSync.prepare(path,{owner,...(playbackConfig.torboxApiKey?{account:playbackConfig.torboxApiKey}:{}),mediaId:directId,mediaType:parsed.type as 'movie'|'series',videoHash:parsed.extras.videoHash.toLowerCase(),release:parsed.extras.filename?.slice(0,300)||'Verified video',agreement:repair.agreement,corrected:true,offset:repair.offset,rate:repair.rate},repair.bodyHash);
              sharedBodies.set(path,repair.body);capMap(sharedBodies,500);     // the GET may be served from the cache
            }catch{console.warn(JSON.stringify({event:'automatic_sync_publish_failed'}));}
          };
          identity.originalLanguage=await beforeDeadline(originalLanguageTask,Math.min(primaryDeadline,Date.now()+300),()=>undefined)??undefined;
          const verificationStarted=Date.now();
          if(userRoute&&(parsed.type==='movie'||parsed.type==='series'))identity.pickedRows=selections.pickedRows(owner,directId,parsed.extras);
          const onSelection:RequestIdentity['onSelection']=file=>{
            // An unchecked row from a download-limited source always gets a pick link (checked, cleaned, with backups);
            // otherwise a pick link is only worth it when the video's timing can be checked.
            if(!userRoute||!(parsed.type==='movie'||parsed.type==='series'))return;
            if(!file.unchecked&&((!hasVideoConnection(playbackConfig)&&!englishReference)||(!parsed.extras.videoHash&&!parsed.extras.filename&&!parsed.extras.clickedFile&&!playbackConfig.playbackVideo)))return;
            if(timingReady(file.verification,playbackConfig.autoShift)&&file.verification?.lineRetime!==true)return;
            const fallback=parseShiftPath(new URL(file.url).pathname);if(!fallback)return;
            try{const path=selections.ticket({owner,mediaId:directId,type:parsed.type,extras:parsed.extras,...(playbackConfig.playbackVideo?{video:playbackConfig.playbackVideo}:{}),original:file.original,sourceUrl:file.sourceUrl,...(file.machineTranslated?{machineTranslated:true}:{}),...(file.shareable?{shareable:true}:{}),...(file.originalLanguage?{originalLanguage:file.originalLanguage}:{}),alternatives:file.alternatives,...(file.backupUrls?{backupUrls:file.backupUrls}:{}),...(file.limitedSites?{limitedSites:file.limitedSites}:{}),...(file.shareableBackups?{shareableBackups:file.shareableBackups}:{}),fallback:{offset:fallback.offset,rate:fallback.rate,flags:fallback.flags},filename:file.filename,language:file.language});return path?playbackConfig.publicUrl+path:undefined;}catch{return;}
          };
          // The learning language's best file, checked and synced to the same video beside the main list.
          const dualPromise=dualLanguage&&dualCandidatesPromise?dualCandidatesPromise.then(async candidates=>{
            const human=candidates.filter(s=>!s.machineTranslated);
            if(!human.length)return undefined;
            const checked=await runPipeline(human,parsed.extras,{...playbackConfig,ai:undefined,preferSynced:false,langPref:expandLangs([dualLanguage]),dropOtherLangs:true,subtitlecat:false,maxResults:1,verifyLimit:3,verifyScanLimit:6,relabel:false,resultRankTotal:1},{...identity,localSubtitles,readLocal});
            return checked.subtitles[0];
          }).catch(()=>undefined):Promise.resolve(undefined);
          const deferTiming=!!userRoute&&playbackConfig.autoShift&&(hasVideoConnection(playbackConfig)||!!englishReference)&&!!(parsed.extras.videoHash||parsed.extras.filename||parsed.extras.clickedFile||playbackConfig.playbackVideo);
          // The secondary language's own list (up to Maximum results), checked against the same video; never AI.
          const secondaryPromise=secondaryLanguage&&secondaryCandidatesPromise?secondaryCandidatesPromise.then(candidates=>{
            const rows=candidates.filter(s=>!hiddenAsAi(s,playbackConfig));
            if(!rows.length)return undefined;
            return runPipeline(rows,parsed.extras,{...playbackConfig,ai:undefined,dualLanguage:undefined,secondaryLanguage:undefined,preferSynced:false,langPref:expandLangs([secondaryLanguage]),dropOtherLangs:true,subtitlecat:false,verifyLimit:Math.min(playbackConfig.verifyLimit,8),verifyScanLimit:Math.min(playbackConfig.verifyScanLimit??48,16),resultRankTotal:playbackConfig.maxResults},{...identity,localSubtitles,readLocal,onPreparedSubtitle,onSelection,deferTiming});
          }).catch(()=>undefined):Promise.resolve(undefined);
          const result = await runPipeline(subs, parsed.extras, {...playbackConfig,resultRankTotal:playbackConfig.maxResults}, {...identity,localSubtitles,prefetched:await prefetched,onAutomaticSync,onPreparedSubtitle,onSelection,deferTiming,onDenserAudio:()=>{videoTiming.densifyAudio(playbackConfig,parsed.extras,parsed.type,directId);},onTrackCheck:()=>{videoTiming.checkTrack(playbackConfig,parsed.extras,parsed.type,directId);}})
            .catch(error=>{console.warn(JSON.stringify({event:'pipeline_failed',mediaId:directId,error:error instanceof Error?error.name:'error'}));return fallbackPipeline(subs,parsed.extras,playbackConfig,identity);});

          // Cache the complete list so ranked installs share the same search.
          // Select the requested rank after the cache lookup.
          const verificationElapsedMs=Date.now()-verificationStarted;
          let subtitles = result.subtitles;
          const readyUrls=new Set(result.readyUrls??[]);
          // Nothing fitted the video's own timing: only now may an English file cost a download, for the pick and the next open.
          if(timingReference&&!englishReference&&!readyUrls.size&&result.stats.verified>0&&!audioOnly())void englishPreparation.catch(()=>null).then(ref=>ref?null:prepareEnglish(true)).catch(()=>null);
          const timingTiers=new Map(Object.entries(result.timingTiers??{}));
          // AI choices share the configured total with regular and fallback results.
          const aiUrls=new Set<string>(),machineUrls=new Set(result.machineUrls??[]);
          const fileYear=await fileYearPromise,note=fileYear?yearNote(fileYear,playbackConfig.resultLocale??'en'):'';
          if(fileYear)console.log(JSON.stringify({event:'video_year_conflict',mediaId:directId,fileYear}));
          // A template the user wrote is shown as written: no year note added to it.
          const withNote=<T extends {id:string;label?:string}>(row:T):T=>!note||isCustomFormat(playbackConfig.resultFormat)||row.label?.includes(note)?row:{...row,label:(row.label??row.id)+' · '+note,...(row.id===row.label?{id:row.id+' · '+note}:{})};
          const finalizeRows=()=>orderSubtitleResults(subtitles,readyUrls,playbackConfig.resultLocale??'en',playbackConfig.preferSynced,{maxResults:playbackConfig.maxResults,aiUrls,machineUrls,timingTiers}).map(withNote);
          let wyzieAIShown=false;
          readyBody=JSON.stringify({subtitles:finalizeRows()});partialBodies.set(key,readyBody);
          // The built-in Wyzie AI fallback is offered only when no human subtitle
          // was found; the install's own AI rows do not count as human.
          const addWyzieRows=(rows:typeof subtitles)=>{
            const firstAI=subtitles.findIndex(row=>aiUrls.has(row.url));
            subtitles.splice(firstAI<0?subtitles.length:firstAI,0,...rows);
          };
          // A title made in the viewer's own subtitle language (an Arabic film for Arabic subtitles) gets no AI row at all:
          // there is nothing to translate. An unknown original language keeps the offer.
          const spokenInTarget=async()=>{const original=(await metadataPromise)?.originalLanguage;return !!original&&canonicalLanguage(original)===targetLanguage;};
          const appendWyzieAI=async()=>{
            // The install's own AI key (Gemini or OpenRouter) replaces Wyzie AI; the server's built-in key does not.
            if(!useSharedWyzieFallback||playbackConfig.hideProviderAi||!sourceAllowed('wyzie-ai')||(!!playbackConfig.ai&&!playbackConfig.ai.builtin)||req.method!=='GET'||!shouldOfferWyzieAI(finalizeRows().filter(row=>!aiUrls.has(row.url)).length))return;
            if(await spokenInTarget())return;
            try{
              const cachedAI=await wyzieFallback.cachedAI(owner,parsed.type,directId,playbackConfig.publicUrl);
              let cachedShown=false;
              if(cachedAI){
                const remembered=verifiedSubtitleTiming.get(cachedAI.body,parsed.extras,playbackConfig);
                const latestEnglish=audioOnly()?null:externalTiming.peek(owner,parsed.extras,parsed.type,directId,timingReference??undefined)??englishReference;
                const checked=await runPipeline([cachedAI.raw],parsed.extras,{...playbackConfig,playbackDeadlineAt:requestDeadline,resultRankStart:subtitles.length,resultRankTotal:subtitles.length+1},{...identity,
                  ...(latestEnglish?{externalTimingReference:latestEnglish}:{}),localSubtitles:new Map([[cachedAI.raw.url,cachedAI.body]]),
                  ...(remembered?{verifiedTimings:new Map([[cachedAI.raw.url,remembered]])}:{}),onPreparedSubtitle,
                  onSelection:file=>{verifiedSubtitleTiming.remember(cachedAI.body,parsed.extras,playbackConfig,file.verification,timingReference?.trusted===true);return onSelection(file);}});
                for(const url of checked.readyUrls??[])readyUrls.add(url);
                for(const [url,tier] of Object.entries(checked.timingTiers??{}))timingTiers.set(url,tier);
                for(const row of checked.subtitles)aiUrls.add(row.url);
                if(checked.subtitles.length){wyzieAIShown=true;addWyzieRows(checked.subtitles);cachedShown=true;readyBody=JSON.stringify({subtitles:finalizeRows()});partialBodies.set(key,readyBody);}
              }
              if(!cachedShown&&builtinWyzie.ai&&await wyzieFallback.canDownload(new URL(builtinWyzie.ai.url).pathname.split('/')[2]!.replace('.srt',''))){
                wyzieAIShown=true;
                aiUrls.add(builtinWyzie.ai.url);
                const label=buildWyzieAIResultLabel(false,playbackConfig.resultLocale??'en','timing unconfirmed',subtitles.length,subtitles.length+1,playbackConfig.resultFormat);
                addWyzieRows([{id:(subtitles.length+1)+'. '+label,label,lang:'ara',url:builtinWyzie.ai.url}]);
              }
              readyBody=JSON.stringify({subtitles:finalizeRows()});partialBodies.set(key,readyBody);
            }catch{direct.errors.push('Wyzie AI fallback unavailable; existing subtitles retained');}
          };
          // An uncertain Wyzie translation must not hide the user's own provider.
          // Offers remain lazy: only selecting one starts generation or spends quota.
          const uncertainWyzieAI=wyzieAIShown&&readyUrls.size===0&&(result.stats.timingReady??0)===0;
          const aiSlots = uncertainWyzieAI?2:playbackConfig.maxResults===1?(subtitles.length?0:1):2;
          // The server's built-in key only fills an empty list: never when any human subtitle was found.
          // The row stays once today's allowance is used: opening it says when to come back (or to add an AI key).
          const builtinBlocked=playbackConfig.ai?.builtin===true&&subtitles.length>0;
          if((!wyzieAIShown||uncertainWyzieAI) && playbackConfig.ai && !builtinBlocked && playbackConfig.publicUrl && aiSlots > 0 && !await spokenInTarget()) {
            try {
              const offerConfig={...playbackConfig,resultRankStart:subtitles.length,resultRankTotal:playbackConfig.maxResults};
              const metadata=await beforeDeadline(metadataPromise,primaryDeadline-500,()=>null);
              const media={id:directId,type:parsed.type,title:metadata?.title,originalLanguage:metadata?.originalLanguage};
              // Nothing to translate: the row is left out instead of failing once it is opened. It stays when the search did not
              // finish, and for a known video file (its own text may still be translated).
              const nothingToTranslate=preferExternalAI&&!parsed.extras.videoHash&&!playbackConfig.playbackVideo&&await (async()=>{
                const found=await beforeDeadline(aiSourcesPromise,Math.min(primaryDeadline-500,Date.now()+2500),()=>null);
                const usable=(rows:import('./types.js').RawSubtitle[])=>rows.some(s=>!s.machineTranslated&&!/community/i.test(s.source||s.upstream||''));
                if(!found||aiSearchCut||usable(found.sources))return false;
                // With a chosen source language only that one was searched; the translation itself takes any language.
                if(playbackConfig.ai?.sourceLanguage!=='auto'){const other=await beforeDeadline(searchLanguage(''),Math.min(primaryDeadline-500,Date.now()+2500),()=>null);if(!other||aiSearchCut||usable(other))return false;}
                return true;
              })();
              if(nothingToTranslate)console.log(JSON.stringify({event:'ai_offer_hidden',mediaId:directId,reason:'no_source'}));
              let aiRows=preferExternalAI&&!nothingToTranslate?ai.offerExternalPreferred(owner,offerConfig,parsed.extras,media):[];
              if(!aiRows.length&&!nothingToTranslate){
                const prepared=await beforeDeadline(aiPreparedPromise,primaryDeadline-500,()=>null);
                aiRows=ai.offer(owner,offerConfig,prepared?.sourceResults.subtitles??[],prepared?.sources??[],media,parsed.extras);
              }
              for(const row of aiRows.slice(0,aiSlots))aiUrls.add(row.url);
              subtitles=[...subtitles,...aiRows.slice(0,aiSlots)];
            } catch { direct.errors.push('AI source subtitles unavailable; retry shortly'); }
          }

          await appendWyzieAI();
          subtitles=finalizeRows();
          readyBody=JSON.stringify({subtitles:finalizeRows()});partialBodies.set(key,readyBody);
          if(dualLanguage){
            const learning=await beforeDeadline(dualPromise,primaryDeadline-300,()=>undefined);
            const main=subtitles.find(row=>!aiUrls.has(row.url)&&dualSourcePath(row.url,playbackConfig.publicUrl));
            if(learning&&main&&dualSourcePath(learning.url,playbackConfig.publicUrl)){
              const locale=playbackConfig.resultLocale??'en',name=(code:string)=>displayLanguage(code,locale);
              const label=`${languageFlag(dualLanguage)} ${name(dualLanguage)} ↑ · ${languageFlag(targetLanguage)} ${name(targetLanguage)} ↓ · ${locale==='ar'?'ترجمة مزدوجة':'Dual'}`;
              subtitles=[{...main,id:'dual:'+label,label,url:playbackConfig.publicUrl+buildDualPath(main.url,learning.url,dualLayoutFor(playbackConfig.dualLayout,playbackConfig.convertAss))},...subtitles];
              readyBody=JSON.stringify({subtitles});partialBodies.set(key,readyBody);
            }
            console.log(JSON.stringify({event:'dual_subtitles',mediaId:directId,language:dualLanguage,offered:subtitles[0]?.id.startsWith('dual:')===true,learningFound:!!learning,mainFound:!!main}));
          }
          let secondaryCount=0;
          if(secondaryLanguage){
            const second=await beforeDeadline(secondaryPromise,primaryDeadline-300,()=>undefined);
            if(second?.subtitles.length){
              const secondReady=new Set(second.readyUrls??[]),secondTiers=new Map(Object.entries(second.timingTiers??{}));
              const rows=orderSubtitleResults(second.subtitles.filter(row=>!subtitles.some(main=>main.url===row.url)),secondReady,playbackConfig.resultLocale??'en',false,{maxResults:playbackConfig.maxResults,aiUrls:new Set(),machineUrls:new Set(second.machineUrls??[]),timingTiers:secondTiers}).map(withNote);
              for(const url of secondReady)readyUrls.add(url);
              for(const url of second.machineUrls??[])machineUrls.add(url);
              Object.assign(result.rowSources??={},second.rowSources??{});
              secondaryCount=rows.length;
              subtitles=[...subtitles,...rows];
              readyBody=JSON.stringify({subtitles});partialBodies.set(key,readyBody);
            }
            console.log(JSON.stringify({event:'secondary_language',mediaId:directId,language:secondaryLanguage,found:second?.subtitles.length??0,returned:secondaryCount}));
          }
          let supportCode:string|undefined;
          try{
            const failures=result.stats.verificationFailures??[];
            const classified=failures.map(f=>subtitleFailure({status:f.providerStatus??f.status,code:f.code,name:f.error}));
            const report=diagnostics.record(owner,{event:'playback',mediaId:directId,timingStatus:timingReference?'ready':timingPreparation.status,referenceSource:timingReference?'embedded':englishReference?.source??'none',inspected:result.stats.inspected,timingVerified:subtitles.filter(s=>readyUrls.has(s.url)).length,downloadFailures:failures.length,quotaFailures:classified.filter(f=>f.reason==='download_quota').length,rateLimitFailures:classified.filter(f=>f.reason==='rate_limited').length,returned:subtitles.length,verified:result.stats.verified,elapsedMs:Date.now()-started,searchMs:searchElapsedMs,verificationMs:verificationElapsedMs,timingWaitMs,timingCached:!!cachedTiming,hasVideoDetails:!!(parsed.extras.filename||parsed.extras.videoHash),hasVideoHash:!!parsed.extras.videoHash},String(req.headers['user-agent']??''),supportDetails(owner,req,{sources:(direct.providers??[]).map(p=>({name:p.name,status:p.status,...(p.rows!==undefined?{rows:p.rows}:{}),...(p.latencyMs!==undefined?{ms:p.latencyMs}:{}),...(p.problem?{problem:p.problem}:{})})),providerErrors:[...direct.errors,...merged.failed.map(f=>String(f.error))],
              results:subtitles.slice(0,20).map((row,i)=>{const src=result.rowSources?.[row.url];return {rank:i+1,source:row.id.startsWith('dual:')?'dual (two subtitles)':src?.source??(aiUrls.has(row.url)?'AI translation':'other'),language:row.lang,...(row.label?{label:noLinks(row.label)}:{}),
                ...(src?.timing?{timing:src.timing}:{}),...(src?.offset!==undefined?{offset:src.offset}:{}),...(src?.agreement!==undefined?{agreement:src.agreement}:{}),ready:readyUrls.has(row.url),...(aiUrls.has(row.url)||machineUrls.has(row.url)?{ai:true}:{})};}),
              checks:failures.slice(0,30).map((f,i)=>({source:f.source,status:f.status,...(f.providerStatus?{providerStatus:f.providerStatus}:{}),...(f.code?{code:f.code}:{}),reason:classified[i]?.reason,...(f.error?{error:noLinks(String(f.error))}:{})})),
              checkedBySource:result.stats.inspectedBySource,
              addons:{ok:merged.ok.map(b=>{try{return new URL(b).hostname;}catch{return 'addon';}}),failed:merged.failed.map(f=>{let host='addon';try{host=new URL(f.base).hostname;}catch{}return {host,error:noLinks(String(f.error))};})},
              timing:{reference:timingReference?'embedded':englishReference?.source??'none',...(englishReference?.source?{englishReference:String(englishReference.source)}:{}),cached:!!cachedTiming,videoDetails:[parsed.extras.filename?'filename':'',parsed.extras.videoHash?'hash':'',parsed.extras.videoSize?'size':''].filter(Boolean)}}));
            supportCode=report?.supportCode;
            telemetry.record({kind:'subtitle_result',mediaId:directId,type:parsed.type,returned:subtitles.length,verified:result.stats.verified,elapsedMs:Date.now()-started,timingStatus:timingReference?'ready':timingPreparation.status,supportCode,searchMs:searchElapsedMs,verificationMs:verificationElapsedMs,timingWaitMs,hasVideoDetails:!!(parsed.extras.filename||parsed.extras.videoHash),hasVideoHash:!!parsed.extras.videoHash},owner);
          }catch{}
          const body = JSON.stringify({ subtitles, ...(supportCode?{supportCode}:{}), ...(direct.errors.length ? { providerErrors: direct.errors } : {}) });

          console.log(
            JSON.stringify({
              path: '/subtitles/'+parsed.type+'/'+parsed.id,
              resolvedPath: merged.resolvedPath,
              rank: route.rank,
              urlConfig: route.config !== null,
              hasFilename: Boolean(parsed.extras.filename),
              hasVideoSize: Boolean(parsed.extras.videoSize),
              upstreamsOk: merged.ok.length,
              upstreamsFailed: merged.failed.map(f=>({host:new URL(f.base).hostname,error:f.error})),
              providerErrors: direct.errors,
              received: result.stats.received,
              returned: subtitles.length,
              verified: result.stats.verified,
              inspected:result.stats.inspected,
              inspectedBySource:result.stats.inspectedBySource,
              searchElapsedMs,verificationElapsedMs,timingWaitMs,
              timingCached:!!cachedTiming,
              verificationFailures:result.stats.verificationFailures,
              hasVideoHash:Boolean(parsed.extras.videoHash),
              englishTimingSource:englishReference?.source??null,
              inferredVideoHash:!originalHash&&!!parsed.extras.videoHash,
              timingStatus:timingReference?'ready':timingPreparation.status,
              elapsedMs: Date.now()-started,
              targetGroup: result.stats.target.group ?? null,
            }),
          );

          // Retry transient/empty results promptly instead of preserving them for
          // the normal one-hour successful-response lifetime.
          const incomplete = playbackConfig.verify && result.stats.verified < Math.min(playbackConfig.verifyLimit, result.subtitles.length);
          const degraded = externalTiming.isPending(owner,parsed.extras,parsed.type,directId) || (direct.errors.length > 0 && !direct.stableErrors) || merged.failed.length > 0 || incomplete || (!!(playbackConfig.torboxApiKey||playbackConfig.streamAddons?.length)&&playbackConfig.verify&&playbackConfig.autoShift&&!!(parsed.extras.videoHash||parsed.extras.filename||parsed.extras.clickedFile)&&!timingReference);
          const loading=direct.errors.some(e=>e.includes('still loading'))||merged.failed.some(f=>f.error.includes('still loading'))||(!timingReference&&timingPreparation.status==='timeout');
          const timingRetryMs=timingReference?undefined:videoTiming.retryDelayMs(playbackConfig,parsed.extras,parsed.type,directId);
          // A list upgraded by late details must never be cached under a bare
          // title key and reused for another release of the same movie.
          const identityTtl=requestHadVideoDetails?Infinity:(parsed.extras.filename||parsed.extras.videoHash?0:3000);
          const ttlMs = Math.min(playbackConfig.cacheTtl * 1000,identityTtl, loading ? 3000 : subtitles.length === 0 ? 15000 : degraded ? 30000 : Infinity,timingRetryMs??Infinity,direct.nextRetryAt?Math.max(0,direct.nextRetryAt-Date.now()):Infinity);
          // Foreground completion already used this reference; avoid rebuilding
          // the identical list solely because its reference is now cached.
          if(englishReference)cache.set(key.replace(/\|english-[^|]*$/,'|english-'+englishReference.source),body,ttlMs);
          return { body, ttlMs };
        } finally { active--;partialBodies.delete(key);const left=(activeByOwner.get(owner)??1)-1;if(left>0)activeByOwner.set(owner,left);else activeByOwner.delete(owner); }
      }),requestDeadline,()=>{try{const elapsedMs=Date.now()-requestStarted;const report=diagnostics.record(owner,{event:'deadline',mediaId:parsed.id,timingStatus:'timeout',elapsedMs},String(req.headers['user-agent']??''),supportDetails(owner,req));telemetry.record({kind:'playback_deadline',mediaId:parsed.id,timingStatus:'timeout',elapsedMs,supportCode:report?.supportCode},owner);}catch{}console.warn(JSON.stringify({event:'playback_deadline'}));return readyBody??partialBodies.get(key)??JSON.stringify({subtitles:[],providerErrors:['Playback deadline reached; retry shortly']});});
      const payload = JSON.parse(cachedBody);
      if(userRoute&&Array.isArray(payload.subtitles))try{noDetails.listed(owner,parsed.id,payload.subtitles);}catch{}
      if (route.rank === null) return send(res, 200, cachedBody);
      payload.subtitles = payload.subtitles.slice(route.rank - 1, route.rank);
      return send(res, 200, JSON.stringify(payload));
    } catch (err) {
      if (err instanceof ServerBusy) {
        res.setHeader('Retry-After', '3');
        return send(res,429,JSON.stringify({err:'Server busy, retry shortly'}));
      }
      console.error('subtitle request failed');
      try{telemetry.record({kind:'subtitle_failure',mediaId:parsed.id,type:parsed.type,code:'request_failed'},owner);}catch{}
      return send(res, 200, JSON.stringify({ subtitles: [] }));
    }
    } catch {
      if(res.headersSent){res.end();return;}
      return send(res,400,JSON.stringify({err:'Invalid request'}));
    }
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  // A missed rejection is logged, not fatal. An uncaught exception leaves state
  // unknown, so the process exits and Docker restarts it.
  process.on('unhandledRejection',reason=>console.error(JSON.stringify({event:'unhandled_rejection',error:reason instanceof Error?reason.name:typeof reason})));
  process.on('uncaughtException',error=>{console.error(JSON.stringify({event:'uncaught_exception',error:error.name,message:error.message.slice(0,200)}));process.exit(1);});
  const config = loadConfig();
  tagConsoleLogs();
  if(process.env.LOG_DIR?.trim())keepLogFiles(process.env.LOG_DIR.trim(),Number(process.env.LOG_KEEP_DAYS)||14);
  const app=createApp(config);
  const server=createServer((req,res)=>withLogContext(()=>app(req,res)));
  // A deploy stops the container with SIGTERM: take no new requests, let running ones finish (up to 8 s, inside Docker's
  // 10 s), close the databases, exit. AI jobs keep their checkpoints and resume on the next start.
  let stopping=false;
  for(const signal of ['SIGTERM','SIGINT'] as const)process.on(signal,()=>{
    if(stopping)return;stopping=true;
    console.log(JSON.stringify({event:'shutdown',signal}));
    const exit=()=>{closeStorageIndexes();adMemory().save();process.exit(0);};
    server.close(exit);server.closeIdleConnections();
    setTimeout(exit,8000).unref();
  });
  server.headersTimeout=15000;
  server.requestTimeout=30000;
  server.keepAliveTimeout=5000;
  server.maxConnections=512;
  watchBlocking();
  server.listen(config.port, config.host, () => {
    console.log(`SubSyncer listening on ${config.host}:${config.port}`);
    const ignored=lockedSelfHostSettings();
    if(selfHostLocked())console.log(JSON.stringify({event:'self_host_locked',...(ignored.length?{ignored}:{})}));
    if(ignored.length)console.warn(`SELF_HOST_FEATURES=false: ignoring ${ignored.join(', ')}`);
  });
}

