import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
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
    expect(report.scenarios.find((item) => item.id === 'tab-switch')).toMatchObject({ status: 'measured' });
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

  test('supports schemaVersion 2 collected-metrics.json and compares A/B reports', () => {
    const makeCollected = (version, scale) => ({
      schemaVersion: 2,
      version,
      gitSha: 'abc1234',
      datasetSignature: 'synth-v1',
      scenarios: {
        startup: { samples: 1, interactiveMs: 400 * scale, correctness: true },
        'folder-open': { samples: 2, albumOpenMs: 100 * scale, wideDirOpenMs: 140 * scale, p50Ms: 100 * scale, correctness: true },
        thumbnails: { samples: 2, coldReadyMs: 300 * scale, warmReadyMs: 80 * scale, correctness: true },
        scroll: { samples: 15, frameP50Ms: 16, frameP95Ms: 20 * scale, correctness: true },
        'tab-switch': { samples: 32, p50Ms: 35 * scale, p95Ms: 70 * scale, correctness: true },
        'cos-query': { samples: 20, p50Ms: 12 * scale, correctness: true },
        'viewer-flip': { samples: 12, p50Ms: 40 * scale, p95Ms: 60 * scale, correctness: true },
        'long-run': { samples: 1, heapAfterBytes: 50 * 1048576 * scale, rssBytes: 200 * 1048576 * scale, correctness: true }
      }
    });

    const baseDir = path.join(dir, 'base');
    const candDir = path.join(dir, 'cand');
    fs.mkdirSync(baseDir, { recursive: true });
    fs.mkdirSync(candDir, { recursive: true });
    fs.writeFileSync(path.join(baseDir, 'collected-metrics.json'), JSON.stringify(makeCollected('4.14.0', 1)));
    fs.writeFileSync(path.join(candDir, 'collected-metrics.json'), JSON.stringify(makeCollected('4.15.0', 0.8)));

    const baseReport = collectPerformanceReport({ evidenceDir: baseDir });
    const candReport = collectPerformanceReport({ evidenceDir: candDir });
    expect(baseReport.ready).toBe(true);
    expect(candReport.ready).toBe(true);

    const comparison = comparePerformanceReports(baseReport, candReport);
    expect(comparison.ok).toBe(true);
    expect(comparison.improvements).toBeGreaterThan(0);
    expect(comparison.regressions).toBe(0);
    expect(renderComparisonMarkdown(comparison)).toContain('Photo Album Viewer 性能 A/B 对比报告');
  });
});
