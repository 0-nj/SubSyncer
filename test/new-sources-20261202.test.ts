import { describe, expect, it } from 'vitest';
import { moviesubtitlesRows, moviesubtitlesTitle } from '../src/moviesubtitles.js';
import { pickerLink, subtitulamosVersions } from '../src/subtitulamos.js';
import { altyazidbRows } from '../src/altyazidb.js';

describe('Moviesubtitles.org', () => {
  it('reads titles with a trailing article and rows with flag languages', () => {
    expect(moviesubtitlesTitle('Shawshank Redemption, The (1994)')).toEqual({ title: 'The Shawshank Redemption', year: 1994 });
    const row = (id: number, flag: string, name: string) => `<tr><td><a href="/subtitle-${id}.html" title="x"><div class="subtitle">\n<div style="margin-bottom:0.5em"><img src="images/flags/${flag}.gif" width="18" height="12" alt="${flag}" border=0 hspace=4><b>${name}</b>`;
    const html = row(28, 'es', 'Shawshank Redemption, The 1994 spanish subtitles (DVDRip)') + row(19874, 'br', 'Shawshank Redemption, The 1994 brazilian subtitles (KLAXXON)') + row(5, 'gr', 'X greek subtitles (BluRay.x264)');
    expect(moviesubtitlesRows(html)).toEqual([{ id: '28', language: 'es', release: 'DVDRip' }, { id: '19874', language: 'pt-br', release: 'KLAXXON' }, { id: '5', language: 'el', release: 'BluRay.x264' }]);
  });
});

describe('Subtitulamos', () => {
  const page = `<div id="season-choices" class="choices"> <a href="/episodes/2161/westworld-2x01-journey" class="choice ">2</a> <a href="/episodes/9424/westworld-4x01-the-auguries" class="choice selected">4</a> </div>
<div id="episode-choices" class="choices"> <a href="/episodes/9424/westworld-4x01-the-auguries" class="choice ">1</a> <a href="/episodes/9434/westworld-4x02-well" class="choice ">2</a> </div>
<div class="language-container w-box-shadow"><div class="text small bold blue-a language-name" data-lang-id="1">English</div><div class="language-content"><div class="version-container "><p class="text tiny spaced bold">NTb/ION10</p><a rel="nofollow" href="/subtitles/24124/download"></a></div></div></div>
<div class="language-container w-box-shadow"><div class="text small bold blue-a language-name" data-lang-id="5">Español (España)</div><div class="language-content">
<div class="version-container "><p class="text tiny spaced bold">NTb</p><a href="/subtitles/24125/download"></a><div class="progress progress_100" style="width: 100%"></div></div>
<div class="version-container "><p class="text tiny spaced bold">WEB</p><a href="/subtitles/24126/download"></a><div class="progress progress_42" style="width: 42%"></div></div></div></div>`;
  it('follows the season and episode pickers', () => {
    expect(pickerLink(page, 'season', 4)).toBe('/episodes/9424/westworld-4x01-the-auguries');
    expect(pickerLink(page, 'episode', 2)).toBe('/episodes/9434/westworld-4x02-well');
    expect(pickerLink(page, 'season', 1)).toBeUndefined();
  });
  it('lists finished versions only', () => {
    expect(subtitulamosVersions(page)).toEqual([{ id: '24124', language: 'en', release: 'NTb/ION10' }, { id: '24125', language: 'es', release: 'NTb' }]);
  });
});

describe('AltyaziDB', () => {
  it('reads rows, episodes and the signed token; pending uploads are left out', () => {
    const token = Buffer.from(JSON.stringify({ id: 295078, t: 'v2.abc', e: 1796175136 })).toString('base64');
    const html = `<div id="altyazi-hata-sub-295078" class="v4-sub-row sub-item-row ep-row-item" data-sub-id="295078" data-season="0" data-ep="" data-package-versions="Movie.NF.WEB.tr|Movie.iT.WEB" data-lang="tr" data-pending="0"><div class="v4-action-col"><button data-secure="${token}" class="v4-dl-btn secure-dl-btn"></button></div></div>
<div id="altyazi-hata-sub-5" class="v4-sub-row sub-item-row ep-row-item" data-sub-id="5" data-season="2" data-ep="3" data-package-versions="Show.S02E03.WEB" data-lang="en" data-pending="0"></div>
<div id="altyazi-hata-sub-6" class="v4-sub-row sub-item-row ep-row-item" data-sub-id="6" data-season="2" data-ep="4" data-package-versions="x" data-lang="tr" data-pending="1"></div>`;
    const rows = altyazidbRows(html);
    expect(rows.map(r => [r.id, r.language, r.season, r.episodes, r.release])).toEqual([['295078', 'tr', 0, [], 'Movie.NF.WEB.tr / Movie.iT.WEB'], ['5', 'en', 2, [3], 'Show.S02E03.WEB']]);
    expect(rows[0]!.secure).toBe(token);
  });
});
