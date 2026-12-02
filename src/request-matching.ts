export interface RequestSpecs {resolution?:string;source?:string;codec?:string;group?:string}
export const REQUEST_SPEC_OPTIONS={resolution:['2160p','1080p','720p','480p'],source:['Blu-ray','WEB-DL','WEBRip','HDTV','DVD'],codec:['x264','x265','AV1','Xvid']} as const;
const normalize=(name:string)=>name.trim().replace(/\s+/g,' ').toLowerCase();
/** Only explicit release markers participate; unknown fields cannot count as exact matches. */
export function releaseSpecs(name:string):RequestSpecs {
 const resolution=/\b(2160p|1080p|720p|480p|4k|uhd)\b/i.exec(name)?.[1]?.toLowerCase();
 const source=/\b(?:blu[ ._-]?ray|bd(?:rip|mux)|brrip)\b/i.test(name)?'Blu-ray':/\bweb[ ._-]?dl\b/i.test(name)?'WEB-DL':/\bweb[ ._-]?rip\b/i.test(name)?'WEBRip':/\bweb\b/i.test(name)?'WEB':/\bhdtv\b/i.test(name)?'HDTV':/\bdvd(?:rip)?\b/i.test(name)?'DVD':undefined;
 const codec=/\b(?:x[ ._-]?265|h[ ._-]?265|hevc)\b/i.test(name)?'x265':/\b(?:x[ ._-]?264|h[ ._-]?264|avc)\b/i.test(name)?'x264':/\bav1\b/i.test(name)?'AV1':/\b(?:xvid|divx)\b/i.test(name)?'Xvid':undefined;
 const group=/-([a-z0-9]+)(?:\.(?:srt|vtt|mkv|mp4))?$/i.exec(name)?.[1];
 return {resolution:resolution==='4k'||resolution==='uhd'?'2160p':resolution,source,codec,group};
}
export function requestedFilename(request:{title:string;year?:string;season?:number;episode?:number;release?:string;specs?:RequestSpecs}):string {
 if(request.release)return request.release;
 const name=[request.title.replace(/\s+/g,'.'),request.season!==undefined?'S'+String(request.season).padStart(2,'0')+'E'+String(request.episode).padStart(2,'0'):'',request.year?.match(/^\d{4}/)?.[0],request.specs?.resolution,request.specs?.source,request.specs?.codec].filter(Boolean).join('.');
 return name+(request.specs?.group?'-'+request.specs.group:'');
}
export function requestReleaseMatch(request:{release?:string;specs?:RequestSpecs},name:string):{score:number;match:'exact'|'closest'} {
 const wanted={...releaseSpecs(request.release||''),...request.specs},actual=releaseSpecs(name);let score=0,exact=true;
 if(request.release){if(normalize(request.release).replace(/\.(?:srt|vtt|mkv|mp4)$/,'')===normalize(name).replace(/\.(?:srt|vtt|mkv|mp4)$/,''))score+=1000;else exact=false;}
 for(const [key,weight]of [['source',40],['group',30],['resolution',20],['codec',10]] as const){if(!wanted[key])continue;const value=actual[key];if(value&&normalize(value)===normalize(wanted[key]!))score+=weight;else if(key==='source'&&value==='WEB'&&['WEB-DL','WEBRip'].includes(wanted.source||'')){score+=Math.floor(weight/2);exact=false;}else{exact=false;if(value)score-=weight;}}
 return {score,match:exact?'exact':'closest'};
}
export function sameRequestedEpisode(request:{season?:number;episode?:number},name:string):boolean {
 if(request.season===undefined)return true;
 const match=/(?:^|[^a-z0-9])(?:s(\d{1,2})[ ._-]?e(\d{1,3})|(\d{1,2})x(\d{1,3}))(?!\d)/i.exec(name);
 return !match||(Number(match[1]||match[3])===request.season&&Number(match[2]||match[4])===request.episode);
}
