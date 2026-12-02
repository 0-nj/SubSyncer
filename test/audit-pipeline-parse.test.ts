import { describe, expect, it } from 'vitest';
import { parseRelease } from '../src/parse/release.js';
import { episodeMatch } from '../src/score/score.js';
import { detectForced } from '../src/parse/forced.js';

describe('anime release parsing', () => {
  it.each([
    ['[SubsPlease] Mob Psycho 100 III - 05 (1080p) [ABCD1234].mkv', 5],
    ['[Erai-raws] Kaiju No. 8 - 05 [1080p][Multiple Subtitle].mkv', 5],
    ['[SubsPlease] 86 - Eighty Six - 05 (720p).mkv', 5],
    ['Show 3 - 2 [720p]', 2],
  ])('reads the episode from anitomy output: %s', async (name, episode) => {
    expect((await parseRelease(name)).episode).toBe(episode);
  });

  it('matches an absolutely numbered fansub release against the season episode', async () => {
    const parsed = await parseRelease('[SubsPlease] Jujutsu Kaisen - 29 (1080p).mkv');
    expect(parsed.episode).toBe(29);
    // Season 1 has 24 episodes, so S2E5 is absolute episode 29.
    expect(episodeMatch(parsed, { season: 2, episode: 5 }, 29)).toBe('match');
    expect(episodeMatch(parsed, { season: 2, episode: 6 }, 30)).toBe('mismatch');
    expect(episodeMatch(parsed, { season: 2, episode: 5 })).toBe('unknown');
  });

  it('covers every episode of a multi-episode file', async () => {
    for (const name of ['Show.S01E01-E02.1080p.WEB-DL-GRP', 'Show.S01E01E02.1080p.WEB-DL-GRP']) {
      const parsed = await parseRelease(name);
      expect(parsed, name).toMatchObject({ season: 1, episode: 1, episodeEnd: 2 });
      expect(episodeMatch(parsed, { season: 1, episode: 2 })).toBe('match');
      expect(episodeMatch(parsed, { season: 1, episode: 3 })).toBe('mismatch');
    }
  });

  it('keeps scene codecs from being read as anime episodes', async () => {
    expect((await parseRelease('Show.S02E03.1080p.WEB.H.264-GRP')).episode).toBe(3);
  });
});

describe('forced subtitle detection', () => {
  it('does not treat an episode title containing "signs and songs" as a forced track', async () => {
    const title = 'Show.S01E04.Signs.and.Songs.of.the.Valley.1080p.WEB-DL-GRP';
    expect(detectForced(title).byName).toBe(false);
    expect(detectForced('Show.S01E04.1080p.WEB-DL-GRP.Signs.Songs').byName).toBe(true);
    expect(detectForced('[Group] Show - 04 [Signs & Songs].ass').byName).toBe(true);
    expect(detectForced('Show - 04 Signs and Songs.srt').byName).toBe(true);
    expect(detectForced('Movie.2024.1080p.BluRay.x264-GRP.forced').byName).toBe(true);
  });
});
