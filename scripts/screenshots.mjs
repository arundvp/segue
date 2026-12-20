import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = fileURLToPath(new URL('..', import.meta.url));
const outDir = join(root, 'docs', 'screenshots');
const docsDir = join(root, 'docs');
const accessCode = 'segue-demo';

function dotEnv(name) {
  const path = join(root, '.env');
  if (!existsSync(path)) return '';
  for (const line of readFileSync(path, 'utf8').split(/\r?\n/)) {
    const match = /^\s*([^#=\s]+)\s*=\s*(.*)\s*$/.exec(line);
    if (match && match[1] === name) return match[2].replace(/^['"]|['"]$/g, '');
  }
  return '';
}

function apiKeyFromEnv() {
  if (Object.prototype.hasOwnProperty.call(process.env, 'FIREWORKS_API_KEY')) {
    return process.env.FIREWORKS_API_KEY ?? '';
  }
  return dotEnv('FIREWORKS_API_KEY');
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

async function startServer(apiKey) {
  const port = await freePort();
  const child = spawn(process.execPath, ['--experimental-strip-types', 'server/index.ts'], {
    cwd: root,
    env: {
      ...process.env,
      NODE_ENV: 'production',
      PORT: String(port),
      ACCESS_CODE: accessCode,
      FIREWORKS_API_KEY: apiKey,
      SPEECH_SOURCE: 'chrome',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', (chunk) => { stderr += String(chunk); });
  const base = 'http://127.0.0.1:' + port;
  for (let i = 0; i < 80; i += 1) {
    try {
      const response = await fetch(base + '/healthz');
      if (response.ok) return { child, base };
    } catch {
      // Server is still starting.
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  child.kill();
  throw new Error('Server did not start: ' + stderr);
}

const fakeSpeech = () => {
  window.__fakeResults = [];
  window.webkitSpeechRecognition = class {
    constructor() {
      window.__rec = this;
      window.__fakeResults = [];
    }
    start() {
      if (this.onstart) this.onstart();
    }
    stop() {}
  };
  window.SpeechRecognition = window.webkitSpeechRecognition;
  window.emitSpeech = (text) => {
    const result = Object.assign([{ transcript: text }], { isFinal: true });
    window.__fakeResults.push(result);
    if (window.__rec && window.__rec.onresult) {
      window.__rec.onresult({ results: window.__fakeResults, resultIndex: window.__fakeResults.length - 1 });
    }
  };
};

const words = (count, prefix = 'word') =>
  Array.from({ length: count }, (_, index) => prefix + index).join(' ');

const filler = 'alpha beta gamma delta epsilon zeta eta theta';
const filler2 = 'iota kappa lambda mu nu xi omicron pi';

const shortScript = [
  '* Last quarter our onboarding took nine days, and every team knew that was too slow.',
  'The support team wrote down every step a new customer had to take.',
  'They found three forms that asked for the same company details.',
  '* We cut the steps from fourteen to five and the time from nine days to two.',
  'Next quarter we want to bring it under one day for every customer.',
].join('\n');

const bridgeScript = [
  'Last quarter our onboarding took nine days, and every team knew that was too slow.',
  '* The support team wrote down every step a new customer had to take today.',
].join('\n');

const p4Base = 'We cut the steps from fourteen to five and the time from nine days to two';
const p5Base = 'Next quarter we want to bring it under one day and keep the handover clear for every team that joins';
const p4Short = 'We cut steps fourteen to five and nine days to two';
const p5Short = 'Next quarter bring it under one day clear team';
const catchUpScript = [
  'Last quarter our onboarding took nine days and every team knew that was too slow.',
  'amber bison cedar dune ember fjord grove harbor ivory jasper kelp lantern meadow nectar olive prairie quartz river summit timber',
  'upland valley willow xenon yarrow zephyr cobalt granite orbit prism quiver ripple sable tundra umber vivid whisker yellow zenith',
  p4Base,
  'Next quarter we bring it under one day and clear every team',
].join('\n');

const dropScript = [
  '* ' + words(10, 'opening'),
  '* ' + words(8, 'second'),
  '* ' + words(8, 'third'),
  ...Array.from({ length: 9 }, (_, index) => '* ' + words(8, 'must' + index)),
  words(15, 'optional'),
].join('\n');

const mustSayScript = [
  '* ' + words(8, 'saidone'),
  '* ' + words(8, 'saidtwo'),
  words(8, 'saidthree'),
].join('\n');

const rejectScript = [
  '* ' + 'amber bison cedar dune ember fjord grove harbor ivory jasper kelp lantern meadow nectar olive prairie quartz river summit timber upland valley willow xenon yarrow zephyr'.split(' ').join(' '),
  '* ' + 'amber bison cedar dune ember fjord grove harbor ivory jasper kelp lantern meadow nectar olive prairie quartz river summit timber upland valley willow xenon yarrow zephyr'.split(' ').join(' '),
  '* We do not remove the security check from the flow today at all ever.',
].join('\n');

const finishScript = [
  '* ' + words(8, 'finishone'),
  words(8, 'finishtwo'),
  '* ' + words(8, 'finishthree'),
].join('\n');

const microphoneScript = '* ' + words(10, 'microphone');

const railScript = [
  '* ' + words(10, 'railfirst'),
  '* ' + words(80, 'railsecond'),
  words(30, 'railoptionalone'),
  words(30, 'railoptionaltwo'),
].join('\n');

const captions = [];
let recorded = false;

function caption(file, text, usesModel) {
  const suffix = usesModel && recorded ? ' (recorded response)' : '';
  captions.push({ file, text: text + suffix });
}

async function login(page, base) {
  await page.goto(base);
  await page.waitForFunction(() => !document.getElementById('access-gate').hidden);
  await page.locator('#access-code').fill(accessCode);
  await page.locator('#access-submit').click();
  await page.waitForFunction(() => document.getElementById('access-gate').hidden);
}

async function openSetup(page, base) {
  await page.goto(base);
  await page.waitForFunction(() =>
    document.getElementById('access-gate').hidden && !document.getElementById('setup-screen').hidden);
}

async function pasteScript(page, text) {
  await page.evaluate((value) => {
    const row = document.querySelector('.point-text');
    const data = new DataTransfer();
    data.setData('text/plain', value);
    row.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  }, text);
}

async function startSession(page, base, scriptText, minutes) {
  await openSetup(page, base);
  await pasteScript(page, scriptText);
  await page.locator('#minutes').fill(String(minutes));
  await page.waitForFunction(() => document.getElementById('mic-status')?.textContent === 'Microphone ready', null, { timeout: 5000 });
  await page.locator('#start').click();
  await page.waitForFunction(() =>
    !document.getElementById('live-screen').hidden && window.__rec && typeof window.__rec.onresult === 'function');
  await page.waitForTimeout(120);
}

async function emit(page, text) {
  await page.evaluate((value) => window.emitSpeech(value), text);
  await page.waitForTimeout(120);
}

async function emitSlowly(page, text) {
  const words = text.split(/\s+/).filter(Boolean);
  for (let index = 0; index < words.length; index += 2) {
    await emit(page, words.slice(index, index + 2).join(' '));
    await page.waitForTimeout(2100);
  }
}

async function screenshot(page, file) {
  await page.screenshot({ path: join(outDir, file) });
}

async function checkRailLayout(page, label) {
  const layout = await page.evaluate(() => {
    const rail = document.querySelector('.live-rail');
    const must = document.getElementById('must-card');
    const dropped = document.getElementById('dropped-card');
    const activity = document.getElementById('activity-card');
    const railRect = rail.getBoundingClientRect();
    const mustRect = must.getBoundingClientRect();
    const droppedRect = dropped.getBoundingClientRect();
    const activityRect = activity.getBoundingClientRect();
    return {
      mustFull: must.scrollHeight <= must.clientHeight + 1,
      droppedFull: dropped.scrollHeight <= dropped.clientHeight + 1,
      mustInside: mustRect.bottom <= railRect.bottom + 1,
      droppedInside: droppedRect.bottom <= railRect.bottom + 1,
      activityInside: activityRect.bottom <= railRect.bottom + 1,
    };
  });
  if (!layout.mustFull || !layout.droppedFull || !layout.mustInside || !layout.droppedInside || !layout.activityInside) {
    throw new Error(label + ' failed at 1920x1020: ' + JSON.stringify(layout));
  }
}

async function main() {
  if (!existsSync(join(root, 'dist', 'index.html'))) {
    throw new Error('dist/index.html is missing; run npm run build first');
  }
  mkdirSync(outDir, { recursive: true });
  mkdirSync(docsDir, { recursive: true });
  const apiKey = apiKeyFromEnv();
  recorded = !apiKey;
  const { child, base } = await startServer(apiKey);
  const browser = await chromium.launch({
    channel: 'chrome',
    args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
  });
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
    const page = await context.newPage();
    await page.addInitScript(fakeSpeech);

    let recordedMode = 'none';
    if (recorded) {
      await page.route('**/plan', async (route) => {
        const body = JSON.parse(route.request().postData() || '{}');
        const prompt = typeof body.prompt === 'string' ? body.prompt : '';
        if (prompt.includes('You write one bridge sentence')) {
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              text: 'That tangent brings us back to the onboarding story.',
              model: 'recorded-model', ttftMs: 12, totalMs: 24, outputTokens: 9,
            }),
          });
          return;
        }
        if (recordedMode === 'catchup-ok') {
          const entries = [...prompt.matchAll(/^([A-Za-z0-9_-]+)\s*\|\s*max\s+(\d+)\s+words\s*\|\s*(.*)$/gm)];
          const lines = entries.map(([, id, cap, text]) => {
            if (id === 'p4') return 'p4| ' + p4Short;
            if (id === 'p5') return 'p5| ' + p5Short;
            return id + '| ' + text.split(/\s+/).slice(0, Number(cap)).join(' ');
          });
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              text: lines.join('\n'),
              model: 'recorded-model', ttftMs: 14, totalMs: 30, outputTokens: 24,
            }),
          });
          return;
        }
        if (recordedMode === 'catchup-reject') {
          const entries = [...prompt.matchAll(/^([A-Za-z0-9_-]+)\s*\|\s*max\s+(\d+)\s+words\s*\|\s*(.*)$/gm)];
          const lines = entries.map(([, id, cap, text]) => {
            if (id === 'p3') return 'p3| We remove the security check from the flow today.';
            return id + '| ' + text.split(/\s+/).slice(0, Number(cap) + 1).join(' ');
          });
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              text: lines.join('\n'),
              model: 'recorded-model', ttftMs: 10, totalMs: 22, outputTokens: 28,
            }),
          });
          return;
        }
        const pointLine = /^([A-Za-z0-9_-]+)\s*\|/m.exec(prompt);
        const pointId = pointLine ? pointLine[1] : 'p3';
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            text: pointId + '| We remove the security check today at all.',
            model: 'recorded-model', ttftMs: 10, totalMs: 22, outputTokens: 12,
          }),
        });
      });
    }

    // 01 access code prompt
    await page.goto(base);
    await page.waitForFunction(() => !document.getElementById('access-gate').hidden);
    await screenshot(page, '01-access-code.png');
    caption('01-access-code.png', 'The speaker opens Segue and is asked for the access code; Segue shows the private-preview gate.', false);
    await page.locator('#access-code').fill(accessCode);
    await page.locator('#access-submit').click();
    await page.waitForFunction(() => document.getElementById('access-gate').hidden);

    // 02 setup with two starred points
    await openSetup(page, base);
    await pasteScript(page, shortScript);
    await page.waitForTimeout(500);
    await screenshot(page, '02-setup.png');
    caption('02-setup.png', 'The speaker pastes five points and stars two must-say lines; Segue shows the point count, must-say count and word estimate.', false);

    // 03 live and on script
    await startSession(page, base, shortScript, 3);
    await emit(page, 'Last quarter our onboarding took nine days and every team knew that was too slow.');
    await page.waitForFunction(() => document.getElementById('activity-list').innerText.includes('Point 1 said'));
    await screenshot(page, '03-live-on-script.png');
    caption('03-live-on-script.png', 'The speaker reads point 1 on script; Segue marks it said and moves the reading column on to point 2.', false);

    // 04 off script with a bridge card
    recordedMode = 'bridge';
    for (let attempt = 0; attempt < (recorded ? 1 : 3); attempt += 1) {
      await startSession(page, base, bridgeScript, 3);
      await emit(page, 'Last quarter our onboarding took nine days and every team knew that was too slow.');
      await page.waitForFunction(() => document.getElementById('activity-list').innerText.includes('Point 1 said'));
      await emit(page, 'zebra yak quokka narwhal platypus pangolin');
      await page.waitForFunction(() => document.getElementById('activity-list').innerText.includes('You went off script'));
      await page.waitForTimeout(3200);
      await emit(page, 'wombat');
      try {
        await page.waitForFunction(() => !document.getElementById('bridge-card').hidden, null, { timeout: recorded ? 3000 : 12000 });
        break;
      } catch (error) {
        if (attempt === (recorded ? 0 : 2)) throw error;
      }
    }
    await screenshot(page, '04-off-script-bridge.png');
    caption('04-off-script-bridge.png', 'The speaker drifts off script; 1.5 seconds after the fourth non-common miss Segue shows a bridge sentence back to point 2.', true);

    // 05 catch-up with a shortened line
    recordedMode = 'catchup-ok';
    for (let attempt = 0; attempt < (recorded ? 1 : 3); attempt += 1) {
      await startSession(page, base, catchUpScript, 1);
      await emitSlowly(page, 'Last quarter our onboarding took nine days and every team knew that');
      try {
        await page.waitForFunction(() =>
          document.getElementById('reading-track').innerText.includes('Shortened to fit'), null,
          { timeout: recorded ? 3000 : 6000 });
        break;
      } catch (error) {
        if (attempt === (recorded ? 0 : 2)) throw error;
      }
    }
    await screenshot(page, '05-catch-up-shortened.png');
    caption('05-catch-up-shortened.png', 'The speaker is behind the measured pace; Segue accepts a verified catch-up rewrite and tags a line Shortened to fit.', true);

    // 06 dropped line
    recordedMode = 'none';
    await startSession(page, base, dropScript, 1);
    await emitSlowly(page, words(10, 'opening'));
    await page.waitForFunction(() => document.querySelectorAll('#dropped-list .dropped-item').length > 0);
    await screenshot(page, '06-dropped-line.png');
    caption('06-dropped-line.png', 'The speaker is behind pace; Segue drops an optional point to fit the time and explains the drop in the Dropped rail card.', false);

    // 07 must-say chip turning to said
    recordedMode = 'none';
    await startSession(page, base, mustSayScript, 3);
    await emit(page, words(8, 'saidone'));
    await emit(page, words(8, 'saidtwo'));
    await page.waitForFunction(() => document.querySelectorAll('#must-list .must-item[data-state="said"]').length === 2);
    await screenshot(page, '07-must-say-said.png');
    caption('07-must-say-said.png', 'The speaker finishes both must-say points; Segue changes both chips to Said at 0:00 and advances to the next point.', false);

    // 08 rewrite rejected in the Activity log
    recordedMode = 'catchup-reject';
    await startSession(page, base, rejectScript, 1);
    await emitSlowly(page, 'amber bison cedar dune ember fjord grove harbor ivory jasper');
    await page.waitForFunction(() => document.getElementById('activity-list').innerText.includes('Rewrite rejected: it lost the word'), null, { timeout: recorded ? 5000 : 9000 });
    await screenshot(page, '08-rewrite-rejected.png');
    caption('08-rewrite-rejected.png', 'The speaker is over budget; Segue rejects a catch-up rewrite that lost the word not and logs the reason in Activity.', true);

    // 09 finish summary
    recordedMode = 'none';
    await startSession(page, base, finishScript, 3);
    await emit(page, words(8, 'finishone'));
    await emit(page, words(8, 'finishtwo'));
    await emit(page, words(8, 'finishthree'));
    await page.waitForFunction(() => !document.getElementById('finished-actions').hidden);
    await screenshot(page, '09-finish-summary.png');
    caption('09-finish-summary.png', 'The speaker covers every point; Segue stops listening and replaces the controls with the Finished summary, Run again and Edit script.', false);

    // 10 microphone blocked
    recordedMode = 'none';
    await startSession(page, base, microphoneScript, 3);
    await page.evaluate(() => window.__rec.onerror({ error: 'not-allowed' }));
    await page.waitForFunction(() => document.getElementById('error').textContent.includes('Microphone permission was blocked'));
    await screenshot(page, '10-microphone-blocked.png');
    caption('10-microphone-blocked.png', 'The speaker starts a session and Chrome blocks the microphone; Segue shows an actionable permission error.', false);

    // 11 full Must say and Dropped rail cards at 1920x1020
    await page.setViewportSize({ width: 1920, height: 1020 });
    recordedMode = 'none';
    await startSession(page, base, railScript, 0.5);
    await emitSlowly(page, words(10, 'railfirst'));
    await page.waitForFunction(() =>
      document.querySelectorAll('#dropped-list .dropped-item').length === 2 &&
      document.querySelectorAll('#must-list .must-item').length === 2, null, { timeout: 12000 });
    await checkRailLayout(page, 'Live rail layout');
    await screenshot(page, '11-rail-must-say-dropped.png');
    caption('11-rail-must-say-dropped.png', 'At 1920×1020, two must-say points stay fully visible while two optional points are dropped into the rail and Activity takes the remaining space.', false);
    await emit(page, words(80, 'railsecond'));
    await page.waitForFunction(() => !document.getElementById('finished-actions').hidden);
    await checkRailLayout(page, 'Finish rail layout');

    const markdown = [
      '# Screenshots',
      '',
      'Generated with `npm run screenshots` by driving the real app with a scripted speech source at 1440×900. ' +
        (recorded
          ? 'Model-driven states use recorded responses; those captions say so.'
          : 'Model-driven states use live Fireworks calls with model `auto`.'),
      '',
      ...captions.flatMap(({ file, text }) => [`## ${file}`, '', `![${text}](screenshots/${file})`, '', text, '']),
    ].join('\n');
    writeFileSync(join(docsDir, 'SCREENSHOTS.md'), markdown);
    console.log('Wrote ' + captions.length + ' screenshots to docs/screenshots and docs/SCREENSHOTS.md' + (recorded ? ' (recorded responses)' : ' (live responses)'));
  } finally {
    await browser.close();
    child.kill();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
