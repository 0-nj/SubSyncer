# Settings (environment variables)

Every variable SubSyncer reads, with its default. Most are tuning knobs with sensible defaults. Values that are secrets (keys, tokens, hashes) belong in an env file with mode 0600, never in `compose.yaml`.

## Server and identity

| Variable | Default | What it does |
|---|---|---|
| `PORT` / `HOST` | `7010` / `127.0.0.1` | Where the server listens (the Docker image sets `0.0.0.0`). |
| `PUBLIC_URL` | — | The public origin; install links, icons and repaired subtitle links are built from it. |
| `PUBLIC_MODE` | off | Public website: saved setups with private install links instead of URL configs. |
| `ADDON_NAME` / `ADDON_ID` | `SubSyncer` / `com.subsyncar` | Name and id in the Stremio manifest. |
| `SOURCE_REVISION` | — | Build revision shown by `/health` (set by the image build). |
| `CONFIG_DIR` | — | Saved setups; other data folders default to siblings of it. |
| `ADMIN_STATE_DIR`, `AI_CACHE_DIR`, `SUBTITLE_CACHE_DIR`, `VIDEO_TIMING_CACHE_DIR` | next to `CONFIG_DIR` | Admin state, AI subtitles, downloaded subtitles, video timing caches. |
| `TRUST_AUTH_PROXY` | `false` | Trust a `Remote-User` header from the auth proxy (Authelia) in front. |
| `REQUEST_TRUSTED_PROXIES` | — | Proxies whose `X-Forwarded-For` is believed (e.g. `traefik,cloudflared,cloudflare`). |
| `AUTH_PROXY_HOSTS` | — | With `TRUST_AUTH_PROXY`: the only socket peers (host names or IPs) whose `Remote-User` is believed. Empty keeps the old rule: loopback or any `REQUEST_TRUSTED_PROXIES` host. Set it when those proxies pass headers through without authenticating. Admin sign-in always keeps the per-address limit and the global slow-down, Remote-User or not. |
| `TRUSTED_UPSTREAM_HOSTS` | — | Your own subtitle hosts that may sit on private addresses (ports 80/443 only). |
| `SHIFT_SIGNING_KEY` | generated, saved | Signs repaired-subtitle links. |
| `ADMIN_USERNAME` / `ADMIN_PASSWORD` | — | Sign-in for `/admin` (password 6+ characters; longer is safer on a public server). An `auth.json` in the admin state directory takes precedence. |
| `SHIELD_DIR` | off | Bot protection for a public server: a folder with `rules.json` (`ips`, `installs`, `agents`, `allow`, `allowInstalls`, `relays`; `vpn`, `hosting`, `scripts`, `suspects`: `true`, `false` or `"log"`) and `nets.json` (`vpn` and `hosting` address ranges). Scripts, AI crawlers, VPN and hosting addresses are refused on the addon routes, and an install opening over 60 titles an hour is slowed. Refusals are kept in `suspects.json` (addresses, 30 days). |
| `KOFI_URL` / `SOCIAL_X_URL` | — | Optional `https://ko-fi.com/…` link in the header and `https://x.com/…` link in the footer. |
| `HEADER_ADMIN_LINK` | on when `KOFI_URL` is unset | A person icon in the header that opens the admin login (`/admin/login`). `true` always shows it, `false` hides it. |
| `OWNER_NAME` / `OWNER_AVATAR_FILE` | — | Optional name and picture (`.webp`, `.png`, `.jpg` path) on the footer's admin link. |
| `TORBOX_REFERRAL_CODE` | — | Optional TorBox referral code offered under the TorBox key in Setup. |
| `GUIDE_BASE_URL` | — | Optional site with `/aiostreams` and `/apple` setup guides linked from the Setup steps. |

## Sources and keys

