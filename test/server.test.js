import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { formatByteSize, loadConfig, parseByteSize } from '../src/config.js';
import { computeCpmServerId, mcHexDigest } from '../src/mojang.js';
import { createCpmServer } from '../src/server.js';
import { PasteStore } from '../src/store.js';

async function startTestServer(envOverrides = {}, fetchImpl = fetch) {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cpm-server-test-'));
  const config = loadConfig(
    {
      HOST: '127.0.0.1',
      SERVER_PORT: '0',
      DATA_DIR: tmpDir,
      UPSTREAM_FALLBACK: 'false',
      LOG_LEVEL: 'error',
      ...envOverrides,
    },
    tmpDir
  );
  // Allow ephemeral port 0 in tests
  config.port = 0;

  const store = new PasteStore(config);
  await store.init();
  const server = createCpmServer({ config, store, fetchImpl, logger: { log() {}, error() {}, warn() {} } });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  const cleanup = async () => {
    store.close();
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(tmpDir, { recursive: true, force: true });
  };

  return { baseUrl, tmpDir, store, config, cleanup };
}

test('mcHexDigest matches standard Minecraft signed SHA-1 hex test vectors', () => {
  // Known Mojang wiki test vectors:
  // sha1("Notch") -> 4ed1f46bbe04bc756bcb17c0c7ce3e4632f06a48
  assert.equal(
    mcHexDigest(crypto.createHash('sha1').update('Notch').digest()),
    '4ed1f46bbe04bc756bcb17c0c7ce3e4632f06a48'
  );
  // sha1("jeb_") -> -7c9d5b0044c130109a5d7b5fb5c317c02b4e28c1 (negative two's complement)
  assert.equal(
    mcHexDigest(crypto.createHash('sha1').update('jeb_').digest()),
    '-7c9d5b0044c130109a5d7b5fb5c317c02b4e28c1'
  );
  // sha1("simon") -> 88e16a1019277b15d58faf0541e11910eb756f6 (leading zero stripped)
  assert.equal(
    mcHexDigest(crypto.createHash('sha1').update('simon').digest()),
    '88e16a1019277b15d58faf0541e11910eb756f6'
  );
});

