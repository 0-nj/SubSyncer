import {afterEach,expect,it,vi} from 'vitest';
import {WyzieFallback,WYZIE_VIEWER_DAILY} from '../src/wyzie-fallback.js';

// The operator Wyzie key: a daily ceiling across all installs, and a bucket per viewer address, beside the per-install one.
const key='wyzie-private-test-key-12345';
const subtitle='1\n00:00:01,000 --> 00:00:03,000\nمرحبا\n\n2\n00:00:05,000 --> 00:00:07,000\nكيف حالك؟\n';
const ai={id:'ai-ar',language:'ar',source:'ai',ai:true,url:'https://sub.wyzie.io/translate?id=tt1&target=Arabic&tk=private'};
const owner=(i:number)=>String(i).padStart(32,'o');
const token=(row:{url:string})=>new URL(row.url).pathname.split('/')[2]!.replace('.srt','');
afterEach(()=>{vi.unstubAllEnvs();});
function setup(){
 const network=vi.fn<typeof fetch>(async url=>String(url).includes('/search?')?Response.json([ai]):new Response(subtitle));
 const service=new WyzieFallback({fetch:network});service.setKey(key);
 return {service,network,search:(who:string,id:string,viewer?:string)=>service.search(who,'movie',id,'https://subs.example',Date.now()+10000,viewer)};
}
it('stops every install once WYZIE_TOTAL_DAILY_CREDITS is spent',async()=>{
 vi.stubEnv('WYZIE_TOTAL_DAILY_CREDITS','3');
 const f=setup();
 for(let i=0;i<3;i++)await f.search(owner(i),'tt'+(100+i),'198.51.100.'+i);
 await expect(f.search(owner(9),'tt200','198.51.100.9')).rejects.toMatchObject({code:'wyzie_daily_limit'});
 expect(f.network).toHaveBeenCalledTimes(3);
});
it('one viewer address cannot spend more than its own bucket by spreading over many installs',async()=>{
 const f=setup();
 for(let i=0;i<WYZIE_VIEWER_DAILY;i++)await f.search(owner(i),'tt'+(1000+i),'203.0.113.7');
 await expect(f.search(owner(500),'tt5000','203.0.113.7')).rejects.toMatchObject({code:'wyzie_daily_limit'});
 // Another viewer, and the same installs, are unaffected.
 await expect(f.search(owner(500),'tt5001','203.0.113.8')).resolves.toBeDefined();
});
it('an AI translation charges the listing viewer, and is not offered once that viewer has no room',async()=>{
 const f=setup();
 const first=(await f.search(owner(1),'tt1','203.0.113.7')).ai!;
 await f.service.download(token(first));
 const second=(await f.search(owner(2),'tt2','203.0.113.7')).ai!;
 await f.service.download(token(second));
 // 2 searches + 2 translations = 52 of 60: a third install from the same address gets no AI row.
 expect((await f.search(owner(3),'tt3','203.0.113.7')).ai).toBeNull();
 expect((await f.search(owner(4),'tt4','203.0.113.8')).ai).not.toBeNull();
});
it('without a viewer subject the install and total buckets still apply (unchanged callers)',async()=>{
 const f=setup();
 await f.search(owner(1),'tt1');
 expect(f.service.remaining(owner(1))).toBe(29);
});
