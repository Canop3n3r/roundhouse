import { createServer } from 'node:http';
import { readFileSync, existsSync } from 'node:fs';
import { dirname, extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { openDatabase } from './db.js';
import { BUILTINS, COLORS, LIMITS } from './limits.js';
import { hashToken, newId, newRoomCode, newToken } from './tokens.js';
import { addScores, createMatch, reduce } from './kit-sync.js';
import { buildPrompt } from './prompt.js';
import { GAME_CSP, wrapGame } from './sandbox.js';
import { assertWebhookUrl, normalizeSecret } from './webhook.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC_DIR = join(ROOT, 'public');
const CONTENT_DIR = join(ROOT, 'content');
const GAMES_DIR = join(ROOT, 'games');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.md': 'text/markdown; charset=utf-8',
};

function fail(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function sendJson(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(fail(413, 'payload is too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

async function readJson(req, limit = 32_000) {
  const raw = await readBody(req, limit);
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    throw fail(400, 'Invalid JSON');
  }
}

function bearer(req) {
  const header = String(req.headers.authorization || '');
  return header.startsWith('Bearer ') ? header.slice(7).trim() : '';
}

function originFrom(req) {
  if (process.env.PUBLIC_ORIGIN) return process.env.PUBLIC_ORIGIN.replace(/\/$/, '');
  const proto = String(req.headers['x-forwarded-proto'] || 'http').split(',')[0].trim();
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || 'localhost').split(',')[0].trim();
  return `${proto}://${host}`;
}

function cleanNick(raw) {
  const nickname = String(raw ?? '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, LIMITS.nick);
  if (!nickname) throw fail(400, 'Pick a nickname');
  return nickname;
}

function htmlOk(html) {
  if (typeof html !== 'string') return 'html must be a self-contained document';
  if (html.length < 20) return 'html must be a self-contained document';
  if (html.length > LIMITS.html) return 'html is too large';
  if (html.includes('\u0000')) return 'html is not valid text';
  if (!/<(?:!doctype|html|body|div|main|button|canvas|script|h1|p)\b/i.test(html)) {
    return 'html must be an HTML document';
  }
  return '';
}

export async function createApp(options = {}) {
  const jobTimeoutMs = options.jobTimeoutMs ?? Number(process.env.JOB_TIMEOUT_MS || LIMITS.jobTimeoutMs);
  const dbPath = options.dbPath || join(ROOT, 'data', 'roundhouse.sqlite');
  const db = openDatabase(dbPath);
  seedBuiltins(db);

  const sockets = new Map();
  const chatHits = new Map();
  let alive = true;

  function roomSockets(code) {
    let set = sockets.get(code);
    if (!set) {
      set = new Set();
      sockets.set(code, set);
    }
    return set;
  }

  function send(ws, message) {
    if (ws.readyState === 1) ws.send(JSON.stringify(message));
  }

  function getRoom(code) {
    return db.prepare('SELECT * FROM rooms WHERE code = ?').get(code);
  }

  function mustRoom(code) {
    const room = getRoom(code);
    if (!room) throw fail(404, 'No room with that code');
    return room;
  }

  function playersIn(code) {
    return db.prepare('SELECT * FROM players WHERE room_code = ? ORDER BY joined_at').all(code);
  }

  function publicPlayer(player, hostId) {
    return {
      id: player.id,
      nickname: player.nickname,
      color: player.color,
      connected: !!player.connected,
      host: player.id === hostId,
    };
  }

  function playerBySession(code, token) {
    if (!token) return null;
    return db.prepare('SELECT * FROM players WHERE room_code = ? AND session_hash = ?').get(code, hashToken(token)) || null;
  }

  function authPlayer(req, code) {
    const player = playerBySession(code, bearer(req));
    if (!player) throw fail(401, 'Join the room first');
    return player;
  }

  function uniqueNick(code, nickname) {
    const taken = new Set(playersIn(code).map((player) => player.nickname.toLowerCase()));
    if (!taken.has(nickname.toLowerCase())) return nickname;
    for (let n = 2; n < 30; n += 1) {
      const candidate = `${nickname.slice(0, LIMITS.nick - 3)} ${n}`;
      if (!taken.has(candidate.toLowerCase())) return candidate;
    }
    throw fail(409, 'Pick a different nickname');
  }

  function insertPlayer(code, nickname) {
    const nick = uniqueNick(code, cleanNick(nickname));
    const count = playersIn(code).length;
    if (count >= LIMITS.players) throw fail(403, 'This room is full (8 players)');
    const id = newId('p');
    const session = newToken();
    const color = COLORS[count % COLORS.length];
    const now = Date.now();
    db.prepare(`INSERT INTO players (id, room_code, nickname, color, session_hash, joined_at, last_seen, connected)
      VALUES (?, ?, ?, ?, ?, ?, ?, 0)`).run(id, code, nick, color, hashToken(session), now, now);
    return { id, nickname: nick, color, sessionToken: session };
  }

  function scoreboard(code, cumulative) {
    const people = playersIn(code);
    const byId = new Map(people.map((player) => [player.id, player]));
    const ids = new Set([...Object.keys(cumulative || {}), ...people.map((player) => player.id)]);
    return [...ids].map((id) => ({
      id,
      nickname: byId.get(id)?.nickname || 'Player',
      color: byId.get(id)?.color || '#b5a89a',
      score: cumulative?.[id] || 0,
    })).sort((a, b) => b.score - a.score || a.nickname.localeCompare(b.nickname));
  }

  function activeGameOf(room) {
    if (!room || room.mode !== 'playing' || !room.active_game_key) return null;
    const key = room.active_game_key;
    let sandboxPath = null;
    if (key.startsWith('builtin:')) sandboxPath = `/sandbox/builtins/${key.slice('builtin:'.length)}`;
    else if (key.startsWith('submission:')) sandboxPath = `/sandbox/submissions/${key.slice('submission:'.length)}`;
    else if (key.startsWith('library:')) sandboxPath = `/sandbox/library/${key.slice('library:'.length)}`;
    return { key, title: room.active_title, sandboxPath };
  }

  function libraryLists(code) {
    const mapRow = (row) => ({
      id: row.id,
      title: row.title,
      source: row.source,
      builtinKey: row.builtin_key,
      playedAt: row.played_at,
      playCount: row.play_count,
      roomCode: row.room_code,
    });
    const roomRows = db.prepare(`SELECT * FROM library
      WHERE builtin_key IS NOT NULL OR room_code = ?
      ORDER BY builtin_key IS NULL, COALESCE(played_at, 0) DESC`).all(code);
    const globalRows = db.prepare(`SELECT * FROM library
      WHERE builtin_key IS NULL
      ORDER BY COALESCE(played_at, 0) DESC LIMIT 30`).all();
    return { room: roomRows.map(mapRow), global: globalRows.map(mapRow) };
  }

  function buildSnapshot(code, player) {
    const room = mustRoom(code);
    const cumulative = JSON.parse(room.cumulative_json || '{}');
    const chat = db.prepare(`SELECT id, player_id, nickname, color, body, created_at
      FROM messages WHERE room_code = ? ORDER BY id DESC LIMIT 50`).all(code).reverse();
    const bots = db.prepare('SELECT id, name, webhook_url, created_by FROM bots WHERE room_code = ? ORDER BY created_at').all(code)
      .map((bot) => ({
        id: bot.id,
        name: bot.name,
        connected: !!bot.webhook_url,
        awaitingWebhook: !bot.webhook_url,
        createdBy: bot.created_by,
      }));
    const jobs = db.prepare('SELECT * FROM jobs WHERE room_code = ? ORDER BY created_at DESC LIMIT 5').all(code).map((job) => ({
      id: job.id,
      idea: job.idea,
      background: !!job.background,
      createdAt: job.created_at,
      timeoutAt: job.timeout_at,
      bots: db.prepare(`SELECT jb.status, jb.error, jb.bot_id, b.name
        FROM job_bots jb JOIN bots b ON b.id = jb.bot_id WHERE jb.job_id = ?`).all(job.id).map((row) => ({
        botId: row.bot_id,
        name: row.name,
        status: row.status,
        error: row.error || null,
      })),
    }));
    const submissions = db.prepare('SELECT * FROM submissions WHERE room_code = ? ORDER BY created_at DESC LIMIT 20').all(code)
      .map((submission) => {
        const votes = db.prepare('SELECT player_id FROM votes WHERE submission_id = ?').all(submission.id).map((vote) => vote.player_id);
        const bot = db.prepare('SELECT name FROM bots WHERE id = ?').get(submission.bot_id);
        return {
          id: submission.id,
          title: submission.title,
          botName: bot?.name || 'Bot',
          votes: votes.length,
          voterIds: votes,
          jobId: submission.job_id,
          createdAt: submission.created_at,
          picked: !!submission.picked,
        };
      });
    return {
      code: room.code,
      mode: room.mode,
      idea: room.idea,
      hostId: room.host_id,
      you: player ? publicPlayer(player, room.host_id) : null,
      players: playersIn(code).map((item) => publicPlayer(item, room.host_id)),
      chat: chat.map((message) => ({
        id: message.id,
        playerId: message.player_id,
        nickname: message.nickname,
        color: message.color,
        body: message.body,
        createdAt: message.created_at,
      })),
      bots,
      jobs,
      submissions,
      scores: scoreboard(code, cumulative),
      activeGame: activeGameOf(room),
      library: libraryLists(code),
      match: room.match_json ? JSON.parse(room.match_json) : null,
      lastResult: room.last_result_json ? JSON.parse(room.last_result_json) : null,
      serverNow: Date.now(),
    };
  }

  function pushSnapshot(code) {
    if (!alive) return;
    const set = sockets.get(code);
    if (!set || set.size === 0) return;
    for (const sock of set) {
      const player = db.prepare('SELECT * FROM players WHERE id = ?').get(sock.playerId);
      send(sock.ws, { type: 'snapshot', snapshot: buildSnapshot(code, player) });
    }
  }

  function sendAll(code, message) {
    const set = sockets.get(code);
    if (!set) return;
    for (const sock of set) send(sock.ws, message);
  }

  function sendToPlayer(code, playerId, message) {
    const set = sockets.get(code);
    if (!set) return;
    for (const sock of set) if (sock.playerId === playerId) send(sock.ws, message);
  }

  function connectedIds(code) {
    const ids = new Set();
    const set = sockets.get(code);
    if (!set) return ids;
    for (const sock of set) if (sock.ws.readyState === 1) ids.add(sock.playerId);
    return ids;
  }

  function setConnected(playerId, connected) {
    db.prepare('UPDATE players SET connected = ?, last_seen = ? WHERE id = ?').run(connected ? 1 : 0, Date.now(), playerId);
  }

  function migrateHost(code, leavingId) {
    const room = getRoom(code);
    if (!room || room.host_id !== leavingId) return;
    if (connectedIds(code).has(leavingId)) return;
    const ids = [...connectedIds(code)];
    if (!ids.length) return;
    const placeholders = ids.map(() => '?').join(',');
    const next = db.prepare(`SELECT id FROM players WHERE room_code = ? AND id IN (${placeholders}) ORDER BY joined_at LIMIT 1`)
      .get(code, ...ids);
    if (!next) return;
    db.prepare('UPDATE rooms SET host_id = ? WHERE code = ?').run(next.id, code);
    if (room.match_json) {
      const match = JSON.parse(room.match_json);
      match.hostId = next.id;
      db.prepare('UPDATE rooms SET match_json = ? WHERE code = ?').run(JSON.stringify(match), code);
    }
  }

  function freshCode() {
    for (let i = 0; i < 8; i += 1) {
      const code = newRoomCode();
      if (!getRoom(code)) return code;
    }
    throw fail(500, 'Could not allocate a room');
  }

  function ideaFor(room) {
    const typed = String(room.idea || '').trim();
    if (typed) return typed.slice(0, LIMITS.idea);
    const lines = db.prepare(`SELECT nickname, body FROM messages WHERE room_code = ? ORDER BY id DESC LIMIT 8`)
      .all(room.code)
      .reverse();
    const text = lines.map((line) => `${line.nickname}: ${line.body}`).join('\n').trim();
    return text.slice(0, LIMITS.idea);
  }

  function markIfQueued(jobId, botId, status, error) {
    db.prepare(`UPDATE job_bots SET status = ?, error = ?, updated_at = ?
      WHERE job_id = ? AND bot_id = ? AND status = 'queued'`).run(status, error, Date.now(), jobId, botId);
  }

  async function dispatchOne(bot, job, origin) {
    if (!alive) return;
    try {
      await assertWebhookUrl(bot.webhook_url);
    } catch (error) {
      if (!alive) return;
      markIfQueued(job.id, bot.id, 'failed', error.message);
      pushSnapshot(job.room_code);
      return;
    }
    const payload = {
      jobId: job.id,
      roomCode: job.room_code,
      idea: job.idea,
      kitUrl: `${origin}/kit.md`,
      callbackUrl: `${origin}/api/jobs/${job.id}/submit`,
      token: bot.token,
      timeoutSeconds: Math.max(1, Math.round((job.timeout_at - Date.now()) / 1000)),
      players: playersIn(job.room_code).map((player) => ({
        id: player.id,
        nickname: player.nickname,
        color: player.color,
      })),
    };
    const headers = { 'content-type': 'application/json' };
    if (bot.webhook_secret) headers.authorization = `Bearer ${bot.webhook_secret}`;
    let response;
    try {
      response = await fetch(bot.webhook_url, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        redirect: 'manual',
        signal: AbortSignal.timeout(10_000),
      });
    } catch {
      if (!alive) return;
      markIfQueued(job.id, bot.id, 'failed', 'webhook unreachable');
      pushSnapshot(job.room_code);
      return;
    }
    if (!alive) return;
    if (response.status >= 300 && response.status < 400) markIfQueued(job.id, bot.id, 'failed', 'webhook redirected');
    else if (response.status < 200 || response.status >= 300) markIfQueued(job.id, bot.id, 'failed', `webhook returned ${response.status}`);
    else markIfQueued(job.id, bot.id, 'building', null);
    pushSnapshot(job.room_code);
  }

  async function beginBuild(code, player, { background, origin }) {
    const room = mustRoom(code);
    if (player.room_code !== code) throw fail(403, 'Join the room first');
    const idea = ideaFor(room);
    if (!idea) throw fail(400, 'Add an idea or chat about what to play first');
    const bots = db.prepare('SELECT * FROM bots WHERE room_code = ? AND webhook_url IS NOT NULL').all(code);
    if (!bots.length) throw fail(400, 'Connect a builder bot first, or play a built-in game');
    const now = Date.now();
    const jobId = newId('j');
    const timeoutAt = now + jobTimeoutMs;
    db.prepare('INSERT INTO jobs (id, room_code, idea, background, created_at, timeout_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(jobId, code, idea, background ? 1 : 0, now, timeoutAt);
    const insert = db.prepare('INSERT INTO job_bots (job_id, bot_id, status, updated_at) VALUES (?, ?, ?, ?)');
    for (const bot of bots) insert.run(jobId, bot.id, 'queued', now);
    pushSnapshot(code);
    for (const bot of bots) void dispatchOne(bot, { id: jobId, room_code: code, idea, timeout_at: timeoutAt }, origin);
    return { jobId, idea };
  }

  function bumpBuiltin(key) {
    db.prepare('UPDATE library SET play_count = play_count + 1, played_at = ? WHERE builtin_key = ?').run(Date.now(), key);
  }

  function startPlaying(code, { key, title }) {
    const room = mustRoom(code);
    if (room.mode === 'playing') throw fail(409, 'A game is already running');
    const match = createMatch(room.host_id);
    db.prepare(`UPDATE rooms SET mode = 'playing', match_json = ?, active_game_key = ?, active_title = ? WHERE code = ?`)
      .run(JSON.stringify(match), key, title, code);
    pushSnapshot(code);
  }

  function launchBuiltin(code, key) {
    const meta = BUILTINS.find((game) => game.key === key);
    if (!meta) throw fail(404, 'No such game');
    const file = join(GAMES_DIR, `${key}.html`);
    if (!existsSync(file)) throw fail(404, 'No such game');
    startPlaying(code, { key: `builtin:${key}`, title: meta.title });
    bumpBuiltin(key);
    pushSnapshot(code);
  }

  function launchSubmission(code, submissionId) {
    const submission = db.prepare('SELECT * FROM submissions WHERE id = ? AND room_code = ?').get(submissionId, code);
    if (!submission) throw fail(404, 'That game is not in this room');
    startPlaying(code, { key: `submission:${submission.id}`, title: submission.title });
    db.prepare('UPDATE submissions SET picked = 1 WHERE id = ?').run(submission.id);
    const libraryId = newId('g');
    db.prepare(`INSERT INTO library (id, room_code, title, html, source, builtin_key, played_at, play_count)
      VALUES (?, ?, ?, ?, 'bot', NULL, ?, 1)`).run(libraryId, code, submission.title, submission.html, Date.now());
    pushSnapshot(code);
  }

  function launchLibrary(code, libraryId) {
    const row = db.prepare('SELECT * FROM library WHERE id = ?').get(libraryId);
    if (!row) throw fail(404, 'That game is not in the library');
    if (row.builtin_key) {
      launchBuiltin(code, row.builtin_key);
      return;
    }
    startPlaying(code, { key: `library:${row.id}`, title: row.title });
    db.prepare('UPDATE library SET play_count = play_count + 1, played_at = ? WHERE id = ?').run(Date.now(), row.id);
    pushSnapshot(code);
  }

  function finishRound(code, { note, scores }) {
    const room = getRoom(code);
    if (!room) return;
    let cumulative = JSON.parse(room.cumulative_json || '{}');
    const match = room.match_json ? JSON.parse(room.match_json) : null;
    const roundScores = scores || match?.scores || {};
    if (match && !match.committed) cumulative = addScores(cumulative, roundScores);
    const lastResult = { scores: roundScores, note: note || null, title: room.active_title || null };
    db.prepare(`UPDATE rooms SET mode = 'lobby', cumulative_json = ?, match_json = NULL,
      active_game_key = NULL, active_title = NULL, last_result_json = ? WHERE code = ?`)
      .run(JSON.stringify(cumulative), JSON.stringify(lastResult), code);
    pushSnapshot(code);
  }

  function considerAutoLaunch(code, submissionId) {
    const room = getRoom(code);
    if (!room || room.mode !== 'lobby') return;
    const votes = Number(db.prepare('SELECT COUNT(*) AS n FROM votes WHERE submission_id = ?').get(submissionId).n);
    const connected = connectedIds(code).size;
    if (connected > 0 && votes > connected / 2) launchSubmission(code, submissionId);
  }

  function applyKit(code, player, action) {
    const room = mustRoom(code);
    if (room.mode !== 'playing' || !room.match_json) throw fail(409, 'No game is running');
    const match = JSON.parse(room.match_json);
    const result = reduce(match, player.id, action, Date.now());
    if (!result.ok) throw fail(403, result.error);
    if (result.effect.type === 'event') {
      sendAll(code, {
        type: 'kit-event',
        from: result.effect.from,
        name: result.effect.name,
        data: result.effect.data,
        at: result.effect.at,
      });
      return;
    }
    if (result.effect.type === 'whisper') {
      sendToPlayer(code, result.effect.to, {
        type: 'kit-whisper',
        from: player.id,
        name: result.effect.name,
        data: result.effect.data,
      });
      return;
    }
    if (result.effect.type === 'ended') {
      const note = action.results && typeof action.results.note === 'string' ? action.results.note.slice(0, 120) : null;
      finishRound(code, { note, scores: result.match.scores });
      return;
    }
    db.prepare('UPDATE rooms SET match_json = ? WHERE code = ?').run(JSON.stringify(result.match), code);
    pushSnapshot(code);
  }

  function allowChat(playerId) {
    const now = Date.now();
    const recent = (chatHits.get(playerId) || []).filter((stamp) => now - stamp < 5000);
    if (recent.length >= 8) return false;
    recent.push(now);
    chatHits.set(playerId, recent);
    return true;
  }

  function sweepTimeouts() {
    if (!alive) return;
    const now = Date.now();
    const rows = db.prepare(`SELECT jb.job_id, jb.bot_id, j.room_code
      FROM job_bots jb JOIN jobs j ON j.id = jb.job_id
      WHERE jb.status IN ('queued', 'building') AND j.timeout_at <= ?`).all(now);
    if (!rows.length) return;
    const update = db.prepare(`UPDATE job_bots SET status = 'timed_out', error = 'timed out', updated_at = ?
      WHERE job_id = ? AND bot_id = ? AND status IN ('queued', 'building')`);
    const rooms = new Set();
    for (const row of rows) {
      update.run(now, row.job_id, row.bot_id);
      rooms.add(row.room_code);
    }
    for (const code of rooms) pushSnapshot(code);
  }

  async function submitJob(req, res, jobId) {
    const token = bearer(req);
    if (!token) return sendJson(res, 401, { error: 'Missing bot token' });
    const bot = db.prepare('SELECT * FROM bots WHERE token_hash = ?').get(hashToken(token));
    if (!bot || bot.token !== token) return sendJson(res, 401, { error: 'Invalid bot token' });
    const job = db.prepare('SELECT * FROM jobs WHERE id = ?').get(jobId);
    if (!job) return sendJson(res, 404, { error: 'Unknown job' });
    const link = db.prepare('SELECT * FROM job_bots WHERE job_id = ? AND bot_id = ?').get(jobId, bot.id);
    if (!link) return sendJson(res, 403, { error: 'This bot is not on the job' });
    if (link.status === 'delivered') return sendJson(res, 409, { error: 'A game was already delivered for this bot' });
    if (link.status === 'failed' || link.status === 'timed_out') return sendJson(res, 409, { error: 'This job is closed' });
    if (Date.now() > job.timeout_at) {
      db.prepare(`UPDATE job_bots SET status = 'timed_out', error = 'timed out', updated_at = ?
        WHERE job_id = ? AND bot_id = ? AND status IN ('queued', 'building')`).run(Date.now(), jobId, bot.id);
      pushSnapshot(job.room_code);
      return sendJson(res, 409, { error: 'Job timed out' });
    }
    const contentType = String(req.headers['content-type'] || '');
    if (!contentType.includes('application/json')) return sendJson(res, 415, { error: 'Content-Type must be application/json' });
    const body = await readJson(req, LIMITS.html + 64_000);
    if (body && body.error && !body.html) {
      const message = String(body.error).replace(/[\u0000-\u001f]/g, '').slice(0, 300) || 'bot reported a failure';
      db.prepare(`UPDATE job_bots SET status = 'failed', error = ?, updated_at = ? WHERE job_id = ? AND bot_id = ? AND status IN ('queued', 'building')`)
        .run(message, Date.now(), jobId, bot.id);
      pushSnapshot(job.room_code);
      return sendJson(res, 200, { ok: true, status: 'failed' });
    }
    const problem = htmlOk(body?.html);
    if (problem) {
      const status = problem === 'html is too large' ? 413 : 400;
      return sendJson(res, status, { error: problem });
    }
    let title = typeof body.title === 'string' ? body.title.replace(/[\u0000-\u001f]/g, '').trim() : '';
    if (!title) title = 'Untitled game';
    title = title.slice(0, LIMITS.title);
    const submissionId = newId('s');
    db.exec('BEGIN');
    try {
      const current = db.prepare('SELECT status FROM job_bots WHERE job_id = ? AND bot_id = ?').get(jobId, bot.id);
      if (!current || current.status === 'delivered') throw fail(409, 'A game was already delivered for this bot');
      if (current.status === 'failed' || current.status === 'timed_out') throw fail(409, 'This job is closed');
      db.prepare(`INSERT INTO submissions (id, job_id, bot_id, room_code, title, html, created_at, picked)
        VALUES (?, ?, ?, ?, ?, ?, ?, 0)`).run(submissionId, jobId, bot.id, job.room_code, title, body.html, Date.now());
      db.prepare(`UPDATE job_bots SET status = 'delivered', error = NULL, submission_id = ?, updated_at = ?
        WHERE job_id = ? AND bot_id = ?`).run(submissionId, Date.now(), jobId, bot.id);
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
    pushSnapshot(job.room_code);
    return sendJson(res, 200, { ok: true, submissionId });
  }

  function serveGame(res, html) {
    const document = wrapGame(html);
    res.writeHead(200, {
      'content-type': 'text/html; charset=utf-8',
      'content-security-policy': GAME_CSP,
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      'cache-control': 'no-store',
    });
    res.end(document);
  }

  function builtinHtml(key) {
    if (!/^[\w-]+$/.test(key)) return null;
    const file = join(GAMES_DIR, `${key}.html`);
    if (!file.startsWith(GAMES_DIR) || !existsSync(file)) return null;
    return readFileSync(file, 'utf8');
  }

  function serveStatic(res, path) {
    const rel = path === '/' ? '/index.html' : path;
    const file = normalize(join(PUBLIC_DIR, rel));
    if (file !== PUBLIC_DIR && !file.startsWith(`${PUBLIC_DIR}/`)) return false;
    if (!existsSync(file)) return false;
    const type = MIME[extname(file)] || 'application/octet-stream';
    res.writeHead(200, { 'content-type': type, 'cache-control': 'no-cache' });
    res.end(readFileSync(file));
    return true;
  }

  async function handle(req, res) {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    const path = url.pathname;
    const method = req.method || 'GET';

    if (method === 'GET' && path === '/health') return sendJson(res, 200, { ok: true });
    if (method === 'GET' && path === '/kit.md') {
      res.writeHead(200, { 'content-type': 'text/markdown; charset=utf-8', 'cache-control': 'no-cache' });
      res.end(readFileSync(join(CONTENT_DIR, 'kit.md')));
      return;
    }
    if (method === 'GET' && path === '/bot.md') {
      res.writeHead(200, { 'content-type': 'text/markdown; charset=utf-8', 'cache-control': 'no-cache' });
      res.end(readFileSync(join(CONTENT_DIR, 'bot.md')));
      return;
    }
    if (method === 'GET' && path.startsWith('/examples/')) {
      const name = path.slice('/examples/'.length);
      if (!/^[\w-]+\.html$/.test(name)) return sendJson(res, 404, { error: 'Not found' });
      const file = join(GAMES_DIR, name);
      if (!existsSync(file)) return sendJson(res, 404, { error: 'Not found' });
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache' });
      res.end(readFileSync(file));
      return;
    }
    if (method === 'GET' && path.startsWith('/sandbox/builtins/')) {
      const html = builtinHtml(path.slice('/sandbox/builtins/'.length));
      if (!html) return sendJson(res, 404, { error: 'Not found' });
      return serveGame(res, html);
    }
    if (method === 'GET' && path.startsWith('/sandbox/submissions/')) {
      const id = path.slice('/sandbox/submissions/'.length);
      if (!/^s_[\w-]+$/.test(id)) return sendJson(res, 404, { error: 'Not found' });
      const row = db.prepare('SELECT html FROM submissions WHERE id = ?').get(id);
      if (!row) return sendJson(res, 404, { error: 'Not found' });
      return serveGame(res, row.html);
    }
    if (method === 'GET' && path.startsWith('/sandbox/library/')) {
      const id = path.slice('/sandbox/library/'.length);
      if (!/^g_[\w-]+$/.test(id)) return sendJson(res, 404, { error: 'Not found' });
      const row = db.prepare('SELECT html, builtin_key FROM library WHERE id = ?').get(id);
      if (!row) return sendJson(res, 404, { error: 'Not found' });
      const html = row.builtin_key ? builtinHtml(row.builtin_key) : row.html;
      if (!html) return sendJson(res, 404, { error: 'Not found' });
      return serveGame(res, html);
    }

    const roomMatch = path.match(/^\/api\/rooms\/([A-Za-z0-9]{5})(\/.*)?$/);
    if (path === '/api/rooms' && method === 'POST') {
      const body = await readJson(req);
      const code = freshCode();
      const now = Date.now();
      const player = insertPlayer(code, body.nickname);
      db.prepare(`INSERT INTO rooms (code, host_id, idea, mode, cumulative_json, created_at)
        VALUES (?, ?, '', 'lobby', '{}', ?)`).run(code, player.id, now);
      const origin = originFrom(req);
      return sendJson(res, 201, {
        code,
        url: `${origin}/r/${code}`,
        hostId: player.id,
        player,
      });
    }

    const jobMatch = path.match(/^\/api\/jobs\/(j_[\w-]+)\/submit$/);
    if (jobMatch && method === 'POST') return submitJob(req, res, jobMatch[1]);

    if (roomMatch) {
      const code = roomMatch[1].toUpperCase();
      const rest = roomMatch[2] || '';
      if (!getRoom(code) && !(rest === '/join' && method === 'POST')) {
        if (rest === '' && method === 'GET') return sendJson(res, 404, { error: 'No room with that code' });
      }
      if (rest === '' && method === 'GET') {
        const room = mustRoom(code);
        const count = playersIn(code).length;
        return sendJson(res, 200, { code, players: count, mode: room.mode });
      }
      if (rest === '/join' && method === 'POST') {
        mustRoom(code);
        const body = await readJson(req);
        const player = insertPlayer(code, body.nickname);
        pushSnapshot(code);
        return sendJson(res, 200, { code, hostId: getRoom(code).host_id, player });
      }
      if (rest === '/snapshot' && method === 'GET') {
        const player = authPlayer(req, code);
        return sendJson(res, 200, buildSnapshot(code, player));
      }
      if (rest === '/build' && method === 'POST') {
        const player = authPlayer(req, code);
        const body = await readJson(req);
        const job = await beginBuild(code, player, { background: !!body.background, origin: originFrom(req) });
        return sendJson(res, 202, job);
      }
      if (rest === '/bots' && method === 'POST') {
        const player = authPlayer(req, code);
        const pending = db.prepare('SELECT * FROM bots WHERE room_code = ? AND webhook_url IS NULL AND created_by = ? ORDER BY created_at DESC').get(code, player.id);
        const origin = originFrom(req);
        if (pending) {
          return sendJson(res, 200, {
            botId: pending.id,
            token: pending.token,
            prompt: buildPrompt({ origin, token: pending.token }),
            status: 'awaiting_webhook',
          });
        }
        const count = db.prepare('SELECT COUNT(*) AS n FROM bots WHERE room_code = ?').get(code).n;
        if (Number(count) >= LIMITS.bots) throw fail(403, 'This room already has 8 bots');
        const botId = newId('b');
        const token = newToken();
        const name = `${player.nickname}'s bot`;
        db.prepare(`INSERT INTO bots (id, room_code, name, token, token_hash, webhook_url, webhook_secret, created_by, created_at)
          VALUES (?, ?, ?, ?, ?, NULL, NULL, ?, ?)`).run(botId, code, name, token, hashToken(token), player.id, Date.now());
        pushSnapshot(code);
        return sendJson(res, 201, {
          botId,
          token,
          prompt: buildPrompt({ origin, token }),
          status: 'awaiting_webhook',
        });
      }
      const promptMatch = rest.match(/^\/bots\/(b_[\w-]+)\/prompt$/);
      if (promptMatch && method === 'GET') {
        authPlayer(req, code);
        const bot = db.prepare('SELECT * FROM bots WHERE id = ? AND room_code = ?').get(promptMatch[1], code);
        if (!bot) throw fail(404, 'No such bot');
        return sendJson(res, 200, { prompt: buildPrompt({ origin: originFrom(req), token: bot.token }) });
      }
      const connectMatch = rest.match(/^\/bots\/(b_[\w-]+)\/connect$/);
      if (connectMatch && method === 'POST') {
        authPlayer(req, code);
        const bot = db.prepare('SELECT * FROM bots WHERE id = ? AND room_code = ?').get(connectMatch[1], code);
        if (!bot) throw fail(404, 'No such bot');
        const body = await readJson(req);
        const webhook = await assertWebhookUrl(body.webhookUrl);
        const secret = normalizeSecret(body.secret);
        db.prepare('UPDATE bots SET webhook_url = ?, webhook_secret = ? WHERE id = ?').run(webhook.toString(), secret, bot.id);
        pushSnapshot(code);
        return sendJson(res, 200, { ok: true, botId: bot.id });
      }
      const deleteMatch = rest.match(/^\/bots\/(b_[\w-]+)$/);
      if (deleteMatch && method === 'DELETE') {
        authPlayer(req, code);
        db.prepare('DELETE FROM bots WHERE id = ? AND room_code = ?').run(deleteMatch[1], code);
        pushSnapshot(code);
        return sendJson(res, 200, { ok: true });
      }
    }

    if (method === 'GET' && (path === '/' || /^\/r\/[A-Za-z0-9]{5}$/.test(path))) {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache' });
      res.end(readFileSync(join(PUBLIC_DIR, 'index.html')));
      return;
    }
    if (method === 'GET' && serveStatic(res, path)) return;
    sendJson(res, 404, { error: 'Not found' });
  }

  const server = createServer((req, res) => {
    handle(req, res).catch((error) => {
      if (res.headersSent || res.writableEnded) return;
      const status = error.status || 500;
      if (status === 500) console.error(error);
      sendJson(res, status, { error: status === 500 ? 'Something went wrong' : error.message });
    });
  });

  const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 100_000 });

  wss.on('connection', (ws, req) => {
    let sock = null;
    let code = null;
    let player = null;
    const origin = originFrom(req);
    let hits = [];

    let chain = Promise.resolve();
    ws.on('message', (buf) => {
      let msg;
      try {
        msg = JSON.parse(buf.toString());
      } catch {
        send(ws, { type: 'error', error: 'Invalid JSON' });
        return;
      }
      const now = Date.now();
      hits = hits.filter((stamp) => now - stamp < 1000);
      if (hits.length > 40) return;
      hits.push(now);
      chain = chain.then(() => onMessage(msg)).catch((error) => {
        send(ws, { type: 'error', error: error.status ? error.message : 'Something went wrong' });
        if (!error.status) console.error(error);
      });
    });

    ws.on('close', () => {
      if (!alive || !sock || !code || !player) return;
      roomSockets(code).delete(sock);
      if (!connectedIds(code).has(player.id)) {
        setConnected(player.id, false);
        migrateHost(code, player.id);
      }
      pushSnapshot(code);
    });

    async function onMessage(msg) {
      if (!player) {
        if (msg.type !== 'hello') return ws.close(4001, 'say hello');
        code = String(msg.room || '').toUpperCase();
        if (!/^[\w\d]{5}$/.test(code) || !getRoom(code)) {
          send(ws, { type: 'error', error: 'No room with that code' });
          ws.close();
          return;
        }
        player = playerBySession(code, msg.session);
        if (!player) {
          send(ws, { type: 'error', error: 'Join the room first' });
          ws.close();
          return;
        }
        sock = { ws, playerId: player.id };
        roomSockets(code).add(sock);
        setConnected(player.id, true);
        pushSnapshot(code);
        return;
      }
      player = db.prepare('SELECT * FROM players WHERE id = ?').get(player.id);
      if (msg.type === 'chat') {
        const text = String(msg.text || '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, LIMITS.chat);
        if (!text) return;
        if (!allowChat(player.id)) throw fail(429, 'Slow down a little');
        db.prepare(`INSERT INTO messages (room_code, player_id, nickname, color, body, created_at)
          VALUES (?, ?, ?, ?, ?, ?)`).run(code, player.id, player.nickname, player.color, text, Date.now());
        pushSnapshot(code);
        return;
      }
      if (msg.type === 'idea') {
        const text = String(msg.text || '').replace(/[\u0000]/g, '').slice(0, LIMITS.idea);
        db.prepare('UPDATE rooms SET idea = ? WHERE code = ?').run(text, code);
        pushSnapshot(code);
        return;
      }
      if (msg.type === 'build') {
        await beginBuild(code, player, { background: !!msg.background, origin });
        return;
      }
      if (msg.type === 'vote') {
        const submission = db.prepare('SELECT id FROM submissions WHERE id = ? AND room_code = ?').get(msg.submissionId, code);
        if (!submission) throw fail(404, 'That game is not in this room');
        const existing = db.prepare('SELECT 1 AS ok FROM votes WHERE submission_id = ? AND player_id = ?').get(submission.id, player.id);
        if (existing) db.prepare('DELETE FROM votes WHERE submission_id = ? AND player_id = ?').run(submission.id, player.id);
        else db.prepare('INSERT INTO votes (submission_id, player_id) VALUES (?, ?)').run(submission.id, player.id);
        pushSnapshot(code);
        considerAutoLaunch(code, submission.id);
        return;
      }
      if (msg.type === 'pick') {
        const room = mustRoom(code);
        if (room.host_id !== player.id) throw fail(403, 'Only the host can start a bot game without a vote');
        launchSubmission(code, msg.submissionId);
        return;
      }
      if (msg.type === 'play') {
        launchBuiltin(code, String(msg.key || ''));
        return;
      }
      if (msg.type === 'replay') {
        launchLibrary(code, String(msg.libraryId || ''));
        return;
      }
      if (msg.type === 'return') {
        const room = getRoom(code);
        if (room?.mode === 'playing') finishRound(code, { note: 'returned to the lobby' });
        return;
      }
      if (msg.type === 'kit-setState') return applyKit(code, player, { type: 'setState', state: msg.state });
      if (msg.type === 'kit-broadcast') return applyKit(code, player, { type: 'broadcast', name: msg.name, data: msg.data });
      if (msg.type === 'kit-whisper') return applyKit(code, player, { type: 'whisper', to: msg.to, name: msg.name, data: msg.data });
      if (msg.type === 'kit-addScore') return applyKit(code, player, { type: 'addScore', playerId: msg.playerId, delta: msg.delta });
      if (msg.type === 'kit-timer') return applyKit(code, player, { type: 'timer', durationMs: msg.durationMs });
      if (msg.type === 'kit-endGame') return applyKit(code, player, { type: 'endGame', results: msg.results });
    }
  });

  const sweeper = setInterval(sweepTimeouts, 2000);
  sweeper.unref?.();

  function close() {
    alive = false;
    clearInterval(sweeper);
    for (const set of sockets.values()) for (const sock of set) sock.ws.close();
    wss.close();
    server.closeIdleConnections?.();
    server.closeAllConnections?.();
    return new Promise((resolve) => {
      server.close(() => {
        db.close();
        resolve();
      });
    });
  }

  return { server, close, db };
}

function seedBuiltins(db) {
  const insert = db.prepare(`INSERT INTO library (id, room_code, title, html, source, builtin_key, played_at, play_count)
    VALUES (?, NULL, ?, '', 'builtin', ?, NULL, 0)`);
  for (const game of BUILTINS) {
    const existing = db.prepare('SELECT id FROM library WHERE builtin_key = ?').get(game.key);
    if (!existing) insert.run(newId('g'), game.title, game.key);
  }
}

export function start(options = {}) {
  const port = options.port ?? Number(process.env.PORT || 8787);
  const host = options.host ?? process.env.HOST ?? '0.0.0.0';
  return createApp(options).then(async (app) => {
    await new Promise((resolve) => app.server.listen(port, host, resolve));
    const address = app.server.address();
    const bound = typeof address === 'object' && address ? address.port : port;
    return {
      ...app,
      port: bound,
      url: `http://127.0.0.1:${bound}`,
    };
  });
}
