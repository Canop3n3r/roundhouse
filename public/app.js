import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.120.0';
import { SUPABASE_PUBLISHABLE_KEY, SUPABASE_URL } from './config.js';
import { createMatch, reduce } from './shared/kit-sync.js';
import { wrapGame } from './shared/sandbox.js';
import { backTarget, parseDestination, parseHash, resolveScreen, roomHash } from './shared/screens.js';
import { decryptJson, encryptJson, newWhisperKey } from './shared/whisper.js';

const $ = (id) => document.getElementById(id);

const supabase = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
});

const state = {
  code: null,
  session: null,
  channel: null,
  snapshot: null,
  botId: null,
  libraryTab: 'room',
  frameKey: '',
  lastBeat: 0,
  stallTimer: null,
  ideaTimer: null,
  toastTimer: null,
  sweepTimer: null,
  libraryChannel: null,
  refreshTimer: null,
  clockOffset: 0,
  bridge: '',
  whisperKeys: {},
  presenceReady: false,
  ignoreHash: false,
  kitChain: Promise.resolve(),
  menu: 'lobby',
  lobbyTab: 'play',
  paused: false,
  screen: 'home',
  account: null,
  accountReady: false,
  solo: false,
  soloMatch: null,
  soloKey: '',
};

const BUILTINS = [
  { key: 'typing-race', title: 'Typing race', blurb: 'Type the line. Fastest fingers win.' },
  { key: 'quick-draw', title: 'Quick draw', blurb: 'One player draws. Everyone else guesses.' },
  { key: 'buzzer', title: 'Buzzer', blurb: 'Wait for green, then hit it first.' },
];

function parseLocation() {
  const fromHash = parseHash(location.hash);
  if (fromHash.code) return fromHash;
  const path = location.pathname.match(/\/r\/([A-Za-z0-9]{5})\/?$/i);
  if (path) return { code: path[1].toUpperCase(), menu: 'lobby' };
  const query = new URLSearchParams(location.search).get('room');
  if (query && /^[A-Za-z0-9]{5}$/.test(query)) return { code: query.toUpperCase(), menu: 'lobby' };
  return { code: null, menu: null };
}

function siteFile(path) {
  return new URL(path, new URL('.', document.baseURI)).href;
}

function inviteLink(code) {
  const url = new URL(location.href);
  url.search = '';
  url.hash = `#/r/${code}`;
  if (/\/r\/[A-Za-z0-9]{5}\/?$/i.test(url.pathname)) {
    url.pathname = url.pathname.replace(/\/r\/[A-Za-z0-9]{5}\/?$/i, '/');
  }
  return url.toString();
}

function loadSession(code) {
  try {
    return JSON.parse(localStorage.getItem(`roundhouse:${code}`) || 'null');
  } catch {
    return null;
  }
}

function saveSession(code, session) {
  const stored = state.account?.id ? { ...session, accountId: state.account.id } : session;
  localStorage.setItem(`roundhouse:${code}`, JSON.stringify(stored));
}

function loadAccount() {
  try {
    return JSON.parse(localStorage.getItem('roundhouse:account') || 'null');
  } catch {
    return null;
  }
}

function saveAccount(account) {
  state.account = account;
  if (account?.token) localStorage.setItem('roundhouse:account', JSON.stringify(account));
  else localStorage.removeItem('roundhouse:account');
}

function adoptAccount(data, token) {
  if (!data?.id) return null;
  const account = {
    id: data.id,
    nickname: data.nickname,
    color: data.color,
    token: token || data.token,
    bot: data.bot || { connected: false, webhookUrl: null },
  };
  saveAccount(account);
  return account;
}

async function ensureAccount() {
  if (state.accountReady) return state.account;
  state.accountReady = true;
  const saved = loadAccount();
  if (!saved?.token) return null;
  try {
    const data = await rpc('resume_account', { p_token: saved.token });
    if (!data?.id) {
      saveAccount(null);
      return null;
    }
    return adoptAccount(data, saved.token);
  } catch {
    saveAccount(null);
    return null;
  }
}

function paintAccount() {
  const account = state.account;
  const gate = $('gate');
  const hub = $('hub');
  if (!gate || !hub) return;
  gate.hidden = !!account;
  hub.hidden = !account;
  if (!account) return;
  $('hub-name').textContent = account.nickname;
  const url = account.bot?.webhookUrl || '';
  $('hub-bot').textContent = account.bot?.connected
    ? `Builder bot saved${url ? ` · ${url}` : ''}. It joins every room you enter.`
    : 'No builder bot yet. Connect one in a room and it stays on this account.';
}

function authError(id, error) {
  const el = $(id);
  el.hidden = !error;
  el.textContent = error ? error.message || String(error) : '';
}

async function signUp(nickname, password) {
  const data = await rpc('sign_up', { p_nickname: nickname, p_password: password });
  return adoptAccount(data, data.token);
}

async function signIn(nickname, password) {
  const data = await rpc('sign_in', { p_nickname: nickname, p_password: password });
  return adoptAccount(data, data.token);
}

function toast(text) {
  const el = $('toast');
  el.textContent = text;
  el.hidden = !text;
  clearTimeout(state.toastTimer);
  if (text) state.toastTimer = setTimeout(() => { el.hidden = true; }, 4200);
}

function show(name) {
  const ids = { home: 'home', join: 'join-screen', app: 'app', catalog: 'catalog', solo: 'solo' };
  for (const [key, id] of Object.entries(ids)) {
    $(id).hidden = key !== name;
  }
  if (name !== 'app') {
    markScreen($(ids[name] || $('home')));
    document.body.dataset.screen = name;
    state.screen = name;
  }
  if (name !== 'solo') state.solo = false;
}

function markScreen(el) {
  if (!el || el.classList.contains('is-on')) return;
  document.querySelectorAll('.is-on').forEach((node) => node.classList.remove('is-on'));
  el.classList.add('is-on');
}

function showRoom(screen) {
  const names = ['lobby', 'building', 'voting', 'playing', 'results', 'library'];
  if (state.screen === 'playing' && screen !== 'playing') {
    const frame = $('game-frame');
    if (frame) frame.dataset.key = '';
    state.frameKey = '';
    stopStall();
    state.paused = false;
    $('pause-menu').hidden = true;
  }
  for (const name of names) {
    const el = $(`screen-${name}`);
    const on = name === screen;
    el.hidden = !on;
    if (on) markScreen(el);
  }
  state.screen = screen;
  document.body.dataset.screen = screen;
  $('back').hidden = backTarget(screen) === screen;
}

function isHost() {
  return !!state.snapshot && state.snapshot.hostId === state.session?.id;
}

async function rpc(name, args) {
  const { data, error } = await supabase.rpc(name, args);
  if (error) throw new Error(cleanError(error.message));
  return data;
}

function cleanError(message) {
  return String(message || 'Request failed').replace(/^ERROR:\s*/i, '').replace(/\n.*$/, '');
}

