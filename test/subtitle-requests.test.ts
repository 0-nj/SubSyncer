import {afterEach,describe,expect,it,vi} from 'vitest';
import {mkdtemp,readFile,writeFile,rm,stat} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {SubtitleRequests,SubtitleRequestError,requestTarget} from '../src/subtitle-requests.js';
import type {AIArtifact} from '../src/ai/types.js';

const owner='a'.repeat(32),other='b'.repeat(32),dirs:string[]=[];
afterEach(async()=>{await Promise.all(dirs.splice(0).map(dir=>rm(dir,{recursive:true,force:true})));});
async function fixture(max=1000){const dir=await mkdtemp(join(tmpdir(),'subsyncer-requests-'));dirs.push(dir);return {dir,store:new SubtitleRequests(dir,max)};}
const movie={type:'movie' as const,title:'Canonical movie',poster:'https://image.tmdb.org/t/p/w500/poster.jpg'};
const artifact=(fields:Partial<AIArtifact>={}):AIArtifact=>({id:'c'.repeat(32),key:'secret-key',scopeHash:'secret-scope',contentHash:'hash',timingHash:'hash',srt:'subtitle',createdAt:Date.now(),provider:'gemini',model:'test',sourceLanguage:'en',targetLanguage:'ar',public:true,metadata:{mediaId:'tt123',mediaType:'movie',release:'WEB.1080p'},cueCount:1,cacheHit:false,...fields});

