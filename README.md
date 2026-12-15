# Podsync

![Podsync](docs/img/logo.png)

[![CI](https://github.com/quietdoji/podsync/actions/workflows/ci.yml/badge.svg)](https://github.com/quietdoji/podsync/actions?query=workflow%3ACI)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

Podsync converts YouTube, Vimeo, Odysee, Rumble, SoundCloud, Twitch, and local JSON playlist sources into RSS podcast feeds so you can download, sync, and listen to episodes offline in any podcast client.

> **Fork Notice:** Maintained fork of [`mxpv/podsync`](https://github.com/mxpv/podsync) adding **Odysee**, **Rumble**, and **Local JSON** feed support, a unified **Web Console & Built-In Media Player** (`/`, `/scout/`, `/admin/`), an **Admin API** (live hot-reload, **Sync now**, failed-episode retry, and episode purge), **time-based retry backoff**, **custom filename templates + migration**, hardened non-root Docker execution, and the optional [**PodSync Scout**](./scout/README.md) companion service.

---

## 🖥️ Web Console

**Afterglow** brings downloads, Scout Radar and Sync Control together in a responsive dark interface. All scripts and styles are served locally. The screenshots below use sample feeds and artwork.

### Recent downloads and built-in player (`/`)

Browse downloaded episodes grouped by RSS publication date. Filter by feed or format, reverse the order, or press **/** to search. Select the title or **•••** for the full description, original link, file download and feed actions.

Select the cover to play or pause. The player stays available across views with speed controls, 15-second rewind, 30-second skip, session resume and a floating video monitor.

![Afterglow downloads grouped by publication date](docs/img/ui-episodes.png)

<details>
<summary>Mobile preview</summary>

![Recent downloads on a phone](docs/img/ui-mobile.png)

</details>

### Admin Sync Control & 12-Week Ingest Heatmap (`/admin/`)

Monitor running and scheduled feeds ordered by priority, trigger immediate **Sync now** updates, expand failed downloads to inspect retry backoff schedules or **Retry Immediately**, hot-reload `config.toml`, and track 12-week ingest volume.

![Podsync Admin Sync Control](docs/img/ui-admin-sync.png)

### PodSync Scout — Automated Interview Discovery (`/scout/`)

Optional companion service that searches YouTube for long-form interviews featuring your watched guests, verifies candidates locally with **Ollama** before adding them to `Auto Podcasts`, and lets you play, trust, or block-and-purge channels in one click.

![PodSync Scout Discovered Interviews](docs/img/ui-scout-radar.png)

### Spam, Clickbait & Duplicate Clip Deflection

Third-party AI-narrated reaction uploads, shorter highlight clips uploaded on the same channel within your dedupe window, non-English uploads, and blocklisted channels are deflected automatically—with `+ Grab Anyway` rescue if you ever want an excluded video.

![PodSync Scout Filtered Spam and Clips](docs/img/ui-scout-filtered.png)

### Watched Voices & Ollama Spam Shield Rules

Configure per-guest search queries, minimum duration and max age filters, local Ollama classification model + subscriber fallback threshold, same-channel clip dedupe window, and trusted/blocked channel policies.

![PodSync Scout Rules and Ollama Shield](docs/img/ui-scout-shield.png)

---

## ✨ Features

- **Unified Web Console (`/`, `/scout/`, `/admin/`):** Single-page dark-mode console with built-in audio/video playback, a 12-week activity heatmap in Sync Control, strict `'self'` CSP (zero external scripts/fonts), and CSRF-protected mutations.
- **Platforms:** YouTube (channels, handles, playlists), Vimeo, Odysee, Rumble (channels, playlists, single videos), SoundCloud playlists, Twitch archives, and local read-only JSON feeds (`file:///...json`).
- **Media & Encoding:** Configurable audio/video format, quality (`high`/`low`), `max_height`, custom `yt-dlp` formats/args, MP3 encoding, and automatic `yt-dlp` self-updates.
- **Scheduling & Reliability:** Per-feed `update_period` or `cron_schedule`, HTTP 429 exponential rate-limit backoff, and time-based episode download retry backoff (automatically resets when `yt-dlp` updates).
- **Admin API & Web UI (`/admin/`):**
  - **Sync now:** Trigger immediate manual updates for one or all feeds with live sync status.
  - **Failed episode management:** Inspect failed downloads with retry schedules and trigger immediate per-episode retries.
  - **Episode deletion/purge:** Remove unwanted downloaded media files and rebuild the RSS feed immediately (`DELETE /admin/feeds/{id}/episodes/{episode}`).
  - **Config hot-reload:** Optional runtime config management with atomic TOML writes, ETag concurrency control, and read-only default (`allow_config_edit = false`).
- **Filtering & Customization:** Regex title/description include/exclude filters, min/max duration and age filters ([docs/filters.md](./docs/filters.md)), custom RSS metadata/artwork, OPML export, rolling cleanup (`keep_last`), configurable `filename_template`, and download/error exec hooks.
- **Companion Service (`scout/`):** Optional [PodSync Scout](./scout/README.md) container for automated YouTube interview discovery with local Ollama spam filtering, English-only filtering, same-channel clip detection, and a LAN triage UI.
- **Hardened Docker Runtime:** Runs as non-root UID/GID `10001`, supports a read-only root filesystem, strict CSP / DOM-safe web UI, and an SSRF-protected image-only `/thumbnail` proxy.

---

## 📋 Dependencies

When running from source (outside Docker), install `yt-dlp`, `ffmpeg`, and `go`:

```bash
brew install yt-dlp ffmpeg go
```

---

## 📖 Documentation

- [Episode Filters Guide](./docs/filters.md)
- [Schedule Updates with Cron](./docs/cron.md)
- [How to Get a YouTube API Key](./docs/how_to_get_youtube_api_key.md)
- [How to Get a Vimeo API Token](./docs/how_to_get_vimeo_token.md)
- [PodSync Scout Companion Service](./scout/README.md)
- [Podsync on QNAP NAS](./docs/how_to_setup_podsync_on_qnap_nas.md)
- [Podsync on Synology NAS](./docs/how_to_setup_podsync_on_synology_nas.md)

---

## 🔑 Platform Tokens

- **YouTube:** YouTube Data API v3 key (supports space-separated keys for rotation)
- **Vimeo:** Vimeo access token
- **Twitch:** `CLIENT_ID:CLIENT_SECRET`
- **Odysee, Rumble, SoundCloud, Local JSON:** No API key required

---

## ⚙️ Configuration

Create a `config.toml` file (see [config.toml.example](./config.toml.example) for all keys). Minimal example:

```toml
[server]
port = 8080
hostname = "https://podsync.example.com"
no_index = true

[storage]
  [storage.local]
  data_dir = "/app/data"

[tokens]
youtube = "PASTE_YOUR_API_KEY_HERE" # Prefer PODSYNC_YOUTUBE_API_KEY env var

[feeds]
  [feeds.ID1]
  url = "https://www.youtube.com/channel/UCxC5Ls6DwqV0e-CYcAKkExQ"
  update_period = "1h"
  quality = "high"
  format = "audio"

  # Odysee example (no API key required)
  [feeds.ID2]
  url = "https://odysee.com/@example:1"

  # Rumble example (no API key required)
  [feeds.ID3]
  url = "https://rumble.com/c/example"

  # Local JSON playlist feed (e.g. written by PodSync Scout, no API key required)
  [feeds.AutoPodcasts]
  url = "file:///app/scout/AutoPodcasts.json"
  page_size = 100
  update_period = "1h"
  quality = "high"
  format = "audio"
  clean = { keep_last = 30 }

[admin]
enabled = true
mount_on_server = true    # Serves /admin/ on server.port; set false to listen on admin.port (8095)
allow_config_edit = false # Keep false unless you want config.toml editable via the API
```

### 🛡️ Admin API & Web UI

Enable `[admin]` with a bearer token of at least 32 characters via `PODSYNC_ADMIN_TOKEN`. Restrict `/admin/` to your private LAN/VPN at your reverse proxy (never publish it to the public internet).

Key endpoints (all require `Authorization: Bearer <token>` except `/healthz`):

- `GET /admin/` — Web UI for **Sync now**, feed status, and failed episode retries
- `POST /admin/feeds/{id}/sync`, `POST /admin/sync`, `GET /admin/sync` — Manual sync & live status
- `GET /admin/feeds/{id}/episodes/failed` — List failed downloads and next retry timestamps
- `POST /admin/feeds/{id}/episodes/{episode}/retry` — Reset failure backoff and queue immediate retry
- `DELETE /admin/feeds/{id}/episodes/{episode}` — Delete media file, mark episode cleaned, and rebuild feed XML
- `GET /admin/config`, `GET /admin/feeds`, `POST /admin/reload` — Read redacted config and hot-reload from disk
- `PUT/DELETE /admin/config/{section}`, `PUT/DELETE /admin/feeds/{id}` — Live config edits (requires `allow_config_edit = true` and `If-Match` ETag)

### 🌍 Environment Variables

| Variable Name | Description | Example |
| --- | --- | --- |
| `PODSYNC_CONFIG_PATH` | Path to `config.toml` (overrides `--config`) | `/app/config/config.toml` |
| `PODSYNC_ADMIN_TOKEN` | Bearer token for `/admin/*` (min 32 chars, takes precedence over config) | `$(openssl rand -hex 32)` |
| `PODSYNC_YOUTUBE_API_KEY` | YouTube API key(s), space-separated for rotation | `key1 key2` |
| `PODSYNC_VIMEO_API_KEY` | Vimeo API key(s), space-separated for rotation | `key1 key2` |
| `PODSYNC_SOUNDCLOUD_API_KEY` | SoundCloud API key(s), optional | `key1` |
| `PODSYNC_TWITCH_API_KEY` | Twitch `CLIENT_ID:CLIENT_SECRET` | `id1:secret1` |

---

## 🚀 Running Podsync

### Build & Run from Source

```bash
make build
./bin/podsync --config config.toml
```

### Run via Docker Compose

The included [docker-compose.yml](./docker-compose.yml) runs Podsync as non-root UID/GID `10001` with a read-only root filesystem, an executable `tmpfs` at `/run/yt-dlp`, and an optional `scout` profile for [PodSync Scout](./scout/README.md).

```bash
# Pre-create writable host directories owned by UID/GID 10001
mkdir -p data db logs scout-db scout-feeds
chown -R 10001:10001 data db logs scout-db scout-feeds

# Start Podsync alone
docker compose up -d --build

# Or start Podsync + PodSync Scout together
docker compose --profile scout up -d --build
```

Pass secrets via environment variables or a `.env` file (`PODSYNC_ADMIN_TOKEN`, `PODSYNC_YOUTUBE_API_KEY`, and optionally `OLLAMA_URL`, `OLLAMA_MODEL`, `SCOUT_TOKEN`). Both `/admin/` (port `8095` standalone, or `/admin/` on `8080` with `mount_on_server = true`) and `/scout/` (port `8096`, bound to `127.0.0.1` by default) should only be exposed on your private LAN/VPN.

If you run behind **Traefik**, see [docker-compose.traefik.example.yml](./docker-compose.traefik.example.yml) for a full example that keeps RSS feeds public while restricting `/admin` and `/scout` to your LAN/VPN with Traefik `ipAllowList` and router priorities.

### 🗂️ Filename Migration

If you change `filename_template` and want to rename existing downloaded files:

```bash
./bin/podsync --config config.toml --migrate-filenames --migrate-filenames-dry-run
./bin/podsync --config config.toml --migrate-filenames
```

---

## 📄 License

This project is licensed under the MIT License — see [LICENSE](LICENSE) for details.
