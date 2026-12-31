import { expect, test } from 'vitest';
import { anidbTarget, isAnimeImdb } from '../src/animetosho.js';
// The bundled Fribb lists as of 2026-12-31: seasons that started since October, and films marked as films
// (the list writes MOVIE; the older bundle filed them all under "other", so a film beside other entries was not found).
test('seasons new to the anime list are known',()=>{
 expect(anidbTarget('series','tt14061838',2,3)).toEqual({aid:18207,kind:'episode',episode:3});
 expect(anidbTarget('series','tt4508902',3,13)).toEqual({aid:19799,kind:'episode',episode:1});
 expect(isAnimeImdb('tt45120312')).toBe(true);
});
test('a film is found, alone or beside other entries',()=>{
 expect(anidbTarget('movie','tt0245429')).toEqual({aid:112,kind:'movie'});
 expect(anidbTarget('movie','tt1000946')).toEqual({aid:694,kind:'movie'});
});
test('long runs stay long runs',()=>{
 expect(anidbTarget('series','tt0388629',13,2)?.kind).toBe('running');
});
test('a season in two halves: each episode under its own half',()=>{
 expect(anidbTarget('series','tt17069148',1,11)).toEqual({aid:18654,kind:'episode',episode:11});
 expect(anidbTarget('series','tt17069148',1,12)).toEqual({aid:18984,kind:'episode',episode:1});
 expect(anidbTarget('series','tt4508902',3,12)).toEqual({aid:17576,kind:'episode',episode:12});
});
