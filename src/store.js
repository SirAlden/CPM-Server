import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

const ID_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
const SAFE_PASTE_ID_RE = /^[A-Za-z0-9._-]{1,64}$/;

export function isValidPasteId(id) {
  if (typeof id !== 'string' || !SAFE_PASTE_ID_RE.test(id)) return false;
  if (id === '.' || id === '..' || id.includes('..') || id.startsWith('.') || id.endsWith('.')) {
    return false;
  }
  return true;
}

export function detectContentType(buffer, filename = '') {
  // Check PNG signature (Minecraft skins with embedded CPM models)
  if (
    buffer &&
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return 'image/png';
  }

  const ext = path.extname(String(filename || '')).toLowerCase();
  if (ext === '.png') return 'image/png';
  if (ext === '.json') return 'application/json; charset=utf-8';
  if (ext === '.cpmmodel' || ext === '.cpmproject' || ext === '.bin') {
    return 'application/octet-stream';
  }

  // Inspect first 512 bytes for binary NUL/control bytes
  if (buffer && buffer.length > 0) {
    const sampleLen = Math.min(buffer.length, 512);
    for (let i = 0; i < sampleLen; i++) {
      const b = buffer[i];
      if (b === 0x00 || (b < 0x09) || (b > 0x0d && b < 0x20)) {
        return 'application/octet-stream';
      }
    }
  }

  return 'text/plain; charset=utf-8';
}

export function computeEtag(buffer) {
  const hash = crypto.createHash('sha256').update(buffer).digest('base64url').slice(0, 22);
  return `"${hash}"`;
}

export function computeEtagFromSha256(sha256Hex) {
  const hash = Buffer.from(String(sha256Hex), 'hex').toString('base64url').slice(0, 22);
  return `"${hash}"`;
}

export class PasteStore {
  constructor(config) {
    this.config = config;
    this.dataDir = config.dataDir;
    this.pastesDir = path.join(this.dataDir, 'pastes');
    this.staticDir = path.join(this.dataDir, 'static');
    this.deletedDir = path.join(this.dataDir, 'deleted');
    this.tmpDir = path.join(this.dataDir, '.tmp');
    this.deletedAuditLogPath = path.join(this.deletedDir, 'audit.jsonl');
    this.indexPath = path.join(this.dataDir, 'index.json');

    /** @type {Map<string, { id: string, name: string, ownerUuid: string, ownerName: string, originalOwnerUuid?: string | null, originalOwnerName?: string | null, size: number, createdAt: number, updatedAt: number, contentType: string, sha256: string, mirroredFrom?: string }>} */
    this.pastes = new Map();

    /** @type {Map<string, { id: string, username: string, uuid: string | null, key: string, serverId: string, authenticated: boolean, createdAt: number, expiresAt: number }>} */
    this.sessions = new Map();

    /** @type {Map<string, { token: string, sessionId: string, expiresAt: number }>} */
    this.browserTokens = new Map();

    this._writeQueue = Promise.resolve();
    this._cleanupTimer = null;
  }

  async init() {
    await fs.mkdir(this.pastesDir, { recursive: true });
    await fs.mkdir(this.staticDir, { recursive: true });
    await fs.mkdir(this.deletedDir, { recursive: true });
    await fs.mkdir(this.tmpDir, { recursive: true });
    await this._cleanupStaleTmpFiles();
    await this._loadIndex();

    this._cleanupTimer = setInterval(() => this.cleanupExpiredSessions(), 60_000);
    if (typeof this._cleanupTimer.unref === 'function') {
      this._cleanupTimer.unref();
    }
  }

  async _cleanupStaleTmpFiles() {
    try {
      const entries = await fs.readdir(this.tmpDir);
      await Promise.all(
        entries.map((name) => fs.unlink(path.join(this.tmpDir, name)).catch(() => {}))
      );
    } catch {
      // Ignore cleanup errors
    }
  }

