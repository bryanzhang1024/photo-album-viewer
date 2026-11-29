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
  });

  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  test('reports missing measurements when no structured collection is available', () => {
    fs.writeFileSync(path.join(dir, 'startup.json'), '{"samples":1,"correctness":true,"interactiveMs":120}');
    const report = collectPerformanceReport({ evidenceDir: dir });
    expect(report.ready).toBe(false);
    expect(report.scenarios.map(({ status }) => status)).toEqual(Array(report.scenarios.length).fill('missing'));
    expect(renderPerformanceReport(report)).toContain('数据尚未完整');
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

  test('loads a single report and validates its measurements', () => {
    const reportPath = path.join(dir, 'baseline.json');
    const baseline = report();
    fs.writeFileSync(reportPath, JSON.stringify(baseline));
    expect(collectPerformanceReport({ reportPath })).toEqual(baseline);

    delete baseline.scenarios.find(({ id }) => id === 'startup').evidence[0].interactiveMs;
    fs.writeFileSync(reportPath, JSON.stringify(baseline));
    expect(collectPerformanceReport({ reportPath }).ready).toBe(false);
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

  test.each([
    [0.5, 0.8, 'neutral'],
    [0.8, 0.5, 'neutral'],
    [0, 4, 'neutral'],
    [20, 25, 'regressed'],
    [25, 20, 'improved'],
    [100, 112, 'neutral'],
    [100, 115, 'neutral'],
    [100, 116, 'regressed']
  ])('compares %s ms -> %s ms as %s', (before, after, verdict) => {
    const baseline = fixture();
    const candidate = fixture();
    baseline.scenarios.cos.searchMs = before;
    candidate.scenarios.cos.searchMs = after;
    const comparison = comparePerformanceReports(report(baseline), report(candidate));
    expect(comparison.rows.find(({ id }) => id === 'cos.searchMs')).toMatchObject({ thresholdPct: 15, verdict });
    expect(comparison.ok).toBe(verdict !== 'regressed');
  });

  test('allows callers to override the default relative threshold', () => {
    const candidate = fixture();
    candidate.scenarios.startup.interactiveMs = 448;
    const comparison = comparePerformanceReports(report(), report(candidate), { regressionThresholdPct: 10 });
    expect(comparison.rows.find(({ id }) => id === 'startup.interactiveMs')).toMatchObject({
      thresholdPct: 10, verdict: 'regressed'
    });
  });

  test('treats zero to nonzero as a regression with an undefined relative change', () => {
    const raw = fixture();
    raw.scenarios.scroll.droppedFramePct = 0.1;
    const comparison = comparePerformanceReports(report(), report(raw));
    expect(comparison).toMatchObject({ ok: false, measurementValid: true, noRegression: false });
    expect(comparison.rows.find(({ id }) => id === 'scroll.droppedFramePct')).toMatchObject({
      delta: 0.1, deltaPct: null, verdict: 'regressed'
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
    const candidate = sample(468);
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

  test('perf:check reports a missing baseline before attempting to launch an app', () => {
    const root = path.resolve(__dirname, '../..');
    fs.mkdirSync(path.join(dir, 'scripts'));
    for (const file of ['package.json', 'scripts/perf-collect.mjs', 'scripts/perf-report.cjs']) {
      fs.copyFileSync(path.join(root, file), path.join(dir, file));
    }
    const run = spawnSync('npm', ['run', 'perf:check', '--', '--app', 'missing.app'], { cwd: dir, encoding: 'utf8' });
    expect(run.status).not.toBe(0);
    expect(run.stderr).toContain('缺少性能基线');
    expect(run.stderr).toContain('.3things/acceptance/evidence/perf-baseline.json');
    expect(run.stderr).toContain('npm run perf:baseline');
    expect(run.stderr).not.toContain('Cannot verify PAV_COS_METADATA_DIR');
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
