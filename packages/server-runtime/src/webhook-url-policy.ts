import { isIP } from 'node:net';

export type WebhookUrlVerdict =
  | { ok: true; internal: boolean }
  | {
      ok: false;
      code:
        | 'INVALID_WEBHOOK_URL'
        | 'WEBHOOK_HTTPS_REQUIRED'
        | 'WEBHOOK_PRIVATE_HOST'
        | 'WEBHOOK_PRIVATE_IP'
        | 'WEBHOOK_FORBIDDEN_ADDRESS';
    };

function normalizeHost(host: string): string {
  let h = host.trim().toLowerCase();
  if (h.startsWith('[') && h.endsWith(']')) h = h.slice(1, -1);
  while (h.endsWith('.')) h = h.slice(0, -1);
  return h;
}

export function parseAllowedInternalHosts(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(',')
    .map(normalizeHost)
    .filter((h) => h.length > 0);
}

/** Retourne l'IPv4 équivalente d'une adresse IPv4-mappée IPv6, sinon l'adresse telle quelle. */
function unmapIPv4(ip: string): string {
  const lower = ip.toLowerCase();
  const dotted = /^(?:0{0,4}:){0,5}:?ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(lower);
  if (dotted) return dotted[1];
  const hex = /^(?:0{0,4}:){0,5}:?ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(lower);
  if (hex) {
    const hi = parseInt(hex[1], 16);
    const lo = parseInt(hex[2], 16);
    return `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
  }
  return ip;
}

function isUnspecifiedV6(ip: string): boolean {
  return ip.includes(':') && /^[0:]+$/.test(ip);
}

export function isPrivateIp(ipInput: string): boolean {
  const ip = unmapIPv4(ipInput);
  if (isUnspecifiedV6(ip)) return true;
  if (ip === '127.0.0.1' || ip === '::1' || ip === '0.0.0.0') return true;
  if (ip === '169.254.169.254') return true;
  const parts = ip.split('.').map(Number);
  if (parts.length === 4 && parts.every((n) => !Number.isNaN(n))) {
    const [a, b] = parts;
    if (a === 0) return true;
    if (a === 10) return true;
    if (a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
  }
  const lower = ip.toLowerCase();
  return lower.startsWith('fc') || lower.startsWith('fd') || lower.startsWith('fe80');
}

/** Adresses jamais autorisées, même pour un hôte interne autorisé. */
function isForbiddenAddress(ipInput: string): boolean {
  const ip = unmapIPv4(ipInput);
  if (ip === '::1' || isUnspecifiedV6(ip)) return true;
  const parts = ip.split('.').map(Number);
  if (parts.length === 4 && parts.every((n) => !Number.isNaN(n))) {
    const [a, b] = parts;
    if (a === 0 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    return false;
  }
  return /^fe[89ab]/i.test(ip);
}

export function checkWebhookUrl(url: string, allowed: string[]): WebhookUrlVerdict {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { ok: false, code: 'INVALID_WEBHOOK_URL' };
  }
  const host = normalizeHost(parsed.hostname);
  if (allowed.includes(host)) {
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { ok: false, code: 'WEBHOOK_HTTPS_REQUIRED' };
    }
    return { ok: true, internal: true };
  }
  if (parsed.protocol !== 'https:') {
    return { ok: false, code: 'WEBHOOK_HTTPS_REQUIRED' };
  }
  if (
    host === 'localhost' ||
    host.endsWith('.local') ||
    host === 'metadata.google.internal'
  ) {
    return { ok: false, code: 'WEBHOOK_PRIVATE_HOST' };
  }
  if (isIP(host) && isPrivateIp(host)) {
    return { ok: false, code: 'WEBHOOK_PRIVATE_IP' };
  }
  return { ok: true, internal: false };
}

export function checkResolvedAddress(
  host: string,
  address: string,
  allowed: string[],
): WebhookUrlVerdict {
  if (isForbiddenAddress(address)) {
    return { ok: false, code: 'WEBHOOK_FORBIDDEN_ADDRESS' };
  }
  if (isPrivateIp(address)) {
    if (allowed.includes(normalizeHost(host))) return { ok: true, internal: true };
    return { ok: false, code: 'WEBHOOK_PRIVATE_IP' };
  }
  return { ok: true, internal: allowed.includes(normalizeHost(host)) };
}
