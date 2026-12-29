import { CHANNELS, invoke, subscribe as subscribeIpc } from './ipc';
import { normalizePinnedTarget } from '../../common/pinned-target';

export async function list() {
  const response = await invoke(CHANNELS.PINNED_ENTRIES_LIST);
  if (!response?.ok) throw new Error(response?.error || '无法读取常驻入口');
  return response.snapshot;
}

export function mutate(request) {
  return invoke(CHANNELS.PINNED_ENTRIES_MUTATE, request);
}

export function subscribe(listener) {
  return subscribeIpc(CHANNELS.PINNED_ENTRIES_UPDATED, listener);
}

export function targetForLocation(location, sources) {
  if (location?.kind === 'folder') {
    const source = sources.find(item => item.sourceId === location.sourceId);
    return normalizePinnedTarget({
      ...location, relativePath: location.relativePath || '', sourceGeneration: source?.sourceGeneration
    });
  }
  if (location?.kind === 'cos-sets') {
    if (location.recentOnly) return null;
    return normalizePinnedTarget({
      kind: location.kind, viewKind: location.viewKind || 'all',
      entityId: location.entity?.id || location.entityId
    });
  }
  return normalizePinnedTarget(location);
}

export function locationForPin({ target, labelHint }) {
  if (target.kind === 'folder') {
    return { kind: 'folder', sourceId: target.sourceId, relativePath: target.relativePath };
  }
  if (target.kind === 'cos-sets') {
    const { kind, viewKind, entityId } = target;
    return { kind, viewKind, ...(entityId ? { entity: { id: entityId, name: labelHint.title } } : {}) };
  }
  return { kind: target.kind };
}
