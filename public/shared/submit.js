import { cleanError, cleanTitle, htmlProblem } from './html.js';

/**
 * Whether a bot may still submit for this job.
 * A second delivery, a closed job, or a past deadline is 409.
 * `mark` tells the caller to persist timed_out before responding.
 */
export function submissionGate({ linkStatus, now, timeoutAt }) {
  if (!linkStatus) return { status: 403, error: 'This bot is not on the job' };
  if (linkStatus === 'delivered') {
    return { status: 409, error: 'A game was already delivered for this bot' };
  }
  if (linkStatus === 'failed' || linkStatus === 'timed_out') {
    return { status: 409, error: 'This job is closed' };
  }
  if (now > timeoutAt) return { status: 409, error: 'Job timed out', mark: 'timed_out' };
  return { ok: true };
}

/**
 * Body rules for a callback that already passed the token and job checks.
 * A reported error is stored as a failure. Bad HTML does not change job status.
 */
export function assessSubmission(body) {
  if (body && body.error && !body.html) {
    return { fail: true, message: cleanError(body.error) };
  }
  const problem = htmlProblem(body?.html);
  if (problem) {
    return { status: problem === 'html is too large' ? 413 : 400, error: problem };
  }
  return { ok: true, title: cleanTitle(body?.title), html: body.html };
}