test('Full official CPM Paste-Site API lifecycle with Mojang session verification', async () => {
  let capturedHasJoinedUrl = null;
  const mockFetch = async (url) => {
    capturedHasJoinedUrl = String(url);
    return {
      ok: true,
      status: 200,
      async json() {
        return { id: '069a79f444e94726a5befca90e38aaf5', name: 'Notch' };
      },
    };
  };

  const { baseUrl, cleanup } = await startTestServer(
    { AUTH_MODE: 'mojang', MAX_FILE_SIZE: '4096', MAX_FILES_PER_USER: '2' },
    mockFetch
  );

  try {
    // 1. Connect
    const connectRes = await fetch(`${baseUrl}/api/connect?name=Notch`);
    assert.equal(connectRes.status, 200);
    const { id: sessionId, key } = await connectRes.json();
    assert.ok(sessionId && key);

    // 2. Authenticate session -> verifies computed CPM serverId against Mojang mock
    const expectedServerId = computeCpmServerId(sessionId, key);
    const sessRes = await fetch(`${baseUrl}/api/session`, {
      method: 'GET',
      headers: { Session: sessionId },
    });
    assert.equal(sessRes.status, 200);
    assert.deepEqual(await sessRes.json(), {});
    assert.ok(
      capturedHasJoinedUrl.includes(`username=Notch&serverId=${encodeURIComponent(expectedServerId)}`),
      `Unexpected hasJoined URL: ${capturedHasJoinedUrl}`
    );

    // 3. Upload raw CPM data
    const sampleModelData = 'CPM_RAW_BASE64_DATA_v1_SGVsbG8gQ1BNIQ==';
    const uploadRes = await fetch(`${baseUrl}/api/upload`, {
      method: 'POST',
      headers: {
        Session: sessionId,
        'File-Name': 'knight.cpmmodel',
      },
      body: sampleModelData,
    });
    assert.equal(uploadRes.status, 200);
    const { id: pasteId } = await uploadRes.json();
    assert.ok(pasteId);

    // 4. Download raw data + verify ETag / 304
    const rawRes = await fetch(`${baseUrl}/raw/${pasteId}`);
    assert.equal(rawRes.status, 200);
    assert.equal(await rawRes.text(), sampleModelData);
    const etag = rawRes.headers.get('etag');
    assert.ok(etag);

    const cachedRes = await fetch(`${baseUrl}/raw/${pasteId}`, {
      headers: { 'If-None-Match': etag },
    });
    assert.equal(cachedRes.status, 304);

    // 5. List user pastes
    const listRes = await fetch(`${baseUrl}/api/list`, {
      headers: { Session: sessionId },
    });
    assert.equal(listRes.status, 200);
    const listBody = await listRes.json();
    assert.equal(listBody.maxSize, 4096);
    assert.equal(listBody.maxFiles, 2);
    assert.equal(listBody.files.length, 1);
    assert.equal(listBody.files[0].id, pasteId);
    assert.equal(listBody.files[0].name, 'knight.cpmmodel');
    assert.equal(typeof listBody.files[0].time, 'string');

    // 6. Update existing paste
    const updatedData = 'CPM_RAW_BASE64_DATA_v2_VVBEQVRFRA==';
    const updateRes = await fetch(`${baseUrl}/api/update?file=${pasteId}`, {
      method: 'POST',
      headers: { Session: sessionId },
      body: updatedData,
    });
    assert.equal(updateRes.status, 200);
    assert.deepEqual(await updateRes.json(), {});

    const rawUpdated = await fetch(`${baseUrl}/raw/${pasteId}`);
    assert.equal(await rawUpdated.text(), updatedData);

    // 7. Browser login token + exchange
    const blRes = await fetch(`${baseUrl}/api/browser_login`, {
      headers: { Session: sessionId },
    });
    assert.equal(blRes.status, 200);
    const blData = await blRes.json();
    assert.ok(blData.id && blData.url.includes(blData.id));

    // /login?id=... redirects cleanly to /?token=...
    const loginRedirect = await fetch(`${baseUrl}/login?id=${encodeURIComponent(blData.id)}`, {
      redirect: 'manual',
    });
    assert.equal(loginRedirect.status, 302);
    assert.equal(loginRedirect.headers.get('location'), `/?token=${encodeURIComponent(blData.id)}`);

    const exRes = await fetch(`${baseUrl}/api/auth/exchange?token=${encodeURIComponent(blData.id)}`);
    assert.equal(exRes.status, 200);
    const exData = await exRes.json();
    assert.equal(exData.username, 'Notch');
    assert.equal(exData.sessionId, sessionId);

    // One-time token cannot be reused
    const exAgain = await fetch(`${baseUrl}/api/auth/exchange?token=${encodeURIComponent(blData.id)}`);
    assert.equal(exAgain.status, 401);

    // 8. Enforce max file size
    const tooBig = await fetch(`${baseUrl}/api/upload`, {
      method: 'POST',
      headers: { Session: sessionId, 'File-Name': 'huge.txt' },
      body: 'A'.repeat(5000),
    });
    assert.equal(tooBig.status, 413);

    // 9. Enforce max files per user (already have 1, max is 2)
    const secondUpload = await fetch(`${baseUrl}/api/upload`, {
      method: 'POST',
      headers: { Session: sessionId, 'File-Name': 'second.txt' },
      body: 'second-paste',
    });
    assert.equal(secondUpload.status, 200);

    const thirdUpload = await fetch(`${baseUrl}/api/upload`, {
      method: 'POST',
      headers: { Session: sessionId, 'File-Name': 'third.txt' },
      body: 'third-paste',
    });
    assert.equal(thirdUpload.status, 403);

    // 10. Delete paste
    const delRes = await fetch(`${baseUrl}/api/delete?file=${pasteId}`, {
      method: 'GET',
      headers: { Session: sessionId },
    });
    assert.equal(delRes.status, 200);
    assert.deepEqual(await delRes.json(), {});

    const afterDel = await fetch(`${baseUrl}/raw/${pasteId}`);
    assert.equal(afterDel.status, 404);

    // 11. Logout
    const logoutRes = await fetch(`${baseUrl}/api/logout`, {
      method: 'POST',
      headers: { Session: sessionId },
    });
    assert.equal(logoutRes.status, 200);

    const listAfterLogout = await fetch(`${baseUrl}/api/list`, {
      headers: { Session: sessionId },
    });
    assert.equal(listAfterLogout.status, 401);
  } finally {
    await cleanup();
  }
});

