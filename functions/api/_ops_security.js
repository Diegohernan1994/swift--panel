/**
 * Security primitives for Swift Command Desk (Cloudflare Pages Functions / Workers).
 * Note: Cloudflare Workers SubtleCrypto PBKDF2 supports up to 100,000 iterations per call.
 */

export const PBKDF2_ITERATIONS = 100_000;
export const MIN_PASSWORD_LENGTH = 10;
export const SESSION_COOKIE_NAME = 'swift_ops_session';

const encoder = new TextEncoder();

export function randomHex(bytes = 20) {
  const arr = new Uint8Array(bytes);
  crypto.getRandomValues(arr);
  return Array.from(arr, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function generateId(prefix = 'id', bytes = 10) {
  return `${prefix}_${randomHex(bytes)}`;
}

export function timingSafeEqual(a, b) {
  const strA = String(a || '');
  const strB = String(b || '');
  if (strA.length !== strB.length) return false;
  let diff = 0;
  for (let i = 0; i < strA.length; i++) {
    diff |= strA.charCodeAt(i) ^ strB.charCodeAt(i);
  }
  return diff === 0;
}

export async function hashPassword(password, minLength = MIN_PASSWORD_LENGTH) {
  const reqLen = Math.max(8, Math.trunc(Number(minLength) || MIN_PASSWORD_LENGTH));
  if (typeof password !== 'string' || password.length < reqLen) {
    throw new Error(`Password must be at least ${reqLen} characters.`);
  }
  const salt = new Uint8Array(16);
  crypto.getRandomValues(salt);
  const keyMaterial = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt, iterations: PBKDF2_ITERATIONS, hash: 'SHA-256' },
    keyMaterial,
    256
  );
  const saltHex = Array.from(salt, (b) => b.toString(16).padStart(2, '0')).join('');
  const dkHex = Array.from(new Uint8Array(bits), (b) => b.toString(16).padStart(2, '0')).join('');
  return `pbkdf2_sha256$${PBKDF2_ITERATIONS}$${saltHex}$${dkHex}`;
}

export async function verifyPassword(password, storedHash) {
  try {
    const parts = String(storedHash || '').split('$');
    if (parts.length !== 4 || parts[0] !== 'pbkdf2_sha256') return false;
    const iterations = Number(parts[1]);
    if (!Number.isFinite(iterations) || iterations < 50_000 || iterations > 100_000) return false;
    const saltPairs = parts[2].match(/.{1,2}/g);
    if (!saltPairs) return false;
    const salt = new Uint8Array(saltPairs.map((h) => parseInt(h, 16)));
    const keyMaterial = await crypto.subtle.importKey(
      'raw',
      encoder.encode(String(password || '')),
      'PBKDF2',
      false,
      ['deriveBits']
    );
    const bits = await crypto.subtle.deriveBits(
      { name: 'PBKDF2', salt, iterations, hash: 'SHA-256' },
      keyMaterial,
      256
    );
    const actualHex = Array.from(new Uint8Array(bits), (b) => b.toString(16).padStart(2, '0')).join('');
    return timingSafeEqual(actualHex, parts[3]);
  } catch {
    return false;
  }
}

export function sanitizeText(value, maxLen = 4000) {
  return String(value ?? '')
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '')
    .trim()
    .slice(0, maxLen);
}

export function sanitizeEnum(value, allowed, fallback) {
  const v = String(value || '').trim().toLowerCase();
  return allowed.includes(v) ? v : fallback;
}

export function parseCookie(request, name) {
  const header = request.headers.get('cookie') || '';
  for (const part of header.split(';')) {
    const [k, ...rest] = part.trim().split('=');
    if (k === name) return rest.join('=');
  }
  return '';
}

export function makeSessionCookie(request, token, maxAge = 86400 * 7) {
  const isHttps = request.url.startsWith('https://');
  const parts = [
    `${SESSION_COOKIE_NAME}=${token}`,
    'HttpOnly',
    'SameSite=Lax',
    'Path=/',
    `Max-Age=${maxAge}`,
  ];
  if (isHttps) parts.push('Secure');
  return parts.join('; ');
}

export function buildSecurityHeaders(request, extra = {}) {
  const isHttps = request.url.startsWith('https://');
  const headers = {
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Permissions-Policy': 'camera=(), microphone=(self), geolocation=()',
    'Cache-Control': 'no-store',
    ...extra,
  };
  if (isHttps) {
    headers['Strict-Transport-Security'] = 'max-age=31536000; includeSubDomains';
  }
  return headers;
}

export function jsonResponse(request, status, payload, extraHeaders = {}) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...buildSecurityHeaders(request, extraHeaders),
    },
  });
}

export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function formatDualTime(isoString) {
  if (!isoString) return { pt: '—', ar: '—', utc: '—' };
  const d = new Date(isoString);
  if (Number.isNaN(d.getTime())) return { pt: String(isoString), ar: String(isoString), utc: String(isoString) };
  let pt = d.toISOString();
  let ar = d.toISOString();
  try {
    pt = d.toLocaleString('en-US', {
      timeZone: 'America/Los_Angeles',
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
      timeZoneName: 'short',
    });
  } catch {}
  try {
    ar = d.toLocaleString('es-AR', {
      timeZone: 'America/Argentina/Buenos_Aires',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }) + ' ART';
  } catch {}
  return { pt, ar, utc: d.toISOString().replace('T', ' ').slice(0, 16) + ' UTC' };
}
