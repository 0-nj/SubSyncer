# Playback subtitle discovery

SubSyncer queries enabled direct providers and configured upstream addons in
parallel. It waits until each search completes, fails, or reaches its timeout
before building the subtitle response. Playback searches default to a 20-second
whole-search timeout per source. Individual adapter HTTP requests may have
shorter timeouts. `searchDeadlineMs` overrides the whole-search timeout, bounded
to 50–30,000 milliseconds. Concurrent identical searches share in-flight work.

The old six-second partial response could omit slow providers even though their
results arrived later. Stremio receives one subtitle response and cannot receive
those later rows through that request. The new response contains completed
searches and explicit failures; there is no background result list requiring
the viewer to reopen playback. Providers that fail or time out can still be
retried on a later request after the degraded response cache expires.

SubDL, SubSource, the official OpenSubtitles API, and Wyzie receive first-tier
preference. OpenSubtitles V3, Subtitle Cat, and Stremio Community Subtitles remain
fallbacks. All enabled sources are searched, so absent or unusable first-tier
results do not suppress a usable fallback. The preference is applied before
verification and final ranking; exact video-hash matches and strong measured
video timing can outweigh it. Forced/signs-only tracks are demoted below full
dialogue tracks even when they come from the first tier.

With verification enabled, the pipeline downloads candidates within its scan
budget, rejects failed downloads and incomplete files, deduplicates their
content, measures timing, applies supported repairs when enabled, and only then
returns ranked choices. Provider preference does not prove a subtitle matches
the video. A trustworthy video/release reference is required for automatic
timing correction. Waiting longer cannot fix a wrong translation or another
episode's dialogue; Subtitle Cat detail-page downloads with mismatched episode
filenames are rejected.

Slower sources can now delay the first response instead of disappearing from
it. Search, verification, metadata, and video-reference work together can still
exceed a particular player's or reverse proxy's timeout. This change removes
SubSyncer's deliberate early partial-response behavior, but live client
playback should be checked after deployment.

A dense embedded SDH reference can produce incidental competing onset matches.
The ambiguity guard accepts a winner only when whole-episode segment checks
found no changing cut, agreement is at least 70%, and its absolute lead over
the runner-up is at least 20 percentage points. Changing cuts, inconsistent
interval groups, and similarly strong periodic offsets remain rejected. A
timing-only Dark Winds S01E01 regression fixture recovers a -5.665-second
correction with 73.4% agreement and a weaker 49.2% runner-up.
