import { mkdtempSync, rmSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { RecentPlayback } from '../src/recent-playback.js';
import { LibraryMetadata } from '../src/library-metadata.js';
import { loadConfig } from '../src/config.js';

const owner='a'.repeat(32),other='b'.repeat(32),dirs:string[]=[];
afterEach(()=>dirs.splice(0).forEach(dir=>rmSync(dir,{recursive:true,force:true})));
const config=loadConfig({PUBLIC_MODE:'true'});
const metadata=()=>{
 const m=new LibraryMetadata({});
 vi.spyOn(m,'resolve').mockImplementation(async input=>({id:input.mediaId||'tt99',tmdbId:input.mediaId==='tt1'?1:99,type:input.mediaType as 'movie'|'series',title:input.mediaId||'TorBox movie'}));
 return m;
};
it('persists private latest episodes while dropping signed URLs and previous episodes of the same title',()=>{
 const dir=mkdtempSync(join(tmpdir(),'subsyncer-recent-'));dirs.push(dir);
 const recent=new RecentPlayback(dir);
 recent.record(owner,'series','tt1:1:1',{filename:'folder/Example.S01E01.mkv',videoHash:'abcd'});
 recent.record(owner,'series','tt1:1:3',{filename:'folder/Example.S01E03.mkv'});
 recent.record(other,'movie','tt2',{filename:'Other.mkv'});
 const restored=new RecentPlayback(dir);
 expect(restored.entries(owner)).toHaveLength(1);expect(restored.entries(owner)[0]!.mediaId).toBe('tt1:1:3');
 expect(restored.entries(other)[0]!.mediaId).toBe('tt2');
 expect(restored.entries('instance')).toEqual([]);
 const disk=readdirSync(dir).filter(f=>f.endsWith('.bin')).map(f=>readFileSync(join(dir,f)).toString()).join('');
 expect(disk).not.toContain('Example.S01E03');expect(disk).not.toContain(owner);
});
it('combines movie and series entries and preserves played episodes ahead of TorBox season packs',async()=>{
 const recent=new RecentPlayback();
 recent.record(owner,'series','tt1:2:4',{filename:'Example.S02E04.mkv'});
 recent.record(owner,'movie','tt2',{filename:'Movie.mkv'});
 const m=metadata();vi.mocked(m.resolve).mockImplementation(async input=>({id:input.mediaId||'tt1',type:input.mediaType as 'movie'|'series',title:input.mediaId||'Example'}));
 const result=await recent.list(owner,config,m,'en',async()=>[{name:'Example.S02E01.mkv',at:Date.now()}]);
 expect(result.items).toHaveLength(2);expect(result.items.find(i=>i.media.id==='tt1')).toMatchObject({season:2,episode:4,source:'addon'});
 expect(result.items.some(i=>i.media.type==='movie')).toBe(true);
 expect(JSON.stringify(result)).not.toContain(owner);
});
it('keeps addon history when TorBox is unavailable and labels unplayed account entries accurately',async()=>{
 const recent=new RecentPlayback();recent.record(owner,'movie','tt2',{filename:'Movie.mkv'});
 const result=await recent.list(owner,config,metadata(),'ar',async()=>{throw Error('offline');});
 expect(result.torboxUnavailable).toBe(true);expect(result.items).toHaveLength(1);
 const account=await new RecentPlayback().list(owner,config,metadata(),'en',async()=>[{name:'Show.S03E07.1080p.mkv',at:100}]);
 expect(account.items[0]).toMatchObject({season:3,episode:7,source:'torbox'});
});

it('records subtitle-only addon requests without TorBox or video details and selects the latest episode',async()=>{
 const recent=new RecentPlayback();
 recent.record(owner,'series','tt1:2:6',{});
 recent.record(owner,'series','tt1:2:7',{});
 recent.record(owner,'movie','tt2',{});
 recent.record('instance','movie','tt3',{});
 recent.record(other,'movie','tt4',{});
 const result=await recent.list(owner,config,metadata(),'en',async()=>[]);
 expect(result.torboxUnavailable).toBe(false);
 expect(result.items).toHaveLength(2);
 expect(result.items.find(i=>i.media.id==='tt1')).toMatchObject({season:2,episode:7,source:'addon'});
 expect(result.items.some(i=>i.media.id==='tt4')).toBe(false);
 expect(recent.entries('instance')).toEqual([]);
});
