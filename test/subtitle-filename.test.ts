import {it,expect} from 'vitest';
import {compactSubtitleFilename,subtitleDisposition,syncQuality,SYNC_RESOLUTIONS} from '../src/subtitle-filename.js';
it('selects one matching release from a provider alias list and removes codec and audio details',()=>{
 const release='Coyote.Vs.Acme.2026.720p.WEB.H264-JFF / Coyote.Vs.Acme.2026.1080p.AMZN.WEB-DL.DDP5.1.Atmos.H.264-BYNDR / Coyote.Vs.Acme.2026.2160p.AMZN.WEB-DL.DDP5.1.Atmos.H.265-BYNDR';
 expect(compactSubtitleFilename(release,{title:'Coyote vs. Acme',targetFilename:'Coyote vs Acme 2026 2160p iT WEB-DL DDP5 1 Atmos DV HDR H 265-BYNDR.mkv'})).toBe('Coyote.vs.Acme.2026.2160p.WEB-DL-BYNDR.srt');
});
it('retains episode identity and the release group',()=>{
 expect(compactSubtitleFilename('Show.S01E02.1080p.WEB-DL.DDP5.1.H.264-FLUX.mkv')).toBe('Show.S01E02.1080p.WEB-DL-FLUX.srt');
 expect(syncQuality('Movie.UHD.WEB.mkv')).toBe('2160p');expect(syncQuality('Movie.720p.WEB.mkv')).toBe('720p');expect(syncQuality('Old.Show.mkv')).toBe('unknown');
 for(const resolution of SYNC_RESOLUTIONS)expect(syncQuality('Show.'+resolution+'.mkv')).toBe(resolution);
 expect(syncQuality('Movie.4320p.mkv')).toBe('unknown');expect(syncQuality('Movie.8K.mkv')).toBe('unknown');
});
it('keeps unicode filenames safe in HTTP headers',()=>{
 expect(subtitleDisposition('فيلم.2160p.WEB-DL.srt')).toMatch(/^attachment; filename="[\x20-\x7e]+"; filename\*=UTF-8''%/);
});
