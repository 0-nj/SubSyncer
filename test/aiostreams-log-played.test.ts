import {afterEach,describe,expect,it} from 'vitest';
import {aioLogsConfig,aioPlayedFile,importedIds,parseChainLabel,playedInstead,type LogRecord} from '../src/video-sync/aio-logs.js';

// AIOStreams nightly 2026-12-14 log lines (module server / failover), as GET /api/v1/dashboard/logs returns them.
const CLICKED='Forrest.Gump.1994.UHD.BluRay.2160p.TrueHD.Atmos.7.1.DV.HEVC.REMUX-FraMeSToR.mkv';
const OTHER='Форрест Гамп - Forrest Gump (1994) UHD BDRemux CEE 2160p HDR Dolby Vision - prodigy1201.mkv';
const NOW=Date.parse('2026-12-14T05:22:00Z');
let seq=100;
const rec=(at:number,entry:object):LogRecord=>({seq:++seq,ts:at,line:JSON.stringify({level:'info',time:new Date(at).toISOString(),...entry})});
const chain=(at:number,first=CLICKED)=>rec(at,{module:'server',attempts:3,parallel:2,clickedType:'debrid',msg:'resolving failover chain',
 chain:[`${first} (debrid via TorBox, clicked)`,`  ↳ ${first} (external debrid via TorBox, variant)`,`${OTHER} (debrid via TorBox)`]});
const succeeded=(at:number,label:string)=>rec(at,{module:'failover',attempt:1,label,msg:'failover succeeded on a lower-priority attempt'});

describe('AIOStreams failover from its log',()=>{
 it('reads a chain label',()=>{
  expect(parseChainLabel(`${CLICKED} (debrid via TorBox, clicked)`)).toEqual({name:CLICKED,kind:'debrid',service:'TorBox',clicked:true});
  expect(parseChainLabel('  ↳ Fargo.1996.REMUX-FraMeSToR (usenet via AIOStreams, variant)')).toEqual({name:'Fargo.1996.REMUX-FraMeSToR',kind:'usenet',service:'AIOStreams',clicked:false});
  expect(parseChainLabel(`${OTHER} (external debrid via TorBox)`)).toMatchObject({name:OTHER,kind:'external debrid'});
  expect(parseChainLabel('no label')).toBeUndefined();
 });
 it('names the file that played when the clicked one failed, through repeated chains of one play',()=>{
  const log=[chain(NOW-60_000),chain(NOW-59_000),succeeded(NOW-50_000,`${OTHER} (debrid via TorBox)`),chain(NOW-49_000),chain(NOW-48_000)];
  expect(playedInstead(log,CLICKED,NOW)).toEqual({name:OTHER,kind:'debrid',service:'TorBox',clicked:false});
  // live 05:21: the chain just before the success had another backup in it, and later chains dropped it again
  const varied=[chain(NOW-60_000),rec(NOW-55_000,{module:'server',msg:'resolving failover chain',chain:[`${CLICKED} (debrid via TorBox, clicked)`,`${OTHER} (debrid via TorBox)`,'Forrest.Gump.1994.MULTi.2160p-DENDA.mkv (debrid via TorBox)']}),
   succeeded(NOW-50_000,`${OTHER} (debrid via TorBox)`),chain(NOW-49_000)];
  expect(playedInstead(varied,CLICKED,NOW)?.name).toBe(OTHER);
  // the player may name the release without the extension
  expect(playedInstead(log,CLICKED.replace(/\.mkv$/,''),NOW)?.name).toBe(OTHER);
 });
 it('works the same for any service of the chain: Real-Debrid, AllDebrid, Usenet',()=>{
  for(const service of ['Real-Debrid','AllDebrid','AIOStreams']){
   const kind=service==='AIOStreams'?'usenet':'debrid';
   const log=[rec(NOW-60_000,{module:'server',msg:'resolving failover chain',chain:[`${CLICKED} (${kind} via ${service}, clicked)`,`${OTHER} (${kind} via ${service})`]}),succeeded(NOW-50_000,`${OTHER} (${kind} via ${service})`)];
   expect(playedInstead(log,CLICKED,NOW)).toEqual({name:OTHER,kind,service,clicked:false});
  }
 });
 it('lists the releases the engine imported in the play window, latest first',()=>{
  const imp=(at:number,id:string)=>rec(at,{module:'engine',msg:`release ${id} imported in 152 ms`});
  const a='28aa0bac70a8'+'0'.repeat(28),b='3f2e56d5'+'1'.repeat(32);
  expect(importedIds([imp(NOW-11*60_000,'9'.repeat(40)),imp(NOW-60_000,b),imp(NOW-30_000,a),imp(NOW-20_000,b),imp(NOW+5_000,'8'.repeat(40)),rec(NOW-1,{msg:'release x imported'})],NOW)).toEqual([b,a]);
 });
 it('changes nothing when the clicked file played, or the same file played another way',()=>{
  expect(playedInstead([chain(NOW-60_000),chain(NOW-59_000)],CLICKED,NOW)).toBeUndefined();
  expect(playedInstead([chain(NOW-60_000),succeeded(NOW-59_000,`${CLICKED} (external debrid via TorBox, variant)`)],CLICKED,NOW)).toBeUndefined();
 });
 it('ignores other files\' chains, successes outside the chain, and plays older than the window',()=>{
  const elsewhere=[chain(NOW-60_000,'Some.Other.Film.2020.mkv'),succeeded(NOW-59_000,`${OTHER} (debrid via TorBox)`)];
  expect(playedInstead(elsewhere,CLICKED,NOW)).toBeUndefined();
  expect(playedInstead([chain(NOW-60_000),succeeded(NOW-59_000,'Unrelated.mkv (debrid via TorBox)')],CLICKED,NOW)).toBeUndefined();
  expect(playedInstead([chain(NOW-11*60_000),succeeded(NOW-11*60_000+1000,`${OTHER} (debrid via TorBox)`)],CLICKED,NOW)).toBeUndefined();
  // lines after the moment asked about (a later play of the same file with another chain) do not undo the answer
  const later=[chain(NOW-60_000),succeeded(NOW-50_000,`${OTHER} (debrid via TorBox)`),chain(NOW+60_000,CLICKED)];
  expect(playedInstead(later,CLICKED,NOW)?.name).toBe(OTHER);
 });
});

