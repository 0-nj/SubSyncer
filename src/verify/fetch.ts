import {readBoundedBody,BodyLimitError} from '../bounded-body.js';
import { remoteFetch } from '../public-fetch.js';
import { breathe } from '../breathe.js';
/** Candidate download and inspection. Many links are dead; host-specific refusals (e.g. 403 from AWS) count as unverified, not dropped. */
import type { Verification } from '../types.js';
import { align, parseTimeline, sameTimingFit, type AlignOptions, type Timeline } from './cues.js';
import { matchCueGroups, parseCueIntervals, type CueInterval } from './groups.js';
import { stripAds } from '../shift/ads.js';
import { decodeSubtitle } from '../shift/encoding.js';
import { cleanupCues } from '../shift/cleanup.js';
import { countOverlaps, parseCues, MAX_OVERLAP_CUES } from '../shift/overlap.js';
import { parseTimingHeader } from '../shift/timestamps.js';
import { createHash } from 'node:crypto';
import {cachedVideoAlignment} from '../video-sync/cache.js';
import {rememberWrongLanguage,wrongScript} from './script-check.js';

/** Statuses that indicate the server refused us specifically, not a dead link. */
const IP_BLOCK_STATUSES = new Set([401, 403, 429]);

export interface FetchOptions {
  /** Server-owned files are read directly instead of re-entering public HTTP rate limits. */
  readLocal?:(url:string,timeoutMs:number)=>Promise<string|undefined>;
  languageHint?: string;
  timeoutMs: number;
  maxBytes: number;
  userAgent: string;
}

export const DEFAULT_FETCH_OPTIONS: FetchOptions = {
  /** Median fetch 414 ms, p90 897 ms; slower files are marked unverified rather than blocking playback. */
  timeoutMs: 2500,
  maxBytes: 2_000_000,
  userAgent: 'Mozilla/5.0 (compatible; SubSyncer)',
};

export interface Fetched {
  verification: Verification;
  timeline: Timeline;
  cues?: CueInterval[];
  /** True when the failure looks like datacenter blocking rather than a dead link. */
  blocked: boolean;
  content?: string;
}

export async function fetchAndInspect(
  url: string,
  options: FetchOptions = DEFAULT_FETCH_OPTIONS,
): Promise<Fetched> {
  const controller = new AbortController();
  // A missing timeout must not make setTimeout fire immediately and abort every request.
  const timeoutMs =
    Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
      ? options.timeoutMs
      : DEFAULT_FETCH_OPTIONS.timeoutMs;
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const local=await options.readLocal?.(url,timeoutMs);
    if(local!==undefined){if(Buffer.byteLength(local)>options.maxBytes)return {verification:{ok:false,status:null,error:'BodyLimitError'},timeline:[],blocked:false};await breathe('file_check');return inspectContent(Buffer.from(local),options);}
    const res = await remoteFetch(url, {
      signal: controller.signal,
      redirect: 'follow',
      headers: { 'User-Agent': options.userAgent },
    });

    if (!res.ok) {
      let detail:{status?:number;code?:string;retryAt?:number}={};
      try{if((res.headers.get('content-type')??'').includes('json'))detail=await res.clone().json() as typeof detail;}catch{}
      const local=new URL(url).origin===process.env.PUBLIC_URL && /^\/file\/[A-Za-z0-9_-]{32}\.srt$/.test(new URL(url).pathname);
      return {
        verification: { ok: false, status: res.status, error: `HTTP ${res.status}`,providerStatus:detail.status,failureCode:detail.code,retryAt:detail.retryAt },
        timeline: [],
        blocked: !local && IP_BLOCK_STATUSES.has(res.status),
      };
    }

    const buf = await readBoundedBody(res,options.maxBytes);
    await breathe('file_check');
    const inspected = inspectContent(Buffer.from(buf), options, res.status);
    if (inspected.verification.failureCode === 'wrong_language' && options.languageHint) rememberWrongLanguage(url, options.languageHint);
    return inspected;
  } catch (err) {
    const error = err instanceof Error ? err.name : 'error';
    const provider=err as {status?:number;code?:string;retryAt?:number};
    if(Number.isInteger(provider?.status))return {verification:{ok:false,status:provider.status!,error,failureCode:provider.code,retryAt:provider.retryAt},timeline:[],blocked:IP_BLOCK_STATUSES.has(provider.status!)};
    return {
      verification: { ok: false, status: null, error },
      timeline: [],
      // A timeout is ambiguous; treat it as blocked so we do not delete a
      // candidate that the TV might fetch perfectly well.
      blocked: !(err instanceof BodyLimitError),
    };
  } finally {
    clearTimeout(timer);
  }
}

