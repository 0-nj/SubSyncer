import {mockNetwork} from './mock-network.js';
import {afterEach,expect,it,vi} from 'vitest';
import {formatArabic} from '../src/shift/arabic.js';
import {applyUserConfig,validateUserConfig} from '../src/user-config.js';
import {loadConfig} from '../src/config.js';
import {buildRowLabel} from '../src/label/label.js';
import {resultFormatPresets} from '../src/label/formats.js';
import {applyTimingScore,rank} from '../src/score/score.js';
import {runPipeline} from '../src/pipeline.js';
import {PlaybackHints} from '../src/video-sync/context.js';
import type {Candidate} from '../src/types.js';
import {rewriteSubtitle} from '../src/shift/route.js';

it('removes the September 5 timing credit and its decorated signature without leaking ASS codes',()=>{
 const body=String.raw`1
00:00:26,000 --> 00:00:29,000
{\fad(343,208)}{\r\an8}تعديل و توقيت :\N||\N{\r\c&H000000&}||DawoodTv||

2
00:01:00,000 --> 00:01:03,000
{\an8}أين نحن؟`;
 const result=rewriteSubtitle(body,{url:'https://subs.example/original.srt',offset:0,rate:1,flags:'0'});
 expect(result).not.toContain('DawoodTv');expect(result).not.toContain('تعديل');expect(result).not.toContain('\\fad');expect(result).not.toContain('\\r');expect(result).toContain('{\\an8}أين نحن؟');
 const keep=rewriteSubtitle(body,{url:'https://subs.example/original.srt',offset:0,rate:1,flags:'k'});
 expect(keep).toContain('DawoodTv');expect(keep).not.toContain('\\fad');
});
const options={punctuation:true,diacritics:true,numerals:true};
const candidate=(id='one'):Candidate=>({raw:{id,lang:'ar',url:'https://cdn.example/'+id+'.srt',fileName:'Movie.2160p.WEB-DL.srt',title:'Movie'},parsed:{sdh:false,dub:false,parser:'none',confidence:0},releaseText:'Movie.2160p.WEB-DL',score:0,reasons:[],verification:{ok:true,status:200,timingAnchored:true,timingSource:'embedded' as const,offset:0,rate:1,agreement:.8,maxMovement:0}});
it('keeps Arabic names and whole name-only cues through the playback cleanup path',()=>{
 const source='1\n00:03:47,405 --> 00:03:52,235\nحمل (إيسيلدور) ابن الملك سيف والده\n\n2\n00:07:48,554 --> 00:07:54,350\n(باغ إند)، (باغشوت)\n(هوبيتون)، (الاقليم الغربي)\n\n3\n00:10:33,477 --> 00:10:35,376\n(فرودو)!\n';
 const output=rewriteSubtitle(source,{url:'https://cdn.example/original.srt',offset:.02,rate:1,flags:'huovardn'});
 for(const name of ['إيسيلدور','باغ إند','باغشوت','هوبيتون','الاقليم الغربي','فرودو'])expect(output).toContain(name);
 expect(output.match(/-->/g)).toHaveLength(3);
 expect(output).toContain('00:10:33,497 --> 00:10:35,396');
});
afterEach(()=>vi.unstubAllGlobals());
it('writes end punctuation in display order and is idempotent without changing timecodes',()=>{
 const source='1\n00:00:01,000 --> 00:00:03,000\n،الفائز بجائزة رائد العام لهذا الموسم\n';
 const output=formatArabic(source,options);
 // Stremio lays lines out left to right: a comma stored first shows at the reading end (left).
 expect(output).toBe(source);
 expect(formatArabic(output,options)).toBe(output);
 expect(formatArabic('مرحبا (John), كيف حالك?',options)).toBe('مرحبا (John), كيف حالك؟');
 expect(formatArabic('Hello, world?',options)).toBe('Hello, world?');
 expect(formatArabic('- ؟هل أنت هنا',options)).toBe('هل أنت هنا؟ -');
 expect(formatArabic('- هل أنت هنا؟',options)).toBe('هل أنت هنا؟ -');
 // ؟ is a right-to-left letter to the layout: moved first it would turn the line around (Tulsa King 1x9, 1:17).
 expect(formatArabic('ما هذا , يا , (ريبل)؟\nأنتَ , تتأسف؟',options)).toBe('ما هذا، يا، (ريبل)؟\nأنت، تتأسف؟');
 expect(formatArabic('(ريبل)؟!',options)).toBe('!ريبل)؟)');
 // Stored text keeps the logical order; the order Stremio needs is added once, when served.
 expect(formatArabic('- هل أنت هنا؟!',{...options,display:false})).toBe('- هل أنت هنا؟!');
});
it('protects ASS metadata, styling and times while fixing dialogue',()=>{
 const prefix='Dialogue: 0,0:00:01.00,0:00:03.00,Default,,0,0,0,,';
 const source='[Script Info]\nTitle: ترجمة\n'+prefix+'{\\fs20}،مرحبا 123\\N(أهلا)';
 const output=formatArabic(source,options);
 expect(output).toContain('[Script Info]\nTitle: ترجمة\n'+prefix+'{\\fs20}،مرحبا ١٢٣\\N(أهلا)');
});
it('enables punctuation for new and existing installs and validates custom fields',()=>{
 expect(validateUserConfig({arabicPunctuation:false}).arabicPunctuation).toBe(true);
 expect(applyUserConfig(loadConfig({PUBLIC_MODE:'true'}),{upstreams:[],language:'ar',resultLocale:'en',arabicPunctuation:false}).arabic?.punctuation).toBe(true);
 expect(validateUserConfig({resultFormat:'{filename} | {sync} | {percent}'}).resultFormat).toContain('{filename}');
 for(const resultFormat of ['{unknown}','{sync}\nsecret','{sync}{','plain text'])expect(()=>validateUserConfig({resultFormat})).toThrow();
});
it('formats measured percentages and does not invent sync confidence from scores',()=>{
 const c=candidate();
 expect(buildRowLabel(c,0,8,'en','{rank}. {filename} | {sync} | {percent}')).toBe('1. Movie.2160p.WEB-DL.srt | 🟢 in sync');
 expect(buildRowLabel({...c,score:9999,verification:{...c.verification!,timingAnchored:false}},0,8,'en','{sync} {percent}')).toBe('🟡 unconfirmed ?%');
 expect(buildRowLabel({...c,verification:{...c.verification!,runnerUp:.7}},0,8,'en','{percent}')).toBe('?%');
 expect(buildRowLabel(c,0,8,'ar','{sync} {percent}')).toBe('🟢 توقيت مؤكد');
});
it('ranks a measured sync above matching resolution, preserving exact-file priority',()=>{
 const synced=candidate('synced'),unconfirmed={...candidate('unconfirmed'),score:150,verification:undefined};
 expect(rank(applyTimingScore([unconfirmed,synced],true))[0]!.raw.id).toBe('synced');
 const hash={...candidate('hash'),score:1140,verification:undefined};
 expect(rank(applyTimingScore([hash,synced],true))[0]!.raw.id).toBe('hash');
 const offset={...candidate('offset'),verification:{...synced.verification!,offset:2,maxMovement:2}};
 expect(applyTimingScore([offset],false)[0]!.score).toBeLessThan(300);
 expect(applyTimingScore([offset],true)[0]!.score).toBeGreaterThan(300);
});
it('reuses a known fingerprint with matching filename hints without leaking to another release',async()=>{
 const hints=new PlaybackHints(),key='installation|movie|tt1';
 await hints.observe(key,{videoHash:'hash',filename:'a.mkv',videoSize:100});
 expect((await hints.observe(key,{filename:'a.mkv'},0)).videoHash).toBe('hash');
 expect((await hints.observe(key,{filename:'b.mkv'},0)).videoHash).toBeUndefined();
 expect((await hints.observe('other|movie|tt1',{filename:'a.mkv'},0)).videoHash).toBeUndefined();
});
it('inspects beyond the first display page to discover a better timed release',async()=>{
 let seed=23,t=10;const times=Array.from({length:120},()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;t+=3+seed/2**32*6;return t;});
 const stamp=(t:number)=>{const ms=Math.round(t*1000);return '00:'+String(Math.floor(ms/60000)).padStart(2,'0')+':'+String(Math.floor(ms/1000)%60).padStart(2,'0')+','+String(ms%1000).padStart(3,'0');};
 const srt=(delta:number,word:string)=>times.map((t,i)=>`${i+1}\n${stamp(t+delta)} --> ${stamp(t+delta+2)}\n${word} ${i} كلام في المشهد\n`).join('\n');
 mockNetwork(async(url:string)=>new Response(srt(url.includes('good')?0:80,String(url))));
 const rows=Array.from({length:8},(_,i)=>({id:'bad'+i,url:'https://cdn.example/bad'+i+'.srt',lang:'ar',releaseName:'Movie.720p.WEB-DL'}));
 rows.push({id:'good',url:'https://cdn.example/good.srt',lang:'ar',releaseName:'Movie.2160p.WEB-DL'});
 const config={...loadConfig({PUBLIC_MODE:'true',PUBLIC_URL:'https://subs.example'}),maxResults:4,autoShift:true};
 const result=await runPipeline(rows,{},config,{timingReference:{timeline:times} as any});
 expect(result.stats.inspected).toBe(9);
 expect(result.subtitles[0]!.label).toContain('2160p');
 expect(result.subtitles[0]!.label).toContain('🟢 in sync');expect(result.subtitles[0]!.label).not.toContain('100%');
});
it('keeps mandatory formatting and unique IDs when custom descriptions omit rank',async()=>{
 const config={...loadConfig({PUBLIC_MODE:'true',PUBLIC_URL:'https://subs.example'}),verify:false,resultFormat:'{sync}'};
 const result=await runPipeline(['one','two'].map(id=>candidate(id).raw),{},config);
 expect(result.subtitles.map(row=>row.label)).toEqual(['🟡 unconfirmed · video details missing','🟡 unconfirmed · video details missing']);
 expect(new Set(result.subtitles.map(row=>row.id)).size).toBe(2);
 // Arabic is served as written: cleanup and digits, no punctuation moves (no `r`).
 expect(result.subtitles.every(row=>/\/h?u?o?v?dna\//.test(row.url))).toBe(true);
});
it('never moves punctuation, for human files or translations',async()=>{
 const config={...loadConfig({PUBLIC_MODE:'true',PUBLIC_URL:'https://subs.example'}),verify:false};
 for(const raw of [candidate('human').raw,{...candidate('machine').raw,machineTranslated:true}]){
  const result=await runPipeline([raw],{},config);
  expect(result.subtitles[0]!.url).not.toMatch(/\/h?u?o?v?r[dnl]*a\//);
 }
});


it.each([' · ', ' | ', ' . '])('omits empty quality fields and their separators (%s)',separator=>{
 const c={...candidate(),raw:{...candidate().raw,source:'subdl'},releaseText:'Movie'};
 const format=['{rank}. {source}','{quality}','{sync}','{percent}'].join(separator);
 expect(buildRowLabel(c,0,10,'en',format)).toBe('01. subdl'+separator+'🟢 in sync');
 expect(buildRowLabel({...c,verification:undefined},0,10,'en',format)).toBe('01. subdl'+separator+'🟡 unconfirmed');
});
it('cleans leading, consecutive and trailing empty formatter sections',()=>{
 const c={...candidate(),releaseText:'Movie'};
 expect(buildRowLabel(c,0,1,'en','{quality} · {quality} · {source} · {quality} · {sync} · {quality}')).toBe('unknown release · 🟢 in sync');
});
it('keeps punctuation inside field values and timing decimals intact',()=>{
 const c={...candidate(),raw:{...candidate().raw,source:'subdl',title:'Movie . Part II | Notes · 2025',displayFilename:'Movie..2025.1080p.srt'},releaseText:'Movie',reasons:['timing corrected'],verification:{...candidate().verification!,offset:2.5,maxMovement:2.5}};
 expect(buildRowLabel(c,0,10,'en','{rank}. {title} · {quality} · {filename} · {sync}')).toBe('01. Movie . Part II | Notes · 2025 · Movie..2025.1080p.srt · 🟢 sync fixed');
});
it('omits unknown percentage sections in Arabic presets without orphan labels',()=>{
 const c={...candidate(),releaseText:'Movie',verification:undefined};
 for(const preset of resultFormatPresets.filter(x=>x.format)){
  const label=buildRowLabel(c,0,10,preset.locale==='ar'?'ar':'en',preset.format);
  expect(label).not.toMatch(/[·|]\s*[·|]|[·|]\s*$|^\s*[·|]/);
  expect(label).not.toContain('?%');
  expect(label).not.toContain('تطابق التوقيت');
 }
 expect(buildRowLabel(c,0,1,'en','{percent}')).toBe('?%');
});
