const fs = require('node:fs');
const path = require('node:path');

const PERFORMANCE_SCENARIOS = [
  { id: 'startup', label: '启动到首屏可用', required: true },
  { id: 'folder-open', label: '目录打开与首屏呈现', required: false },
  { id: 'tab-switch', label: '高负载标签切换', required: true },
  { id: 'scroll', label: '长列表滚动与帧间隔', required: true },
  { id: 'thumbnails', label: '缩略图生成与队列', required: true },
  { id: 'cos-query', label: 'Cos 筛选与翻页', required: false },
  { id: 'viewer-flip', label: '大图查看器翻页', required: false },
  { id: 'long-run', label: '长时间运行内存', required: true }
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

function percentile(values, ratio) {
  const sorted = values.filter(isFiniteNumber).sort((a, b) => a - b);
  if (!sorted.length) return null;
  return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * ratio) - 1)];
}

function hasAnyFiniteMetric(obj, keys) {
  if (!obj || typeof obj !== 'object') return false;
  return keys.some((key) => isFiniteNumber(obj[key]));
}

function validateCollectedScenario(id, data) {
  if (!data || typeof data !== 'object') return { status: 'missing', evidence: [] };
  if (data.correctness === false || data.ok === false) {
    return { status: 'invalid', reason: 'correctness-failed', evidence: [data] };
  }
  const samples = isFiniteNumber(data.samples) ? data.samples : null;
  if (samples !== null && samples <= 0) {
    return { status: 'invalid', reason: 'zero-samples', evidence: [data] };
  }

  if (id === 'startup') {
    if (!hasAnyFiniteMetric(data, ['interactiveMs', 'p50Ms', 'p95Ms'])) {
      return { status: 'invalid', reason: 'missing-metrics', evidence: [data] };
    }
    return { status: 'measured', evidence: [data] };
  }
  if (id === 'folder-open') {
    if (!hasAnyFiniteMetric(data, ['p50Ms', 'p95Ms', 'albumOpenMs', 'wideDirOpenMs'])) {
      return { status: 'invalid', reason: 'missing-metrics', evidence: [data] };
    }
    return { status: 'measured', evidence: [data] };
  }
  if (id === 'tab-switch') {
    if (!hasAnyFiniteMetric(data, ['p50Ms', 'p95Ms', 'medianMs'])) {
      return { status: 'invalid', reason: 'missing-metrics', evidence: [data] };
    }
    return { status: 'measured', evidence: [data] };
  }
  if (id === 'scroll') {
    if (!hasAnyFiniteMetric(data, ['p50Ms', 'p95Ms', 'frameP95Ms'])) {
      return { status: 'invalid', reason: 'missing-metrics', evidence: [data] };
    }
    return { status: 'measured', evidence: [data] };
  }
  if (id === 'thumbnails') {
    if (!hasAnyFiniteMetric(data, ['coldP95Ms', 'warmP95Ms', 'p95Ms', 'coldReadyMs', 'warmReadyMs'])) {
      return { status: 'invalid', reason: 'missing-metrics', evidence: [data] };
    }
    return { status: 'measured', evidence: [data] };
  }
  if (id === 'cos-query') {
    if (!hasAnyFiniteMetric(data, ['p50Ms', 'p95Ms', 'searchMs', 'pageMs'])) {
      return { status: 'invalid', reason: 'missing-metrics', evidence: [data] };
    }
    return { status: 'measured', evidence: [data] };
  }
  if (id === 'viewer-flip') {
    if (!hasAnyFiniteMetric(data, ['p50Ms', 'p95Ms'])) {
      return { status: 'invalid', reason: 'missing-metrics', evidence: [data] };
    }
    return { status: 'measured', evidence: [data] };
  }
  if (id === 'long-run') {
    const hasMemory = isFiniteNumber(data.heapAfterBytes)
      || isFiniteNumber(data.rssBytes)
      || isFiniteNumber(data.retainedAfter?.usedSize)
      || isFiniteNumber(data.memory?.retainedAfter?.usedSize);
    if (!hasMemory) {
      return { status: 'invalid', reason: 'missing-memory-metrics', evidence: [data] };
    }
    return { status: 'measured', evidence: [data] };
  }
  return { status: 'invalid', reason: 'unknown-scenario', evidence: [data] };
}

