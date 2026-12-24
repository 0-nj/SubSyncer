# AI subtitles and smart caching

SubSyncer 1.5 adds optional Gemini and OpenRouter translation, a completed-subtitle library, and SRT downloads. It translates an existing timed subtitle, rather than transcribing video audio. YIFY is removed; legacy settings cannot re-enable it, and aggregator results identifying YIFY are filtered.

## Use a personal install

1. Open Configure, enable AI translation for Arabic subtitles.
2. Choose Google Gemini or OpenRouter, enter your own API key. For OpenRouter, search and choose a model from the dropdown; for Gemini, enter a model ID available to your key. Choose a different source subtitle language. Validation uses model/key GET requests; it does not generate paid text.
3. Validate and create a new install link. Existing installs keep their current settings until replaced. The server encrypts your AI key alongside other saved credentials; it is excluded from browser drafts and result URLs.
4. Install the manifest. SubSyncer ranks source-language subtitles with the existing matching/timing pipeline and offers up to two AI rows in addition to your 4, 8 or 12 source results. Selecting a row starts translation. Subtitle discovery and HEAD/status checks do not call the AI model. Native subtitles remain available if source discovery fails.
5. Open a movie or episode from **Browse**, then choose **Upload & translate**. You can upload SRT or WebVTT under 1 MB, follow the translation status, and download completed SRT files. ASS/SSA requires conversion before upload.

New generations use your provider quota and may incur provider charges. Model selections are explicit so a deployment does not silently switch paid models. The OpenRouter dropdown loads the current public catalog without sending your API key, lists every text model that can translate (JSON responses, normal requests, at least 16,000 tokens of context; no image, audio, code or security models), newest first, and marks zero token-price models as Free (provider limits and other charges can still apply). The server caches this catalog for 15 minutes and shares in-flight refreshes. Reload models retries a failed refresh; saved choices remain visible and provider validation still checks their availability. Available models and quotas are managed by Google/OpenRouter. Some Stremio clients ignore per-subtitle labels. A long first translation may outlast a player's/proxy's wait; use the library to translate in advance or refresh the subtitle list after completion. An incomplete translation is never presented as a successful translated file. Actual provider quality, latency and playback behavior still need a live test with the user's key/model.

## Cache behavior

- Cue IDs/text are translated in bounded batches; timestamps are reattached locally. Every cue must have one nonempty translated output. Missing IDs, duplicate IDs, truncated model output, or changed timing fail validation.
- Identity includes source content SHA-256, source/target languages, provider/model, prompt version/output options, release/media metadata and private/public scope. Matching a movie ID alone cannot reuse a subtitle for a different cut. API keys are absent from artifact metadata and result URLs.
- Only complete validated SRTs are stored. Atomic file replacement and owner-token generation locks collapse concurrent identical requests, including server instances sharing the same cache directory. Failed generations create no completed artifact.
- Files survive restart when the data directory is mounted. Defaults: no age-based expiry, no file-count limit, and 75 GB (75,000,000,000 bytes) total artifact storage. Existing completed files use the same policy without migration. Corrupt files are removed during writes; the oldest files are evicted only when storage exceeds 75 GB. Library scans process one subtitle file at a time, retaining only selected candidates or catalog metadata instead of every SRT in memory. Explicit finite retention options remain available for tests or other deployments.
- New translations from addon configurations are automatically shared and reuse the public cache. The sharing checkbox is removed. Historical private files retain their original visibility. Browse is Arabic-only. The lower-level translation service still supports scoped private artifacts for existing data and internal callers.
- Work is bounded to two active subtitle jobs overall and one per installation, with bounded queues/batches and retries. There is no daily AI limit by default: `AI_DAILY_LIMIT=0` means unlimited, and an operator may set a positive number (or one in the admin settings) to cap uncached generations per installation per UTC day. Cache hits never count. It is not a substitute for provider spending limits.

## Deployment

Persist `/app/data`, including the configuration directory and encryption key. Set `AI_CACHE_DIR=/app/data/ai-subtitles` to retain completed translations across container replacement. Credentials belong in local environment files or encrypted personal settings.

Single-user environment setup may use `AI_ENABLED`, `AI_PROVIDER`, `AI_API_KEY`, `AI_MODEL` and `AI_SOURCE_LANGUAGE`; see `.env.example`. New addon translations are publicly shared regardless of the legacy `AI_SHARE_PUBLIC` flag. Personal saved installs never inherit the operator's AI key.

## Arabic library and cleanup

