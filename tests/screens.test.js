import assert from 'node:assert/strict';
import test from 'node:test';
import { backTarget, parseDestination, parseHash, resolveScreen, roomHash } from '../public/shared/screens.js';

test('hash routes keep the room code and name a menu', () => {
  assert.deepEqual(parseHash(''), { code: null, menu: null });
  assert.deepEqual(parseHash('#/r/k7mq2'), { code: 'K7MQ2', menu: 'lobby' });
  assert.deepEqual(parseHash('#/r/K7MQ2/library'), { code: 'K7MQ2', menu: 'library' });
  assert.deepEqual(parseHash('#/r/K7MQ2/voting'), { code: 'K7MQ2', menu: 'voting' });
  assert.deepEqual(parseHash('#/r/K7MQ2/nope'), { code: null, menu: null });
  assert.equal(roomHash('K7MQ2', 'lobby'), '#/r/K7MQ2');
  assert.equal(roomHash('K7MQ2', 'building'), '#/r/K7MQ2/building');
  assert.equal(roomHash('K7MQ2', 'playing'), '#/r/K7MQ2');
});

test('each room state is one screen, and a live game covers the menus', () => {
  assert.equal(resolveScreen({ inRoom: false, hasSession: false, mode: null, menu: null }), 'home');
  assert.equal(resolveScreen({ inRoom: true, hasSession: false, mode: null, menu: 'lobby' }), 'join');
  assert.equal(resolveScreen({ inRoom: true, hasSession: true, mode: 'lobby', menu: 'lobby' }), 'lobby');
  assert.equal(resolveScreen({ inRoom: true, hasSession: true, mode: 'lobby', menu: 'library' }), 'library');
  assert.equal(resolveScreen({ inRoom: true, hasSession: true, mode: 'lobby', menu: 'voting' }), 'voting');
  assert.equal(resolveScreen({ inRoom: true, hasSession: true, mode: 'lobby', menu: 'building' }), 'building');
  assert.equal(resolveScreen({ inRoom: true, hasSession: true, mode: 'lobby', menu: 'results' }), 'results');
  assert.equal(resolveScreen({ inRoom: true, hasSession: true, mode: 'playing', menu: 'library' }), 'playing');
});

test('games and a solo play are destinations outside a room', () => {
  assert.deepEqual(parseDestination(''), { kind: 'home' });
  assert.deepEqual(parseDestination('#/games'), { kind: 'catalog' });
  assert.deepEqual(parseDestination('#/play/g_abc'), { kind: 'play', id: 'g_abc' });
  assert.deepEqual(parseDestination('#/r/K7MQ2/library'), { kind: 'room', code: 'K7MQ2', menu: 'library' });
});

test('back leaves a menu for the lobby and leaves the play screen alone', () => {
  assert.equal(backTarget('library'), 'lobby');
  assert.equal(backTarget('voting'), 'lobby');
  assert.equal(backTarget('building'), 'lobby');
  assert.equal(backTarget('results'), 'lobby');
  assert.equal(backTarget('join'), 'home');
  assert.equal(backTarget('lobby'), 'lobby');
  assert.equal(backTarget('playing'), 'playing');
  assert.equal(backTarget('home'), 'home');
});
