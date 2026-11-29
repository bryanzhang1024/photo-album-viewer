#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  collectPerformanceReport, renderPerformanceReport, comparePerformanceReports, renderComparisonMarkdown
} = require('./perf-report.cjs');

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
const defaultApp = '/Applications/Photo Album Viewer.app';
const builtApp = path.join(repoRoot, 'dist/mac-arm64/Photo Album Viewer.app');
const baselineFile = '.3things/acceptance/evidence/perf-baseline.json';
const baselinePath = path.join(repoRoot, baselineFile);
const albumCount = 900;
const wideCount = 180;
const cosCount = 360;

function parseArgs(argv) {
  const opts = {
    app: process.env.PAV_APP,
    outputDir: process.env.PAV_PERF_OUTPUT_DIR || '',
    outputFile: '',
    tempDir: process.env.PAV_PERF_TEMP || '',
    version: process.env.PAV_PERF_VERSION || pkg.version,
    keepTemp: false
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--app' && argv[i + 1]) opts.app = argv[++i];
    else if (arg === '--out' && argv[i + 1]) opts.outputFile = argv[++i];
    else if (arg === '--temp' && argv[i + 1]) opts.tempDir = argv[++i];
    else if (arg === '--version' && argv[i + 1]) opts.version = argv[++i];
    else if (arg === '--app-label' && argv[i + 1]) opts.appLabel = argv[++i];
    else if (arg === '--app-commit' && argv[i + 1]) opts.appCommit = argv[++i];
    else if (arg === '--source') opts.source = true;
    else if (arg === '--keep-temp') opts.keepTemp = true;
    else if (arg === '--baseline' || arg === '--check') {
      const nextMode = arg.slice(2);
      if (opts.mode && opts.mode !== nextMode) throw new Error('Cannot combine --baseline and --check');
      opts.mode = nextMode;
    }
  }
  opts.app ||= opts.mode === 'check' && !opts.source && fs.existsSync(builtApp) ? builtApp : defaultApp;
  return opts;
}

