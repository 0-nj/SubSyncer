import { afterEach, describe, it, expect, vi, beforeEach } from 'vitest';
import { ProviderHub } from '../src/providers.js';
import { loadConfig } from '../src/config.js';
// the new keyless sources would ask these tests' fetch mocks for every title
beforeEach(()=>vi.stubEnv('DISABLED_SOURCES','tsukihime,aninzb,thesubtitledb,moviesubtitles,subtitulamos,altyazidb'));afterEach(()=>vi.unstubAllEnvs());
// One playback costs one daily search per paid source: the Arabic list and the English reference share a request.
const config=(r:Record<string,unknown>)=>({...loadConfig({PUBLIC_MODE:'true',PUBLIC_URL:'https://subs.example',LANG_PREF:'ar'}),...r});
function json(x:unknown){return new Response(JSON.stringify(x),{headers:{'content-type':'application/json'}});}
afterEach(()=>vi.useRealTimers());
const subdl=(urls:string[])=>(async(url:string|URL|Request)=>{urls.push(String(url));return json({subtitles:[
 {language:'AR',release_name:'Show.Arabic',url:'/subtitle/ar1.zip'},
 {language:'EN',release_name:'Show.English',url:'/subtitle/en1.zip'},
]});}) as typeof fetch;
describe('one paid search per playback',()=>{
 it('asks for both languages once and gives each search only its own',async()=>{
  const urls:string[]=[];const hub=new ProviderHub(subdl(urls));
  const playback={subdlApiKey:'key',playbackDeadlineAt:Date.now()+60000,queryLangs:['ar','en']};
  const [arabic,english]=await Promise.all([
   hub.search(config(playback),'movie','tt0111161'),
   hub.search(config({...playback,langPref:['en']}),'movie','tt0111161'),
  ]);
  expect(urls).toHaveLength(1);expect(new URL(urls[0]!).searchParams.get('languages')).toBe('AR,EN');
  expect(arabic.subtitles.map(s=>s.lang)).toEqual(['ar']);
  expect(english.subtitles.map(s=>s.lang)).toEqual(['en']);
 });
 it('keeps a finished playback search for 5 minutes',async()=>{
  vi.useFakeTimers();const urls:string[]=[];const hub=new ProviderHub(subdl(urls));
  const c=()=>config({subdlApiKey:'key',playbackDeadlineAt:Date.now()+60000,queryLangs:['ar','en']});
  await hub.search(c(),'movie','tt0111161');
  await vi.advanceTimersByTimeAsync(4*60000);await hub.search(c(),'movie','tt0111161');
  expect(urls).toHaveLength(1);
  // 2026-11-30: past the 5-minute search state, SubDL's answer is still shared (4 h), so no second paid search
  await vi.advanceTimersByTimeAsync(2*60000);await hub.search(c(),'movie','tt0111161');
  expect(urls).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(4*3600_000);await hub.search(c(),'movie','tt0111161');
  expect(urls).toHaveLength(2);
 });
 it('searches only its own languages without queryLangs',async()=>{
  const urls:string[]=[];const hub=new ProviderHub(subdl(urls));
  const result=await hub.search(config({subdlApiKey:'key'}),'movie','tt0111161');
  expect(new URL(urls[0]!).searchParams.get('languages')).toBe('AR');expect(result.subtitles.map(s=>s.lang)).toEqual(['ar','en']);
 });
});