/** Inspect trusted cached bytes with the same checks used for downloaded subtitles. */
export function inspectContent(buf: Buffer, options: FetchOptions = DEFAULT_FETCH_OPTIONS, status = 200): Fetched {
  if (buf.byteLength > options.maxBytes) {
    return {
      verification: { ok: false, status: status, error: 'oversized', bytes: buf.byteLength },
      timeline: [],
      blocked: false,
    };
  }

  // Decode properly (~14% of files use legacy encodings) before searching cue text for ads.
  const decoded = decodeSubtitle(Buffer.from(buf), options.languageHint);
  const text = decoded.text;
  const timeline = parseTimeline(text);
  const starts = new Set(timeline.map(t => Math.round(t * 1000)));
  const ads = timeline.length ? stripAds(text) : undefined;
  // Text cleanups and overlap counts are diagnostics; files far beyond any real
  // subtitle skip them instead of spending the request on rewrites.
  const measurable = timeline.length <= MAX_OVERLAP_CUES;

  if (timeline.length === 0) {
    return {
      verification: {
        ok: false,
        status: status,
        error: 'no cues',
        bytes: buf.byteLength,
        cueCount: 0,
      },
      timeline: [],
      blocked: false,
    };
  }

  // Labelled one language, written in another alphabet (an Amharic file sent as Arabic): unusable for that language.
  if (wrongScript(text, options.languageHint)) {
    return {
      verification: { ok: false, status: status, error: 'wrong language', failureCode: 'wrong_language', bytes: buf.byteLength, cueCount: timeline.length },
      timeline: [],
      blocked: false,
    };
  }

  return {
    verification: {
      ok: true,
      status: status,
      bytes: buf.byteLength,
      cueCount: timeline.length,
      contentHash:hashCleanContent(ads!.content),
      textHash:hashCleanText(ads!.content),
      firstCue: timeline[0],
      lastCue: timeline[timeline.length - 1],
      // Parsed timelines are sorted; keep the file-order signal that a release
      // jumps backwards (an incompatible cut), which step drift never does.
      backwardCues: (() => { let n = 0, previous: number | undefined; for (const line of text.split('\n')) { if (!line.includes('-->')) continue; const start = parseTimingHeader(line)?.start; if (start === undefined) continue; if (previous !== undefined && start < previous - 0.5) n++; previous = start; } return n; })(),
      // Counted here because we already hold the content; re-downloading
      // later just to look for banners would double every request.
      adCues: ads!.removed,
      encoding: decoded.encoding,
      encodingRepaired: decoded.repaired,
      ...(function () {
        if (!measurable) return { hiCues: 0, allCaps: false, ocrCues: 0, overlapCues: 0 };
        // Measured here for the same reason as the ad count: the content is
        // already in hand, so a second download would be pure waste.
        const c = cleanupCues(text, {
          removeHearingImpaired: true,
          fixUppercase: true,
          fixOcr: true,
        });
        return {
          hiCues: c.hiCuesChanged,
          allCaps: c.uppercaseFixed,
          ocrCues: c.ocrFixed,
          overlapCues: (() => { const cues = parseCues(text); return cues && cues.length >= 2 ? countOverlaps(cues) : 0; })(),
        };
      })(),
    },
    timeline,
    cues: parseCueIntervals(text).filter(c => starts.has(Math.round(c.start * 1000))),
    blocked: false,
    content:text,
  };
}

/** Identity of a subtitle's text after ad lines are removed: the same upload from two sites hashes alike. */
function hashCleanContent(content:string):string{return createHash('sha256').update(content.replace(/\r\n/g,'\n').trim()).digest('hex');}
/** Identity of the words alone (no numbers, times or tags): one translation re-timed for another release hashes alike. */
function hashCleanText(content:string):string{
  const words=content.replace(/\r\n/g,'\n').split('\n').filter(line=>!/-->/.test(line)&&!/^\s*\d+\s*$/.test(line)&&!/^\s*(?:WEBVTT|\[|Style:|Format:|Dialogue:\s*\d+,[^,]*,[^,]*,)/i.test(line))
    .map(line=>line.replace(/<[^>]*>|\{[^}]*\}/g,'').replace(/[\s\u200e\u200f\u202a-\u202e]+/g,' ').trim()).filter(Boolean).join('\n');
  return createHash('sha256').update(words).digest('hex');
}
/** The list-time `textHash` of a decoded subtitle body, for files read outside fetchAndInspect (a pick). */
export function subtitleTextHash(text:string):string{return hashCleanText(stripAds(text).content);}

/** Attach alignment figures to a verification, given a reference timeline. */
export function withAlignment(
  verification: Verification,
  timeline: Timeline,
  reference: Timeline,
  options?: AlignOptions,
  sharedVideo = false,
  cues: CueInterval[] = [],
  referenceCues: CueInterval[] = [],
): Verification {
  if (!verification.ok || reference.length === 0) return verification;
  let a = { ...(sharedVideo ? cachedVideoAlignment(timeline, reference, options) : align(timeline, reference, options)) };
  let groups = matchCueGroups(cues, referenceCues, a, sharedVideo);
  if (groups) {
    // Only near-complete, low-cost interval matches may pick between equal onset offsets; never override a different-cut result.
    const tested = [a, ...(a.alternatives ?? [])].map((h, index) => ({
      // The first is the alignment just matched.
      hypothesis: h, groups: index === 0 ? groups : matchCueGroups(cues, referenceCues, { ...a, ...h }, sharedVideo),
    }));
    const strong = tested.filter(t => t.groups?.consistent && t.groups.coverage >= 0.98 && t.groups.averageCost <= 0.15);
    const winner = strong.sort((x, y) => y.groups!.coverage - x.groups!.coverage || x.groups!.averageCost - y.groups!.averageCost)[0];
    if (winner) {
      a = { ...a, ...winner.hypothesis, differentCut: false };
      groups = winner.groups;
      const samples = [timeline[0]!, (timeline[0]! + timeline[timeline.length - 1]!) / 2, timeline[timeline.length - 1]!];
      a.runnerUp = Math.max(0, ...tested.filter(t => t.groups?.consistent && !sameTimingFit(a, t.hypothesis, samples) &&
        samples.some(time => Math.abs(time * (t.hypothesis.rate - a.rate) + t.hypothesis.offset - a.offset) > 0.75))
        .map(t => t.hypothesis.agreement));
      a.maxMovement = Math.max(...samples.map(t => Math.abs(t * (a.rate - 1) + a.offset)));
    }
  }
  return { ...verification, offset: a.offset, rate: a.rate, agreement: a.agreement, runnerUp: a.runnerUp,
    differentCut: a.differentCut, maxMovement: a.maxMovement,
    groupConsistent: groups?.consistent, groupCoverage: groups?.coverage };
}