  close() {
    if (this._cleanupTimer) {
      clearInterval(this._cleanupTimer);
      this._cleanupTimer = null;
    }
  }

  async _loadIndex() {
    try {
      const raw = await fs.readFile(this.indexPath, 'utf8');
      const parsed = JSON.parse(raw);
      const entries = Array.isArray(parsed?.pastes) ? parsed.pastes : [];
      this.pastes.clear();
      for (const item of entries) {
        if (item && isValidPasteId(item.id)) {
          this.pastes.set(item.id, item);
        }
      }
    } catch (err) {
      if (err.code !== 'ENOENT') {
        throw new Error(`Failed to load store index ${this.indexPath}: ${err.message}`);
      }
      await this._saveIndex();
    }
  }

  _saveIndex() {
    const payload = JSON.stringify(
      {
        version: 1,
        updatedAt: Date.now(),
        pastes: Array.from(this.pastes.values()),
      },
      null,
      2
    );

    this._writeQueue = this._writeQueue.then(async () => {
      const tmpPath = `${this.indexPath}.${process.pid}.${Date.now()}.tmp`;
      await fs.writeFile(tmpPath, payload, 'utf8');
      await fs.rename(tmpPath, this.indexPath);
    });

    return this._writeQueue;
  }

  generatePasteId(length = 10) {
    for (let attempt = 0; attempt < 16; attempt++) {
      const bytes = crypto.randomBytes(length);
      let id = '';
      for (let i = 0; i < length; i++) {
        id += ID_ALPHABET[bytes[i] % ID_ALPHABET.length];
      }
      if (!this.pastes.has(id)) return id;
    }
    return crypto.randomBytes(12).toString('base64url');
  }

  // --- Session management ---

  createPendingSession({ username, key, serverId }) {
    const id = crypto.randomBytes(16).toString('hex');
    const now = Date.now();
    const session = {
      id,
      username,
      uuid: null,
      key,
      serverId,
      authenticated: false,
      createdAt: now,
      expiresAt: now + this.config.pendingSessionTtlMs,
    };
    this.sessions.set(id, session);
    return session;
  }

  getSession(sessionId) {
    if (!sessionId) return null;
    const session = this.sessions.get(sessionId);
    if (!session) return null;
    if (Date.now() > session.expiresAt) {
      this.sessions.delete(sessionId);
      return null;
    }
    return session;
  }

  authenticateSession(sessionId, { uuid, username }) {
    const session = this.getSession(sessionId);
    if (!session) return null;
    session.authenticated = true;
    session.uuid = uuid;
    session.username = username;
    session.expiresAt = Date.now() + this.config.sessionTtlMs;
    return session;
  }

  touchSession(sessionId) {
    const session = this.getSession(sessionId);
    if (session && session.authenticated) {
      session.expiresAt = Date.now() + this.config.sessionTtlMs;
    }
    return session;
  }

  deleteSession(sessionId) {
    return this.sessions.delete(sessionId);
  }

  createBrowserLoginToken(sessionId) {
    const token = crypto.randomBytes(24).toString('base64url');
    this.browserTokens.set(token, {
      token,
      sessionId,
      expiresAt: Date.now() + 5 * 60 * 1000,
    });
    return token;
  }

  consumeBrowserLoginToken(token) {
    const entry = this.browserTokens.get(token);
    if (!entry) return null;
    this.browserTokens.delete(token);
    if (Date.now() > entry.expiresAt) return null;
    const session = this.getSession(entry.sessionId);
    if (!session || !session.authenticated) return null;
    return session;
  }

  cleanupExpiredSessions() {
    const now = Date.now();
    for (const [id, session] of this.sessions.entries()) {
      if (now > session.expiresAt) this.sessions.delete(id);
    }
    for (const [token, entry] of this.browserTokens.entries()) {
      if (now > entry.expiresAt) this.browserTokens.delete(token);
    }
  }