async function callFn(name, body) {
  const response = await fetch(`${SUPABASE_URL}/functions/v1/${name}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      apikey: SUPABASE_PUBLISHABLE_KEY,
      authorization: `Bearer ${SUPABASE_PUBLISHABLE_KEY}`,
    },
    body: JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || 'Request failed');
  return data;
}

function send(message) {
  dispatch(message).catch((error) => toast(error.message));
}

async function dispatch(message) {
  const session = state.session.sessionToken;
  const code = state.code;
  if (message.type === 'chat') return rpc('post_message', { p_session: session, p_code: code, p_text: message.text });
  if (message.type === 'idea') return rpc('set_idea', { p_session: session, p_code: code, p_text: message.text });
  if (message.type === 'build') {
    return callFn('build', { roomCode: code, sessionToken: session, background: !!message.background });
  }
  if (message.type === 'vote') return rpc('toggle_vote', { p_session: session, p_submission: message.submissionId });
  if (message.type === 'pick') return rpc('host_pick', { p_session: session, p_submission: message.submissionId });
  if (message.type === 'play') return rpc('play_builtin', { p_session: session, p_code: code, p_key: message.key });
  if (message.type === 'replay') return rpc('replay_library', { p_session: session, p_code: code, p_library_id: message.libraryId });
  if (message.type === 'return') return rpc('finish_round', { p_session: session, p_code: code, p_note: 'returned to the lobby' });
  if (message.type === 'kit-setState') return sendKit({ type: 'setState', state: message.state });
  if (message.type === 'kit-broadcast') return sendKit({ type: 'broadcast', name: message.name, data: message.data });
  if (message.type === 'kit-whisper') return sendKit({ type: 'whisper', to: message.to, name: message.name, data: message.data });
  if (message.type === 'kit-addScore') return sendKit({ type: 'addScore', playerId: message.playerId, delta: message.delta });
  if (message.type === 'kit-timer') return sendKit({ type: 'timer', durationMs: message.durationMs });
  if (message.type === 'kit-endGame') return sendKit({ type: 'endGame', results: message.results });
  return undefined;
}

function sendKit(action) {
  if (isHost()) enqueueKit(state.session.id, action);
  else state.channel?.send({ type: 'broadcast', event: 'kit-action', payload: { playerId: state.session.id, action } });
}

function enqueueKit(actorId, action) {
  state.kitChain = state.kitChain
    .then(() => applyKit(actorId, action))
    .catch((error) => toast(error.message));
  return state.kitChain;
}

async function applyKit(actorId, action) {
  const snapshot = state.snapshot;
  if (!snapshot || snapshot.mode !== 'playing' || !snapshot.match) return;
  if (snapshot.hostId !== state.session.id) return;
  const result = reduce(snapshot.match, actorId, action, Date.now() - state.clockOffset);
  if (!result.ok) {
    if (actorId === state.session.id) toast(result.error);
    else state.channel?.send({ type: 'broadcast', event: 'kit-error', payload: { playerId: actorId, error: result.error } });
    return;
  }
  const session = state.session.sessionToken;
  if (result.effect.type === 'event') {
    await rpc('relay_effect', {
      p_session: session,
      p_code: state.code,
      p_effect: { kind: 'event', from: result.effect.from, name: result.effect.name, data: result.effect.data },
    });
    return;
  }
  if (result.effect.type === 'whisper') {
    await ensureWhisperKeys();
    const key = state.whisperKeys[result.effect.to];
    if (!key) throw new Error('That player is not ready for a secret');
    const sealed = await encryptJson(key, result.effect.data);
    await rpc('relay_effect', {
      p_session: session,
      p_code: state.code,
      p_effect: {
        kind: 'whisper',
        from: actorId,
        to: result.effect.to,
        name: result.effect.name,
        iv: sealed.iv,
        ct: sealed.ct,
      },
    });
    return;
  }
  if (result.effect.type === 'ended') {
    const note = action.results && typeof action.results.note === 'string' ? action.results.note.slice(0, 120) : null;
    await rpc('save_match', { p_session: session, p_code: state.code, p_match: result.match });
    await rpc('finish_round', { p_session: session, p_code: state.code, p_note: note });
    return;
  }
  state.snapshot = { ...snapshot, match: result.match };
  syncFrame('local');
  await rpc('save_match', { p_session: session, p_code: state.code, p_match: result.match });
}

async function ensureWhisperKeys() {
  if (!isHost()) return;
  const data = await rpc('whisper_keys', { p_session: state.session.sessionToken, p_code: state.code });
  state.whisperKeys = data || {};
}

async function refreshClock() {
  const data = await rpc('server_now');
  if (typeof data === 'number') state.clockOffset = Date.now() - data;
}

function scheduleRefresh() {
  clearTimeout(state.refreshTimer);
  state.refreshTimer = setTimeout(() => {
    loadAndApply().catch((error) => toast(error.message));
  }, 40);
}

async function loadAndApply() {
  const code = state.code;
  if (!code) return;
  const [room, players, messages, bots, jobs, jobBots, submissions, votes, roomLibrary, globalLibrary] = await Promise.all([
    supabase.from('rooms').select('*').eq('code', code).maybeSingle(),
    supabase.from('players').select('id, room_code, nickname, color, joined_at, connected').eq('room_code', code).order('joined_at'),
    supabase.from('messages').select('id, player_id, nickname, color, body, created_at').eq('room_code', code).order('id', { ascending: false }).limit(50),
    supabase.from('bots').select('id, name, created_by, has_webhook, created_at').eq('room_code', code).order('created_at'),
    supabase.from('jobs').select('id, idea, background, created_at, timeout_at').eq('room_code', code).order('created_at', { ascending: false }).limit(5),
    supabase.from('job_bots').select('job_id, bot_id, status, error, updated_at').eq('room_code', code),
    supabase.from('submissions').select('id, job_id, bot_id, title, created_at, picked').eq('room_code', code).order('created_at', { ascending: false }).limit(20),
    supabase.from('votes').select('submission_id, player_id').eq('room_code', code),
    supabase.from('library').select('id, room_code, title, source, builtin_key, played_at, play_count, published_at').or(`builtin_key.not.is.null,room_code.eq.${code}`),
    supabase.from('library').select('id, room_code, title, source, builtin_key, played_at, play_count, published_at').eq('source', 'bot').order('published_at', { ascending: false }).limit(40),
  ]);
  const failed = [room, players, messages, bots, jobs, jobBots, submissions, votes, roomLibrary, globalLibrary].find((result) => result.error);
  if (failed) throw new Error(cleanError(failed.error.message));
  if (!room.data) throw new Error('No room with that code');
  const snapshot = toSnapshot({
    room: room.data,
    players: players.data || [],
    messages: (messages.data || []).slice().reverse(),
    bots: bots.data || [],
    jobs: jobs.data || [],
    jobBots: jobBots.data || [],
    submissions: submissions.data || [],
    votes: votes.data || [],
    roomLibrary: roomLibrary.data || [],
    globalLibrary: globalLibrary.data || [],
  });
  applySnapshot(snapshot);
  if (isHost()) ensureWhisperKeys().catch(() => {});
}

function toSnapshot(bundle) {
  const room = bundle.room;
  const me = bundle.players.find((player) => player.id === state.session.id);
  const hostId = room.host_id;
  const cumulative = room.cumulative || {};
  return {
    code: room.code,
    mode: room.mode,
    idea: room.idea || '',
    hostId,
    you: me ? publicPlayer(me, hostId) : null,
    players: bundle.players.map((player) => publicPlayer(player, hostId)),
    chat: bundle.messages.map((message) => ({
      id: message.id,
      playerId: message.player_id,
      nickname: message.nickname,
      color: message.color,
      body: message.body,
      createdAt: Date.parse(message.created_at),
    })),
    bots: bundle.bots.map((bot) => ({
      id: bot.id,
      name: bot.name,
      connected: !!bot.has_webhook,
      awaitingWebhook: !bot.has_webhook,
      createdBy: bot.created_by,
    })),
    jobs: bundle.jobs.map((job) => ({
      id: job.id,
      idea: job.idea,
      background: !!job.background,
      createdAt: Date.parse(job.created_at),
      timeoutAt: Date.parse(job.timeout_at),
      bots: bundle.jobBots.filter((row) => row.job_id === job.id).map((row) => {
        let status = row.status;
        let error = row.error || null;
        if ((status === 'queued' || status === 'building') && Date.parse(job.timeout_at) <= Date.now()) {
          status = 'timed_out';
          error = error || 'timed out';
        }
        const bot = bundle.bots.find((item) => item.id === row.bot_id);
        return { botId: row.bot_id, name: bot?.name || 'Bot', status, error };
      }),
    })),
    submissions: bundle.submissions.map((submission) => {
      const voterIds = bundle.votes.filter((vote) => vote.submission_id === submission.id).map((vote) => vote.player_id);
      const bot = bundle.bots.find((item) => item.id === submission.bot_id);
      return {
        id: submission.id,
        title: submission.title,
        botName: bot?.name || 'Bot',
        votes: voterIds.length,
        voterIds,
        jobId: submission.job_id,
        createdAt: Date.parse(submission.created_at),
        picked: !!submission.picked,
      };
    }),
    scores: scoreboard(bundle.players, cumulative),
    activeGame: activeGameOf(room),
    library: {
      room: sortRoomLibrary(bundle.roomLibrary),
      global: bundle.globalLibrary.map(mapLibrary),
    },
    match: room.match || null,
    lastResult: room.last_result || null,
    serverNow: Date.now() - state.clockOffset,
    joinedAt: Object.fromEntries(bundle.players.map((player) => [player.id, player.joined_at])),
  };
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

function scoreboard(players, cumulative) {
  const byId = new Map(players.map((player) => [player.id, player]));
  const ids = new Set([...Object.keys(cumulative || {}), ...players.map((player) => player.id)]);
  return [...ids].map((id) => ({
    id,
    nickname: byId.get(id)?.nickname || 'Player',
    color: byId.get(id)?.color || '#b5a89a',
    score: cumulative?.[id] || 0,
  })).sort((a, b) => b.score - a.score || a.nickname.localeCompare(b.nickname));
}

function activeGameOf(room) {
  if (!room || room.mode !== 'playing' || !room.active_game_key) return null;
  return { key: room.active_game_key, title: room.active_title };
}

function mapLibrary(row) {
  return {
    id: row.id,
    title: row.title,
    source: row.source,
    builtinKey: row.builtin_key,
    playedAt: row.played_at ? Date.parse(row.played_at) : 0,
    publishedAt: row.published_at ? Date.parse(row.published_at) : 0,
    playCount: row.play_count,
    roomCode: row.room_code,
  };
}

function sortRoomLibrary(rows) {
  return rows.map(mapLibrary).sort((a, b) => {
    const aBuiltin = a.builtinKey ? 0 : 1;
    const bBuiltin = b.builtinKey ? 0 : 1;
    if (aBuiltin !== bBuiltin) return aBuiltin - bBuiltin;
    return (b.publishedAt || b.playedAt || 0) - (a.publishedAt || a.playedAt || 0);
  });
}

function presencePlayers() {
  const present = state.channel?.presenceState?.() || {};
  const list = [];
  for (const metas of Object.values(present)) {
    for (const meta of metas) list.push(meta);
  }
  return list;
}

function viewSnapshot(snapshot) {
  if (!snapshot || !state.presenceReady) return snapshot;
  const present = new Set(presencePlayers().map((player) => player.playerId));
  return {
    ...snapshot,
    players: snapshot.players.map((player) => ({ ...player, connected: present.has(player.id) })),
    you: snapshot.you ? { ...snapshot.you, connected: present.has(snapshot.you.id) } : null,
  };
}

function applySnapshot(snapshot) {
  if (!state.code || snapshot.code !== state.code) return;
  const prevMode = state.snapshot?.mode;
  state.snapshot = snapshot;
  if (prevMode === 'playing' && snapshot.mode === 'lobby') {
    state.menu = 'results';
    const next = roomHash(snapshot.code, 'results');
    if (location.hash !== next) {
      state.ignoreHash = true;
      location.hash = next;
    }
  }
  paint();
}

function paint() {
  const snapshot = viewSnapshot(state.snapshot);
  if (!snapshot || !state.code) return;
  const screen = resolveScreen({
    inRoom: true,
    hasSession: true,
    mode: snapshot.mode,
    menu: state.menu,
  });
  show('app');
  showRoom(screen);
  document.title = `Roundhouse ${snapshot.code}`;
  $('room-code').textContent = snapshot.code;
  renderPresence(snapshot);
  renderScores(snapshot);
  renderChat(snapshot);
  renderIdea(snapshot);
  renderBots(snapshot);
  renderSubmissions(snapshot);
  renderBuiltins(snapshot);
  renderLibrary(snapshot);
  renderBuilding(snapshot);
  renderResults(snapshot);
  showLobbyPanel(state.lobbyTab || 'play');
  const open = snapshot.submissions.filter((game) => !game.picked).length;
  $('open-vote').hidden = open === 0;
  $('open-vote').textContent = open === 1 ? 'Vote 1' : `Vote ${open}`;
  $('building-vote').hidden = open === 0;
  $('results-vote').hidden = open === 0;
  const last = $('last-result');
  if (snapshot.lastResult?.title) {
    last.hidden = false;
    last.textContent = `Last round: ${snapshot.lastResult.title}. Scores are on the board.`;
  } else {
    last.hidden = true;
  }
  if (screen === 'playing') renderPlay(snapshot);
  else $('pause-menu').hidden = true;
  syncFrame('snapshot');
}

function showLobbyPanel(name) {
  state.lobbyTab = name;
  for (const panel of ['play', 'chat', 'idea', 'players', 'bots']) {
    $(`panel-${panel}`).hidden = panel !== name;
  }
  for (const button of document.querySelectorAll('.menu-tab[data-panel]')) {
    button.setAttribute('aria-pressed', String(button.dataset.panel === name));
  }
}

function goMenu(menu) {
  if (!state.code) return;
  const next = roomHash(state.code, menu);
  state.menu = menu || 'lobby';
  if (location.hash === next) {
    paint();
    return;
  }
  location.hash = next;
}

function goBack() {
  if ($('connect-dialog').open) {
    $('connect-dialog').close();
    return;
  }
  if (state.screen === 'solo' || state.solo) {
    location.hash = '#/games';
    return;
  }
  if (state.screen === 'catalog') {
    location.hash = '';
    return;
  }
  if (state.screen === 'playing') {
    state.paused = !state.paused;
    $('pause-menu').hidden = !state.paused;
    return;
  }
  if (state.screen === 'join') {
    location.hash = '';
    return;
  }
  const target = backTarget(state.screen);
  if (target === 'lobby' && state.code) {
    const next = roomHash(state.code, 'lobby');
    if (location.hash === next) {
      state.menu = 'lobby';
      paint();
      return;
    }
    history.replaceState(null, '', `${location.pathname}${location.search}${next}`);
    state.menu = 'lobby';
    paint();
  }
}

function renderPresence(snapshot) {
  const box = $('presence');
  const list = $('player-list');
  box.replaceChildren();
  list.replaceChildren();
  for (const player of snapshot.players) {
    const pill = document.createElement('span');
    pill.className = 'player-pill';
    const dot = document.createElement('span');
    dot.className = 'dot';
    dot.style.background = player.connected ? player.color : '#5c5148';
    pill.append(dot, document.createTextNode(`${player.nickname}${player.host ? ' · host' : ''}`));
    box.append(pill);
    const card = document.createElement('div');
    card.className = 'card card-row';
    const name = document.createElement('strong');
    const marker = document.createElement('span');
    marker.className = 'dot';
    marker.style.background = player.connected ? player.color : '#5c5148';
    name.append(marker, document.createTextNode(` ${player.nickname}${player.host ? ' · host' : ''}`));
    const status = document.createElement('span');
    status.className = 'muted';
    status.textContent = player.connected ? 'here' : 'away';
    card.append(name, status);
    list.append(card);
  }
}

function renderScores(snapshot) {
  const box = $('scores');
  box.replaceChildren();
  for (const row of snapshot.scores) {
    if (!row.score && !snapshot.players.some((player) => player.id === row.id && player.connected)) continue;
    const pill = document.createElement('span');
    pill.className = 'score-pill';
    pill.textContent = `${row.nickname} ${row.score}`;
    box.append(pill);
  }
}

function renderChat(snapshot) {
  const log = $('chat-log');
  const stick = log.scrollHeight - log.scrollTop - log.clientHeight < 48;
  log.replaceChildren();
  for (const message of snapshot.chat) {
    const row = document.createElement('div');
    row.className = 'chat-line';
    const name = document.createElement('span');
    name.className = 'chat-name';
    name.style.color = message.color;
    name.textContent = message.nickname;
    const body = document.createElement('span');
    body.textContent = message.body;
    row.append(name, body);
    log.append(row);
  }
  if (stick) log.scrollTop = log.scrollHeight;
}

function renderIdea(snapshot) {
  const idea = $('idea');
  const pending = idea.dataset.pending;
  if (document.activeElement === idea) return;
  if (pending !== undefined && pending !== snapshot.idea) return;
  delete idea.dataset.pending;
  if (idea.value !== snapshot.idea) idea.value = snapshot.idea;
}

function statusClass(status) {
  return `status status-${status || 'idle'}`;
}

function renderBots(snapshot) {
  const list = $('bot-list');
  list.replaceChildren();
  if (state.account?.bot?.connected) {
    const saved = document.createElement('p');
    saved.className = 'muted';
    saved.textContent = 'Your builder bot is saved on this account and comes back with you.';
    list.append(saved);
  }
  if (!snapshot.bots.length) {
    const empty = document.createElement('p');
    empty.className = 'muted';
    empty.textContent = state.account?.bot?.connected
      ? 'Connecting the saved bot…'
      : 'No bots yet. Built-in games still work.';
    list.append(empty);
    return;
  }
  const latest = new Map();
  for (const job of snapshot.jobs) {
    for (const bot of job.bots) if (!latest.has(bot.botId)) latest.set(bot.botId, bot);
  }
  for (const bot of snapshot.bots) {
    const card = document.createElement('div');
    card.className = 'card card-row';
    const label = document.createElement('div');
    const title = document.createElement('strong');
    title.textContent = bot.name;
    label.append(title);
    const live = latest.get(bot.id);
    const status = document.createElement('div');
    status.className = statusClass(live?.status);
    if (!bot.connected) status.textContent = 'needs webhook';
    else status.textContent = live ? `${live.status.replace('_', ' ')}${live.error ? ` · ${live.error}` : ''}` : 'idle';
    const actions = document.createElement('div');
    if (!bot.connected) {
      const finish = document.createElement('button');
      finish.type = 'button';
      finish.className = 'secondary';
      finish.textContent = 'Finish';
      finish.addEventListener('click', () => openPrompt(bot.id));
      actions.append(finish);
    }
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'secondary';
    remove.textContent = 'Remove';
    remove.addEventListener('click', async () => {
      try {
        await callFn('connect-bot', {
          action: 'remove',
          roomCode: state.code,
          sessionToken: state.session.sessionToken,
          botId: bot.id,
        });
      } catch (error) {
        toast(error.message);
      }
    });
    actions.append(remove);
    card.append(label, status, actions);
    list.append(card);
  }
}

function renderSubmissions(snapshot) {
  const list = $('submissions');
  list.replaceChildren();
  const open = snapshot.submissions.filter((game) => !game.picked);
  if (!open.length) {
    const empty = document.createElement('p');
    empty.className = 'muted';
    empty.textContent = snapshot.mode === 'playing' ? 'Games built now will wait for the next round.' : 'Nothing delivered yet.';
    list.append(empty);
    return;
  }
  const host = snapshot.you?.id === snapshot.hostId;
  for (const game of open) {
    const card = document.createElement('div');
    card.className = 'card';
    card.dataset.submission = game.id;
    const title = document.createElement('strong');
    title.textContent = game.title;
    const meta = document.createElement('p');
    meta.textContent = `${game.botName} · ${game.votes} vote${game.votes === 1 ? '' : 's'}`;
    const row = document.createElement('div');
    row.className = 'card-row';
    const vote = document.createElement('button');
    vote.type = 'button';
    vote.className = 'secondary';
    const mine = game.voterIds.includes(snapshot.you?.id);
    vote.textContent = mine ? 'Unvote' : 'Vote';
    vote.addEventListener('click', () => send({ type: 'vote', submissionId: game.id }));
    row.append(vote);
    if (host) {
      const play = document.createElement('button');
      play.type = 'button';
      play.textContent = 'Play';
      play.disabled = snapshot.mode === 'playing';
      play.addEventListener('click', () => send({ type: 'pick', submissionId: game.id }));
      row.append(play);
    }
    card.append(title, meta, row);
    list.append(card);
  }
}

function renderBuiltins(snapshot) {
  const grid = $('builtin-grid');
  if (grid.childElementCount === BUILTINS.length) return;
  grid.replaceChildren();
  for (const game of BUILTINS) {
    const button = document.createElement('button');
    button.type = 'button';
    button.id = `builtin-${game.key}`;
    const strong = document.createElement('strong');
    strong.textContent = game.title;
    const blurb = document.createElement('p');
    blurb.textContent = game.blurb;
    button.append(strong, blurb);
    button.addEventListener('click', () => send({ type: 'play', key: game.key }));
    grid.append(button);
  }
  void snapshot;
}

function renderLibrary(snapshot) {
  const tabs = $('library-tabs');
  tabs.replaceChildren();
  for (const tab of [['room', 'This room'], ['global', 'Everywhere']]) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'secondary';
    button.textContent = tab[1];
    button.setAttribute('aria-pressed', String(state.libraryTab === tab[0]));
    button.addEventListener('click', () => {
      state.libraryTab = tab[0];
      renderLibrary(viewSnapshot(state.snapshot));
    });
    tabs.append(button);
  }
  const list = $('library-list');
  list.replaceChildren();
  const rows = state.libraryTab === 'room' ? snapshot.library.room : snapshot.library.global;
  for (const game of rows) {
    const row = document.createElement('div');
    row.className = 'library-row';
    const label = document.createElement('span');
    label.textContent = `${game.title}${game.playCount ? ` · played ${game.playCount}` : ''}`;
    const replay = document.createElement('button');
    replay.type = 'button';
    replay.textContent = 'Replay';
    replay.addEventListener('click', () => send({ type: 'replay', libraryId: game.id }));
    row.append(label, replay);
    list.append(row);
  }
  if (!rows.length) {
    const empty = document.createElement('p');
    empty.className = 'muted';
    empty.textContent = state.libraryTab === 'global'
      ? 'Bot games from every room show up here as soon as they are delivered.'
      : 'Played games and games built in this room show up here.';
    list.append(empty);
  }
}

function renderBuilding(snapshot) {
  const box = $('build-status');
  box.replaceChildren();
  const job = snapshot.jobs[0];
  if (!job) {
    const empty = document.createElement('p');
    empty.className = 'muted';
    empty.textContent = 'No build yet. Write an idea, then press Build.';
    box.append(empty);
    return;
  }
  const idea = document.createElement('p');
  idea.textContent = job.idea;
  box.append(idea);
  for (const bot of job.bots) {
    const card = document.createElement('div');
    card.className = 'card card-row';
    const name = document.createElement('strong');
    name.textContent = bot.name;
    const status = document.createElement('div');
    status.className = statusClass(bot.status);
    status.textContent = `${(bot.status || 'queued').replace('_', ' ')}${bot.error ? ` · ${bot.error}` : ''}`;
    card.append(name, status);
    box.append(card);
  }
  if (!job.bots.length) {
    const waiting = document.createElement('p');
    waiting.className = 'muted';
    waiting.textContent = 'Sending the job…';
    box.append(waiting);
  }
}

function renderResults(snapshot) {
  const result = snapshot.lastResult;
  $('results-title').textContent = result?.title || 'Scores';
  $('results-note').textContent = result?.note || '';
  const round = $('results-round');
  round.replaceChildren();
  const scores = result?.scores && typeof result.scores === 'object' ? Object.entries(result.scores) : [];
  if (!scores.length) {
    const empty = document.createElement('p');
    empty.className = 'muted';
    empty.textContent = 'No points this round.';
    round.append(empty);
  } else {
    for (const [id, value] of scores) {
      const player = snapshot.players.find((item) => item.id === id) || snapshot.scores.find((item) => item.id === id);
      const row = document.createElement('div');
      row.className = 'score-pill';
      row.textContent = `${player?.nickname || 'Player'} ${value}`;
      round.append(row);
    }
  }
  const total = $('results-total');
  total.replaceChildren();
  const kept = snapshot.scores.filter((row) => row.score);
  if (!kept.length) {
    const empty = document.createElement('p');
    empty.className = 'muted';
    empty.textContent = 'No one has points yet.';
    total.append(empty);
  } else {
    for (const row of kept) {
      const line = document.createElement('div');
      line.className = 'score-pill';
      line.textContent = `${row.nickname} ${row.score}`;
      total.append(line);
    }
  }
}

function renderPlay(snapshot) {
  const frame = $('game-frame');
  if (!snapshot.activeGame || !frame) return;
  $('game-title').textContent = snapshot.activeGame.title;
  frame.title = snapshot.activeGame.title;
  if (frame.dataset.key !== snapshot.activeGame.key) {
    frame.dataset.key = snapshot.activeGame.key;
    state.frameKey = '';
    state.lastBeat = Date.now();
    loadFrame(frame, snapshot.activeGame);
    armStall();
  }
}

async function loadFrame(frame, active) {
  const key = active.key;
  try {
    const html = await gameHtml(active);
    if (frame.dataset.key !== key) return;
    if (!state.bridge) state.bridge = await fetch(siteFile('shared/kit-bridge.js')).then((response) => response.text());
    frame.addEventListener('load', () => {
      state.lastBeat = Date.now();
      if (state.solo && frame.id === 'solo-frame') syncSolo();
      else {
        armStall();
        syncFrame('ready');
      }
    }, { once: true });
    frame.srcdoc = wrapGame(html, state.bridge);
  } catch (error) {
    toast(error.message || 'Could not open that game');
  }
}

async function gameHtml(active) {
  if (active.key.startsWith('builtin:')) {
    const response = await fetch(siteFile(`examples/${active.key.slice('builtin:'.length)}.html`));
    if (!response.ok) throw new Error('No such game');
    return response.text();
  }
  if (active.key.startsWith('submission:')) {
    return rpc('get_game_html', { p_kind: 'submission', p_id: active.key.slice('submission:'.length) });
  }
  if (active.key.startsWith('library:')) {
    const id = active.key.slice('library:'.length);
    const rows = [...(state.snapshot?.library.room || []), ...(state.snapshot?.library.global || [])];
    const row = rows.find((game) => game.id === id);
    if (row?.builtinKey) {
      const response = await fetch(siteFile(`examples/${row.builtinKey}.html`));
      if (!response.ok) throw new Error('No such game');
      return response.text();
    }
    return rpc('get_game_html', { p_kind: 'library', p_id: id });
  }
  throw new Error('No such game');
}

function kitPlayers(snapshot) {
  const live = snapshot.players.filter((player) => player.connected);
  return (live.length ? live : snapshot.players).map((player) => ({
    id: player.id,
    nickname: player.nickname,
    color: player.color,
  }));
}

function syncFrame(reason) {
  const snapshot = viewSnapshot(state.snapshot);
  const frame = $('game-frame');
  if (!snapshot || snapshot.mode !== 'playing' || !snapshot.match || !frame?.contentWindow) return;
  const key = JSON.stringify({
    v: snapshot.match.version,
    s: snapshot.match.scores,
    t: snapshot.match.timer,
    h: snapshot.hostId,
    p: snapshot.players.map((player) => `${player.id}:${player.connected}:${player.nickname}`),
  });
  if (reason !== 'ready' && key === state.frameKey) return;
  state.frameKey = key;
  frame.contentWindow.postMessage({
    source: 'roundhouse-host',
    type: 'sync',
    players: kitPlayers(snapshot),
    me: snapshot.you,
    hostId: snapshot.hostId,
    state: snapshot.match.state || {},
    scores: snapshot.match.scores || {},
    timer: snapshot.match.timer,
    serverNow: snapshot.serverNow,
  }, '*');
}

function forward(message) {
  const frame = $('game-frame');
  if (!frame?.contentWindow) return;
  frame.contentWindow.postMessage({ source: 'roundhouse-host', ...message }, '*');
}

function armStall() {
  clearInterval(state.stallTimer);
  state.stallTimer = setInterval(() => {
    const stall = $('stall');
    if (!stall || !$('game-frame')) return;
    if (Date.now() - state.lastBeat > 12000) {
      $('stall-text').textContent = 'This game looks stuck.';
      stall.hidden = false;
    }
  }, 1000);
}

function stopStall() {
  clearInterval(state.stallTimer);
  state.stallTimer = null;
}

function subscribe(code) {
  const channel = supabase.channel(`room:${code}`, {
    config: { broadcast: { self: false }, presence: { key: state.session.id } },
  });
  state.channel = channel;
  const tables = ['rooms', 'players', 'messages', 'bots', 'jobs', 'job_bots', 'submissions', 'votes', 'library', 'kit_feed'];
  for (const table of tables) {
    const filter = table === 'rooms' ? `code=eq.${code}` : `room_code=eq.${code}`;
    channel.on('postgres_changes', { event: '*', schema: 'public', table, filter }, (payload) => {
      if (table === 'kit_feed' && payload.eventType === 'INSERT') deliverFeed(payload.new);
      if (table !== 'library' || !payload.new?.room_code || payload.new.room_code === code || !payload.new.builtin_key) {
        scheduleRefresh();
      }
    });
  }
  channel.on('broadcast', { event: 'kit-action' }, ({ payload }) => {
    if (!isHost() || !payload?.action) return;
    enqueueKit(payload.playerId, payload.action);
  });
  channel.on('broadcast', { event: 'kit-error' }, ({ payload }) => {
    if (payload?.playerId === state.session.id) toast(payload.error);
  });
  channel.on('broadcast', { event: 'ping' }, () => scheduleRefresh());
  channel.on('presence', { event: 'sync' }, () => {
    state.presenceReady = true;
    paint();
    maybeClaimHost();
  });
  channel.subscribe(async (status) => {
    if (status !== 'SUBSCRIBED' || state.channel !== channel) return;
    const joinedAt = state.snapshot?.joinedAt?.[state.session.id] || new Date().toISOString();
    await channel.track({
      playerId: state.session.id,
      nickname: state.session.nickname,
      color: state.session.color,
      joinedAt,
    });
  });
  const libraryChannel = supabase.channel(`library:${code}`);
  state.libraryChannel = libraryChannel;
  libraryChannel.on('postgres_changes', { event: '*', schema: 'public', table: 'library' }, () => scheduleRefresh());
  libraryChannel.subscribe();
}

async function deliverFeed(row) {
  if (!row || row.room_code !== state.code) return;
  if (row.kind === 'event') {
    forward({ type: 'event', from: row.payload.from, name: row.payload.name, data: row.payload.data, at: row.payload.at });
    return;
  }
  if (row.kind !== 'whisper' || row.payload.to !== state.session.id || !state.session.whisperKey) return;
  try {
    const data = await decryptJson(state.session.whisperKey, row.payload.iv, row.payload.ct);
    forward({ type: 'whisper', from: row.payload.from, name: row.payload.name, data });
  } catch {
    // A whisper for someone else, or a key that has not been registered yet.
  }
}

function maybeClaimHost() {
  const snapshot = state.snapshot;
  if (!snapshot) return;
  const present = presencePlayers();
  if (!present.length) return;
  if (present.some((player) => player.playerId === snapshot.hostId)) return;
  const earliest = [...present].sort((a, b) => String(a.joinedAt).localeCompare(String(b.joinedAt)))[0];
  if (earliest?.playerId !== state.session.id) return;
  rpc('claim_host', { p_session: state.session.sessionToken, p_code: state.code }).catch((error) => toast(error.message));
}

function leaveChannel() {
  clearInterval(state.sweepTimer);
  state.sweepTimer = null;
  state.presenceReady = false;
  if (state.channel) {
    supabase.removeChannel(state.channel);
    state.channel = null;
  }
  if (state.libraryChannel) {
    supabase.removeChannel(state.libraryChannel);
    state.libraryChannel = null;
  }
}

async function ensureLocalKey() {
  if (!state.session.whisperKey) {
    state.session.whisperKey = newWhisperKey();
    saveSession(state.code, state.session);
  }
  await rpc('set_whisper_key', { p_session: state.session.sessionToken, p_key: state.session.whisperKey });
}

async function enterRoom(code, session) {
  leaveChannel();
  state.code = code;
  state.session = session;
  saveSession(code, session);
  show('app');
  await ensureLocalKey();
  await rpc('set_connected', { p_session: session.sessionToken, p_code: code, p_connected: true });
  await refreshClock();
  await loadAndApply();
  subscribe(code);
  state.sweepTimer = setInterval(() => {
    supabase.rpc('sweep_timeouts').then(() => scheduleRefresh()).catch(() => {});
    rpc('heartbeat', { p_session: session.sessionToken, p_code: code }).catch(() => {});
    refreshClock().catch(() => {});
  }, 15000);
}

async function openPrompt(botId) {
  const data = await callFn('connect-bot', {
    action: botId ? 'prompt' : 'mint',
    roomCode: state.code,
    sessionToken: state.session.sessionToken,
    botId,
  });
  state.botId = data.botId;
  $('bot-prompt').value = data.prompt;
  $('connect-error').hidden = true;
  setConnectStep(1);
  $('connect-dialog').showModal();
}

function setConnectStep(step) {
  $('connect-step-1').hidden = step !== 1;
  $('connect-step-2').hidden = step !== 2;
  $('connect-tab-1').setAttribute('aria-selected', String(step === 1));
  $('connect-tab-2').setAttribute('aria-selected', String(step === 2));
}

function setRoomHash(code) {
  const next = `#/r/${code}`;
  if (location.hash === next) return;
  state.ignoreHash = true;
  location.hash = next;
}

function showAuthMode(signIn) {
  $('signup-form').hidden = signIn;
  $('signin-form').hidden = !signIn;
  $('show-signup').setAttribute('aria-pressed', String(!signIn));
  $('show-signin').setAttribute('aria-pressed', String(signIn));
  authError('auth-error', null);
}
$('show-signup').addEventListener('click', () => showAuthMode(false));
$('show-signin').addEventListener('click', () => showAuthMode(true));

$('signup-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  try {
    await signUp($('signup-nick').value, $('signup-password').value);
    authError('auth-error', null);
    paintAccount();
    const pending = state.pendingCode;
    state.pendingCode = null;
    if (pending) {
      setRoomHash(pending);
      await route();
    }
  } catch (error) {
    authError('auth-error', error);
  }
});

