/**
 * Native Web Crypto VAPID + RFC 8291 (aes128gcm) Web Push sender for Cloudflare Workers & Miniflare.
 * Zero external npm packages required. Auto-generates and persists VAPID ECDSA P-256 keys in D1 if not in env.
 */

const enc = new TextEncoder();

function b64UrlEncode(bytes) {
  const bin = Array.from(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes), (b) =>
    String.fromCharCode(b)
  ).join('');
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function b64UrlDecode(str) {
  const clean = String(str || '').replace(/-/g, '+').replace(/_/g, '/');
  const pad = clean.length % 4 === 0 ? '' : '='.repeat(4 - (clean.length % 4));
  const bin = atob(clean + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function concatBytes(...arrays) {
  const total = arrays.reduce((acc, a) => acc + a.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const a of arrays) {
    out.set(a, offset);
    offset += a.length;
  }
  return out;
}

async function hkdfExtractAndExpand(salt, ikm, info, length) {
  const saltKey = await crypto.subtle.importKey(
    'raw',
    salt.length ? salt : new Uint8Array(32),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const prkBuf = await crypto.subtle.sign('HMAC', saltKey, ikm);
  const prkKey = await crypto.subtle.importKey('raw', prkBuf, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const tBuf = await crypto.subtle.sign('HMAC', prkKey, concatBytes(info, new Uint8Array([1])));
  return new Uint8Array(tBuf).slice(0, length);
}

export async function getOrCreateVapidKeys(db) {
  const existing = await db.prepare("SELECT v FROM system_kv WHERE k = 'vapid_keys'").first().catch(() => null);
  if (existing?.v) {
    try {
      const parsed = JSON.parse(existing.v);
      if (parsed.publicKey && parsed.privateJwk) return parsed;
    } catch {}
  }
  const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const rawPub = new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey));
  const privateJwk = await crypto.subtle.exportKey('jwk', kp.privateKey);
  const bundle = { publicKey: b64UrlEncode(rawPub), privateJwk };
  const now = new Date().toISOString();
  await db
    .prepare("INSERT OR REPLACE INTO system_kv (k, v, updated_at) VALUES ('vapid_keys', ?, ?)")
    .bind(JSON.stringify(bundle), now)
    .run()
    .catch(() => {});
  return bundle;
}

async function buildVapidJwt(endpoint, vapid, subject = 'mailto:ops@swiftadsolutions.com') {
  const u = new URL(endpoint);
  const aud = `${u.protocol}//${u.host}`;
  const exp = Math.floor(Date.now() / 1000) + 12 * 3600;
  const header = b64UrlEncode(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const payload = b64UrlEncode(enc.encode(JSON.stringify({ aud, exp, sub: subject })));
  const unsigned = `${header}.${payload}`;
  const key = await crypto.subtle.importKey(
    'jwk',
    vapid.privateJwk,
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign']
  );
  const sig = new Uint8Array(
    await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, enc.encode(unsigned))
  );
  return `${unsigned}.${b64UrlEncode(sig)}`;
}

async function encryptWebPushPayload(plaintextJson, p256dhB64, authB64) {
  const uaPublicRaw = b64UrlDecode(p256dhB64);
  const authSecret = b64UrlDecode(authB64);
  const uaPublicKey = await crypto.subtle.importKey(
    'raw',
    uaPublicRaw,
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    []
  );
  const asKeyPair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const asPublicRaw = new Uint8Array(await crypto.subtle.exportKey('raw', asKeyPair.publicKey));
  const sharedSecret = new Uint8Array(
    await crypto.subtle.deriveBits({ name: 'ECDH', public: uaPublicKey }, asKeyPair.privateKey, 256)
  );

  const keyInfo = concatBytes(enc.encode('WebPush: info\0'), uaPublicRaw, asPublicRaw);
  const ikm = await hkdfExtractAndExpand(authSecret, sharedSecret, keyInfo, 32);

  const salt = new Uint8Array(16);
  crypto.getRandomValues(salt);

  const cek = await hkdfExtractAndExpand(salt, ikm, enc.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdfExtractAndExpand(salt, ikm, enc.encode('Content-Encoding: nonce\0'), 12);

  const aesKey = await crypto.subtle.importKey('raw', cek, { name: 'AES-GCM' }, false, ['encrypt']);
  const paddedPlain = concatBytes(enc.encode(plaintextJson), new Uint8Array([2]));
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, aesKey, paddedPlain)
  );

  const rs = new Uint8Array(4);
  new DataView(rs.buffer).setUint32(0, 4096, false);
  const header = concatBytes(salt, rs, new Uint8Array([asPublicRaw.length]), asPublicRaw);
  return concatBytes(header, ciphertext);
}

export async function dispatchPushToMember(db, env, memberId, payloadObj) {
  if (!db || env?.DISABLE_OUTBOUND_PUSH === '1') return { sent: 0 };
  const { results: subs } = await db
    .prepare('SELECT id, endpoint, p256dh, auth FROM push_subscriptions WHERE member_id = ?')
    .bind(memberId)
    .all()
    .catch(() => ({ results: [] }));
  if (!subs?.length) return { sent: 0 };

  const vapid = await getOrCreateVapidKeys(db);
  const jsonText = JSON.stringify(payloadObj);
  let sent = 0;

  for (const sub of subs) {
    try {
      const body = await encryptWebPushPayload(jsonText, sub.p256dh, sub.auth);
      const jwt = await buildVapidJwt(sub.endpoint, vapid);
      const res = await fetch(sub.endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/octet-stream',
          'Content-Encoding': 'aes128gcm',
          TTL: '86400',
          Urgency: payloadObj.priority === 'urgent' ? 'high' : 'normal',
          Authorization: `vapid t=${jwt}, k=${vapid.publicKey}`,
        },
        body,
        signal: AbortSignal.timeout(7000),
      });
      if (res.status === 404 || res.status === 410) {
        await db.prepare('DELETE FROM push_subscriptions WHERE id = ?').bind(sub.id).run().catch(() => {});
      } else if (res.ok) {
        sent++;
      }
    } catch {
      // Offline / local sandbox without outbound internet — SW local realtime notification still covers desktop/mobile tab
    }
  }
  return { sent };
}