The header has **Setup**, **Browse** and **FAQ**. Addon configurations always return Arabic tracks; the UI can still display English or Arabic, and AI source subtitles offer English or Auto. Browse has Latest Movies, Latest Series, Trending Movies and Trending Series. Completed cards include poster, logo, story, year, rating, genres and cast/director details when available, plus release/provider/model and download. Episode season/number are retained.

Set `TMDB_API_KEY` or `TMDB_ACCESS_TOKEN` on the server for TMDB metadata and weekly trending feeds. Credentials never reach the browser. Without TMDB credentials, IMDb metadata can use Cinemeta; trending shows an unavailable message with retry. Unknown or ambiguous release titles retain a download card with their release name. Trending entries may have no shared subtitle yet and are labeled accordingly. Metadata is bounded, cached for six hours, and briefly caches failures.

**Remove intro and outro credits** is enabled by default, independent of sound-description cleanup. It removes recognized translator credits and subtitle support messages near the first/last 90 seconds of SRT/WebVTT files, including Arabic credits wrapped in ASS styling tags. Dialogue times stay intact and SRT indexes are rebuilt. Actual ASS/SSA files are untouched. Timing repair downloads use a `k` flag when credit removal is disabled; old URLs retain default removal. Cleanup of provider playback files uses the existing verification/proxy pipeline; unavailable or unverified upstream files cannot be rewritten. Uploaded AI source files are cleaned before translation. Native/external AI providers, including Subtle-style sources, stay inside 4/8/12; only SubSyncer's own Gemini/OpenRouter offers have a separate maximum of two.

Result descriptions use the installation’s English/Arabic choice. Detailed results put the same ranked description in both `label` and `id` so older pickers that display only the ID can show timing and matching notes while `lang` remains `ara`. AI offers also have readable IDs. Without an independent timing reference, results say **timing unconfirmed / التوقيت غير مؤكد**; timing corrections and already-matching originals retain distinct labels. Arabic descriptions use localized quality names and omit release titles and provider IDs. English descriptions keep title information and omit opaque IDs. The player owns its outer language heading and parentheses.

Completed public Arabic translations also appear automatically in Stremio subtitle discovery for the exact movie or episode ID, including for installations without an AI provider/key. Completed SubSyncer AI files now rank within the ordinary 4/8/12 result pool, alongside provider subtitles. Up to two lazy AI offers remain additional and are not reduced by completed public files. Cached rows retain their original provider and show **cached / محفوظة**. Verification reads validated local bytes and uses the same cleanup and video timing checks as normal subtitles. Private, corrupt, and uploaded files without a movie/episode ID are excluded. New completions invalidate discovery response caches immediately in the running server.

## Reference investigation

