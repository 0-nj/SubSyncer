import { sourceAllowed, yifyEnabled } from './yify.js';
import { communityBase } from './public-sources.js';
/** Artwork supplied by the owner; local assets keep the homepage independent of movie feeds. */
export const landingPosters = [
  {
    "title": "OpenSubtitles",
    "poster": "/posters/opensubtitles-bdac56283b05.webp"
  },
  {
    "title": "SubDL",
    "poster": "/posters/subdl-b68c73d3d6ca.webp"
  },
  {
    "title": "Stremio Community Subtitles",
    "poster": "/posters/community-01c02407325e.webp"
  },
  {
    "title": "SubSource",
    "poster": "/posters/subsource-aa3753fcf30c.webp"
  },
  {
    "title": "Wyzie",
    "poster": "/posters/wyzie-51894478d3e5.webp"
  },
  {
    "title": "YIFY Subtitles",
    "poster": "/posters/yify-db168cd52395.webp"
  },
  {
    "title": "Subtitle Cat",
    "poster": "/posters/subtitlecat-cd5ad920001c.webp"
  }
];

/** Sources that need no key, in the order they pass by on the Setup page. `source` is the name sourceAllowed() knows. */
export const builtinPosters = [
  { source: 'upstream', title: 'OpenSubtitles', poster: '/posters/opensubtitles-bdac56283b05.webp' },
  { source: 'thesubtitledb', title: 'TheSubtitleDB', poster: '/posters/thesubtitledb-5b7c24ac0ced.webp' },
  { source: 'subtitlecat', title: 'Subtitle Cat', poster: '/posters/subtitlecat-cd5ad920001c.webp' },
  { source: 'gestdown', title: 'Gestdown (Addic7ed)', poster: '/posters/gestdown-4366197afdd1.webp' },
  { source: 'community', title: 'Stremio Community Subtitles', poster: '/posters/community-01c02407325e.webp' },
  { source: 'animetosho', title: 'AnimeTosho', poster: '/posters/animetosho-ce5044224f4d.webp' },
  { source: 'moviesubtitles', title: 'Moviesubtitles.org', poster: '/posters/moviesubtitles-c570af074b23.webp' },
  { source: 'tsukihime', title: 'TsukiHime', poster: '/posters/tsukihime-77d76a8b7643.webp' },
  { source: 'napisy24', title: 'Napisy24', poster: '/posters/napisy24-4b6b7176f607.webp' },
  { source: 'subtitulamos', title: 'Subtitulamos', poster: '/posters/subtitulamos-7791c6d5c178.webp' },
  { source: 'aninzb', title: 'aninzb', poster: '/posters/aninzb-747ca83bbaab.webp' },
  { source: 'altyazidb', title: 'AltyaziDB', poster: '/posters/altyazidb-61ee73b11113.webp' },
  { source: 'yify', title: 'YIFY Subtitles', poster: '/posters/yify-db168cd52395.webp' },
];
/** Only the ones this server really searches. */
export const activeBuiltinPosters = () => builtinPosters.filter(({ source }) => sourceAllowed(source)
  && (source !== 'yify' || yifyEnabled()) && (source !== 'community' || !!communityBase()));