test('Offline auth mode, ALLOWED_USERS whitelist, and ownership isolation', async () => {
  const { baseUrl, cleanup } = await startTestServer({
    AUTH_MODE: 'offline',
    ALLOWED_USERS: 'Alice,Bob',
  });

  try {
    // Disallowed user rejected
    const denied = await fetch(`${baseUrl}/api/connect?name=Charlie`);
    assert.equal(denied.status, 403);

    // Alice connects and uploads
    const aliceConn = await (await fetch(`${baseUrl}/api/connect?name=Alice`)).json();
    assert.equal((await fetch(`${baseUrl}/api/session`, { headers: { Session: aliceConn.id } })).status, 200);
    const { id: alicePaste } = await (
      await fetch(`${baseUrl}/api/upload`, {
        method: 'POST',
        headers: { Session: aliceConn.id, 'File-Name': 'alice-model.txt' },
        body: 'ALICE_RAW_DATA',
      })
    ).json();

    // Bob connects and tries to delete/update Alice's paste -> 403
    const bobConn = await (await fetch(`${baseUrl}/api/connect?name=Bob`)).json();
    assert.equal((await fetch(`${baseUrl}/api/session`, { headers: { Session: bobConn.id } })).status, 200);

    const bobDelete = await fetch(`${baseUrl}/api/delete?file=${alicePaste}`, {
      method: 'DELETE',
      headers: { Session: bobConn.id },
    });
    assert.equal(bobDelete.status, 403);

    const bobUpdate = await fetch(`${baseUrl}/api/update?file=${alicePaste}`, {
      method: 'POST',
      headers: { Session: bobConn.id },
      body: 'HIJACKED',
    });
    assert.equal(bobUpdate.status, 403);
  } finally {
    await cleanup();
  }
});

test('Static drop-in raw files, PNG content-type detection, and path traversal protection', async () => {
  const { baseUrl, tmpDir, cleanup } = await startTestServer({
    ALLOW_PUBLIC_LISTING: 'true',
  });

  try {
    const staticDir = path.join(tmpDir, 'static');
    await fs.mkdir(path.join(staticDir, 'skins'), { recursive: true });

    // Write a fake PNG header (embedded CPM skin file)
    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);
    await fs.writeFile(path.join(staticDir, 'skins', 'steve.png'), pngBytes);
    await fs.writeFile(path.join(staticDir, 'dragon.txt'), 'RAW_DRAGON_MODEL_DATA');

    // Fetch via /static/
    const pngRes = await fetch(`${baseUrl}/static/skins/steve.png`);
    assert.equal(pngRes.status, 200);
    assert.equal(pngRes.headers.get('content-type'), 'image/png');
    assert.deepEqual(Buffer.from(await pngRes.arrayBuffer()), pngBytes);

    // Fetch via /raw/ fallback
    const txtRes = await fetch(`${baseUrl}/raw/dragon.txt`);
    assert.equal(txtRes.status, 200);
    assert.match(txtRes.headers.get('content-type'), /^text\/plain/);
    assert.equal(await txtRes.text(), 'RAW_DRAGON_MODEL_DATA');

    // Public listing includes static files
    const pubRes = await fetch(`${baseUrl}/api/public/list`);
    assert.equal(pubRes.status, 200);
    const pubData = await pubRes.json();
    assert.equal(pubData.items.length, 2);

    // Path traversal blocked
    const travRes = await fetch(`${baseUrl}/static/..%2Findex.json`);
    assert.equal(travRes.status, 404);
  } finally {
    await cleanup();
  }
});

