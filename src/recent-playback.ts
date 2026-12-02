import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { PrivateRecords } from './private-records.js';
import { recentTorBoxFiles } from './video-sync/sources.js';
import { parseRelease } from './parse/release.js';
import { releaseTitle, type LibraryMetadata, type LibraryMedia } from './library-metadata.js';
import type { Config } from './config.js';
import type { RequestExtras } from './types.js';

export interface PlaybackEntry { mediaId:string; type:'movie'|'series'; at:number; filename?:string;
  /** The last play of this title that named its file, kept when a later play names none (no-details ranking). */
  named?:{ mediaId:string; filename:string; at:number } }
export interface RecentTitle { media:LibraryMedia; season?:number; episode?:number; at:number; source:'addon'|'torbox'; order:'tmdb' }
const key=(owner:string)=>createHash('sha256').update(owner).digest('hex');
const validOwner=(owner:string)=>/^[\w-]{32}$/.test(owner);

/** Only media identity and a basename persist, encrypted and scoped to an install. */
export class RecentPlayback {
  private records:PrivateRecords<PlaybackEntry[]>;
  constructor(dir=process.env.CONFIG_DIR?join(process.env.CONFIG_DIR,'..','recent-playback'):undefined){this.records=new PrivateRecords(dir);}
  record(owner:string,type:string,mediaId:string,extras:RequestExtras,at=Date.now()):void {
    if(!validOwner(owner)||
      !['movie','series'].includes(type)||!(type==='series'?/^tt\d+:\d+:\d+$/:/^tt\d+$/).test(mediaId))return;
    const filename=extras.filename?.replace(/\\/g,'/').split('/').at(-1)?.slice(0,300);
    const title=mediaId.split(':')[0];
    const all=this.entries(owner),previous=all.find(row=>row.type===type&&row.mediaId.split(':')[0]===title);
    const rows=all.filter(row=>row!==previous);
    const named=filename?undefined:previous?.filename?{mediaId:previous.mediaId,filename:previous.filename,at:previous.at}:previous?.named;
    rows.unshift({mediaId,type:type as 'movie'|'series',at,...(filename?{filename}:{}),...(named?{named}:{})});
    this.records.put(key(owner),rows.slice(0,30));
  }
  /** A deleted installation leaves no playback history behind. */
  forget(owner:string){if(validOwner(owner))this.records.delete(key(owner));}
  entries(owner:string):PlaybackEntry[]{
    if(!validOwner(owner))return [];
    return (this.records.get(key(owner))??[]).filter(row=>row.at>=Date.now()-30*86400000).sort((a,b)=>b.at-a.at);
  }
  async list(owner:string,config:Config,metadata:LibraryMetadata,locale:string,
    torbox:typeof recentTorBoxFiles=recentTorBoxFiles):Promise<{items:RecentTitle[];torboxUnavailable:boolean}>{
    const played=this.entries(owner),items:RecentTitle[]=[],seen=new Set<string>();
    const add=(item:RecentTitle)=>{const identity=item.media.type+':'+(item.media.id||item.media.tmdbId||item.media.title.toLowerCase());if(seen.has(identity))return;seen.add(identity);items.push(item);};
    const accountPromise=torbox(config).then(files=>({files,unavailable:false})).catch(()=>({files:[],unavailable:true}));
    const playbackItems=await Promise.all(played.slice(0,12).map(async row=>{
      const media=await metadata.resolve({mediaId:row.mediaId.split(':')[0],mediaType:row.type,release:row.filename},locale).catch(()=>null);
      if(!media)return null;const parts=row.mediaId.split(':');
      return {media,at:row.at,source:'addon' as const,order:'tmdb' as const,...(row.type==='series'?{season:Number(parts[1]),episode:Number(parts[2])}:{})};
    }));
    playbackItems.forEach(item=>{if(item)add(item);});
    const {files,unavailable:torboxUnavailable}=await accountPromise;
    const titles=new Set<string>(),candidates:Array<{name:string;at:number}>=[];
    for(const file of files){
      const title=releaseTitle(file.name).toLowerCase();
      if(!title||titles.has(title))continue;titles.add(title);candidates.push(file);
      if(candidates.length>=12)break;
    }
    const accountItems=await Promise.all(candidates.map(async file=>{
      const parsed=await parseRelease(file.name);
      const type=parsed.season!==undefined||parsed.episode!==undefined?'series':'movie';
      const media=await metadata.resolve({release:file.name,mediaType:type},locale).catch(()=>null);
      return media?{media,at:file.at,source:'torbox' as const,order:'tmdb' as const,...(type==='series'?{season:parsed.season??1,episode:parsed.episode??1}:{})}:null;
    }));
    accountItems.forEach(item=>{if(item)add(item);});
    // Actual addon playback supplies episode identity ahead of account additions.
    return {items:items.sort((a,b)=>b.at-a.at).slice(0,12),torboxUnavailable};
  }
}
