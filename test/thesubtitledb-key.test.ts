import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {resetThesubtitledbLimits,thesubtitledbFile,withoutKeyMarks} from '../src/thesubtitledb.js';
const KEY='sdb_'+'a'.repeat(32),FILE='https://api.thesubtitledb.org/get/123';
beforeEach(()=>{resetThesubtitledbLimits();vi.stubEnv('THESUBTITLEDB_API_KEY',KEY);vi.spyOn(console,'log').mockImplementation(()=>{});vi.spyOn(console,'warn').mockImplementation(()=>{});});
afterEach(()=>{vi.unstubAllEnvs();vi.restoreAllMocks();vi.useRealTimers();});
/** The site: a redirect that says what is left, then the file on another host. */
const site=(left:number|'over',keyStatus=302,reset=600)=>{
 const asked:string[]=[],files:Array<string|null>=[];
 const get=async(url:string,init:RequestInit)=>{
  const auth=new Headers(init.headers).get('authorization');
  if(new URL(url).host==='files.thesubtitledb.org'){files.push(auth);return new Response('file');}
  asked.push(auth?'key':'free');
  if(auth)return new Response(null,{status:keyStatus,headers:{...(keyStatus===302?{location:'https://files.thesubtitledb.org/f.srt?mv=1'}:{}),'ratelimit-remaining':'99999','ratelimit-reset':'50000'}});
  if(left==='over')return new Response(null,{status:429,headers:{'retry-after':String(reset)}});
  return new Response(null,{status:302,headers:{location:'https://files.thesubtitledb.org/f.srt','ratelimit-remaining':String(left),'ratelimit-reset':String(reset)}});
 };
 return {asked,files,get};
};
const take=async(s:ReturnType<typeof site>)=>{const r=await thesubtitledbFile(s.get,FILE);return {keyed:r.keyed,status:r.response.status};};
describe('TheSubtitleDB downloads',()=>{
 it('go without the key while the hour has room',async()=>{const s=site(814);await take(s);expect(await take(s)).toEqual({keyed:false,status:200});expect(s.asked).toEqual(['free','free']);});
 it('go with the key once the hour is nearly used, and without it after the reset',async()=>{
  vi.useFakeTimers({toFake:['Date']});const s=site(25);
  expect((await take(s)).keyed).toBe(false);expect(await take(s)).toEqual({keyed:true,status:200});expect((await take(s)).keyed).toBe(true);
  vi.setSystemTime(Date.now()+601_000);expect((await take(s)).keyed).toBe(false);
  expect(s.asked).toEqual(['free','key','key','free']);
 });
 it('never send the key to the host that stores the files',async()=>{const s=site(0);await take(s);await take(s);expect(s.files).toEqual([null,null]);});
 it('retry with the key at once when refused without it',async()=>{const s=site('over');expect(await take(s)).toEqual({keyed:true,status:200});expect(s.asked).toEqual(['free','key']);});
 it.each([401,429])('fall back when the key is refused (%s), and leave it alone for an hour',async status=>{
  const s=site(3,status);await take(s);expect(await take(s)).toEqual({keyed:false,status:200});expect(await take(s)).toEqual({keyed:false,status:200});
  expect(s.asked).toEqual(['free','key','free','free']);
 });
 it('without a key everything stays as before',async()=>{vi.stubEnv('THESUBTITLEDB_API_KEY','');const s=site(0);await take(s);await take(s);expect(s.asked).toEqual(['free','free']);expect((await take(site('over'))).status).toBe(429);});
 it('a keyed file loses only its marks',()=>{expect(withoutKeyMarks('مرحبا\u200b بكم\u2060 \u200fنعم می\u200cروم')).toBe('مرحبا بكم \u200fنعم می\u200cروم');});
});
