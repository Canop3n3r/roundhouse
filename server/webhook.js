import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';

const BLOCK = new BlockList();
BLOCK.addSubnet('0.0.0.0', 8);
BLOCK.addSubnet('10.0.0.0', 8);
BLOCK.addSubnet('127.0.0.0', 8);
BLOCK.addSubnet('169.254.0.0', 16);
BLOCK.addSubnet('172.16.0.0', 12);
BLOCK.addSubnet('192.168.0.0', 16);
BLOCK.addAddress('::1', 'ipv6');
BLOCK.addSubnet('fc00::', 7, 'ipv6');
BLOCK.addSubnet('fe80::', 10, 'ipv6');

export function isPrivateAddress(address) {
  const family = isIP(address);
  if (!family) return true;
  return BLOCK.check(address, family === 6 ? 'ipv6' : 'ipv4');
}

function fail(message) {
  const error = new Error(message);
  error.status = 400;
  return error;
}

/**
 * https webhooks must resolve to a public address.
 * http is only allowed for the local simulator on 127.0.0.1 or localhost.
 */
export async function assertWebhookUrl(raw) {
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
  if (host === 'localhost' || host.endsWith('.local') || host === 'metadata.google.internal') {
    throw fail('Webhook host is not public');
  }
  if (isIP(host) && isPrivateAddress(host)) throw fail('Webhook host is not public');
  const lookedUp = await lookup(host, { verbatim: true });
  if (isPrivateAddress(lookedUp.address)) throw fail('Webhook host is not public');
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
