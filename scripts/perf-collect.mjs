#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import { spawn, execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import sharp from 'sharp';

const require = createRequire(import.meta.url);
const { collectPerformanceReport, renderPerformanceReport } = require('./perf-report.cjs');

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));

function parseArgs(argv) {
  const opts = {
    app: process.env.PAV_APP || '/Applications/Photo Album Viewer.app/Contents/MacOS/Photo Album Viewer',
    outputDir: process.env.PAV_PERF_OUTPUT_DIR || '',
    tempDir: process.env.PAV_PERF_TEMP || '',
    version: process.env.PAV_PERF_VERSION || pkg.version,
    keepTemp: false
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--app' && argv[i + 1]) opts.app = argv[++i];
    else if (arg === '--out' && argv[i + 1]) opts.outputDir = argv[++i];
    else if (arg === '--temp' && argv[i + 1]) opts.tempDir = argv[++i];
    else if (arg === '--version' && argv[i + 1]) opts.version = argv[++i];
    else if (arg === '--keep-temp') opts.keepTemp = true;
  }
  return opts;
}

function getGitSha() {
  try {
    return execSync('git rev-parse --short HEAD', { cwd: repoRoot, encoding: 'utf8' }).trim();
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
    const out = execSync(`ps -o rss= -p ${pid}`, { encoding: 'utf8' }).trim();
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
  const folderRoot = path.join(datasetRoot, 'folders');
  const wideDir = path.join(folderRoot, 'wide-dir');
  const largeAlbum = path.join(folderRoot, 'large-album');
  const cosRoot = path.join(datasetRoot, 'cos-sets');
  const cosMetaDir = path.join(datasetRoot, 'cos-metadata');

  fs.mkdirSync(wideDir, { recursive: true });
  fs.mkdirSync(largeAlbum, { recursive: true });
  fs.mkdirSync(cosRoot, { recursive: true });
  fs.mkdirSync(cosMetaDir, { recursive: true });

  // 4 distinct realistic JPEG samples so thumbnails/viewer decode distinct images
  const palette = ['#2d5a7b', '#7b3b2d', '#3e6b48', '#6a4c7b'];
  const samples = await Promise.all(
    palette.map((bg) => sharp({ create: { width: 480, height: 640, channels: 3, background: bg } })
      .jpeg({ quality: 82 })
      .toBuffer())
  );

  const writeSample = (target, idx) => {
    if (!fs.existsSync(target)) fs.writeFileSync(target, samples[idx % samples.length]);
  };

  // Wide dir: 50 subdirs x 3 images
  for (let d = 0; d < 50; d += 1) {
    const sub = path.join(wideDir, `dir-${String(d).padStart(3, '0')}`);
    fs.mkdirSync(sub, { recursive: true });
    for (let i = 0; i < 3; i += 1) {
      writeSample(path.join(sub, `img-${i}.jpg`), d + i);
    }
  }

  // Large album: 200 images + 5 non-image files
  for (let i = 0; i < 200; i += 1) {
    writeSample(path.join(largeAlbum, `photo-${String(i).padStart(3, '0')}.jpg`), i);
  }
  for (let i = 0; i < 5; i += 1) {
    fs.writeFileSync(path.join(largeAlbum, `notes-${i}.txt`), `fixture note ${i}\n`);
  }

  // Synthetic Cos library: 30 sets (including 1 large 150-image set)
  const cosers = ['星野', '林汐', '白露', '夏禾', '青柠'];
  const characters = ['雷电将军', '芙宁娜', '甘雨', '刻晴', '纳西妲', '八重神子'];
  const works = ['原神', '崩坏星穹铁道', '碧蓝档案'];
  const intakeEntries = {};

  for (let s = 0; s < 30; s += 1) {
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
    const count = s === 0 ? 150 : 6;
    for (let p = 0; p < count; p += 1) {
      writeSample(path.join(setDir, `${String(p).padStart(3, '0')}.jpg`), s + p);
    }
    intakeEntries[setId] = `2026-10-${String((s % 28) + 1).padStart(2, '0')}`;
  }

  fs.writeFileSync(path.join(cosMetaDir, '首次入库.json'), JSON.stringify({
    schema: 'cos-first-intake/1',
    updated_at: '2026-11-01T00:00:00Z',
    sets: intakeEntries
  }, null, 2));

  return {
    folderRoot,
    wideDir,
    largeAlbum,
    cosRoot,
    cosMetaDir,
    signature: 'synth-v1:wide50x3+album200+cos30(max150)'
  };
}

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function runCollection(opts) {
  assert.ok(fs.existsSync(opts.app), `App binary not found: ${opts.app}`);
  const tempRoot = opts.tempDir
    ? (fs.mkdirSync(opts.tempDir, { recursive: true }), opts.tempDir)
    : fs.mkdtempSync(path.join(os.tmpdir(), 'pav-perf-collect-'));
  const outputDir = opts.outputDir || path.join(tempRoot, 'evidence');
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
  const child = spawn(
    opts.app,
    [
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${profile}`,
      '--disable-renderer-backgrounding',
      '--disable-background-timer-throttling',
      '--disable-backgrounding-occluded-windows'
    ],
    {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...process.env,
        PAV_COS_METADATA_DIR: dataset.cosMetaDir,
        COS_PREWARM_DELAY_MS: '60000'
      }
    }
  );

  const logs = [];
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
      }, 45000);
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

  const until = async (expression, label, timeoutMs = 30000) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (await evaluate(`Boolean(${expression})`)) return;
      await delay(50);
    }
    throw new Error(`Timeout waiting for: ${label}`);
  };

  try {
    let target = null;
    for (let i = 0; i < 160; i += 1) {
      try {
        const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
        target = list.find((t) => t.type === 'page');
      } catch {}
      if (target) break;
      await delay(150);
    }
    assert.ok(target, 'Packaged Electron page target did not appear');

    ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve) => ws.addEventListener('open', resolve, { once: true }));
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
    assert.equal(cosStatus?.summary?.setCount, 30, 'Expected 30 synthetic Cos sets');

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

    // Scene 2: folder-open (large-album & wide-dir)
    const measureFolderOpen = async (relPath, expectedMinCards) => {
      const t0 = performance.now();
      await seedTabs([{ kind: 'folder', sourceId, relativePath: relPath }]);
      await until(`document.querySelectorAll('main .folder-scroll [data-key]').length >= ${expectedMinCards}`, `folder ${relPath}`);
      const cardsMs = Number((performance.now() - t0).toFixed(2));
      const countText = await evaluate(`document.querySelector('.page-header')?.textContent || ''`);
      return { cardsMs, countText };
    };

    const albumOpen = await measureFolderOpen('large-album', 10);
    const wideDirOpen = await measureFolderOpen('wide-dir', 10);

    // Scene 3: thumbnails (cold vs warm via real grid + protocol)
    await evaluate(`window.electronAPI.invoke('clear-thumbnail-cache')`);
    const measureThumbs = async (label) => {
      const t0 = performance.now();
      await seedTabs([{ kind: 'folder', sourceId, relativePath: 'large-album' }]);
      await until(`document.querySelectorAll('main .folder-scroll [data-key]').length >= 10`, `${label} grid`);
      await until(`(() => {
        const box = document.querySelector('main .folder-scroll')?.getBoundingClientRect();
        if (!box) return false;
        const imgs = [...document.querySelectorAll('main .folder-scroll img.thumb')].filter((img) => {
          const r = img.getBoundingClientRect();
          return r.bottom > box.top && r.top < box.bottom && r.width > 0;
        });
        return imgs.length >= 4 && imgs.filter((i) => i.complete && i.naturalWidth > 0).length >= Math.ceil(imgs.length * 0.9);
      })()`, `${label} 90% thumbnails`);
      const readyMs = Number((performance.now() - t0).toFixed(2));
      const stats = await evaluate(`window.electronAPI.invoke('get-cache-stats')`);
      return {
        readyMs,
        queueWaitP50Ms: stats?.thumbnailService?.runtime?.queueWaitP50Ms ?? null,
        queueWaitP90Ms: stats?.thumbnailService?.runtime?.queueWaitP90Ms ?? null,
        hitRate: stats?.thumbnailService?.runtime?.hitRate ?? null,
        generatedWithSharp: stats?.thumbnailService?.runtime?.generatedWithSharp ?? null
      };
    };
    const coldThumbs = await measureThumbs('cold');
    const warmThumbs = await measureThumbs('warm');

    // Scene 4: scroll (continuous wheel + rAF frame intervals)
    const scrollResult = await evaluate(`(async () => {
      const grid = document.querySelector('main .folder-scroll');
      if (!grid) return { ok: false };
      const intervals = [];
      let last = performance.now();
      let running = true;
      const tick = (now) => {
        intervals.push(now - last);
        last = now;
        if (running) requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
      const before = grid.scrollTop;
      for (let i = 0; i < 15; i += 1) {
        grid.scrollTop += 260;
        grid.dispatchEvent(new Event('scroll'));
        await new Promise((r) => setTimeout(r, 32));
      }
      await new Promise((r) => setTimeout(r, 120));
      running = false;
      const after = grid.scrollTop;
      const dropped = intervals.filter((ms) => ms > 20).length;
      return { ok: after > before, before, after, intervals, droppedPct: intervals.length ? Number(((dropped / intervals.length) * 100).toFixed(2)) : 0 };
    })()`);

    // Scene 5: viewer-flip (open first image in large-album and flip 12 times)
    const viewerFlip = await evaluate(`(async () => {
      const grid = document.querySelector('main .folder-scroll');
      grid.scrollTop = 0;
      grid.dispatchEvent(new Event('scroll'));
      await new Promise((r) => setTimeout(r, 150));
      const firstCard = document.querySelector('main .folder-scroll .grid-card');
      if (!firstCard) return { ok: false, timings: [] };
      firstCard.click();
      const waitForViewer = async () => {
        for (let i = 0; i < 60; i += 1) {
          const img = document.querySelector('.viewer img.viewer-image');
          if (img && img.complete && img.naturalWidth > 0) return img;
          await new Promise((r) => setTimeout(r, 25));
        }
        return null;
      };
      const firstImg = await waitForViewer();
      if (!firstImg) return { ok: false, timings: [] };
      const timings = [];
      let prevSrc = firstImg.src;
      for (let i = 0; i < 12; i += 1) {
        const t0 = performance.now();
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
        let ok = false;
        for (let w = 0; w < 120; w += 1) {
          const img = document.querySelector('.viewer img.viewer-image');
          if (img && img.src !== prevSrc && img.complete && img.naturalWidth > 0) {
            prevSrc = img.src;
            ok = true;
            break;
          }
          await new Promise((r) => setTimeout(r, 8));
        }
        timings.push(Number((performance.now() - t0).toFixed(2)));
        if (!ok) return { ok: false, timings };
      }
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await new Promise((r) => setTimeout(r, 100));
      return { ok: true, timings };
    })()`);

    // Scene 6: cos-query (search + paginate IPC latency & correctness)
    const cosQuery = await evaluate(`(async () => {
      const searchTimings = [];
      const pageTimings = [];
      let ok = true;
      for (let i = 0; i < 10; i += 1) {
        const t0 = performance.now();
        const res = await window.electronAPI.invoke('cos-list-sets', { query: '星野', offset: 0, limit: 20, sortBy: 'name', sortDirection: 'asc' });
        searchTimings.push(Number((performance.now() - t0).toFixed(2)));
        if (!res || res.total !== 6 || res.items.length !== 6) ok = false;
      }
      for (let i = 0; i < 10; i += 1) {
        const t0 = performance.now();
        const res = await window.electronAPI.invoke('cos-list-sets', { offset: 10, limit: 15, sortBy: 'name', sortDirection: 'asc' });
        pageTimings.push(Number((performance.now() - t0).toFixed(2)));
        if (!res || res.total !== 30 || res.items.length !== 15) ok = false;
      }
      return { ok, searchTimings, pageTimings };
    })()`);

    // Scene 7: tab-switch (8 mixed tabs, 32 switches)
    const mixedLocations = [
      { kind: 'folder', sourceId, relativePath: 'large-album' },
      { kind: 'folder', sourceId, relativePath: 'wide-dir' },
      { kind: 'cos-sets', viewKind: 'all' },
      { kind: 'cos-set', setId: 'perf-set-000', name: '星野 - 雷电将军 第1套' },
      { kind: 'folder', sourceId, relativePath: 'wide-dir/dir-000' },
      { kind: 'cos-characters' },
      { kind: 'cos-cosers' },
      { kind: 'folder', sourceId, relativePath: 'wide-dir/dir-001' }
    ];
    await seedTabs(mixedLocations, 0);
    await until(`document.querySelectorAll('[role="tab"]').length === 8`, '8 tabs ready');
    await delay(400);

    const tabSwitch = await evaluate(`(async () => {
      const tabs = [...document.querySelectorAll('[role="tab"]')];
      // warm up once across all tabs
      for (let i = 0; i < tabs.length; i += 1) {
        tabs[i].click();
        await new Promise((r) => setTimeout(r, 150));
      }
      const timings = [];
      const writes = [];
      const longTasks = [];
      const origSetItem = Storage.prototype.setItem;
      Storage.prototype.setItem = function(key, val) {
        const t = performance.now();
        const out = origSetItem.call(this, key, val);
        if (key === 'pav.tabs.v1') writes.push({ ms: performance.now() - t, bytes: String(val).length });
        return out;
      };
      const obs = new PerformanceObserver((list) => longTasks.push(...list.getEntries().map((e) => e.duration)));
      try { obs.observe({ type: 'longtask', buffered: false }); } catch {}
      const frame = () => new Promise((r) => requestAnimationFrame(r));
      for (let i = 0; i < 32; i += 1) {
        const targetIdx = (i + 1) % tabs.length;
        const t0 = performance.now();
        tabs[targetIdx].click();
        let frames = 0;
        do {
          await frame();
          if (performance.now() - t0 > 10000) break;
        } while (tabs[targetIdx].getAttribute('aria-selected') !== 'true' || ++frames < 2);
        timings.push(Number((performance.now() - t0).toFixed(2)));
        await new Promise((r) => setTimeout(r, 20));
      }
      await new Promise((r) => setTimeout(r, 350));
      try { obs.disconnect(); } catch {}
      Storage.prototype.setItem = origSetItem;
      return {
        ok: timings.length === 32,
        timings,
        longTasks: longTasks.length,
        longTaskMs: Number(longTasks.reduce((a, b) => a + b, 0).toFixed(2)),
        writes: writes.length,
        writeMs: Number(writes.reduce((a, b) => a + b.ms, 0).toFixed(2))
      };
    })()`);

    // Scene 8: long-run memory after GC
    await send('HeapProfiler.collectGarbage');
    const heapAfter = await send('Runtime.getHeapUsage');
    const rssBytes = getRssBytes(child.pid);

    const collected = {
      schemaVersion: 2,
      generatedAt: new Date().toISOString(),
      version: opts.version,
      gitSha: getGitSha(),
      appPath: opts.app,
      datasetSignature: dataset.signature,
      scenarios: {
        startup: {
          samples: 1,
          interactiveMs: startupInteractiveMs,
          cosIndexBuildMs,
          correctness: startupInteractiveMs > 0
        },
        'folder-open': {
          samples: 2,
          albumOpenMs: albumOpen.cardsMs,
          wideDirOpenMs: wideDirOpen.cardsMs,
          p50Ms: percentile([albumOpen.cardsMs, wideDirOpen.cardsMs], 0.5),
          p95Ms: percentile([albumOpen.cardsMs, wideDirOpen.cardsMs], 0.95),
          correctness: albumOpen.cardsMs > 0 && wideDirOpen.cardsMs > 0
        },
        thumbnails: {
          samples: 2,
          coldReadyMs: coldThumbs.readyMs,
          warmReadyMs: warmThumbs.readyMs,
          coldQueueWaitP50Ms: coldThumbs.queueWaitP50Ms,
          coldQueueWaitP90Ms: coldThumbs.queueWaitP90Ms,
          warmHitRate: warmThumbs.hitRate,
          generatedWithSharp: coldThumbs.generatedWithSharp,
          correctness: coldThumbs.readyMs > 0 && warmThumbs.readyMs > 0
        },
        scroll: {
          samples: scrollResult.intervals?.length || 0,
          frameP50Ms: percentile(scrollResult.intervals || [], 0.5),
          frameP95Ms: percentile(scrollResult.intervals || [], 0.95),
          droppedFramePct: scrollResult.droppedPct,
          correctness: Boolean(scrollResult.ok)
        },
        'viewer-flip': {
          samples: viewerFlip.timings?.length || 0,
          p50Ms: percentile(viewerFlip.timings || [], 0.5),
          p95Ms: percentile(viewerFlip.timings || [], 0.95),
          correctness: Boolean(viewerFlip.ok)
        },
        'cos-query': {
          samples: (cosQuery.searchTimings?.length || 0) + (cosQuery.pageTimings?.length || 0),
          searchMs: percentile(cosQuery.searchTimings || [], 0.5),
          pageMs: percentile(cosQuery.pageTimings || [], 0.5),
          p50Ms: percentile([...(cosQuery.searchTimings || []), ...(cosQuery.pageTimings || [])], 0.5),
          p95Ms: percentile([...(cosQuery.searchTimings || []), ...(cosQuery.pageTimings || [])], 0.95),
          correctness: Boolean(cosQuery.ok)
        },
        'tab-switch': {
          samples: tabSwitch.timings?.length || 0,
          p50Ms: percentile(tabSwitch.timings || [], 0.5),
          p95Ms: percentile(tabSwitch.timings || [], 0.95),
          longTasks: tabSwitch.longTasks,
          longTaskMs: tabSwitch.longTaskMs,
          writes: tabSwitch.writes,
          writeMs: tabSwitch.writeMs,
          correctness: Boolean(tabSwitch.ok)
        },
        'long-run': {
          samples: 1,
          heapAfterBytes: heapAfter?.usedSize ?? null,
          heapTotalBytes: heapAfter?.totalSize ?? null,
          rssBytes,
          correctness: typeof heapAfter?.usedSize === 'number' && heapAfter.usedSize > 0
        }
      }
    };

    fs.writeFileSync(path.join(outputDir, 'collected-metrics.json'), `${JSON.stringify(collected, null, 2)}\n`);
    const report = collectPerformanceReport({ evidenceDir: outputDir, version: opts.version });
    fs.writeFileSync(path.join(outputDir, 'performance-report.json'), `${JSON.stringify(report, null, 2)}\n`);
    fs.writeFileSync(path.join(outputDir, 'performance-report.md'), renderPerformanceReport(report));
    console.log(JSON.stringify({
      ready: report.ready,
      version: report.version,
      outputDir,
      summary: collected.scenarios
    }, null, 2));
    if (!report.ready) process.exitCode = 2;
  } finally {
    if (ws) {
      try { await evaluate('setTimeout(() => window.close(), 20); true'); } catch {}
      try { ws.close(); } catch {}
    }
    if (child.exitCode === null) {
      await Promise.race([new Promise((r) => child.once('exit', r)), delay(5000)]);
    }
    if (child.exitCode === null) child.kill('SIGTERM');
    fs.writeFileSync(path.join(outputDir, 'collect-app.log'), logs.join(''));
    if (!opts.keepTemp && !opts.tempDir) {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  }
}

runCollection(parseArgs(process.argv.slice(2))).catch((err) => {
  console.error('[perf-collect] failed:', err?.stack || err);
  process.exit(1);
});