async function inspectTarget(opts) {
  const app = path.resolve(opts.app);
  const contents = app.endsWith('.app') ? path.join(app, 'Contents') : path.resolve(app, '../..');
  const packageFile = opts.source
    ? path.join(repoRoot, 'src/main/main.js')
    : path.join(contents, 'Resources/app.asar');
  const marker = Buffer.from('PAV_COS_METADATA_DIR');
  const hash = crypto.createHash('sha256');
  let found = false;
  let tail = Buffer.alloc(0);
  try {
    for await (const chunk of fs.createReadStream(packageFile)) {
      hash.update(chunk);
      if (!found) {
        const bytes = Buffer.concat([tail, chunk]);
        found = bytes.includes(marker);
        tail = bytes.subarray(-(marker.length - 1));
      }
    }
  } catch (error) {
    throw new Error(`Cannot verify PAV_COS_METADATA_DIR in ${packageFile}: ${error.message}`);
  }
  assert.ok(found, `Missing PAV_COS_METADATA_DIR in ${packageFile}; refusing to launch`);
  const sha256 = hash.digest('hex');
  const metadata = { appLabel: opts.appLabel, appCommit: opts.appCommit };
  if (opts.source) {
    const executable = app === defaultApp ? require('electron') : app;
    fs.accessSync(executable, fs.constants.X_OK);
    return { executable, args: [repoRoot], version: opts.version, metadata: { ...metadata, sourceSha256: sha256 } };
  }
  const plist = path.join(contents, 'Info.plist');
  const readPlist = (key) => execFileSync('/usr/libexec/PlistBuddy', ['-c', `Print :${key}`, plist], { encoding: 'utf8' }).trim();
  const version = readPlist('CFBundleShortVersionString');
  assert.ok(version, `Missing bundle version in ${plist}`);
  const executable = app.endsWith('.app') ? path.join(contents, 'MacOS', readPlist('CFBundleExecutable')) : app;
  fs.accessSync(executable, fs.constants.X_OK);
  return { executable, args: [], version, metadata: { ...metadata, appVersion: version, appSha256: sha256 } };
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temporary = `${file}.${crypto.randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, { flag: 'wx' });
    fs.renameSync(temporary, file);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}

function getGitSha() {
  try {
    return execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: repoRoot, encoding: 'utf8' }).trim();
  } catch {
    return null;
  }
}

function percentile(values, ratio) {
  const sorted = values.filter((v) => typeof v === 'number' && Number.isFinite(v)).sort((a, b) => a - b);
  if (!sorted.length) return null;
  return Number(sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * ratio) - 1)].toFixed(2));
}

function getRssBytes(pid) {
  try {
    const out = execFileSync('ps', ['-o', 'rss=', '-p', String(pid)], { encoding: 'utf8' }).trim();
    const kb = Number(out);
    return Number.isFinite(kb) ? kb * 1024 : null;
  } catch {
    return null;
  }
}

async function allocatePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

async function buildIsolatedDataset(datasetRoot) {
  const { default: sharp } = await import('sharp');
  const folderRoot = path.join(datasetRoot, 'folders');
  const wideDir = path.join(folderRoot, 'wide-dir');
  const largeAlbum = path.join(folderRoot, 'large-album');
  const cosRoot = path.join(datasetRoot, 'cos-sets');
  const cosMetaDir = path.join(datasetRoot, 'cos-metadata');

  fs.mkdirSync(wideDir, { recursive: true });
  fs.mkdirSync(largeAlbum, { recursive: true });
  fs.mkdirSync(cosRoot, { recursive: true });
  fs.mkdirSync(cosMetaDir, { recursive: true });

  const seed = 0x504156;
  let random = seed;
  const sizes = [[640, 960], [960, 640], [1200, 1600], [1600, 1000], [1920, 1280], [720, 720]];
  const samples = await Promise.all(sizes.map(([width, height], index) => {
    const pixels = Buffer.allocUnsafe(width * height * 3);
    for (let y = 0, offset = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        random = (Math.imul(random, 1664525) + 1013904223) >>> 0;
        const grain = random >>> 27;
        const bands = ((x + 2 * y) >> 5) % 5 * 22;
        pixels[offset++] = 35 + bands + grain + index * 12;
        pixels[offset++] = 45 + (x % 240 >> 1) + grain;
        pixels[offset++] = 55 + (y % 200 >> 1) + grain;
      }
    }
    const file = path.join(datasetRoot, `sample-${index}.jpg`);
    return sharp(pixels, { raw: { width, height, channels: 3 } }).jpeg({ quality: 82 }).toFile(file).then(() => file);
  }));

  const writeSample = (target, idx) => fs.linkSync(samples[idx % samples.length], target);

  for (let d = 0; d < wideCount; d += 1) {
    const sub = path.join(wideDir, `dir-${String(d).padStart(3, '0')}`);
    const nested = path.join(sub, 'nested');
    fs.mkdirSync(nested, { recursive: true });
    writeSample(path.join(sub, 'img-0.jpg'), d);
    writeSample(path.join(nested, 'img-1.jpg'), d + 1);
    writeSample(path.join(nested, 'img-2.jpg'), d + 2);
    if (d % 24 === 0) fs.writeFileSync(path.join(nested, 'notes.txt'), 'synthetic notes\n');
  }
  fs.writeFileSync(path.join(wideDir, 'notes.txt'), 'synthetic wide directory\n');

  for (let i = 0; i < albumCount; i += 1) {
    writeSample(path.join(largeAlbum, `photo-${String(i).padStart(3, '0')}.jpg`), i);
  }
  for (let i = 0; i < 5; i += 1) {
    fs.writeFileSync(path.join(largeAlbum, `notes-${i}.txt`), `fixture note ${i}\n`);
  }

  const cosers = ['星野', '林汐', '白露', '夏禾', '青柠'];
  const characters = ['雷电将军', '芙宁娜', '甘雨', '刻晴', '纳西妲', '八重神子'];
  const works = ['原神', '崩坏星穹铁道', '碧蓝档案'];
  const intakeEntries = [];

  for (let s = 0; s < cosCount; s += 1) {
    const setId = `perf-set-${String(s).padStart(3, '0')}`;
    const coser = cosers[s % cosers.length];
    const character = characters[s % characters.length];
    const work = works[s % works.length];
    const folderName = `${coser} - ${character} 第${s + 1}套`;
    const setDir = path.join(cosRoot, folderName);
    fs.mkdirSync(setDir, { recursive: true });
    fs.writeFileSync(path.join(setDir, 'cosset.json'), JSON.stringify({
      schema: 'cosset/1',
      id: setId,
      display_name: folderName,
      original_name: folderName,
      cosers: [coser],
      characters: [character],
      looks: [`造型${(s % 3) + 1}`],
      works: [work],
      themes: ['外景'],
      type: 'cosplay'
    }, null, 2));
    const count = s < 2 ? 100 : 1 + s % 3;
    for (let p = 0; p < count; p += 1) {
      writeSample(path.join(setDir, `${String(p).padStart(3, '0')}.jpg`), s + p);
    }
    const date = new Date(Date.UTC(2025, 0, s + 1)).toISOString().slice(0, 10);
    intakeEntries.push({ id: setId, date, source: 'perf-fixture' });
  }

  fs.writeFileSync(path.join(cosMetaDir, '首次入库.json'), JSON.stringify({
    schema: 'cos-first-intake/1',
    updated_at: '2026-11-01T00:00:00Z',
    entries: intakeEntries
  }, null, 2));

  return {
    folderRoot,
    wideDir,
    largeAlbum,
    cosRoot,
    cosMetaDir,
    cosIds: intakeEntries.map(({ id }) => id),
    cosSearchIds: intakeEntries.filter((_, index) => index % cosers.length === 0).map(({ id }) => id),
    signature: `synth-v2:seed${seed}:wide${wideCount}x(1+2)+album${albumCount}+cos${cosCount}(2x100,1-3)`
  };
}

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const elapsed = (start) => Number((performance.now() - start).toFixed(2));

function measured(samples, metrics) {
  assert.ok(samples > 0, 'Expected nonempty measurement samples');
  return { samples, correctness: true, ...metrics };
}

function timedScenario(timings) {
  return measured(timings.length, { p50Ms: percentile(timings, 0.5), p95Ms: percentile(timings, 0.95) });
}

function thumbnailStatsDelta(before, after) {
  assert.ok(before?.success && after?.success, 'Could not read main-process thumbnail statistics');
  const runtime = (stats) => stats.thumbnailService.runtime;
  const counters = (stats) => ({
    protocolRequests: stats.protocol.requestCount,
    protocolHits: stats.protocol.hitCount,
    protocolMisses: stats.protocol.missCount,
    requests: runtime(stats).requestCount,
    cacheHits: runtime(stats).cacheHits.total,
    cacheMisses: runtime(stats).cacheMisses,
    generatedWithSharp: runtime(stats).generatedWithSharp,
    generatedWithSystem: runtime(stats).generatedWithSystem,
    generationFailures: runtime(stats).generationFailures
  });
  const baseline = counters(before);
  const delta = Object.fromEntries(Object.entries(counters(after)).map(([key, value]) => [key, value - baseline[key]]));
  assert.ok(Object.values(delta).every((value) => Number.isFinite(value) && value >= 0),
    'Invalid thumbnail counter delta');
  return {
    ...delta,
    hitRatePct: delta.requests ? 100 * delta.cacheHits / delta.requests : 0,
    queueWaitP50Ms: runtime(after).queueWaitP50Ms,
    queueWaitP90Ms: runtime(after).queueWaitP90Ms
  };
}

// Serialized into the isolated renderer. Keep DOM reads and timing in the same
// process so CDP polling latency does not become part of interaction metrics.
function installRendererProbe() {
  const grid = () => document.querySelector('main .folder-scroll');
  const tabs = () => [...document.querySelectorAll('[role="tab"]')];
  const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
  const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const requireState = (condition, message) => { if (!condition) throw new Error(message); };

  const waitFor = async (read, label, stableFrames = 1) => {
    const deadline = performance.now() + 5000;
    let consecutive = 0;
    while (performance.now() < deadline) {
      await frame();
      const result = read();
      consecutive = result ? consecutive + 1 : 0;
      if (consecutive >= stableFrames) return result;
    }
    throw new Error(`Timed out: ${label}`);
  };

  const visibleCards = (container) => {
    if (!container) return [];
    const box = container.getBoundingClientRect();
    return [...container.querySelectorAll('[data-key]')].filter((card) => {
      const rect = card.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0 && rect.bottom > box.top && rect.top < box.bottom
        && rect.right > box.left && rect.left < box.right;
    });
  };
  const position = (container) => ({
    top: container.scrollTop,
    firstKey: visibleCards(container)[0]?.dataset.key
  });
  const pageIsReady = (index, page, mode, saved) => {
    const container = grid();
    const title = document.querySelector('main .page-header-title-compact')?.textContent;
    const count = document.querySelector('main .page-header-count')?.textContent;
    if (tabs()[index]?.getAttribute('aria-selected') !== 'true' || title !== page.title
      || container?.getAttribute('aria-label') !== mode || (page.count && !count?.includes(page.count))
      || !visibleCards(container).some(({ dataset }) => dataset.key.startsWith(page.prefix))) return false;
    return !saved || (Math.abs(container.scrollTop - saved.top) <= 1 && position(container).firstKey === saved.firstKey);
  };
  const waitPage = (index, page, mode, saved) => waitFor(
    () => pageIsReady(index, page, mode, saved),
    `tab ${index + 1}: ${page.title} / ${mode}${saved ? ` at ${saved.top} (${saved.firstKey})` : ''}`,
    2
  );
  const switchTo = async (index, page, mode, saved) => {
    const tab = tabs()[index];
    requireState(tab, `Missing tab ${index + 1}`);
    const started = performance.now();
    tab.click();
    await waitPage(index, page, mode, saved);
    return Number((performance.now() - started).toFixed(2));
  };

  const waitThumbnails = (label) => waitFor(() => {
    const cards = visibleCards(grid());
    const loaded = cards.filter((card) => {
      const image = card.querySelector('img.thumb');
      return image?.complete && image.naturalWidth > 0;
    }).length;
    return cards.length >= 4 && loaded >= Math.ceil(cards.length * 0.9)
      ? { visible: cards.length, loaded, pct: 100 * loaded / cards.length } : null;
  }, `${label} thumbnails: 90% of visible cards`);

  const moveTo = async (container, expected, previous, label) => {
    container.scrollTop = expected;
    return waitFor(() => {
      const next = position(container);
      return Math.abs(next.top - expected) <= 1 && next.firstKey && next.firstKey !== previous.firstKey && next;
    }, label, 2);
  };
  const measureScroll = async () => {
    const container = grid();
    const initial = position(container);
    const max = container.scrollHeight - container.clientHeight;
    requireState(initial.top === 0 && initial.firstKey && max > 4000, 'Album is not ready for scroll workload');
    const intervals = [];
    let last;
    let request;
    const tick = (now) => {
      if (last !== undefined) intervals.push(now - last);
      last = now;
      request = requestAnimationFrame(tick);
    };
    request = requestAnimationFrame(tick);
    try {
      for (let round = 0; round < 3; round += 1) {
        for (let step = 1; step <= 12; step += 1) {
          container.scrollTop = step * 260;
          await pause(16);
        }
        const scrolled = await waitFor(() => {
          const next = position(container);
          return next.top === 3120 && next.firstKey && next.firstKey !== initial.firstKey && next;
        }, `round ${round + 1}: rapid scroll`, 2);
        const jumped = await moveTo(container, Math.round(max * 0.8), scrolled, `round ${round + 1}: deep jump`);
        const returned = await moveTo(container, 0, jumped, `round ${round + 1}: return to top`);
        requireState(returned.firstKey === initial.firstKey, 'Return to top did not restore the first card');
      }
    } finally {
      cancelAnimationFrame(request);
    }
    return { intervals };
  };

  const measureViewer = async (flips) => {
    const filename = (index) => `photo-${String(index).padStart(3, '0')}.jpg`;
    const first = grid().querySelector('[data-key="image:large-album/photo-000.jpg"]');
    requireState(first, 'First album photo is missing');
    const waitImage = (name) => waitFor(() => {
      const image = document.querySelector('.viewer img.viewer-image');
      return image?.alt === name && image.complete && image.naturalWidth > 0
        && decodeURIComponent(image.getAttribute('src') || '').endsWith(`/large-album/${name}`);
    }, `viewer image ${name}`);
    const press = (key) => window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
    first.click();
    await waitImage(filename(0));
    const timings = [];
    for (let index = 1; index <= flips; index += 1) {
      const started = performance.now();
      press('ArrowRight');
      await waitImage(filename(index));
      timings.push(performance.now() - started);
    }
    press('Escape');
    await waitFor(() => !document.querySelector('.viewer'), 'Escape closes viewer');
    return timings;
  };

  const measureCos = async (ids, searchIds) => {
    const limit = 25;
    const queries = {
      search: { query: '星野', offset: 0, ids: searchIds },
      shallow: { offset: limit, ids },
      deep: { offset: Math.floor(ids.length / limit * 0.8) * limit, ids },
      last: { offset: Math.floor((ids.length - 1) / limit) * limit, ids }
    };
    const timings = Object.fromEntries(Object.keys(queries).map((key) => [key, []]));
    for (let repeat = 0; repeat < 10; repeat += 1) {
      const seen = new Set();
      for (const [name, { ids: expected, ...options }] of Object.entries(queries)) {
        const started = performance.now();
        const result = await window.electronAPI.invoke('cos-list-sets', {
          ...options, limit, sortBy: 'firstIntakeAt', sortDirection: 'asc'
        });
        timings[name].push(performance.now() - started);
        const actual = result?.items?.map(({ id }) => id);
        const expectedPage = expected.slice(options.offset, options.offset + limit);
        requireState(result?.total === expected.length && result.offset === options.offset
          && actual?.length === expectedPage.length && actual.every((id, index) => id === expectedPage[index]),
        `Cos ${name}: unexpected total, offset or ordered IDs`);
        if (name !== 'search') {
          for (const id of actual) {
            requireState(!seen.has(id), `Cos ${name}: repeated ID ${id} across pages`);
            seen.add(id);
          }
        }
      }
    }
    return timings;
  };

  const measureTabs = async (pages) => {
    const states = [];
    requireState(tabs().length === pages.length, 'Unexpected number of mixed tabs');
    for (let index = 0; index < pages.length; index += 1) {
      await switchTo(index, pages[index], '文件网格', null);
      const container = grid();
      const before = position(container);
      const target = Math.min(container.scrollHeight - container.clientHeight, 950 + index * 170);
      states.push(target > container.clientHeight
        ? await moveTo(container, target, before, `seed tab ${index + 1} scroll position`)
        : before);
    }
    requireState(states[0].top > 0 && states[1].top > 0, 'Expected independently scrolled folder tabs');
    const timings = [];
    for (let index = 0; index < 32; index += 1) {
      const target = index % pages.length;
      timings.push(await switchTo(target, pages[target], '文件网格', states[target]));
    }
    return timings;
  };

  window.__pavPerf = {
    waitPage, switchTo, waitThumbnails, measureScroll, measureViewer, measureCos, measureTabs,
    async setFolderMode(button, index, page, mode) {
      const control = document.querySelector(`button[aria-label="${button}"]`);
      requireState(control, `Missing ${button} control`);
      control.click();
      await waitPage(index, page, mode, null);
    }
  };
}

async function runCollection(opts, targetApp, tempRoot) {
  const outputDir = path.join(tempRoot, 'evidence');
  fs.mkdirSync(outputDir, { recursive: true });

  const dataset = await buildIsolatedDataset(path.join(tempRoot, 'dataset'));
  const profile = fs.mkdtempSync(path.join(tempRoot, 'profile-'));

  // Seed isolated Cos root config so it never reads the user's daily profile
  const cosRootResolved = path.resolve(dataset.cosRoot);
  const cosRootId = `root:${crypto.createHash('sha1').update(cosRootResolved).digest('hex')}`;
  fs.writeFileSync(path.join(profile, 'cos-library-roots-v1.json'), JSON.stringify({
    version: 1,
    roots: [{ id: cosRootId, path: cosRootResolved, label: 'perf-cos', kind: 'sets' }]
  }, null, 2));

  const port = await allocatePort();
  const launchStartedAt = performance.now();
  const { ELECTRON_RUN_AS_NODE, ...launchEnv } = process.env;
  const child = spawn(
    targetApp.executable,
    [
      ...targetApp.args,
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${profile}`,
      '--disable-renderer-backgrounding',
      '--disable-background-timer-throttling',
      '--disable-backgrounding-occluded-windows'
    ],
    {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...launchEnv,
        ELECTRON_IS_DEV: '0',
        PAV_COS_METADATA_DIR: dataset.cosMetaDir,
        COS_PREWARM_DELAY_MS: '120000'
      }
    }
  );

  const logs = [];
  let launchError;
  child.once('error', (error) => { launchError = error; });
  const childClosed = new Promise((resolve) => child.once('close', resolve));
  child.stdout.on('data', (chunk) => logs.push(String(chunk)));
  child.stderr.on('data', (chunk) => logs.push(String(chunk)));

  let ws = null;
  let seq = 0;
  const pending = new Map();

  const send = (method, params = {}) => {
    const id = ++seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`CDP timeout: ${method}`));
      }, 25000);
      pending.set(id, {
        resolve: (val) => { clearTimeout(timer); resolve(val); },
        reject: (err) => { clearTimeout(timer); reject(err); }
      });
      ws.send(JSON.stringify({ id, method, params }));
    });
  };

  const evaluate = async (expression) => {
    const res = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (res.exceptionDetails) {
      throw new Error(`Eval error: ${JSON.stringify(res.exceptionDetails)}`);
    }
    return res.result?.value;
  };

  const until = async (expression, label, timeoutMs = 10000) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (await evaluate(`Boolean(${expression})`)) return;
      await delay(20);
    }
    throw new Error(`Timeout waiting for: ${label}`);
  };

  try {
    let target = null;
    for (let i = 0; i < 100; i += 1) {
      if (launchError) throw launchError;
      assert.equal(child.exitCode, null, 'Electron exited before opening a page target');
      try {
        const list = await (await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(500) })).json();
        target = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
      } catch {}
      if (target) break;
      await delay(150);
    }
    assert.ok(target, 'Electron page target did not appear');

    ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('CDP WebSocket open timed out')), 5000);
      ws.addEventListener('open', () => { clearTimeout(timer); resolve(); }, { once: true });
      ws.addEventListener('error', () => { clearTimeout(timer); reject(new Error('CDP WebSocket open failed')); }, { once: true });
    });
    ws.addEventListener('message', (event) => {
      const msg = JSON.parse(String(event.data));
      const entry = pending.get(msg.id);
      if (entry) {
        pending.delete(msg.id);
        if (msg.error) entry.reject(new Error(JSON.stringify(msg.error)));
        else entry.resolve(msg.result);
      }
    });

    await send('Page.enable');
    await send('Emulation.setFocusEmulationEnabled', { enabled: true });
    await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
    await until('window.electronAPI && document.querySelector(".sidebar")', 'startup interactive');
    const startupInteractiveMs = Number((performance.now() - launchStartedAt).toFixed(2));

    // Register isolated folder source and build isolated Cos index
    const sourceResp = await evaluate(`window.electronAPI.invoke('save-source-root-v1', {
      contractVersion: 1, sourceId: null, rootPath: ${JSON.stringify(dataset.folderRoot)}, label: 'PerfFixture'
    })`);
    assert.ok(sourceResp?.ok, `Failed to register source root: ${JSON.stringify(sourceResp)}`);
    const sourceId = sourceResp.data.source.sourceId;

    const cosRefreshStarted = performance.now();
    const cosStatus = await evaluate(`window.electronAPI.invoke('cos-refresh')`);
    const cosIndexBuildMs = Number((performance.now() - cosRefreshStarted).toFixed(2));
    assert.equal(cosStatus?.summary?.setCount, cosCount, 'Unexpected synthetic Cos set count');

    const seedTabs = async (locations, activeIndex = 0) => {
      const marker = `seed-${Date.now()}-${Math.random()}`;
      const tabs = locations.map((loc) => ({ history: [loc], historyIndex: 0 }));
      const { identifier } = await send('Page.addScriptToEvaluateOnNewDocument', {
        source: `window.__pavPerfMarker=${JSON.stringify(marker)};localStorage.setItem('pav.tabs.v1', ${JSON.stringify(JSON.stringify({ tabs, activeIndex }))});`
      });
      await send('Page.reload');
      await until(`window.__pavPerfMarker === ${JSON.stringify(marker)} && document.querySelector('.sidebar')`, 'seeded reload');
      await send('Page.removeScriptToEvaluateOnNewDocument', { identifier });
    };

    const folder = (relativePath) => ({ kind: 'folder', sourceId, relativePath });
    const setName = '星野 - 雷电将军 第1套';
    const pages = [
      { location: folder('large-album'), title: 'large-album', prefix: 'image:large-album/', count: `${albumCount} 张照片` },
      { location: folder('wide-dir'), title: 'wide-dir', prefix: 'folder:wide-dir/dir-', count: `${wideCount} 个文件夹` },
      { location: { kind: 'cos-sets', viewKind: 'all' }, title: '全部作品', prefix: 'perf-set-', count: `${cosCount} 套` },
      { location: { kind: 'cos-set', setId: 'perf-set-000', name: setName }, title: setName, prefix: '/', count: '100 张照片' },
      { location: folder('wide-dir/dir-000'), title: 'dir-000', prefix: 'folder:wide-dir/dir-000/nested' },
      { location: { kind: 'cos-characters' }, title: '按角色', prefix: 'character:' },
      { location: { kind: 'cos-cosers' }, title: '按署名', prefix: 'coser:' },
      { location: folder('wide-dir/dir-001'), title: 'dir-001', prefix: 'folder:wide-dir/dir-001/nested' }
    ];
    await seedTabs(pages.map(({ location }) => location), 7);
    await evaluate(`(${installRendererProbe.toString()})()`);
    const probe = (method, ...args) => evaluate(`window.__pavPerf.${method}(${args.map((arg) => JSON.stringify(arg)).join(',')})`);
    const switchTo = (index, mode = '文件网格', saved = null) => probe('switchTo', index, pages[index], mode, saved);
    await probe('waitPage', 7, pages[7], '文件网格', null);

    const readThumbnailStats = () => evaluate("window.electronAPI.invoke('get-cache-stats')");
    const idleThumbnailStats = async () => {
      const deadline = performance.now() + 5000;
      let lastIdleRequestCount;
      while (performance.now() < deadline) {
        const stats = await readThumbnailStats();
        const runtime = stats?.thumbnailService?.runtime;
        assert.ok(stats?.success && runtime, 'Could not read thumbnail queue status');
        if (runtime.pendingTasks === 0 && runtime.activeWorkers === 0) {
          if (runtime.requestCount === lastIdleRequestCount) return stats;
          lastIdleRequestCount = runtime.requestCount;
        } else {
          lastIdleRequestCount = undefined;
        }
        await delay(50);
      }
      throw new Error('Thumbnail queue did not settle before measurement');
    };

    const measureAlbum = async (label) => {
      // Do not count in-flight work from the preceding tab in the new sample.
      const before = await idleThumbnailStats();
      const started = performance.now();
      const openMs = await switchTo(0);
      const coverage = await probe('waitThumbnails', label);
      const readyMs = elapsed(started);
      const after = await readThumbnailStats();
      return { openMs, readyMs, coverage, stats: thumbnailStatsDelta(before, after) };
    };

    // The first album visit uses a pristine profile. The second uses the same
    // album and viewport after navigating away, without clearing its cache.
    const cold = await measureAlbum('cold');
    const wideDirOpenMs = await switchTo(1);
    await probe('setFolderMode', '列表视图', 1, pages[1], '文件列表');
    const warm = await measureAlbum('warm');
    const scroll = await probe('measureScroll');
    const viewer = await probe('measureViewer', 12);
    const wideListOpenMs = await switchTo(1, '文件列表');
    await probe('setFolderMode', '图标视图', 1, pages[1], '文件网格');

    // Sorting by unique intake dates provides a fixture-defined ID oracle,
    // independent of locale and of the implementation's pagination logic.
    const cos = await probe('measureCos', dataset.cosIds, dataset.cosSearchIds);
    const tabs = await probe('measureTabs', pages);
    await send('HeapProfiler.collectGarbage');
    const heap = await send('Runtime.getHeapUsage');
    const rssBytes = getRssBytes(child.pid);

    const collected = {
      schemaVersion: 3,
      generatedAt: new Date().toISOString(),
      version: targetApp.version,
      gitSha: opts.appCommit || (opts.source ? getGitSha() : null),
      metadata: targetApp.metadata,
      appPath: targetApp.executable,
      datasetSignature: dataset.signature,
      scenarios: {
        startup: measured(1, { interactiveMs: startupInteractiveMs, cosIndexBuildMs }),
        directory: measured(4, {
          albumOpenMs: cold.openMs, albumWarmOpenMs: warm.openMs, wideDirOpenMs, wideListOpenMs
        }),
        thumbnails: measured(2, {
          coldReadyMs: cold.readyMs, warmReadyMs: warm.readyMs,
          coldCoverage: cold.coverage, warmCoverage: warm.coverage, coldStats: cold.stats, warmStats: warm.stats
        }),
        scroll: measured(scroll.intervals.length, {
          rounds: 3,
          frameP95Ms: percentile(scroll.intervals, 0.95),
          droppedFramePct: 100 * scroll.intervals.filter((ms) => ms > 20).length / scroll.intervals.length
        }),
        cos: measured(Object.values(cos).reduce((total, timings) => total + timings.length, 0),
          Object.fromEntries(Object.entries(cos).flatMap(([scene, timings]) => [
            [`${scene}Ms`, percentile(timings, 0.5)], [`${scene}P95Ms`, percentile(timings, 0.95)]
          ]))),
        viewer: timedScenario(viewer),
        tabs: timedScenario(tabs),
        'long-run': { samples: 1, heapAfterBytes: heap.usedSize, rssBytes, correctness: heap.usedSize > 0 && rssBytes > 0 }
      }
    };

    writeJson(path.join(outputDir, 'collected-metrics.json'), collected);
    const report = collectPerformanceReport({ evidenceDir: outputDir, version: targetApp.version });
    assert.ok(report.ready, `Invalid collection: ${report.scenarios.filter(({ required, status }) =>
      required && status !== 'measured').map(({ id, reason }) => `${id}: ${reason}`).join(', ')}`);
    return { collected, report: { ...report, status: 'completed' } };
  } finally {
    if (ws?.readyState === WebSocket.OPEN) {
      // Don't let an unresponsive renderer hold up failure reporting.
      ws.send(JSON.stringify({ id: ++seq, method: 'Runtime.evaluate', params: { expression: 'window.close()' } }));
    }
    ws?.close();
    if (child.pid && child.exitCode === null && child.signalCode === null) {
      let timer;
      await Promise.race([childClosed, new Promise((resolve) => { timer = setTimeout(resolve, 1500); })]);
      clearTimeout(timer);
      if (child.exitCode === null && child.signalCode === null) {
        child.kill('SIGKILL');
        await childClosed;
      }
    }
    fs.writeFileSync(path.join(outputDir, 'collect-app.log'), logs.join(''));
  }
}

