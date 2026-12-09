import useWindowWidth from './useWindowWidth';

/**
 * 按窗口宽度分档，与设计稿断点表一致（shell-spec-status 七）：
 * wide ≥1440 / regular 1100–1439 / medium 900–1099 / compact 700–899 / small <700。
 * 竖屏（高 > 宽）按宽度算。
 */
export function isNarrowBreakpoint(breakpoint) {
  return breakpoint === 'medium' || breakpoint === 'compact' || breakpoint === 'small';
}

export default function useBreakpoint() {
  const width = useWindowWidth();
  if (width >= 1440) return 'wide';
  if (width >= 1100) return 'regular';
  if (width >= 900) return 'medium';
  if (width >= 700) return 'compact';
  return 'small';
}