  // --- Paste CRUD ---

  listByOwner(ownerUuid) {
    const result = [];
    for (const paste of this.pastes.values()) {
      if (paste.ownerUuid === ownerUuid) {
        result.push(paste);
      }
    }
    result.sort((a, b) => b.updatedAt - a.updatedAt);
    return result;
  }

  listAllPastes() {
    return Array.from(this.pastes.values()).sort((a, b) => b.updatedAt - a.updatedAt);
  }

  getPasteMeta(id) {
    if (!isValidPasteId(id)) return null;
    return this.pastes.get(id) || null;
  }

  async readPasteData(id) {
    const meta = this.getPasteMeta(id);
    if (!meta) return null;
    const filePath = path.join(this.pastesDir, id);
    try {
      const data = await fs.readFile(filePath);
      return { meta, data };
    } catch (err) {
      if (err.code === 'ENOENT') return null;
      throw err;
    }
  }

  async getPasteFile(id) {
    const meta = this.getPasteMeta(id);
    if (!meta) return null;
    const filePath = path.join(this.pastesDir, id);
    try {
      const stat = await fs.stat(filePath);
      if (!stat.isFile()) return null;
      const etag = meta.sha256
        ? computeEtagFromSha256(meta.sha256)
        : `"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`;
      return { meta, filePath, size: stat.size, etag };
    } catch (err) {
      if (err.code === 'ENOENT') return null;
      throw err;
    }
  }

  async createPasteFromTempFile({
    id,
    name,
    ownerUuid,
    ownerName,
    originalOwnerUuid = null,
    originalOwnerName = null,
    tempPath,
    size,
    sha256,
    headerSample,
    mirroredFrom = null,
  }) {
    const pasteId = id ? String(id).trim() : this.generatePasteId();
    if (!isValidPasteId(pasteId)) {
      await fs.unlink(tempPath).catch(() => {});
      const err = new Error('Invalid paste ID format');
      err.code = 'INVALID_ID';
      throw err;
    }
    if (this.pastes.has(pasteId)) {
      await fs.unlink(tempPath).catch(() => {});
      const err = new Error(`Paste ID "${pasteId}" already exists`);
      err.code = 'ALREADY_EXISTS';
      throw err;
    }

    const sanitizedName = String(name || 'unnamed').replace(/[\r\n]/g, '').slice(0, 128) || 'unnamed';
    const now = Date.now();
    const contentType = detectContentType(headerSample, sanitizedName);
    const filePath = path.join(this.pastesDir, pasteId);
    await fs.rename(tempPath, filePath);

    const meta = {
      id: pasteId,
      name: sanitizedName,
      ownerUuid,
      ownerName,
      ...(originalOwnerUuid ? { originalOwnerUuid: String(originalOwnerUuid).trim() } : {}),
      ...(originalOwnerName ? { originalOwnerName: String(originalOwnerName).trim() } : {}),
      size,
      createdAt: now,
      updatedAt: now,
      contentType,
      sha256,
      ...(mirroredFrom ? { mirroredFrom } : {}),
    };

    this.pastes.set(pasteId, meta);
    await this._saveIndex();
    return meta;
  }

  async updatePasteFromTempFile(id, { tempPath, size, sha256, headerSample, name }) {
    const existing = this.getPasteMeta(id);
    if (!existing) {
      await fs.unlink(tempPath).catch(() => {});
      return null;
    }

    const now = Date.now();
    const nextName =
      name !== undefined
        ? String(name).replace(/[\r\n]/g, '').slice(0, 128) || existing.name
        : existing.name;

    const filePath = path.join(this.pastesDir, id);
    await fs.rename(tempPath, filePath);

    const updated = {
      ...existing,
      name: nextName,
      size,
      updatedAt: now,
      contentType: detectContentType(headerSample, nextName),
      sha256,
    };

    this.pastes.set(id, updated);
    await this._saveIndex();
    return updated;
  }

