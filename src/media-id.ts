import {LibraryMetadata} from './library-metadata.js';

/** The namespace is explicit: a bare number is never guessed to be IMDb. */
export function parseMediaId(id:string){
 const m=/^(tt\d+|tmdb:\d+)(?::(\d+):(\d+))?$/.exec(id);
 if(!m)return null;
 return {id:m[1]!,tmdb:m[1]!.startsWith('tmdb:'),season:m[2],episode:m[3]};
}
export function baseMediaId(id:string){return parseMediaId(id)?.id??id.split(':')[0]!;}
export class MediaIdResolver {
 constructor(private metadata=new LibraryMetadata()){}
 async imdb(type:string,id:string):Promise<string|null>{
  const parsed=parseMediaId(id);if(!parsed)return null;
  if(!parsed.tmdb)return id;
  if(type!=='movie'&&type!=='series')return null;
  const media=await this.metadata.byTMDB(type,Number(parsed.id.slice(5)),'en');
  if(!media?.id||!/^tt\d+$/.test(media.id))return null;
  return media.id+(parsed.season!==undefined?':'+parsed.season+':'+parsed.episode:'');
 }
}