$('signin-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  try {
    await signIn($('signin-nick').value, $('signin-password').value);
    authError('auth-error', null);
    paintAccount();
    const pending = state.pendingCode;
    state.pendingCode = null;
    if (pending) {
      setRoomHash(pending);
      await route();
    }
  } catch (error) {
    authError('auth-error', error);
  }
});

$('sign-out').addEventListener('click', async () => {
  const token = state.account?.token;
  saveAccount(null);
  paintAccount();
  if (token) rpc('sign_out', { p_token: token }).catch(() => {});
});

$('open-catalog').addEventListener('click', () => {
  location.hash = '#/games';
});

$('catalog-back').addEventListener('click', () => goBack());
$('solo-back').addEventListener('click', () => goBack());

$('create-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!state.account?.token) return paintAccount();
  try {
    const data = await rpc('create_room_as', { p_account: state.account.token });
    state.session = data.player;
    saveSession(data.code, data.player);
    setRoomHash(data.code);
    await enterRoom(data.code, data.player);
  } catch (error) {
    toast(error.message);
  }
});

$('join-home-form').addEventListener('submit', (event) => {
  event.preventDefault();
  const code = $('join-code').value.trim().toUpperCase();
  if (!/^[A-Z0-9]{5}$/.test(code)) return toast('Enter the 5 character room code');
  setRoomHash(code);
  route();
});

