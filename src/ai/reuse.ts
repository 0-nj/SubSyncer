import {checkAISource} from './source-timing.js';
import {parseAISubtitles} from './subtitles.js';

const starts=(body:string)=>parseAISubtitles(body).map(cue=>cue.start/1000);
/** A file holds at least this share of the other text's lines: another source may split or drop lines, never lose a third. */
const MIN_LINES=.6;
const STRETCH_SECONDS=300,STRETCH_MIN_LINES=20,STRETCH_SHARE=.25;

/** Every 5-minute stretch with dialogue in the source has some in the file too: a cut without a scene is not the same file. */
export function coversSource(file:number[],source:number[]):boolean{
 if(file.length<source.length*MIN_LINES)return false;
 const count=(times:number[])=>{const n=new Map<number,number>();for(const t of times){const k=Math.floor(t/STRETCH_SECONDS);n.set(k,(n.get(k)??0)+1);}return n;};
 const have=count(file);
 for(const [stretch,lines] of count(source))if(lines>=STRETCH_MIN_LINES&&(have.get(stretch)??0)<lines*STRETCH_SHARE)return false;
 return true;
}
/**
 * `body` (a finished translation, or the text one is made from) on the times of `source`, the text this job would
 * translate, which already sits on the played video. Null when it does not clearly fit: then the job translates.
 */
export async function fitToSource(body:string,source:string):Promise<{body:string;moved:boolean}|null>{
 const timeline=starts(source);
 const fitted=await checkAISource(body,{timeline,source:'embedded',method:'mkv-index',bytesRead:0});
 if(fitted.status!=='confirmed'&&fitted.status!=='corrected')return null;
 return coversSource(starts(fitted.body),timeline)?{body:fitted.body,moved:fitted.body!==body}:null;
}

/** One translation being made now. */
export interface Making {owner:string;/** Its result goes to the shared catalog, so other installs may wait for it. */shared:boolean;source:string;part:string;watchers:Set<(part:string)=>void>;ended:Promise<void>;over:()=>void}
/** The translations being made now, by title, language and model. */
export class MakingList {
 private runs=new Map<string,Making[]>();
 next(key:string,owner:string,asked:Set<Making>):Making|undefined{return this.runs.get(key)?.find(run=>!asked.has(run)&&(run.owner===owner||run.shared));}
 start(key:string,owner:string,shared:boolean,source:string):Making{
  let end!:()=>void;const ended=new Promise<void>(resolve=>{end=resolve;});
  const run:Making={owner,shared,source,part:'',watchers:new Set(),ended,over:()=>{const left=(this.runs.get(key)??[]).filter(r=>r!==run);if(left.length)this.runs.set(key,left);else this.runs.delete(key);run.watchers.clear();end();}};
  this.runs.set(key,[...(this.runs.get(key)??[]),run]);return run;
 }
}
