import crypto from 'node:crypto';

/**
 * Converts a raw SHA-1 digest Buffer to Minecraft's signed BigInteger base-16 representation.
 * Equivalent to Java's `new BigInteger(digestBytes).toString(16)`.
 */
export function mcHexDigest(digestBuffer) {
  const bytes = Buffer.from(digestBuffer);
  const isNegative = (bytes[0] & 0x80) !== 0;

  if (isNegative) {
    // Two's complement negation
    let carry = true;
    for (let i = bytes.length - 1; i >= 0; i--) {
      bytes[i] = ~bytes[i] & 0xff;
      if (carry) {
        if (bytes[i] === 0xff) {
          bytes[i] = 0x00;
        } else {
          bytes[i] += 1;
          carry = false;
        }
      }
    }
  }

  const hex = bytes.toString('hex').replace(/^0+/, '') || '0';
  return isNegative ? `-${hex}` : hex;
}

/**
 * Computes the exact serverId hash used by Customizable Player Models (PasteClient.java):
 * SHA-1("tom5454-paste" + sessionId + decodedKeyBytes) formatted via mcHexDigest.
 */
export function computeCpmServerId(sessionId, keyBase64) {
  const hash = crypto.createHash('sha1');
  hash.update('tom5454-paste', 'utf8');
  hash.update(sessionId, 'utf8');
  hash.update(Buffer.from(keyBase64, 'base64'));
  return mcHexDigest(hash.digest());
}

/**
 * Verifies a Minecraft player's session against Mojang's session server (or a custom authlib server).
 * Returns `{ id, name }` (UUID without dashes + canonical username) on success, or `null` if not verified.
 */
export async function verifyMojangSession({
  username,
  serverId,
  sessionServerUrl = 'https://sessionserver.mojang.com',
  fetchImpl = fetch,
  timeoutMs = 10_000,
}) {
  const base = sessionServerUrl.replace(/\/+$/, '');
  const url = `${base}/session/minecraft/hasJoined?username=${encodeURIComponent(username)}&serverId=${encodeURIComponent(serverId)}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetchImpl(url, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'User-Agent': 'CPM-Raw-Server/1.0',
      },
      signal: controller.signal,
    });

    if (res.status === 204 || res.status === 401 || res.status === 403) {
      return null;
    }

    if (!res.ok) {
      throw new Error(`Mojang session server responded with HTTP ${res.status}`);
    }

    const data = await res.json();
    if (!data || !data.id || !data.name) {
      return null;
    }

    return {
      uuid: String(data.id),
      username: String(data.name),
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Generates a deterministic offline UUID (v3-style) for offline/LAN mode accounts.
 */
export function offlineUuidForName(username) {
  const hash = crypto.createHash('md5').update(`OfflinePlayer:${username}`, 'utf8').digest();
  hash[6] = (hash[6] & 0x0f) | 0x30;
  hash[8] = (hash[8] & 0x3f) | 0x80;
  return hash.toString('hex');
}
