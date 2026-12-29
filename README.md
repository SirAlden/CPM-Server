# CPM Custom Backend (Pelican Panel)

A lightweight, zero-dependency Node.js server built to run on **Pelican Panel** that serves and manages raw data for the **Customizable Player Models (CPM)** Minecraft mod by `tom5454`.

## Features

- **Full CPM Paste-Site API compatibility** (`Paste-site-API.md` / `PasteClient.java`):
  - `GET /raw/<paste_id>` (and `/p/<paste_id>`) — serves raw model/paste data with ETag caching, `HEAD` support, smart content-type detection (`text/plain`, `image/png`, `application/octet-stream`), and CORS headers.
  - `GET /api/connect?name=<username>` — initiates session & returns Minecraft join-server `id` + `key`.
  - `GET|POST /api/session` — verifies Mojang session (`hasJoined` using CPM's `"tom5454-paste"` SHA-1 digest) or approves in `offline` mode.
  - `GET /api/list`, `POST /api/upload`, `POST /api/update?file=<id>`, `GET|DELETE /api/delete?file=<id>`, `GET /api/browser_login`, `GET|POST /api/logout`.
- **Automatic Official Fallback & Auto-Mirroring** (`UPSTREAM_FALLBACK=true`, `UPSTREAM_AUTO_SAVE=true` by default):
  - When a client requests `/raw/<paste_id>` for a model originally hosted on the official CPM paste server (`paste.tom5454.com` / `cf-paste.tom5454.com`) and it isn't on your server yet, your Pelican server automatically pulls the raw data from the official server, saves it locally under the exact same `<paste_id>`, and serves it immediately.
  - All future requests for that `<paste_id>` are served straight from local disk (`X-CPM-Source: local-mirrored`) with zero further hits to the official server.
  - Includes in-flight request deduplication, 404 negative caching, loop prevention (`X-CPM-Mirror-Hop`), and strict `MAX_FILE_SIZE` limits.
  - **Original Owner Attribution**: The official `paste.tom5454.com/raw/<id>` endpoint does not publicly expose uploader UUIDs; when owner headers (`X-CPM-Owner-UUID` / `X-CPM-Owner-Name`) are returned by an upstream mirror or provided by a trusted authenticated caller (Paper plugin with `adminToken`, Admin API, or verified CPM session), the original owner UUID is recorded automatically. Admins can also assign ownership later via `PATCH /api/admin/pastes/<id>/owner` or the Pelican console command `chown <id> <uuid> [username]`.
- **Soft-Delete Archival & Audit Log (`data/deleted/`)**:
  - Deleting a paste (by the owner via `/api/delete`, by an admin via `/api/admin/pastes/<id>`, or via the console `delete` command) **never permanently erases the raw data**.
  - Instead, the raw file is moved to `data/deleted/<timestamp>_<id>_<rand>.dat` alongside `<archiveId>.meta.json` and appended to `data/deleted/audit.jsonl`. Admins can inspect and download archived pastes in the Web Dashboard or via `GET /api/admin/deleted`.
- **Drop-in Static Raw Hosting (`data/static/`)**:
  - Drop raw `.txt`, `.cpmmodel`, `.cpmproject`, or `.png` skin files straight into Pelican's File Manager under `data/static/` and fetch them immediately at `/static/<path>` or `/raw/<filename>`.
- **Built-in Web Dashboard (`/`)**:
  - Upload raw files or paste raw CPM Base64 text, copy `/raw/<id>` links, and manage entries via `ADMIN_TOKEN` or CPM's `/api/browser_login`.
- **Pelican Panel Native**:
  - Includes a ready-to-import `PLCN_v2` Pelican Egg (`pelican/egg-cpm-custom-backend.json`) using `ghcr.io/pelican-eggs/yolks:nodejs_22`.
  - Zero external npm dependencies (no `npm install` breakage or native build issues inside containers).
  - Automatically binds to Pelican's `SERVER_PORT`.
  - Interactive Pelican Console commands (`help`, `stats`, `list`, `delete <id>`, `gen-token`, `stop`) and clean `SIGINT`/`SIGTERM` shutdown.

---

## Quick Start on Pelican Panel

### Option A: Import the Pelican Egg (Recommended)

1. In **Pelican Panel Admin**, go to **Eggs** -> **Import Egg**.
2. Upload [`pelican/egg-cpm-custom-backend.json`](pelican/egg-cpm-custom-backend.json).
3. Create a new server using the **CPM Custom Backend** egg:
   - Allocate a port (Pelican injects `SERVER_PORT` automatically).
   - In **Startup**, configure:
     - `PUBLIC_URL`: your external URL (e.g., `https://cpm.example.com`) if behind a reverse proxy.
     - `AUTH_MODE`: `mojang` (online-mode verification) or `offline` (LAN / offline-mode servers).
     - `ADMIN_TOKEN`: a strong secret string (you can also start the server and type `gen-token` in the Pelican console).
     - `GIT_ADDRESS`: optional Git repository URL if you host this project on GitHub/Gitea.
4. If you didn't set `GIT_ADDRESS`, upload `package.json` and the `src/` folder into `/home/container` using Pelican's **File Manager** or **SFTP**.
5. Click **Start** — Pelican detects `CPM Custom Backend ready on ...` and marks the server **Running**.

### Option B: Run Locally or via Docker

```bash
# Directly with Node.js 20+
SERVER_PORT=8080 ADMIN_TOKEN=my-secret-token npm start

# Or via Docker Compose
docker compose up --build
```

---

## Serving Raw Data for CPM

### 1. Via Drop-in Static Files (Fastest for Server Admins)
Upload raw files into `/home/container/data/static/` in Pelican's File Manager:
- `data/static/knight.cpmmodel` -> `https://your-host/static/knight.cpmmodel` (also accessible at `/raw/knight.cpmmodel`)
- `data/static/skins/alex.png` -> `https://your-host/static/skins/alex.png`
- `data/static/raw/avatar1.txt` -> `https://your-host/static/raw/avatar1.txt`

### 2. Via Admin API (`curl` / Scripts / Minecraft Plugins)
```bash
# Upload raw CPM Base64 text or a .cpmmodel / .png file
curl -X POST "http://localhost:8080/api/admin/pastes?id=hero-skin&name=hero.txt" \
  -H "X-Admin-Token: my-secret-token" \
  --data-binary @hero-export.txt

# Fetch raw data
curl "http://localhost:8080/raw/hero-skin"

# Update raw data
curl -X PUT "http://localhost:8080/api/admin/pastes/hero-skin" \
  -H "X-Admin-Token: my-secret-token" \
  --data-binary @hero-export-v2.txt

# Delete
curl -X DELETE "http://localhost:8080/api/admin/pastes/hero-skin" \
  -H "X-Admin-Token: my-secret-token"
```

### 3. Via Official CPM Paste-Site API
Point CPM clients or tools using the CPM Paste API to your server's base URL:

| Method | Endpoint | Headers | Purpose |
| :--- | :--- | :--- | :--- |
| `GET` | `/raw/<paste_id>` | — | Download raw paste/model data (`?download=1` for attachment) |
| `GET` | `/api/connect?name=<username>` | — | Start auth session; returns `{ id, key }` |
| `GET`/`POST` | `/api/session` | `Session: <id>` | Complete Mojang (or offline) authentication; returns `{}` |
| `GET` | `/api/list` | `Session: <id>` | List user's files; returns `{ maxSize, maxFiles, files }` |
| `POST` | `/api/upload` | `Session`, `File-Name` | Upload raw body; returns `{ id }` |
| `POST` | `/api/update?file=<id>` | `Session` | Overwrite existing paste owned by user; returns `{}` |
| `GET`/`DELETE` | `/api/delete?file=<id>` | `Session` | Delete paste owned by user; returns `{}` |
| `GET` | `/api/browser_login` | `Session: <id>` | Generate one-time Web Dashboard login link |
| `GET`/`POST` | `/api/logout` | `Session: <id>` | Invalidate current session |
| `GET` | `/health` | — | JSON health & storage statistics |

---

## Pelican Console Commands

Type directly into Pelican Panel's **Console** tab:
- `help` — list commands
- `stats` — show paste counts, disk usage, and active sessions
- `list` — list all active pastes and `data/static/` files
- `deleted` — list archived deleted pastes preserved in `data/deleted/`
- `chown <id> <uuid> [username]` — assign or update owner UUID/username on a paste (e.g. a mirrored paste)
- `delete <id>` — archive an active paste into `data/deleted/`
- `gen-token` — print a cryptographically random `ADMIN_TOKEN`
- `stop` — gracefully shut down the server

---

## Reverse Proxy / HTTPS & Large Upload Limits

Minecraft clients and browsers strongly prefer HTTPS. Place your Pelican allocation behind **Caddy**, **Nginx**, or a **Cloudflare Tunnel** forwarding to `http://<pelican-node>:<SERVER_PORT>`, and set `PUBLIC_URL=https://cpm.yourdomain.com` in Pelican's Startup tab (`TRUST_PROXY` is enabled by default).

- **Large uploads (`MAX_FILE_SIZE` / `ADMIN_MAX_FILE_SIZE`)**: Uploads and downloads stream directly to/from disk with HTTP `Range` support, so even a small-RAM Pelican container can handle 16 MB, 50 MB, 100 MB, or larger models. Set `MAX_FILE_SIZE` (default `16MB`, reported to CPM via `/api/list`) and `ADMIN_MAX_FILE_SIZE` (default `100MB`) using human-readable values (`32MB`, `250MB`, `1GB`) or raw bytes.
- **Reverse proxy note**: If using Nginx, raise `client_max_body_size` (e.g. `client_max_body_size 100M;`) to match your configured upload limit. Cloudflare Free plans cap single HTTP request bodies at 100 MB.

---

## Companion Mods & Plugin (Fabric, Forge, NeoForge, Paper/Spigot)

To redirect Customizable Player Models in-game to your Pelican server, see [`mods/README.md`](mods/README.md). It includes ready-to-build companion mods for **Fabric/Quilt**, **Forge**, **NeoForge**, and a **Paper/Spigot/Purpur** plugin—all defaulting to `https://paste.tom5454.com` until you edit `redirectUrl` in the config file.

---

## Running Tests

```bash
npm test
```
