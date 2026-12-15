import { LIMITS } from './limits.js';

export function createMatch(hostId) {
  return {
    hostId,
    version: 0,
    state: {},
    scores: {},
    timer: null,
    ended: false,
  };
}

function fail(match, error) {
  return { ok: false, error, match };
}

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function eventNameOk(name) {
  return typeof name === 'string' && /^[a-zA-Z][a-zA-Z0-9_-]{0,39}$/.test(name);
}

function cloneJson(value, limit, label) {
  let serial;
  try {
    serial = JSON.stringify(value);
  } catch {
    return { error: `${label} is not JSON` };
  }
  if (serial.length > limit) return { error: `${label} is too large` };
  return { value: JSON.parse(serial) };
}

/**
 * Host-authoritative match reducer. Does not mutate `match`.
 * `actorId` is the player who sent the action.
 */
export function reduce(match, actorId, action, now = Date.now()) {
  if (!match || match.ended) return fail(match, 'game is over');
  if (!action || typeof action.type !== 'string') return fail(match, 'bad action');

  if (action.type === 'setState') {
    if (actorId !== match.hostId) return fail(match, 'only the host can set state');
    if (!isPlainObject(action.state)) return fail(match, 'state must be an object');
    const cloned = cloneJson(action.state, LIMITS.stateBytes, 'state');
    if (cloned.error) return fail(match, cloned.error);
    const next = { ...match, version: match.version + 1, state: cloned.value };
    return { ok: true, match: next, effect: { type: 'state' } };
  }

  if (action.type === 'broadcast' || action.type === 'whisper') {
    if (!eventNameOk(action.name)) return fail(match, 'bad event name');
    const data = action.data === undefined ? null : action.data;
    const cloned = cloneJson(data, LIMITS.eventBytes, 'event');
    if (cloned.error) return fail(match, cloned.error);
    if (action.type === 'whisper') {
      if (typeof action.to !== 'string' || action.to.length < 2 || action.to.length > 40) {
        return fail(match, 'whisper needs a player');
      }
      return {
        ok: true,
        match,
        effect: { type: 'whisper', from: actorId, to: action.to, name: action.name, data: cloned.value },
      };
    }
    return {
      ok: true,
      match,
      effect: { type: 'event', from: actorId, name: action.name, data: cloned.value, at: now },
    };
  }

  if (action.type === 'addScore') {
    const raw = Number(action.delta);
    if (!Number.isFinite(raw)) return fail(match, 'score must be a number');
    if (typeof action.playerId !== 'string' || action.playerId.length < 2) {
      return fail(match, 'missing player');
    }
    if (actorId !== match.hostId && actorId !== action.playerId) {
      return fail(match, 'you can only score yourself');
    }
    const delta = Math.max(-LIMITS.scoreDelta, Math.min(LIMITS.scoreDelta, Math.round(raw)));
    const scores = { ...match.scores, [action.playerId]: (match.scores[action.playerId] || 0) + delta };
    const next = { ...match, scores };
    return { ok: true, match: next, effect: { type: 'scores' } };
  }

  if (action.type === 'timer') {
    if (actorId !== match.hostId) return fail(match, 'only the host can start the timer');
    const durationMs = Math.round(Number(action.durationMs));
    if (!Number.isFinite(durationMs) || durationMs < LIMITS.timerMin || durationMs > LIMITS.timerMax) {
      return fail(match, 'timer is out of range');
    }
    const timer = { durationMs, deadline: now + durationMs };
    const next = { ...match, timer };
    return { ok: true, match: next, effect: { type: 'timer', durationMs, deadline: timer.deadline } };
  }

  if (action.type === 'endGame') {
    if (actorId !== match.hostId) return fail(match, 'only the host can end the game');
    let scores = { ...match.scores };
    const results = action.results;
    if (results && isPlainObject(results.scores)) {
      scores = {};
      for (const [id, value] of Object.entries(results.scores)) {
        if (typeof id !== 'string' || id.length < 2 || id.length > 40) continue;
        const n = Number(value);
        if (!Number.isFinite(n)) continue;
        scores[id] = Math.max(-LIMITS.finalScore, Math.min(LIMITS.finalScore, Math.round(n)));
      }
    }
    const next = { ...match, scores, ended: true };
    return { ok: true, match: next, effect: { type: 'ended' } };
  }

  return fail(match, 'bad action');
}

export function addScores(cumulative, roundScores) {
  const next = { ...cumulative };
  for (const [id, value] of Object.entries(roundScores || {})) {
    const n = Number(value);
    if (!Number.isFinite(n)) continue;
    next[id] = (next[id] || 0) + n;
  }
  return next;
}
