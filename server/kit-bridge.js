(function () {
  var players = [];
  var me = null;
  var hostId = null;
  var state = {};
  var scores = {};
  var deadline = null;
  var ticking = false;
  var ready = false;
  var readyFns = [];
  var stateFns = [];
  var eventFns = [];
  var whisperFns = [];
  var scoreFns = [];
  var tickFns = [];
  var startFns = [];
  var queue = [];
  var serverOffset = 0;

  function post(type, extra) {
    var msg = extra || {};
    msg.type = type;
    msg.source = 'roundhouse-kit';
    if (!ready && type !== 'ready' && type !== 'heartbeat' && type !== 'error') {
      queue.push(msg);
      return;
    }
    parent.postMessage(msg, '*');
  }

  function flush() {
    var pending = queue.splice(0);
    for (var i = 0; i < pending.length; i += 1) parent.postMessage(pending[i], '*');
  }

  function leaderboard() {
    return players.map(function (p) {
      return { id: p.id, nickname: p.nickname, color: p.color, score: scores[p.id] || 0 };
    }).sort(function (a, b) {
      return b.score - a.score || String(a.nickname).localeCompare(String(b.nickname));
    });
  }

  function emitState() {
    for (var i = 0; i < stateFns.length; i += 1) stateFns[i](state);
  }

  function emitScores() {
    var board = leaderboard();
    for (var i = 0; i < scoreFns.length; i += 1) scoreFns[i](board);
  }

  function applyClock(serverNow) {
    if (typeof serverNow === 'number') serverOffset = Date.now() - serverNow;
  }

  window.addEventListener('message', function (event) {
    var data = event.data;
    if (!data || data.source !== 'roundhouse-host') return;
    applyClock(data.serverNow);
    if (data.type === 'sync') {
      if (Array.isArray(data.players)) players = data.players;
      if (data.me) me = data.me;
      if (data.hostId) hostId = data.hostId;
      if (data.state && typeof data.state === 'object') state = data.state;
      if (data.scores && typeof data.scores === 'object') scores = data.scores;
      if (data.timer && typeof data.timer.deadline === 'number' && data.timer.deadline !== deadline) {
        deadline = data.timer.deadline;
        ticking = true;
        for (var s = 0; s < startFns.length; s += 1) {
          startFns[s]({ deadline: deadline, durationMs: data.timer.durationMs });
        }
      }
      if (!data.timer) {
        deadline = null;
        ticking = false;
      }
      if (!ready) {
        ready = true;
        flush();
        var fns = readyFns.splice(0);
        for (var r = 0; r < fns.length; r += 1) fns[r]();
      }
      emitState();
      emitScores();
    } else if (data.type === 'event') {
      for (var e = 0; e < eventFns.length; e += 1) eventFns[e](data);
    } else if (data.type === 'whisper') {
      for (var w = 0; w < whisperFns.length; w += 1) whisperFns[w](data);
    }
  });

  setInterval(function () {
    if (!ticking || deadline == null) return;
    var remaining = deadline - (Date.now() - serverOffset);
    if (remaining < 0) remaining = 0;
    for (var i = 0; i < tickFns.length; i += 1) tickFns[i](remaining);
    if (remaining === 0) ticking = false;
  }, 100);

  setInterval(function () { post('heartbeat'); }, 2000);

  window.addEventListener('error', function (event) {
    post('error', { message: String(event.message || 'Game error') });
  });
  window.addEventListener('unhandledrejection', function (event) {
    var reason = event.reason;
    post('error', { message: String((reason && reason.message) || reason || 'Game error') });
  });

  window.kit = {
    get players() { return players.slice(); },
    get me() { return me; },
    get host() {
      for (var i = 0; i < players.length; i += 1) if (players[i].id === hostId) return players[i];
      return null;
    },
    get isHost() { return !!(me && me.id === hostId); },
    get state() { return state; },
    setState: function (next) { post('setState', { state: next }); },
    onReady: function (fn) { if (ready) fn(); else readyFns.push(fn); },
    onState: function (fn) {
      stateFns.push(fn);
      if (ready) fn(state);
      return function () { stateFns = stateFns.filter(function (item) { return item !== fn; }); };
    },
    broadcast: function (name, data) { post('broadcast', { name: name, data: data }); },
    onEvent: function (fn) { eventFns.push(fn); },
    whisper: function (to, name, data) { post('whisper', { to: to, name: name, data: data }); },
    onWhisper: function (fn) { whisperFns.push(fn); },
    timer: {
      start: function (ms) { post('timer', { durationMs: ms }); },
      onTick: function (fn) { tickFns.push(fn); },
      onStart: function (fn) { startFns.push(fn); },
      get deadline() { return deadline; },
    },
    addScore: function (playerOrDelta, maybeDelta) {
      if (!me) return;
      if (typeof playerOrDelta === 'number' && maybeDelta === undefined) {
        post('addScore', { playerId: me.id, delta: playerOrDelta });
      } else {
        post('addScore', { playerId: playerOrDelta, delta: maybeDelta });
      }
    },
    get leaderboard() { return leaderboard(); },
    onScores: function (fn) {
      scoreFns.push(fn);
      if (ready) fn(leaderboard());
    },
    endGame: function (results) { post('endGame', { results: results || null }); },
  };

  post('ready');
})();
