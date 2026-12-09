const SCHEMA = 'cos-first-intake/1';
const RECENT_COS_SORT = Object.freeze({ sortBy: 'firstIntakeAt', sortDirection: 'desc' });
const RECENT_SET_LIMIT = 200;

function intakeTimestamp(date) {
  if (typeof date !== 'string' || date !== date.trim()) return NaN;
  const calendar = /^(\d{4}-\d{2}-\d{2})(?:T(?:[01]\d|2[0-3]):\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2}))?$/.exec(date);
  if (!calendar) return NaN;
  const day = new Date(calendar[1]);
  if (!Number.isFinite(+day) || day.toISOString().slice(0, 10) !== calendar[1]) return NaN;
  return Date.parse(date.length === 10 ? `${date}T00:00:00+08:00` : date);
}

function readFirstIntake(ledger) {
  if (ledger?.schema !== SCHEMA || !Array.isArray(ledger.entries)) {
    throw new Error('首次入库清单格式无效');
  }
  const dates = new Map();
  for (const entry of ledger.entries) {
    const time = intakeTimestamp(entry?.date);
    if (!entry || typeof entry.id !== 'string' || !entry.id || entry.id !== entry.id.trim()
      || dates.has(entry.id) || !Number.isFinite(time) || time <= 0
      || typeof entry.source !== 'string' || !entry.source.trim()) {
      throw new Error('首次入库清单含重复 ID 或无效记录');
    }
    dates.set(entry.id, time);
  }
  return dates;
}

const RECENT_COS_OPTIONS = Object.freeze({ ...RECENT_COS_SORT, viewKind: 'recent' });

module.exports = { RECENT_COS_OPTIONS, SCHEMA, intakeTimestamp, readFirstIntake, RECENT_COS_SORT, RECENT_SET_LIMIT };
