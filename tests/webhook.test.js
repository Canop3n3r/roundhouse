import assert from 'node:assert/strict';
import test from 'node:test';
import { isPrivateAddress, normalizeSecret, parseWebhookUrl } from '../public/shared/webhook.js';

test('https public webhooks pass and private or loopback http does not', () => {
  assert.equal(parseWebhookUrl('https://example.com/hook').href, 'https://example.com/hook');
  assert.equal(parseWebhookUrl('http://127.0.0.1:8799/hook').hostname, '127.0.0.1');
  assert.equal(parseWebhookUrl('http://localhost/hook').hostname, 'localhost');
  assert.throws(() => parseWebhookUrl('http://10.1.1.1/hook'), /https webhooks/);
  assert.throws(() => parseWebhookUrl('https://127.0.0.1/hook'), /not public/);
  assert.throws(() => parseWebhookUrl('https://user:pass@example.com/hook'), /credentials/);
  assert.throws(() => parseWebhookUrl('not a url'), /valid URL/);
});

test('private addresses are recognized without DNS', () => {
  assert.equal(isPrivateAddress('10.1.1.1'), true);
  assert.equal(isPrivateAddress('192.168.0.4'), true);
  assert.equal(isPrivateAddress('8.8.8.8'), false);
  assert.equal(isPrivateAddress('::1'), true);
  assert.equal(isPrivateAddress('2001:4860:4860::8888'), false);
});

test('webhook secrets accept a raw key or a bearer header', () => {
  assert.equal(normalizeSecret(''), '');
  assert.equal(normalizeSecret('  secret  '), 'secret');
  assert.equal(normalizeSecret('Bearer abc.def'), 'abc.def');
  assert.equal(normalizeSecret('Authorization: Bearer abc.def'), 'abc.def');
  assert.throws(() => normalizeSecret('x'.repeat(501)), /too long/);
});
