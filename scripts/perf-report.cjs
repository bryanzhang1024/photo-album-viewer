const fs = require('node:fs');
const path = require('node:path');

const PERFORMANCE_SCENARIOS = [
  { id: 'startup', label: '启动到首屏可用', required: true },
  { id: 'tab-switch', label: '高负载标签切换', required: true },
  { id: 'scroll', label: '长列表滚动与恢复', required: true },
  { id: 'thumbnails', label: '缩略图生成与队列', required: true },
  { id: 'long-run', label: '长时间运行内存', required: true }
];

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function percentile(values, ratio) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!sorted.length) return null;
  return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * ratio) - 1)];
}

function tabSwitch(evidenceDir) {
  const source = readJson(path.join(evidenceDir, 'session-performance', 'installed-warm.json'));
  const results = source?.results || [];
  const rows = results.filter(row => row.kind === 'folder' || row.kind === 'cos');
  if (!rows.length) return { status: 'missing', evidence: [] };
  return {
    status: 'measured',
    evidence: rows.map(row => ({
      load: `${row.kind}-${row.pagesPerTab}`,
      samples: row.switches,
      p50Ms: row.medianMs,
      p95Ms: row.p95Ms,
      longTasks: row.longTasks,
      writes: row.writes,
      writeMs: row.writeMs
    }))
  };
}

function scroll(evidenceDir) {
  const source = readJson(path.join(evidenceDir, 'tab-scroll', 'installed-verification.json'));
  if (!source) return { status: 'missing', evidence: [] };
  if (Array.isArray(source.scrollMetrics) && source.scrollMetrics.length) {
    const values = source.scrollMetrics.map(item => item.dispatchToScrollMs).filter(Number.isFinite);
    return {
      status: 'measured',
      evidence: [{
        samples: values.length,
        p50Ms: percentile(values, 0.5),
        p95Ms: percentile(values, 0.95),
        moved: source.scrollMetrics.filter(item => item.moved).length,
        passed: source.passed,
        total: source.total,
        correctness: source.ok
      }]
    };
  }
  return {
    status: 'verification-only',
    evidence: [{
      passed: source.passed,
      total: source.total,
      correctness: source.ok,
      note: '现有脚本覆盖滚动位置和重启恢复，尚未记录帧耗时与交互延迟'
    }]
  };
}

function longRun(evidenceDir) {
  const memory = readJson(path.join(evidenceDir, 'session-performance', 'memory-installed.json'));
  const warm = readJson(path.join(evidenceDir, 'session-performance', 'installed-warm.json'));
  const highLoad = warm?.results?.filter(row => row.pagesPerTab >= 1000) || [];
  if (!memory && !highLoad.length) return { status: 'missing', evidence: [] };
  return {
    status: memory ? 'measured' : 'partial',
    evidence: [{
      memory,
      highLoadSwitches: highLoad.map(row => ({ kind: row.kind, p95Ms: row.p95Ms, heap: row.heap }))
    }]
  };
}

function collectPerformanceReport({ evidenceDir, generatedAt = new Date().toISOString(), version = null }) {
  const scenarios = {
    startup: readJson(path.join(evidenceDir, 'startup.json'))
      ? { status: 'measured', evidence: [readJson(path.join(evidenceDir, 'startup.json'))] }
      : { status: 'missing', evidence: [] },
    'tab-switch': tabSwitch(evidenceDir),
    scroll: scroll(evidenceDir),
    thumbnails: readJson(path.join(evidenceDir, 'thumbnails.json'))
      ? { status: 'measured', evidence: [readJson(path.join(evidenceDir, 'thumbnails.json'))] }
      : { status: 'missing', evidence: [] },
    'long-run': longRun(evidenceDir)
  };
  const required = PERFORMANCE_SCENARIOS.map(({ id }) => scenarios[id]);
  return {
    schemaVersion: 1,
    generatedAt,
    version,
    ready: required.every(item => item.status === 'measured'),
    scenarios: PERFORMANCE_SCENARIOS.map(definition => ({ ...definition, ...scenarios[definition.id] }))
  };
}

function renderPerformanceReport(report) {
  const lines = [
    '# Photo Album Viewer 性能基线报告',
    '',
    `生成时间：${report.generatedAt}`,
    report.version ? `版本：${report.version}` : '版本：未提供',
    `状态：${report.ready ? '可用于完整比较' : '数据尚未完整，不能作为完整基线'}`,
    '',
    '| 场景 | 状态 | 证据 |',
    '|---|---|---|'
  ];
  for (const scenario of report.scenarios) {
    const evidence = scenario.evidence.length ? `${scenario.evidence.length} 组` : '无';
    lines.push(`| ${scenario.label} | ${scenario.status} | ${evidence} |`);
  }
  lines.push('', '## 规则', '', '- measured 表示已有可比较的结构化性能数据。', '- verification-only 表示已有功能验证，但还没有用户可感知的性能指标。', '- missing 表示本轮没有采集到该场景数据。', '- 只有所有 required 场景为 measured 时，报告才可作为完整基线。');
  return `${lines.join('\n')}\n`;
}

if (require.main === module) {
  const evidenceDir = process.env.PAV_PERF_EVIDENCE_DIR || path.resolve('.3things/acceptance/evidence');
  const outputDir = process.env.PAV_PERF_OUTPUT_DIR || evidenceDir;
  const report = collectPerformanceReport({ evidenceDir, version: process.env.PAV_PERF_VERSION || null });
  fs.mkdirSync(outputDir, { recursive: true });
  fs.writeFileSync(path.join(outputDir, 'performance-report.json'), `${JSON.stringify(report, null, 2)}\n`);
  fs.writeFileSync(path.join(outputDir, 'performance-report.md'), renderPerformanceReport(report));
  console.log(JSON.stringify({ ready: report.ready, outputDir, scenarios: report.scenarios.map(({ id, status }) => ({ id, status })) }));
  process.exitCode = report.ready ? 0 : 2;
}

module.exports = { PERFORMANCE_SCENARIOS, collectPerformanceReport, renderPerformanceReport };