| Variable | Default | What it does |
|---|---|---|
| `LANG_PREF` / `RESULT_LOCALE` | `ar` / — | Subtitle language wanted, and the language of the labels. |
| `UPSTREAM_BASE` | — | Extra Stremio subtitle addons (comma-separated manifest bases) for the instance's own config. |
| `STREAM_ADDONS` | — | Stream addons for the instance's own config. |
| `OPENSUBTITLES_API_KEY`, `SUBDL_API_KEY` | — | Server-wide provider keys (users bring their own on the public site). |
| `OS_DOWNLOAD_BUDGET` / `SUBDL_DOWNLOAD_BUDGET` | `90` / `45` | Daily downloads on those server keys. |
| `PROVIDER_SEARCH_DAILY_LIMIT` | `5000` | Daily searches per provider key (SubDL / SubSource answers are shared between installs for 4 h, so only searches that reach the provider count). |
| `COMMUNITY_SUBTITLES_BASE` | — | The community subtitles link (it holds a token: keep it in the env file). |
| `TORBOX_API_KEY` | — | TorBox key for the instance's own config. |
| `TMDB_API_KEY`, `TVDB_API_KEY` | — | Metadata for the website (search, library pages). |
| `CINEMETA_BASE` / `KITSU_META_BASE` | Stremio's public addons | Where episode and Kitsu→IMDb data come from. |
| `ONLY_SOURCES` / `DISABLED_SOURCES` | — | Limit or switch off sources (comma-separated ids). |
| `YIFY_SOURCE` | off | YIFY subtitles as a source. |
| `WYZIE_TOTAL_DAILY_CREDITS` | `5000` | Operator Wyzie key: credits per UTC day across every install and viewer (search 1, AI translation 25, verification 1). Each install also has 30 (+30 verification) and each viewer address (IPv6 /64) 60 (+60 verification). |
| `TEST_LIMIT_BYPASS_INSTALL_HASHES` | — | Installs (hashed) exempt from daily limits, for testing. |

## Ranking, checking and cleanup

| Variable | Default | What it does |
|---|---|---|
| `MAX_RESULTS` | `6` | Subtitles returned per title. |
| `VERIFY` / `VERIFY_LIMIT` / `VERIFY_SCAN_LIMIT` / `VERIFY_TIMEOUT_MS` / `VERIFY_CONCURRENCY` | on / `25` / `48` / `2500` / `24` | Download-and-check of candidates: how many, how long, how many at once. |
| `DOWNLOAD_CONCURRENCY` | `12` | Subtitle downloads at once. |
| `MAX_CONCURRENT_REQUESTS` | `8` | Subtitle-list searches running at once. |
| `CACHE_TTL` | `3600` | Seconds a subtitle list is kept. |
| `AUTO_SHIFT` | on | Fix timing automatically when the video's own timing is known. |
| `RELABEL`, `DEMOTE_FORCED`, `DROP_MISMATCHES`, `DROP_OTHER_LANGS` | on | Labelling and filtering of results. |
| `REMOVE_HI`, `REMOVE_CREDITS`, `FIX_UPPERCASE`, `FIX_OCR`, `FIX_OVERLAPS` | on, on, on, on, off | Default text cleanups (users can change theirs). |

## Video timing (TorBox and stream addons)