  async createPaste({
    id,
    name,
    ownerUuid,
    ownerName,
    originalOwnerUuid = null,
    originalOwnerName = null,
    data,
    mirroredFrom = null,
  }) {
    const pasteId = id ? String(id).trim() : this.generatePasteId();
    if (!isValidPasteId(pasteId)) {
      const err = new Error('Invalid paste ID format');
      err.code = 'INVALID_ID';
      throw err;
    }
    if (this.pastes.has(pasteId)) {
      const err = new Error(`Paste ID "${pasteId}" already exists`);
      err.code = 'ALREADY_EXISTS';
      throw err;
    }

    const sanitizedName = String(name || 'unnamed').replace(/[\r\n]/g, '').slice(0, 128) || 'unnamed';
    const now = Date.now();
    const contentType = detectContentType(data, sanitizedName);
    const sha256 = crypto.createHash('sha256').update(data).digest('hex');

    const filePath = path.join(this.pastesDir, pasteId);
    const tmpPath = `${filePath}.${process.pid}.${now}.tmp`;
    await fs.writeFile(tmpPath, data);
    await fs.rename(tmpPath, filePath);

    const meta = {
      id: pasteId,
      name: sanitizedName,
      ownerUuid,
      ownerName,
      ...(originalOwnerUuid ? { originalOwnerUuid: String(originalOwnerUuid).trim() } : {}),
      ...(originalOwnerName ? { originalOwnerName: String(originalOwnerName).trim() } : {}),
      size: data.length,
      createdAt: now,
      updatedAt: now,
      contentType,
      sha256,
      ...(mirroredFrom ? { mirroredFrom } : {}),
    };

    this.pastes.set(pasteId, meta);
    await this._saveIndex();
    return meta;
  }

  async setPasteOwner(id, { ownerUuid, ownerName }) {
    const existing = this.getPasteMeta(id);
    if (!existing) return null;

    const updated = {
      ...existing,
      ownerUuid: String(ownerUuid).trim(),
      ownerName: ownerName ? String(ownerName).trim() : existing.ownerName,
      originalOwnerUuid: existing.originalOwnerUuid || String(ownerUuid).trim(),
      originalOwnerName: existing.originalOwnerName || (ownerName ? String(ownerName).trim() : existing.ownerName),
    };
    this.pastes.set(id, updated);
    await this._saveIndex();
    return updated;
  }

  async updatePaste(id, { data, name }) {
    const existing = this.getPasteMeta(id);
    if (!existing) return null;

    const now = Date.now();
    const nextName =
      name !== undefined
        ? String(name).replace(/[\r\n]/g, '').slice(0, 128) || existing.name
        : existing.name;

    const filePath = path.join(this.pastesDir, id);
    const tmpPath = `${filePath}.${process.pid}.${now}.tmp`;
    await fs.writeFile(tmpPath, data);
    await fs.rename(tmpPath, filePath);

    const updated = {
      ...existing,
      name: nextName,
      size: data.length,
      updatedAt: now,
      contentType: detectContentType(data, nextName),
      sha256: crypto.createHash('sha256').update(data).digest('hex'),
    };

    this.pastes.set(id, updated);
    await this._saveIndex();
    return updated;
  }

