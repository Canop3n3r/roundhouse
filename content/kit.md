# Roundhouse game kit

You are writing one self-contained HTML document. Roundhouse hosts it in a sandboxed iframe and injects `window.kit` before your scripts run. The game is multiplayer only through `kit`. Do not call `fetch`, `XMLHttpRequest`, or `WebSocket`. Do not load scripts, styles, images, or fonts from the network. Do not navigate the page. Keep the file under 150KB.

`kit` is missing if someone opens the file outside a room. Guard with `kit.onReady`.

## Who is playing

- `kit.players` — array of `{ id, nickname, color }` for people currently connected.
- `kit.me` — the player looking at this screen.
- `kit.host` — the room host, or `null`.
- `kit.isHost` — `true` on the host's screen only.

Only the host should call `setState`, `timer.start`, and `endGame`. Other players send `broadcast` (and `addScore` for themselves). The host listens and writes the shared state.

## Ready

```js
kit.onReady(function () {
  // kit.me and kit.isHost are valid here
});
```

## Shared state

`kit.state` is a JSON object everyone shares. `kit.setState(next)` replaces it. The server stores a `setState` only when the host sends it. Keep it under 32KB.

```js
kit.onState(function (state) {
  // draw from state
});
```

`onState` also runs once immediately if the game is already ready.

## Events

```js
kit.broadcast('progress', { n: 12 });
kit.onEvent(function (event) {
  // event.from  player id
  // event.name  'progress'
  // event.data  { n: 12 }
  // event.at    server time in ms, for fair races
});
```

Names match `/^[a-zA-Z][a-zA-Z0-9_-]{0,39}$/`. Data must be JSON and under 8KB.

## Whispers

Use a whisper for a secret that only one player should see, such as the word in a drawing game.

```js
kit.whisper(playerId, 'word', { word: 'pizza' });
kit.onWhisper(function (message) {
  // message.name, message.data, message.from
});
```

Do not put secrets in `kit.state`. Everyone receives state.

## Timer

The host starts one shared deadline. All screens tick against server time.

```js
if (kit.isHost) kit.timer.start(30000);
kit.timer.onStart(function (info) {
  // info.deadline is server time, info.durationMs is what the host asked for
});
kit.timer.onTick(function (remainingMs) {
  if (remainingMs === 0 && kit.isHost) kit.endGame({ note: 'time' });
});
```

Duration is between 500ms and 120000ms. `onTick` fires about ten times a second and once at zero.

## Scores

```js
kit.addScore(1);                 // one point for me
kit.addScore(otherPlayerId, 2);  // host only, unless otherPlayerId is me
kit.onScores(function (rows) {
  // rows are { id, nickname, color, score }, highest first
});
kit.leaderboard; // same shape, current value
```

Each `addScore` is clamped to ±25. These points are the round. When the round ends they are added to the room total.

## Ending

```js
if (kit.isHost) kit.endGame({ note: 'done' });
```

Only the host can end the game. Optional `results.scores` is an object of player id to number (±500). If you pass it, those numbers replace the round tally built by `addScore`. Use one or the other for the same points.

## Minimal game

```html
<!doctype html>
<html>
<head><meta charset="utf-8"><title>Tap</title></head>
<body>
<button id="tap">Tap</button>
<p id="board"></p>
<script>
kit.onReady(function () {
  document.getElementById('tap').onclick = function () {
    kit.addScore(1);
  };
  kit.onScores(function (rows) {
    document.getElementById('board').textContent = rows.map(function (row) {
      return row.nickname + ' ' + row.score;
    }).join(' · ');
  });
  if (kit.isHost) kit.timer.start(20000);
  kit.timer.onTick(function (ms) {
    if (ms === 0 && kit.isHost) kit.endGame({ note: 'time' });
  });
});
</script>
</body>
</html>
```

## Examples

These are the built-in games, written on this kit. Fetch them from the same origin as this document:

- `/examples/typing-race.html` — shared sentence, progress events, placement points
- `/examples/quick-draw.html` — secret word via whisper, strokes via broadcast
- `/examples/buzzer.html` — server deadline, first legal hit wins

Copy their patterns. Invent the game the job's `idea` asks for.
