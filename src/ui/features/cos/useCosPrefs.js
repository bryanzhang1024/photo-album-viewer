import { useCallback, useContext, useEffect, useState } from 'react';
import { DENSITY_LEVELS, defaultSortDirection } from '../../data/prefs';

import { PagePreferencesContext } from '../../hooks/useScrollMemory';

const DENSITY_KEY = 'pav.cos.density.v1';
const SORT_KEY = (pageKey) => `pav.cos.sort.v1:${pageKey}`;
const FIT_KEY = (setId) => `pav.cos.fit.v1:${setId}`;
const SET_LIST_SORT_KEYS = ['sourceOrder', 'name', 'imageCount', 'lastModified'];
export const COS_ALBUM_SORT_FIELDS = [
  { key: 'name', label: '名称' },
  { key: 'size', label: '大小' },
  { key: 'lastModified', label: '修改日期' }
];
const ALBUM_SORT_KEYS = COS_ALBUM_SORT_FIELDS.map(({ key }) => key);

function readNumber(key, fallback) {
  try {
    const raw = window.localStorage.getItem(key);
    if (raw === null) return fallback;
    const value = Number(raw);
    return Number.isFinite(value) ? value : fallback;
  } catch (_error) {
    return fallback;
  }
}

function write(key, value) {
  try {
    window.localStorage.setItem(key, String(value));
  } catch (_error) {
    // 存储不可用时只在本页生效
  }
}

/**
 * Cos 各页共用一个缩略图密度偏好：Cos 图库是一整库，不像文件夹那样按目录记忆。
 * 缺省与照片来源一致（紧凑 148）。
 */
export function useCosDensity() {
  const [density, setDensityState] = useState(() => {
    const value = readNumber(DENSITY_KEY, 0);
    return value >= 0 && value <= 2 ? value : 0;
  });
  const setDensity = useCallback((next) => {
    setDensityState(next);
    write(DENSITY_KEY, next);
  }, []);
  return [density, setDensity, DENSITY_LEVELS[density] || DENSITY_LEVELS[0]];
}

/**
 * 密度档位 → 网格最小卡宽：COS 三页与文件夹页用同一条规则（窄窗下限 200），
 * 滑杆调档必须真正改变网格列数，不能只记住偏好。
 */
export function minWidthForDensity(density, windowWidth = Number.POSITIVE_INFINITY) {
  const level = DENSITY_LEVELS[density] || DENSITY_LEVELS[0];
  return windowWidth < 760 ? Math.max(200, level.minWidth) : level.minWidth;
}

/** 排序偏好：每类页面各记一份（全部作品 / 某个署名下的套图 / 某套照片）。 */
export function useCosSort(pageKey, field = 'name', legacyPageKey = null) {
  const memory = useContext(PagePreferencesContext);
  const readSort = () => {
    if (memory?.cosSort) return memory.cosSort;
    const fields = pageKey.startsWith('set:') ? ALBUM_SORT_KEYS : SET_LIST_SORT_KEYS;
    try {
      const raw = window.localStorage.getItem(SORT_KEY(pageKey)) || (legacyPageKey ? window.localStorage.getItem(SORT_KEY(legacyPageKey)) : null);
      const parsed = raw ? JSON.parse(raw) : null;
      if (parsed && fields.includes(parsed.field)) {
        return { field: parsed.field, direction: parsed.direction === 'desc' ? 'desc' : 'asc' };
      }
    } catch (_error) {
      // 退回默认
    }
    return { field, direction: defaultSortDirection(field) };
  };
  const [stored, setStored] = useState(() => ({ pageKey, sort: readSort() }));
  const sort = stored.pageKey === pageKey ? stored.sort : readSort();
  if (stored.pageKey !== pageKey) setStored({ pageKey, sort });
  const setSort = useCallback((next) => {
    setStored({ pageKey, sort: next });
    if (memory) { memory.cosSort = next; memory.onChange?.(); }
    try {
      window.localStorage.setItem(SORT_KEY(pageKey), JSON.stringify(next));
    } catch (_error) {
      // 存储不可用时只在本页生效
    }
  }, [pageKey, memory]);
  useEffect(() => {
    if (memory && !memory.cosSort) {
      memory.cosSort = sort;
      memory.onChange();
    }
  }, [memory, sort]);
  return [sort, setSort];
}

/** 套图照片页的「完整显示」开关：按套图记住，与文件夹页的按目录记忆一致。 */
export function useCosFit(setId) {
  const [fit, setFitState] = useState(() => {
    try {
      return window.localStorage.getItem(FIT_KEY(setId)) === '1';
    } catch (_error) {
      return false;
    }
  });
  useEffect(() => {
    try {
      setFitState(window.localStorage.getItem(FIT_KEY(setId)) === '1');
    } catch (_error) {
      setFitState(false);
    }
  }, [setId]);
  const setFit = useCallback((next) => {
    setFitState(next);
    try {
      window.localStorage.setItem(FIT_KEY(setId), next ? '1' : '0');
    } catch (_error) {
      // 存储不可用时只在本页生效
    }
  }, [setId]);
  return [fit, setFit];
}

/** Source choice belongs to the person, while scroll positions remain tab-local. */
export function useCosSource(personId) {
  const memory = useContext(PagePreferencesContext);
  const key = `pav.cos.source.v1:${personId}`;
  const [source, setSourceState] = useState(() => {
    if (memory?.cosSource !== undefined) return memory.cosSource;
    try { return window.localStorage.getItem(key) || ''; } catch (_) { return ''; }
  });
  const setSource = next => { setSourceState(next); if (memory) { memory.cosSource = next; memory.onChange?.(); } write(key, next); };
  useEffect(() => {
    if (memory && memory.cosSource === undefined) {
      memory.cosSource = source;
      memory.onChange();
    }
  }, [memory, source]);
  return [source, setSource];
}
