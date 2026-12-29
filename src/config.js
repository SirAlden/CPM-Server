import fs from 'node:fs';
import path from 'node:path';

function parseBool(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  const v = String(value).trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(v)) return true;
  if (['0', 'false', 'no', 'off'].includes(v)) return false;
  return fallback;
}

function parseIntSafe(value, fallback, min = 0) {
  if (value === undefined || value === null || value === '') return fallback;
  const parsed = Number.parseInt(String(value), 10);
  if (!Number.isFinite(parsed) || parsed < min) return fallback;
  return parsed;
}

function parseList(value) {
  if (!value) return [];
  return String(value)
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
}

/**
 * Loads optional config.json from the working directory (useful for Pelican's config editor)
 * and overlays environment variables (which take precedence).
 */
export function loadConfig(env = process.env, cwd = process.cwd()) {
  let fileConfig = {};
  const configPath = path.resolve(cwd, env.CONFIG_FILE || 'config.json');
  if (fs.existsSync(configPath)) {
    try {
      const raw = fs.readFileSync(configPath, 'utf8');
      fileConfig = JSON.parse(raw);
    } catch (err) {
      console.warn(`[WARN] Failed to parse ${configPath}: ${err.message}`);
    }
  }

  const pick = (envKey, fileKey, fallback) => {
    if (env[envKey] !== undefined && env[envKey] !== '') return env[envKey];
    if (fileConfig[fileKey] !== undefined && fileConfig[fileKey] !== '') return fileConfig[fileKey];
    return fallback;
  };

  // Pelican Panel injects SERVER_PORT automatically
  const port = parseIntSafe(
    env.SERVER_PORT ?? env.PORT ?? fileConfig.port,
    8080,
    1
  );

  const authModeRaw = String(pick('AUTH_MODE', 'authMode', 'mojang')).trim().toLowerCase();
  const authMode = authModeRaw === 'offline' ? 'offline' : 'mojang';

  const publicUrl = String(pick('PUBLIC_URL', 'publicUrl', '')).replace(/\/+$/, '');
  const mojangSessionServer = String(
    pick('MOJANG_SESSION_SERVER', 'mojangSessionServer', 'https://sessionserver.mojang.com')
  ).replace(/\/+$/, '');

  const dataDir = path.resolve(cwd, String(pick('DATA_DIR', 'dataDir', './data')));

  return {
    host: String(pick('HOST', 'host', '0.0.0.0')),
    port,
    publicUrl,
    dataDir,
    authMode,
    mojangSessionServer,
    // CPM default paste maxSize is typically 1 MB (1048576 bytes); configurable up to larger models
    maxFileSize: parseIntSafe(pick('MAX_FILE_SIZE', 'maxFileSize', 2 * 1024 * 1024), 2 * 1024 * 1024, 1024),
    maxFilesPerUser: parseIntSafe(pick('MAX_FILES_PER_USER', 'maxFilesPerUser', 50), 50, 1),
    sessionTtlMs: parseIntSafe(pick('SESSION_TTL_MS', 'sessionTtlMs', 60 * 60 * 1000), 60 * 60 * 1000, 10_000),
    pendingSessionTtlMs: parseIntSafe(
      pick('PENDING_SESSION_TTL_MS', 'pendingSessionTtlMs', 5 * 60 * 1000),
      5 * 60 * 1000,
      10_000
    ),
    adminToken: String(pick('ADMIN_TOKEN', 'adminToken', '')).trim(),
    allowedUsers: parseList(pick('ALLOWED_USERS', 'allowedUsers', '')).map((u) => u.toLowerCase()),
    enableWebUi: parseBool(pick('ENABLE_WEB_UI', 'enableWebUi', true), true),
    allowPublicListing: parseBool(pick('ALLOW_PUBLIC_LISTING', 'allowPublicListing', false), false),
    corsOrigin: String(pick('CORS_ORIGIN', 'corsOrigin', '*')),
    trustProxy: parseBool(pick('TRUST_PROXY', 'trustProxy', true), true),
    rateLimitWindowMs: parseIntSafe(pick('RATE_LIMIT_WINDOW_MS', 'rateLimitWindowMs', 60_000), 60_000, 1_000),
    rateLimitMax: parseIntSafe(pick('RATE_LIMIT_MAX', 'rateLimitMax', 120), 120, 1),
    upstreamFallback: parseBool(pick('UPSTREAM_FALLBACK', 'upstreamFallback', true), true),
    upstreamAutoSave: parseBool(pick('UPSTREAM_AUTO_SAVE', 'upstreamAutoSave', true), true),
    upstreamUrls: parseList(
      pick('UPSTREAM_URLS', 'upstreamUrls', 'https://paste.tom5454.com,https://cf-paste.tom5454.com')
    ).map((u) => u.replace(/\/+$/, '')),
    upstreamTimeoutMs: parseIntSafe(pick('UPSTREAM_TIMEOUT_MS', 'upstreamTimeoutMs', 10_000), 10_000, 1_000),
    upstreamNegativeCacheMs: parseIntSafe(
      pick('UPSTREAM_NEGATIVE_CACHE_MS', 'upstreamNegativeCacheMs', 60_000),
      60_000,
      0
    ),
    logLevel: String(pick('LOG_LEVEL', 'logLevel', 'info')).trim().toLowerCase(),
  };
}
