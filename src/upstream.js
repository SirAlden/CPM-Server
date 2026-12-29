import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { computeEtagFromSha256, detectContentType } from './store.js';

/**
 * Fetches missing raw CPM pastes from official upstream paste server(s)
 * (e.g. https://paste.tom5454.com, https://cf-paste.tom5454.com)
 * and optionally mirrors (auto-uploads) them into the local PasteStore under the same ID.
 *
 * Includes:
 * - In-flight deduplication (concurrent requests for the same ID share one upstream fetch)
 * - Negative caching for upstream 404s (prevents hammering upstream)
 * - Loop protection (X-CPM-Mirror-Hop header + self-URL check)
 * - Strict maxFileSize enforcement while reading response streams
 */
export class UpstreamMirror {
  constructor({ config, store, fetchImpl = fetch, logger = console }) {
    this.config = config;
    this.store = store;
    this.fetchImpl = fetchImpl;
    this.logger = logger;

    /** @type {Map<string, Promise<object | null>>} */
    this.inFlight = new Map();

    /** @type {Map<string, number>} */
    this.notFoundCache = new Map();
  }

  isEnabled() {
    return Boolean(this.config.upstreamFallback && this.config.upstreamUrls.length > 0);
  }

  isNegativelyCached(id) {
    const expiresAt = this.notFoundCache.get(id);
    if (!expiresAt) return false;
    if (Date.now() > expiresAt) {
      this.notFoundCache.delete(id);
      return false;
    }
    return true;
  }

  clearNegativeCache(id) {
    this.notFoundCache.delete(id);
  }

  async fetchAndMirror(id, { requestHost = '', ownerHint = null } = {}) {
    if (!this.isEnabled()) return null;
    if (this.isNegativelyCached(id)) return null;

    if (this.inFlight.has(id)) {
      return this.inFlight.get(id);
    }

    const task = this._executeFetchAndMirror(id, requestHost, ownerHint).finally(() => {
      this.inFlight.delete(id);
    });
    this.inFlight.set(id, task);
    return task;
  }

