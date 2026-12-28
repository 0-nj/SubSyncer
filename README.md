<p align="center">
  <img src="assets/branding/subsyncer-icon-256.png" alt="" width="104" height="104">
</p>

<h1 align="center">SubSyncer</h1>

<p align="center"><b>Subtitles that fit the video you play.</b></p>

<p align="center"><a href="README.md">English</a> · <a href="README.ar.md">العربية</a> · <a href="https://subsyncer.wixct.cc">Public instance</a></p>

<p align="center">
  <img src="docs/images/setup.jpg" alt="Setup page: connect your subtitle sources" width="49%">
  <img src="docs/images/browse.jpg" alt="Browse page: find a title and choose the subtitle version that fits your video" width="49%">
</p>

A subtitle addon for Stremio, Nuvio and other apps that use Stremio addons. It searches many subtitle sources, ranks the results for the file you play and checks and repairs their timing. AI translation with your own key is optional. Setup and results are available in English and Arabic.

## Docker images

Copy the one you want:

**Stable** (tested, use this):

```
ghcr.io/0-nj/subsyncer:stable
```

**Beta** (newest changes, may break):

```
ghcr.io/0-nj/subsyncer:beta
```

Both run on `linux/amd64` and `linux/arm64`. To start one, see [Run it with Docker](#run-it-with-docker).

## Features

- Subtitles from Community Subtitles, Subtitle Cat and keyless OpenSubtitles, plus optional SubDL, SubSource, OpenSubtitles, Wyzie and other Stremio subtitle addons.
- Ranking by release name, file hash and size, with timing checks against the video you play.
- Offset and frame-rate repair, credit and ad removal, hearing-impaired cleanup, ASS to SRT conversion.
- Video timing from TorBox, Premiumize, AIOStreams' built-in Usenet and any debrid or Usenet service behind your AIOStreams proxy.
- Audio sync (optional): videos with no subtitle track are timed by where the voices start.
- Gemini and OpenRouter translation with your own key; dual subtitles for language learning.
- A private admin dashboard.

## Run it with Docker

You need Docker with the Compose plugin.

```sh
mkdir subsyncer && cd subsyncer
curl -fsSLO https://raw.githubusercontent.com/0-nj/SubSyncer/stable/docker-compose.yml
curl -fsSL https://raw.githubusercontent.com/0-nj/SubSyncer/stable/.env.example -o .env
# Edit .env: set PUBLIC_URL, ADMIN_USERNAME and ADMIN_PASSWORD at least.
docker compose up -d
```

Open `PUBLIC_URL/configure`, enter your keys and press **Create install link**, then install it in Stremio or Nuvio.

Stremio apps need HTTPS for any address other than `127.0.0.1`. Put a reverse proxy such as Caddy, Traefik or nginx in front, or use a tunnel, and set `PUBLIC_URL` to that HTTPS address.

To update:

```sh
docker compose pull && docker compose up -d
```

Your settings and caches are kept in the `subsyncer-data` volume.

The image is `ghcr.io/0-nj/subsyncer` for `linux/amd64` and `linux/arm64`:

| Tag | What it is |
|---|---|
| `stable` | The tested version from the `stable` branch. Use this. |
| `beta` | New changes still being tried, from the `beta` branch. May break. |
| `1.2.3`, `1.2`, `1` | Fixed versions, from release tags. |

To switch, change the tag in `docker-compose.yml` (for example `ghcr.io/0-nj/subsyncer:beta`) and run `docker compose pull && docker compose up -d`. See [docs/docker-image.md](docs/docker-image.md).

## .env

All settings live in one file, `.env`, next to `docker-compose.yml`. Start from **[.env.example](.env.example)**: every group in it says what it is for. Only the first group is required; leave the rest empty to keep it off. Every variable with its default is in [docs/settings.md](docs/settings.md).

| Group | What it is for |
|---|---|
| Required: `PUBLIC_URL`, `PUBLIC_MODE`, `CONFIG_DIR` | The website and install links. |
| Admin: `ADMIN_USERNAME`, `ADMIN_PASSWORD` | Sign-in to the dashboard. |
| TMDB: `TMDB_API_KEY` or `TMDB_ACCESS_TOKEN` | Titles and posters, checking a stream's file name is the right title, anime season numbers, cast names and genders for AI translation. Recommended. |
| TVDB: `TVDB_API_KEY`, `TVDB_PIN` | Episode order and names when TMDB's differ (anime). |
| Subtitle sources: `OPENSUBTITLES_API_KEY`, `SUBDL_API_KEY`, `THESUBTITLEDB_API_KEY`, … | Server-wide keys. People can also add their own in Setup. |
| WebDAV: `AIOSTREAMS_WEBDAV_URL`, `_USER`, `_PASS` | Timing from the file you play in your own AIOStreams' Usenet or torrent library. Self-host only. |
| AIOStreams log: `AIOSTREAMS_LOGS_URL`, `_USER`, `_PASS` | Timing to the file AIOStreams really played after a failover. Self-host only. |
| `AUDIO_SYNC` | Timing by the voices, for videos with no subtitle track. Self-host only. |
| `VOICE_GENDER` | Man or woman voice per line, for AI Arabic translation. Self-host only. |
| `AI_SHARE` | Send your public AI Arabic subtitles and ad lines to the public SubSyncer for review, and get its approved subtitles and ad list back. Self-host only, off by default. |
| `HOME_SERVER` | Real-Debrid and AllDebrid with the viewer's own key, and local AI links. Only on a server at home. |
| `SELF_HOST_FEATURES=false` | Locks every self-host feature off on a public server. |
| Server, AI, site links | Ports, proxies, limits, the server's own AI key, your Ko-fi and X links. |

Keys and passwords are secrets: keep `.env` readable by you only (`chmod 600 .env`). After a change, run `docker compose up -d`.

**WebDAV in two steps.** Make a long password first, for example with `openssl rand -hex 24`.

1. In AIOStreams' own `.env`, keep your admin login first and add a second user, `subsyncer`, that may only use WebDAV. Restart AIOStreams.

```env
# AIOStreams .env
BASE_URL=https://aiostreams.example.com
AIOSTREAMS_AUTH=admin:MyAdminPassword,subsyncer:3f9c1e7a5b2d8f4e6a0c9b1d7e3f5a2c8b4d6e0f1a3c5e7b
AIOSTREAMS_AUTH_PERMISSIONS=subsyncer=webdav
```

2. In SubSyncer's `.env`, put the same user and password. Restart SubSyncer (`docker compose up -d`).

```env
# SubSyncer .env
AIOSTREAMS_WEBDAV_URL=http://aiostreams:3000/webdav
AIOSTREAMS_WEBDAV_USER=subsyncer
AIOSTREAMS_WEBDAV_PASS=3f9c1e7a5b2d8f4e6a0c9b1d7e3f5a2c8b4d6e0f1a3c5e7b
```

Use `http://aiostreams:3000` when both run in the same Docker network, otherwise your AIOStreams' `https://` address. Never give SubSyncer your admin login for this: it is used on every play.

## Admin dashboard

Open `PUBLIC_URL/admin/login`, or use the icon at the bottom of any page, and sign in with `ADMIN_USERNAME` and `ADMIN_PASSWORD` from `.env`. The password needs 6 or more characters; a longer one is safer on a server anyone can reach. The dashboard shows installations, jobs, caches and reports, its **Settings** tab holds daily limits, and its **Self-host** tab holds a tick box for each debrid and Usenet service read through the AIOStreams proxy, and audio sync.

## AIOStreams

SubSyncer works with AIOStreams in three ways. The first is for everyone. The other two are for people who run SubSyncer next to their own AIOStreams.

| Feature | Who sets it up | AIOStreams login |
|---|---|---|
| [Debrid and Usenet through the AIOStreams proxy](#debrid-and-usenet-through-the-aiostreams-proxy) | each user, in Setup | none: the manifest link is enough |
| [Usenet and torrent libraries over WebDAV](#usenet-and-torrent-libraries) | the server owner, in the dashboard | a user that may only use WebDAV |
| [Which file AIOStreams really played](#which-file-aiostreams-really-played) | the server owner, in the dashboard | an admin user |

### Debrid and Usenet through the AIOStreams proxy

Debrid services such as Real-Debrid and AllDebrid allow an account to be used from one IP address at a time. To sync a subtitle to your exact video, SubSyncer has to read parts of the file you play. It never opens a debrid file from its own address; it reads only through your AIOStreams' proxy, which downloads the file for your player and for SubSyncer alike, so the service sees one IP address: your AIOStreams'.

1. In AIOStreams, turn on its proxy (built-in) for the services you use.
2. In Setup, paste your AIOStreams manifest link under **Sync to your video**. AIOStreams must be reachable at a public `https://` address.

When you play a file, SubSyncer asks your AIOStreams for the title's streams again. It picks the cached row with the same file name and size as the file you play, from any debrid or Usenet service AIOStreams lists, and reads only small parts of it through that row's proxy link: the start, the end and the subtitle track index. Rows that are not proxied and uncached rows are never opened, and only one row is opened per file. The dashboard's **Self-host** tab can leave out any service.

Turning on **SubSyncer streams** in Setup is the most reliable way: SubSyncer then knows exactly which row you picked.

Usenet rows and proxied debrid rows are read only from an AIOStreams someone runs for themselves, never from a public instance (ElfHosted, Viren and the other community hosts).

**Home server.** If SubSyncer runs at home, on the same internet connection as the people who watch, tick **Home server** in the dashboard's **Self-host** tab (or set `HOME_SERVER=true`). Setup then asks *Where is SubSyncer hosted?* for Real-Debrid and AllDebrid: **VPS** keeps the proxy way above, **Home** takes the viewer's own API key and reads the file their debrid addon just opened (Real-Debrid downloads, AllDebrid ready magnets). The account still sees one IP address, because the server shares their connection. Never tick it on a VPS.

### Your own AIOStreams: logins

The library and log features read your AIOStreams directly, with logins you add to it. The server owner sets them once, in the admin dashboard or in SubSyncer's `.env`. The people who install the addon never see or enter them. These logins can see your whole library and log, so use them only on a server that serves you and your household.

**1. Add the logins in AIOStreams.** AIOStreams keeps its users in `AIOSTREAMS_AUTH` as `name:password` pairs. A user not listed in `AIOSTREAMS_AUTH_PERMISSIONS` is an admin.

```env
# AIOStreams .env
AIOSTREAMS_AUTH=you:<your password>,subsyncer:<password 1>,subsyncerlogs:<password 2>
AIOSTREAMS_AUTH_PERMISSIONS=subsyncer=webdav
```

- `subsyncer` may only use WebDAV. Don't give the library feature an admin login: it is used on every play.
- `subsyncerlogs` is an admin, because AIOStreams has no narrower permission for its log. You can use your own admin login instead. A separate user lets you remove SubSyncer's access without changing your own password.

Restart AIOStreams.

**2. Give SubSyncer the logins.** Open the admin dashboard's **Self-host** tab. Under **Your own AIOStreams**, enter the AIOStreams address and the two logins, press **Save**, then **Test connection**. Passwords stay on the server: the dashboard only shows that one is saved, and an empty password box keeps it.

Or put them in SubSyncer's `.env`, or in an env file only you can read. Values saved in the dashboard win over these:

```env
# Usenet and torrent libraries
AIOSTREAMS_WEBDAV_URL=http://aiostreams:3000/webdav
AIOSTREAMS_WEBDAV_USER=subsyncer
AIOSTREAMS_WEBDAV_PASS=<password 1>

# Which file AIOStreams really played
AIOSTREAMS_LOGS_URL=http://aiostreams:3000
AIOSTREAMS_LOGS_USER=subsyncerlogs
AIOSTREAMS_LOGS_PASS=<password 2>
```

Use the address SubSyncer reaches AIOStreams at: `http://aiostreams:3000` when both run in the same Docker network, otherwise your AIOStreams' own `https://` address. Each group works alone, so set only the one you want. Restart SubSyncer.

### Usenet and torrent libraries

With the WebDAV login set, SubSyncer finds the file you play in AIOStreams' built-in Usenet library, or in the library of its own torrent engine, and reads its timing straight from it, 4K remuxes included.

AIOStreams sometimes holds two copies of one release under the same name, and adds `-<8 characters>` to the second one. SubSyncer reads the copy the log shows AIOStreams opening for your play. Without the log login, it reads the newest copy. A copy whose size doesn't match the file you play is never used.

### Which file AIOStreams really played

When the file you click fails (a TorBox download that won't start, an NZB that won't grab), AIOStreams quietly plays the next file in its failover chain. Your player still reports the clicked file, so subtitles would be timed against a file you aren't watching. With the log login set, SubSyncer reads AIOStreams' log to find the file that really played. This works for every service in the chain: TorBox, Real-Debrid, AllDebrid and Usenet.

Some players send no file name at all. SubSyncer then looks in the same log for the file of that movie or episode clicked last, within 3 minutes, finds it through your own connections (TorBox, the AIOStreams link or library), and marks the subtitles as timed from a guessed file. If two viewers open different versions of the same title within those minutes, one of them can get subtitles timed to the other's file.

How SubSyncer uses the login:

- It signs in the way the AIOStreams dashboard does and keeps the session for 30 minutes.
- It reads only the last 10 minutes of the log, and only the failover and import lines.
- It sends the login to the `AIOSTREAMS_LOGS_URL` address only and never follows a redirect.
- If the log can't be read, subtitles are found as before.

AIOStreams' log doesn't say which of its users played what, so SubSyncer matches a play by file name and time. On an AIOStreams shared by many people, two of them starting the same file within a few minutes could be mixed up.

### Public servers

Running a public server? Set `SELF_HOST_FEATURES=false`. Home server, sync by audio, voice gender, the WebDAV library and the AIOStreams log then stay off, even if a variable or a dashboard tick says otherwise.

## Audio sync

Some videos have no subtitle track to time by (many web releases and MP4 files). With audio sync on, SubSyncer times subtitles by where the voices start instead:

1. In the dashboard, open **Self-host**, tick **Time subtitles by the voices in videos with no subtitle track** and press **Save**, or set `AUDIO_SYNC=true` in `.env`. The same tab sets how much audio may be read per video and per day.
2. It works with every video source above: TorBox, Premiumize, AIOStreams' Usenet and any service behind the AIOStreams proxy.

It reads six 30-second audio windows spread over the video (five more when those hold too few voices: music, fights, silence), finds where speech starts with a small speech-detection model and matches subtitle line starts to them. A shift is applied only when it is clear: at least three windows agree, at least 35% of the voices meet a line, and it fits clearly better than any shift a second away. Subtitles made for 25 or 24 fps are tried at those rates too, and an opening up to two minutes longer or shorter is found with stricter tests. A subtitle that fits nowhere is listed as it came.

Audio is stored with the video, so a 30-second window costs about 30 seconds of the file: often 100–500 MB in all. That runs after the subtitle list answers; the timing is ready a minute or two later, for the next list and for the download. Limits: `AUDIO_SYNC_MAX_BYTES` per video (768 MiB) and `AUDIO_SYNC_DAILY_BYTES` per day (20 GiB). Audio results stay with the installation that read them and are not shared.

### Voice gender for AI Arabic (self-hosted only)

Arabic changes its words for the gender of who speaks and who is addressed, and English often does not say. With `VOICE_GENDER=true` in `.env` (or the **Self-host** tab's voice gender tick), an AI Arabic translation of a video you play first hears the video's whole audio once, measures the pitch of the voice on each line and tells the model "low" (almost always a man) or "high" (a woman or a child). The model and the quality check use it for the speaker only, never for who is addressed.

It reads the **whole** file (up to `VOICE_GENDER_MAX_GB`, 8 GB) through your own debrid or AIOStreams connection, and decodes the audio on this server (a minute or two of CPU for an episode). The translation waits for it up to `VOICE_GENDER_WAIT_MS` (4 minutes) and then goes on without it. The result stays in memory for 24 hours for that video and installation. Off by default; the public addon leaves it off.

### Share AI subtitles and ad lines (self-hosted only)

Tick **Share with the SubSyncer hub (AI subtitles and ad lines)** in the dashboard's **Self-host** tab (or set `AI_SHARE=true`). It is off until you turn it on.

- **What is sent:** each new public AI subtitle made on your server. That is the subtitle text, the IMDb id, season and episode, the languages, the AI provider and model, the title and the release name. Nothing else: no keys, no installations, nothing about who watches. Uploads, dialect files and your own OpenAI-compatible link are never sent.
- **Where:** to `AI_SHARE_URL`, which is `https://subsyncer.wixct.cc` by default. Your server gets its own key there the first time it sends. Files wait for review there, then everyone gets them.
- **What you get:** for the title being played, your server also shows the hub's approved AI subtitles. It asks once every 6 hours per title.
- **Ad lines:** once a day, your server also sends the lines its AI translations marked as ads, the lines learned across titles, and your own Block and Allow choices from the **Ads** tab. Only the line text is sent. Every 6 hours your server reads the hub's reviewed Block and Allow list, shown in the Ads tab as **From the hub**. Your own Block or Allow on a line always wins.

The dashboard shows how many files were sent, refused or are waiting. If the hub is down, files wait and are sent later.

Running a hub yourself? Set `AI_SHARE_RECEIVE=true`. Files other servers send then wait in the **Uploads** tab until you make them public. The **Sharing servers** table there lets you auto-approve or block each server. Ad lines from those servers show in the **Ads** tab under **From sharing servers**, with how many servers reported each one. Nothing is removed until you block it, and your Block and Allow list then goes to every sharing server.

## Build from source

Node.js 22.13+ (24 recommended) and pnpm 10.32.1:

```sh
corepack enable
pnpm install --frozen-lockfile
cp .env.example .env
pnpm dev
```

```sh
pnpm typecheck
pnpm test
pnpm build
```

To build the image yourself, set `build: .` in `docker-compose.yml` instead of `image:` and run `docker compose up -d --build`.

## More

- [Every setting](docs/settings.md)
- [Video timing](docs/video-timing.md)
- [AI subtitles](docs/ai-subtitles.md)
- [Admin dashboard](docs/admin-dashboard.md)

## Security

Install links contain your settings and keys. Keep them private. Keep `.env` and the data volume private as well: the volume holds the keys that encrypt saved settings.

## Credits

- [Stremio Community Subtitles](https://github.com/skoruppa/stremio-community-subtitles) by [skoruppa](https://github.com/skoruppa) (MIT). It is one of the built-in subtitle sources, and several parts of SubSyncer follow its work: the Napisy24 source, searching anime under the season numbers subtitle sites use, dropping files that belong to another episode, asking for Latin American Spanish, and sharing remembered search results. Its license is in [assets/providers/LICENSE-CommunitySubtitles.txt](assets/providers/LICENSE-CommunitySubtitles.txt).
- Every subtitle source SubSyncer searches, and the people who write and upload the subtitles there.

## License

MIT. See [LICENSE](LICENSE) and the license files under `assets/providers`, `assets/vad`, `src/video-sync` and `src/ai/terms` for bundled third-party parts.