This is an independent implementation; SubMaker's AGPL code is not copied into SubSyncer's MIT codebase. Its source demonstrates cue-based translation/reassembly and durable result caching: [translation engine](https://github.com/xtremexq/StremioSubMaker/blob/0a6796c0f88ed2c5749b6a7f40c69afb95b9e2aa/src/services/translationEngine.js), [cache keys](https://github.com/xtremexq/StremioSubMaker/blob/0a6796c0f88ed2c5749b6a7f40c69afb95b9e2aa/src/utils/cacheKeys.js).

AIOSubtitle's public frontend declares server translation requests, pending/completed states, previews, and file downloads. Its homepage receives a recent-subtitle list from server-loaded data. Those observations informed the request/status/library workflow here. Its exact backend cache hash, database, expiry, queue, prompts and batching are unknown: [request/download frontend](https://aiosubtitle.org/assets/useSubtitle-6Qj-JWu3.js), [translation form](https://aiosubtitle.org/assets/TranslateButton-I0DpQL1L.js), [latest-list frontend](https://aiosubtitle.org/assets/_index-CzS8MlHH.js). Public scripts were inspected statically with REA; no authenticated or paid AIO action was performed.

OpenRouter translation requests disable optional reasoning to avoid spending time and tokens on thinking before returning dialogue. Models that reject disabling reasoning (Gemini 3.8 Flash and GLM 5.3 Flash on OpenRouter, for example) are retried once with low reasoning effort and 4,096 more output tokens, since their hidden reasoning counts against the batch's token limit. The refusal is remembered for a day, so later batches and jobs on that model start with the low-reasoning request. Each provider batch has a 90-second timeout; full subtitle jobs still have the ten-minute limit and completed files remain cached across restarts. Failed jobs emit provider/model/error diagnostics without keys, install tokens, source URLs or provider response bodies.

## Minimal media workspace (1.6.0)

Language and light/dark preferences persist independently of addon settings. The header is centered, the same starfield uses black stars on white in light mode, and title logos prefer English artwork in both locales. Cached subtitles are grouped into one poster per movie/series with an xN count. Opening a title provides an episode selector, version picker, SRT preview and download. TMDB search is centered above the catalog.

Saved installations can search English subtitles across included sources and their configured provider accounts, preview a result, and explicitly translate it. Uploads attach the selected movie or episode identity so completed public Arabic files enter addon discovery. Provider keys stay server-side; source tickets belong to the installation that searched. Translation jobs reuse the existing budget, cache and revocation checks.

Auto source discovery prefers human subtitles in the TMDB original language, then English, then human subtitles in another language; machine subtitles are used as a fallback when no human source is available. Selected source language is recorded on the translation job. Explicit English remains English-only. Own Gemini/OpenRouter results use global ranks after the 4/8/12 regular slots, including in ID-sorting players. SubtitleCat is treated as a regular source.

Sync accepts a direct public HTTPS video link and a chosen cached, searched or uploaded subtitle. Public DNS pinning, range-response validation, a 32 MiB byte budget and 45-second deadline apply. Usable embedded subtitle timings must be present. Safe offsets and framerate corrections use the existing alignment checks; ambiguous or mismatched cuts are rejected. Personal synced downloads remain installation scoped in the encrypted activity history for seven days. Successful Arabic website syncs linked to a movie or episode are also published as SubSyncer Sync, independently of that personal history. The shared library retains subtitle bytes, movie/episode identity, video fingerprint, measured agreement and video release name; it never stores the signed stream URL or owner credentials. Shared files have no age expiry and are bounded to 5,000 files / 256 MiB, evicting oldest first. The addon only offers shared syncs for the exact matching video fingerprint. Discover includes latest synced movie and series shelves, grouped by title, with downloads and previews in title details. Unlinked uploads, failed matches and manual adjustments are not published.

Gemini setup supports up to five keys, saved only in the encrypted server configuration. Failed authentication/access, rate limits and provider connections advance to the next key; request/content errors do not rotate keys. The same selected model and cue timings apply to every key. OpenRouter uses one independent saved key. Switching providers restores their own credentials; browser drafts exclude both providers’ keys. The Gemini picker lists only documented free-tier text/JSON models; paid Google projects retain their configured billing. Key failover does not increase SubSyncer’s daily translation budget or create extra subtitle results.

## Shared synced results (1.7.23)

Completed SubSyncer AI and SubSyncer Sync files use the normal ranked result limit. Two additional slots remain for new AI translations. Successful title-linked website syncs invalidate addon discovery caches immediately, including reused sync results. Shared-file downloads and cleanup read local bytes without fetching through Cloudflare. Existing personal sync history lacks video fingerprints and is not republished automatically; sync those files again to publish a verified shared copy.

## Automatic Stremio sync publication (1.7.24)

Safe Arabic repairs measured against the exact video’s embedded timing are registered with their movie/episode ID and fingerprint. A successful GET whose corrected bytes match the output measured during verification publishes the resulting bytes as SubSyncer Sync and invalidates discovery caches. Listing subtitles, HEAD probes, failed downloads, arbitrary shift URLs, unconfirmed release comparisons and already-published sync files do not publish. Registration is memory-only, bounded to 2,000 repair paths, eight verified video identities per path, and two hours. Completed files use the same persistent shared library, Discover shelves, preview/download routes and exact-fingerprint reuse as website syncs. No website sync attempt or AI generation is spent. A storage failure leaves subtitle playback successful and logs only a generic event.

## Translation source (automatic)

1. An external subtitle is found and compared with the exact video's embedded timing.
2. If it matches, it is translated as-is; if its offset or speed is off but safely correctable, it is synced first. Otherwise it is translated unchanged.
3. Only when no external subtitle is usable is the video's embedded text subtitle extracted and translated.

Extraction needs TorBox or a streaming addon and an exact file match; unindexed large files stop at once (`sample_budget`).

### Embedded extraction speed and reuse

On hosts without multi-range support (TorBox), packet reads follow one server-wide schedule per provider domain: request starts are 167 ms apart (6/s) no matter how many extractions run, with up to three requests in flight to overlap response time. Cluster header sizes are inferred from the packet window, so each subtitle line costs one request. Extraction is refused up front when its planned reads cannot finish within the 8-minute budget.

Extracted text is stored on disk by exact video hash (365 days, 15 GB cap). When the hash is known, a cached text is used before any video request; the AI translation cache, keyed by that text, is then checked immediately.
