import {describe,expect,it} from 'vitest';
import {streamFacts,subtitleBadge,formatName,formatDescription} from '../src/stream-format.js';
import {providerSaysAi} from '../src/provider-ai.js';
import {convertDigits,labelDigits} from '../src/result-order.js';
import {formatArabic} from '../src/shift/arabic.js';
import {validateUserConfig,applyUserConfig} from '../src/user-config.js';
import {loadConfig} from '../src/config.js';

const aio={name:'x',description:'x',url:'https://tb.example/v.mkv',behaviorHints:{filename:'The.Batman.2022.2160p.WEB-DL.DDP5.1.Atmos.DV.HDR.H.265-FLUX.mkv',videoSize:23_400_000_000},
 streamData:{type:'debrid',size:23_400_000_000,duration:176*60000,addon:'Comet',library:false,service:{id:'torbox',cached:true},filename:'The.Batman.2022.2160p.WEB-DL.DDP5.1.Atmos.DV.HDR.H.265-FLUX.mkv',
  parsedFile:{title:'The Batman',year:'2022',resolution:'2160p',quality:'WEB-DL',encode:'HEVC',visualTags:['DV','HDR'],audioTags:['Atmos','DD+'],audioChannels:['5.1'],languages:['English'],releaseGroup:'FLUX'}}};

describe('stream rows keep the full English layout',()=>{
 it('six lines, title included',async()=>{
  const f={...await streamFacts(aio),nSeScore:87,rseMatched:['T1']};
  const d=formatDescription(f,{title:'The Batman',year:'2022'},subtitleBadge(false,87,undefined,'🇸🇦'),'SubSyncer');
  expect(d.split('\n')).toHaveLength(6);expect(d).toContain('✎  The Batman (2022)');expect(d).toContain('🇸🇦 87% · ᴛ1');
 });
 it('Arabic digits for numbers SubSyncer writes, not for tags or names',async()=>{
  const f={...await streamFacts(aio),nSeScore:87,rseMatched:['T1']};
  const d=formatDescription(f,{},subtitleBadge(false,87,'arabic','🇸🇦'),'SubSyncer','arabic');
  expect(formatName(f,'arabic')).toContain('٨٧%');
  expect(d).toContain('٢٣.٤ GB');expect(d).toContain('٢:٥٦');expect(d).toContain('🇸🇦 ٨٧%');expect(d).toContain('ᴛ١');expect(d).toContain('٥.١');expect(d).toContain('(٢٠٢٢)');
  expect(d).toContain('HEVC · DV · HDR');expect(d).toContain('FLUX');
  expect(formatName(f)).toContain('87%');
 });
});

describe('provider AI marks',()=>{
 it('flags, types and text',()=>{
  expect(providerSaysAi({attributes:{ai_translated:true,release:'x'}})).toBe(true);
  expect(providerSaysAi({attributes:{machine_translated:true}})).toBe(true);
  expect(providerSaysAi({attributes:{ai_translated:false,machine_translated:false,release:'The.Batman.2022.1080p'}})).toBe(false);
  expect(providerSaysAi({release_name:'The.Batman.2022.1080p.WEB (AI)'})).toBe(true);
  expect(providerSaysAi({releaseInfo:['Movie.2022.1080p'],commentary:'ترجمة آلية'})).toBe(true);
  expect(providerSaysAi({productionType:'Machine Translated'})).toBe(true);
  expect(providerSaysAi({productionType:'Translated'})).toBe(false);
  expect(providerSaysAi({release_name:'Aint.Them.Bodies.Saints.2013.1080p',author:'Raid'})).toBe(false);
  expect(providerSaysAi({release_name:'The.AI.Movie.2024.1080p.WEB-DL'})).toBe(false);
  expect(providerSaysAi({comment:'AI translated by Gemini'})).toBe(true);
 });
});

