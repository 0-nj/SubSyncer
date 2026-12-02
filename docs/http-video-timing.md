# Public HTTP video timing and client compatibility

SubSyncer can use a trusted exact-file hash match from OpenSubtitles or any other available subtitle provider as its timing anchor without a debrid account connection. Release-specific or subtitle-consensus anchors also exist. These are subtitle references, not proof obtained from the playing video. Native account keys exist for TorBox only; no RD/AD/PM/DL key or separate OpenSubtitles addon is required for ordinary matching.

Configured stream-addon candidates may now opt into bounded public HTTP/HTTPS video reads, including public CDN redirects. User-entered website video links use the same policy. Each hop still validates and pins public DNS, refuses private addresses and credentials, requires HTTP 206 with a matching Content-Range, limits bytes/time and limits redirects. Recognized RD/AD/PM/DL domains and labelled streams are excluded. An opaque proxy cannot reveal its upstream; this policy cannot identify an account hidden by a proxy.

Automatic timing still requires a player hash or an exact filename resolved through the configured addon. The downloaded head/tail hash must match before embedded timing is accepted. HTTP addons can supply the basename in behaviorHints, the URL, or an unambiguous display filename. Missing addon size is permitted only when filename matching selects a candidate; the actual range response establishes size. Sign-in/error videos with another filename are excluded.

MP4/MKV/WebM containers are supported. MP4 packet timing uses ffprobe's existing mov_text support. A real generated MP4 with mov_text captions is checked through the bounded local range bridge. HLS/DASH, DRM, external subtitle-only links and custom-header authentication are not supported as embedded timing inputs.

Live metadata observations on 2026-10-14: Torrentio manifest returns 403 from the deployment host; HDHub returns size hints and exact basenames in display descriptions, including non-file external links that are skipped; PenguPlay's public episode response is a sign-in MP4 and its public manifest returns 403. No claim is made that an authenticated PenguPlay install or every HDHub host has been verified. Account-bearing manifests remain private.

English/Arabic FAQ covers fallback accuracy, account keys, apps that omit file identity, Torrentio/AIOStreams and conditional HTTP/MP4/Web support. Premiumize's official device-limit FAQ permits household parallel use; the competitor's blanket terms statement is not copied.
