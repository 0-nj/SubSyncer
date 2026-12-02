/** Fixed diagnostic vocabulary: never export upstream error text or URLs. */
export const subtitleFailureReasons=['download_quota','rate_limited','authentication','timeout','invalid_subtitle','download_failed'] as const;
export type SubtitleFailureReason=typeof subtitleFailureReasons[number];
export function subtitleFailure(error:unknown):{reason:SubtitleFailureReason;providerStatus?:number} {
 const e=error as {status?:number;code?:string;name?:string}|undefined;
 const status=Number.isInteger(e?.status)&&e!.status!>=400&&e!.status!<=599?e!.status:undefined;
 const reason:SubtitleFailureReason=['download_quota','local_daily_limit','local_search_limit'].includes(e?.code??'')?'download_quota':
  status===429?'rate_limited':status===401||status===403?'authentication':
  ['AbortError','TimeoutError'].includes(e?.name??'')?'timeout':e?.code==='invalid_subtitle'?'invalid_subtitle':'download_failed';
 return {reason,...(status?{providerStatus:status}:{})};
}
export function subtitleFailureMessage(reason:SubtitleFailureReason):string {
 const messages:Record<SubtitleFailureReason,string>={
  download_quota:'Subtitle provider quota reached. Try another provider or wait for the quota to reset.',
  rate_limited:'Subtitle provider is rate limited. Try another provider or retry later.',
  authentication:'Subtitle provider refused access. Check your provider credentials or try another provider.',
  timeout:'Subtitle download timed out. Retry or choose another subtitle.',
  invalid_subtitle:'The provider did not return a usable subtitle. Try another subtitle.',
  download_failed:'Selected subtitle could not be downloaded. Try another subtitle or refresh the list.',
 };
 return messages[reason];
}
