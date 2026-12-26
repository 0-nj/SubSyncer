import {beforeEach,describe,expect,it} from 'vitest';
import {arabicLettersOnly} from '../src/ai/arabic-qa.js';
import {translateBatch} from '../src/ai/provider.js';
import {resetAdMemory,adMemory} from '../src/shift/ad-memory.js';
import {stripAds} from '../src/shift/ads.js';
import {decodeSubtitle} from '../src/shift/encoding.js';

const clock=(s:number)=>`${String(Math.floor(s/3600)).padStart(2,'0')}:${String(Math.floor(s/60)%60).padStart(2,'0')}:${String(s%60).padStart(2,'0')},000`;
const srt=(cues:Array<[number,string]>)=>cues.map(([at,text],i)=>`${i+1}\n${clock(at)} --> ${clock(at+2)}\n${text}`).join('\n\n')+'\n';
const film=(cues:Array<[number,string]>)=>srt([[200,'سنذهب الآن معاً'],[260,'لن أترككم وحدكم'],...cues,[7000,'هذا ما حدث بالفعل'],[7300,'انتهى كل شيء']]);
beforeEach(()=>{resetAdMemory();});

describe('ads',()=>{
  it('keeps the dialogue after an AI marker (prod 2026-12-24, Spider-Man)',()=>{
    const {content}=stripAds(film([[6369,'skip:'],[6371,'أنت قاتل'],[6378,'skip:'],[6380,'البشر وحوش'],[6386,'skip:'],[6388,'skip:'],[6390,'تردداتها تتطور']]),{removeCredits:true});
    for(const line of ['أنت قاتل','البشر وحوش','تردداتها تتطور'])expect(content).toContain(line);
    expect(content).not.toContain('skip');
  });
  it('still takes the name under a real heading',()=>{
    expect(stripAds(film([[7294,'Translated by:'],[7296,'John Smith']]),{removeCredits:true}).content).not.toContain('John Smith');
  });
  it('lets the allow list beat the credit rules, not only the score',()=>{
    const file=film([[7295,'إهداء إلى HGW XX/7']]);
    expect(stripAds(file,{removeCredits:true}).content).not.toContain('HGW');
    adMemory().decide('إهداء إلى HGW XX/7','allow');
    expect(stripAds(file,{removeCredits:true}).content).toContain('HGW');
  });
  it('keeps an allowed line that shares its cue with dialogue',()=>{
    const file=film([[7295,'لكنني يجب أن أكون في المنزل\nبواسطة Daybreak.']]);
    expect(stripAds(file,{removeCredits:true}).content).not.toContain('Daybreak');
    adMemory().decide('بواسطة Daybreak.','allow');
    expect(stripAds(file,{removeCredits:true}).content).toContain('Daybreak');
  });
  it('an allowed line does not save the credit beside it',()=>{
    adMemory().decide('النهاية','allow');
    expect(stripAds(film([[7295,'النهاية\nترجمة: محمود فودة']]),{removeCredits:true}).content).not.toContain('فودة');
  });
});

describe('encoding',()=>{
  // Windows-1256 bytes of the text, read as Windows-1252 and saved as UTF-8
  const table=new Map<string,number>();for(let b=0x80;b<256;b++)table.set(new TextDecoder('windows-1256').decode(Uint8Array.of(b)),b);
  const mangle=(text:string)=>new TextDecoder('windows-1252').decode(Uint8Array.from([...text].map(c=>c.charCodeAt(0)<0x80?c.charCodeAt(0):table.get(c)!)));
  it('reads Arabic that was saved as Western letters',()=>{
    const good=srt([[1,'<font color="#FFA500">فقدنا أشخاصاً نحبهم على أيدي بعضنا البعض'],[5,'لا يتعلق هذا بصراع المنازل النبيلة، بل بالموتى والأحياء']]);
    expect(decodeSubtitle(Buffer.from(mangle(good),'utf8')).text).toBe(good);
  });
  it('leaves accented languages alone',()=>{
    for(const line of ['Où êtes-vous allée après le dîner, chérie ? À l\'hôpital, évidemment.','Þú ert ægilega þreyttur, góði. Ég sé það á þér í dag, já.','Čau, ještě jsem tě neviděl. Příště přijď dřív, prosím tě.']){
      const text=srt(Array.from({length:20},(_,i):[number,string]=>[i*3,line]));
      expect(decodeSubtitle(Buffer.from(text,'utf8')).text).toBe(text);
    }
  });
});

describe('Hebrew sentences in an Arabic answer',()=>{
  it('go back to the source line instead of being spelled letter by letter',()=>{
    expect(arabicLettersOnly('We have Spider-Man in our apartment.','ספיידרמן נמצא בדירה שלנו')).toBe('We have Spider-Man in our apartment.');
  });
  it('a name is still respelled',()=>{
    expect(arabicLettersOnly('Dragonstone is ours.','דרגונסטון لنا')).toMatch(/^[\u0600-\u06ff ]+$/);
  });
});

describe('lines the model keeps answering unusably',()=>{
  const cues=Array.from({length:7},(_,i)=>({id:i+1,start:i*3,end:i*3+2,text:`We should leave this town before number ${i+1} arrives.`}));
  const answer=(rows:unknown[])=>new Response(JSON.stringify({candidates:[{finishReason:'STOP',content:{parts:[{text:JSON.stringify({translations:rows})}]}}]}),{status:200,headers:{'content-type':'application/json'}});
  const run=(model:string,bad:(id:number,url:string)=>boolean)=>{
    const urls:string[]=[];
    const fetcher=(async(url:unknown,init:RequestInit)=>{
      urls.push(String(url));
      const ids=[...new Set([...String(init.body).matchAll(/before number (\d)/g)].map(m=>Number(m[1])))];
      return answer(ids.map(id=>bad(id,String(url))?{id,text:''}:{id,text:`علينا مغادرة هذه البلدة قبل وصول الرقم ${id}`}));
    }) as typeof fetch;
    return {urls,out:translateBatch(cues,{provider:'gemini',model,apiKey:'k'.repeat(30),targetLanguage:'ar',sourceLanguage:'en'} as never,{fetch:fetcher,sleep:async()=>{},acceptOmissions:true} as never)};
  };
  it('three stuck lines of seven keep their source text; the job does not fail',async()=>{
    const {out}=run('gemini-3.8-flash',id=>id<=3);
    const text=await out;
    expect(text[6]).toContain('علينا');expect(text[0]).toContain('We should leave');
  });
  it('Auto hands the stuck lines to the next model',async()=>{
    const {out,urls}=run('auto',(_,url)=>url.includes('gemini-3.8-flash'));
    const text=await out;
    expect(text.every(line=>line.includes('علينا'))).toBe(true);
    expect(new Set(urls.map(u=>/models\/([^:]+)/.exec(u)?.[1])).size).toBeGreaterThan(1);
  });
});
