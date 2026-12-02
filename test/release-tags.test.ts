import {it,expect} from 'vitest';
import {releaseTags} from '../src/release-tags.js';
it('extracts accurate source, resolution, video, audio, bit depth and release-group tags',async()=>{
 const tags=await releaseTags('Masters.Of.The.Universe.2026.INTERNAL.720p.10bit.HDRip.2CH.X265.HEVC-PSA.srt');
 expect(tags).toEqual(expect.arrayContaining([{kind:'source',label:'HDRip'},{kind:'resolution',label:'720p'},{kind:'video',label:'x265 / HEVC'},{kind:'depth',label:'10-bit'},{kind:'group',label:'PSA'}]));
 expect(tags.some(t=>t.kind==='audio')).toBe(false);
 const other=await releaseTags('Masters.2026.1080p.WEBRip.x264.AAC-GROUP.srt');expect(other).toContainEqual({kind:'source',label:'WEBRip'});expect(other).toContainEqual({kind:'audio',label:'AAC'});
});
it('does not mistake an anime file checksum for an AAC codec',async()=>{
 expect(await releaseTags('[sam] Vinland Saga - 03 [BD 1080p FLAC] [AAC21E9E].mkv')).toContainEqual({kind:'audio',label:'FLAC'});
 expect((await releaseTags('[sam] Vinland Saga - 03 [1080p] [AAC21E9E].mkv')).some(t=>t.kind==='audio')).toBe(false);
});
