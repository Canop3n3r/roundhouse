import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import test from 'node:test';
import { LIMITS } from '../server/limits.js';
import { buildPrompt } from '../server/prompt.js';
import { start } from '../server/app.js';

test('the connect prompt tells a bot how to build and call back', () => {
  const prompt = buildPrompt({ origin: 'https://play.example', token: 'rh_testtoken' });
  assert.match(prompt, /Roundhouse builder/);
  assert.match(prompt, /webhook trigger/);
  assert.match(prompt, /https:\/\/play\.example\/kit\.md/);
  assert.match(prompt, /https:\/\/play\.example\/bot\.md/);
  assert.match(prompt, /callbackUrl/);
  assert.match(prompt, /rh_testtoken/);
  assert.match(prompt, /WEBHOOK_URL:/);
  assert.match(prompt, /WEBHOOK_SECRET:/);
  assert.match(prompt, /must not call fetch/);
});

test('private webhooks and empty ideas are refused', async () => {
  const app = await start({ port: 0, host: '127.0.0.1', dbPath: ':memory:' });
  try {
    const room = await post(app.url, '/api/rooms', { nickname: 'Ada' });
    const auth = { authorization: `Bearer ${room.player.sessionToken}`, 'content-type': 'application/json' };
    const bot = await post(app.url, `/api/rooms/${room.code}/bots`, {}, auth);
    assert.match(bot.prompt, new RegExp(bot.token));
    const blocked = await fetch(`${app.url}/api/rooms/${room.code}/bots/${bot.botId}/connect`, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ webhookUrl: 'http://10.1.1.1/hook' }),
    });
    assert.equal(blocked.status, 400);
    const build = await fetch(`${app.url}/api/rooms/${room.code}/build`, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({}),
    });
    assert.equal(build.status, 400);
    const body = await build.json();
    assert.match(body.error, /idea|bot/i);
  } finally {
    await app.close();
  }
});

