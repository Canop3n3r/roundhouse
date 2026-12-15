import { withSupabase } from 'npm:@supabase/server@1.10.0';
import { SUPABASE_PUBLISHABLE_KEY } from '../../../public/config.js';
import { buildPrompt } from '../../../public/shared/prompt.js';
import { normalizeSecret } from '../../../public/shared/webhook.js';
import { corsHeaders, fail, json, readJson } from '../_shared/http.ts';
import { assertWebhookUrl } from '../_shared/webhook.ts';

const PAGES_ORIGIN = Deno.env.get('PUBLIC_ORIGIN') || 'https://canop3n3r.github.io/roundhouse';
const CALLBACK_BASE = `${Deno.env.get('SUPABASE_URL') || 'https://xdhglaagtosbzlmdxpys.supabase.co'}/functions/v1/callback`;

const handler = withSupabase({ auth: 'publishable' }, async (req, ctx) => {
  if (req.method !== 'POST') return fail(405, 'POST only');
  try {
    const body = await readJson(req, 8000);
    const action = String(body.action || 'mint');
    const code = String(body.roomCode || '').toUpperCase();
    const session = String(body.sessionToken || '');
    if (!code || !session) return fail(401, 'Join the room first');

    const admin = ctx.supabaseAdmin;
    const playerResult = await admin.rpc('player_for_session', { p_session: session });
    if (playerResult.error) return fail(500, 'Something went wrong');
    const player = playerResult.data;
    if (!player || player.roomCode !== code) return fail(401, 'Join the room first');

    if (action === 'remove') {
      const removed = await admin.rpc('remove_bot', {
        p_session: session,
        p_code: code,
        p_bot: String(body.botId || ''),
      });
      if (removed.error) return fail(400, removed.error.message);
      return json(200, { ok: true });
    }

    if (action === 'connect') {
      let webhook: URL;
      try {
        webhook = await assertWebhookUrl(String(body.webhookUrl || ''));
      } catch (error) {
        return fail(400, error instanceof Error ? error.message : 'Webhook URL must be a valid URL');
      }
      let secret = '';
      try {
        secret = normalizeSecret(body.secret);
      } catch (error) {
        return fail(400, error instanceof Error ? error.message : 'Webhook secret is too long');
      }
      const connected = await admin.rpc('connect_bot', {
        p_session: session,
        p_code: code,
        p_bot: String(body.botId || ''),
        p_url: webhook.toString(),
        p_secret: secret,
      });
      if (connected.error) return fail(400, connected.error.message);
      return json(200, { ok: true, botId: body.botId });
    }

    if (action !== 'mint' && action !== 'prompt') return fail(400, 'Unknown action');

    let minted: { botId: string; token: string; status: string };
    if (action === 'prompt') {
      const tokenResult = await admin.rpc('bot_prompt_token', {
        p_session: session,
        p_code: code,
        p_bot: String(body.botId || ''),
      });
      if (tokenResult.error || !tokenResult.data) return fail(404, tokenResult.error?.message || 'No such bot');
      minted = { botId: String(body.botId), token: tokenResult.data, status: 'awaiting_webhook' };
    } else {
      const mint = await admin.rpc('mint_bot', { p_session: session, p_code: code });
      if (mint.error || !mint.data) return fail(400, mint.error?.message || 'Could not connect a bot');
      minted = mint.data;
    }

    return json(action === 'prompt' ? 200 : 201, {
      botId: minted.botId,
      token: minted.token,
      status: minted.status,
      prompt: buildPrompt({
        origin: PAGES_ORIGIN,
        token: minted.token,
        callbackUrl: CALLBACK_BASE,
        apiKey: SUPABASE_PUBLISHABLE_KEY,
      }),
    });
  } catch (error) {
    const status = (error as { status?: number }).status || 500;
    const message = status === 500 ? 'Something went wrong' : (error instanceof Error ? error.message : 'Something went wrong');
    if (status === 500) console.error(error);
    return fail(status, message);
  }
});

export default {
  fetch(req: Request): Promise<Response> | Response {
    if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
    return handler(req);
  },
};
