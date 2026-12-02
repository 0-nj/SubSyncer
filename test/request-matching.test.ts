import {it,expect} from 'vitest';
import {requestReleaseMatch,requestedFilename,sameRequestedEpisode} from '../src/request-matching.js';
it('normalizes resolution and codec aliases, prioritizes source/group and separates exact from closest releases',()=>{
 const request={specs:{resolution:'2160p',source:'Blu-ray',codec:'x265',group:'NTb'}};
 expect(requestReleaseMatch(request,'Movie.4K.BluRay.HEVC-NTb.srt')).toEqual({score:100,match:'exact'});
 const sameSource=requestReleaseMatch(request,'Movie.1080p.BluRay.x264-NTb');
 const sameResolution=requestReleaseMatch(request,'Movie.2160p.WEB-DL.x265-Other');
 expect(sameSource.match).toBe('closest');expect(sameSource.score).toBeGreaterThan(sameResolution.score);
 expect(requestReleaseMatch(request,'Movie')).toEqual({score:0,match:'closest'});
 expect(requestReleaseMatch({release:'Movie.1080p.WEB-DL.mkv'},'Movie.1080p.WEB-DL.srt').match).toBe('exact');
});
it('builds a provider filename hint and rejects explicitly wrong episodes while retaining unspecified releases',()=>{
 const request={title:'Breaking Bad',season:1,episode:2,specs:{resolution:'1080p',source:'Blu-ray',codec:'x265'}};
 expect(requestedFilename(request)).toBe('Breaking.Bad.S01E02.1080p.Blu-ray.x265');
 expect(requestedFilename({...request,specs:{...request.specs,group:'FLUX'}})).toBe('Breaking.Bad.S01E02.1080p.Blu-ray.x265-FLUX');
 expect(sameRequestedEpisode(request,'Breaking.Bad.S01E02.1080p')).toBe(true);
 expect(sameRequestedEpisode(request,'Breaking.Bad.1x02.1080p')).toBe(true);
 expect(sameRequestedEpisode(request,'Breaking.Bad.S01E03.1080p')).toBe(false);
 expect(sameRequestedEpisode(request,'Breaking.Bad.S02E02.1080p')).toBe(false);
 expect(sameRequestedEpisode(request,'Breaking.Bad.1080p')).toBe(true);
});