test('Admin API CRUD, auth checks, healthcheck, and dashboard HTML', async () => {
  const { baseUrl, cleanup } = await startTestServer({
    ADMIN_TOKEN: 'super-secret-pelican-token',
  });

  try {
    // Missing token -> 401
    const unauth = await fetch(`${baseUrl}/api/admin/pastes`);
    assert.equal(unauth.status, 401);

    // Create with custom ID
    const createRes = await fetch(`${baseUrl}/api/admin/pastes?id=boss-dragon&name=boss.txt`, {
      method: 'POST',
      headers: { Authorization: 'Bearer super-secret-pelican-token' },
      body: 'BOSS_MODEL_RAW_V1',
    });
    assert.equal(createRes.status, 201);
    const created = await createRes.json();
    assert.equal(created.id, 'boss-dragon');

    // Fetch raw
    const raw = await fetch(`${baseUrl}/raw/boss-dragon`);
    assert.equal(raw.status, 200);
    assert.equal(await raw.text(), 'BOSS_MODEL_RAW_V1');

    // Update via admin PUT
    const putRes = await fetch(`${baseUrl}/api/admin/pastes/boss-dragon`, {
      method: 'PUT',
      headers: { 'X-Admin-Token': 'super-secret-pelican-token' },
      body: 'BOSS_MODEL_RAW_V2',
    });
    assert.equal(putRes.status, 200);
    assert.equal(await (await fetch(`${baseUrl}/raw/boss-dragon`)).text(), 'BOSS_MODEL_RAW_V2');

    // Health endpoint
    const health = await (await fetch(`${baseUrl}/health`)).json();
    assert.equal(health.status, 'ok');
    assert.equal(health.pasteCount, 1);

    // Dashboard HTML renders
    const uiRes = await fetch(`${baseUrl}/`);
    assert.equal(uiRes.status, 200);
    assert.match(uiRes.headers.get('content-type'), /^text\/html/);
    assert.match(await uiRes.text(), /CPM Custom Backend/);

    // Delete via admin DELETE
    const delRes = await fetch(`${baseUrl}/api/admin/pastes/boss-dragon`, {
      method: 'DELETE',
      headers: { 'X-Admin-Token': 'super-secret-pelican-token' },
    });
    assert.equal(delRes.status, 200);
    assert.equal((await fetch(`${baseUrl}/raw/boss-dragon`)).status, 404);
  } finally {
    await cleanup();
  }
});

