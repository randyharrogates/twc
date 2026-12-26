// `npm run verify`: builds the app, serves the build on a free port, checks what
// the first page loads against budgets.json and walks the journeys on a desktop
// and a phone. See .claude/skills/verify/SKILL.md.
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, devices } from 'playwright';
import { build, preview } from 'vite';
import { findChromium } from './browser.mjs';
import { startFakeModel } from './fake-model.mjs';
import { JOURNEYS, check } from './journeys.mjs';
import { checkFirstLoad, checkReferences } from './static.mjs';

const root = fileURLToPath(new URL('../..', import.meta.url));
const shots = join(root, 'verify-shots');
const realFonts = process.argv.includes('--real-fonts');
const SCREENS = [
  ['desktop', { viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 }],
  ['phone', devices['iPhone 13']],
];
const failures = [];
const cleanups = [];

async function cleanUp() {
  while (cleanups.length) await cleanups.pop()().catch(() => {});
}

let stopping = false;
function stop(reason) {
  if (stopping) return;
  stopping = true;
  console.error(`\nverify: stopped by ${reason}, cleaning up`);
  cleanUp().finally(() => process.exit(130));
}

// Call again after starting Vite's server, whose own SIGTERM handler would exit
// before the cleanup here had finished.
function handleSignals() {
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    process.removeAllListeners(signal);
    process.on(signal, () => stop(signal));
  }
}
handleSignals();

// `npm run` puts a shell in between that does not always pass a signal on.
const parent = process.ppid;
setInterval(() => process.ppid !== parent && stop('the parent process going away'), 500).unref();

async function attempt(name, run) {
  const start = Date.now();
  try {
    await run();
    console.log(`  ok    ${name} (${((Date.now() - start) / 1000).toFixed(1)}s)`);
  } catch (error) {
    failures.push(`${name}: ${error.message.split('\n').slice(0, 6).join('\n    ')}`);
    console.log(`  FAIL  ${name}`);
  }
}

// Collects everything that is wrong on a page even when a journey gets through.
async function watch(context, page, origin, problems) {
  await context.exposeFunction('reportBlocked', (what) => problems.push(`blocked by CSP: ${what}`));
  await context.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', (e) =>
      window.reportBlocked(`${e.violatedDirective} ${e.blockedURI}`),
    );
  });
  await context.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (['127.0.0.1', 'data:', 'blob:'].includes(url.hostname || url.protocol)) return route.continue();
    if (['fonts.googleapis.com', 'fonts.gstatic.com'].includes(url.hostname)) {
      if (realFonts) return route.continue();
      return route.fulfill({ body: '', contentType: 'text/css' });
    }
    problems.push(`call to an outside host: ${url.origin}`);
    return route.abort();
  });
  page.on('pageerror', (e) => problems.push(`page error: ${e.message}`));
  page.on('crash', () => problems.push('page crashed'));
  page.on('console', (m) => {
    if (m.type() === 'error' && m.location().url.endsWith('.js')) problems.push(`console: ${m.text()}`);
  });
  page.on('response', (r) => {
    const url = r.url();
    if (r.status() >= 400) problems.push(`HTTP ${r.status()}: ${url}`);
    // The server answers a missing file with the page itself and status 200.
    if (url.startsWith(origin) && url.includes('/assets/') && r.headers()['content-type']?.includes('text/html')) {
      problems.push(`missing file: ${url}`);
    }
  });
}

async function journey(browser, app, model, [screen, options], [name, run]) {
  const context = await browser.newContext({ ...options, reducedMotion: 'reduce' });
  const problems = [];
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(10_000);
    await watch(context, page, app, problems);
    const shot = (label) => page.screenshot({ path: join(shots, `${screen}-${label}.png`) });
    try {
      await page.goto(app);
      await run({ page, context, shot, model, app, phone: screen === 'phone' });
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      check(overflow <= 0, `page scrolls sideways by ${overflow}px`);
    } catch (error) {
      await shot(`FAILED-${name.replaceAll(' ', '-')}`).catch(() => {});
      problems.unshift(error.message);
    }
    check(problems.length === 0, [...new Set(problems)].join('\n    '));
  } finally {
    await context.close();
  }
}

async function main() {
  const executablePath = findChromium();
  check(executablePath, 'No Chromium. Run: npx playwright install chromium');

  const work = await mkdtemp(join(tmpdir(), 'twc-verify-'));
  cleanups.push(() => rm(work, { recursive: true, force: true }));
  const dist = join(work, 'dist');
  await rm(shots, { recursive: true, force: true });
  await mkdir(shots);

  console.log('verify: building');
  await build({ root, logLevel: 'error', build: { outDir: dist, chunkSizeWarningLimit: 10_000 } });
  check(existsSync(join(dist, 'index.html')), 'build produced no index.html');

  const server = await preview({ root, logLevel: 'error', build: { outDir: dist }, preview: { host: '127.0.0.1', port: 0 } });
  cleanups.push(() => server.close());
  handleSignals();
  const app = `http://127.0.0.1:${server.httpServer.address().port}/twc/`;
  const model = await startFakeModel();
  cleanups.push(async () => model.close());

  await attempt('files the page points to exist', () => checkReferences(dist));
  await attempt('first load is within budgets.json', async () => {
    const budgets = JSON.parse(await readFile(new URL('./budgets.json', import.meta.url), 'utf8'));
    await checkFirstLoad(dist, budgets);
  });

  // Signals are handled above, so that one path closes everything.
  const browser = await chromium.launch({ executablePath, handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false });
  cleanups.push(() => browser.close());
  for (const screen of SCREENS) {
    for (const item of JOURNEYS) {
      await attempt(`${screen[0]}: ${item[0]}`, () => journey(browser, app, model, screen, item));
    }
  }
}

try {
  await main();
} catch (error) {
  failures.push(error.message);
} finally {
  await cleanUp();
}

if (failures.length) {
  console.error(`\nverify: FAILED (${failures.length})\n\n- ${failures.join('\n\n- ')}\n\nPictures: verify-shots/`);
  process.exit(1);
}
console.log('\nverify: passed. Pictures: verify-shots/');
