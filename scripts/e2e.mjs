import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { chromium } from 'playwright-core';
import { start } from '../server/app.js';

const chrome = process.env.CHROME_PATH || '/usr/bin/google-chrome';

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.listen(0, '127.0.0.1', () => {
      const port = probe.address().port;
      probe.close(() => resolve(port));
    });
    probe.on('error', reject);
  });
}

function waitForLine(child, pattern) {
  return new Promise((resolve, reject) => {
    let buffer = '';
    const onData = (chunk) => {
      buffer += chunk.toString();
      if (pattern.test(buffer)) {
        child.stdout.off('data', onData);
        resolve(buffer);
      }
    };
    child.stdout.on('data', onData);
    child.once('exit', (code) => reject(new Error(`simulator exited ${code}: ${buffer}`)));
  });
}

async function waitFor(fn, label, timeout = 15000) {
  const start = Date.now();
  let last = '';
  while (Date.now() - start < timeout) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (error) {
      last = error.message;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`${label} (${last})`);
}

const botPort = await freePort();
const app = await start({ port: 0, host: '127.0.0.1', dbPath: ':memory:' });
const simulator = spawn('bash', ['scripts/simulate-bot.sh', String(botPort)], { stdio: ['ignore', 'pipe', 'pipe'] });
let browser;
try {
  await waitForLine(simulator, /listening/);
  browser = await chromium.launch({
    executablePath: chrome,
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });
  const ada = await browser.newContext();
  const ben = await browser.newContext();
  const pageA = await ada.newPage();
  const pageB = await ben.newPage();
  pageA.setDefaultTimeout(10000);
  pageB.setDefaultTimeout(10000);

  await pageA.goto(app.url);
  await pageA.fill('#nick', 'Ada');
  await pageA.click('#create-room');
  await pageA.waitForURL(/\/r\/[A-Z0-9]{5}$/);
  const roomUrl = pageA.url();

  await pageB.goto(roomUrl);
  await pageB.fill('#join-nick', 'Ben');
  await pageB.click('#join-room');
  await pageA.waitForSelector('#presence');
  await waitFor(async () => (await pageA.locator('#presence').innerText()).includes('Ben'), 'Ben joins');
  await waitFor(async () => (await pageB.locator('#presence').innerText()).includes('Ada'), 'Ada is visible to Ben');

  await pageA.fill('#chat-text', "let's race noodles");
  await pageA.click('#chat-form button');
  await waitFor(async () => (await pageB.locator('#chat-log').innerText()).includes("let's race noodles"), 'chat arrives');

  await pageA.click('#builtin-typing-race');
  await pageA.waitForSelector('#game-frame');
  await pageB.waitForSelector('#game-frame');
  const builtinSrc = await pageA.locator('#game-frame').getAttribute('src');
  if (!builtinSrc.includes('/sandbox/builtins/typing-race')) throw new Error(`builtin src ${builtinSrc}`);
  await pageB.waitForFunction(() => {
    const frame = document.querySelector('#game-frame');
    return frame && frame.getAttribute('src') && frame.getAttribute('src').includes('typing-race');
  });

  await pageA.click('#return-lobby');
  await pageA.waitForSelector('#builtin-typing-race');
  await pageB.waitForSelector('#builtin-buzzer');

  await pageA.click('#connect-bot');
  await pageA.waitForSelector('#bot-prompt');
  const prompt = await pageA.locator('#bot-prompt').inputValue();
  if (!prompt.includes('WEBHOOK_URL:') || !prompt.includes('/kit.md')) throw new Error('prompt missing contract');
  await pageA.fill('#webhook-url', `http://127.0.0.1:${botPort}/hook`);
  await pageA.click('#save-bot');
  await pageA.waitForSelector('#connect-dialog', { state: 'hidden' });
  await waitFor(async () => /idle|building|queued/.test(await pageA.locator('#bot-list').innerText()), 'bot connected');

  await pageA.locator('#idea').click();
  await pageA.locator('#idea').fill('a one-button game about noodles');
  await pageA.click('#build');
  await pageA.waitForSelector('[data-submission]');
  await pageA.getByRole('button', { name: 'Play', exact: true }).click();
  await waitFor(async () => {
    const src = await pageA.locator('#game-frame').getAttribute('src');
    return src && src.includes('/sandbox/submissions/') ? src : null;
  }, 'Ada launches the bot game');
  const src = await waitFor(async () => {
    const value = await pageB.locator('#game-frame').getAttribute('src');
    return value && value.includes('/sandbox/submissions/') ? value : null;
  }, 'Ben sees the bot game');
  const played = await fetch(new URL(src, app.url));
  const html = await played.text();
  const title = await pageA.locator('#game-title').innerText();
  if (!html.includes('a one-button game about noodles')) {
    const h1At = html.indexOf('<h1');
    throw new Error(`served game is missing the idea\ntitle=${title}\nh1=${html.slice(h1At, h1At + 180)}`);
  }
  if (!html.includes('roundhouse-kit')) throw new Error('served game is missing the kit bridge');
  if (!played.headers.get('content-security-policy').includes("connect-src 'none'")) {
    throw new Error('sandbox CSP missing');
  }
  const frame = pageA.frameLocator('#game-frame');
  await frame.locator('#title').waitFor();
  if (!(await frame.locator('#title').innerText()).includes('a one-button game about noodles')) {
    throw new Error('game iframe did not show the idea');
  }
  await frame.locator('#score').click();
  await pageA.waitForSelector('#builtin-typing-race');
  console.log(`e2e ok ${roomUrl}`);
  console.log(`bot game ${src}`);
} finally {
  if (browser) await browser.close();
  simulator.kill();
  await app.close();
}
