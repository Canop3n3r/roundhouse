#!/usr/bin/env bash
# Stand-in for a Grok Bot webhook routine.
#
# Listen for jobs the deployed build function can reach (a public https webhook
# that forwards here, or http://127.0.0.1 only if build is running on this machine):
#   scripts/simulate-bot.sh [port]
#
# Post one sample game straight at the deployed callback, with no webhook of your own:
#   scripts/simulate-bot.sh submit 'https://xdhglaagtosbzlmdxpys.supabase.co/functions/v1/callback?jobId=JOB' 'rh_TOKEN' ['idea']
set -euo pipefail

APIKEY="${ROUNDHOUSE_APIKEY:-sb_publishable_TlFdq-IQyb0IMopyzS_pOA_1etia9CT}"

if [[ "${1:-}" == "submit" ]]; then
  CALLBACK="${2:?callback URL}"
  TOKEN="${3:?bot submit token}"
  IDEA="${4:-a one-button game about noodles}"
  HTML=$(IDEA="$IDEA" python3 - << 'PY'
import html, os
idea = html.escape(os.environ.get("IDEA", "a party game")[:180])
page = """<!doctype html>
<html>
<head><meta charset="utf-8"><title>Simulated round</title>
<style>
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #14110e; color: #f6efe4; font-family: Georgia, serif; }
  main { text-align: center; max-width: 36rem; padding: 2rem; }
  button { font-size: 1.3rem; padding: 0.8rem 1.4rem; background: #ff4d2e; color: white; border: 0; border-radius: 999px; }
</style>
</head>
<body>
<main>
  <p>Simulated bot game</p>
  <h1 id="title">IDEA_TEXT</h1>
  <p id="who"></p>
  <button id="score" type="button">I was here</button>
</main>
<script>
kit.onReady(function () {
  var me = kit.me;
  document.getElementById('who').textContent = me ? ('You are ' + me.nickname) : '';
  document.getElementById('score').onclick = function () {
    kit.addScore(1);
    if (kit.isHost) kit.endGame({ note: 'simulated round' });
  };
});
</script>
</body>
</html>"""
print(page.replace("IDEA_TEXT", idea))
PY
)
  payload=$(HTML="$HTML" python3 -c 'import json,os; print(json.dumps({"title":"Simulated round","html":os.environ["HTML"]}))')
  curl -sS -X POST "$CALLBACK" \
    -H "Authorization: Bearer $TOKEN" \
    -H "apikey: $APIKEY" \
    -H "Content-Type: application/json" \
    --data-binary "$payload"
  echo
  exit 0
fi

PORT="${1:-8799}"
export SIM_APIKEY="$APIKEY"
exec python3 - "$PORT" << 'PY'
import json, os, subprocess, sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

port = int(sys.argv[1])
apikey = os.environ.get("SIM_APIKEY", "")

PAGE = """<!doctype html>
<html>
<head><meta charset="utf-8"><title>Simulated round</title>
<style>
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #14110e; color: #f6efe4; font-family: Georgia, serif; }
  main { text-align: center; max-width: 36rem; padding: 2rem; }
  button { font-size: 1.3rem; padding: 0.8rem 1.4rem; background: #ff4d2e; color: white; border: 0; border-radius: 999px; }
</style>
</head>
<body>
<main>
  <p>Simulated bot game</p>
  <h1 id="title">IDEA_TEXT</h1>
  <p id="who"></p>
  <button id="score" type="button">I was here</button>
</main>
<script>
kit.onReady(function () {
  var me = kit.me;
  document.getElementById('who').textContent = me ? ('You are ' + me.nickname) : '';
  document.getElementById('score').onclick = function () {
    kit.addScore(1);
    if (kit.isHost) kit.endGame({ note: 'simulated round' });
  };
});
</script>
</body>
</html>
"""

class Handler(BaseHTTPRequestHandler):
    def do_POST(self):
        length = int(self.headers.get('Content-Length', '0'))
        job = json.loads(self.rfile.read(length).decode('utf-8'))
        idea = str(job.get('idea') or 'a party game')[:180]
        safe = idea.replace('&', '&amp;').replace('<', '&lt;').replace('>', '&gt;')
        html = PAGE.replace('IDEA_TEXT', safe)
        payload = json.dumps({"title": "Simulated round", "html": html})
        token = str(job.get('token') or '')
        callback = str(job.get('callbackUrl') or '')
        print(f"job {job.get('jobId')} -> {callback}", flush=True)
        cmd = [
            'curl', '-sS', '-X', 'POST', callback,
            '-H', f'Authorization: Bearer {token}',
            '-H', 'Content-Type: application/json',
            '--data-binary', '@-',
        ]
        if apikey:
            cmd[5:5] = ['-H', f'apikey: {apikey}']
        result = subprocess.run(cmd, input=payload.encode('utf-8'), capture_output=True)
        sys.stderr.write(result.stderr.decode('utf-8', 'replace'))
        body = result.stdout or b'{}'
        self.send_response(200 if result.returncode == 0 else 502)
        self.send_header('Content-Type', 'application/json')
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, fmt, *args):
        sys.stderr.write("%s\n" % (fmt % args))

print(f"listening on {port}", flush=True)
ThreadingHTTPServer(('127.0.0.1', port), Handler).serve_forever()
PY
