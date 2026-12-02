/** Display-only filename similarity. This never establishes timing or changes ranking. */
export function filenameMatchPercent(subtitle:string,video:string|undefined):number|undefined {
 const words=(name:string):string[]=>{
  const basename=name.slice(0,4096).split(/[\\/]/).pop()??'';
  const stem=basename.replace(/\.(?:mkv|mp4|avi|mov|m4v|ts|webm|srt|ass|ssa|vtt|sub)$/i,'')
   .replace(/(?:\.(?:ar|ara|arabic|en|eng|english|fr|fra|fre|es|spa|de|deu|ger|it|ita|pt|por|ja|jpn|ko|kor|zh|zho|chi))+$/i,'');
  if(/^(?:tt\d+(?::\d+:\d+)?|unknown[ ._-]+release)$/i.test(stem))return [];
  return stem.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]+/gu)??[];
 };
 if(!video?.trim())return undefined;
 const a=words(subtitle),b=words(video);
 if(!a.length||!b.length)return undefined;
 const remaining=new Map<string,number>();
 for(const word of b)remaining.set(word,(remaining.get(word)??0)+1);
 let common=0;
 for(const word of a){const count=remaining.get(word)??0;if(count){common++;remaining.set(word,count-1);}}
 // Dice overlap treats both missing and extra release details as differences.
 return Math.round(200*common/(a.length+b.length));
}
