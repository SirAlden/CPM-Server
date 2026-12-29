# CPM Custom Backend — Multi-Platform Companion Mods & Plugin

Companion mods for **Fabric (and Quilt)**, **Forge**, **NeoForge**, and **Paper / Spigot / Purpur** that connect **Customizable Player Models (CPM)** paste & raw data requests to your **CPM Custom Backend** server (by **BrokenSatellite** — https://brokensatellite.net).

**By default, all platforms point to the original CPM paste server (`https://paste.tom5454.com` / `https://cf-paste.tom5454.com`) and do nothing until you change `redirectUrl` in the config file.**

---

## Supported Platforms (All Minecraft 1.18.1 – 26.x+ Versions)

| Platform | Output JAR | Config File | Compatibility |
| :--- | :--- | :--- | :--- |
| **Fabric / Quilt** | `cpm-custom-backend-fabric-1.18.1+-1.0.1.jar` | `config/cpm-custom-backend.properties` | MC 1.18.1 – 26.x+ (Java 17 / 21 / 25+) |
| **Forge** | `cpm-custom-backend-forge-1.18.1+-1.0.1.jar` | `config/cpm-custom-backend.properties` | MC 1.18.1 – 26.x+ (also NeoForge 1.20.1) |
| **NeoForge (1.20.2–1.20.4)** | `cpm-custom-backend-neoforge-1.20.2-1.20.4-1.0.1.jar` | `config/cpm-custom-backend.properties` | MC 1.20.2 – 1.20.4 |
| **NeoForge (1.20.5 – 26.x+)** | `cpm-custom-backend-neoforge-1.20.5+-1.0.1.jar` | `config/cpm-custom-backend.properties` | MC 1.20.5 – 26.x+ (Java 21 / 25+) |
| **Paper / Spigot / Purpur** | `cpm-custom-backend-paper-1.18.1+-1.0.1.jar` | `plugins/CPMCustomBackend/config.yml` | MC 1.18.1 – 26.x+ (Java 17 / 21 / 25+) |

> Because the Fabric, Forge, and NeoForge mods only target CPM's unobfuscated `com.tom.cpm.shared.*` classes (`PasteClient`, `HTTPIO`, `NetHandler`, and `Player`) with `remap = false`, each JAR works across Minecraft versions without needing version-specific mappings.

---

## Configuration

### Fabric / Quilt / Forge / NeoForge (`config/cpm-custom-backend.properties`)

Generated automatically on first launch:

```properties
# ====================================================================
# CPM Custom Backend Configuration (by BrokenSatellite - brokensatellite.net)
# ====================================================================

# Defaults to the original CPM paste server until you change it.
redirectUrl=https://paste.tom5454.com

# Fallback paste server URL.
# If you change redirectUrl and leave fallbackUrl at the default,
# redirectUrl is automatically used as the fallback too.
fallbackUrl=https://cf-paste.tom5454.com

# Original CPM URLs to rewrite when redirectUrl is changed from default.
matchUrls=https://paste.tom5454.com,https://cf-paste.tom5454.com

# Log rewritten URLs to the Minecraft console for troubleshooting.
debugLogging=false

# [CLIENT] Allow Minecraft servers to enforce their CPM Custom Backend URL while connected.
allowServerEnforcement=true

# [SERVER] Push this server's redirectUrl to all connecting players with CPM Custom Backend.
enforceServerRedirect=false

# [SERVER] Strict mode: kick players who don't acknowledge enforcement within timeout.
requireClientMod=false
# [SERVER] Only apply requireClientMod to players who have CPM installed (allow pure vanilla players).
onlyEnforceCpmClients=true
enforcementTimeoutSeconds=10
kickMessage=This server enforces a CPM Custom Backend server. Install CPM Custom Backend (https://brokensatellite.net) with allowServerEnforcement=true.
```

To point CPM at your **CPM Custom Backend** server, simply change `redirectUrl`:

```properties
redirectUrl=https://cpm.yourdomain.com
```

### Server-Enforced Custom Backend Mode (Cross-Loader!)
Install **CPM Custom Backend** on your **Minecraft server** (Fabric, Forge, NeoForge, OR Paper/Spigot) and set:
- `redirectUrl=https://cpm.yourdomain.com`
- `enforceServerRedirect=true`
- *(Optional strict mode)* `requireClientMod=true` to kick players who do not have CPM Custom Backend installed or disabled `allowServerEnforcement`.
  - With `onlyEnforceCpmClients=true` (the default), **pure vanilla players without CPM can still join freely**—only players detected as running CPM (`cpm$hasMod()` / `cpm:*` channels) are required to have CPM Custom Backend. Set `onlyEnforceCpmClients=false` to require CPM Custom Backend from every player.

When a player with **CPM Custom Backend** joins (any combination—e.g. a Fabric/Forge/NeoForge client joining a Paper, Fabric, Forge, or NeoForge server):
1. The server automatically pushes its `redirectUrl` over CPM's cross-platform plugin message channel (`cpm_custom_backend_enforce`).
2. If the client has `allowServerEnforcement=true` (default), it switches all CPM paste requests to the server's custom backend URL for the duration of the session (no client config edits required!).
3. **If the client declines enforcement (`allowServerEnforcement=false` while `enforceServerRedirect=true`)**: CPM is **force-disabled** for that session—all CPM paste/HTTP requests are blocked, CPM's client cache is cleared, and every player renders with regular vanilla Minecraft skins and no CPM support (and the server also resets any server-forced model for that player).
4. When the player disconnects, their client automatically clears the enforcement/disabled state and reverts to their local `config/cpm-custom-backend.properties` (defaulting to `https://paste.tom5454.com`).

Changes to `config/cpm-custom-backend.properties` are picked up automatically within ~2 seconds (no full game restart required for new HTTP requests; reopen the CPM paste dialog to refresh `PasteClient`).

> **Models originally hosted on the official CPM server:** When pointing at your Pelican **CPM Custom Backend** server with `UPSTREAM_FALLBACK=true` and `UPSTREAM_AUTO_SAVE=true` (enabled by default), any redirected `/raw/<id>` request for an existing official model is automatically pulled from `paste.tom5454.com`, saved onto your server under the same ID, and served seamlessly to all players.

### Paper / Spigot / Purpur (`plugins/CPMCustomBackend/config.yml`)

```yaml
redirectUrl: "https://paste.tom5454.com"
fallbackUrl: "https://cf-paste.tom5454.com"
matchUrls:
  - "https://paste.tom5454.com"
  - "https://cf-paste.tom5454.com"
enforceServerRedirect: false
requireClientMod: false
onlyEnforceCpmClients: true
enforcementTimeoutSeconds: 10
kickMessage: "This server enforces a CPM Custom Backend server. Install CPM Custom Backend (https://brokensatellite.net) with allowServerEnforcement=true."
upstreamFallback: true
upstreamUrls:
  - "https://paste.tom5454.com"
  - "https://cf-paste.tom5454.com"
adminToken: ""
timeoutMs: 10000
defaultForced: true
defaultPersistent: false
debugLogging: false
```

Commands (requires `cpmcustombackend.admin`, default OP; alias `/cpmredirect`):
- `/cpmbackend status` — shows active redirect URL, server enforcement status, verified client count, and whether CPM's `ICommonAPI` is hooked.
- `/cpmbackend reload` — reloads `config.yml` and pushes updated enforcement (or clears it) to online players.
- `/cpmbackend apply <player> <pasteId|static/path> [forced]` — fetches raw CPM model data from `<redirectUrl>/raw/<id>` (or `<redirectUrl>/static/<path>`) and applies it to the player via CPM.
- `/cpmbackend reset <player>` — clears a player's server-forced CPM model.

---

## Building the JARs

### Locally (requires JDK 17+ and Gradle 8+)
```bash
cd mods
gradle test collectJars
```
All five built JARs will be placed in `mods/dist/`.

### Automatically via GitHub Actions
Push this repository to GitHub and run the **Build CPM Custom Backend Mods** workflow (`.github/workflows/build-mods.yml`) to download all five compiled JARs from the workflow artifacts.