describe('persistent subtitle requests',()=>{
 it('keeps each request in the requester’s subtitle language: board, duplicates and answers',async()=>{
  const {store,dir}=await fixture(),target=requestTarget({mediaId:'tt123',type:'movie'});
  const arabic=store.create(owner,target,movie,'ar').request,french=store.create(other,target,movie,'fr');
  expect(arabic.language).toBe('ar');expect(french.created).toBe(true);expect(french.request.language).toBe('fr');
  expect(store.create(other,target,movie,'ar').created).toBe(false);
  expect(store.list('public','',{language:'ar'}).map(r=>r.id)).toEqual([arabic.id]);
  expect(store.list('public','',{language:'fr'}).map(r=>r.id)).toEqual([french.request.id]);
  expect(store.list('public')).toHaveLength(2);
  expect(()=>store.fulfill(other,arabic.id,artifact({targetLanguage:'fr',metadata:{mediaId:'tt123',mediaType:'movie'}}))).toThrow('requested language');
  expect(store.fulfill(other,arabic.id,artifact({metadata:{mediaId:'tt123',mediaType:'movie'}})).status).toBe('fulfilled');
  // records saved before the field existed are Arabic
  const file=join(dir,'requests.json'),saved=JSON.parse(await readFile(file,'utf8'));for(const r of saved.items)delete r.language;await writeFile(file,JSON.stringify(saved));
  expect(new SubtitleRequests(dir).list('public','',{language:'ar'})).toHaveLength(1);
  expect(new SubtitleRequests(dir).get(french.request.id).language).toBe('ar');
 });
 it('persists release tags, separates different preferences and marks a closest fulfillment honestly',async()=>{
  const {store,dir}=await fixture(),target=requestTarget({mediaId:'tt123',type:'movie',specs:{resolution:'1080p',source:'Blu-ray',codec:'x265'}});
  const first=store.create(owner,target,movie).request;
  expect(store.create(owner,target,movie).created).toBe(false);
  expect(store.create(owner,{...target,specs:{resolution:'2160p'}},movie).created).toBe(true);
  expect(new SubtitleRequests(dir).get(first.id).specs).toEqual(target.specs);
  expect(store.fulfill(other,first.id,artifact({metadata:{mediaId:'tt123',mediaType:'movie',release:'Movie.720p.WEB-DL.x264'}}))).toMatchObject({status:'fulfilled',match:'closest'});
  for(const specs of [{resolution:'8k'},{source:'Bad'},{codec:'Bad'},{group:'<script>'},{secret:'key'},[],null])expect(()=>requestTarget({mediaId:'tt123',type:'movie',specs})).toThrow('valid release');
 });
 it('permits explicit closest-release completion while still rejecting the wrong movie or episode',async()=>{
  const {store}=await fixture(),target={mediaId:'tt123:1:2',type:'series' as const,season:1,episode:2,release:'Series.S01E02.1080p.BluRay'},id=store.create(owner,target,{type:'series',title:'Series'}).request.id;
  const metadata={mediaId:target.mediaId,mediaType:'series' as const,release:'Series.S01E02.720p.WEB-DL'};
  expect(()=>store.fulfill(other,id,artifact({metadata}))).toThrow('must match');
  expect(()=>store.fulfill(other,id,artifact({metadata:{...metadata,release:'Series.S01E03.720p.WEB-DL'}}),true)).toThrow('must match');
  expect(()=>store.fulfill(other,id,artifact({metadata:{...metadata,mediaId:'tt999:1:2'}}),true)).toThrow('must match');
  // Only the requester may accept a closest release; a helper's request for it is treated as exact.
  expect(()=>store.fulfill(other,id,artifact({metadata}),true)).toThrow('must match');
  expect(store.fulfill(owner,id,artifact({metadata}),true)).toMatchObject({status:'fulfilled',match:'closest'});
 });
 it('persists canonical public fields, hashes ownership and deduplicates shared targets and follows the request across installations',async()=>{
  const {store,dir}=await fixture(),target=requestTarget({mediaId:'tt123',type:'movie',release:' WEB.1080p ',title:'Spoofed title',apiKey:'secret-key'});
  const first=store.create(owner,target,movie),duplicate=store.create(owner,{...target,release:'web.1080p'},movie);
  expect(first.created).toBe(true);expect(duplicate.created).toBe(false);expect(duplicate.request.id).toBe(first.request.id);
  const saved=await readFile(join(dir,'requests.json'),'utf8');expect(saved).not.toContain(owner);expect(saved).not.toContain('secret-key');expect(saved).not.toContain('Spoofed title');
  expect((await stat(join(dir,'requests.json'))).mode&0o777).toBe(0o600);
  const restarted=new SubtitleRequests(dir);expect(restarted.list('mine',owner)).toEqual([first.request]);expect(restarted.list('mine',other)).toEqual([]);
  const publicResult=restarted.list('public');expect(publicResult[0]).toMatchObject({title:'Canonical movie',isMine:false,status:'open'});expect(JSON.stringify(publicResult)).not.toContain('ownerHash');
  const shared=store.create(other,target,movie);expect(shared.created).toBe(false);expect(shared.request.id).toBe(first.request.id);expect(shared.request.isFollowing).toBe(true);expect(shared.request.isMine).toBe(false);expect(store.list('public')).toHaveLength(1);
 });
 it('restricts cancellation to the owner and hides cancelled requests from the public board',async()=>{
  const {store}=await fixture(),id=store.create(owner,{mediaId:'tt123',type:'movie'},movie).request.id;
  expect(()=>store.cancel(other,id)).toThrow('Only the requester');expect(store.get(id).status).toBe('open');
  expect(store.cancel(owner,id)).toMatchObject({status:'cancelled',isMine:true});expect(store.list('public')).toEqual([]);expect(store.list('mine',owner)[0]?.status).toBe('cancelled');
  expect(store.create(owner,{mediaId:'tt123',type:'movie'},movie).created).toBe(true);
 });
 it('requires public artifacts matching the exact target and release before exposing a download',async()=>{
  const {store,dir}=await fixture(),id=store.create(owner,{mediaId:'tt123',type:'movie',release:'WEB.1080p'},movie).request.id;
  for(const item of [null,artifact({public:false})])expect(()=>store.fulfill(other,id,item)).toThrow('existing public');
  for(const metadata of [{mediaId:'tt999',mediaType:'movie' as const,release:'WEB.1080p'},{mediaId:'tt123',mediaType:'series' as const,release:'WEB.1080p'},{mediaId:'tt123',mediaType:'movie' as const,release:'BluRay.2160p'}])expect(()=>store.fulfill(other,id,artifact({metadata}))).toThrow('must match');
  expect(store.get(id).downloadUrl).toBeUndefined();
  expect(store.fulfill(other,id,artifact())).toMatchObject({status:'fulfilled',downloadUrl:'/ai/download/'+artifact().id+'.srt',isMine:false});
  expect(new SubtitleRequests(dir).list('public')).toEqual([]);expect(new SubtitleRequests(dir).list('mine',owner)[0]?.downloadUrl).toBe('/ai/download/'+artifact().id+'.srt');
  expect(()=>store.cancel(owner,id)).toThrow('already been fulfilled');expect(()=>store.fulfill(other,id,artifact({id:'d'.repeat(32)}))).toThrow('already been fulfilled');
  expect(()=>store.fulfill('',id,artifact())).toThrow('save your installation');
 });
 it('requires specific series episodes and rejects contradictory artifact episode metadata',async()=>{
  const {store}=await fixture(),id=store.create(owner,requestTarget({mediaId:'tt123:2:3',type:'series'}),{type:'series',title:'Series'}).request.id;
  expect(store.get(id)).toMatchObject({season:2,episode:3});
  for(const metadata of [{mediaId:'tt123:2:4',mediaType:'series' as const},{mediaId:'tt123:2:3',mediaType:'series' as const,season:1,episode:3}])expect(()=>store.fulfill(other,id,artifact({metadata}))).toThrow('must match');
  expect(store.fulfill(other,id,artifact({metadata:{mediaId:'tt123:2:3',mediaType:'series',season:2,episode:3}})).status).toBe('fulfilled');
 });
 it('matches uploaded subtitle filenames from artifact titles when release metadata is absent',async()=>{
  const {store}=await fixture(),filename='Series.S02E03.WEB-DL.1080p.srt';
  const id=store.create(owner,requestTarget({mediaId:'tt123:2:3',type:'series',release:filename}),{type:'series',title:'Series'}).request.id;
  const metadata={mediaId:'tt123:2:3',mediaType:'series' as const,season:2,episode:3};
  expect(()=>store.fulfill(other,id,artifact({metadata:{...metadata,title:'Series.S02E03.BluRay.1080p.srt'}}))).toThrow('must match');
  expect(()=>store.fulfill(other,id,artifact({metadata:{...metadata,title:filename,release:'Different.release.srt'}}))).toThrow('must match');
  expect(()=>store.fulfill(other,id,artifact({metadata:{...metadata,mediaId:'tt123:2:4',title:filename}}))).toThrow('must match');
  expect(store.get(id).downloadUrl).toBeUndefined();
  expect(store.fulfill(other,id,artifact({metadata:{...metadata,title:'  series.s02e03.web-dl.1080p.srt  '}}))).toMatchObject({status:'fulfilled',downloadUrl:'/ai/download/'+artifact().id+'.srt'});
 });
 it('bounds storage without silently dropping open requests and reclaims completed records',async()=>{
  const {store}=await fixture(2),first=store.create(owner,{mediaId:'tt123',type:'movie'},movie);
  store.create(owner,{mediaId:'tt456',type:'movie'},movie);
  try{store.create(owner,{mediaId:'tt789',type:'movie'},movie);throw Error('Expected full board');}catch(error){expect(error).toBeInstanceOf(SubtitleRequestError);expect((error as SubtitleRequestError).status).toBe(409);}
  expect(store.list('public')).toHaveLength(2);store.cancel(owner,first.request.id);store.create(owner,{mediaId:'tt789',type:'movie'},movie);expect(store.list('mine',owner)).toHaveLength(2);
 });
 it('validates targets and reports unreadable stores without returning file contents',async()=>{
  for(const target of [{type:'series',mediaId:'tt123'},{type:'movie',mediaId:'tt123:1:2'},{type:'series',mediaId:'tt123:0:2'},{type:'movie',mediaId:'https://private.example'},{type:'movie',mediaId:'tt123',release:'x'.repeat(241)}])expect(()=>requestTarget(target)).toThrow();
  const {store,dir}=await fixture();await writeFile(join(dir,'requests.json'),'private-key');expect(()=>store.list('public')).toThrow(/^Subtitle requests are unavailable; try again later$/);
 });
});

describe('request board limits',()=>{
 it('caps open requests per installation, merges release spellings and expires unanswered requests',async()=>{
  const {store}=await fixture();
  const first=store.create(owner,{mediaId:'tt100',type:'movie',release:'Movie.2024.WEB-DL'},{type:'movie',title:'Movie'});
  expect(store.create(other,{mediaId:'tt100',type:'movie',release:'movie 2024 web dl'},{type:'movie',title:'Movie'})).toMatchObject({created:false,request:{id:first.request.id}});
  for(let i=1;i<20;i++)store.create(owner,{mediaId:'tt'+(200+i),type:'movie'},{type:'movie',title:'Movie '+i});
  expect(()=>store.create(owner,{mediaId:'tt999',type:'movie'},{type:'movie',title:'One too many'})).toThrow('too many open requests');
  vi.useFakeTimers();vi.setSystemTime(Date.now()+61*86400000);
  try{
   expect(store.list('public')).toEqual([]);
   expect(store.create(owner,{mediaId:'tt999',type:'movie'},{type:'movie',title:'After expiry'}).created).toBe(true);
  }finally{vi.useRealTimers();}
 });
});