test('Upstream official fallback pulls missing paste, auto-saves locally, deduplicates, and guards loops', async () => {
  const calls = [];
  const mockUpstreamFetch = async (url) => {
    const u = String(url);
    calls.push(u);

    if (u === 'https://paste.tom5454.com/raw/official123') {
      // Simulate tiny network latency so concurrent requests overlap
      await new Promise((r) => setTimeout(r, 25));
      return {
        ok: true,
        status: 200,
        headers: new Headers({ 'content-type': 'text/plain; charset=utf-8' }),
        async arrayBuffer() {
          return Buffer.from('OFFICIAL_CPM_MODEL_DATA_BASE64', 'utf8');
        },
      };
    }

    // Primary fails on fallbackTest -> secondary cf-paste succeeds
    if (u === 'https://paste.tom5454.com/raw/fallbackTest') {
      return { ok: false, status: 503, headers: new Headers() };
    }
    if (u === 'https://cf-paste.tom5454.com/raw/fallbackTest') {
      return {
        ok: true,
        status: 200,
        headers: new Headers({ 'content-type': 'text/plain' }),
        async arrayBuffer() {
          return Buffer.from('CLOUDFLARE_FALLBACK_DATA', 'utf8');
        },
      };
    }

    // HTML error page should be rejected
    if (u.endsWith('/raw/htmlErrorPage')) {
      return {
        ok: true,
        status: 200,
        headers: new Headers({ 'content-type': 'text/html; charset=utf-8' }),
        async arrayBuffer() {
          return Buffer.from('<html><body>Not Found</body></html>', 'utf8');
        },
      };
    }

    // Oversized upstream paste should be rejected
    if (u.endsWith('/raw/tooLargeModel')) {
      return {
        ok: true,
        status: 200,
        headers: new Headers({ 'content-type': 'text/plain', 'content-length': '999999' }),
        async arrayBuffer() {
          return Buffer.alloc(999999, 65);
        },
      };
    }

    return { ok: false, status: 404, headers: new Headers() };
  };

  const { baseUrl, cleanup } = await startTestServer(
    {
      UPSTREAM_FALLBACK: 'true',
      UPSTREAM_AUTO_SAVE: 'true',
      UPSTREAM_URLS: 'https://paste.tom5454.com,https://cf-paste.tom5454.com',
      MAX_FILE_SIZE: '2048',
    },
    mockUpstreamFetch
  );

  try {
    // 1. Concurrent requests for official123 -> only 1 upstream fetch!
    const concurrent = await Promise.all([
      fetch(`${baseUrl}/raw/official123`),
      fetch(`${baseUrl}/raw/official123`),
      fetch(`${baseUrl}/raw/official123`),
    ]);
    for (const r of concurrent) {
      assert.equal(r.status, 200);
      assert.equal(await r.text(), 'OFFICIAL_CPM_MODEL_DATA_BASE64');
      assert.equal(r.headers.get('x-cpm-source'), 'upstream-mirrored');
    }
    assert.equal(
      calls.filter((u) => u.endsWith('/raw/official123')).length,
      1,
      'Concurrent misses should deduplicate to a single upstream fetch'
    );

    // 2. Subsequent request serves straight from local disk without hitting upstream
    const second = await fetch(`${baseUrl}/raw/official123`);
    assert.equal(second.status, 200);
    assert.equal(second.headers.get('x-cpm-source'), 'local-mirrored');
    assert.equal(await second.text(), 'OFFICIAL_CPM_MODEL_DATA_BASE64');
    assert.equal(calls.filter((u) => u.endsWith('/raw/official123')).length, 1);

    // 3. Fallback from primary 503 to secondary cf-paste
    const cfRes = await fetch(`${baseUrl}/raw/fallbackTest`);
    assert.equal(cfRes.status, 200);
    assert.equal(await cfRes.text(), 'CLOUDFLARE_FALLBACK_DATA');

    // 4. Health reports mirroredCount = 2
    const health = await (await fetch(`${baseUrl}/health`)).json();
    assert.equal(health.pasteCount, 2);
    assert.equal(health.mirroredCount, 2);

    // 5. HTML response & oversized upstream payload are rejected cleanly
    assert.equal((await fetch(`${baseUrl}/raw/htmlErrorPage`)).status, 404);
    assert.equal((await fetch(`${baseUrl}/raw/tooLargeModel`)).status, 404);

    // 6. Upstream 404 is negatively cached (second request does not re-hit upstream)
    const beforeMissing = calls.length;
    assert.equal((await fetch(`${baseUrl}/raw/doesNotExist123`)).status, 404);
    const afterFirstMissing = calls.length;
    assert.ok(afterFirstMissing > beforeMissing);
    assert.equal((await fetch(`${baseUrl}/raw/doesNotExist123`)).status, 404);
    assert.equal(calls.length, afterFirstMissing, '404 should be negatively cached');

    // 7. Loop prevention header X-CPM-Mirror-Hop skips upstream
    const beforeHop = calls.length;
    const hopRes = await fetch(`${baseUrl}/raw/anotherId999`, {
      headers: { 'X-CPM-Mirror-Hop': '1' },
    });
    assert.equal(hopRes.status, 404);
    assert.equal(calls.length, beforeHop);
  } finally {
    await cleanup();
  }
});