async function main(opts) {
  let baseline;
  if (opts.mode === 'check') {
    if (!fs.existsSync(baselinePath)) {
      console.error(`缺少性能基线：${baselineFile}。请先运行 npm run perf:baseline。`);
      process.exitCode = 2;
      return;
    }
    baseline = collectPerformanceReport({ reportPath: baselinePath });
    if (!baseline.ready || typeof baseline.datasetSignature !== 'string' || !baseline.datasetSignature.trim()) {
      console.error(`性能基线无效：${baselineFile}。请重新运行 npm run perf:baseline。`);
      process.exitCode = 2;
      return;
    }
  }

  let runDir;
  try {
    const target = await inspectTarget(opts);
    const parent = path.resolve(opts.tempDir || os.tmpdir());
    fs.mkdirSync(parent, { recursive: true });
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    runDir = fs.mkdtempSync(path.join(parent, `pav-perf-${timestamp}-`));
    const { collected, report } = await runCollection(opts, target, runDir);
    if (opts.mode === 'baseline') {
      writeJson(baselinePath, report);
      console.log(`已记录性能基线：${baselineFile}（${report.version}）`);
      return;
    }
    if (opts.mode === 'check') {
      const candidatePath = path.join(runDir, 'evidence/performance-report.json');
      writeJson(candidatePath, report);
      const comparison = comparePerformanceReports(baseline, collectPerformanceReport({ reportPath: candidatePath }));
      console.log(renderComparisonMarkdown(comparison));
      process.exitCode = comparison.ok ? 0 : 2;
      return;
    }
    const outputDir = opts.outputDir || path.join(runDir, 'evidence');
    writeJson(path.join(outputDir, 'collected-metrics.json'), collected);
    writeJson(path.join(outputDir, 'performance-report.json'), report);
    fs.writeFileSync(path.join(outputDir, 'performance-report.md'), renderPerformanceReport(report));
    if (opts.outputFile) writeJson(opts.outputFile, report);
    console.log(JSON.stringify({ ready: report.ready, version: report.version, outputDir, runDir, outputFile: opts.outputFile }));
  } catch (error) {
    if (opts.mode) throw error;
    const failed = { status: 'failed', ready: false, error: error.message };
    if (opts.outputFile) writeJson(opts.outputFile, failed);
    if (opts.outputDir) {
      writeJson(path.join(opts.outputDir, 'performance-report.json'), failed);
      writeJson(path.join(opts.outputDir, 'collected-metrics.json'), { ...failed, schemaVersion: 3, scenarios: {} });
      fs.writeFileSync(path.join(opts.outputDir, 'performance-report.md'), `# Collection failed\n\n${error.message}\n`);
    }
    if (runDir) {
      writeJson(path.join(runDir, 'evidence/performance-report.json'), failed);
      writeJson(path.join(runDir, 'evidence/collected-metrics.json'), { ...failed, schemaVersion: 3, scenarios: {} });
    }
    throw error;
  } finally {
    if (runDir && opts.mode) {
      fs.rmSync(runDir, { recursive: true, force: true });
    } else if (runDir && !opts.keepTemp && !opts.tempDir) {
      for (const entry of fs.readdirSync(runDir)) {
        if (entry !== 'evidence') fs.rmSync(path.join(runDir, entry), { recursive: true, force: true });
      }
    }
  }
}

main(parseArgs(process.argv.slice(2))).catch((err) => {
  console.error('[perf-collect] failed:', err?.stack || err);
  process.exitCode = 1;
});
