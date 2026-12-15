const $ = (id) => document.getElementById(id);

const state = {
  code: null,
  session: null,
  ws: null,
  snapshot: null,
  botId: null,
  libraryTab: 'room',
  frameKey: '',
  lastBeat: 0,
  stallTimer: null,
  ideaTimer: null,
  toastTimer: null,
  reconnectTimer: null,
};

const BUILTINS = [
  { key: 'typing-race', title: 'Typing race', blurb: 'Type the line. Fastest fingers win.' },
  { key: 'quick-draw', title: 'Quick draw', blurb: 'One player draws. Everyone else guesses.' },
  { key: 'buzzer', title: 'Buzzer', blurb: 'Wait for green, then hit it first.' },
];

function roomFromPath() {
  const match = location.pathname.match(/^\/r\/([A-Za-z0-9]{5})$/);
  return match ? match[1].toUpperCase() : null;
}

function loadSession(code) {
  try {
    return JSON.parse(localStorage.getItem(`roundhouse:${code}`) || 'null');
  } catch {
    return null;
  }
}

function saveSession(code, session) {
  localStorage.setItem(`roundhouse:${code}`, JSON.stringify(session));
}

function toast(text) {
  const el = $('toast');
  el.textContent = text;
  el.hidden = !text;
  clearTimeout(state.toastTimer);
  if (text) state.toastTimer = setTimeout(() => { el.hidden = true; }, 4200);
}

async function api(path, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (options.body && !headers['content-type']) headers['content-type'] = 'application/json';
  if (state.session?.sessionToken) headers.authorization = `Bearer ${state.session.sessionToken}`;
  const response = await fetch(path, { ...options, headers });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || 'Request failed');
  return data;
}

function show(name) {
  $('home').hidden = name !== 'home';
  $('join-screen').hidden = name !== 'join';
  $('app').hidden = name !== 'app';
}

function send(message) {
  if (state.ws?.readyState === WebSocket.OPEN) state.ws.send(JSON.stringify(message));
}

function connectSocket() {
  clearTimeout(state.reconnectTimer);
  const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const ws = new WebSocket(`${protocol}//${location.host}/ws`);
  state.ws = ws;
  ws.addEventListener('open', () => {
    ws.send(JSON.stringify({ type: 'hello', room: state.code, session: state.session.sessionToken }));
  });
  ws.addEventListener('message', (event) => {
    const message = JSON.parse(event.data);
    if (message.type === 'snapshot') applySnapshot(message.snapshot);
    else if (message.type === 'kit-event') forward({ type: 'event', from: message.from, name: message.name, data: message.data, at: message.at });
    else if (message.type === 'kit-whisper') forward({ type: 'whisper', from: message.from, name: message.name, data: message.data });
    else if (message.type === 'error') toast(message.error);
  });
  ws.addEventListener('close', () => {
    if (state.ws !== ws) return;
    state.reconnectTimer = setTimeout(connectSocket, 800);
  });
}

function applySnapshot(snapshot) {
  state.snapshot = snapshot;
  document.title = `Roundhouse ${snapshot.code}`;
  $('room-code').textContent = snapshot.code;
  renderPresence(snapshot);
  renderScores(snapshot);
  renderChat(snapshot);
  renderIdea(snapshot);
  renderBots(snapshot);
  renderSubmissions(snapshot);
  renderStage(snapshot);
  syncFrame('snapshot');
}