  async _executeFetchAndMirror(id, requestHost, ownerHint) {
    let sawConfirmedNotFound = false;
    let sawAttempt = false;

    for (const rawBase of this.config.upstreamUrls) {
      const base = rawBase.replace(/\/+$/, '');
      if (this._isSelfUrl(base, requestHost)) {
        continue;
      }

      sawAttempt = true;
      const targetUrl = `${base}/raw/${encodeURIComponent(id)}`;
      const result = await this._fetchSingle(targetUrl);

      if (result.status === 'ok') {
        const resolvedOwnerUuid = result.ownerUuid || ownerHint?.ownerUuid || null;
        const resolvedOwnerName = result.ownerName || ownerHint?.ownerName || null;
        let savedMeta = null;

        if (this.config.upstreamAutoSave) {
          try {
            if (result.tempPath) {
              savedMeta = await this.store.createPasteFromTempFile({
                id,
                name: id,
                ownerUuid: resolvedOwnerUuid || 'upstream:mirror',
                ownerName: resolvedOwnerName || 'upstream-mirror',
                originalOwnerUuid: resolvedOwnerUuid,
                originalOwnerName: resolvedOwnerName,
                tempPath: result.tempPath,
                size: result.size,
                sha256: result.sha256,
                headerSample: result.headerSample,
                mirroredFrom: targetUrl,
              });
            } else {
              savedMeta = await this.store.createPaste({
                id,
                name: id,
                ownerUuid: resolvedOwnerUuid || 'upstream:mirror',
                ownerName: resolvedOwnerName || 'upstream-mirror',
                originalOwnerUuid: resolvedOwnerUuid,
                originalOwnerName: resolvedOwnerName,
                data: result.data,
                mirroredFrom: targetUrl,
              });
            }
            this.logger.log(
              `[MIRROR] Auto-imported paste "${id}" (${savedMeta.size} bytes, owner=${savedMeta.ownerName}${savedMeta.originalOwnerUuid ? `/${savedMeta.originalOwnerUuid}` : ''}) from ${targetUrl}`
            );
          } catch (err) {
            if (result.tempPath) {
              await fsp.unlink(result.tempPath).catch(() => {});
            }
            if (err.code === 'ALREADY_EXISTS') {
              savedMeta = this.store.getPasteMeta(id);
            } else {
              this.logger.error(`[MIRROR] Failed to save mirrored paste "${id}": ${err.message}`);
            }
          }
        }

        if (savedMeta) {
          const filePath = path.join(this.store.pastesDir, savedMeta.id);
          return {
            filePath,
            size: savedMeta.size,
            etag: computeEtagFromSha256(savedMeta.sha256),
            contentType: savedMeta.contentType,
            name: savedMeta.name,
            pasteId: savedMeta.id,
            ownerUuid: savedMeta.ownerUuid,
            ownerName: savedMeta.ownerName,
            updatedAt: savedMeta.updatedAt,
            mirrored: true,
            sourceUrl: targetUrl,
          };
        }

        // Proxy-only mode (UPSTREAM_AUTO_SAVE=false)
        let data = result.data;
        if (!data && result.tempPath) {
          data = await fsp.readFile(result.tempPath);
          await fsp.unlink(result.tempPath).catch(() => {});
        }
        return {
          data,
          contentType: detectContentType(data, id),
          name: id,
          pasteId: id,
          ownerUuid: resolvedOwnerUuid || null,
          ownerName: resolvedOwnerName || null,
          updatedAt: Date.now(),
          mirrored: false,
          sourceUrl: targetUrl,
        };
      }

      if (result.status === 'not_found') {
        sawConfirmedNotFound = true;
        // Try next upstream URL only if there are other distinct upstreams, otherwise break
        continue;
      }

      if (result.status === 'too_large') {
        this.logger.warn(`[MIRROR] Upstream paste "${id}" from ${targetUrl} exceeds MAX_FILE_SIZE; skipping.`);
        return null;
      }
    }

    if (sawAttempt && sawConfirmedNotFound && this.config.upstreamNegativeCacheMs > 0) {
      this.notFoundCache.set(id, Date.now() + this.config.upstreamNegativeCacheMs);
    }

    return null;
  }

  _isSelfUrl(baseUrl, requestHost) {
    if (this.config.publicUrl && baseUrl.toLowerCase() === this.config.publicUrl.toLowerCase()) {
      return true;
    }
    if (!requestHost) return false;
    try {
      const parsed = new URL(baseUrl);
      return parsed.host.toLowerCase() === String(requestHost).toLowerCase();
    } catch {
      return false;
    }
  }

