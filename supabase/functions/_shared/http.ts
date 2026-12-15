export const corsHeaders: Record<string, string> = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'authorization, x-client-info, apikey, content-type',
  'access-control-allow-methods': 'POST, OPTIONS',
  'access-control-max-age': '86400',
};

export function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      ...corsHeaders,
    },
  });
}

export function bearer(req: Request): string {
  const header = req.headers.get('authorization') || '';
  return header.toLowerCase().startsWith('bearer ') ? header.slice(7).trim() : '';
}

export async function readJson(req: Request, limit: number): Promise<Record<string, unknown>> {
  const announced = Number(req.headers.get('content-length') || '0');
  if (Number.isFinite(announced) && announced > limit) {
    const error = new Error('payload is too large') as Error & { status?: number };
    error.status = 413;
    throw error;
  }
  const text = await req.text();
  if (new TextEncoder().encode(text).length > limit) {
    const error = new Error('payload is too large') as Error & { status?: number };
    error.status = 413;
    throw error;
  }
  if (!text) return {};
  try {
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return parsed as Record<string, unknown>;
  } catch {
    const error = new Error('Invalid JSON') as Error & { status?: number };
    error.status = 400;
    throw error;
  }
}

export function fail(status: number, message: string): Response {
  return json(status, { error: message });
}
