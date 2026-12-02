import type {Candidate} from '../types.js';
import {buildRowLabel,formatResultLabel,phrase} from './label.js';
import {validAioTemplate,isAioTemplate} from './aio-format.js';
const SIMPLE_FIELD=/\{(rank|language|title|filename|source|quality|sync|percent)\}/g;

export const resultFormatPresets=[
 {id:'compact',locale:'en',en:'Compact: language and timing',ar:'مختصر: اللغة والتوقيت',format:'{rank}. {language} · {sync} · {percent}'},
 {id:'arabic-compact',en:'Arabic: language and timing',ar:'اللغة والتوقيت',locale:'ar',format:'{rank}. العربية · {sync} · {percent}'},
 {id:'source',locale:'en',en:'Source, quality and timing',ar:'المصدر والجودة والتوقيت',format:'{rank}. {source} · {quality} · {sync} · {percent}'},
 {id:'arabic-source',en:'Arabic: source, quality and timing',ar:'المصدر والجودة والتوقيت',locale:'ar',format:'{rank}. {source} · {quality} · {sync} · {percent}'},
 {id:'filename',locale:'en',en:'Filename and timing',ar:'اسم الملف والتوقيت',format:'{rank}. {filename} · {sync} · {percent}'},
 {id:'title',locale:'en',en:'Title, quality and timing',ar:'العنوان والجودة والتوقيت',format:'{rank}. {title} · {quality} · {sync} · {percent}'},
 {id:'sync',locale:'en',en:'Timing first',ar:'التوقيت أولًا',format:'{rank}. {sync} · {percent} · {filename}'},
 {id:'arabic-title',en:'Arabic: title, quality and timing',ar:'العنوان والجودة والتوقيت',locale:'ar',format:'{rank}. {title} · {quality} · {sync} · {percent}'},
 {id:'arabic-sync',en:'Arabic: timing first',ar:'التوقيت أولًا',locale:'ar',format:'{rank}. {sync} · {percent} · {title}'},
 {id:'arabic-filename',en:'Arabic: filename and timing',ar:'اسم الملف والتوقيت',locale:'ar',format:'{rank}. {filename} · {sync} · {percent}'},
 {id:'default',en:'Full description',ar:'الوصف الكامل',format:''},
];
/** The two example rows setup shows: a synced file and one matched by name only. */
function exampleCandidates(locale:string):Candidate[]{
 const sample:Candidate={raw:{id:'example',lang:'ar',url:'',title:'Example Movie',fileName:'Example.Movie.2160p.WEB-DL.srt',source:'SubSource'},parsed:{parser:'none',confidence:0,sdh:false,dub:false,source:'web',resolution:'2160p'},releaseText:'Example.Movie.2160p.WEB-DL',score:0,reasons:['timing corrected'],verification:{ok:true,status:200,timingAnchored:true,timingSource:'embedded',agreement:.8,offset:2.1,rate:1,maxMovement:2.1}};
 const candidates=[sample,{...sample,raw:{...sample.raw,id:'unconfirmed'},filenameMatch:92,reasons:[],verification:undefined}];
 const title=locale==='ar'?'فيلم توضيحي':phrase('Example Movie',locale);
 return title==='Example Movie'?candidates:candidates.map(c=>({...c,raw:{...c.raw,title}}));
}
/** Setup preview of an AIOStreams-style template: the two example rows, rendered by the addon's own formatter. */
export function previewResultFormat(format:string,locale:string,language='ar'):{valid:boolean;labels:string[]}{
 if(!validAioTemplate(format))return {valid:false,labels:[]};
 // Simple {field} formats are checked like setup checks them; an empty format is the full description.
 if(!isAioTemplate(format)&&format&&(/[{}]/.test(format.replace(SIMPLE_FIELD,''))||!new RegExp(SIMPLE_FIELD.source).test(format)))return {valid:false,labels:[]};
 return {valid:true,labels:exampleCandidates(locale).map((c,index)=>{const row={...c,raw:{...c.raw,lang:language}};return format?formatResultLabel(row,index,2,locale,format):buildRowLabel(row,index,2,locale);})};
}
/** Illustrative data rendered by the same formatter used for addon results. */
export function resultFormatExamples(){
 const candidates=exampleCandidates('en');
 return Object.fromEntries((['en','ar'] as const).map(locale=>[locale,candidates.map((candidate,index)=>{const c=locale==='ar'?{...candidate,raw:{...candidate.raw,title:'فيلم توضيحي'}}:candidate;return ({
  label:buildRowLabel(c,index,2,locale),
  fields:Object.fromEntries(['rank','language','title','filename','source','quality','sync','percent'].map(field=>[field,formatResultLabel(c,index,2,locale,'{'+field+'}',false)]))
 });})]));
}