describe('reading the log',()=>{
 const config={origin:'http://aio.local:3000',user:'admin',pass:'secret'};
 const log=()=>[chain(NOW-60_000),succeeded(NOW-50_000,`${OTHER} (debrid via TorBox)`)];
 let logins=0,reads=0;
 const fake=(expire=false)=>(async(url:string|URL|Request,init?:RequestInit)=>{
  const u=new URL(String(url));
  expect(u.origin).toBe(config.origin);expect(init?.redirect).toBe('manual');
  if(u.pathname==='/api/v1/auth/login'){logins++;expect(JSON.parse(String(init?.body))).toMatchObject({username:expect.stringMatching(/^admin/),password:'secret'});return new Response('{}',{status:200,headers:{'set-cookie':`aiostreams.session=s${logins}; Path=/; HttpOnly`}});}
  expect(u.pathname).toBe('/api/v1/dashboard/logs');reads++;
  if(expire&&reads===1)return new Response('{}',{status:401});
  expect((init?.headers as Record<string,string>).cookie).toMatch(/^aiostreams\.session=s\d$/);
  return Response.json({success:true,data:{logs:log()}});
}) as typeof fetch;
 afterEach(()=>{for(const k of ['AIOSTREAMS_LOGS_URL','AIOSTREAMS_LOGS_USER','AIOSTREAMS_LOGS_PASS','SELF_HOST_FEATURES'])delete process.env[k];});
 it('replaces the clicked file\'s details with the played file\'s; size and hash belonged to the clicked row',async()=>{
  const extras={filename:CLICKED,videoSize:80_000_000_000,videoHash:'0123456789abcdef'};
  expect(await aioPlayedFile(extras,{fetch:fake(),config,now:NOW})).toEqual({filename:OTHER});
 });
 it('signs in again once when the session expired, and keeps the request as it was when the log cannot be read',async()=>{
  logins=0;reads=0;
  expect(await aioPlayedFile({filename:CLICKED},{fetch:fake(true),config:{...config,user:'admin2'},now:NOW})).toEqual({filename:OTHER});
  expect(logins).toBe(2);
  const down=(async()=>{throw Error('connect ECONNREFUSED');}) as typeof fetch;
  expect(await aioPlayedFile({filename:CLICKED,videoSize:5},{fetch:down,config:{...config,user:'admin3'},now:NOW})).toEqual({filename:CLICKED,videoSize:5});
 });
 it('is off unless the owner sets all three, and when self-host features are locked',()=>{
  expect(aioLogsConfig()).toBeUndefined();
  Object.assign(process.env,{AIOSTREAMS_LOGS_URL:'http://aiostreams:3000/',AIOSTREAMS_LOGS_USER:'admin',AIOSTREAMS_LOGS_PASS:'secret'});
  expect(aioLogsConfig()).toEqual({origin:'http://aiostreams:3000',user:'admin',pass:'secret'});
  process.env.AIOSTREAMS_LOGS_URL='http://u:p@aiostreams:3000';expect(aioLogsConfig()).toBeUndefined();
  process.env.AIOSTREAMS_LOGS_URL='http://aiostreams:3000';process.env.SELF_HOST_FEATURES='false';expect(aioLogsConfig()).toBeUndefined();
 });
});