function legacyTabSwitch(evidenceDir) {
  const source = readJson(path.join(evidenceDir, 'session-performance', 'installed-warm.json'));
  const results = source?.results || [];
  const rows = results.filter((row) => row.kind === 'folder' || row.kind === 'cos');
  if (!rows.length) return { status: 'missing', evidence: [] };
  const validRows = rows.filter((row) => isFiniteNumber(row.switches) && row.switches > 0 && isFiniteNumber(row.p95Ms));
  if (!validRows.length) return { status: 'invalid', reason: 'invalid-tab-switch-samples', evidence: rows };
  return {
    status: 'measured',
    evidence: validRows.map((row) => ({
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

function legacyScroll(evidenceDir) {
  const source = readJson(path.join(evidenceDir, 'tab-scroll', 'installed-verification.json'));
  if (!source) return { status: 'missing', evidence: [] };
  if (Array.isArray(source.scrollMetrics) && source.scrollMetrics.length) {
    const values = source.scrollMetrics.map((item) => item.dispatchToScrollMs).filter(isFiniteNumber);
    if (!values.length || source.ok === false) {
      return {
        status: 'invalid',
        reason: source.ok === false ? 'correctness-failed' : 'zero-samples',
        evidence: [{ samples: values.length, correctness: source.ok }]
      };
    }
    return {
      status: 'measured',
      evidence: [{
        samples: values.length,
        p50Ms: percentile(values, 0.5),
        p95Ms: percentile(values, 0.95),
        moved: source.scrollMetrics.filter((item) => item.moved).length,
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

function legacyLongRun(evidenceDir) {
  const memory = readJson(path.join(evidenceDir, 'session-performance', 'memory-installed.json'));
  const warm = readJson(path.join(evidenceDir, 'session-performance', 'installed-warm.json'));
  const highLoad = warm?.results?.filter((row) => row.pagesPerTab >= 1000) || [];
  if (!memory && !highLoad.length) return { status: 'missing', evidence: [] };
  if (memory) {
    const hasMemoryNumber = isFiniteNumber(memory.retainedAfter?.usedSize)
      || isFiniteNumber(memory.heapAfterBytes)
      || isFiniteNumber(memory.rssBytes);
    if (!hasMemoryNumber) {
      return { status: 'invalid', reason: 'missing-memory-metrics', evidence: [{ memory }] };
    }
    return {
      status: 'measured',
      evidence: [{
        memory,
        highLoadSwitches: highLoad.map((row) => ({ kind: row.kind, p95Ms: row.p95Ms, heap: row.heap }))
      }]
    };
  }
  return {
    status: 'partial',
    evidence: [{
      memory: null,
      highLoadSwitches: highLoad.map((row) => ({ kind: row.kind, p95Ms: row.p95Ms, heap: row.heap }))
    }]
  };
}

function collectPerformanceReport({ evidenceDir, generatedAt = new Date().toISOString(), version = null }) {
  const collected = readJson(path.join(evidenceDir, 'collected-metrics.json'));
  const fromCollected = collected && collected.schemaVersion >= 2 && collected.scenarios && typeof collected.scenarios === 'object'
    ? collected.scenarios
    : null;

  const scenarios = {};
  for (const def of PERFORMANCE_SCENARIOS) {
    if (fromCollected && Object.prototype.hasOwnProperty.call(fromCollected, def.id)) {
      scenarios[def.id] = validateCollectedScenario(def.id, fromCollected[def.id]);
      continue;
    }
    if (def.id === 'startup') {
      const raw = readJson(path.join(evidenceDir, 'startup.json'));
      scenarios.startup = validateCollectedScenario('startup', raw);
    } else if (def.id === 'thumbnails') {
      const raw = readJson(path.join(evidenceDir, 'thumbnails.json'));
      scenarios.thumbnails = validateCollectedScenario('thumbnails', raw);
    } else if (def.id === 'tab-switch') {
      scenarios['tab-switch'] = legacyTabSwitch(evidenceDir);
    } else if (def.id === 'scroll') {
      scenarios.scroll = legacyScroll(evidenceDir);
    } else if (def.id === 'long-run') {
      scenarios['long-run'] = legacyLongRun(evidenceDir);
    } else {
      scenarios[def.id] = { status: 'missing', evidence: [] };
    }
  }

  const required = PERFORMANCE_SCENARIOS
    .filter((item) => item.required)
    .map(({ id }) => scenarios[id]);

  return {
    schemaVersion: 2,
    generatedAt,
    version: version || collected?.version || null,
    gitSha: collected?.gitSha || null,
    datasetSignature: collected?.datasetSignature || null,
    ready: required.every((item) => item.status === 'measured'),
    scenarios: PERFORMANCE_SCENARIOS.map((definition) => ({ ...definition, ...scenarios[definition.id] }))
  };
}

function extractPrimaryMetrics(report) {
  const byId = new Map((report?.scenarios || []).map((s) => [s.id, s]));
  const first = (id) => byId.get(id)?.evidence?.[0] || null;

  const startup = first('startup');
  const folderOpen = first('folder-open');
  const tabSwitch = first('tab-switch');
  const scroll = first('scroll');
  const thumbnails = first('thumbnails');
  const cosQuery = first('cos-query');
  const viewerFlip = first('viewer-flip');
  const longRun = first('long-run');

  return [
    { id: 'startup.interactiveMs', label: '启动到可交互 (ms)', lowerIsBetter: true, value: startup?.interactiveMs ?? startup?.p50Ms ?? startup?.p95Ms ?? null },
    { id: 'folder-open.p50Ms', label: '打开大目录 p50 (ms)', lowerIsBetter: true, value: folderOpen?.p50Ms ?? folderOpen?.albumOpenMs ?? null },
    { id: 'folder-open.wideDirOpenMs', label: '打开宽目录 (ms)', lowerIsBetter: true, value: folderOpen?.wideDirOpenMs ?? null },
    { id: 'tab-switch.p50Ms', label: '标签切换 p50 (ms)', lowerIsBetter: true, value: tabSwitch?.p50Ms ?? tabSwitch?.medianMs ?? null },
    { id: 'tab-switch.p95Ms', label: '标签切换 p95 (ms)', lowerIsBetter: true, value: tabSwitch?.p95Ms ?? null },
    { id: 'scroll.frameP95Ms', label: '长列表滚动帧间隔 p95 (ms)', lowerIsBetter: true, value: scroll?.frameP95Ms ?? scroll?.p95Ms ?? null },
    { id: 'thumbnails.coldReadyMs', label: '缩略图冷缓存首屏出图 (ms)', lowerIsBetter: true, value: thumbnails?.coldReadyMs ?? thumbnails?.coldP95Ms ?? thumbnails?.p95Ms ?? null },
    { id: 'thumbnails.warmReadyMs', label: '缩略图暖缓存首屏出图 (ms)', lowerIsBetter: true, value: thumbnails?.warmReadyMs ?? thumbnails?.warmP95Ms ?? null },
    { id: 'cos-query.p50Ms', label: 'Cos 搜索/翻页 p50 (ms)', lowerIsBetter: true, value: cosQuery?.p50Ms ?? cosQuery?.searchMs ?? null },
    { id: 'viewer-flip.p50Ms', label: '大图翻页 p50 (ms)', lowerIsBetter: true, value: viewerFlip?.p50Ms ?? null },
    { id: 'viewer-flip.p95Ms', label: '大图翻页 p95 (ms)', lowerIsBetter: true, value: viewerFlip?.p95Ms ?? null },
    { id: 'long-run.heapAfterMB', label: 'GC 后渲染堆内存 (MB)', lowerIsBetter: true, value: isFiniteNumber(longRun?.heapAfterBytes) ? Number((longRun.heapAfterBytes / 1048576).toFixed(2)) : null },
    { id: 'long-run.rssMB', label: '主进程 RSS 内存 (MB)', lowerIsBetter: true, value: isFiniteNumber(longRun?.rssBytes) ? Number((longRun.rssBytes / 1048576).toFixed(2)) : null }
  ];
}

function comparePerformanceReports(baseline, candidate, { regressionThresholdPct = 15 } = {}) {
  const baseMetrics = extractPrimaryMetrics(baseline);
  const candMetrics = new Map(extractPrimaryMetrics(candidate).map((item) => [item.id, item]));
  const rows = [];
  let regressions = 0;
  let improvements = 0;

  for (const base of baseMetrics) {
    const cand = candMetrics.get(base.id);
    if (!isFiniteNumber(base.value) && !isFiniteNumber(cand?.value)) continue;
    const baseVal = isFiniteNumber(base.value) ? base.value : null;
    const candVal = isFiniteNumber(cand?.value) ? cand.value : null;
    let delta = null;
    let deltaPct = null;
    let verdict = 'incomplete';
    if (baseVal !== null && candVal !== null) {
      delta = Number((candVal - baseVal).toFixed(2));
      deltaPct = baseVal === 0 ? 0 : Number((((candVal - baseVal) / baseVal) * 100).toFixed(1));
      const worse = base.lowerIsBetter ? deltaPct > regressionThresholdPct : deltaPct < -regressionThresholdPct;
      const better = base.lowerIsBetter ? deltaPct < -5 : deltaPct > 5;
      if (worse) {
        verdict = 'regressed';
        regressions += 1;
      } else if (better) {
        verdict = 'improved';
        improvements += 1;
      } else {
        verdict = 'neutral';
      }
    }
    rows.push({
      id: base.id,
      label: base.label,
      baseline: baseVal,
      candidate: candVal,
      delta,
      deltaPct,
      verdict
    });
  }

  return {
    baselineVersion: baseline?.version || null,
    candidateVersion: candidate?.version || null,
    baselineReady: Boolean(baseline?.ready),
    candidateReady: Boolean(candidate?.ready),
    ok: Boolean(baseline?.ready) && Boolean(candidate?.ready) && regressions === 0,
    regressions,
    improvements,
    rows
  };
}

function renderComparisonMarkdown(comparison) {
  const lines = [
    '# Photo Album Viewer 性能 A/B 对比报告',
    '',
    `- 基线版本：${comparison.baselineVersion || '未知'}（ready=${comparison.baselineReady}）`,
    `- 候选版本：${comparison.candidateVersion || '未知'}（ready=${comparison.candidateReady}）`,
    `- 结论：${comparison.ok ? '通过（无超阈值退化）' : '未通过（存在缺项或退化）'} · 改善 ${comparison.improvements} 项 · 退化 ${comparison.regressions} 项`,
    '',
    '| 指标 | 基线 | 候选 | 差值 | 变化 | 判定 |',
    '|---|---:|---:|---:|---:|---|'
  ];
  for (const row of comparison.rows) {
    const fmt = (v) => (v === null ? '—' : String(v));
    const pct = row.deltaPct === null ? '—' : `${row.deltaPct > 0 ? '+' : ''}${row.deltaPct}%`;
    lines.push(`| ${row.label} | ${fmt(row.baseline)} | ${fmt(row.candidate)} | ${fmt(row.delta)} | ${pct} | ${row.verdict} |`);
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
  lines.push('', '## 规则', '', '- measured 表示已有通过正确性门槛的结构化性能数据。', '- invalid 表示数据缺失关键指标、样本数为 0 或正确性检查失败。', '- verification-only 表示已有功能验证，但还没有用户可感知的性能指标。', '- missing 表示本轮没有采集到该场景数据。', '- 只有所有 required 场景为 measured 时，报告才可作为完整基线。');
  return `${lines.join('\n')}\n`;
}

if (require.main === module) {
  const args = process.argv.slice(2);
  if (args[0] === '--compare') {
    const baselinePath = args[1];
    const candidatePath = args[2];
    if (!baselinePath || !candidatePath) {
      console.error('Usage: node scripts/perf-report.cjs --compare <baseline.json> <candidate.json>');
      process.exit(1);
    }
    const baseline = readJson(baselinePath);
    const candidate = readJson(candidatePath);
    const comparison = comparePerformanceReports(baseline, candidate);
    console.log(renderComparisonMarkdown(comparison));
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
