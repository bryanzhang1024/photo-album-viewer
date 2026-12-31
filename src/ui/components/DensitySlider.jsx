import React, { useCallback, useRef } from 'react';
import { GridIcon } from '../icons';

const MIN_DENSITY = 0;
const MAX_DENSITY = 2;

export function clampDensity(value) {
  return Math.max(MIN_DENSITY, Math.min(MAX_DENSITY, Number(value) || 0));
}

export function useDensityWheel(value, onChange) {
  const lastStep = useRef(0);
  return useCallback((event) => {
    if (!event.metaKey && !event.ctrlKey) return;
    event.preventDefault();
    const now = Date.now();
    if (now - lastStep.current < 120) return;
    lastStep.current = now;
    const direction = event.deltaY < 0 ? 1 : -1;
    const next = clampDensity(value + direction);
    if (next !== value) onChange(next);
  }, [value, onChange]);
}

export default function DensitySlider({ value, onChange }) {
  const setDensity = next => onChange?.(clampDensity(next));
  return (
    <div className="density-slider" aria-label="缩略图大小控制">
      <button type="button" className="density-step" aria-label="缩小缩略图" title="缩小缩略图"
        disabled={value <= MIN_DENSITY} onClick={() => setDensity(value - 1)}>
        <span className="density-grid density-grid-small"><GridIcon /></span>
      </button>
      <input className="ctrl-range" type="range" min={MIN_DENSITY} max={MAX_DENSITY} step="1"
        value={value} aria-label="缩略图大小" onChange={event => setDensity(event.target.value)} />
      <button type="button" className="density-step" aria-label="放大缩略图" title="放大缩略图"
        disabled={value >= MAX_DENSITY} onClick={() => setDensity(value + 1)}>
        <span className="density-grid density-grid-large"><GridIcon /></span>
      </button>
    </div>
  );
}