  /**
   * Soft-deletes a paste by moving its raw file into `<DATA_DIR>/deleted/` and recording
   * a metadata snapshot + audit.jsonl entry. Raw content is never permanently deleted.
   */
  async deletePaste(id, { deletedByUuid = null, deletedByName = null, reason = 'deleted' } = {}) {
    const existing = this.getPasteMeta(id);
    if (!existing) return null;

    this.pastes.delete(id);
    await fs.mkdir(this.deletedDir, { recursive: true });

    const deletedAt = Date.now();
    const stamp = new Date(deletedAt).toISOString().replace(/[:.]/g, '-');
    const uniqueSuffix = crypto.randomBytes(3).toString('hex');
    const archiveId = `${stamp}_${id}_${uniqueSuffix}`;

    const srcPath = path.join(this.pastesDir, id);
    const archiveDataPath = path.join(this.deletedDir, `${archiveId}.dat`);
    const archiveMetaPath = path.join(this.deletedDir, `${archiveId}.meta.json`);

    let dataArchived = false;
    try {
      await fs.rename(srcPath, archiveDataPath);
      dataArchived = true;
    } catch (err) {
      if (err.code === 'EXDEV') {
        const bytes = await fs.readFile(srcPath);
        await fs.writeFile(archiveDataPath, bytes);
        await fs.unlink(srcPath);
        dataArchived = true;
      } else if (err.code !== 'ENOENT') {
        throw err;
      }
    }

    const record = {
      archiveId,
      ...existing,
      deletedAt,
      deletedAtIso: new Date(deletedAt).toISOString(),
      deletedByUuid: deletedByUuid || existing.ownerUuid,
      deletedByName: deletedByName || existing.ownerName,
      deleteReason: reason,
      dataArchived,
      archiveFile: dataArchived ? `${archiveId}.dat` : null,
    };

    await fs.writeFile(archiveMetaPath, JSON.stringify(record, null, 2), 'utf8');
    await fs.appendFile(this.deletedAuditLogPath, JSON.stringify(record) + '\n', 'utf8');
    await this._saveIndex();
    return record;
  }

  async listDeletedPastes() {
    let entries;
    try {
      entries = await fs.readdir(this.deletedDir, { withFileTypes: true });
    } catch (err) {
      if (err.code === 'ENOENT') return [];
      throw err;
    }

    const records = [];
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.meta.json')) continue;
      try {
        const raw = await fs.readFile(path.join(this.deletedDir, entry.name), 'utf8');
        const parsed = JSON.parse(raw);
        if (parsed && parsed.archiveId) {
          records.push(parsed);
        }
      } catch {
        // Ignore malformed sidecar files
      }
    }

