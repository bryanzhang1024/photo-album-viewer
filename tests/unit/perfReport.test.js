import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const { collectPerformanceReport, renderPerformanceReport } = require('../../scripts/perf-report.cjs');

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
    expect(report.scenarios.find(item => item.id === 'tab-switch')).toMatchObject({ status: 'measured' });
    expect(report.scenarios.find(item => item.id === 'scroll')).toMatchObject({ status: 'verification-only' });
    expect(report.ready).toBe(false);
    expect(renderPerformanceReport(report)).toContain('数据尚未完整');
  });

  test('becomes ready only after all required scenarios have structured data', () => {
    fs.writeFileSync(path.join(dir, 'startup.json'), JSON.stringify({ p95Ms: 120 }));
    fs.writeFileSync(path.join(dir, 'thumbnails.json'), JSON.stringify({ p95Ms: 40 }));
    fs.writeFileSync(path.join(dir, 'session-performance', 'installed-warm.json'), JSON.stringify({
      results: [{ kind: 'folder', pagesPerTab: 1000, switches: 100, medianMs: 29, p95Ms: 62, longTasks: 0, writes: 18, writeMs: 20 }]
    }));
    fs.writeFileSync(path.join(dir, 'session-performance', 'memory-installed.json'), JSON.stringify({ retainedAfter: { usedSize: 1 } }));
    fs.writeFileSync(path.join(dir, 'tab-scroll', 'installed-verification.json'), JSON.stringify({ ok: true, passed: 8, total: 8 }));

    const report = collectPerformanceReport({ evidenceDir: dir });
    expect(report.ready).toBe(false);
    fs.writeFileSync(path.join(dir, 'scroll.json'), JSON.stringify({ p95Ms: 32 }));
    // scroll.json is intentionally not a supported adapter. This guards against silently treating an arbitrary file as a valid scroll benchmark.
    expect(collectPerformanceReport({ evidenceDir: dir }).ready).toBe(false);
  });
});
