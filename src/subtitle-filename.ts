export const SYNC_RESOLUTIONS=['2160p','1440p','1080p','720p','576p','480p','360p','240p','144p','unknown'] as const;
export type SyncQuality=typeof SYNC_RESOLUTIONS[number];
export function normalizeResolution(value:string|undefined):SyncQuality {
 const normalized=value?.toLowerCase();
 if(normalized==='4k'||normalized==='uhd')return '2160p';
 return (SYNC_RESOLUTIONS as readonly string[]).includes(normalized??'')?normalized as SyncQuality:'unknown';
}
export type SyncSourceQuality='BluRay REMUX'|'BluRay'|'WEB-DL'|'WEBRip'|'HDRip'|'HC HD-Rip'|'DVD REMUX'|'DVDRip'|'HDTV'|'CAM'|'TS'|'TC'|'SCR'|'Unknown';
export function subtitleDisposition(filename:string,mode:'inline'|'attachment'='attachment'):string {
 const safe=filename.replace(/[^a-z0-9._-]/gi,'_').slice(0,220)||'Subtitle.srt';
 return mode+'; filename="'+safe+'"; filename*=UTF-8\'\''+encodeURIComponent(filename).replace(/['()*]/g,c=>'%'+c.charCodeAt(0).toString(16).toUpperCase());
}
export function syncQuality(name:string):SyncQuality {
 const value=/\b(\d{3,4}p|4k|uhd)\b/i.exec(name)?.[1]?.toLowerCase();
 return normalizeResolution(value);
}
export function syncSourceQuality(name:string):SyncSourceQuality {
 const source=name.replace(/[._]/g,' ');
 const patterns:Array<[RegExp,SyncSourceQuality]>=[[/\b(?:blu[ -]?ray|bdremux)\b.*\bremux\b|\bbdremux\b/i,'BluRay REMUX'],[/\b(?:blu[ -]?ray|bdrip|brrip)\b/i,'BluRay'],[/\bweb[ -]?dl\b/i,'WEB-DL'],[/\bweb[ -]?rip\b/i,'WEBRip'],[/\bhc[ -]?hd[ -]?rip\b/i,'HC HD-Rip'],[/\bhd[ -]?rip\b/i,'HDRip'],[/\bdvd\b.*\bremux\b/i,'DVD REMUX'],[/\bdvd(?:[ -]?rip)?\b/i,'DVDRip'],[/\bhdtv\b/i,'HDTV'],[/\b(?:hdcam|cam)\b/i,'CAM'],[/\b(?:telesync|ts)\b/i,'TS'],[/\b(?:telecine|tc)\b/i,'TC'],[/\b(?:screener|scr|dvdscr)\b/i,'SCR']];
 return patterns.find(([pattern])=>pattern.test(source))?.[1]??'Unknown';
}
function releaseParts(name:string){
 const clean=name.trim().replace(/\.(?:srt|vtt|ass|ssa|mkv|mp4|avi|webm)$/i,'').replace(/(?:\.(?:en|eng|ar|ara|sdh|hi))+$/i,'');
 const resolution=syncQuality(clean),quality=resolution==='unknown'?undefined:resolution;
 const source=/\bweb[ ._-]?dl\b/i.test(clean)?'WEB-DL':/\bweb[ ._-]?rip\b/i.test(clean)?'WEBRip':/\b(?:blu[ ._-]?ray|bdrip|brrip|bdremux)\b/i.test(clean)?'BluRay':/\bweb\b/i.test(clean)?'WEB':/\bhdtv\b/i.test(clean)?'HDTV':/\bdvd(?:rip)?\b/i.test(clean)?'DVD':undefined;
 const found=/-([a-z0-9][a-z0-9._]{0,40})$/i.exec(clean)?.[1];
 const group=found&&!/^(?:dl|rip|ray|h?26[45]|x26[45])$/i.test(found)?found:undefined;
 return {clean,quality:/^(?:4k|uhd)$/i.test(quality||'')?'2160p':quality?.toLowerCase(),source,group};
}
/** A single release name for pickers and downloads, rather than a provider's alias list. */
export function compactSubtitleFilename(release:string,hints:{targetFilename?:string;title?:string;season?:number;episode?:number}={}):string {
 const target=releaseParts(hints.targetFilename||'');
 const alternatives=release.split(/\s+\/\s+|[\r\n]+/).map(releaseParts);
 const score=(p:ReturnType<typeof releaseParts>)=>(target.quality&&p.quality===target.quality?40:0)+(target.group&&p.group?.toLowerCase()===target.group.toLowerCase()?30:0)+(target.source&&p.source===target.source?20:0);
 const chosen=alternatives.map((p,index)=>({p,index})).sort((a,b)=>score(b.p)-score(a.p)||a.index-b.index)[0]?.p||releaseParts('');
 const marker=/(?:^|[ ._-])(?:19\d{2}|20\d{2}|s\d{1,2}(?:[ ._-]?e\d{1,3})?|\d{3,4}p|4k|uhd|web(?:[ ._-]?(?:dl|rip))?|blu[ ._-]?ray|hdtv|dvd(?:rip)?|[xh][ ._-]?26[45])(?:$|[ ._-])/i.exec(chosen.clean);
 const rawTitle=hints.title&&!/^tt\d+(?::\d+:\d+)?$/.test(hints.title)&&!hints.title.includes(' / ')?hints.title:chosen.clean.slice(0,marker?.index??chosen.clean.length);
 const title=rawTitle.replace(/^\[[^\]]+\]\s*/,'').replace(/[^\p{L}\p{N}]+/gu,'.').replace(/^\.+|\.+$/g,'').slice(0,120)||'Subtitle';
 const year=/(?:^|[ ._-])((?:19|20)\d{2})(?=$|[ ._-])/.exec(chosen.clean)?.[1];
 const se=/\bs(\d{1,2})[ ._-]?e(\d{1,3})\b/i.exec(chosen.clean);
 const season=hints.season??(se?Number(se[1]):undefined),episode=hints.episode??(se?Number(se[2]):undefined);
 const episodeTag=season!==undefined&&episode!==undefined?'S'+String(season).padStart(2,'0')+'E'+String(episode).padStart(2,'0'):undefined;
 const name=[title,episodeTag,year,chosen.quality,chosen.source].filter(Boolean).join('.');
 return name+(chosen.group?'-'+chosen.group:'')+'.srt';
}
