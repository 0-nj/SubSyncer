import {expect,it} from 'vitest';
import {loadConfig} from '../src/config.js';
import {runPipeline} from '../src/pipeline.js';

let seed=271828,t=10;
const timeline=Array.from({length:90},()=>{seed=seed*16807%2147483647;t+=2+seed%500/100;return t;});
const clock=(s:number)=>{const ms=Math.round(s*1000);return [Math.floor(ms/3600000),Math.floor(ms/60000)%60,Math.floor(ms/1000)%60].map(n=>String(n).padStart(2,'0')).join(':')+','+String(ms%1000).padStart(3,'0');};
const body=(delta:number,i0=0)=>timeline.map((s,i)=>`${i+1}\n${clock(s+delta)} --> ${clock(s+delta+1)}\nحوار عربي ${i0} ${i}`).join('\n\n');
const config={...loadConfig({PUBLIC_MODE:'true',PUBLIC_URL:'https://subs.example'}),resultLocale:'en' as const,autoShift:true};
/** Result links wrap the original link in base64; the name is read back from it. */
const nameOf=(url:string)=>{for(const part of url.split('/')){const b=part.split('.')[0]!;try{const d=Buffer.from(b,'base64url').toString();if(d.startsWith('https://'))return d.split('/').at(-1);}catch{}}return url.split('/').at(-1);};
const row=(id:string,releaseName:string)=>({id,lang:'ar',url:`https://subs.example/${id}.srt`,source:'subdl',releaseName});

it('no video evidence: subtitles timed like the others rank above the odd one, nothing shifted, nothing green',async()=>{
 const rows=[row('a-odd','Movie.2024.1080p'),row('b','Movie.2024.1080p'),row('c','Movie.2024.1080p'),row('d','Movie.2024.1080p')];
 const local=new Map([[rows[0]!.url,body(4,0)],[rows[1]!.url,body(0,1)],[rows[2]!.url,body(0,2)],[rows[3]!.url,body(0,3)]]);
 const result=await runPipeline(rows,{},config,{localSubtitles:local});
 const order=result.subtitles.map(s=>nameOf(s.url));
 expect(order.at(-1)).toBe('a-odd.srt');
 expect(result.subtitles.every(s=>!String(s.label??s.id).includes('🟢'))).toBe(true);
 expect(result.readyUrls??[]).toHaveLength(0);
});
it('a subtitle for the played release is not outvoted by the others',async()=>{
 const rows=[row('w1','Movie.2024.1080p.WEB-DL.DDP5.1.H.264-FLUX'),row('w2','Movie.2024.1080p.WEB-DL.DDP5.1.H.264-FLUX'),row('w3','Movie.2024.1080p.WEB-DL.DDP5.1.H.264-FLUX'),row('blu','Movie.2024.1080p.BluRay.x264-SPARKS')];
 const local=new Map([[rows[0]!.url,body(0,1)],[rows[1]!.url,body(0,2)],[rows[2]!.url,body(0,3)],[rows[3]!.url,body(4,0)]]);
 const result=await runPipeline(rows,{filename:'Movie.2024.1080p.BluRay.x264-SPARKS.mkv'},config,{localSubtitles:local});
 expect(nameOf(result.subtitles[0]!.url)).toBe('blu.srt');
});