test('Mirrored pulls preserve upstream/trusted owner IDs, reject spoofed headers, and support owner reassignment', async () => {
  const mockUpstreamFetch = async (url) => {
    const u = String(url);
    if (u.endsWith('/raw/withUpstreamOwner')) {
      return {
        ok: true,
        status: 200,
        headers: new Headers({
          'content-type': 'text/plain',
          'x-cpm-owner-uuid': '069a79f444e94726a5befca90e38aaf5',
          'x-cpm-owner-name': 'Notch',
        }),
        async arrayBuffer() {
          return Buffer.from('MODEL_WITH_UPSTREAM_OWNER', 'utf8');
        },
      };
    }
    if (u.endsWith('/raw/noUpstreamOwner') || u.endsWith('/raw/spoofAttempt')) {
      return {
        ok: true,
        status: 200,
        headers: new Headers({ 'content-type': 'text/plain' }),
        async arrayBuffer() {
          return Buffer.from('STOCK_OFFICIAL_MODEL_BYTES', 'utf8');
        },
      };
    }
    return { ok: false, status: 404, headers: new Headers() };
  };

  const { baseUrl, store, cleanup } = await startTestServer(
    {
      AUTH_MODE: 'offline',
      ADMIN_TOKEN: 'admin-secret',
      UPSTREAM_FALLBACK: 'true',
      UPSTREAM_AUTO_SAVE: 'true',
      UPSTREAM_URLS: 'https://paste.tom5454.com',
    },
    mockUpstreamFetch
  );

  try {
    // 1. Upstream sends X-CPM-Owner-UUID -> preserved automatically
    const r1 = await fetch(`${baseUrl}/raw/withUpstreamOwner`);
    assert.equal(r1.status, 200);
    assert.equal(r1.headers.get('x-cpm-owner-uuid'), '069a79f444e94726a5befca90e38aaf5');
    assert.equal(r1.headers.get('x-cpm-owner-name'), 'Notch');
    const meta1 = store.getPasteMeta('withUpstreamOwner');
    assert.equal(meta1.ownerUuid, '069a79f444e94726a5befca90e38aaf5');
    assert.equal(meta1.originalOwnerUuid, '069a79f444e94726a5befca90e38aaf5');

    // 2. Trusted admin hint on /raw/ pull (e.g. Paper plugin) attributes original owner
    const r2 = await fetch(`${baseUrl}/raw/noUpstreamOwner`, {
      headers: {
        'X-Admin-Token': 'admin-secret',
        'X-CPM-Owner-UUID': '853c80ef3c3749fdaa49938b674adae6',
        'X-CPM-Owner-Name': 'jeb_',
      },
    });
    assert.equal(r2.status, 200);
    const meta2 = store.getPasteMeta('noUpstreamOwner');
    assert.equal(meta2.ownerUuid, '853c80ef3c3749fdaa49938b674adae6');
    assert.equal(meta2.ownerName, 'jeb_');

    // 3. Unauthenticated spoofed X-CPM-Owner-UUID header is IGNORED
    const r3 = await fetch(`${baseUrl}/raw/spoofAttempt`, {
      headers: {
        'X-CPM-Owner-UUID': 'deadbeef000000000000000000000000',
        'X-CPM-Owner-Name': 'Attacker',
      },
    });
    assert.equal(r3.status, 200);
    const meta3 = store.getPasteMeta('spoofAttempt');
    assert.equal(meta3.ownerUuid, 'upstream:mirror');
    assert.equal(meta3.ownerName, 'upstream-mirror');

    // 4. Admin PATCH /owner reassigns ownership to an authenticated player so they can manage/delete it
    const conn = await (await fetch(`${baseUrl}/api/connect?name=Steve`)).json();
    assert.equal((await fetch(`${baseUrl}/api/session`, { headers: { Session: conn.id } })).status, 200);
    const steveUuid = store.getSession(conn.id).uuid;

    const patchRes = await fetch(`${baseUrl}/api/admin/pastes/spoofAttempt/owner`, {
      method: 'PATCH',
      headers: { 'X-Admin-Token': 'admin-secret', 'Content-Type': 'application/json' },
      body: JSON.stringify({ ownerUuid: steveUuid, ownerName: 'Steve' }),
    });
    assert.equal(patchRes.status, 200);

    const steveList = await (await fetch(`${baseUrl}/api/list`, { headers: { Session: conn.id } })).json();
    assert.equal(steveList.files.length, 1);
    assert.equal(steveList.files[0].id, 'spoofAttempt');
  } finally {
    await cleanup();
  }
});

