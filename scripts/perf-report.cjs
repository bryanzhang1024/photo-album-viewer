const fs = require('node:fs');
const path = require('node:path');

const REQUIRED_METRICS = {
  startup: { interactiveMs: '启动到可交互' },
  directory: {
    albumOpenMs: '大相册首次打开', albumWarmOpenMs: '大相册暖态重进',
    wideDirOpenMs: '宽目录网格打开', wideListOpenMs: '宽目录列表打开'
  },
  thumbnails: { coldReadyMs: '冷缓存首屏出图', warmReadyMs: '暖缓存首屏出图' },
  scroll: { frameP95Ms: '滚动帧间隔 p95', droppedFramePct: '滚动超预算帧占比' },
  cos: {
    searchMs: 'Cos 搜索 p50', searchP95Ms: 'Cos 搜索 p95',
    shallowMs: 'Cos 浅页 p50', shallowP95Ms: 'Cos 浅页 p95',
    deepMs: 'Cos 深页 p50', deepP95Ms: 'Cos 深页 p95',
    lastMs: 'Cos 末页 p50', lastP95Ms: 'Cos 末页 p95'
  },
  viewer: { p50Ms: '大图翻页 p50', p95Ms: '大图翻页 p95' },
  tabs: { p50Ms: '标签切换 p50', p95Ms: '标签切换 p95' }
};

const PERFORMANCE_SCENARIOS = [
  { id: 'startup', label: '启动到首屏可用', required: true },
  { id: 'directory', label: '目录打开与首屏呈现', required: true },
  { id: 'thumbnails', label: '缩略图生成与队列', required: true },
  { id: 'scroll', label: '长列表滚动与帧间隔', required: true },
  { id: 'cos', label: 'Cos 筛选与翻页', required: true },
  { id: 'viewer', label: '大图查看器翻页', required: true },
  { id: 'tabs', label: '高负载标签切换', required: true },
  { id: 'long-run', label: '收尾内存', required: false }
];

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

function isMetric(value) {
  return isFiniteNumber(value) && value >= 0;
}

function hasInvalidValue(value) {
  if (value === null) return true;
  if (typeof value === 'number') return !isMetric(value);
  return typeof value === 'object' && Object.values(value).some(hasInvalidValue);
}

function validateCollectedScenario(id, data) {
  if (data === undefined || data === null) return { status: 'missing', evidence: [] };
  const invalid = (reason) => ({ status: 'invalid', reason, evidence: [data] });
  if (data.correctness !== true || data.ok === false) return invalid('correctness-failed');
  if (!Number.isInteger(data.samples) || data.samples <= 0) return invalid('invalid-samples');
  if (hasInvalidValue(data)) return invalid('invalid-values');
  const keys = id === 'long-run' ? ['heapAfterBytes', 'rssBytes'] : Object.keys(REQUIRED_METRICS[id]);
  if (!keys.every((key) => isMetric(data[key]))) return invalid('missing-or-invalid-metrics');
  return { status: 'measured', evidence: [data] };
}

function collectPerformanceReport({ evidenceDir, reportPath, generatedAt, version = null }) {
  const collected = readJson(reportPath || path.join(evidenceDir, 'collected-metrics.json'));
  const source = collected?.schemaVersion >= 2 ? collected.scenarios : null;
  const scenarios = PERFORMANCE_SCENARIOS.map((definition) => {
    const { id } = definition;
    let data = source?.[id];
    if (Array.isArray(source)) {
      const matches = source.filter((scenario) => scenario?.id === id);
      data = matches.length === 1 && matches[0].status === 'measured' ? matches[0].evidence?.[0] : undefined;
    }
    return { ...definition, ...validateCollectedScenario(id, data) };
  });

  return {
    schemaVersion: 3,
    generatedAt: generatedAt ?? collected?.generatedAt ?? new Date().toISOString(),
    version: collected?.version || version || null,
    gitSha: collected?.gitSha || null,
    metadata: collected?.metadata || null,
    datasetSignature: collected?.datasetSignature || null,
    ready: collected?.ready !== false && scenarios.every(({ required, status }) => !required || status === 'measured'),
    scenarios
  };
}

function comparableMetrics(report) {
  if (report?.ready !== true || !Array.isArray(report.scenarios)) return null;
  const metrics = new Map();
  for (const [id, keys] of Object.entries(REQUIRED_METRICS)) {
    const matches = report.scenarios.filter((scenario) => scenario?.id === id);
    if (matches.length !== 1 || matches[0].status !== 'measured') return null;
    const data = matches[0].evidence?.[0];
    if (validateCollectedScenario(id, data).status !== 'measured') return null;
    for (const [key, label] of Object.entries(keys)) {
      metrics.set(`${id}.${key}`, { label: `${label} (${key.endsWith('Pct') ? '%' : 'ms'})`, value: data[key] });
    }
  }
  return metrics;
}