function renderPresence(snapshot) {
  const box = $('presence');
  box.replaceChildren();
  for (const player of snapshot.players) {
    const pill = document.createElement('span');
    pill.className = 'player-pill';
    const dot = document.createElement('span');
    dot.className = 'dot';
    dot.style.background = player.connected ? player.color : '#5c5148';
    pill.append(dot, document.createTextNode(`${player.nickname}${player.host ? ' · host' : ''}`));
    box.append(pill);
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
  if (!snapshot.bots.length) {
    const empty = document.createElement('p');
    empty.className = 'muted';
    empty.textContent = 'No bots yet. Built-in games still work.';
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
      await api(`/api/rooms/${state.code}/bots/${bot.id}`, { method: 'DELETE' });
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

function renderStage(snapshot) {
  const stage = $('stage');
  if (snapshot.mode === 'playing' && snapshot.activeGame) {
    renderPlay(stage, snapshot);
    return;
  }
  stopStall();
  state.frameKey = '';
  stage.replaceChildren();
  const hero = document.createElement('div');
  hero.className = 'lobby-hero';
  const heading = document.createElement('h2');
  heading.textContent = 'What are we playing?';
  const copy = document.createElement('p');
  copy.className = 'muted';
  copy.textContent = 'Pitch it in the chat. Build sends the idea to every connected bot. Or start a built-in while you wait.';
  hero.append(heading, copy);
  if (snapshot.lastResult?.title) {
    const last = document.createElement('p');
    last.className = 'last-result';
    last.textContent = `Last round: ${snapshot.lastResult.title}. Scores are on the board.`;
    hero.append(last);
  }
  const grid = document.createElement('div');
  grid.className = 'builtin-grid';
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
  stage.append(hero, grid, libraryBlock(snapshot));
}

function libraryBlock(snapshot) {
  const wrap = document.createElement('section');
  const tabs = document.createElement('div');
  tabs.className = 'tabs';
  for (const tab of [['room', 'This room'], ['global', 'Everywhere']]) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'secondary';
    button.textContent = tab[1];
    button.setAttribute('aria-pressed', String(state.libraryTab === tab[0]));
    button.addEventListener('click', () => {
      state.libraryTab = tab[0];
      renderStage(snapshot);
    });
    tabs.append(button);
  }
  const list = document.createElement('div');
  list.className = 'library-list';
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
    empty.textContent = 'Played games show up here.';
    list.append(empty);
  }
  wrap.append(tabs, list);
  return wrap;
}

function renderPlay(stage, snapshot) {
  let bar = stage.querySelector('.stage-bar');
  let frame = $('game-frame');
  if (!frame) {
    stage.replaceChildren();
    bar = document.createElement('div');
    bar.className = 'stage-bar';
    const title = document.createElement('h2');
    title.id = 'game-title';
    const back = document.createElement('button');
    back.id = 'return-lobby';
    back.type = 'button';
    back.className = 'secondary';
    back.textContent = 'Return to lobby';
    back.addEventListener('click', () => send({ type: 'return' }));
    bar.append(title, back);
    const stall = document.createElement('div');
    stall.id = 'stall';
    stall.className = 'stall';
    stall.hidden = true;
    const stallText = document.createElement('span');
    stallText.id = 'stall-text';
    const skip = document.createElement('button');
    skip.type = 'button';
    skip.textContent = 'Skip';
    skip.addEventListener('click', () => send({ type: 'return' }));
    stall.append(stallText, skip);
    frame = document.createElement('iframe');
    frame.id = 'game-frame';
    frame.sandbox = 'allow-scripts';
    frame.title = snapshot.activeGame.title;
    stage.append(bar, stall, frame);
    frame.addEventListener('load', () => {
      state.lastBeat = Date.now();
      armStall();
      syncFrame('ready');
    });
  }
  $('game-title').textContent = snapshot.activeGame.title;
  if (frame.dataset.src !== snapshot.activeGame.sandboxPath) {
    frame.dataset.src = snapshot.activeGame.sandboxPath;
    state.frameKey = '';
    state.lastBeat = Date.now();
    frame.src = snapshot.activeGame.sandboxPath;
    armStall();
  }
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
  const snapshot = state.snapshot;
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

window.addEventListener('message', (event) => {
  const frame = $('game-frame');
  if (!frame || event.source !== frame.contentWindow) return;
  const data = event.data;
  if (!data || data.source !== 'roundhouse-kit') return;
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

async function enterRoom(code, session) {
  state.code = code;
  state.session = session;
  saveSession(code, session);
  show('app');
  connectSocket();
}

async function openPrompt(botId) {
  state.botId = botId;
  const data = botId
    ? await api(`/api/rooms/${state.code}/bots/${botId}/prompt`)
    : await api(`/api/rooms/${state.code}/bots`, { method: 'POST' });
  if (data.botId) state.botId = data.botId;
  $('bot-prompt').value = data.prompt;
  $('connect-error').hidden = true;
  $('connect-dialog').showModal();
}

$('create-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  try {
    const data = await api('/api/rooms', { method: 'POST', body: JSON.stringify({ nickname: $('nick').value }) });
    state.session = data.player;
    saveSession(data.code, data.player);
    location.assign(`/r/${data.code}`);
  } catch (error) {
    toast(error.message);
  }
});

$('join-home-form').addEventListener('submit', (event) => {
  event.preventDefault();
  const code = $('join-code').value.trim().toUpperCase();
  if (!/^[A-Z0-9]{5}$/.test(code)) return toast('Enter the 5 character room code');
  location.assign(`/r/${code}`);
});

$('join-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  try {
    const data = await api(`/api/rooms/${state.code}/join`, {
      method: 'POST',
      body: JSON.stringify({ nickname: $('join-nick').value }),
    });
    await enterRoom(data.code, data.player);
  } catch (error) {
    $('join-error').hidden = false;
    $('join-error').textContent = error.message;
  }
});

$('room-code').addEventListener('click', async () => {
  const link = `${location.origin}/r/${state.code}`;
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
}
$('build').addEventListener('click', () => build(state.snapshot?.mode === 'playing'));
$('build-next').addEventListener('click', () => build(true));
$('connect-bot').addEventListener('click', () => openPrompt(null).catch((error) => toast(error.message)));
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
    await api(`/api/rooms/${state.code}/bots/${state.botId}/connect`, {
      method: 'POST',
      body: JSON.stringify({ webhookUrl: $('webhook-url').value, secret: $('webhook-secret').value }),
    });
    $('connect-dialog').close();
    $('webhook-url').value = '';
    $('webhook-secret').value = '';
    toast('Bot connected');
  } catch (error) {
    $('connect-error').hidden = false;
    $('connect-error').textContent = error.message;
  }
});

const code = roomFromPath();
if (!code) show('home');
else {
  state.code = code;
  const existing = loadSession(code);
  if (existing?.sessionToken) enterRoom(code, existing);
  else {
    $('join-code-label').textContent = code;
    show('join');
  }
}
