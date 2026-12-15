import assert from 'node:assert/strict';
import test from 'node:test';
import { CALLBACK_BASE, PAGES_ORIGIN, SUPABASE_PUBLISHABLE_KEY } from '../public/config.js';
import { buildPrompt } from '../public/shared/prompt.js';

test('the connect prompt names the kit, the bot API, and the callback function', () => {
  const prompt = buildPrompt({
    origin: PAGES_ORIGIN,
    token: 'rh_testtoken',
    callbackUrl: CALLBACK_BASE,
    apiKey: SUPABASE_PUBLISHABLE_KEY,
  });
  assert.match(prompt, /Roundhouse builder/);
  assert.match(prompt, /webhook trigger/);
  assert.match(prompt, /https:\/\/canop3n3r\.github\.io\/roundhouse\/kit\.md/);
  assert.match(prompt, /https:\/\/canop3n3r\.github\.io\/roundhouse\/bot\.md/);
  assert.match(prompt, /https:\/\/xdhglaagtosbzlmdxpys\.supabase\.co\/functions\/v1\/callback/);
  assert.match(prompt, /callbackUrl/);
  assert.match(prompt, /rh_testtoken/);
  assert.match(prompt, /WEBHOOK_URL:/);
  assert.match(prompt, /WEBHOOK_SECRET:/);
  assert.match(prompt, /must not call fetch/);
  assert.match(prompt, new RegExp(SUPABASE_PUBLISHABLE_KEY));
});