describe('digits choice',()=>{
 it('subtitle text both ways',()=>{
  expect(formatArabic('1\n00:00:01,000 --> 00:00:02,000\nعندي 25 سنة\n',{numerals:true})).toContain('عندي ٢٥ سنة');
  const latin=formatArabic('1\n00:00:01,000 --> 00:00:02,000\nعندي ٢٥ سنة\n',{latinDigits:true});
  expect(latin).toContain('عندي 25 سنة');expect(latin).toContain('00:00:01,000');
 });
 it('labels: latin turns every ٠-٩; arabic only standalone numbers',()=>{
  expect(convertDigits('١. العربية · متزامن · ٩٨%','latin')).toBe('1. العربية · متزامن · 98%');
  expect(convertDigits('1. Arabic · synced · 98% · The.Batman.2022.2160p.x264','arabic')).toBe('١. Arabic · synced · ٩٨% · The.Batman.2022.2160p.x264');
  const row={id:'١. العربية',url:'u',lang:'ar',label:'١. العربية'};
  expect(labelDigits(row,'latin')).toMatchObject({id:'1. العربية',label:'1. العربية'});
  expect(labelDigits(row,undefined)).toBe(row);
 });
 it('install settings carry through',()=>{
  const base=loadConfig({PUBLIC_MODE:'true',PUBLIC_URL:'https://s.example'} as any);
  const c=validateUserConfig({digits:'latin',hideProviderAi:true,streamOwnSort:true,streamOwnFormat:true,streamWrapper:true,streamAddons:['https://aio.example/manifest.json']});
  const a=applyUserConfig(base,c);
  expect(a).toMatchObject({digits:'latin',hideProviderAi:true,streamOwnSort:true,streamOwnFormat:true,arabic:{numerals:false,latinDigits:true}});
  if(a.ai)expect(a.ai.arabic?.numerals).toBe(false);
  const d=applyUserConfig(base,validateUserConfig({}));
  expect(d.digits).toBeUndefined();expect(d.arabic?.numerals).toBe(true);expect(d.hideProviderAi).toBe(false);
  expect(()=>validateUserConfig({digits:'roman'})).toThrow();
 });
});

describe('subtitle list format default',()=>{
 const base=loadConfig({PUBLIC_MODE:'true',PUBLIC_URL:'https://s.example'} as any);
 it('no saved format = Compact in the description language',()=>{
  expect(applyUserConfig(base,validateUserConfig({resultLocale:'ar'})).resultFormat).toBe('{rank}. العربية · {sync} · {percent}');
  expect(applyUserConfig(base,validateUserConfig({resultLocale:'en'})).resultFormat).toBe('{rank}. {language} · {sync} · {percent}');
  expect(applyUserConfig(base,{...validateUserConfig({resultLocale:'ar'}),resultFormat:''}).resultFormat).toBe('{rank}. العربية · {sync} · {percent}');
 });
 it('Full description picked on purpose and other formats stay',()=>{
  expect(applyUserConfig(base,validateUserConfig({resultFormat:'full'})).resultFormat).toBeUndefined();
  const f='{rank}. {source} · {quality} · {sync} · {percent}';
  expect(applyUserConfig(base,validateUserConfig({resultFormat:f})).resultFormat).toBe(f);
 });
});

describe('use my sorting: 30 shared between addons in listed order',()=>{
 const rows=(addon:number,n:number)=>Array.from({length:n},(_,i)=>Object.defineProperty({id:addon+'-'+i},'__addon',{value:addon,enumerable:false}));
 const ids=(list:any[])=>list.map(r=>r.id);
 it('1 addon 30, 2 addons 15 each, 3 addons 10 each, grouped by addon',async()=>{
  const {addonShare}=await import('../src/stream-bridge.js');
  expect(addonShare(rows(0,80),30)).toHaveLength(30);
  const two=addonShare([...rows(0,40),...rows(1,40)],30);
  expect(two.filter(r=>r.__addon===0)).toHaveLength(15);expect(ids(two.slice(0,15))).toEqual(ids(rows(0,15)));
  const three=addonShare([...rows(0,40),...rows(1,40),...rows(2,40)],30);
  expect(three.map(r=>r.__addon)).toEqual([...Array(10).fill(0),...Array(10).fill(1),...Array(10).fill(2)]);
 });
 it('a share an addon cannot fill goes to the others',async()=>{
  const {addonShare}=await import('../src/stream-bridge.js');
  const out=addonShare([...rows(0,40),...rows(1,3),...rows(2,40)],30);
  expect(out).toHaveLength(30);expect(out.filter(r=>r.__addon===1)).toHaveLength(3);
  expect(out.filter(r=>r.__addon===0)).toHaveLength(14);expect(out.filter(r=>r.__addon===2)).toHaveLength(13);
  expect(addonShare([...rows(0,5),...rows(1,4)],30)).toHaveLength(9);
 });
});
