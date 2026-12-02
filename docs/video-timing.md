# Exact-video timing through TorBox

SubSyncer 1.5.5 can use the subtitle track inside the video being played as its timing reference. This works alongside the existing Arabic providers and Gemini/OpenRouter translation; it does not transcribe audio or translate with TorBox.

## Setup

Under **Sync to your video**, add a TorBox API key, one or more streaming addon manifest URLs, or both. Streaming addons are separate from subtitle source manifests. AIOStreams and other Stremio stream addons are queried through their `stream` resource. Keep **Verify subtitles** and **Repair timing** enabled, validate, then save/install the configuration. Saved connections are encrypted with the other per-install credentials and omitted from browser drafts. Personal installs never inherit the operator's TorBox account.

A private single-user instance may set `TORBOX_API_KEY` and newline-separated `STREAM_ADDONS`. The Docker image includes ffprobe; other installations need FFmpeg/ffprobe on PATH or `FFPROBE_PATH`.

## Timing path

1. Stremio provides movie/episode identity and, in its later subtitle request, the video filename, size and OpenSubtitles hash. An initial request without a hash waits up to six seconds for that installation's follow-up. This context is separated by installation and media identity.
2. TorBox account listings find candidates from torrents, usenet or web downloads. A streaming addon can alternatively rediscover the stream from the movie/episode ID. File hash and exact size choose candidates.
3. Read the first and last 64 KiB and calculate the OpenSubtitles file hash. Only a file whose actual bytes produce Stremio's fingerprint is trusted. The fingerprint takes precedence over an inaccurate size supplied by the app.
4. Read the MKV seek table, track list and subtitle index with bounded range requests. Forced tracks and tracks named as signs/songs/karaoke are skipped. Prefer text tracks and English/Arabic, require at least 50 distinct cues spanning a substantial part of the file, and pair PGS show/clear events into subtitle lines.
5. When the index is unavailable, ffprobe reads packet timestamps from six short windows through a loopback range bridge. It receives no direct debrid URL. Every upstream range is DNS-checked, constrained to TorBox or an origin returned by the official TorBox API, and shares a 32 MiB / 45-second read budget. A response ignoring Range is refused at its headers.
6. Align downloaded Arabic subtitle cue starts to this reference with SubSyncer's existing offset/framerate algorithm. The same reference can align English source subtitles before AI translation. Verified video references allow up to half a second of onset jitter across languages and count one-to-one cue matches, rather than treating several pairs as several confirmations. Existing confidence, ambiguity and 30-second correction limits still apply; conflicting edits are left unshifted.

No media URL or TorBox credential appears in subtitle rows, repaired-download routes or timing logs. Only subtitle files are served. Verified references are shared by the exact video fingerprint, coalesce concurrent reads, and persist for 30 days in `video-timing` beside the configuration directory. Other viewers presenting the same fingerprint can reuse a verified reference even without a TorBox key. Failed references remain scoped to the account/configuration and are retried after one minute. Subtitle-to-video alignment results are also shared by both timelines and alignment options for 30 days. The website stores corrected SRT results by the verified fingerprint and subtitle content hash for 30 days, so changed signed URLs or installations reuse the same result. It still reads the first and last 64 KiB to verify the new link. Shared cache files contain no credentials or media URLs; download handles remain installation scoped. Each cache has a 32 MB memory bound and a 256 MB / 10,000-entry disk bound. Set `VIDEO_TIMING_CACHE_DIR` to override its location. A slow reference can finish in the background; fallback lists expire after 30 seconds. Without a usable track/fingerprint or with a refused read, normal provider matching continues. TorBox API access only lists existing items and obtains links; it never calls create/delete endpoints. Streaming-addon URLs are followed only for matching files.

## Website sync allowance

The Browse page's Sync form accepts a direct HTTPS video link and an uploaded, cached or selected source subtitle. It allows three video-processing attempts per installation UUID per UTC day, independently of AI translation and automatic addon timing repair. Invalid input does not spend the allowance. Once video processing starts, the attempt counts even if the video cannot be read or its timing cannot be matched. Downloading the resulting SRT does not count again. A fourth attempt returns HTTP 429 with a retry time after midnight UTC.

Counters persist across container restarts in `sync-usage`, beside the configuration directory on the data volume. They contain only a hash of the installation token, date and count. Storage errors prevent video work instead of granting an untracked attempt. The installed server runs one process; reservations are serialized within that process.

## Investigation and attribution

The named reverse-engineering skill was not installed in this workspace. The live public frontend (`/web/app.mjs`, `/web/logic.mjs`) and the user's authorized `/api/inspect` response were inspected directly. Inspection reports saved credentials as booleans; it does not disclose their values.

[SubtitleSync's documentation](https://github.com/AleksaB98/subtitle-sync-for-stremio) describes TorBox's embedded-track timing and streaming-addon connections, but its repository publishes documentation rather than the backend. Its exact backend algorithms remain unverified. No private backend code was obtained or copied.

The MKV index parser and its EBML/PGS tests are adapted from [rples/StremioSubtitlesSync](https://github.com/rples/StremioSubtitlesSync/tree/fbff24581c3fb7efb975b85055f149ac2df6e695), copyright 2026 Rafal Ples, under MIT. The complete notice is retained in `src/video-sync/LICENSE.mit` and the runtime image. TorBox sources, request context, bounded network reader, ffprobe bridge and integration use this repository's own implementation.

Live validation verified a 10,004,811,245-byte MKV and extracted 817 embedded subtitle cues using 697,846 bytes of range reads. No whole video was downloaded. A generated MP4 fixture checks the ffprobe path. Regression tests check hash mismatches, shared-cache expiry, credential-scoped failures, missing fingerprints, forced tracks, unsafe hosts, ignored ranges, byte budgets, Arabic timestamp correction and conflicting cuts.

## 1.7.22

Unknown timing percentages display `?%`. Website Sync compares uploaded or selected subtitles with embedded video cue timings; it does not transcribe audio. Real indexed cue durations now feed the existing interval alignment checks in both website and addon sync. Near-complete, consistent duration matches can resolve competing onset hypotheses; inferred durations remain onset-only, and conflicting cuts are still rejected. The SubtitleCat Crow Girl S01E01 regression covers 680 cues matching the embedded track with an approximately -5.44-second correction. Shared reference and corrected-output cache keys were advanced to refresh older results. The website no longer displays manual adjustment or two-point drift controls.

## Unindexed high-bitrate files

When a file's index has no subtitle entries, timing falls back to sampling six 20-second windows. Before reading any window, SubSyncer estimates the bytes needed from the file's average bitrate (size ÷ duration × 120 s, plus 25%). If that cannot fit the request's 32 MiB read budget, sampling stops immediately with `sample_budget` instead of spending the playback response on reads that cannot succeed.

Such a file is then queued for one background sample that only fills the shared reference cache: it runs after the response, one at a time, with 4 MiB range requests and a byte budget of 1.5× the estimate. Limits: `VIDEO_BACKGROUND_SAMPLE_MAX_BYTES` (default 1 GiB per file; larger files are skipped), `VIDEO_BACKGROUND_SAMPLE_DAILY_BYTES` (default 20 GiB per day), a queue of 8, and a 24-hour pause after a failure for the same file. Set `VIDEO_BACKGROUND_SAMPLING=false` to disable it. The first viewer is not helped; later viewers of the same file get its reference from cache.
