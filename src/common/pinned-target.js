const { isPortableRelativePath } = require('./path-codec');
const { normalizeSourceIdV1 } = require('./contracts/navigation-contract-v1');

const BUILT_INS = ['roots', 'favorites', 'cos-characters', 'cos-cosers', 'cos-works', 'cos-styles', 'cos-other-works'];
const ENTITY_VIEWS = ['characters', 'cosers', 'works', 'styles'];

// Canonical identity, shared by persistence and current-tab matching. No visit state.
function normalizePinnedTarget(value) {
  if (!value || typeof value !== 'object') return null;
  const { kind, relativePath, sourceGeneration, viewKind, entityId } = value;
  if (kind === 'folder') {
    const sourceId = normalizeSourceIdV1(value.sourceId);
    if (!sourceId || !isPortableRelativePath(relativePath)
      || !Number.isSafeInteger(sourceGeneration) || sourceGeneration < 1) return null;
    return { kind, sourceId, relativePath, sourceGeneration };
  }
  if (BUILT_INS.includes(kind)) return { kind };
  if (kind !== 'cos-sets') return null;
  if (viewKind === 'all' && entityId == null) return { kind, viewKind };
  if (ENTITY_VIEWS.includes(viewKind) && typeof entityId === 'string' && entityId.trim()) {
    return { kind, viewKind, entityId };
  }
  return null;
}

function pinnedTargetKey(value) {
  const target = normalizePinnedTarget(value);
  return target ? JSON.stringify(target) : null;
}

module.exports = { normalizePinnedTarget, pinnedTargetKey };
