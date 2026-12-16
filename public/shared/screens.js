const MENUS = new Set(['library', 'voting', 'building', 'results']);

/** Home, the shared game list, a solo play, or a room hash. */
export function parseDestination(hash) {
  const value = String(hash || '');
  if (value === '#/games') return { kind: 'catalog' };
  const play = value.match(/^#\/play\/([A-Za-z0-9_-]+)$/);
  if (play) return { kind: 'play', id: play[1] };
  const room = parseHash(value);
  if (room.code) return { kind: 'room', code: room.code, menu: room.menu };
  return { kind: 'home' };
}

/** Read `#/r/CODE` and an optional menu suffix. The room code stays five letters. */
export function parseHash(hash) {
  const match = String(hash || '').match(/^#\/r\/([A-Za-z0-9]{5})(?:\/(library|voting|building|results))?$/i);
  if (!match) return { code: null, menu: null };
  return {
    code: match[1].toUpperCase(),
    menu: match[2] ? match[2].toLowerCase() : 'lobby',
  };
}

export function roomHash(code, menu) {
  const bare = `#/r/${code}`;
  if (MENUS.has(menu)) return `${bare}/${menu}`;
  return bare;
}

/**
 * One full-viewport screen for the current room state.
 * A live game covers every menu. Otherwise the hash menu is a screen of its own.
 */
export function resolveScreen({ inRoom, hasSession, mode, menu }) {
  if (!inRoom) return 'home';
  if (!hasSession) return 'join';
  if (mode === 'playing') return 'playing';
  if (MENUS.has(menu)) return menu;
  return 'lobby';
}

/** Esc and Back leave a menu screen for the lobby. Home, join, lobby, and play stay put. */
export function backTarget(screen) {
  if (screen === 'library' || screen === 'voting' || screen === 'building' || screen === 'results') {
    return 'lobby';
  }
  if (screen === 'join') return 'home';
  return screen;
}
