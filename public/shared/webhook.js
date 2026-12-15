const BLOCKED_HOSTS = new Set(['localhost', 'metadata.google.internal']);

function fail(message) {
  const error = new Error(message);
  error.status = 400;
  return error;
}

export function isIP(address) {
  if (typeof address !== 'string') return 0;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(address)) {
    const parts = address.split('.').map((part) => Number(part));
    if (parts.some((part) => part > 255)) return 0;
    return 4;
  }
  if (address.includes(':') && /^[0-9a-f:]+$/i.test(address)) return 6;
  return 0;
}

function ipv4ToInt(address) {
  return address.split('.').reduce((acc, part) => ((acc << 8) + Number(part)) >>> 0, 0);
}

function inCidr(address, base, bits) {
  const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
  return (ipv4ToInt(address) & mask) === (ipv4ToInt(base) & mask);
}

export function isPrivateAddress(address) {
  const family = isIP(address);
  if (!family) return true;
  if (family === 4) {
    return inCidr(address, '0.0.0.0', 8)
      || inCidr(address, '10.0.0.0', 8)
      || inCidr(address, '127.0.0.0', 8)
      || inCidr(address, '169.254.0.0', 16)
      || inCidr(address, '172.16.0.0', 12)
      || inCidr(address, '192.168.0.0', 16)
      || inCidr(address, '100.64.0.0', 10);
  }
  const lower = address.toLowerCase();
  if (lower === '::1' || lower === '::') return true;
  if (lower.startsWith('fc') || lower.startsWith('fd')) return true;
  if (/^fe[89ab]/i.test(lower)) return true;
  const mapped = lower.match(/::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return isPrivateAddress(mapped[1]);
  return false;
}

/**
 * Syntax and privacy checks that do not need DNS.
 * https hosts that are public names are returned for a later DNS check.
 * http is only allowed for the local simulator on 127.0.0.1 or localhost.
 */
export function parseWebhookUrl(raw) {
  let url;
  try {
    url = new URL(String(raw || '').trim());
  } catch {
    throw fail('Webhook URL must be a valid URL');
  }
  if (url.username || url.password) throw fail('Webhook URL cannot include credentials');
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (url.protocol === 'http:') {
    if (host !== '127.0.0.1' && host !== 'localhost') {
      throw fail('Only https webhooks are allowed, except http://127.0.0.1 for the local simulator');
    }
    return url;
  }
  if (url.protocol !== 'https:') throw fail('Webhook URL must be https');
  if (BLOCKED_HOSTS.has(host) || host.endsWith('.local') || host.endsWith('.localhost')) {
    throw fail('Webhook host is not public');
  }
  if (isIP(host) && isPrivateAddress(host)) throw fail('Webhook host is not public');
  return url;
}

export function normalizeSecret(raw) {
  let secret = String(raw ?? '').trim();
  if (!secret) return '';
  const bearer = secret.match(/^authorization:\s*bearer\s+(.+)$/i) || secret.match(/^bearer\s+(.+)$/i);
  if (bearer) secret = bearer[1].trim();
  if (secret.length > 500) throw fail('Webhook secret is too long');
  return secret;
}
