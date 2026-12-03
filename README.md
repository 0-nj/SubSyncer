<p align="center">
  <img src="assets/branding/subsyncer-icon-256.png" alt="" width="104" height="104">
</p>

<h1 align="center">SubSyncer</h1>

<p align="center"><b>Subtitles that fit the video you play.</b></p>

<p align="center"><a href="README.md">English</a> · <a href="README.ar.md">العربية</a></p>

<p align="center">
  <img src="docs/images/setup.jpg" alt="Setup page: connect your subtitle sources" width="49%">
  <img src="docs/images/browse.jpg" alt="Browse page: find a title and choose the subtitle version that fits your video" width="49%">
</p>

A subtitle addon for Stremio, Nuvio and other apps that use Stremio addons. It searches many subtitle sources, ranks the results for the file you play and checks and repairs their timing. AI translation with your own key is optional. Setup and results are available in English and Arabic.

## Features

- Subtitles from Community Subtitles, Subtitle Cat and keyless OpenSubtitles, plus optional SubDL, SubSource, OpenSubtitles, Wyzie and other Stremio subtitle addons.
- Ranking by release name, file hash and size, with timing checks against the video you play.
- Offset and frame-rate repair, credit and ad removal, hearing-impaired cleanup, ASS to SRT conversion.
- Video timing from TorBox, Premiumize, AIOStreams' built-in Usenet and, on a self-hosted server, any debrid or Usenet service through AIOStreams.
- Audio sync (optional): videos with no subtitle track are timed by where the voices start.
- Gemini and OpenRouter translation with your own key; dual subtitles for language learning.
- A private admin dashboard.

## Run it with Docker

You need Docker with the Compose plugin.

```sh
mkdir subsyncer && cd subsyncer
curl -fsSLO https://raw.githubusercontent.com/0-nj/SubSyncer/main/docker-compose.yml
curl -fsSL https://raw.githubusercontent.com/0-nj/SubSyncer/main/.env.example -o .env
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
| `stable` (also `latest`) | The tested version from `main`. Use this. |
| `beta` | New changes still being tried, from the `beta` branch. May break. |
| `1.2.3`, `1.2`, `1` | Fixed versions, from release tags. |

To switch, change the tag in `docker-compose.yml` (for example `ghcr.io/0-nj/subsyncer:beta`) and run `docker compose pull && docker compose up -d`. See [docs/docker-image.md](docs/docker-image.md).

## Admin dashboard

Open `PUBLIC_URL/admin/login`, or use the icon at the bottom of any page, and sign in with `ADMIN_USERNAME` and `ADMIN_PASSWORD` from `.env`. The password needs 12 or more characters. The dashboard shows installations, jobs, caches and reports, its **Settings** tab holds daily limits, and its **Self-host** tab holds the debrid and Usenet switch (with a tick box for each service) and audio sync.

## Debrid and Usenet through AIOStreams (self-hosted only)

Debrid services such as Real-Debrid and AllDebrid allow an account to be used from one IP address at a time. To sync a subtitle to your exact video, SubSyncer has to open the file you play from the server. On a public server that would be a second IP address, so this is **off** by default.

Turn it on only when SubSyncer runs on the same internet connection as the people who watch, for example a home server:

1. In the dashboard, open **Self-host**, tick **Read debrid and Usenet files through AIOStreams**, untick any service you don't want read, and press **Save**. You can also set `SELF_HOST_DEBRID=true` in `.env`; the dashboard choice wins.
2. In Setup, paste your AIOStreams manifest link under **Sync to your video**. AIOStreams must be reachable at a public `https://` address. Your own AIOStreams or a public one both work.

When you play a file, SubSyncer asks your AIOStreams for the title's streams again. It picks the cached row with the same file name and size as the file you play, from any debrid or Usenet service AIOStreams lists, and reads only small parts of it through AIOStreams' playback link: the start, the end and the subtitle track index. Uncached rows are never opened, and only one row is opened per file. If AIOStreams proxies its streams, the reads go through that proxy.

Turning on **SubSyncer streams** in Setup is the most reliable way: SubSyncer then knows exactly which row you picked.

## Audio sync

Some videos have no subtitle track to time by (many web releases and MP4 files). With audio sync on, SubSyncer times subtitles by where the voices start instead:

1. In the dashboard, open **Self-host**, tick **Time subtitles by the voices in videos with no subtitle track** and press **Save**, or set `AUDIO_SYNC=true` in `.env`. The same tab sets how much audio may be read per video and per day.
2. It works with every video source above: TorBox, Premiumize, AIOStreams' Usenet and, when self-hosted, any debrid or Usenet service.

It reads six 30-second audio windows spread over the video (five more when those hold too few voices: music, fights, silence), finds where speech starts with a small speech-detection model and matches subtitle line starts to them. A shift is applied only when it is clear: at least three windows agree, at least 35% of the voices meet a line, and it fits clearly better than any shift a second away. Subtitles made for 25 or 24 fps are tried at those rates too, and an opening up to two minutes longer or shorter is found with stricter tests. A subtitle that fits nowhere is listed as it came.

Audio is stored with the video, so a 30-second window costs about 30 seconds of the file: often 100–500 MB in all. That runs after the subtitle list answers; the timing is ready a minute or two later, for the next list and for the download. Limits: `AUDIO_SYNC_MAX_BYTES` per video (768 MiB) and `AUDIO_SYNC_DAILY_BYTES` per day (20 GiB). Audio results stay with the installation that read them and are not shared.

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

## License

MIT. See [LICENSE](LICENSE) and the license files under `assets/providers`, `assets/vad`, `src/video-sync` and `src/ai/terms` for bundled third-party parts.