test('Owner deletion moves paste into data/deleted/ with audit log and never erases raw content', async () => {
  const { baseUrl, tmpDir, cleanup } = await startTestServer({
    AUTH_MODE: 'offline',
    ADMIN_TOKEN: 'audit-admin-secret',
  });

  try {
    const conn = await (await fetch(`${baseUrl}/api/connect?name=Alex`)).json();
    assert.equal((await fetch(`${baseUrl}/api/session`, { headers: { Session: conn.id } })).status, 200);

    // Owner uploads a paste
    const rawPayload = 'PRESERVED_FOR_AUDIT_LOGGING_CPM_DATA_12345';
    const up = await (
      await fetch(`${baseUrl}/api/upload`, {
        method: 'POST',
        headers: { Session: conn.id, 'File-Name': 'alex-avatar.cpmmodel' },
        body: rawPayload,
      })
    ).json();
    assert.ok(up.id);

    // Owner deletes the paste via CPM API
    const delRes = await fetch(`${baseUrl}/api/delete?file=${encodeURIComponent(up.id)}`, {
      method: 'GET',
      headers: { Session: conn.id },
    });
    assert.equal(delRes.status, 200);

    // Active raw endpoint returns 404 and user's list is empty
    assert.equal((await fetch(`${baseUrl}/raw/${up.id}`)).status, 404);
    const listAfter = await (await fetch(`${baseUrl}/api/list`, { headers: { Session: conn.id } })).json();
    assert.equal(listAfter.files.length, 0);

    // Verify raw file & sidecar metadata & audit.jsonl exist in data/deleted/
    const deletedDir = path.join(tmpDir, 'deleted');
    const entries = await fs.readdir(deletedDir);
    const datFiles = entries.filter((f) => f.endsWith('.dat'));
    const metaFiles = entries.filter((f) => f.endsWith('.meta.json'));
    assert.equal(datFiles.length, 1);
    assert.equal(metaFiles.length, 1);
    assert.ok(entries.includes('audit.jsonl'));

    const archivedBytes = await fs.readFile(path.join(deletedDir, datFiles[0]), 'utf8');
    assert.equal(archivedBytes, rawPayload);

    const auditLines = (await fs.readFile(path.join(deletedDir, 'audit.jsonl'), 'utf8')).trim().split('\n');
    assert.equal(auditLines.length, 1);
    const auditRecord = JSON.parse(auditLines[0]);
    assert.equal(auditRecord.id, up.id);
    assert.equal(auditRecord.ownerName, 'Alex');
    assert.equal(auditRecord.deletedByName, 'Alex');
    assert.equal(auditRecord.deleteReason, 'owner_delete');
    assert.equal(auditRecord.dataArchived, true);

    // Admin API can list & download the archived raw content
    const adminListRes = await fetch(`${baseUrl}/api/admin/deleted`, {
      headers: { 'X-Admin-Token': 'audit-admin-secret' },
    });
    assert.equal(adminListRes.status, 200);
    const { deleted } = await adminListRes.json();
    assert.equal(deleted.length, 1);
    assert.equal(deleted[0].id, up.id);

    const adminDownload = await fetch(
      `${baseUrl}/api/admin/deleted/${encodeURIComponent(deleted[0].archiveId)}`,
      { headers: { 'X-Admin-Token': 'audit-admin-secret' } }
    );
    assert.equal(adminDownload.status, 200);
    assert.equal(adminDownload.headers.get('x-cpm-source'), 'deleted-archive');
    assert.equal(await adminDownload.text(), rawPayload);

    // Health endpoint reflects deletedCount = 1
    const health = await (await fetch(`${baseUrl}/health`)).json();
    assert.equal(health.pasteCount, 0);
    assert.equal(health.deletedCount, 1);
  } finally {
    await cleanup();
  }
});

