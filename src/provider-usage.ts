export interface ProviderAllowance {remaining:number;limit?:number;resetAt?:string;updatedAt:string}
/** Only expose numeric counters the provider actually returned. */
export function reportedAllowance(remaining:unknown,limit:unknown,reset:unknown,now=Date.now()):ProviderAllowance|undefined {
 const number=(value:unknown)=>typeof value==='number'?value:typeof value==='string'&&value.trim()!==''?Number(value):NaN;
 const left=number(remaining),max=number(limit);if(!Number.isFinite(left)||left<0)return;
 let timestamp: number=NaN;
 if(typeof reset==='string'&&reset.includes('T'))timestamp=Date.parse(reset);
 else {const seconds=number(reset);if(Number.isFinite(seconds)&&seconds>0)timestamp=seconds>1e12?seconds:seconds>1e9?seconds*1000:now+seconds*1000;}
 return {remaining:left,...(Number.isFinite(max)&&max>=left&&max>0?{limit:max}:{}),...(Number.isFinite(timestamp)?{resetAt:new Date(timestamp).toISOString()}:{}),updatedAt:new Date(now).toISOString()};
}
export function headerAllowance(headers:Headers,now=Date.now()):ProviderAllowance|undefined {
 for(const suffix of ['-day','-daily','']){
  const remaining=headers.get('x-ratelimit-remaining'+suffix)??headers.get('ratelimit-remaining'+suffix);
  const limit=headers.get('x-ratelimit-limit'+suffix)??headers.get('ratelimit-limit'+suffix);
  const reset=headers.get('x-ratelimit-reset'+suffix)??headers.get('ratelimit-reset'+suffix);
  const allowance=reportedAllowance(remaining,limit,reset,now);if(allowance)return allowance;
 }
}