    records.sort((a, b) => (b.deletedAt || 0) - (a.deletedAt || 0));
    return records;
  }

  async readDeletedPaste(archiveId) {
    if (typeof archiveId !== 'string' || !/^[A-Za-z0-9._-]{4,140}$/.test(archiveId) || archiveId.includes('..')) {
      return null;
    }
    const metaPath = path.join(this.deletedDir, `${archiveId}.meta.json`);
    const dataPath = path.join(this.deletedDir, `${archiveId}.dat`);
    try {
      const meta = JSON.parse(await fs.readFile(metaPath, 'utf8'));
      const data = await fs.readFile(dataPath);
      return { meta, data };
    } catch (err) {
      if (err.code === 'ENOENT') return null;
      throw err;
    }
  }

  // --- Static drop-in raw files (data/static/) ---

  resolveStaticPath(relativePath) {
    const decoded = relativePath.replace(/\\/g, '/').replace(/^\/+/, '');
    if (!decoded || decoded.includes('\0')) return null;

    const segments = decoded.split('/');
    for (const seg of segments) {
      if (!seg || seg === '.' || seg === '..' || seg.startsWith('.')) {
        return null;
      }
    }

    const resolved = path.resolve(this.staticDir, decoded);
    const rootWithSep = this.staticDir.endsWith(path.sep)
      ? this.staticDir
      : this.staticDir + path.sep;

    if (!resolved.startsWith(rootWithSep)) return null;
    return { resolved, relative: segments.join('/') };
  }

  async getDeletedPasteFile(archiveId) {
    if (typeof archiveId !== 'string' || !/^[A-Za-z0-9._-]{4,140}$/.test(archiveId) || archiveId.includes('..')) {
      return null;
    }
    const metaPath = path.join(this.deletedDir, `${archiveId}.meta.json`);
    const dataPath = path.join(this.deletedDir, `${archiveId}.dat`);
    try {
      const meta = JSON.parse(await fs.readFile(metaPath, 'utf8'));
      const stat = await fs.stat(dataPath);
      if (!stat.isFile()) return null;
      const etag = meta.sha256
        ? computeEtagFromSha256(meta.sha256)
        : `"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`;
      return { meta, filePath: dataPath, size: stat.size, etag };
    } catch (err) {
      if (err.code === 'ENOENT') return null;
      throw err;
    }
  }

  async readStaticFile(relativePath) {
    const safe = this.resolveStaticPath(relativePath);
    if (!safe) return null;

    try {
      const stat = await fs.stat(safe.resolved);
      if (!stat.isFile()) return null;
      const data = await fs.readFile(safe.resolved);
      const name = path.basename(safe.resolved);
      return {
        relative: safe.relative,
        name,
        size: stat.size,
        updatedAt: Math.floor(stat.mtimeMs),
        contentType: detectContentType(data, name),
        data,
      };
    } catch (err) {
      if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return null;
      throw err;
    }
  }

  async getStaticFileInfo(relativePath) {
    const safe = this.resolveStaticPath(relativePath);
    if (!safe) return null;

    try {
      const stat = await fs.stat(safe.resolved);
      if (!stat.isFile()) return null;

      const sampleSize = Math.min(stat.size, 512);
      const sample = Buffer.alloc(sampleSize);
      if (sampleSize > 0) {
        const fh = await fs.open(safe.resolved, 'r');
        try {
          await fh.read(sample, 0, sampleSize, 0);
        } finally {
          await fh.close();
        }
      }

      const name = path.basename(safe.resolved);
      const etag = `"s-${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`;
      return {
        relative: safe.relative,
        filePath: safe.resolved,
        name,
        size: stat.size,
        updatedAt: Math.floor(stat.mtimeMs),
        contentType: detectContentType(sample, name),
        etag,
      };
    } catch (err) {
      if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return null;
      throw err;
    }
  }

  async listStaticFiles() {
    const files = [];

    const walk = async (dir, prefix = '') => {
      let entries;
      try {
        entries = await fs.readdir(dir, { withFileTypes: true });
      } catch (err) {
        if (err.code === 'ENOENT') return;
        throw err;
      }

      for (const entry of entries) {
        if (entry.name.startsWith('.')) continue;
        const fullPath = path.join(dir, entry.name);
        const relPath = prefix ? `${prefix}/${entry.name}` : entry.name;
        if (entry.isDirectory()) {
          await walk(fullPath, relPath);
        } else if (entry.isFile()) {
          const stat = await fs.stat(fullPath);
          files.push({
            id: relPath,
            name: entry.name,
            size: stat.size,
            updatedAt: Math.floor(stat.mtimeMs),
            source: 'static',
          });
        }
      }
    };

    await walk(this.staticDir);
    files.sort((a, b) => a.id.localeCompare(b.id));
    return files;
  }

  async getStats() {
    let totalBytes = 0;
    let mirroredCount = 0;
    const owners = new Set();
    for (const p of this.pastes.values()) {
      totalBytes += p.size;
      if (p.mirroredFrom) mirroredCount += 1;
      owners.add(p.ownerUuid);
    }
    const staticFiles = await this.listStaticFiles();
    let staticBytes = 0;
    for (const sf of staticFiles) {
      staticBytes += sf.size;
    }
    const deletedRecords = await this.listDeletedPastes();
    return {
      pasteCount: this.pastes.size,
      mirroredCount,
      deletedCount: deletedRecords.length,
      pasteBytes: totalBytes,
      uniqueOwners: owners.size,
      staticCount: staticFiles.length,
      staticBytes,
      activeSessions: Array.from(this.sessions.values()).filter((s) => s.authenticated).length,
      pendingSessions: Array.from(this.sessions.values()).filter((s) => !s.authenticated).length,
    };
  }
}
