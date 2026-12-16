# Roundhouse

Friends in different places play tiny party games in desktop Chrome. Anyone creates a room and shares a link. Players pitch what to play. Their own bots write the next mini-game while the current one is on stage.

Roundhouse does not call a paid AI model. A **Connect your builder bot** button shows one prompt. You paste it into your Grok Bot, paste the webhook URL and secret back, and Build POSTs a job to every bot in the room.

The short design is in [docs/design.md](docs/design.md). The kit contract is [public/kit.md](public/kit.md), served on Pages at `kit.md`. The callback contract is [public/bot.md](public/bot.md), served at `bot.md`.

The live app is [https://canop3n3r.github.io/roundhouse/](https://canop3n3r.github.io/roundhouse/). Invite links look like `https://canop3n3r.github.io/roundhouse/#/r/K7MQ2`. A request to `/r/CODE` is redirected onto that hash by `404.html`.

The Node, WebSocket, and SQLite server is preserved at the git tag `v0-node`. This tree has no app server of its own.

## How it runs

The browser is a static site. It talks to Supabase with the public publishable key in `public/config.js`. That key is public by design. The legacy anon JWT works as a client key too. Neither key can read bot webhook secrets or submit tokens: those columns live in tables with no grants and no policies for `anon`.

| Piece | Where |
| --- | --- |
| Rooms, chat, scores, library | Postgres, Realtime presence and broadcast |
| Kit sync | Host browser runs `public/shared/kit-sync.js` and writes the match |
| Bot tokens, webhooks, callbacks | Edge functions, service role only |
| Games | Sandboxed `srcdoc` iframe, `postMessage` bridge, strict CSP |

Whispers are encrypted to the target player before they are stored, so the shared feed does not contain the secret word.

## Apply the database and functions

This repo does not deploy Supabase. From a machine with the Supabase CLI logged in as a project admin:

```bash
supabase link --project-ref xdhglaagtosbzlmdxpys
supabase db push
supabase functions deploy connect-bot build callback
```

`supabase/config.toml` sets `verify_jwt = false` for every function. Deploy with that file so the setting is applied. If you deploy a function by itself, pass `--no-verify-jwt` as well.

**Functions that need `verify_jwt = false`:**

| Function | Why |
| --- | --- |
| `callback` | Builder bots send `Authorization: Bearer <submit token>`, not a Supabase user JWT. The function checks that token itself. Auth mode is `none`. |
| `connect-bot` | The static client sends the public publishable key on `apikey`. That key is not a user JWT. The function then checks the room session token. Auth mode is `publishable`. |
| `build` | Same as `connect-bot`. |

### Migration

- `supabase/migrations/20261215120000_roundhouse.sql`

### Edge functions

| Name | Entrypoint | Auth inside the function |
| --- | --- | --- |
| `connect-bot` | `supabase/functions/connect-bot/index.ts` | Publishable key, then room session |
| `build` | `supabase/functions/build/index.ts` | Publishable key, then room session |
| `callback` | `supabase/functions/callback/index.ts` | Bot submit token |

Callback URL, filled into each job and into the connect prompt:

`https://xdhglaagtosbzlmdxpys.supabase.co/functions/v1/callback?jobId=<job id>`

Kit and bot docs in that prompt:

- `https://canop3n3r.github.io/roundhouse/kit.md`
- `https://canop3n3r.github.io/roundhouse/bot.md`

Optional environment variable on the functions: `PUBLIC_ORIGIN` (default `https://canop3n3r.github.io/roundhouse`).

## Pages

`.github/workflows/pages.yml` publishes the `public/` directory from `main`. The repository has to be public before GitHub Pages will serve it on a free account. After the first workflow run, the site is `https://canop3n3r.github.io/roundhouse/`.

## Tests

```bash
npm test
```

`npm test` covers the kit reducer, token hashing, webhook URL checks, callback validation (including a bad document, a 200KB cap, and a 409 on a second delivery), the sandboxed kit bridge, and whisper encryption. It does not need Supabase.

## Simulator

`scripts/simulate-bot.sh` is the curl stand-in.

Post one sample game at a job the deployed callback already created:

```bash
scripts/simulate-bot.sh submit \
  'https://xdhglaagtosbzlmdxpys.supabase.co/functions/v1/callback?jobId=JOB' \
  'rh_TOKEN'
```

Or listen for jobs. The build function runs on Supabase, so it can call `http://127.0.0.1` only on that server, not on yours. Point the bot webhook at a public `https` URL that forwards to the listener:

```bash
scripts/simulate-bot.sh 8799
```

`http://127.0.0.1` and `http://localhost` are still accepted by the URL check, for the same rule as v0-node. Every other webhook must be public `https`. Redirects are not followed.

## Connect a builder bot

In the room, press **Connect your builder bot**. Copy the prompt. It already contains this room's Pages origin, the callback function URL, and this bot's token. Paste it into your Grok Bot as one message. The bot should reply with:

```
WEBHOOK_URL: …
WEBHOOK_SECRET: …
```

Paste both into the dialog. The secret can be the raw bearer key or the full `Authorization: Bearer …` header. The prompt tells the routine to send the public `apikey` header on the callback as well as the bot token.

On Build, every connected bot is `queued`, then `building` after its webhook returns 2xx, then `delivered`, `failed`, or `timed out` after three minutes. Players vote, or the host presses Play. During a game, Build next sends another job without closing the one on stage.

## Job and callback

`POST` to the webhook:

```json
{
  "jobId": "j_…",
  "roomCode": "K7MQ2",
  "idea": "a one-button game about noodles",
  "kitUrl": "https://canop3n3r.github.io/roundhouse/kit.md",
  "callbackUrl": "https://xdhglaagtosbzlmdxpys.supabase.co/functions/v1/callback?jobId=j_…",
  "token": "rh_…",
  "timeoutSeconds": 180,
  "players": [{ "id": "p_…", "nickname": "Ada", "color": "#ff4d2e" }]
}
```

If you saved a secret, the request includes `Authorization: Bearer <secret>`.

Callback, within the timeout:

```
POST <callbackUrl>
Authorization: Bearer <token>
apikey: <public publishable key>
Content-Type: application/json

{"title":"Noodle tap","html":"<!doctype html>…"}
```

Or `{"error":"short reason"}`. HTML is limited to 200KB and has to be an HTML document. A second delivery for the same bot and job returns 409. The wrong token returns 401. A token for some other bot returns 403.

## Built-in games

Typing race, Quick draw, and Buzzer live in `public/examples/` and on Pages at `examples/*.html`. They use the same `kit` object a bot game uses. Scores from `addScore` carry onto the room total when the round ends. A bot game is published for every player as soon as it is delivered, on the Everywhere tab and on Built games after sign-in. Sign-in keeps the nickname and the builder bot's webhook across visits.
