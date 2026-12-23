import type {RawSubtitle} from './types.js';

/** The provider a download is charged to; Wyzie sources share one account. */
export function chargedSource(raw:RawSubtitle):string{
  let host='unknown';try{host=new URL(raw.url).hostname;}catch{}
  const source=String(raw.upstream??raw.source??host);
  return /^wyzie(?:-|$)/i.test(source)?'wyzie':source;
}
/** Downloads that spend a provider quota or the owner's Wyzie credits. */
export function spendsQuota(raw:RawSubtitle):boolean{return !!raw.downloadLimited||chargedSource(raw)==='wyzie';}

/** Whether a failed download says something about that one file (missing, wrong language, no usable text), so another file
 *  of the same site is worth a download. A timeout, a used-up quota, a refused key or a server error is about the site:
 *  its next file would fail the same way, and may still be charged. */
export function fileAtFault(failure:{status?:number|null;providerStatus?:number;failureCode?:string;code?:string}):boolean{
  const code=failure.failureCode??failure.code,status=failure.providerStatus??failure.status;
  if(['invalid_subtitle','wrong_language','download_failed'].includes(code??''))return true;
  return typeof status==='number'&&(status===404||status===410||(status>=200&&status<300));
}
