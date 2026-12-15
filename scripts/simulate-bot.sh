#!/usr/bin/env bash
# Local stand-in for a Grok Bot webhook routine.
# Listens for a Roundhouse job, then curls a tiny kit game back to callbackUrl.
# Usage: scripts/simulate-bot.sh [port]
set -euo pipefail
PORT="${1:-8799}"
exec python3 - "$PORT" << 'PY'
import json, subprocess, sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

port = int(sys.argv[1])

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
        result = subprocess.run(
            [
                'curl', '-sS', '-X', 'POST', callback,
                '-H', f'Authorization: Bearer {token}',
                '-H', 'Content-Type: application/json',
                '--data-binary', '@-',
            ],
            input=payload.encode('utf-8'),
            capture_output=True,
        )
        sys.stderr.write(result.stderr.decode('utf-8', 'replace'))
        ok = result.returncode == 0
        body = result.stdout or b'{}'
        self.send_response(200 if ok else 502)
        self.send_header('Content-Type', 'application/json')
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, fmt, *args):
        sys.stderr.write("%s\n" % (fmt % args))

print(f"listening on {port}", flush=True)
ThreadingHTTPServer(('127.0.0.1', port), Handler).serve_forever()
PY
