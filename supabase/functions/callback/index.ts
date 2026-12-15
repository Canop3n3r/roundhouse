import { withSupabase } from 'npm:@supabase/server@1.10.0';
import { LIMITS } from '../../../public/shared/limits.js';
import { assessSubmission, submissionGate } from '../../../public/shared/submit.js';
import { bearer, corsHeaders, fail, json, readJson } from '../_shared/http.ts';

const handler = withSupabase({ auth: 'none' }, async (req, ctx) => {
  if (req.method !== 'POST') return fail(405, 'POST only');
  const url = new URL(req.url);
  const jobId = url.searchParams.get('jobId') || '';
  const token = bearer(req);
  if (!token) return json(401, { error: 'Missing bot token' });

  const admin = ctx.supabaseAdmin;
  const context = await admin.rpc('callback_context', { p_token: token, p_job: jobId });
  if (context.error || !context.data) return fail(500, 'Something went wrong');
  if (context.data.http && context.data.http !== 200) return json(context.data.http, context.data.body);

  const gate = submissionGate({
    linkStatus: context.data.linkStatus,
    now: Date.now(),
    timeoutAt: Number(context.data.timeoutAt),
  });
  if (!gate.ok) {
    if (gate.mark === 'timed_out' && context.data.botId) {
      await admin.rpc('mark_job_bot', {
        p_job: jobId,
        p_bot: context.data.botId,
        p_status: 'timed_out',
        p_error: 'timed out',
      });
    }
    return json(gate.status, { error: gate.error });
  }

  const contentType = req.headers.get('content-type') || '';
  if (!contentType.includes('application/json')) return json(415, { error: 'Content-Type must be application/json' });

  let body: Record<string, unknown>;
  try {
    body = await readJson(req, LIMITS.html + 64_000);
  } catch (error) {
    const status = (error as { status?: number }).status || 400;
    return json(status, { error: status === 413 ? 'html is too large' : 'Invalid JSON' });
  }

  const assessed = assessSubmission(body);
  if ('status' in assessed && assessed.status) return json(assessed.status, { error: assessed.error });

  const saved = await admin.rpc('accept_submission', {
    p_token: token,
    p_job: jobId,
    p_title: assessed.ok ? assessed.title : null,
    p_html: assessed.ok ? assessed.html : null,
    p_error: assessed.fail ? assessed.message : null,
  });
  if (saved.error || !saved.data) return fail(500, 'Something went wrong');
  return json(saved.data.http, saved.data.body);
});

export default {
  fetch(req: Request): Promise<Response> | Response {
    if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
    return handler(req);
  },
};