async function joinWithAccount(code) {
  const data = await rpc('join_room_as', { p_account: state.account.token, p_code: code });
  state.session = data.player;
  saveSession(data.code, data.player);
  await enterRoom(data.code, data.player);
}

$('join-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  await joinFromInvite(false);
});
$('join-create').addEventListener('click', () => joinFromInvite(true));

async function joinFromInvite(create) {
  try {
    if (create) await signUp($('join-nick').value, $('join-password').value);
    else await signIn($('join-nick').value, $('join-password').value);
    authError('join-error', null);
    await joinWithAccount(state.code);
  } catch (error) {
    authError('join-error', error);
  }
}

$('room-code').addEventListener('click', async () => {
  const link = inviteLink(state.code);
  try {
    await navigator.clipboard.writeText(link);
    toast('Invite link copied');
  } catch {
    toast(link);
  }
});

$('chat-form').addEventListener('submit', (event) => {
  event.preventDefault();
  const text = $('chat-text').value;
  if (!text.trim()) return;
  send({ type: 'chat', text });
  $('chat-text').value = '';
});

$('idea').addEventListener('input', () => {
  $('idea').dataset.pending = $('idea').value;
  clearTimeout(state.ideaTimer);
  state.ideaTimer = setTimeout(() => send({ type: 'idea', text: $('idea').value }), 250);
});

