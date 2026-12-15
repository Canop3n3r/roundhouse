import assert from 'node:assert/strict';
import test from 'node:test';
import { LIMITS } from '../public/shared/limits.js';
import { assessSubmission, submissionGate } from '../public/shared/submit.js';

const html = '<!doctype html><html><body><h1>Noodles</h1><button id="go">Go</button></body></html>';

test('a callback body is accepted, rejected, or recorded as a bot failure', () => {
  const ok = assessSubmission({ title: 'Noodle tap', html });
  assert.equal(ok.ok, true);
  assert.equal(ok.title, 'Noodle tap');
  assert.equal(assessSubmission({ html }).title, 'Untitled game');
  assert.equal(assessSubmission({ error: 'could not write it' }).fail, true);
  assert.equal(assessSubmission({ html: 'just words' }).status, 400);
  assert.equal(assessSubmission({ title: 'Huge', html: `<!doctype html><p>${'a'.repeat(LIMITS.html)}</p>` }).status, 413);
});

test('a second delivery, a closed job, or a missed deadline is 409', () => {
  assert.equal(submissionGate({ linkStatus: null, now: 0, timeoutAt: 10 }).status, 403);
  assert.equal(submissionGate({ linkStatus: 'delivered', now: 0, timeoutAt: 10 }).status, 409);
  assert.equal(submissionGate({ linkStatus: 'failed', now: 0, timeoutAt: 10 }).status, 409);
  assert.equal(submissionGate({ linkStatus: 'timed_out', now: 0, timeoutAt: 10 }).status, 409);
  const late = submissionGate({ linkStatus: 'building', now: 50, timeoutAt: 40 });
  assert.equal(late.status, 409);
  assert.equal(late.mark, 'timed_out');
  assert.equal(submissionGate({ linkStatus: 'queued', now: 10, timeoutAt: 40 }).ok, true);
  assert.equal(submissionGate({ linkStatus: 'building', now: 40, timeoutAt: 40 }).ok, true);
});
