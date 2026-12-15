import assert from 'node:assert/strict';
import test from 'node:test';
import { LIMITS } from '../public/shared/limits.js';
import { addScores, createMatch, reduce } from '../public/shared/kit-sync.js';

test('host setState replaces state and bumps the version', () => {
  const match = createMatch('host');
  const result = reduce(match, 'host', { type: 'setState', state: { sentence: 'hi' } });
  assert.equal(result.ok, true);
  assert.equal(result.match.version, 1);
  assert.deepEqual(result.match.state, { sentence: 'hi' });
  assert.equal(match.version, 0);
  assert.deepEqual(match.state, {});
});

test('a non-host setState is rejected and leaves the match untouched', () => {
  const match = createMatch('host');
  const before = structuredClone(match);
  const result = reduce(match, 'other', { type: 'setState', state: { sentence: 'nope' } });
  assert.equal(result.ok, false);
  assert.equal(result.error, 'only the host can set state');
  assert.deepEqual(match, before);
  assert.equal(result.match, match);
});

test('state must be a small JSON object', () => {
  const match = createMatch('host');
  assert.equal(reduce(match, 'host', { type: 'setState', state: ['nope'] }).ok, false);
  assert.equal(reduce(match, 'host', { type: 'setState', state: null }).ok, false);
  const huge = reduce(match, 'host', { type: 'setState', state: { t: 'x'.repeat(LIMITS.stateBytes) } });
  assert.equal(huge.ok, false);
  assert.equal(match.version, 0);
});

test('broadcasts and whispers do not change shared state', () => {
  const match = createMatch('host');
  const event = reduce(match, 'p1', { type: 'broadcast', name: 'hit', data: { n: 1 } }, 5000);
  assert.equal(event.ok, true);
  assert.equal(event.match, match);
  assert.equal(event.effect.at, 5000);
  assert.equal(event.effect.from, 'p1');
  assert.deepEqual(event.effect.data, { n: 1 });
  const whisper = reduce(match, 'host', { type: 'whisper', to: 'p2', name: 'word', data: { word: 'cat' } });
  assert.equal(whisper.ok, true);
  assert.equal(whisper.effect.to, 'p2');
  assert.equal(whisper.match.version, 0);
  assert.equal(reduce(match, 'p1', { type: 'broadcast', name: 'bad name', data: {} }).ok, false);
});

test('players score themselves, the host can score anyone, and deltas clamp', () => {
  const match = createMatch('host');
  const self = reduce(match, 'p1', { type: 'addScore', playerId: 'p1', delta: 3 });
  assert.equal(self.ok, true);
  assert.equal(self.match.scores.p1, 3);
  assert.equal(reduce(match, 'p1', { type: 'addScore', playerId: 'p2', delta: 1 }).ok, false);
  const hosted = reduce(match, 'host', { type: 'addScore', playerId: 'p2', delta: 30 });
  assert.equal(hosted.match.scores.p2, LIMITS.scoreDelta);
  assert.equal(reduce(match, 'p1', { type: 'addScore', playerId: 'p1', delta: 'nope' }).ok, false);
});

test('only the host starts the timer or ends the game', () => {
  const match = createMatch('host');
  assert.equal(reduce(match, 'p1', { type: 'timer', durationMs: 1000 }).ok, false);
  const timer = reduce(match, 'host', { type: 'timer', durationMs: 1000 }, 10_000);
  assert.equal(timer.ok, true);
  assert.equal(timer.match.timer.deadline, 11_000);
  assert.equal(reduce(match, 'p1', { type: 'endGame', results: {} }).ok, false);
  assert.equal(match.ended, false);
  const ended = reduce(match, 'host', { type: 'endGame', results: { note: 'done', scores: { p1: 900 } } });
  assert.equal(ended.ok, true);
  assert.equal(ended.match.ended, true);
  assert.equal(ended.match.scores.p1, LIMITS.finalScore);
  assert.equal(reduce(ended.match, 'host', { type: 'setState', state: { a: 1 } }).ok, false);
});

test('round scores add onto the room total', () => {
  assert.deepEqual(addScores({ p1: 2 }, { p1: 3, p2: 1 }), { p1: 5, p2: 1 });
});

test('the host applies a guest action and ignores a guest setState', () => {
  let match = createMatch('host');
  const guest = reduce(match, 'guest', { type: 'setState', state: { sentence: 'nope' } });
  assert.equal(guest.ok, false);
  assert.equal(match.state.sentence, undefined);
  const host = reduce(match, 'host', { type: 'setState', state: { sentence: 'hi' } });
  assert.equal(host.ok, true);
  match = host.match;
  const scored = reduce(match, 'guest', { type: 'addScore', playerId: 'guest', delta: 1 });
  assert.equal(scored.ok, true);
  assert.equal(scored.match.scores.guest, 1);
  assert.equal(match.version, 1);
});