function build(background) {
  const text = $('idea').value;
  $('idea').dataset.pending = text;
  send({ type: 'idea', text });
  send({ type: 'build', background });
  if (!background && state.snapshot?.mode !== 'playing') goMenu('building');
}
$('build').addEventListener('click', () => build(state.snapshot?.mode === 'playing'));
$('build-next').addEventListener('click', () => build(true));
$('connect-bot').addEventListener('click', () => openPrompt(null).catch((error) => toast(error.message)));
$('connect-next').addEventListener('click', () => setConnectStep(2));
$('connect-prev').addEventListener('click', () => setConnectStep(1));
$('connect-tab-1').addEventListener('click', () => setConnectStep(1));
$('connect-tab-2').addEventListener('click', () => setConnectStep(2));
$('close-connect').addEventListener('click', () => $('connect-dialog').close());
for (const button of document.querySelectorAll('.menu-tab[data-panel]')) {
  button.addEventListener('click', () => showLobbyPanel(button.dataset.panel));
}
$('open-library').addEventListener('click', () => goMenu('library'));
$('open-vote').addEventListener('click', () => goMenu('voting'));
$('building-vote').addEventListener('click', () => goMenu('voting'));
$('results-vote').addEventListener('click', () => goMenu('voting'));
$('results-lobby').addEventListener('click', () => goBack());
$('back').addEventListener('click', () => goBack());
$('join-back').addEventListener('click', () => { location.hash = ''; });
$('build-next-play').addEventListener('click', () => build(true));
$('return-lobby').addEventListener('click', () => goBack());
$('skip-game').addEventListener('click', () => send({ type: 'return' }));
$('resume-play').addEventListener('click', () => {
  state.paused = false;
  $('pause-menu').hidden = true;
});
$('confirm-leave').addEventListener('click', () => {
  state.paused = false;
  $('pause-menu').hidden = true;
  send({ type: 'return' });
});
$('copy-prompt').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText($('bot-prompt').value);
    toast('Prompt copied');
  } catch {
    $('bot-prompt').select();
  }
});
$('save-bot').addEventListener('click', async () => {
  try {
    await callFn('connect-bot', {
      action: 'connect',
      roomCode: state.code,
      sessionToken: state.session.sessionToken,
      botId: state.botId,
      webhookUrl: $('webhook-url').value,
      secret: $('webhook-secret').value,
    });
    $('connect-dialog').close();
    const webhookUrl = $('webhook-url').value.trim();
    $('webhook-url').value = '';
    $('webhook-secret').value = '';
    if (state.account) {
      state.account.bot = { connected: true, webhookUrl };
      saveAccount(state.account);
    }
    toast('Bot connected and saved to your account');
  } catch (error) {
    $('connect-error').hidden = false;
    $('connect-error').textContent = error.message;
  }
});

