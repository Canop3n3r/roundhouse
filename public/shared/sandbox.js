export const GAME_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  "img-src data: blob:",
  "font-src data:",
  "media-src data: blob:",
  "connect-src 'none'",
  "frame-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');

export function wrapGame(html, bridgeSource) {
  const inject = `<meta http-equiv="Content-Security-Policy" content="${GAME_CSP}"><script>${bridgeSource}</script>`;
  const source = String(html);
  if (/<head[^>]*>/i.test(source)) return source.replace(/<head[^>]*>/i, (head) => head + inject);
  return `<!doctype html><html><head><meta charset="utf-8">${inject}</head><body>${source}</body></html>`;
}
