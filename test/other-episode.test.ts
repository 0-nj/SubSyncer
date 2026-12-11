import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseRelease } from '../src/parse/release.js';
import { DEFAULT_SCORE_OPTIONS, rank, scoreAll } from '../src/score/score.js';
import { endsTooEarly, withoutMirrors } from '../src/pipeline.js';
import type { Candidate } from '../src/types.js';
import type { VideoTimingReference } from '../src/video-sync/service.js';

async function candidate(releaseText: string, extra: Record<string, unknown> = {}): Promise<Candidate> {
  return {
    raw: { id: releaseText + JSON.stringify(extra), url: 'https://example.invalid/' + encodeURIComponent(releaseText) + (extra.upstream ?? ''), lang: 'ara', ...extra },
    parsed: await parseRelease(releaseText),
    releaseText,
    score: 0,
    reasons: [],
  };
}

describe('another episode named in the release', () => {
  // Twin Peaks: sites that count the pilot as episode 0 file episode 2 ("Traces to Nowhere") as S01E01.
  const others = ['Traces to Nowhere', 'Zen, or the Skill to Catch a Killer', 'Rest in Pain'];

  it('drops a row named after another episode, keeps rows naming none', async () => {
    const target = await parseRelease('twin.peaks.s01e01.1080p.bluray.x264-reward.mkv');
    const cands = [
      await candidate('Twin Peaks S01 E01 - Traces to Nowhere - 720p.BluRay'),
      await candidate('Twin.Peaks.S01E01.Pilot.720p.BluRay.x264.700MB-PAHE.in'),
    ];
    const ranked = rank(scoreAll(cands, target, {}, { ...DEFAULT_SCORE_OPTIONS, episodeTitle: 'Pilot', otherEpisodeTitles: others }));
    expect(ranked.map(c => c.releaseText)).toEqual(['Twin.Peaks.S01E01.Pilot.720p.BluRay.x264.700MB-PAHE.in']);
  });

  it('keeps a row that also names the requested title, and only demotes when mismatches are kept', async () => {
    const target = await parseRelease('Twin.Peaks.S01E03.1080p.WEB-DL.mkv');
    const cands = [
      await candidate('Twin Peaks S01 E04 - Rest in Pain - 720p.BluRay'),
      await candidate('Twin.Peaks.S01E03.Zen.or.the.Skill.to.Catch.a.Killer.720p'),
    ];
    const scored = scoreAll(cands, target, {}, { ...DEFAULT_SCORE_OPTIONS, dropMismatches: false, episodeTitle: 'Zen, or the Skill to Catch a Killer', otherEpisodeTitles: ['Rest in Pain', 'Traces to Nowhere'] });
    expect(scored.every(c => !c.dropped)).toBe(true);
    expect(rank(scored)[0]!.releaseText).toContain('Zen.or.the.Skill');
    expect(scored[0]!.reasons).toContain('other episode title');
  });
});

describe('otherEpisodeTitlesFor', () => {
  afterEach(() => vi.unstubAllGlobals());
  it('lists the other episodes, leaving out generic titles, the series name and titles inside the requested one', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ meta: { name: 'Twin Peaks', videos: [
      { season: 1, episode: 1, name: 'Pilot' },
      { season: 1, episode: 2, name: 'Traces to Nowhere' },
      { season: 1, episode: 3, name: 'Episode 3' },
      { season: 1, episode: 4, name: 'Twin Peaks' },
      { season: 2, episode: 1, name: 'May the Giant Be with You' },
    ] } }))));
    const { otherEpisodeTitlesFor } = await import('../src/meta/episode.js');
    expect(await otherEpisodeTitlesFor('tt9000001', 1, 1)).toEqual(['Traces to Nowhere', 'May the Giant Be with You']);
  });
});

describe('subtitle that ends before the video', () => {
  const reference = { source: 'embedded', method: 'sampled', bytesRead: 1, timeline: Array.from({ length: 60 }, (_, i) => 300 + i * 85) } as VideoTimingReference;
  it('flags a 46-minute subtitle on a 94-minute video, not a full one', () => {
    const short = Array.from({ length: 400 }, (_, i) => 20 + i * 7);
    const full = Array.from({ length: 800 }, (_, i) => 20 + i * 7);
    expect(endsTooEarly(short, reference)).toBe(true);
    expect(endsTooEarly(full, reference)).toBe(false);
  });
});

describe('withoutMirrors', () => {
  it('keeps one of a name listed by two sites, both of two uploads on one site', async () => {
    const rows = [
      await candidate('Twin.Peaks.S01.1080p.BluRay.X264-REWARD[rartv]', { upstream: 'subdl' }),
      await candidate('Twin.Peaks.S01.1080p.BluRay.X264-REWARD[rartv]', { upstream: 'subsource' }),
      await candidate('Twin Peaks [2x01] May the Giant Be with You', { upstream: 'opensubtitles' }),
      await candidate('Twin Peaks [2x01] May the Giant Be with You', { upstream: 'opensubtitles' }),
    ];
    expect(withoutMirrors(rows).map(r => r.raw.upstream)).toEqual(['subdl', 'opensubtitles', 'opensubtitles']);
  });
});