function buildIdentity(report) {
  const { appSha256, appCommit, appLabel, sourceSha256 } = report?.metadata || {};
  return appSha256 || appCommit || appLabel || sourceSha256;
}

function comparePerformanceReports(baseline, candidate, { aa, regressionThresholdPct = 15, minAbsDeltaMs = 5 } = {}) {
  const comparison = {
    baselineVersion: baseline?.version || null,
    candidateVersion: candidate?.version || null,
    baselineReady: baseline?.ready === true,
    candidateReady: candidate?.ready === true,
    measurementValid: false,
    noRegression: false,
    significantImprovement: false,
    ok: false,
    minAbsDeltaMs,
    regressions: 0,
    improvements: 0,
    rows: []
  };
  const signature = baseline?.datasetSignature;
  if (typeof signature !== 'string' || !signature.trim() || signature !== candidate?.datasetSignature) {
    return { ...comparison, reason: 'dataset-signature-mismatch-or-missing' };
  }
  const base = comparableMetrics(baseline);
  const next = comparableMetrics(candidate);
  if (!base?.size || !next?.size) return { ...comparison, reason: 'report-not-ready-or-missing-valid-metrics' };

  let repeatMetrics = [];
  if (aa !== undefined) {
    const identity = buildIdentity(aa[0]);
    if (aa.length < 2 || !identity || aa.some(
      (run) => run?.datasetSignature !== signature || buildIdentity(run) !== identity
    )) return { ...comparison, reason: 'aa-requires-at-least-two-same-build-and-dataset-reports' };
    repeatMetrics = aa.map(comparableMetrics);
    if (repeatMetrics.some((run) => !run?.size)) return { ...comparison, reason: 'aa-report-not-ready-or-missing-valid-metrics' };
  }

  for (const [id, { label, value: baselineValue }] of base) {
    const candidateValue = next.get(id).value;
    const values = repeatMetrics.map((run) => run.get(id).value);
    const min = Math.min(...values);
    const max = Math.max(...values);
    // Relative max/min spread for A/A. At zero use 100% for a mixed zero/nonzero
    // series; an A/B transition from zero is still an unbounded relative change.
    const noisePct = !values.length || min === max ? 0 : min === 0 ? 100 : (max - min) / min * 100;
    const thresholdPct = Math.max(regressionThresholdPct, noisePct);
    const delta = candidateValue - baselineValue;
    const deltaPct = baselineValue === 0 && delta !== 0 ? null
      : baselineValue === 0 ? 0 : delta / baselineValue * 100;
    const EPS = 1e-9;
    const meetsAbsoluteThreshold = id.endsWith('Pct') || Math.abs(delta) + EPS >= minAbsDeltaMs;
    let verdict = 'neutral';
    if (meetsAbsoluteThreshold && (deltaPct === null || deltaPct > thresholdPct + EPS)) {
      verdict = 'regressed';
      comparison.regressions += 1;
    } else if (meetsAbsoluteThreshold && deltaPct < -thresholdPct - EPS) {
      verdict = 'improved';
      comparison.improvements += 1;
    }
    comparison.rows.push({
      id, label, baseline: baselineValue, candidate: candidateValue, delta, deltaPct, noisePct, thresholdPct, verdict
    });
  }
  comparison.measurementValid = comparison.rows.length > 0;
  comparison.noRegression = comparison.measurementValid && comparison.regressions === 0;
  comparison.significantImprovement = comparison.measurementValid && comparison.improvements > 0;
  comparison.ok = comparison.noRegression;
  return comparison;
}

