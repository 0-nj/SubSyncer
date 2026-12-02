import {parseRelease} from './parse/release.js';
export interface ReleaseTag {kind:'source'|'resolution'|'video'|'audio'|'depth'|'group';label:string}
/** Tags describe explicit filename metadata; missing fields stay absent. */
export async function releaseTags(name:string):Promise<ReleaseTag[]>{
 const parsed=await parseRelease(name),tags:ReleaseTag[]=[];const add=(kind:ReleaseTag['kind'],label?:string)=>{if(label)tags.push({kind,label});};
 const source=/\bweb[ ._-]?rip\b/i.test(name)?'WEBRip':/\bweb[ ._-]?dl\b/i.test(name)?'WEB-DL':/\bhdrip\b/i.test(name)?'HDRip':/\bbd[ ._-]?rip\b/i.test(name)?'BDRip':({bluray:'Blu-ray',web:'WEB',hdtv:'HDTV',dvd:'DVD',cam:'CAM'} as Record<string,string>)[parsed.source??''];
 add('source',source);add('resolution',parsed.resolution);add('video',({hevc:'x265 / HEVC',avc:'x264 / H.264',av1:'AV1',mpeg4:'Xvid / DivX'} as Record<string,string>)[parsed.videoCodec??'']);
 add('audio',parsed.audioCodec?.toUpperCase());const depth=/\b(8|10|12)[ ._-]?bit\b/i.exec(name);add('depth',depth?depth[1]+'-bit':undefined);
 add('group',parsed.group?.toUpperCase());return tags;
}
