import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
const {
  collectPerformanceReport,
  renderPerformanceReport,
  comparePerformanceReports,
  renderComparisonMarkdown
} = require('../../scripts/perf-report.cjs');

describe('performance report', () => {
  let dir;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pav-perf-report-'));
    fs.mkdirSync(path.join(dir, 'session-performance'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'tab-scroll'), { recursive: true });
  });

  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  test('normalizes tab switching and distinguishes verification-only scroll evidence', () => {
    fs.writeFileSync(path.join(dir, 'session-performance', 'installed-warm.json'), JSON.stringify({
      results: [{ kind: 'folder', pagesPerTab: 1000, switches: 100, medianMs: 29, p95Ms: 62, longTasks: 0, writes: 18, writeMs: 20 }]
    }));
    fs.writeFileSync(path.join(dir, 'tab-scroll', 'installed-verification.json'), JSON.stringify({ ok: true, passed: 8, total: 8 }));

    const report = collectPerformanceReport({ evidenceDir: dir, version: '4.13.0' });
    expect(report.scenarios.find((item) => item.id === 'tabs')).toMatchObject({ status: 'verification-only' });
    expect(report.scenarios.find((item) => item.id === 'scroll')).toMatchObject({ status: 'verification-only' });
    expect(report.ready).toBe(false);
    expect(renderPerformanceReport(report)).toContain('数据尚未完整');
  });

  test('rejects empty objects, zero samples, and failed correctness instead of marking ready', () => {
    fs.writeFileSync(path.join(dir, 'startup.json'), JSON.stringify({}));
    fs.writeFileSync(path.join(dir, 'thumbnails.json'), JSON.stringify({ samples: 0, p95Ms: 40 }));
    fs.writeFileSync(path.join(dir, 'session-performance', 'installed-warm.json'), JSON.stringify({
      results: [{ kind: 'folder', pagesPerTab: 1000, switches: 100, medianMs: 29, p95Ms: 62 }]
    }));
    fs.writeFileSync(path.join(dir, 'session-performance', 'memory-installed.json'), JSON.stringify({}));
    fs.writeFileSync(path.join(dir, 'tab-scroll', 'installed-verification.json'), JSON.stringify({
      ok: false,
      scrollMetrics: [{ dispatchToScrollMs: 12, moved: true }]
    }));

    const report = collectPerformanceReport({ evidenceDir: dir });
    expect(report.ready).toBe(false);
    expect(report.scenarios.find((item) => item.id === 'startup')).toMatchObject({ status: 'invalid' });
    expect(report.scenarios.find((item) => item.id === 'thumbnails')).toMatchObject({ status: 'invalid' });
    expect(report.scenarios.find((item) => item.id === 'scroll')).toMatchObject({ status: 'invalid' });
    expect(report.scenarios.find((item) => item.id === 'long-run')).toMatchObject({ status: 'invalid' });
  });

  test('becomes ready only after all required scenarios have valid structured data', () => {
    fs.writeFileSync(path.join(dir, 'startup.json'), JSON.stringify({ samples: 1, p95Ms: 120 }));
    fs.writeFileSync(path.join(dir, 'thumbnails.json'), JSON.stringify({ samples: 1, p95Ms: 40 }));
    fs.writeFileSync(path.join(dir, 'session-performance', 'installed-warm.json'), JSON.stringify({
      results: [{ kind: 'folder', pagesPerTab: 1000, switches: 100, medianMs: 29, p95Ms: 62, longTasks: 0, writes: 18, writeMs: 20 }]
    }));
    fs.writeFileSync(path.join(dir, 'session-performance', 'memory-installed.json'), JSON.stringify({ retainedAfter: { usedSize: 1 } }));
    fs.writeFileSync(path.join(dir, 'tab-scroll', 'installed-verification.json'), JSON.stringify({ ok: true, passed: 8, total: 8 }));

    const report = collectPerformanceReport({ evidenceDir: dir });
    expect(report.ready).toBe(false);
    fs.writeFileSync(path.join(dir, 'scroll.json'), JSON.stringify({ p95Ms: 32 }));
    // scroll.json is intentionally not a supported adapter.
    expect(collectPerformanceReport({ evidenceDir: dir }).ready).toBe(false);
  });

  const measured = (metrics) => ({ samples: 4, correctness: true, ...metrics });
  const fixture = () => ({
    schemaVersion: 3,
    version: '4.14.0',
    datasetSignature: 'synth-v2',
    metadata: { appSha256: 'fingerprint-a' },
    scenarios: {
      startup: measured({ interactiveMs: 400 }),
      directory: measured({ albumOpenMs: 100, albumWarmOpenMs: 80, wideDirOpenMs: 140, wideListOpenMs: 150 }),
      thumbnails: measured({ coldReadyMs: 300, warmReadyMs: 80 }),
      scroll: measured({ frameP95Ms: 20, droppedFramePct: 0 }),
      tabs: measured({ p50Ms: 35, p95Ms: 70 }),
      cos: measured({
        searchMs: 12, searchP95Ms: 15, shallowMs: 10, shallowP95Ms: 13,
        deepMs: 11, deepP95Ms: 14, lastMs: 9, lastP95Ms: 12
      }),
      viewer: measured({ p50Ms: 40, p95Ms: 60 })
    }
  });

  function report(raw = fixture()) {
    fs.writeFileSync(path.join(dir, 'collected-metrics.json'), JSON.stringify(raw));
    return collectPerformanceReport({ evidenceDir: dir });
  }

  test('compares complete valid reports and preserves package metadata', () => {
    const baseline = report();
    const next = fixture();
    next.scenarios.startup.interactiveMs = 300;
    const candidate = report(next);
    expect(baseline.ready).toBe(true);
    expect(baseline.metadata).toEqual({ appSha256: 'fingerprint-a' });
    const comparison = comparePerformanceReports(baseline, candidate);
    expect(comparison).toMatchObject({
      ok: true, measurementValid: true, noRegression: true, significantImprovement: true, improvements: 1
    });
    expect(renderComparisonMarkdown(comparison)).toContain('Photo Album Viewer 性能 A/B 对比报告');
  });

  test('rejects empty reports claiming to be ready', () => {
    expect(comparePerformanceReports({ ready: true }, { ready: true }).ok).toBe(false);
  });

  test.each(['startup', 'directory', 'thumbnails', 'scroll', 'cos', 'viewer', 'tabs'])(
    'requires the %s scenario',
    (id) => {
      const raw = fixture();
      delete raw.scenarios[id];
      expect(report(raw).ready).toBe(false);
    }
  );

  test.each([
    { correctness: undefined }, { correctness: false }, { samples: undefined }, { samples: 0 },
    { interactiveMs: -1 }, { interactiveMs: '400' }, { interactiveMs: Infinity },
    { nested: { pending: -1 } }
  ])('rejects invalid scenario evidence: %j', (override) => {
    const raw = fixture();
    Object.assign(raw.scenarios.startup, override);
    expect(report(raw).ready).toBe(false);
  });

  test('rejects a missing metric on one side even if ready was set', () => {
    const candidate = report();
    delete candidate.scenarios.find(({ id }) => id === 'tabs').evidence[0].p95Ms;
    expect(comparePerformanceReports(report(), candidate)).toMatchObject({ ok: false, measurementValid: false });
  });

  test('never counts an invalid scenario as an improvement', () => {
    const raw = fixture();
    raw.scenarios.startup = { samples: 1, correctness: false, interactiveMs: 1 };
    expect(comparePerformanceReports(report(), report(raw))).toMatchObject({
      ok: false, measurementValid: false, improvements: 0
    });
  });

  test('treats zero to nonzero as a regression with an undefined relative change', () => {
    const raw = fixture();
    raw.scenarios.scroll.droppedFramePct = 100;
    const comparison = comparePerformanceReports(report(), report(raw));
    expect(comparison).toMatchObject({ ok: false, measurementValid: true, noRegression: false });
    expect(comparison.rows.find(({ id }) => id === 'scroll.droppedFramePct')).toMatchObject({
      delta: 100, deltaPct: null, verdict: 'regressed'
    });
  });

  test('rejects mismatching dataset signatures', () => {
    const baseline = report();
    expect(comparePerformanceReports(baseline, { ...baseline, datasetSignature: 'other' }))
      .toMatchObject({ ok: false, measurementValid: false });
  });

  test('consumes same-build A/A reports from the CLI and uses per-metric noise bands', () => {
    const baseline = report();
    const sample = (ms) => {
      const raw = fixture();
      raw.scenarios.startup.interactiveMs = ms;
      return report(raw);
    };
    const candidate = sample(460);
    const aa = [baseline, sample(480)];
    expect(comparePerformanceReports(baseline, candidate).ok).toBe(false);
    const comparison = comparePerformanceReports(baseline, candidate, { aa });
    expect(comparison).toMatchObject({ ok: true, measurementValid: true, significantImprovement: false });
    expect(comparison.rows.find(({ id }) => id === 'startup.interactiveMs')).toMatchObject({
      noisePct: 20, thresholdPct: 20, verdict: 'neutral'
    });
    expect(comparePerformanceReports(baseline, candidate, {
      aa: [baseline, { ...aa[1], metadata: { appSha256: 'other-build' } }]
    }).ok).toBe(false);

    const files = [baseline, candidate, ...aa].map((item, index) => {
      const file = path.join(dir, `report-${index}.json`);
      fs.writeFileSync(file, JSON.stringify(item));
      return file;
    });
    const run = spawnSync(process.execPath, [
      path.resolve(__dirname, '../../scripts/perf-report.cjs'), '--compare',
      ...files.slice(0, 2), '--aa', files.slice(2).join(',')
    ], { encoding: 'utf8' });
    expect(run.status).toBe(0);
    expect(JSON.parse(run.stdout.trim().split('\n').at(-1))).toMatchObject({ ok: true, measurementValid: true });
  });

  test('blocks an unpatched bundle without launching it and replaces stale --out', () => {
    const contents = path.join(dir, 'Fake.app', 'Contents');
    const executable = path.join(contents, 'MacOS', 'Fake');
    const marker = path.join(dir, 'launched');
    fs.mkdirSync(path.dirname(executable), { recursive: true });
    fs.mkdirSync(path.join(contents, 'Resources'));
    fs.writeFileSync(executable, `#!/bin/sh\ntouch "${marker}"\n`, { mode: 0o755 });
    fs.writeFileSync(path.join(contents, 'Resources', 'app.asar'), 'old bundle');
    const out = path.join(dir, 'stale.json');
    fs.writeFileSync(out, '{"status":"completed","ready":true}');
    const run = spawnSync(process.execPath, [
      path.resolve(__dirname, '../../scripts/perf-collect.mjs'), '--app', executable, '--out', out
    ], { encoding: 'utf8' });
    expect(run.status).not.toBe(0);
    expect(fs.existsSync(marker)).toBe(false);
    expect(JSON.parse(fs.readFileSync(out))).toMatchObject({
      status: 'failed', ready: false, error: expect.stringContaining('PAV_COS_METADATA_DIR')
    });
  });
});