function renderComparisonMarkdown(comparison) {
  const lines = [
    '# Photo Album Viewer 性能 A/B 对比报告',
    '',
    `- 基线版本：${comparison.baselineVersion || '未知'}（ready=${comparison.baselineReady}）`,
    `- 候选版本：${comparison.candidateVersion || '未知'}（ready=${comparison.candidateReady}）`,
    `- 测量有效：${comparison.measurementValid ? '是' : '否'}${comparison.reason ? `（${comparison.reason}）` : ''}`,
    `- 无超阈值回归：${comparison.measurementValid ? (comparison.noRegression ? '是' : '否') : '不适用'} · 退化 ${comparison.regressions} 项`,
    `- 达到显著改善：${comparison.measurementValid ? (comparison.significantImprovement ? '是' : '否') : '不适用'} · 改善 ${comparison.improvements} 项`,
    '',
    `毫秒指标须同时超过相对阈值且绝对变化至少为 ${comparison.minAbsDeltaMs} ms；百分比指标不受此绝对门槛限制。`,
    '',
    '| 指标 | 基线 | 候选 | 差值 | 变化 | A/A 噪声 | 阈值 | 判定 |',
    '|---|---:|---:|---:|---:|---:|---:|---|'
  ];
  const fmt = (value) => Number(value.toFixed(2));
  for (const row of comparison.rows) {
    const pct = row.deltaPct === null ? '不适用（基线为 0）' : `${fmt(row.deltaPct)}%`;
    lines.push(`| ${row.label} | ${fmt(row.baseline)} | ${fmt(row.candidate)} | ${fmt(row.delta)} | ${pct} | ${fmt(row.noisePct)}% | ${fmt(row.thresholdPct)}% | ${row.verdict} |`);
  }
  return `${lines.join('\n')}\n`;
}

function renderPerformanceReport(report) {
  const lines = [
    '# Photo Album Viewer 性能基线报告',
    '',
    `生成时间：${report.generatedAt}`,
    report.version ? `版本：${report.version}` : '版本：未提供',
    report.gitSha ? `提交：${report.gitSha}` : null,
    `状态：${report.ready ? '可用于完整比较' : '数据尚未完整，不能作为完整基线'}`,
    '',
    '| 场景 | 必测 | 状态 | 证据 |',
    '|---|---|---|---|'
  ].filter((line) => line !== null);
  for (const scenario of report.scenarios) {
    const evidence = scenario.evidence.length ? `${scenario.evidence.length} 组` : '无';
    const statusText = scenario.reason ? `${scenario.status} (${scenario.reason})` : scenario.status;
    lines.push(`| ${scenario.label} | ${scenario.required ? '是' : '否'} | ${statusText} | ${evidence} |`);
  }
  lines.push('', '## 规则', '', '- measured 表示已有通过正确性门槛的结构化性能数据。', '- invalid 表示数据缺失关键指标、样本数为 0 或正确性检查失败。', '- missing 表示本轮没有采集到该场景数据。', '- 只有所有 required 场景为 measured 时，报告才可作为完整基线。');
  return `${lines.join('\n')}\n`;
}

if (require.main === module) {
  const args = process.argv.slice(2);
  if (args[0] === '--compare') {
    const baselinePath = args[1];
    const candidatePath = args[2];
    const aaPaths = args[3] === '--aa' && args[4]?.split(',').map((file) => file.trim());
    if (!baselinePath || !candidatePath || (args.length !== 3 && (args.length !== 5 || !aaPaths?.every(Boolean)))) {
      console.error('Usage: node scripts/perf-report.cjs --compare <baseline.json> <candidate.json> [--aa <aa1.json,aa2.json,...>]');
      process.exit(1);
    }
    const baseline = readJson(baselinePath);
    const candidate = readJson(candidatePath);
    const comparison = comparePerformanceReports(baseline, candidate, { aa: aaPaths ? aaPaths.map(readJson) : undefined });
    console.log(renderComparisonMarkdown(comparison));
    console.log(JSON.stringify(comparison));
    process.exitCode = comparison.ok ? 0 : 2;
  } else {
    const evidenceDir = process.env.PAV_PERF_EVIDENCE_DIR || path.resolve('.3things/acceptance/evidence');
    const outputDir = process.env.PAV_PERF_OUTPUT_DIR || evidenceDir;
    const report = collectPerformanceReport({ evidenceDir, version: process.env.PAV_PERF_VERSION || null });
    fs.mkdirSync(outputDir, { recursive: true });
    fs.writeFileSync(path.join(outputDir, 'performance-report.json'), `${JSON.stringify(report, null, 2)}\n`);
    fs.writeFileSync(path.join(outputDir, 'performance-report.md'), renderPerformanceReport(report));
    console.log(JSON.stringify({ ready: report.ready, outputDir, scenarios: report.scenarios.map(({ id, status, reason }) => ({ id, status, ...(reason ? { reason } : {}) })) }));
    process.exitCode = report.ready ? 0 : 2;
  }
}

module.exports = {
  PERFORMANCE_SCENARIOS,
  collectPerformanceReport,
  renderPerformanceReport,
  comparePerformanceReports,
  renderComparisonMarkdown
};
