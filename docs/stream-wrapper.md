# Optional streaming-addon wrapper

SubSyncer can forward a user's configured streaming addons as its own stream resource. Enable **Show streams through SubSyncer** below **Streaming addon manifests**, save, and reinstall the same personal addon link. Select a result under SubSyncer when watching. Disabling the option returns the manifest to subtitles-only; reinstall after toggling.

No changes to Comet, AIOStreams, or their public servers are required. SubSyncer requests the configured addon's `/stream/{type}/{id}.json` endpoint, preserves release descriptions and behavior hints, and substitutes a private bridge URL for ordinary HTTP video links. This is an independent implementation against the [Stremio stream protocol](https://stremio.github.io/stremio-addon-sdk/api/responses/stream.html). The [Comet stream/playback endpoints](https://github.com/g0ldyy/comet/tree/main/comet/api/endpoints) and [AIOStreams](https://github.com/Viren070/AIOStreams) were inspected for compatibility; no source was copied from either project.

## Playback and timing

1. The player opens one bridge URL.
2. The opaque ticket authorizes that one stream for its installation, title and streaming-addon setup. SubSyncer records the release against whoever actually opened it (address and user agent digests), then returns an HTTP 307 redirect to the original video URL. The stream-list requester does not need to be the player: AIOStreams, a proxy or a different Cloudflare edge may fetch the list.
3. Video playback continues directly from the original server; SubSyncer does not proxy the video stream.
   Only links that look like video files are wrapped (a video extension, a known debrid CDN, or a stream whose behavior hints name a file or size), so `/play/` cannot redirect to arbitrary pages. Other HTTP streams are passed through unchanged.
4. A subtitle request without filename/hash recovers the selection for the same installation and movie/episode, in order of preference:
   - **client**: the same address and user agent opened a single release;
   - **address**: the same address (for example the player and the Stremio addon client on one device) opened a single release;
   - **installation**: neither opened anything, a bridge link was opened in the last 45 seconds, and every opening for the title in the last two minutes was the same release.
   A tier with conflicting releases declines; it never falls through to a broader tier. When no selection exists yet, the request waits up to 1.5 s if wrapped streams for that title were listed in the last 10 minutes (350 ms otherwise) for a just-starting bridge request.
5. The selected source URL can supply the file even when all player file hints are missing. SubSyncer reads the head/tail to calculate the video hash and uses the existing exact-video timing checks. Only accepted timing evidence earns a confirmed/corrected label.

HTTP range/redirect support is still required for timing reads. Known non-TorBox debrid restrictions continue to apply to server-side video inspection. Playback redirects can work even when those timing reads are unavailable.

## Boundaries

- Disabled by default; previously saved installations remain subtitles-only.
- The user must choose the forwarded SubSyncer results. Direct selections from an independently installed Comet/AIOStreams bypass the bridge.
- HEAD does not establish playback. A GET records a requested video, not proof the viewer watched it; player preloading remains a limitation.
- Observations expire after two minutes and must be unambiguous. Conflicting requested releases are not resolved by guessing the latest.
- Client identity uses digests of the request address and user agent, scoped to the installation. Behind Cloudflare, set `REQUEST_TRUSTED_PROXIES` to include `cloudflare` so the visitor address (`CF-Connecting-IP`) is used; it is honored only when the hop in front of a trusted proxy is a published Cloudflare edge. Without it every request appears to come from a varying Cloudflare edge address, so only the installation-wide tier can recover playback.
- Installation-wide recovery cannot tell people apart who share one personal install link and watch the same title within the same minute: if they open different releases it declines, and if one person opens a bridge link while another plays the title from a non-wrapped addon, the second can receive the first person's release. Separate personal install links provide isolation.
- A GET is evidence that something opened the video, not that a person is watching. Prefetches and AIOStreams probing count as openings; they make recovery decline when they conflict with the real selection, and a redirect-following proxy is treated as the player.
- Torrent, YouTube, external-player, and custom request-header streams retain their original playback paths and are not bridge-tracked.
- Up to three configured manifests, 256 returned streams, bounded eight-second upstream requests, and a short private search cache.
- Redirect tickets are encrypted at rest, expire after 24 hours, and are revoked by removing the setup, disabling forwarding, or changing its streaming manifests. Signed URLs and credentials are never returned in diagnostics. No arbitrary redirect URL is accepted from a request.
