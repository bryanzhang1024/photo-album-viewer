import { useCallback, useContext, useEffect, useState } from 'react';
import { DENSITY_LEVELS, defaultSortDirection } from '../../data/prefs';

import { PagePreferencesContext } from '../../hooks/useScrollMemory';

const DENSITY_KEY = 'pav.cos.density.v1';
const HIDE_SELFIES_KEY = 'pav.cos.hideSelfies.v1';
const HIDE_SELFIES_EVENT = 'pav:cos-hide-selfies';
const capturedStorageEvents = new WeakSet();
const SORT_KEY = (pageKey) => `pav.cos.sort.v1:${pageKey}`;
const FIT_KEY = (setId) => `pav.cos.fit.v1:${setId}`;
const SET_LIST_SORT_KEYS = ['intakeAt', 'mediaDate', 'name', 'imageCount', 'lastModified'];
export const COS_ALBUM_SORT_FIELDS = [
  { key: 'name', label: '名称' },
  { key: 'size', label: '大小' },
  { key: 'lastModified', label: '修改日期' }
];
const ALBUM_SORT_KEYS = COS_ALBUM_SORT_FIELDS.map(({ key }) => key);
export const COS_CHARACTER_SORT_FIELDS = [
  { key: 'name', label: '名称' },
  { key: 'setCount', label: '套数' }
];
const CHARACTER_SORT_KEYS = COS_CHARACTER_SORT_FIELDS.map(({ key }) => key);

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
export function useCosSort(pageKey, defaultField = 'name', legacyPageKey = null, { enabled = true } = {}) {
  const memory = useContext(PagePreferencesContext);
  const readSort = () => {
    const fallback = { field: defaultField, direction: defaultSortDirection(defaultField) };
    if (!enabled) return fallback;
    const fields = ['entities:characters', 'entities:cosers', 'entities:works', 'entities:styles'].includes(pageKey) ? CHARACTER_SORT_KEYS
      : pageKey.startsWith('set:') ? ALBUM_SORT_KEYS : SET_LIST_SORT_KEYS;
    if (memory?.cosSort) return fields.includes(memory.cosSort.field) ? memory.cosSort : fallback;
    try {
      const raw = window.localStorage.getItem(SORT_KEY(pageKey)) || (legacyPageKey ? window.localStorage.getItem(SORT_KEY(legacyPageKey)) : null);
      const parsed = raw ? JSON.parse(raw) : null;
      if (parsed && fields.includes(parsed.field)) {
        return { field: parsed.field, direction: parsed.direction === 'desc' ? 'desc' : 'asc' };
      }
    } catch (_error) {
      // 退回默认
    }
    return fallback;
  };
  const [stored, setStored] = useState(() => ({ pageKey, enabled, sort: readSort() }));
  const needsRead = stored.pageKey !== pageKey || stored.enabled !== enabled;
  const sort = needsRead ? readSort() : stored.sort;
  if (needsRead) setStored({ pageKey, enabled, sort });
  const setSort = useCallback((next) => {
    if (!enabled) return;
    setStored({ pageKey, enabled, sort: next });
    if (memory) { memory.cosSort = next; memory.onChange?.(); }
    try {
      window.localStorage.setItem(SORT_KEY(pageKey), JSON.stringify(next));
    } catch (_error) {
      // 存储不可用时只在本页生效
    }
  }, [pageKey, enabled, memory]);
  useEffect(() => {
    if (enabled && memory && memory.cosSort !== sort) {
      memory.cosSort = sort;
      memory.onChange();
    }
  }, [enabled, memory, sort]);
  return [sort, setSort];
}

/** One filter for the whole app, not a tab or page preference. */
export function useCosHideSelfies() {
  const [hideSelfies, setHidden] = useState(() => readNumber(HIDE_SELFIES_KEY, 0) === 1);
  useEffect(() => {
    const onToggle = (event) => setHidden(event.detail === true);
    const onStorage = (event) => {
      if (event.key !== HIDE_SELFIES_KEY && event.key !== null) return;
      // One capture saves all visible panes before any of them changes variant.
      if (!capturedStorageEvents.has(event)) {
        capturedStorageEvents.add(event);
        window.dispatchEvent(new Event('pav:capture-scroll'));
      }
      setHidden(event.key === HIDE_SELFIES_KEY && event.newValue === '1');
    };
    window.addEventListener(HIDE_SELFIES_EVENT, onToggle);
    window.addEventListener('storage', onStorage);
    setHidden(readNumber(HIDE_SELFIES_KEY, 0) === 1);
    return () => {
      window.removeEventListener(HIDE_SELFIES_EVENT, onToggle);
      window.removeEventListener('storage', onStorage);
    };
  }, []);
  const setHideSelfies = useCallback((next) => {
    window.dispatchEvent(new Event('pav:capture-scroll'));
    write(HIDE_SELFIES_KEY, next === true ? '1' : '0');
    window.dispatchEvent(new CustomEvent(HIDE_SELFIES_EVENT, { detail: next === true }));
  }, []);
  return [hideSelfies, setHideSelfies];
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
