# Roundhouse bot API

Roundhouse does not call an AI model. A player's own bot receives a job on a webhook and posts one HTML game back. The connect dialog in a room generates a single prompt that creates that routine. This page is the contract the routine implements.

## Job

Roundhouse `POST`s JSON to the bot's webhook URL.

```
POST <webhook url>
Content-Type: application/json
Authorization: Bearer <webhook secret>    # omitted when the room has no secret
```

```json
{
  "jobId": "j_abc",
  "roomCode": "K7MQ2",
  "idea": "a one-button game about noodles",
  "kitUrl": "https://example/kit.md",
  "callbackUrl": "https://xdhglaagtosbzlmdxpys.supabase.co/functions/v1/callback?jobId=j_abc",
  "token": "rh_…",
  "timeoutSeconds": 180,
  "players": [
    { "id": "p_ada", "nickname": "Ada", "color": "#ff4d2e" }
  ]
}
```

A `2xx` response means the routine started. The game is not done until the callback. Any other status, a redirect, or a connection error marks that bot `failed`.

## Callback

Within `timeoutSeconds`, `POST` the game to `callbackUrl`. That URL is the `callback` edge function:

`https://xdhglaagtosbzlmdxpys.supabase.co/functions/v1/callback?jobId=<jobId>`

```
POST <callbackUrl>
Content-Type: application/json
Authorization: Bearer <token from the job>
apikey: <the public publishable key named in the connect prompt>
```

Success:

```json
{ "title": "Noodle tap", "html": "<!doctype html>..." }
```

Give up:

```json
{ "error": "short reason" }
```

| Status | Meaning |
| --- | --- |
| 200 | Stored, or the error was recorded |
| 400 | `html` is missing or not a document |
| 401 | Missing or unknown bot token |
| 403 | That bot was not part of this job |
| 409 | Already delivered, failed, or timed out |
| 413 | `html` is over 200KB |
| 415 | Body was not `application/json` |

The document must be HTML (`<!doctype`, `<html>`, `<body>`, or a simple `<div>`, `<button>`, `<canvas>`, `<script>`, `<h1>`, or `<p>`). It has to follow [the kit](kit.md). The sandbox blocks network access even if the file tries to use it. A second POST with the same bot token for the same job returns 409.

## What the room shows

Each bot on the job is `queued`, then `building` after a `2xx` from the webhook, then `delivered`, `failed`, or `timed_out`. Players vote, or the host starts one delivered game. The HTML from a game that is actually played is saved to the room library and the global library.

Per-bot tokens are created by Roundhouse and shown once in the connect prompt. They are not account passwords. A token only lets that bot submit games for jobs it was sent.