  async _fetchSingle(targetUrl) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.config.upstreamTimeoutMs);

    try {
      const res = await this.fetchImpl(targetUrl, {
        method: 'GET',
        redirect: 'follow',
        headers: {
          'User-Agent': 'CPM-Raw-Server/1.0 (upstream-mirror)',
          'X-CPM-Mirror-Hop': '1',
        },
        signal: controller.signal,
      });

      if (res.status === 404 || res.status === 410) {
        return { status: 'not_found' };
      }

      if (!res.ok) {
        this.logger.warn(`[MIRROR] Upstream ${targetUrl} returned HTTP ${res.status}`);
        return { status: 'error' };
      }

      const ct = String(res.headers?.get?.('content-type') || '').toLowerCase();
      if (ct.includes('text/html')) {
        this.logger.warn(`[MIRROR] Ignoring HTML response from upstream ${targetUrl}`);
        return { status: 'not_found' };
      }

      const clHeader = res.headers?.get?.('content-length');
      if (clHeader !== null && clHeader !== undefined) {
        const declared = Number.parseInt(String(clHeader), 10);
        if (Number.isFinite(declared) && declared > this.config.maxFileSize) {
          return { status: 'too_large' };
        }
      }

      const ownerUuid =
        String(
          res.headers?.get?.('x-cpm-owner-uuid') ||
          res.headers?.get?.('x-paste-owner-uuid') ||
          ''
        ).trim() || null;
      const ownerName =
        String(
          res.headers?.get?.('x-cpm-owner-name') ||
          res.headers?.get?.('x-paste-owner-name') ||
          ''
        ).trim() || null;

      if (res.body && typeof res.body.getReader === 'function' && this.config.upstreamAutoSave) {
        const streamed = await this._streamBodyToTempFile(res, this.config.maxFileSize);
        if (streamed === null) {
          return { status: 'too_large' };
        }
        if (streamed.size === 0) {
          await fsp.unlink(streamed.tempPath).catch(() => {});
          return { status: 'not_found' };
        }
        return { status: 'ok', ...streamed, ownerUuid, ownerName };
      }

      const data = await this._readBoundedBody(res, this.config.maxFileSize);
      if (data === null) {
        return { status: 'too_large' };
      }
      if (data.length === 0) {
        return { status: 'not_found' };
      }

      return { status: 'ok', data, ownerUuid, ownerName };
    } catch (err) {
      this.logger.warn(`[MIRROR] Failed fetching ${targetUrl}: ${err.message}`);
      return { status: 'error' };
    } finally {
      clearTimeout(timer);
    }
  }

  async _streamBodyToTempFile(res, maxBytes) {
    const tmpName = `mirror-${process.pid}-${Date.now()}-${crypto.randomBytes(6).toString('hex')}.tmp`;
    const tempPath = path.join(this.store.tmpDir, tmpName);
    const ws = fs.createWriteStream(tempPath);
    const hash = crypto.createHash('sha256');
    const sampleChunks = [];
    let sampleBytes = 0;
    let total = 0;
    const reader = res.body.getReader();

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        const chunk = Buffer.from(value);
        total += chunk.length;
        if (total > maxBytes) {
          await reader.cancel().catch(() => {});
          ws.destroy();
          await fsp.unlink(tempPath).catch(() => {});
          return null;
        }
        hash.update(chunk);
        if (sampleBytes < 512) {
          const need = 512 - sampleBytes;
          const slice = chunk.length <= need ? chunk : chunk.subarray(0, need);
          sampleChunks.push(slice);
          sampleBytes += slice.length;
        }
        if (!ws.write(chunk)) {
          await new Promise((resolve, reject) => {
            ws.once('drain', resolve);
            ws.once('error', reject);
          });
        }
      }
      await new Promise((resolve, reject) => {
        ws.once('finish', resolve);
        ws.once('error', reject);
        ws.end();
      });
      return {
        tempPath,
        size: total,
        sha256: hash.digest('hex'),
        headerSample: Buffer.concat(sampleChunks, sampleBytes),
      };
    } catch (err) {
      ws.destroy();
      await fsp.unlink(tempPath).catch(() => {});
      throw err;
    } finally {
      reader.releaseLock();
    }
  }

  async _readBoundedBody(res, maxBytes) {
    if (res.body && typeof res.body.getReader === 'function') {
      const reader = res.body.getReader();
      const chunks = [];
      let total = 0;
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          const chunk = Buffer.from(value);
          total += chunk.length;
          if (total > maxBytes) {
            await reader.cancel().catch(() => {});
            return null;
          }
          chunks.push(chunk);
        }
      } finally {
        reader.releaseLock();
      }
      return Buffer.concat(chunks, total);
    }

    // Fallback for lightweight fetch mocks in unit tests
    if (typeof res.arrayBuffer === 'function') {
      const buf = Buffer.from(await res.arrayBuffer());
      return buf.length > maxBytes ? null : buf;
    }
    if (typeof res.text === 'function') {
      const buf = Buffer.from(await res.text(), 'utf8');
      return buf.length > maxBytes ? null : buf;
    }
    return Buffer.alloc(0);
  }
}
