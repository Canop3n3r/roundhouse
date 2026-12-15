import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { hashToken, newRoomCode, newToken, tokenMatches } from '../public/shared/tokens.js';

test('minted tokens match their hash and reject anything else', () => {
  const token = newToken();
  const hash = hashToken(token);
  assert.match(token, /^rh_[A-Za-z0-9_-]{20,}$/);
  assert.equal(hash.length, 64);
  assert.equal(hash, createHash('sha256').update(token, 'utf8').digest('hex'));
  assert.equal(tokenMatches(token, hash), true);
  assert.equal(tokenMatches(`${token}x`, hash), false);
  assert.equal(tokenMatches('', hash), false);
  assert.equal(tokenMatches(token, ''), false);
  assert.equal(tokenMatches(token, 'ab'), false);
  assert.notEqual(hashToken(token), hashToken(newToken()));
});

test('room codes are five unambiguous characters', () => {
  const code = newRoomCode();
  assert.match(code, /^[A-HJ-NP-Z2-9]{5}$/);
});