function soloPlayer() {
  return {
    id: state.account.id,
    nickname: state.account.nickname,
    color: state.account.color,
  };
}

function syncSolo() {
  const frame = $('solo-frame');
  const match = state.soloMatch;
  if (!state.solo || !frame?.contentWindow || !match || !state.account) return;
  const me = soloPlayer();
  frame.contentWindow.postMessage({
    source: 'roundhouse-host',
    type: 'sync',
    players: [me],
    me,
    hostId: state.account.id,
    state: match.state || {},
    scores: match.scores || {},
    timer: match.timer,
    serverNow: Date.now(),
  }, '*');
}

async function openCatalog() {
  leaveChannel();
  state.code = null;
  state.snapshot = null;
  state.solo = false;
  show('catalog');
  document.title = 'Roundhouse games';
  const list = $('catalog-list');
  list.replaceChildren();
  const waiting = document.createElement('p');
  waiting.className = 'muted';
  waiting.textContent = 'Loading games…';
  list.append(waiting);
  const { data, error } = await supabase
    .from('library')
    .select('id, title, room_code, play_count, published_at')
    .eq('source', 'bot')
    .order('published_at', { ascending: false })
    .limit(40);
  if (state.screen !== 'catalog') return;
  list.replaceChildren();
  if (error) {
    const fail = document.createElement('p');
    fail.className = 'form-error';
    fail.textContent = cleanError(error.message);
    list.append(fail);
    return;
  }
  if (!data?.length) {
    const empty = document.createElement('p');
    empty.className = 'muted';
    empty.textContent = 'No bot games yet. Deliver one in a room and it shows up here for everyone.';
    list.append(empty);
    return;
  }
  for (const game of data) {
    const row = document.createElement('div');
    row.className = 'library-row';
    const label = document.createElement('span');
    label.textContent = `${game.title}${game.room_code ? ` · built in ${game.room_code}` : ''}`;
    const play = document.createElement('button');
    play.type = 'button';
    play.textContent = 'Open';
    play.addEventListener('click', () => {
      location.hash = `#/play/${game.id}`;
    });
    row.append(label, play);
    list.append(row);
  }
}

