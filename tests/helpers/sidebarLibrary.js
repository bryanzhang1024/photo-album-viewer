import { fireEvent, screen } from '@testing-library/react';

// Suites exercising page commands rather than the rail use the fixed wide layout.
export function useWideSidebar() {
  let previousWidth;
  beforeEach(() => {
    previousWidth = window.innerWidth;
    window.innerWidth = 1440;
  });
  afterEach(() => {
    window.innerWidth = previousWidth;
  });
}

export function openSidebarLibrary() {
  const disclosure = screen.getByRole('button', { name: '图库与照片来源' });
  if (disclosure.getAttribute('aria-expanded') !== 'true') fireEvent.click(disclosure);
}
