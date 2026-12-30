import { SINGLETON_WORKS_LABEL } from '../../common/cosWorks';

/**
 * 父级按实际来路，不是浏览历史。面包屑、Esc 和 ⌘↑ 共用这份层级。
 */
const ENTRANCE_KIND = {
  characters: 'cos-characters',
  cosers: 'cos-cosers',
  works: 'cos-works',
  styles: 'cos-styles'
};

export const COS_ENTITY_PAGE_KINDS = [...Object.values(ENTRANCE_KIND), 'cos-other-works'];

function cosSetParent({ origin = {} }) {
  if (origin?.viewKind === 'favorites') return { kind: 'favorites' };
  if (origin?.list?.kind === 'cos-sets') return origin.list;
  const viewKind = origin?.viewKind || 'all';
  if (ENTRANCE_KIND[viewKind] && !origin?.entityId) return { kind: ENTRANCE_KIND[viewKind] };
  return {
    kind: 'cos-sets',
    viewKind,
    entity: origin?.entityId ? { id: origin.entityId, name: origin.entityName || '' } : null
  };
}

export default function parentLocation(location) {
  switch (location?.kind) {
    case 'folder': {
      if (location.origin?.viewKind === 'favorites') return { kind: 'favorites' };
      const segments = String(location.relativePath || '').split('/').filter(Boolean);
      if (segments.length === 0) return { kind: 'roots' };
      return {
        kind: 'folder',
        sourceId: location.sourceId,
        relativePath: segments.slice(0, -1).join('/'),
        siblings: null
      };
    }
    case 'recent-comics': return { kind: 'roots' };
    case 'cos-set':
      return cosSetParent(location);
    case 'cos-other-works':
      return { kind: 'cos-works' };
    case 'cos-sets': {
      if (location.fromOtherWorks) return { kind: 'cos-other-works' };
      const kind = ENTRANCE_KIND[location.viewKind];
      return kind ? { kind } : null;
    }
    default:
      return null;
  }
}

export function cosLocationLabel(location) {
  switch (location.kind) {
    case 'favorites': return '我的收藏';
    case 'recent-comics': return '最近漫画';
    case 'cos-characters': return '按角色';
    case 'cos-cosers': return '按署名';
    case 'cos-works': return '按原作';
    case 'cos-other-works': return SINGLETON_WORKS_LABEL;
    case 'cos-styles': return '按风格';
    case 'cos-sets': return location.entity?.name || '全部作品';
    default: return '';
  }
}

export function cosAncestors(location) {
  const ancestors = [];
  for (let parent = parentLocation(location); parent; parent = parentLocation(parent)) {
    ancestors.unshift(parent);
  }
  return ancestors;
}