async function openSolo(id) {
  if (!state.account) {
    location.hash = '';
    return;
  }
  leaveChannel();
  state.code = null;
  state.snapshot = null;
  state.solo = true;
  state.soloMatch = createMatch(state.account.id);
  show('solo');
  state.solo = true;
  const frame = $('solo-frame');
  $('solo-title').textContent = 'Game';
  if (frame.dataset.key !== `library:${id}`) {
    frame.dataset.key = `library:${id}`;
    const html = await gameHtml({ key: `library:${id}` });
    if (frame.dataset.key !== `library:${id}`) return;
    if (!state.bridge) state.bridge = await fetch(siteFile('shared/kit-bridge.js')).then((response) => response.text());
    frame.addEventListener('load', () => syncSolo(), { once: true });
    frame.srcdoc = wrapGame(html, state.bridge);
  } else {
    syncSolo();
  }
  const { data } = await supabase.from('library').select('title').eq('id', id).maybeSingle();
  if (data?.title && state.solo) {
    $('solo-title').textContent = data.title;
    document.title = data.title;
  }
}

function applySolo(data) {
  if (!state.soloMatch || !state.account) return;
  const result = reduce(state.soloMatch, state.account.id, {
    type: data.type,
    state: data.state,
    name: data.name,
    data: data.data,
    to: data.to,
    playerId: data.playerId,
    delta: data.delta,
    durationMs: data.durationMs,
    results: data.results,
  }, Date.now());
  if (!result.ok) {
    toast(result.error);
    return;
  }
  state.soloMatch = result.match;
  const frame = $('solo-frame');
  const effect = result.effect;
  if (frame?.contentWindow && effect?.type === 'event') {
    frame.contentWindow.postMessage({
      source: 'roundhouse-host',
      type: 'event',
      from: effect.from,
      name: effect.name,
      data: effect.data,
      at: effect.at,
    }, '*');
  }
  if (frame?.contentWindow && effect?.type === 'whisper' && effect.to === state.account.id) {
    frame.contentWindow.postMessage({
      source: 'roundhouse-host',
      type: 'whisper',
      from: effect.from,
      name: effect.name,
      data: effect.data,
    }, '*');
  }
  syncSolo();
}

