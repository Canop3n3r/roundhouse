import { isPrivateAddress, parseWebhookUrl } from '../../../public/shared/webhook.js';

function fail(message: string): Error {
  const error = new Error(message) as Error & { status?: number };
  error.status = 400;
  return error;
}

export async function assertWebhookUrl(raw: string): Promise<URL> {
  const url = parseWebhookUrl(raw);
  if (url.protocol === 'http:') return url;
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (isIPAddress(host)) return url;
  const addresses = await resolveHost(host);
  if (!addresses.length) throw fail('Webhook host is not public');
  if (addresses.some((address) => isPrivateAddress(address))) throw fail('Webhook host is not public');
  return url;
}

function isIPAddress(host: string): boolean {
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(':');
}

async function resolveHost(host: string): Promise<string[]> {
  const found: string[] = [];
  for (const kind of ['A', 'AAAA'] as const) {
    try {
      const records = await Deno.resolveDns(host, kind);
      found.push(...records);
    } catch {
      // No records of this type.
    }
  }
  return found;
}
