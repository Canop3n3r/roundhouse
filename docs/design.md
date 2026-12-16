# Roundhouse

Friends in different places play tiny party games while their own bots write the next round. The working name was Party Forge. Roundhouse is the product name: a room you come back to for another round.

The app never calls a paid model. Players connect builder bots they already have. Those bots receive a job, read the public game kit, and post one HTML game back.

## Stack

The client is static HTML, CSS, and JavaScript on GitHub Pages. There is no app server. Rooms, chat, scores, and the library live in Postgres. Supabase Realtime carries presence, host-authoritative kit actions, and a public broadcast when a row changes. Three Deno edge functions mint bot tokens, POST build jobs, and accept callbacks. The original Node, WebSocket, and SQLite process is the git tag `v0-node`.

## Rooms

A player creates an account with a nickname and a password. The browser keeps a sign-in token, so the same person and their builder bot come back on the next visit. Signing in on another browser uses the same nickname and password. They get a 5-character room code and a link at `#/r/CODE` (GitHub Pages also redirects a `/r/CODE` path onto that hash). A signed-in friend opens the link and joins as themselves. A room holds up to 8 players.

The creator is the host. If the host leaves, or their browser has not checked in for 45 seconds, the earliest player who is still present becomes host. Each browser keeps a session token in `localStorage`. The token is only a bearer credential for that room.

Presence, chat, the shared idea, votes, and the live game move over one Realtime channel, `room:CODE`. The host's browser runs the kit reducer and is the only client allowed to store match state. Bot status and delivered games arrive as Postgres changes, and the edge functions also broadcast a ping on that channel.

## Lobby

The room has a shared chat and an idea box anyone can edit. **Build** sends that idea to every connected bot. If the idea box is empty, the job uses the last few chat lines.

While a game is on stage, chat stays open. **Build next** sends another job without interrupting the current game. Games that arrive during play wait until the room is back in the lobby.

Players vote on delivered games. A majority of connected players launches one. The host can also start one immediately. Three built-in games are always available when no bot is connected.

## Builder bots

**Connect your builder bot** mints a per-bot token and shows one prompt. The player pastes that prompt into their own Grok Bot. The prompt tells the bot to:

1. Create an active routine whose only trigger is a webhook.
2. On each fire, read the job JSON, `GET` the kit docs, write one self-contained HTML game, and `POST` it to `callbackUrl` with `Authorization: Bearer <token>`.
3. Reply with the webhook URL and bearer secret, which the player pastes back into the room.

A room can have several bots. The webhook URL and secret are stored on the player's account as well as on the room bot, so the next room they enter already has that bot connected. Build POSTs the same kind of job to each webhook. If the player saved a secret, the request uses `Authorization: Bearer <secret>`. Loopback `http://127.0.0.1` is allowed for the simulator. Other webhooks must be public `https` URLs. Redirects are not followed.

Job status, per bot: `queued`, `building`, `delivered`, `failed`, `timed_out`. A bot that has not delivered within three minutes times out. A second delivery for the same bot and job is rejected. HTML submissions are capped at 200KB and must look like an HTML document.

```json
{
  "jobId": "j_…",
  "roomCode": "K7MQ2",
  "idea": "a buzzer game about breakfast",
  "kitUrl": "https://host/kit.md",
  "callbackUrl": "https://PROJECT.supabase.co/functions/v1/callback?jobId=j_…",
  "token": "rh_…",
  "timeoutSeconds": 180,
  "players": [{ "id": "p_…", "nickname": "Ada", "color": "#ff4d2e" }]
}
```

Success body: `{ "title": "Breakfast buzzer", "html": "<!doctype html>…" }`.

Failure body: `{ "error": "short reason" }`.

The exact prompt lives in `public/shared/prompt.js` and is what the connect dialog copies. `public/bot.md` is the public API note, served at `bot.md`.

## Game kit and sandbox

Played HTML is wrapped in the parent page and framed as:

```html
<iframe sandbox="allow-scripts" srcdoc="…"></iframe>
```

The wrapper adds a strict `Content-Security-Policy` (`default-src 'none'`, inline scripts and styles only, no connections). `allow-same-origin` is not set, so the game cannot read the room page. The parent inlines a bridge that talks only with `postMessage`. The parent is the only thing that holds the Realtime channel. Whispers are encrypted to the target player's key before they are written, so the shared feed does not contain the secret.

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

Anything on this bridge is multiplayer because the host fans it out on the room channel. Games do not open sockets or call `fetch`.

Built-in games, also served as source at `examples/*.html`:

- Typing race
- Quick draw (the drawer is whispered the word)
- Buzzer

If the iframe reports an error, or sends no heartbeat for about 12 seconds, the stage shows Skip and Return to lobby. Return is always visible. Either one brings the whole room back. Points already scored in the round are kept.

## Scores and library

`addScore` updates the round tally. `endGame`, Skip, or Return adds that tally onto the room total, which stays on the header across rounds. Passing `results.scores` replaces the round tally before it is added, so a game should use `addScore` or final scores, not both for the same points.

A delivered bot game is published to the library immediately, before anyone plays it. Built-ins are seeded there too. The room tab lists built-ins and games from that room. The Everywhere tab, and Built games on the signed-in home screen, list bot games from every room. Any signed-in player can open one, including someone who was not in the room that built it.

## Process model

`public/shared/kit-sync.js` is the pure reducer: host `setState`, broadcasts, whispers, scores, timer, and `endGame`. The host applies it and `save_match` stores the document. Postgres refuses that write from anyone but the current host's session. Unit tests cover the reducer, token and HTML checks, the kit bridge, and whisper encryption. `scripts/simulate-bot.sh submit` posts a sample game at the deployed callback.

## Out of scope

Paid model calls and native mobile apps. Desktop Chrome is the client we verify. Passwords are hashed in Postgres and are not stored in the browser.