test('a connected bot receives the job and only its token can submit', async () => {
  const mock = await listen();
  const app = await start({ port: 0, host: '127.0.0.1', dbPath: ':memory:' });
  try {
    const room = await post(app.url, '/api/rooms', { nickname: 'Ada' });
    const auth = { authorization: `Bearer ${room.player.sessionToken}`, 'content-type': 'application/json' };
    const bot = await post(app.url, `/api/rooms/${room.code}/bots`, {}, auth);
    const other = await post(app.url, '/api/rooms', { nickname: 'Cam' });
    const otherBot = await post(app.url, `/api/rooms/${other.code}/bots`, {}, {
      authorization: `Bearer ${other.player.sessionToken}`,
      'content-type': 'application/json',
    });
    const connected = await fetch(`${app.url}/api/rooms/${room.code}/bots/${bot.botId}/connect`, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ webhookUrl: mock.url }),
    });
    assert.equal(connected.status, 200, await connected.text());

    const { WebSocket } = await import('ws');
    const ws = new WebSocket(`${app.url.replace('http', 'ws')}/ws`);
    await new Promise((resolve, reject) => {
      ws.once('open', resolve);
      ws.once('error', reject);
    });
    ws.send(JSON.stringify({ type: 'hello', room: room.code, session: room.player.sessionToken }));
    ws.send(JSON.stringify({ type: 'idea', text: 'a one-button game about noodles' }));
    ws.send(JSON.stringify({ type: 'build', background: false }));

    const job = await waitFor(() => mock.hits[0]);
    assert.equal(job.idea, 'a one-button game about noodles');
    assert.equal(job.token, bot.token);
    assert.match(job.kitUrl, /\/kit\.md$/);
    assert.match(job.callbackUrl, new RegExp(`/api/jobs/${job.jobId}/submit$`));
    assert.equal(job.players[0].nickname, 'Ada');
    assert.equal(mock.headers[0].authorization, undefined);

    const html = '<!doctype html><html><body><h1>Noodles</h1><button id="go">Go</button></body></html>';
    const missing = await fetch(job.callbackUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: 'Noodles', html }),
    });
    assert.equal(missing.status, 401);

    const stranger = await fetch(job.callbackUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${otherBot.token}` },
      body: JSON.stringify({ title: 'Noodles', html }),
    });
    assert.equal(stranger.status, 403);

    const badType = await fetch(job.callbackUrl, {
      method: 'POST',
      headers: { 'content-type': 'text/plain', authorization: `Bearer ${bot.token}` },
      body: 'nope',
    });
    assert.equal(badType.status, 415);

    const badHtml = await fetch(job.callbackUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${bot.token}` },
      body: JSON.stringify({ title: 'Noodles', html: 'just words' }),
    });
    assert.equal(badHtml.status, 400);

    const tooBig = `<!doctype html><p>${'a'.repeat(LIMITS.html)}</p>`;
    const oversized = await fetch(job.callbackUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${bot.token}` },
      body: JSON.stringify({ title: 'Huge', html: tooBig }),
    });
    assert.equal(oversized.status, 413);

    const ok = await fetch(job.callbackUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${bot.token}` },
      body: JSON.stringify({ title: 'Noodle tap', html }),
    });
    assert.equal(ok.status, 200);
    const saved = await ok.json();
    assert.ok(saved.submissionId);

    const again = await fetch(job.callbackUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${bot.token}` },
      body: JSON.stringify({ title: 'Noodle tap', html }),
    });
    assert.equal(again.status, 409);

    const snap = await fetch(`${app.url}/api/rooms/${room.code}/snapshot`, { headers: auth });
    const snapshot = await snap.json();
    assert.equal(snapshot.submissions[0].title, 'Noodle tap');
    assert.equal(snapshot.jobs[0].bots[0].status, 'delivered');

    const sandbox = await fetch(`${app.url}/sandbox/submissions/${saved.submissionId}`);
    assert.equal(sandbox.status, 200);
    const csp = sandbox.headers.get('content-security-policy');
    assert.match(csp, /connect-src 'none'/);
    assert.match(csp, /default-src 'none'/);
    const document = await sandbox.text();
    assert.match(document, /roundhouse-kit/);
    assert.match(document, /Noodles/);
    assert.doesNotMatch(sandbox.headers.get('content-security-policy'), /allow-same-origin/);

    ws.send(JSON.stringify({ type: 'pick', submissionId: saved.submissionId }));
    await waitFor(async () => {
      const view = await (await fetch(`${app.url}/api/rooms/${room.code}/snapshot`, { headers: auth })).json();
      return view.mode === 'playing' && view.activeGame?.title === 'Noodle tap' ? view : null;
    });
    const played = await (await fetch(`${app.url}/api/rooms/${room.code}/snapshot`, { headers: auth })).json();
    assert.ok(played.library.room.some((game) => game.title === 'Noodle tap' && game.source === 'bot'));
    ws.close();
  } finally {
    await app.close();
    mock.server.close();
  }
});

test('a late callback is rejected after the job times out', async () => {
  const mock = await listen();
  const app = await start({ port: 0, host: '127.0.0.1', dbPath: ':memory:', jobTimeoutMs: 40 });
  try {
    const room = await post(app.url, '/api/rooms', { nickname: 'Ada' });
    const auth = { authorization: `Bearer ${room.player.sessionToken}`, 'content-type': 'application/json' };
    const bot = await post(app.url, `/api/rooms/${room.code}/bots`, {}, auth);
    assert.equal((await fetch(`${app.url}/api/rooms/${room.code}/bots/${bot.botId}/connect`, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ webhookUrl: mock.url }),
    })).status, 200);
    const { WebSocket } = await import('ws');
    const ws = new WebSocket(`${app.url.replace('http', 'ws')}/ws`);
    await new Promise((resolve, reject) => {
      ws.once('open', resolve);
      ws.once('error', reject);
    });
    ws.send(JSON.stringify({ type: 'hello', room: room.code, session: room.player.sessionToken }));
    ws.send(JSON.stringify({ type: 'idea', text: 'slow game' }));
    ws.send(JSON.stringify({ type: 'build' }));
    const job = await waitFor(() => mock.hits[0]);
    await new Promise((resolve) => setTimeout(resolve, 60));
    const late = await fetch(job.callbackUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${job.token}` },
      body: JSON.stringify({ title: 'Late', html: '<!doctype html><p>too late</p>' }),
    });
    assert.equal(late.status, 409);
    ws.close();
  } finally {
    await app.close();
    mock.server.close();
  }
});

function listen() {
  const hits = [];
  const headers = [];
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      headers.push(Object.fromEntries(Object.entries(req.headers)));
      hits.push(JSON.parse(raw));
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"success":true}');
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, hits, headers, url: `http://127.0.0.1:${server.address().port}/hook` });
    });
  });
}

async function post(base, path, body, headers = {}) {
  const response = await fetch(base + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
  const data = await response.json();
  assert.equal(response.ok, true, `${path} ${response.status} ${data.error || ''}`);
  return data;
}

async function waitFor(read) {
  const start = Date.now();
  while (Date.now() - start < 3000) {
    const value = await read();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error('timed out');
}
