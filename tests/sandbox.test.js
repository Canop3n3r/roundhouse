import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { GAME_CSP, wrapGame } from '../public/shared/sandbox.js';

const bridge = readFileSync(new URL('../public/shared/kit-bridge.js', import.meta.url), 'utf8');

test('wrapped games carry the kit bridge and a strict meta CSP', () => {
  const html = '<!doctype html><html><head><meta charset="utf-8"></head><body><h1>Noodles</h1></body></html>';
  const document = wrapGame(html, bridge);
  assert.match(document, /roundhouse-kit/);
  assert.match(document, /Noodles/);
  assert.match(document, /default-src 'none'/);
  assert.match(document, /connect-src 'none'/);
  assert.equal(GAME_CSP.includes('frame-ancestors'), false);
  assert.doesNotMatch(document, /allow-same-origin/);
  const bare = wrapGame('<button>Go</button><script>kit.onReady(function(){})</script>', bridge);
  assert.match(bare, /<head>/);
  assert.match(bare, /roundhouse-kit/);
});
