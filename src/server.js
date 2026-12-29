import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { computeCpmServerId, offlineUuidForName, verifyMojangSession } from './mojang.js';
import { computeEtag, isValidPasteId } from './store.js';
import { renderDashboardHtml } from './ui.js';
import { UpstreamMirror } from './upstream.js';

const USERNAME_RE = /^[A-Za-z0-9_]{1,32}$/;
const JAVA_MAX_INT = 2147483647;

class RateLimiter {
  constructor(windowMs, maxRequests) {
    this.windowMs = windowMs;
    this.maxRequests = maxRequests;
    this.buckets = new Map();
    this._timer = setInterval(() => this.prune(), Math.max(windowMs, 30_000));
    if (typeof this._timer.unref === 'function') {
      this._timer.unref();
    }
  }

  check(key) {
    const now = Date.now();
    let bucket = this.buckets.get(key);
    if (!bucket || now >= bucket.resetAt) {
      bucket = { count: 0, resetAt: now + this.windowMs };
      this.buckets.set(key, bucket);
    }
    bucket.count += 1;
    return {
      allowed: bucket.count <= this.maxRequests,
      remaining: Math.max(0, this.maxRequests - bucket.count),
      resetAt: bucket.resetAt,
    };
  }

  prune() {
    const now = Date.now();
    for (const [k, b] of this.buckets.entries()) {
      if (now >= b.resetAt) this.buckets.delete(k);
    }
  }

  close() {
    clearInterval(this._timer);
  }
}

function constantTimeEquals(a, b) {
  if (!a || !b) return false;
  const bufA = Buffer.from(String(a), 'utf8');
  const bufB = Buffer.from(String(b), 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function getClientIp(req, trustProxy) {
  if (trustProxy) {
    const forwarded = req.headers['x-forwarded-for'];
    if (typeof forwarded === 'string' && forwarded.trim()) {
      return forwarded.split(',')[0].trim();
    }
    const realIp = req.headers['x-real-ip'];
    if (typeof realIp === 'string' && realIp.trim()) {
      return realIp.trim();
    }
  }
  return req.socket?.remoteAddress || 'unknown';
}

function getBaseUrl(req, config) {
  if (config.publicUrl) return config.publicUrl;
  const proto =
    config.trustProxy && req.headers['x-forwarded-proto']
      ? String(req.headers['x-forwarded-proto']).split(',')[0].trim()
      : 'http';
  const host =
    (config.trustProxy && req.headers['x-forwarded-host']) ||
    req.headers.host ||
    `localhost:${config.port}`;
  return `${proto}://${host}`;
}

function readBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const contentLengthHeader = req.headers['content-length'];
    if (contentLengthHeader !== undefined) {
      const declared = Number.parseInt(String(contentLengthHeader), 10);
      if (Number.isFinite(declared) && declared > maxBytes) {
        const err = new Error(`Payload exceeds max size of ${maxBytes} bytes`);
        err.code = 'PAYLOAD_TOO_LARGE';
        reject(err);
        return;
      }
    }

    const chunks = [];
    let total = 0;
    let settled = false;

    const fail = (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    };

    req.on('data', (chunk) => {
      if (settled) return;
      total += chunk.length;
      if (total > maxBytes) {
        const err = new Error(`Payload exceeds max size of ${maxBytes} bytes`);
        err.code = 'PAYLOAD_TOO_LARGE';
        fail(err);
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks, total));
    });

    req.on('error', fail);
    req.on('aborted', () => fail(new Error('Request aborted')));
  });
}

/**
 * Streams an incoming HTTP upload directly to a temporary file on disk while computing
 * SHA-256 and enforcing maxBytes—handles large uploads (tens/hundreds of MB) with minimal RAM.
 */
function streamBodyToTempFile(req, tempDir, maxBytes) {
  return new Promise((resolve, reject) => {
    const contentLengthHeader = req.headers['content-length'];
    if (contentLengthHeader !== undefined) {
      const declared = Number.parseInt(String(contentLengthHeader), 10);
      if (Number.isFinite(declared) && declared > maxBytes) {
        const err = new Error(`Payload exceeds max size of ${maxBytes} bytes`);
        err.code = 'PAYLOAD_TOO_LARGE';
        reject(err);
        return;
      }
    }

    const tmpName = `upload-${process.pid}-${Date.now()}-${crypto.randomBytes(6).toString('hex')}.tmp`;
    const tempPath = path.join(tempDir, tmpName);
    const ws = fs.createWriteStream(tempPath);
    const hash = crypto.createHash('sha256');
    const sampleChunks = [];
    let sampleBytes = 0;
    let total = 0;
    let settled = false;

    const cleanupAndFail = (err) => {
      if (settled) return;
      settled = true;
      ws.destroy();
      fsp.unlink(tempPath).catch(() => {});
      reject(err);
    };

    ws.on('error', cleanupAndFail);

    req.on('data', (chunk) => {
      if (settled) return;
      total += chunk.length;
      if (total > maxBytes) {
        const err = new Error(`Payload exceeds max size of ${maxBytes} bytes`);
        err.code = 'PAYLOAD_TOO_LARGE';
        cleanupAndFail(err);
        req.destroy();
        return;
      }
      hash.update(chunk);
      if (sampleBytes < 512) {
        const need = 512 - sampleBytes;
        const slice = chunk.length <= need ? chunk : chunk.subarray(0, need);
        sampleChunks.push(slice);
        sampleBytes += slice.length;
      }
      if (!ws.write(chunk)) {
        req.pause();
        ws.once('drain', () => {
          if (!settled) req.resume();
        });
      }
    });

    req.on('end', () => {
      if (settled) return;
      ws.end();
    });

    ws.on('finish', () => {
      if (settled) return;
      settled = true;
      resolve({
        tempPath,
        size: total,
        sha256: hash.digest('hex'),
        headerSample: Buffer.concat(sampleChunks, sampleBytes),
      });
    });

    req.on('error', cleanupAndFail);
    req.on('aborted', () => cleanupAndFail(new Error('Request aborted')));
  });
}