| Variable | Default | What it does |
|---|---|---|
| `VIDEO_READ_PACE_MS` / `VIDEO_READ_IN_FLIGHT` | `167` / `3` | Range reads per host: one every N ms, this many at once (TorBox's CDN blocks an IP for 300 s past about 500 a minute). |
| `VIDEO_READ_BUDGET_PER_MIN` / `VIDEO_READ_BURST_MS` | `0` / `50` | Per-minute read budget instead of a fixed pace (0 = fixed pace), and its burst spacing. |
| `HOME_SERVER` | `false` | The server shares its viewers' internet connection (home server): Setup offers VPS or Home for Real-Debrid and AllDebrid, and Home reads with the viewer's own key. The admin dashboard's Self-host tab overrides it. Never on a VPS or public server. |
| `AIOSTREAMS_WEBDAV_URL` / `AIOSTREAMS_WEBDAV_USER` / `AIOSTREAMS_WEBDAV_PASS` | unset | Your own AIOStreams' WebDAV share (for example `http://aiostreams:3000/webdav`). SubSyncer finds the played file in its Usenet library or its own torrent library by name and reads its timing from there. Give it an AIOStreams user with only the `webdav` permission: `AIOSTREAMS_AUTH=…,subsyncer:<password>` and `AIOSTREAMS_AUTH_PERMISSIONS=subsyncer=webdav` on AIOStreams (a user not listed there is an admin). The login reads the whole library: set it only on a server that serves you and your household. A private address is allowed here only. The admin **Self-host** tab (**Your own AIOStreams**) can hold the same address and login instead; values saved there win. |
| `AIOSTREAMS_LOGS_URL` / `AIOSTREAMS_LOGS_USER` / `AIOSTREAMS_LOGS_PASS` | unset | Your own AIOStreams (for example `http://aiostreams:3000`) and an AIOStreams **admin** login. AIOStreams' log API is admin only. When a clicked file fails, AIOStreams plays the next file in its failover chain, but the player keeps reporting the clicked file's name, size and hash. SubSyncer reads AIOStreams' log to find the file that really played and times subtitles against it, for any service in the chain (TorBox, Real-Debrid, AllDebrid, Usenet). With `AIOSTREAMS_WEBDAV_URL` too, it also tells apart two same-name copies of a Usenet release (AIOStreams adds `-<8 hex>` to the second): the copy the log shows AIOStreams importing for the play is the one read. Without the log, the newest copy is read. It only signs in and reads the log, at that address. Use a separate AIOStreams user (`AIOSTREAMS_AUTH=…,subsyncerlogs:<password>`, not listed in `AIOSTREAMS_AUTH_PERMISSIONS`) so you can remove it on its own, and set this only on a server that serves you and your household. The admin **Self-host** tab (**Your own AIOStreams**) can hold the same address and login instead; values saved there win. |
| `AIOSTREAMS_PUBLIC_HOSTS` | unset | More public AIOStreams instances (comma-separated hosts) to treat like the built-in list (ElfHosted, Viren, Midnight, Kuu, Yeb, ATBP, Omni, Wizaardd). SubSyncer never reads video through a public instance: its built-in Usenet rows, its own proxy and a picked Usenet link from it are skipped. TorBox rows on it, and rows on your own MediaFlow or StremThru proxy, still work. |
| `AUDIO_SYNC` | `false` | Time subtitles by the voices in videos with no subtitle track. The admin dashboard's Settings switch overrides it. See the README. |
| `AUDIO_SYNC_MAX_BYTES` / `AUDIO_SYNC_DAILY_BYTES` | 768 MiB / 20 GiB | Audio sync reads per video and per day. |
| `SELF_HOST_FEATURES` | unset | Set `false` on a public server. Home server, sync by audio, audio-only, voice gender and the WebDAV library then stay off, whatever the other variables or the dashboard's Self-host tab say. The dashboard refuses to turn them on, and the startup log names any that are set and ignored. The AIOStreams proxy services in the Self-host tab still work. |
| `VOICE_GENDER` | `false` | Self-hosted servers: AI Arabic translation hears the whole audio of the played video once and marks each line's voice low or high for the model (speaker gender). Reads the whole file. The admin dashboard's Self-host tab overrides it. See the README. |
| `VOICE_GENDER_MAX_GB` / `VOICE_GENDER_WAIT_MS` | 8 / 240000 | Largest file read for voice gender, and how long a translation waits for it. |
| `AUDIO_ONLY` | `false` | Test switch: time every video by audio only (ignores subtitle tracks inside videos, timings read from them, English reference subtitles and shared corrections). Turns audio sync on. The admin **Self-host** tab overrides it. |
| `VAD_MODEL_PATH` | `assets/vad/silero_vad.onnx` | The speech model audio sync uses. |
| `VIDEO_UNTRUSTED_DAILY_BYTES` | 2 GiB | Daily bytes read from videos that aren't TorBox. |
| `VIDEO_BACKGROUND_SAMPLING`, `VIDEO_BACKGROUND_SAMPLE_MAX_BYTES`, `VIDEO_BACKGROUND_SAMPLE_DAILY_BYTES` | on (`false` turns it off), 1 GiB, 20 GiB | Background sampling of TorBox videos for timing references. |
| `FFMPEG_PATH` / `FFPROBE_PATH` | on `PATH` | ffmpeg tools for embedded subtitle tracks and audio sync. |

## AI translation

| Variable | Default | What it does |
|---|---|---|
| `AI_ENABLED`, `AI_PROVIDER`, `AI_API_KEY`, `AI_MODEL`, `AI_SOURCE_LANGUAGE`, `AI_SHARE_PUBLIC` | off | AI for the instance's own config (users set their own on the public site). |
| `AI_SOURCE` | external first | `embedded` translates only the video's own text track. |
| `AI_DAILY_LIMIT` / `SYNC_DAILY_LIMIT` | `0` (unlimited) | Daily AI translations / syncs per install (the admin page can override). |
| `AI_QUEUE_GLOBAL_LIMIT` | `200` | Translations queued or running on the whole server ("Episodes per queue" in admin is per install). |
| `BUILTIN_OPENROUTER_KEY` / `BUILTIN_OPENROUTER_MODEL` | — / `deepseek/deepseek-v4.1-flash-1214` | A built-in AI key for users without one (off unless set). Arabic only; thinks at Low and reads the episode first (show card). |
| `BUILTIN_AI_DAILY_LIMIT` | `3` | Built-in key: translations per install and per address (an IPv6 /64 counts as one) per day. |
| `BUILTIN_AI_TOTAL_DAILY_LIMIT` | `100` | Built-in key: translations per day in all, across every install and address. |
