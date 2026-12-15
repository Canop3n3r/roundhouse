import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

function boot() {
  const posted = [];
  const listeners = {};
  const sandbox = {
    Date,
    setInterval() { return 0; },
    addEventListener(type, fn) {
      (listeners[type] ||= []).push(fn);
    },
    parent: {
      postMessage(message) { posted.push(structuredClone(message)); },
    },
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(readFileSync(new URL('../public/shared/kit-bridge.js', import.meta.url), 'utf8'), sandbox);
  return {
    kit: sandbox.kit,
    posted,
    sync(data) {
      const message = { source: 'roundhouse-host', type: 'sync', ...data };
      for (const fn of listeners.message || []) fn({ data: message });
    },
  };
}

test('the kit bridge queues until the host syncs, then speaks only through postMessage', () => {
  const bridge = boot();
  assert.deepEqual(bridge.posted[0], { type: 'ready', source: 'roundhouse-kit' });
  let ready = false;
  bridge.kit.onReady(() => { ready = true; });
  bridge.kit.setState({ sentence: 'hi' });
  assert.equal(ready, false);
  assert.equal(bridge.posted.length, 1);

  bridge.sync({
    players: [{ id: 'p1', nickname: 'Ada', color: '#ff4d2e' }],
    me: { id: 'p1', nickname: 'Ada', color: '#ff4d2e' },
    hostId: 'p1',
    state: {},
    scores: { p1: 2 },
    serverNow: 1_000,
  });
  assert.equal(ready, true);
  assert.equal(bridge.kit.isHost, true);
  assert.equal(bridge.posted.at(-1).type, 'setState');
  assert.deepEqual(bridge.posted.at(-1).state, { sentence: 'hi' });

  bridge.kit.addScore(1);
  const score = bridge.posted.at(-1);
  assert.equal(score.type, 'addScore');
  assert.equal(score.playerId, 'p1');
  assert.equal(score.delta, 1);
  assert.equal(bridge.kit.leaderboard[0].score, 2);
  assert.equal(bridge.kit.leaderboard[0].nickname, 'Ada');
});
