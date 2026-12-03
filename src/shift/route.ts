import {readBoundedBody} from '../bounded-body.js';
import {formatArabic} from './arabic.js';
import { remoteFetch } from '../public-fetch.js';
import {createHmac,randomBytes,timingSafeEqual} from 'node:crypto';
import {join} from 'node:path';
import {privateKey} from '../private-records.js';
/** `/shift/<offset>/<rate>/<base64url-source>.srt`: serves the original with corrected timestamps, statelessly. */
import { applyShift, removeExpiredCues, type Shift } from './rewrite.js';
import { stripAds } from './ads.js';
import { isFetchableUrl } from '../net.js';

// Re-exported so existing callers and tests keep a single import site.
export { isFetchableUrl };
import { decodeSubtitle } from './encoding.js';
import { cleanupCues } from './cleanup.js';
import { fixOverlaps } from './overlap.js';
import {normalizeSubtitle} from './formats.js';
import { isAssContent, repairAssHeader } from './timestamps.js';

export interface ShiftRequest extends Shift {
  url: string;
  /** Cleanups to apply, as a compact flag string: h=HI, u=uppercase, o=OCR. */
  flags?: string;
}

function encodeNumber(n: number, precision = 3): string {
  // Path-safe fixed point: "-2.500" becomes "n2_500".
  const sign = n < 0 ? 'n' : 'p';
  return `${sign}${Math.abs(n).toFixed(precision).replace('.', '_')}`;
}

function decodeNumber(s: string): number | null {
  const m = /^([np])(\d+)_(\d{1,6})$/.exec(s);
  if (!m) return null;
  const value = Number(`${m[2]}.${m[3]}`);
  if (!Number.isFinite(value)) return null;
  return m[1] === 'n' ? -value : value;
}

/** HMAC-signed shift paths (no open fetch proxy). Key persists beside CONFIG_DIR; SHIFT_SIGNING_KEY overrides. */
let signing:{source:string;key:Buffer}|undefined;
function shiftKey():Buffer {
  const fixed=process.env.SHIFT_SIGNING_KEY?.trim(),source=fixed?'env:'+fixed:process.env.CONFIG_DIR?'dir:'+join(process.env.CONFIG_DIR,'..','shift-signing'):'memory';
  if(signing?.source===source)return signing.key;
  let key:Buffer;
  if(fixed){if(!/^[a-f0-9]{64}$/i.test(fixed))throw Error('SHIFT_SIGNING_KEY must be 64 hexadecimal characters');key=Buffer.from(fixed,'hex');}
  else key=source==='memory'?(signing?.source==='memory'?signing.key:randomBytes(32)):privateKey(source.slice(4));
  signing={source,key};return key;
}
/** The same persisted key signs other server-issued subtitle paths (each with its own domain prefix). */
export const signingKey=()=>shiftKey();
const signShift=(body:string)=>createHmac('sha256',shiftKey()).update('shift:'+body).digest().subarray(0,16).toString('base64url');

export function buildShiftPath(req: ShiftRequest): string {
  const encoded = Buffer.from(req.url, 'utf8').toString('base64url');
  const flags = req.flags && req.flags.length > 0 ? req.flags : '0';
  const body=`${encodeNumber(req.offset)}/${encodeNumber(req.rate, req.rate === 1 ? 3 : 6)}/${flags}/${encoded}`;
  return `/shift/${body}.${signShift(body)}.srt`;
}

/** Parse a server-issued shift path; unsigned or tampered paths return null. */
export function parseShiftPath(pathname: string): ShiftRequest | null {
  const m = /^\/shift\/([^/]+)\/([^/]+)\/([a-z0]{1,12})\/([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]{22})\.srt$/.exec(pathname);
  if (!m) return null;
  const expected=Buffer.from(signShift(`${m[1]}/${m[2]}/${m[3]}/${m[4]}`)),actual=Buffer.from(m[5]!);
  if(expected.length!==actual.length||!timingSafeEqual(expected,actual))return null;
  const offset = decodeNumber(m[1]!);
  const rate = decodeNumber(m[2]!);
  if (offset === null || rate === null || rate <= 0) return null;

  let url: string;
  try {
    url = Buffer.from(m[4]!, 'base64url').toString('utf8');
  } catch {
    return null;
  }
  if (!isFetchableUrl(url)) return null;
  return { offset, rate, url, flags: m[3]! };
}


