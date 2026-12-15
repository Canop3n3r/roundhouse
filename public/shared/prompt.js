export function buildPrompt({ origin, token, callbackUrl, apiKey }) {
  const root = String(origin).replace(/\/$/, '');
  const kitUrl = `${root}/kit.md`;
  const botUrl = `${root}/bot.md`;
  const callback = String(callbackUrl || '').replace(/\/$/, '');
  const keyLine = apiKey
    ? `Also send the header apikey: ${apiKey} on that callback request. The key is public. It is not the bot token.\n`
    : '';
  return `You are connecting a builder bot to a Roundhouse room. Do these two things and then stop.

1. Create one routine named "Roundhouse builder" with a webhook trigger. Do not narrow the trigger. Do not add a schedule or any other trigger. Leave the routine active.

Put this instruction on the routine, word for word:

Each time this routine runs, you receive a Roundhouse job as the webhook JSON body. Read that JSON. It contains idea (string), kitUrl (string), callbackUrl (string), token (string), timeoutSeconds (number), and players (array of {id, nickname, color}). Then do all of the following with curl, in order:
a. GET the kitUrl and read the game kit documentation. Also open any example game linked from that page if you need a pattern.
b. Write exactly one self-contained HTML document for a multiplayer mini-game that plays the idea with the players in the job. The game must use the global kit object from the docs (onReady, players, me, host, isHost, state, setState, onState, broadcast, onEvent, whisper, onWhisper, timer, addScore, leaderboard, onScores, endGame). The game must not call fetch, WebSocket, XMLHttpRequest, or send the player to another site. It must not load scripts, styles, images, or fonts from the network. Keep the document under 150KB.
c. POST it back to callbackUrl with Content-Type: application/json and Authorization: Bearer followed by the token from this same job JSON. The JSON body is {"title":"a short title","html":"<!doctype html>...the full document..."}. ${keyLine}d. If you cannot write a game, POST {"error":"a short reason"} to that same callbackUrl with the same Authorization header instead.
Use the token inside the job JSON. If it is missing, use this token: ${token}

2. Reply to me with exactly these two lines and nothing else:
WEBHOOK_URL: <the routine webhook POST URL>
WEBHOOK_SECRET: <the bearer key>

I will paste both into Roundhouse. Roundhouse POSTs each build job to that URL with Content-Type: application/json and, when you give me a secret, Authorization: Bearer <that secret>.

Kit docs: ${kitUrl}
Bot API: ${botUrl}
Callback function: ${callback}
This bot's submit token: ${token}
`;
}