function parseByteRange(rangeHeader, totalSize) {
  if (typeof rangeHeader !== 'string' || !rangeHeader.startsWith('bytes=')) return null;
  const spec = rangeHeader.slice(6).split(',')[0].trim();
  const match = /^(\d*)-(\d*)$/.exec(spec);
  if (!match) return 'invalid';
  let start = match[1] === '' ? null : Number.parseInt(match[1], 10);
  let end = match[2] === '' ? null : Number.parseInt(match[2], 10);

  if (start === null && end === null) return 'invalid';
  if (start === null) {
    // Suffix range: last `end` bytes
    const suffix = end;
    if (!Number.isFinite(suffix) || suffix <= 0) return 'invalid';
    start = Math.max(0, totalSize - suffix);
    end = totalSize - 1;
  } else {
    if (!Number.isFinite(start) || start >= totalSize) return 'invalid';
    end = end === null || !Number.isFinite(end) ? totalSize - 1 : Math.min(end, totalSize - 1);
  }
  if (start > end || start < 0) return 'invalid';
  return { start, end };
}

function safeDecodeURIComponent(str) {
  try {
    return decodeURIComponent(str);
  } catch {
    return null;
  }
}

export function createCpmServer({ config, store, fetchImpl = fetch, logger = console }) {
  const rateLimiter = new RateLimiter(config.rateLimitWindowMs, config.rateLimitMax);
  const upstreamMirror = new UpstreamMirror({ config, store, fetchImpl, logger });
  const startedAt = Date.now();

  const applyCors = (res) => {
    if (!config.corsOrigin) return;
    res.setHeader('Access-Control-Allow-Origin', config.corsOrigin);
    res.setHeader(
      'Access-Control-Allow-Methods',
      'GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS'
    );
    res.setHeader(
      'Access-Control-Allow-Headers',
      'Content-Type, Session, File-Name, Authorization, X-Admin-Token, X-CPM-Owner-UUID, X-CPM-Owner-Name'
    );
    res.setHeader(
      'Access-Control-Expose-Headers',
      'ETag, Content-Length, X-CPM-Paste-Id, X-CPM-Source, X-CPM-Owner-UUID, X-CPM-Owner-Name'
    );
  };

  const sendJson = (res, statusCode, data) => {
    const body = JSON.stringify(data);
    applyCors(res);
    res.writeHead(statusCode, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': Buffer.byteLength(body),
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(body);
  };

  const sendCpmError = (res, statusCode, error, errorMessage = 'error.cpm.paste.unknown') => {
    sendJson(res, statusCode, { error, errorMessage });
  };

  const sendRaw = (req, res, { data, contentType, name, pasteId, ownerUuid, ownerName, updatedAt, download, source }) => {
    const etag = computeEtag(data);
    applyCors(res);
    res.setHeader('ETag', etag);
    res.setHeader('Cache-Control', 'public, max-age=60, must-revalidate');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (pasteId) res.setHeader('X-CPM-Paste-Id', pasteId);
    if (source) res.setHeader('X-CPM-Source', source);
    if (ownerUuid && ownerUuid !== 'upstream:mirror') res.setHeader('X-CPM-Owner-UUID', ownerUuid);
    if (ownerName && ownerName !== 'upstream-mirror') res.setHeader('X-CPM-Owner-Name', ownerName);
    if (updatedAt) res.setHeader('Last-Modified', new Date(updatedAt).toUTCString());

    if (req.headers['if-none-match'] === etag) {
      res.writeHead(304);
      res.end();
      return;
    }

    const headers = {
      'Content-Type': contentType || 'text/plain; charset=utf-8',
      'Content-Length': data.length,
    };

    if (download) {
      const safeFilename = String(name || pasteId || 'cpm-data.txt').replace(/["\\\r\n]/g, '_');
      headers['Content-Disposition'] = `attachment; filename="${safeFilename}"`;
    }

    res.writeHead(200, headers);
    if (req.method === 'HEAD') {
      res.end();
    } else {
      res.end(data);
    }
  };

  const sendRawFile = (
    req,
    res,
    { filePath, size, etag, contentType, name, pasteId, ownerUuid, ownerName, updatedAt, download, source }
  ) => {
    applyCors(res);
    res.setHeader('ETag', etag);
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Cache-Control', 'public, max-age=60, must-revalidate');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (pasteId) res.setHeader('X-CPM-Paste-Id', pasteId);
    if (source) res.setHeader('X-CPM-Source', source);
    if (ownerUuid && ownerUuid !== 'upstream:mirror') res.setHeader('X-CPM-Owner-UUID', ownerUuid);
    if (ownerName && ownerName !== 'upstream-mirror') res.setHeader('X-CPM-Owner-Name', ownerName);
    if (updatedAt) res.setHeader('Last-Modified', new Date(updatedAt).toUTCString());

    if (req.headers['if-none-match'] === etag) {
      res.writeHead(304);
      res.end();
      return;
    }

    const headers = {
      'Content-Type': contentType || 'text/plain; charset=utf-8',
    };
    if (download) {
      const safeFilename = String(name || pasteId || 'cpm-data.txt').replace(/["\\\r\n]/g, '_');
      headers['Content-Disposition'] = `attachment; filename="${safeFilename}"`;
    }

    const range = size > 0 ? parseByteRange(req.headers.range, size) : null;
    if (range === 'invalid') {
      res.writeHead(416, { 'Content-Range': `bytes */${size}` });
      res.end();
      return;
    }

    let statusCode = 200;
    let streamOpts;
    if (range) {
      statusCode = 206;
      headers['Content-Range'] = `bytes ${range.start}-${range.end}/${size}`;
      headers['Content-Length'] = range.end - range.start + 1;
      streamOpts = { start: range.start, end: range.end };
    } else {
      headers['Content-Length'] = size;
    }

    res.writeHead(statusCode, headers);
    if (req.method === 'HEAD') {
      res.end();
      return;
    }

    const stream = fs.createReadStream(filePath, streamOpts);
    stream.on('error', (err) => {
      logger.error(`[STREAM] Failed streaming ${filePath}: ${err.message}`);
      if (!res.headersSent) {
        sendCpmError(res, 500, 'Failed reading stored file', 'error.cpm.paste.internalError');
      } else {
        res.destroy(err);
      }
    });
    stream.pipe(res);
  };

  const isAdminRequest = (req) => {
    if (!config.adminToken) return false;
    const authHeader = req.headers.authorization || '';
    if (authHeader.startsWith('Bearer ')) {
      return constantTimeEquals(authHeader.slice(7).trim(), config.adminToken);
    }
    const tokenHeader = req.headers['x-admin-token'];
    if (typeof tokenHeader === 'string') {
      return constantTimeEquals(tokenHeader.trim(), config.adminToken);
    }
    return false;
  };

  const requireAuthenticatedSession = (req, res) => {
    const sessionId = typeof req.headers.session === 'string' ? req.headers.session.trim() : '';
    if (!sessionId) {
      sendCpmError(res, 401, 'Missing Session header', 'error.cpm.paste.unknownSession');
      return null;
    }
    const session = store.touchSession(sessionId);
    if (!session || !session.authenticated) {
      sendCpmError(res, 401, 'Invalid or unauthenticated session', 'error.cpm.paste.unknownSession');
      return null;
    }
    return session;
  };

  const handleRequest = async (req, res) => {
    const reqStart = Date.now();
    const method = (req.method || 'GET').toUpperCase();
    const rawUrl = req.url || '/';

    let parsedUrl;
    try {
      parsedUrl = new URL(rawUrl, `http://${req.headers.host || 'localhost'}`);
    } catch {
      sendCpmError(res, 400, 'Malformed request URL', 'error.cpm.paste.invalidRequest');
      return;
    }

    const pathname = parsedUrl.pathname;

    if (method === 'OPTIONS') {
      applyCors(res);
      res.writeHead(204);
      res.end();
      return;
    }

    // Rate limit check (skip for /health)
    if (pathname !== '/health') {
      const ip = getClientIp(req, config.trustProxy);
      const rl = rateLimiter.check(ip);
      res.setHeader('X-RateLimit-Limit', String(config.rateLimitMax));
      res.setHeader('X-RateLimit-Remaining', String(rl.remaining));
      if (!rl.allowed) {
        sendCpmError(res, 429, 'Too many requests, please try again later', 'error.cpm.paste.rateLimit');
        return;
      }
    }

    try {
      // --- Healthcheck ---
      if ((method === 'GET' || method === 'HEAD') && pathname === '/health') {
        const stats = await store.getStats();
        const body = JSON.stringify({
          status: 'ok',
          uptimeSec: Math.floor((Date.now() - startedAt) / 1000),
          authMode: config.authMode,
          ...stats,
        });
        applyCors(res);
        res.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Length': Buffer.byteLength(body),
          'Cache-Control': 'no-store',
        });
        res.end(method === 'HEAD' ? undefined : body);
        return;
      }

      // --- Built-in Web Dashboard & CPM Browser Login Redirect ---
      if (method === 'GET' && (pathname === '/login' || pathname.startsWith('/login/'))) {
        const token =
          parsedUrl.searchParams.get('token') ||
          parsedUrl.searchParams.get('id') ||
          (pathname.startsWith('/login/') ? pathname.slice('/login/'.length) : '');
        const location = token ? `/?token=${encodeURIComponent(token)}` : '/';
        res.writeHead(302, { Location: location });
        res.end();
        return;
      }

      if (method === 'GET' && (pathname === '/' || pathname === '/index.html')) {
        if (!config.enableWebUi) {
          sendJson(res, 200, {
            service: 'CPM Custom Backend',
            status: 'ok',
            endpoints: {
              raw: '/raw/<paste_id>',
              static: '/static/<file_path>',
              api: '/api/{connect,session,list,upload,update,delete,browser_login,logout}',
              health: '/health',
            },
          });
          return;
        }

        const html = renderDashboardHtml({
          baseUrl: getBaseUrl(req, config),
          authMode: config.authMode,
          maxFileSize: config.maxFileSize,
          adminMaxFileSize: config.adminMaxFileSize,
          maxFilesPerUser: config.maxFilesPerUser,
          allowPublicListing: config.allowPublicListing,
          adminEnabled: Boolean(config.adminToken),
          upstreamFallback: upstreamMirror.isEnabled(),
          upstreamAutoSave: config.upstreamAutoSave,
        });
        applyCors(res);
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Length': Buffer.byteLength(html),
          'Cache-Control': 'no-store',
        });
        res.end(html);
        return;
      }

      // --- Raw CPM Data Serving: GET /raw/:id and GET /p/:id ---
      if ((method === 'GET' || method === 'HEAD') && (pathname.startsWith('/raw/') || pathname.startsWith('/p/'))) {
        const prefixLen = pathname.startsWith('/raw/') ? 5 : 3;
        const rawRest = safeDecodeURIComponent(pathname.slice(prefixLen));
        if (!rawRest) {
          sendCpmError(res, 400, 'Invalid paste identifier', 'error.cpm.paste.invalidId');
          return;
        }

        const download = parsedUrl.searchParams.get('download') === '1';

        // 1. Check uploaded paste store first (stream directly from disk)
        if (isValidPasteId(rawRest)) {
          const pasteFile = await store.getPasteFile(rawRest);
          if (pasteFile) {
            sendRawFile(req, res, {
              filePath: pasteFile.filePath,
              size: pasteFile.size,
              etag: pasteFile.etag,
              contentType: pasteFile.meta.contentType,
              name: pasteFile.meta.name,
              pasteId: pasteFile.meta.id,
              ownerUuid: pasteFile.meta.originalOwnerUuid || pasteFile.meta.ownerUuid,
              ownerName: pasteFile.meta.originalOwnerName || pasteFile.meta.ownerName,
              updatedAt: pasteFile.meta.updatedAt,
              download,
              source: pasteFile.meta.mirroredFrom ? 'local-mirrored' : 'local',
            });
            return;
          }
        }

        // 2. Fallback to drop-in static files in data/static/ (stream directly from disk)
        const staticInfo = await store.getStaticFileInfo(rawRest);
        if (staticInfo) {
          sendRawFile(req, res, {
            filePath: staticInfo.filePath,
            size: staticInfo.size,
            etag: staticInfo.etag,
            contentType: staticInfo.contentType,
            name: staticInfo.name,
            pasteId: staticInfo.relative,
            updatedAt: staticInfo.updatedAt,
            download,
            source: 'static',
          });
          return;
        }

        // 3. Fallback to official upstream CPM paste server(s) and auto-mirror locally
        if (
          isValidPasteId(rawRest) &&
          upstreamMirror.isEnabled() &&
          !req.headers['x-cpm-mirror-hop']
        ) {
          // Only trust owner attribution hints from authenticated admin requests or verified CPM sessions
          let ownerHint = null;
          if (isAdminRequest(req)) {
            const hintUuid =
              (parsedUrl.searchParams.get('ownerUuid') || '').trim() ||
              String(req.headers['x-cpm-owner-uuid'] || '').trim() ||
              null;
            const hintName =
              (parsedUrl.searchParams.get('ownerName') || '').trim() ||
              String(req.headers['x-cpm-owner-name'] || '').trim() ||
              null;
            if (hintUuid || hintName) {
              ownerHint = { ownerUuid: hintUuid, ownerName: hintName };
            }
          } else if (typeof req.headers.session === 'string' && req.headers.session.trim()) {
            const verifiedSession = store.getSession(req.headers.session.trim());
            if (verifiedSession && verifiedSession.authenticated) {
              ownerHint = {
                ownerUuid: verifiedSession.uuid,
                ownerName: verifiedSession.username,
              };
            }
          }

          const upstream = await upstreamMirror.fetchAndMirror(rawRest, {
            requestHost: req.headers.host || '',
            ownerHint,
          });
          if (upstream) {
            if (upstream.filePath) {
              sendRawFile(req, res, {
                filePath: upstream.filePath,
                size: upstream.size,
                etag: upstream.etag,
                contentType: upstream.contentType,
                name: upstream.name,
                pasteId: upstream.pasteId,
                ownerUuid: upstream.ownerUuid,
                ownerName: upstream.ownerName,
                updatedAt: upstream.updatedAt,
                download,
                source: upstream.mirrored ? 'upstream-mirrored' : 'upstream-proxied',
              });
            } else {
              sendRaw(req, res, {
                data: upstream.data,
                contentType: upstream.contentType,
                name: upstream.name,
                pasteId: upstream.pasteId,
                ownerUuid: upstream.ownerUuid,
                ownerName: upstream.ownerName,
                updatedAt: upstream.updatedAt,
                download,
                source: upstream.mirrored ? 'upstream-mirrored' : 'upstream-proxied',
              });
            }
            return;
          }
        }

        sendCpmError(res, 404, 'Paste or raw file not found', 'error.cpm.paste.notFound');
        return;
      }

      // --- Direct Static Raw Serving: GET /static/* ---
      if ((method === 'GET' || method === 'HEAD') && pathname.startsWith('/static/')) {
        const rel = safeDecodeURIComponent(pathname.slice('/static/'.length));
        if (!rel) {
          sendCpmError(res, 400, 'Invalid file path', 'error.cpm.paste.invalidId');
          return;
        }
        const staticInfo = await store.getStaticFileInfo(rel);
        if (!staticInfo) {
          sendCpmError(res, 404, 'Static raw file not found', 'error.cpm.paste.notFound');
          return;
        }
        sendRawFile(req, res, {
          filePath: staticInfo.filePath,
          size: staticInfo.size,
          etag: staticInfo.etag,
          contentType: staticInfo.contentType,
          name: staticInfo.name,
          pasteId: staticInfo.relative,
          updatedAt: staticInfo.updatedAt,
          download: parsedUrl.searchParams.get('download') === '1',
          source: 'static',
        });
        return;
      }

      // ================================================================
      // Official Customizable Player Models (CPM) Paste-Site API
      // Reference: tom5454/CustomPlayerModels Paste-site-API.md
      // ================================================================

      // 1. GET /api/connect?name=<username>
      if (method === 'GET' && pathname === '/api/connect') {
        const username = (parsedUrl.searchParams.get('name') || '').trim();
        if (!USERNAME_RE.test(username)) {
          sendCpmError(res, 400, 'Invalid Minecraft username', 'error.cpm.paste.invalidName');
          return;
        }

        if (config.allowedUsers.length > 0 && !config.allowedUsers.includes(username.toLowerCase())) {
          sendCpmError(
            res,
            403,
            'User is not authorized on this server',
            'error.cpm.paste.unauthorized'
          );
          return;
        }

        const keyBytes = crypto.randomBytes(16);
        const keyBase64 = keyBytes.toString('base64');
        const tempSession = store.createPendingSession({
          username,
          key: keyBase64,
          serverId: '',
        });
        tempSession.serverId = computeCpmServerId(tempSession.id, keyBase64);

        sendJson(res, 200, {
          id: tempSession.id,
          key: tempSession.key,
        });
        return;
      }

      // 2. GET|POST /api/session  (Header: Session: <id>)
      if ((method === 'GET' || method === 'POST') && pathname === '/api/session') {
        const sessionId = typeof req.headers.session === 'string' ? req.headers.session.trim() : '';
        if (!sessionId) {
          sendCpmError(res, 401, 'Missing Session header', 'error.cpm.paste.unknownSession');
          return;
        }

        const session = store.getSession(sessionId);
        if (!session) {
          sendCpmError(res, 401, 'Session not found or expired', 'error.cpm.paste.unknownSession');
          return;
        }

        if (session.authenticated) {
          store.touchSession(sessionId);
          sendJson(res, 200, {});
          return;
        }

        if (config.authMode === 'offline') {
          store.authenticateSession(sessionId, {
            uuid: offlineUuidForName(session.username),
            username: session.username,
          });
          sendJson(res, 200, {});
          return;
        }

        // Official Mojang session server verification
        let verified;
        try {
          verified = await verifyMojangSession({
            username: session.username,
            serverId: session.serverId,
            sessionServerUrl: config.mojangSessionServer,
            fetchImpl,
          });
        } catch (err) {
          logger.error(`[AUTH] Mojang verification error for ${session.username}: ${err.message}`);
          sendCpmError(
            res,
            502,
            'Could not contact Mojang session server',
            'error.cpm.paste.mojangError'
          );
          return;
        }

        if (!verified) {
          store.deleteSession(sessionId);
          sendCpmError(
            res,
            401,
            'Mojang session verification failed',
            'error.cpm.paste.authFailed'
          );
          return;
        }

        store.authenticateSession(sessionId, verified);
        sendJson(res, 200, {});
        return;
      }

      // 3. GET /api/list  (Header: Session: <id>)
      if (method === 'GET' && pathname === '/api/list') {
        const session = requireAuthenticatedSession(req, res);
        if (!session) return;

        const userFiles = store.listByOwner(session.uuid);
        sendJson(res, 200, {
          // Clamp to Java signed 32-bit int max so CPM PasteClient's intValue() never overflows
          maxSize: Math.min(config.maxFileSize, JAVA_MAX_INT),
          maxFiles: config.maxFilesPerUser,
          files: userFiles.map((f) => ({
            id: f.id,
            name: f.name,
            time: String(f.updatedAt),
          })),
        });
        return;
      }

      // 4. POST /api/upload  (Headers: Session, File-Name, Content-Length)
      if (method === 'POST' && pathname === '/api/upload') {
        const session = requireAuthenticatedSession(req, res);
        if (!session) return;

        const existingFiles = store.listByOwner(session.uuid);
        if (existingFiles.length >= config.maxFilesPerUser) {
          sendCpmError(
            res,
            403,
            `File limit reached (max ${config.maxFilesPerUser} files)`,
            'error.cpm.paste.maxFiles'
          );
          return;
        }

        let upload;
        try {
          upload = await streamBodyToTempFile(req, store.tmpDir, config.maxFileSize);
        } catch (err) {
          if (err.code === 'PAYLOAD_TOO_LARGE') {
            sendCpmError(
              res,
              413,
              `File exceeds maximum size of ${config.maxFileSize} bytes`,
              'error.cpm.paste.fileTooLarge'
            );
            return;
          }
          throw err;
        }

        if (upload.size === 0) {
          await fsp.unlink(upload.tempPath).catch(() => {});
          sendCpmError(res, 400, 'Upload body cannot be empty', 'error.cpm.paste.emptyFile');
          return;
        }

        const fileName =
          typeof req.headers['file-name'] === 'string' && req.headers['file-name'].trim()
            ? req.headers['file-name'].trim()
            : 'unnamed';

        const meta = await store.createPasteFromTempFile({
          name: fileName,
          ownerUuid: session.uuid,
          ownerName: session.username,
          tempPath: upload.tempPath,
          size: upload.size,
          sha256: upload.sha256,
          headerSample: upload.headerSample,
        });
        upstreamMirror.clearNegativeCache(meta.id);

        sendJson(res, 200, { id: meta.id });
        return;
      }

      // 5. POST /api/update?file=<paste_id>  (Headers: Session, Content-Length)
      if (method === 'POST' && pathname === '/api/update') {
        const session = requireAuthenticatedSession(req, res);
        if (!session) return;

        const pasteId = (parsedUrl.searchParams.get('file') || '').trim();
        const existing = store.getPasteMeta(pasteId);
        if (!existing) {
          sendCpmError(res, 404, 'Paste not found', 'error.cpm.paste.notFound');
          return;
        }
        if (existing.ownerUuid !== session.uuid) {
          sendCpmError(res, 403, 'You do not own this paste', 'error.cpm.paste.unauthorized');
          return;
        }

        let upload;
        try {
          upload = await streamBodyToTempFile(req, store.tmpDir, config.maxFileSize);
        } catch (err) {
          if (err.code === 'PAYLOAD_TOO_LARGE') {
            sendCpmError(
              res,
              413,
              `File exceeds maximum size of ${config.maxFileSize} bytes`,
              'error.cpm.paste.fileTooLarge'
            );
            return;
          }
          throw err;
        }

        if (upload.size === 0) {
          await fsp.unlink(upload.tempPath).catch(() => {});
          sendCpmError(res, 400, 'Update body cannot be empty', 'error.cpm.paste.emptyFile');
          return;
        }

        const nextName =
          typeof req.headers['file-name'] === 'string' && req.headers['file-name'].trim()
            ? req.headers['file-name'].trim()
            : undefined;

        await store.updatePasteFromTempFile(pasteId, {
          tempPath: upload.tempPath,
          size: upload.size,
          sha256: upload.sha256,
          headerSample: upload.headerSample,
          name: nextName,
        });
        sendJson(res, 200, {});
        return;
      }

      // 6. GET|DELETE /api/delete?file=<paste_id>  (Header: Session)
      if ((method === 'GET' || method === 'DELETE') && pathname === '/api/delete') {
        const session = requireAuthenticatedSession(req, res);
        if (!session) return;

        const pasteId = (parsedUrl.searchParams.get('file') || '').trim();
        const existing = store.getPasteMeta(pasteId);
        if (!existing) {
          sendCpmError(res, 404, 'Paste not found', 'error.cpm.paste.notFound');
          return;
        }
        if (existing.ownerUuid !== session.uuid) {
          sendCpmError(res, 403, 'You do not own this paste', 'error.cpm.paste.unauthorized');
          return;
        }

        await store.deletePaste(pasteId, {
          deletedByUuid: session.uuid,
          deletedByName: session.username,
          reason: 'owner_delete',
        });
        sendJson(res, 200, {});
        return;
      }

      // 7. GET /api/browser_login  (Header: Session)
      if (method === 'GET' && pathname === '/api/browser_login') {
        const session = requireAuthenticatedSession(req, res);
        if (!session) return;

        const token = store.createBrowserLoginToken(session.id);
        const baseUrl = getBaseUrl(req, config);
        sendJson(res, 200, {
          id: token,
          url: `${baseUrl}/?token=${encodeURIComponent(token)}`,
        });
        return;
      }

      // Exchange one-time browser login token for active session info (used by Web UI)
      if (method === 'GET' && pathname === '/api/auth/exchange') {
        const token = (parsedUrl.searchParams.get('token') || '').trim();
        const session = store.consumeBrowserLoginToken(token);
        if (!session) {
          sendCpmError(res, 401, 'Invalid or expired browser login token', 'error.cpm.paste.unknownSession');
          return;
        }
        sendJson(res, 200, {
          sessionId: session.id,
          username: session.username,
          uuid: session.uuid,
        });
        return;
      }

      // 8. GET|POST /api/logout  (Header: Session)
      if ((method === 'GET' || method === 'POST') && pathname === '/api/logout') {
        const sessionId = typeof req.headers.session === 'string' ? req.headers.session.trim() : '';
        if (sessionId) {
          store.deleteSession(sessionId);
        }
        sendJson(res, 200, {});
        return;
      }

      // ================================================================
      // Public Directory API (opt-in via ALLOW_PUBLIC_LISTING=true)
      // ================================================================
      if (method === 'GET' && pathname === '/api/public/list') {
        if (!config.allowPublicListing) {
          sendJson(res, 403, { error: 'Public listing is disabled on this server' });
          return;
        }

        const baseUrl = getBaseUrl(req, config);
        const pastes = store.listAllPastes().map((p) => ({
          id: p.id,
          name: p.name,
          ownerName: p.ownerName,
          size: p.size,
          updatedAt: p.updatedAt,
          contentType: p.contentType,
          source: 'paste',
          rawUrl: `${baseUrl}/raw/${encodeURIComponent(p.id)}`,
        }));
        const staticFiles = (await store.listStaticFiles()).map((sf) => ({
          id: sf.id,
          name: sf.name,
          ownerName: 'static',
          size: sf.size,
          updatedAt: sf.updatedAt,
          source: 'static',
          rawUrl: `${baseUrl}/static/${sf.id.split('/').map(encodeURIComponent).join('/')}`,
        }));

        sendJson(res, 200, {
          items: [...pastes, ...staticFiles],
        });
        return;
      }

      // ================================================================
      // Admin / Direct Management API (requires ADMIN_TOKEN)
      // ================================================================
      if (pathname.startsWith('/api/admin/')) {
        if (!config.adminToken) {
          sendJson(res, 503, {
            error: 'Admin API is disabled. Set the ADMIN_TOKEN environment variable in Pelican Panel to enable it.',
          });
          return;
        }
        if (!isAdminRequest(req)) {
          sendJson(res, 401, { error: 'Unauthorized: invalid or missing admin token' });
          return;
        }

        const baseUrl = getBaseUrl(req, config);

        // GET /api/admin/info
        if (method === 'GET' && pathname === '/api/admin/info') {
          const stats = await store.getStats();
          sendJson(res, 200, {
            status: 'ok',
            baseUrl,
            authMode: config.authMode,
            maxFileSize: config.maxFileSize,
            adminMaxFileSize: config.adminMaxFileSize,
            maxFilesPerUser: config.maxFilesPerUser,
            allowPublicListing: config.allowPublicListing,
            uptimeSec: Math.floor((Date.now() - startedAt) / 1000),
            stats,
          });
          return;
        }

        // GET /api/admin/pastes
        if (method === 'GET' && pathname === '/api/admin/pastes') {
          const pastes = store.listAllPastes().map((p) => ({
            ...p,
            source: 'paste',
            rawUrl: `${baseUrl}/raw/${encodeURIComponent(p.id)}`,
          }));
          const staticFiles = (await store.listStaticFiles()).map((sf) => ({
            ...sf,
            ownerName: 'static',
            rawUrl: `${baseUrl}/static/${sf.id.split('/').map(encodeURIComponent).join('/')}`,
          }));
          sendJson(res, 200, { pastes, staticFiles });
          return;
        }

        // POST /api/admin/pastes
        if (method === 'POST' && pathname === '/api/admin/pastes') {
          let upload;
          try {
            upload = await streamBodyToTempFile(req, store.tmpDir, config.adminMaxFileSize);
          } catch (err) {
            if (err.code === 'PAYLOAD_TOO_LARGE') {
              sendJson(res, 413, { error: err.message });
              return;
            }
            throw err;
          }

          if (upload.size === 0) {
            await fsp.unlink(upload.tempPath).catch(() => {});
            sendJson(res, 400, { error: 'Upload body cannot be empty' });
            return;
          }

          const customId = (parsedUrl.searchParams.get('id') || '').trim() || undefined;
          const fileName =
            (parsedUrl.searchParams.get('name') || '').trim() ||
            (typeof req.headers['file-name'] === 'string' ? req.headers['file-name'].trim() : '') ||
            'unnamed';
          const ownerName = (parsedUrl.searchParams.get('owner') || 'admin').trim() || 'admin';
          const ownerUuidParam =
            (parsedUrl.searchParams.get('ownerUuid') || '').trim() ||
            String(req.headers['x-cpm-owner-uuid'] || '').trim() ||
            `admin:${ownerName.toLowerCase()}`;

          try {
            const meta = await store.createPasteFromTempFile({
              id: customId,
              name: fileName,
              ownerUuid: ownerUuidParam,
              ownerName,
              originalOwnerUuid: ownerUuidParam.startsWith('admin:') ? null : ownerUuidParam,
              originalOwnerName: ownerUuidParam.startsWith('admin:') ? null : ownerName,
              tempPath: upload.tempPath,
              size: upload.size,
              sha256: upload.sha256,
              headerSample: upload.headerSample,
            });
            upstreamMirror.clearNegativeCache(meta.id);
            sendJson(res, 201, {
              ...meta,
              rawUrl: `${baseUrl}/raw/${encodeURIComponent(meta.id)}`,
            });
          } catch (err) {
            if (err.code === 'INVALID_ID') {
              sendJson(res, 400, { error: err.message });
              return;
            }
            if (err.code === 'ALREADY_EXISTS') {
              sendJson(res, 409, { error: err.message });
              return;
            }
            throw err;
          }
          return;
        }

        // GET /api/admin/deleted  |  GET /api/admin/deleted/:archiveId
        if (method === 'GET' && pathname === '/api/admin/deleted') {
          const deleted = await store.listDeletedPastes();
          sendJson(res, 200, { deleted });
          return;
        }

        if (method === 'GET' && pathname.startsWith('/api/admin/deleted/')) {
          const archiveId = safeDecodeURIComponent(pathname.slice('/api/admin/deleted/'.length));
          if (!archiveId) {
            sendJson(res, 400, { error: 'Invalid archive ID' });
            return;
          }
          const archived = await store.getDeletedPasteFile(archiveId);
          if (!archived) {
            sendJson(res, 404, { error: 'Deleted archive not found' });
            return;
          }
          sendRawFile(req, res, {
            filePath: archived.filePath,
            size: archived.size,
            etag: archived.etag,
            contentType: archived.meta.contentType,
            name: archived.meta.name,
            pasteId: archived.meta.id,
            ownerUuid: archived.meta.ownerUuid,
            ownerName: archived.meta.ownerName,
            updatedAt: archived.meta.deletedAt,
            download: parsedUrl.searchParams.get('download') === '1',
            source: 'deleted-archive',
          });
          return;
        }

        // PATCH /api/admin/pastes/:id/owner
        if (method === 'PATCH' && pathname.startsWith('/api/admin/pastes/') && pathname.endsWith('/owner')) {
          const targetId = safeDecodeURIComponent(
            pathname.slice('/api/admin/pastes/'.length, -'/owner'.length)
          );
          if (!targetId || !isValidPasteId(targetId)) {
            sendJson(res, 400, { error: 'Invalid paste ID' });
            return;
          }
          let bodyBuf;
          try {
            bodyBuf = await readBody(req, 16 * 1024);
          } catch (err) {
            sendJson(res, 400, { error: err.message });
            return;
          }
          let payload;
          try {
            payload = JSON.parse(bodyBuf.toString('utf8'));
          } catch {
            sendJson(res, 400, { error: 'Expected JSON body with ownerUuid (and optional ownerName)' });
            return;
          }
          if (!payload || !payload.ownerUuid || typeof payload.ownerUuid !== 'string') {
            sendJson(res, 400, { error: 'ownerUuid is required' });
            return;
          }
          const updated = await store.setPasteOwner(targetId, {
            ownerUuid: payload.ownerUuid,
            ownerName: payload.ownerName || undefined,
          });
          if (!updated) {
            sendJson(res, 404, { error: 'Paste not found' });
            return;
          }
          sendJson(res, 200, updated);
          return;
        }

        // PUT /api/admin/pastes/:id  |  DELETE /api/admin/pastes/:id
        if (pathname.startsWith('/api/admin/pastes/')) {
          const targetId = safeDecodeURIComponent(pathname.slice('/api/admin/pastes/'.length));
          if (!targetId || !isValidPasteId(targetId)) {
            sendJson(res, 400, { error: 'Invalid paste ID' });
            return;
          }

          if (method === 'PUT') {
            let upload;
            try {
              upload = await streamBodyToTempFile(req, store.tmpDir, config.adminMaxFileSize);
            } catch (err) {
              if (err.code === 'PAYLOAD_TOO_LARGE') {
                sendJson(res, 413, { error: err.message });
                return;
              }
              throw err;
            }
            if (upload.size === 0) {
              await fsp.unlink(upload.tempPath).catch(() => {});
              sendJson(res, 400, { error: 'Body cannot be empty' });
              return;
            }
            const nextName =
              (parsedUrl.searchParams.get('name') || '').trim() ||
              (typeof req.headers['file-name'] === 'string' ? req.headers['file-name'].trim() : '') ||
              undefined;

            const updated = await store.updatePasteFromTempFile(targetId, {
              tempPath: upload.tempPath,
              size: upload.size,
              sha256: upload.sha256,
              headerSample: upload.headerSample,
              name: nextName,
            });
            if (!updated) {
              sendJson(res, 404, { error: 'Paste not found' });
              return;
            }
            sendJson(res, 200, {
              ...updated,
              rawUrl: `${baseUrl}/raw/${encodeURIComponent(updated.id)}`,
            });
            return;
          }

          if (method === 'DELETE') {
            const archived = await store.deletePaste(targetId, {
              deletedByUuid: 'admin',
              deletedByName: 'admin',
              reason: 'admin_delete',
            });
            if (!archived) {
              sendJson(res, 404, { error: 'Paste not found' });
              return;
            }
            sendJson(res, 200, {
              deleted: true,
              archived: true,
              id: targetId,
              archiveId: archived.archiveId,
            });
            return;
          }
        }

        sendJson(res, 404, { error: 'Unknown admin endpoint' });
        return;
      }

      // Fallback 404
      sendCpmError(res, 404, 'Route not found', 'error.cpm.paste.notFound');
    } catch (err) {
      logger.error(`[ERROR] ${method} ${pathname}: ${err.stack || err.message}`);
      if (!res.headersSent) {
        sendCpmError(res, 500, 'Internal server error', 'error.cpm.paste.internalError');
      }
    } finally {
      if (config.logLevel === 'debug' || (config.logLevel === 'info' && pathname !== '/health')) {
        const ms = Date.now() - reqStart;
        logger.log(`[HTTP] ${method} ${pathname} -> ${res.statusCode} (${ms}ms)`);
      }
    }
  };

  const server = http.createServer(handleRequest);
  server.requestTimeout = config.uploadTimeoutMs;
  server.headersTimeout = Math.min(60_000, config.uploadTimeoutMs);
  server.on('close', () => {
    rateLimiter.close();
  });

  return server;
}
