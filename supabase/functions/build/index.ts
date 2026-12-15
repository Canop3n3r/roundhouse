import { withSupabase } from 'npm:@supabase/server@1.10.0';
import { corsHeaders, fail, json, readJson } from '../_shared/http.ts';
import { assertWebhookUrl } from '../_shared/webhook.ts';

const PAGES_ORIGIN = Deno.env.get('PUBLIC_ORIGIN') || 'https://canop3n3r.github.io/roundhouse';
const CALLBACK_BASE = `${Deno.env.get('SUPABASE_URL') || 'https://xdhglaagtosbzlmdxpys.supabase.co'}/functions/v1/callback`;

type BotRow = {
  id: string;
  bot_secrets: { token: string; webhook_url: string | null; webhook_secret: string | null } | { token: string; webhook_url: string | null; webhook_secret: string | null }[] | null;
};

const handler = withSupabase({ auth: 'publishable' }, async (req, ctx) => {
  if (req.method !== 'POST') return fail(405, 'POST only');
  try {
    const body = await readJson(req, 8000);
    const code = String(body.roomCode || '').toUpperCase();
    const session = String(body.sessionToken || '');
    const admin = ctx.supabaseAdmin;

    const playerResult = await admin.rpc('player_for_session', { p_session: session });
    if (playerResult.error) return fail(500, 'Something went wrong');
    const player = playerResult.data;
    if (!player || player.roomCode !== code) return fail(401, 'Join the room first');

    const roomResult = await admin.from('rooms').select('idea').eq('code', code).maybeSingle();
    if (roomResult.error || !roomResult.data) return fail(404, 'No room with that code');
    let idea = String(roomResult.data.idea || '').trim();
    if (!idea) {
      const chat = await admin.from('messages')
        .select('nickname, body')
        .eq('room_code', code)
        .order('id', { ascending: false })
        .limit(8);
      const lines = (chat.data || []).slice().reverse();
      idea = lines.map((line: { nickname: string; body: string }) => `${line.nickname}: ${line.body}`).join('\n').trim();
    }
    idea = idea.slice(0, 1000);
    if (!idea) return fail(400, 'Add an idea or chat about what to play first');

    const botsResult = await admin.from('bots')
      .select('id, bot_secrets(token, webhook_url, webhook_secret)')
      .eq('room_code', code)
      .eq('has_webhook', true);
    if (botsResult.error) return fail(500, 'Something went wrong');
    const bots = ((botsResult.data || []) as BotRow[]).map((row) => {
      const secret = Array.isArray(row.bot_secrets) ? row.bot_secrets[0] : row.bot_secrets;
      return {
        id: row.id,
        token: secret?.token || '',
        webhookUrl: secret?.webhook_url || '',
        webhookSecret: secret?.webhook_secret || '',
      };
    }).filter((bot) => bot.webhookUrl && bot.token);
    if (!bots.length) return fail(400, 'Connect a builder bot first, or play a built-in game');

    const playersResult = await admin.from('players')
      .select('id, nickname, color')
      .eq('room_code', code)
      .order('joined_at');
    const players = playersResult.data || [];

    const opened = await admin.rpc('open_job', {
      p_room: code,
      p_idea: idea,
      p_background: !!body.background,
      p_bot_ids: bots.map((bot) => bot.id),
    });
    if (opened.error || !opened.data?.jobId) return fail(400, opened.error?.message || 'Could not start the build');
    const jobId = opened.data.jobId as string;
    const timeoutAt = Number(opened.data.timeoutAt);

    await Promise.all(bots.map((bot) => dispatchOne(admin, {
      bot,
      jobId,
      code,
      idea,
      timeoutAt,
      players,
    })));

    return json(202, { jobId, idea });
  } catch (error) {
    const status = (error as { status?: number }).status || 500;
    const message = status === 500 ? 'Something went wrong' : (error instanceof Error ? error.message : 'Something went wrong');
    if (status === 500) console.error(error);
    return fail(status, message);
  }
});

async function dispatchOne(admin: { rpc: (name: string, args: Record<string, unknown>) => Promise<{ error: { message: string } | null }> }, job: {
  bot: { id: string; token: string; webhookUrl: string; webhookSecret: string };
  jobId: string;
  code: string;
  idea: string;
  timeoutAt: number;
  players: { id: string; nickname: string; color: string }[];
}) {
  const { bot, jobId, code, idea, timeoutAt, players } = job;
  try {
    await assertWebhookUrl(bot.webhookUrl);
  } catch (error) {
    await admin.rpc('mark_job_bot', {
      p_job: jobId,
      p_bot: bot.id,
      p_status: 'failed',
      p_error: error instanceof Error ? error.message : 'Webhook URL must be a valid URL',
    });
    return;
  }
  const payload = {
    jobId,
    roomCode: code,
    idea,
    kitUrl: `${PAGES_ORIGIN}/kit.md`,
    callbackUrl: `${CALLBACK_BASE}?jobId=${encodeURIComponent(jobId)}`,
    token: bot.token,
    timeoutSeconds: Math.max(1, Math.round((timeoutAt - Date.now()) / 1000)),
    players: players.map((player) => ({ id: player.id, nickname: player.nickname, color: player.color })),
  };
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (bot.webhookSecret) headers.authorization = `Bearer ${bot.webhookSecret}`;
  let response: Response;
  try {
    response = await fetch(bot.webhookUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      redirect: 'manual',
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    await admin.rpc('mark_job_bot', {
      p_job: jobId,
      p_bot: bot.id,
      p_status: 'failed',
      p_error: 'webhook unreachable',
    });
    return;
  }
  if (response.status >= 300 && response.status < 400) {
    await admin.rpc('mark_job_bot', { p_job: jobId, p_bot: bot.id, p_status: 'failed', p_error: 'webhook redirected' });
  } else if (response.status < 200 || response.status >= 300) {
    await admin.rpc('mark_job_bot', {
      p_job: jobId,
      p_bot: bot.id,
      p_status: 'failed',
      p_error: `webhook returned ${response.status}`,
    });
  } else {
    await admin.rpc('mark_job_bot', { p_job: jobId, p_bot: bot.id, p_status: 'building', p_error: null });
  }
}

export default {
  fetch(req: Request): Promise<Response> | Response {
    if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
    return handler(req);
  },
};