window.addEventListener('message', (event) => {
  const soloFrame = $('solo-frame');
  const roomFrame = $('game-frame');
  const fromSolo = soloFrame && event.source === soloFrame.contentWindow;
  const fromRoom = roomFrame && event.source === roomFrame.contentWindow;
  if (!fromSolo && !fromRoom) return;
  const data = event.data;
  if (!data || data.source !== 'roundhouse-kit') return;
  if (fromSolo) {
    if (data.type === 'ready' || data.type === 'heartbeat') {
      syncSolo();
      return;
    }
    if (data.type === 'error') {
      toast(data.message || 'This game hit an error.');
      return;
    }
    const known = ['setState', 'broadcast', 'whisper', 'addScore', 'timer', 'endGame'];
    if (known.includes(data.type)) applySolo(data);
    return;
  }
  if (data.type === 'heartbeat') {
    state.lastBeat = Date.now();
    if ($('stall')) $('stall').hidden = true;
    return;
  }
  if (data.type === 'ready') {
    syncFrame('ready');
    return;
  }
  if (data.type === 'error') {
    if ($('stall') && $('stall-text')) {
      $('stall-text').textContent = data.message || 'This game hit an error.';
      $('stall').hidden = false;
    }
    return;
  }
  const type = {
    setState: 'kit-setState',
    broadcast: 'kit-broadcast',
    whisper: 'kit-whisper',
    addScore: 'kit-addScore',
    timer: 'kit-timer',
    endGame: 'kit-endGame',
  }[data.type];
  if (!type) return;
  send({
    type,
    state: data.state,
    name: data.name,
    data: data.data,
    to: data.to,
    playerId: data.playerId,
    delta: data.delta,
    durationMs: data.durationMs,
    results: data.results,
  });
});

window.addEventListener('pagehide', () => {
  if (!state.session?.sessionToken || !state.code) return;
  fetch(`${SUPABASE_URL}/rest/v1/rpc/set_connected`, {
    method: 'POST',
    keepalive: true,
    headers: {
      'content-type': 'application/json',
      apikey: SUPABASE_PUBLISHABLE_KEY,
      authorization: `Bearer ${SUPABASE_PUBLISHABLE_KEY}`,
    },
    body: JSON.stringify({
      p_session: state.session.sessionToken,
      p_code: state.code,
      p_connected: false,
    }),
  });
});

async function route() {
  await ensureAccount();
  const destination = parseDestination(location.hash);
  if (destination.kind === 'catalog') {
    if (!state.account) {
      show('home');
      paintAccount();
      return;
    }
    await openCatalog();
    return;
  }
  if (destination.kind === 'play') {
    if (!state.account) {
      show('home');
      paintAccount();
      return;
    }
    try {
      await openSolo(destination.id);
    } catch (error) {
      toast(error.message);
      location.hash = '#/games';
    }
    return;
  }
  const parsed = destination.kind === 'room' ? destination : { code: null, menu: null };
  if (!parsed.code) {
    leaveChannel();
    state.code = null;
    state.snapshot = null;
    state.menu = 'lobby';
    show('home');
    paintAccount();
    document.title = 'Roundhouse';
    return;
  }
  state.menu = parsed.menu || 'lobby';
  if (state.code === parsed.code && state.session?.sessionToken && state.channel) {
    paint();
    return;
  }
  state.code = parsed.code;
  const existing = loadSession(parsed.code);
  if (existing?.sessionToken && (!state.account || existing.accountId === state.account.id)) {
    enterRoom(parsed.code, existing).catch(async (error) => {
      toast(error.message);
      if (/join the room/i.test(error.message) && state.account) {
        localStorage.removeItem(`roundhouse:${parsed.code}`);
        try {
          await joinWithAccount(parsed.code);
        } catch (joinError) {
          toast(joinError.message);
        }
      }
    });
    return;
  }
  if (state.account) {
    try {
      await joinWithAccount(parsed.code);
    } catch (error) {
      toast(error.message);
      show('home');
      paintAccount();
    }
    return;
  }
  $('join-code-label').textContent = parsed.code;
  authError('join-error', null);
  show('join');
}

window.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape') return;
  if ($('connect-dialog').open) {
    $('connect-dialog').close();
    event.preventDefault();
    return;
  }
  const typing = document.activeElement && /^(INPUT|TEXTAREA)$/.test(document.activeElement.tagName);
  if (typing) {
    document.activeElement.blur();
    return;
  }
  event.preventDefault();
  goBack();
});

window.addEventListener('hashchange', () => {
  if (state.ignoreHash) {
    state.ignoreHash = false;
    return;
  }
  route();
});

ensureAccount().then(() => route());
