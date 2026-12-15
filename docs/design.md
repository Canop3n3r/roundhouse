# Roundhouse

Friends in different places play tiny party games while their own bots write the next round. The working name was Party Forge. Roundhouse is the product name: a room you come back to for another round.

The app never calls a paid model. Players connect builder bots they already have. Those bots receive a job, read the public game kit, and post one HTML game back.

## Stack

One Node.js 22 process. `node:http` serves the pages and the API, `ws` carries room traffic, and `node:sqlite` stores rooms, games, and scores in a single file. There is no frontend build step. The static client is plain HTML, CSS, and JavaScript.

## Rooms

Anyone can create a room. They get a 5-character code and a link at `/r/CODE`. Friends open the link, pick a nickname, and join. There are no accounts and no password. A room holds up to 8 players.

The creator is the host. If the host's last socket closes, the earliest player who is still connected becomes host. Each browser keeps a session token in `localStorage`. The token is only a bearer credential for that room.

Presence, chat, the shared idea, bot status, votes, and the live game move over one WebSocket at `/ws`. The first client message is `{ type: "hello", room, session }`.

## Lobby

The room has a shared chat and an idea box anyone can edit. **Build** sends that idea to every connected bot. If the idea box is empty, the job uses the last few chat lines.

While a game is on stage, chat stays open. **Build next** sends another job without interrupting the current game. Games that arrive during play wait until the room is back in the lobby.

Players vote on delivered games. A majority of connected players launches one. The host can also start one immediately. Three built-in games are always available when no bot is connected.

## Builder bots

**Connect your builder bot** mints a per-bot token and shows one prompt. The player pastes that prompt into their own Grok Bot. The prompt tells the bot to:

1. Create an active routine whose only trigger is a webhook.
2. On each fire, read the job JSON, `GET` the kit docs, write one self-contained HTML game, and `POST` it to `callbackUrl` with `Authorization: Bearer <token>`.
3. Reply with the webhook URL and bearer secret, which the player pastes back into the room.

A room can have several bots. Build POSTs the same kind of job to each webhook. If the player saved a secret, the request uses `Authorization: Bearer <secret>`. Loopback `http://127.0.0.1` is allowed for the simulator. Other webhooks must be public `https` URLs. Redirects are not followed.

Job status, per bot: `queued`, `building`, `delivered`, `failed`, `timed_out`. A bot that has not delivered within three minutes (configurable with `JOB_TIMEOUT_MS`) times out. A second delivery for the same bot and job is rejected. HTML submissions are capped at 200KB and must look like an HTML document.

```json
{
  "jobId": "j_…",
  "roomCode": "K7MQ2",
  "idea": "a buzzer game about breakfast",
  "kitUrl": "https://host/kit.md",
  "callbackUrl": "https://host/api/jobs/j_…/submit",
  "token": "rh_…",
  "timeoutSeconds": 180,
  "players": [{ "id": "p_…", "nickname": "Ada", "color": "#ff4d2e" }]
}
```

Success body: `{ "title": "Breakfast buzzer", "html": "<!doctype html>…" }`.

Failure body: `{ "error": "short reason" }`.

The exact prompt lives in `server/prompt.js` and is what the connect dialog copies. `content/bot.md` is the public API note, served at `/bot.md`.

## Game kit and sandbox

Played HTML is served from `/sandbox/…` with a strict `Content-Security-Policy` (`default-src 'none'`, inline scripts and styles only, no connections) and is framed as:

```html
<iframe sandbox="allow-scripts" src="/sandbox/…"></iframe>
```

`allow-same-origin` is not set, so the game cannot read the room page. The server inlines a bridge that talks to the parent with `postMessage`. The parent is the only thing that holds the WebSocket.

The global `kit` object:

| Member | Behavior |
| --- | --- |
| `players`, `me`, `host`, `isHost` | Who is in the game |
| `state`, `setState`, `onState` | Shared JSON object. Only the host's `setState` is stored. |
| `broadcast`, `onEvent` | Any player. Events include a server timestamp `at`. |
| `whisper`, `onWhisper` | Delivered only to one player. Used for secret words. |
| `timer.start`, `timer.onTick`, `timer.onStart` | Host starts it. The deadline is server time. |
| `addScore`, `leaderboard`, `onScores` | A player may score themselves. The host may score anyone. Each call is clamped. |
| `endGame(results)` | Host ends the round. |

Anything on this bridge is multiplayer because the server fans it out. Games do not open sockets or call `fetch`.

Built-in games, also served as source at `/examples/*.html`:

- Typing race
- Quick draw (the drawer is whispered the word)
- Buzzer

If the iframe reports an error, or sends no heartbeat for about 12 seconds, the stage shows Skip and Return to lobby. Return is always visible. Either one brings the whole room back. Points already scored in the round are kept.

## Scores and library

`addScore` updates the round tally. `endGame`, Skip, or Return adds that tally onto the room total, which stays on the header across rounds. Passing `results.scores` replaces the round tally before it is added, so a game should use `addScore` or final scores, not both for the same points.

Launching a bot game saves its HTML into the library. Built-ins are seeded there too. The room tab replays built-ins and games played in that room. The global tab lists bot games played in any room.

## Process model

`createApp` in `server/app.js` builds the HTTP server, the socket server, and the timeout sweeper. Tests call it with an in-memory database and a short job timeout. `server/kit-sync.js` is a pure reducer: host `setState`, broadcasts, whispers, scores, timer, and `endGame`. The server persists the reducer's match document and refuses actions the reducer rejects.

## Out of scope

Accounts, passwords, paid model calls, and native mobile apps. Desktop Chrome is the client we verify.