test('Large streaming uploads, human-readable byte limits, Range downloads, and temp-file cleanup', async () => {
  assert.equal(parseByteSize('16MB', 0), 16 * 1024 * 1024);
  assert.equal(parseByteSize('100M', 0), 100 * 1024 * 1024);
  assert.equal(parseByteSize('512KB', 0), 512 * 1024);
  assert.equal(parseByteSize('1GB', 0), 1024 * 1024 * 1024);
  assert.equal(parseByteSize('65536', 0), 65536);
  assert.equal(formatByteSize(16 * 1024 * 1024), '16 MB');

  const { baseUrl, tmpDir, cleanup } = await startTestServer({
    AUTH_MODE: 'offline',
    ADMIN_TOKEN: 'large-upload-admin',
    MAX_FILE_SIZE: '6MB',
    ADMIN_MAX_FILE_SIZE: '12MB',
  });

  try {
    // 1. Player uploads a 5 MB model (under MAX_FILE_SIZE=6MB)
    const conn = await (await fetch(`${baseUrl}/api/connect?name=BigModelUser`)).json();
    assert.equal((await fetch(`${baseUrl}/api/session`, { headers: { Session: conn.id } })).status, 200);

    const listInit = await (await fetch(`${baseUrl}/api/list`, { headers: { Session: conn.id } })).json();
    assert.equal(listInit.maxSize, 6 * 1024 * 1024);

    const fiveMb = Buffer.alloc(5 * 1024 * 1024, 0x42); // 5 MB of 'B'
    fiveMb.write('CPM_LARGE_HEADER_', 0, 'utf8');

    const upRes = await fetch(`${baseUrl}/api/upload`, {
      method: 'POST',
      headers: { Session: conn.id, 'File-Name': 'huge-avatar.cpmmodel' },
      body: fiveMb,
    });
    assert.equal(upRes.status, 200);
    const { id: bigId } = await upRes.json();

    // 2. Verify full streaming download matches byte-for-byte
    const fullRes = await fetch(`${baseUrl}/raw/${bigId}`);
    assert.equal(fullRes.status, 200);
    assert.equal(fullRes.headers.get('accept-ranges'), 'bytes');
    const downloaded = Buffer.from(await fullRes.arrayBuffer());
    assert.equal(downloaded.length, fiveMb.length);
    assert.ok(downloaded.equals(fiveMb));

    // 3. Verify HTTP Range request (206 Partial Content)
    const rangeRes = await fetch(`${baseUrl}/raw/${bigId}`, {
      headers: { Range: 'bytes=0-16' },
    });
    assert.equal(rangeRes.status, 206);
    assert.equal(rangeRes.headers.get('content-range'), `bytes 0-16/${fiveMb.length}`);
    assert.equal(await rangeRes.text(), 'CPM_LARGE_HEADER_');

    // 4. Player upload > MAX_FILE_SIZE (7 MB) is rejected with 413, while Admin upload succeeds (under 12 MB)
    const sevenMb = Buffer.alloc(7 * 1024 * 1024, 0x43);
    const playerTooBig = await fetch(`${baseUrl}/api/upload`, {
      method: 'POST',
      headers: { Session: conn.id, 'File-Name': 'too-big-for-player.txt' },
      body: sevenMb,
    });
    assert.equal(playerTooBig.status, 413);

    const adminLarge = await fetch(`${baseUrl}/api/admin/pastes?id=admin-7mb&name=boss.cpmmodel`, {
      method: 'POST',
      headers: { 'X-Admin-Token': 'large-upload-admin' },
      body: sevenMb,
    });
    assert.equal(adminLarge.status, 201);
    const adminMeta = await adminLarge.json();
    assert.equal(adminMeta.size, sevenMb.length);

    // 5. Ensure no leaked temp files remain in data/.tmp
    const leftoverTmp = await fs.readdir(path.join(tmpDir, '.tmp'));
    assert.equal(leftoverTmp.length, 0);
  } finally {
    await cleanup();
  }
});