/** Redirect hops to follow before giving up. */
const MAX_REDIRECTS = 4;

/** onSource gets the downloaded subtitle before it's rewritten (the server keeps an unformatted copy for the shared library). */
export async function fetchShifted(req: ShiftRequest, timeoutMs = 8000, onSource?: (text: string) => void): Promise<string | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    let url = req.url;

    // Follow redirects manually and re-validate each hop, or a public host could redirect to a private address.
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      if (!isFetchableUrl(url)) return null;

      const res = await remoteFetch(url, {
        signal: controller.signal,
        redirect: 'manual',
        headers: { 'User-Agent': 'Mozilla/5.0 (compatible; SubSyncer)' },
      });

      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get('location');
        if (!location) return null;
        url = new URL(location, url).toString();
        continue;
      }

      if (!res.ok) return null;
      // res.text() would assume UTF-8 and mangle legacy encodings, so the
      // bytes are decoded explicitly. What we serve is always UTF-8.
      const buf = await readBoundedBody(res,2_000_000);
      const { text } = decodeSubtitle(buf, req.flags?.includes('a') ? 'ar' : undefined);
      onSource?.(text);
      return rewriteSubtitle(text,req);
    }
    return null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** The shared sync library keeps text before the Arabic display formatting (r/d/n flags): each viewer's own formatting
 *  is applied once when it's served, and formatting an already formatted file again moves quotes and brackets. */
export const SHARED_FORMAT_FLAGS=/[rdnl]/g;
export function sharedSyncBody(text:string,req:ShiftRequest,formatted?:string):string {
  const flags=req.flags??'';
  return formatted!==undefined&&!flags.match(SHARED_FORMAT_FLAGS)?formatted:rewriteSubtitle(text,{...req,flags:flags.replace(SHARED_FORMAT_FLAGS,'')});
}
/** Apply the identical cleanup and affine correction to an already loaded subtitle. */
/** `keepSpeakerLabels`: for an AI source, `NAME:` labels stay as gender hints (the model does not copy them). */
export function rewriteSubtitle(text:string,req:ShiftRequest,opts:{keepSpeakerLabels?:boolean}={}):string {
  // Banners are removed before shifting: they sit outside the real
  // timeline, so dropping them first keeps the cue numbering clean.
  const flags = req.flags ?? '0';
  // A styled (ASS/SSA) file stays styled unless the install converts it (`s`): only its timing is shifted (and Arabic
  // formatted); credit and SDH cleanup work on SRT, so they apply to converted files.
  const styled = isAssContent(text) && !flags.includes('s');
  if (styled) return removeExpiredCues(applyShift(formatArabic(repairAssHeader(text.replace(/\r\n/g, '\n')),{punctuation:false,diacritics:flags.includes('d'),numerals:flags.includes('n'),latinDigits:flags.includes('l')}), { offset: req.offset, rate: req.rate }));
  let cleaned = stripAds(normalizeSubtitle(text),{removeCredits:!flags.includes('k')}).content;
  cleaned = cleanupCues(cleaned, {
    removeHearingImpaired: flags.includes('h'),
    fixUppercase: flags.includes('u'),
    fixOcr: flags.includes('o'),
    keepSpeakerLabels: opts.keepSpeakerLabels === true,
  }).content;
  // Overlaps are merged last: the cleanups above can delete a cue
  // entirely, which may remove the collision without any merging.
  if (flags.includes('v')) cleaned = fixOverlaps(cleaned).content;
  // `r` (move punctuation for Stremio) is ignored: older links still carry it, Arabic is served as written.
  cleaned=formatArabic(cleaned,{punctuation:false,diacritics:flags.includes('d'),numerals:flags.includes('n'),latinDigits:flags.includes('l')});
  return removeExpiredCues(applyShift(cleaned, { offset: req.offset, rate: req.rate }));
}
