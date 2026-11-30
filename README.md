# TuneCloud

A self-hosted music server with a React web player, an OpenSubsonic-compatible API, and a Docker-to-Kubernetes delivery pipeline.

[Website](https://tunecloud.skippingclass.xyz/) · [Quickstart](#quickstart) · [Development](#development) · [GitOps repository](https://github.com/skippingclass/TuneCloud-GitOps)

![TuneCloud home and album spotlight](pictures/01_home_hub.png)

## Features

- **Your music, on your server.** Scan local folders, browse multi-disc albums and artists, search the library, and manage playlists and favorites.
- **Web player & PWA.** Floating player, mobile now-playing view, dual-deck Web Audio gapless transitions, Apple Music animated covers, Kawarp liquid artwork ambience, editable queue, sleep timer, full-size cover viewer, themes (Midnight by default), punctuation-insensitive search, and exact-position session restore. Installable as a PWA on desktop and mobile (streaming only; offline playback is not supported).
- **Synchronized lyrics.** Line-level and syllable-level bloom highlighting, animated background vocals, interlude waiting dots, auto-scroll, click-to-seek, and per-user source priority/toggles across local `.lrc`/`.txt` files, embedded tags, [Spicy Lyrics API](https://developers.spicylyrics.org), [lrc.red](https://lrc.red), and [LRCLIB](https://lrclib.net).
- **Subsonic / OpenSubsonic clients.** Direct bit-perfect streaming with HTTP range requests (plus optional on-the-fly Opus/AAC/MP3 transcoding when requested), search, playlists, favorites, ratings, lyrics, scrobbling, and saved play queues.
- **Last.fm scrobbling.** Per-user OAuth connection in **Settings → Last.fm**, persistent PostgreSQL delivery queue with automatic retries, configurable thresholds, track/artist rules, and first-artist selection.
- **Incremental library scans.** Fast Rust-backed file discovery and fingerprinting, preserving track IDs, playlists, favorites, and play history across moves and temporary unmounts.
- **Multi-user & tag editing.** Admin-managed accounts, personal listening history with bulk track selection, session revocation, and optional tag editing for MP3, FLAC, Ogg, Opus, M4A, WAV, WMA, and AAC.

## Screenshots

Desktop screenshots are captured at 1920 × 1080; mobile at 390 × 844. Select any image to view it at full resolution.

<table>
  <tr>
    <td width="50%">
      <a href="pictures/02_floating_player.png"><img src="pictures/02_floating_player.png" alt="Floating player with playback controls and queue access" width="100%" /></a>
      <p><strong>Floating player</strong><br />Playback, seeking, lyrics, and queue controls stay within reach.</p>
    </td>
    <td width="50%">
      <a href="pictures/05_album_detail.png"><img src="pictures/05_album_detail.png" alt="Album artwork, metadata, and track list" width="100%" /></a>
      <p><strong>Album view</strong><br />Artwork, credits, track order, and audio format in one place.</p>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <a href="pictures/03_albums_toolbar.png"><img src="pictures/03_albums_toolbar.png" alt="Album library with search, filters, and sorting" width="100%" /></a>
      <p><strong>Album library</strong><br />Search, filter, and sort across the collection.</p>
    </td>
    <td width="50%">
      <a href="pictures/04_compact_grid.png"><img src="pictures/04_compact_grid.png" alt="Compact album grid showing more releases per row" width="100%" /></a>
      <p><strong>Compact layout</strong><br />A denser grid for browsing larger libraries.</p>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <a href="pictures/08_now_playing.png"><img src="pictures/08_now_playing.png" alt="Desktop now-playing panel with artwork and expandable lyrics" width="100%" /></a>
      <p><strong>Now playing</strong><br />Artwork and track details, expandable lyrics, and quick access to the queue.</p>
    </td>
    <td width="50%">
      <a href="pictures/09_queue.png"><img src="pictures/09_queue.png" alt="Playback queue with the current track and upcoming songs" width="100%" /></a>
      <p><strong>Playback queue</strong><br />Upcoming songs, reordering, and saving the queue as a playlist.</p>
    </td>
  </tr>
</table>

<details>
<summary>Lyrics and mobile views</summary>

<p><strong>Line-synchronized lyrics</strong> — artwork-derived colors, active line tracking, and hover playback controls.</p>
<a href="pictures/06_karaoke_lyrics.png"><img src="pictures/06_karaoke_lyrics.png" alt="Lyrics screen with a highlighted line, cover artwork, and playback controls" width="100%" /></a>

<p><strong>Mobile home and player</strong> — compact album spotlight and full now-playing screen.</p>
<a href="pictures/07_mobile.png"><img src="pictures/07_mobile.png" alt="Mobile home with a compact album spotlight and mini player" width="320" /></a>
<a href="pictures/10_mobile_now_playing.png"><img src="pictures/10_mobile_now_playing.png" alt="Mobile now-playing screen with large artwork and playback controls" width="320" /></a>

</details>

<details>
<summary>Interface demos · 1920 × 1080</summary>

**Home and playback queue** — opening the queue reflows album cards smoothly without shrinking them.

![Home and queue demo](pictures/home_demo.gif)

[MP4](pictures/home_demo.mp4) · [WebM](pictures/home_demo.webm)

**Synchronized lyrics, animated artwork & flowing ambience** — bleood — “peeley”, powered by Spicy Lyrics syllable sync with animated background vocals, Apple Music motion artwork, and liquid artwork ambience.

![Synchronized lyrics demo](pictures/lyrics_demo.gif)

[MP4](pictures/lyrics_demo.mp4) · [WebM](pictures/lyrics_demo.webm)

</details>

## DevOps focus

TuneCloud is primarily a DevOps portfolio project, with a working music server as the application behind it. The focus is on the full delivery and operations lifecycle: container builds, automated checks, image publishing, GitOps deployments to Kubernetes, persistent storage, health checks, and monitoring with Prometheus and Grafana. Application code lives here; Helm charts and deployment configuration are maintained in the separate [TuneCloud-GitOps repository](https://github.com/skippingclass/TuneCloud-GitOps).

## Quickstart

Requires Docker Compose and a local folder containing your music.

```bash
git clone https://github.com/skippingclass/TuneCloud.git
cd TuneCloud
cp .env.example .env
```

Edit `.env` before starting:

| Variable | Set it to |
| --- | --- |
| `MUSIC_DIR` | Absolute path to your music folder |
| `POSTGRES_PASSWORD` | A unique database password |
| `JWT_SECRET` | Optional — auto-generated and saved in PostgreSQL on first boot if omitted, or set your own 32+ char secret (`openssl rand -hex 32`) |
| `ADMIN_PASSWORD` | Initial administrator password (12–72 UTF-8 bytes) |
| `APP_PORT` | Public HTTP port (default `80`) |
| `COOKIE_SECURE` | `true` behind HTTPS; `false` for local HTTP |

```bash
docker compose up -d
```

Open `http://YOUR_SERVER:APP_PORT`, sign in with `ADMIN_USERNAME` (default `admin`) and your `ADMIN_PASSWORD`, and trigger a library scan. The web player, REST API, and Subsonic API all share the same public port.

To build images locally instead of pulling from GHCR:

```bash
docker compose up -d --build
```

### Configuration

All options are documented in [`.env.example`](.env.example). A few notable settings:

- **Storage & tag editing:** Music is mounted read-only by default (`pgdata` and `covers_data` persist PostgreSQL and cached artwork). To enable tag editing, set `TAG_EDITING_ENABLED=true` and `MUSIC_MOUNT_MODE=rw` (or `readOnly: false` in Kubernetes) with write permissions for UID/GID `1000`.
- **Reverse proxy & Subsonic:** Set `PUBLIC_URL` (e.g. `https://music.example.com`) so OpenSubsonic image URLs and Last.fm callbacks resolve to your public origin. Set a stable `SUBSONIC_ENCRYPTION_KEY` before rotating `JWT_SECRET` to preserve stored Subsonic credentials.
- **Last.fm:** Create a [Last.fm API application](https://www.last.fm/api/account/create) with callback `PUBLIC_URL/settings` and set `PUBLIC_URL`, `LASTFM_API_KEY`, `LASTFM_API_SECRET`, and a 32+ character `LASTFM_ENCRYPTION_KEY` (HTTPS required outside localhost). Users then connect in **Settings → Last.fm**.
- **Lyrics & artist portraits:** Set `SPICY_LYRICS_API_KEY` to enable [Spicy Lyrics API](https://developers.spicylyrics.org) (community syllable syncs, Apple Music, and Spotify hierarchy) as the primary online lyrics provider. Set `LRC_RED_CONTACT_EMAIL` to enable [lrc.red](https://lrc.red) lookups before the LRCLIB fallback. Set `SPOTIFY_CLIENT_ID` and `SPOTIFY_CLIENT_SECRET` to use Spotify before the Deezer fallback for artist images.

## Architecture

Nginx serves the React SPA and proxies `/api/` and `/rest/` to Fastify. The server indexes the music library into PostgreSQL and caches artwork on disk.

| Layer | Technologies |
| --- | --- |
| Web interface | React 18, Vite 7, Tailwind CSS 4, Lucide |
| API & storage | Node.js 22+, Fastify 5, PostgreSQL 16 |
| File discovery & hashing | Rust native helper (with JavaScript fallback) |
| Integrations | Subsonic / OpenSubsonic, Last.fm, Spicy Lyrics API, lrc.red, LRCLIB, Spotify / Deezer |
| Containers & deployment | Docker Compose, Nginx, Kubernetes (k3s), Helm, Argo CD |
| Delivery & monitoring | GitHub Actions, GHCR, Prometheus, Grafana |

[![Application, delivery pipeline, and monitoring architecture](pictures/full.png)](pictures/full.png)

<details>
<summary>Individual architecture diagrams</summary>

**Continuous integration**

![CI pipeline](pictures/1.png)

**GitOps delivery**

![CD pipeline](pictures/2.png)

**Monitoring**

![Monitoring stack](pictures/3.png)

</details>

### Delivery and operations

CI runs Rust checks and tests, server syntax and PostgreSQL integration tests (both Rust and JS engines), an Alpine container parity check, client tests, and a production build. Pushes to `main` publish `latest` and short-SHA images to GHCR and update [TuneCloud-GitOps](https://github.com/skippingclass/TuneCloud-GitOps), which Argo CD reconciles into k3s.

For a manual Helm installation:

```bash
git clone https://github.com/skippingclass/TuneCloud-GitOps.git
helm install tunecloud ./TuneCloud-GitOps/tunecloud \
  --namespace tunecloud --create-namespace
```

The API exposes `/api/health` (liveness), `/api/ready` (database readiness), and `/metrics` (Prometheus metrics for library size, scans, and active streams).

## Development

Requires Node.js 22.15+ and PostgreSQL. Copy [`server/.env.example`](server/.env.example) to `server/.env` and configure your local database and music path.

```bash
npm ci
npm ci --prefix server
npm ci --prefix client
npm run db:migrate
npm run dev
```

Vite serves the frontend on port `5173` and proxies API requests to Fastify on port `4000`.

```bash
npm run check --prefix server
npm test
npm run build
```

Database integration tests run when `TEST_DATABASE_URL` is set, or automatically via a disposable PostgreSQL cluster using `bash server/scripts/test-postgres.sh`.

### Rust scanner

Directory traversal and SHA-256 audio fingerprinting are handled by a small Rust helper (`/app/bin/tunecloud-scanner` in Docker). Containers default to `SCANNER_ENGINE=rust` (set `SCANNER_ENGINE=js` to roll back; local dev defaults to `auto`). Configure worker concurrency with `RUST_SCANNER_WORKERS` (`1`–`32`, default `4`).

Build and test locally with Rust 1.91.1+:

```bash
npm run scanner:build --prefix server
npm run scanner:test --prefix server
SCANNER_ENGINE=rust npm run test:scanner --prefix server
```

## Credits and license

- Contact: [itzmeowzer@gmail.com](mailto:itzmeowzer@gmail.com)
- Last.fm scrobbling workflow inspired by [Pano Scrobbler](https://github.com/kawaiiDango/pano-scrobbler) (GPL-3.0-or-later), independently implemented for TuneCloud.
- Design process adapted from [unslop](https://github.com/heydamir/unslop) by Damir Sokolovsky (@heydamir), licensed under CC BY 4.0.
- Album artwork and lyrics belong to their respective rights holders.
- TuneCloud is licensed under [GPL v3.0](LICENSE).
