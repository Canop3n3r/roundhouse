import assert from 'node:assert/strict';
import test from 'node:test';
import { decryptJson, encryptJson, newWhisperKey } from '../public/shared/whisper.js';

test('a whisper key round-trips JSON and rejects a different key', async () => {
  const key = newWhisperKey();
  const other = newWhisperKey();
  const sealed = await encryptJson(key, { word: 'pizza' });
  assert.equal(typeof sealed.iv, 'string');
  assert.notEqual(sealed.ct, 'pizza');
  assert.deepEqual(await decryptJson(key, sealed.iv, sealed.ct), { word: 'pizza' });
  await assert.rejects(() => decryptJson(other, sealed.iv, sealed.ct));
});
