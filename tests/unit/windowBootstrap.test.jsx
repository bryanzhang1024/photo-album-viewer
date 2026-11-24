import React from 'react';
import { render, screen } from '@testing-library/react';
import { getBrowseWindowStartup } from '../../src/ui/App';
import {
  HashRouter,
  Route,
  Routes,
  useLocation
} from 'react-router-dom';

import {
  createNavigationTargetV1
} from '../helpers/sourceRootFixtures';

jest.mock('electron', () => ({
  app: {},
  BrowserWindow: jest.fn()
}));
jest.mock('electron-is-dev', () => false);
jest.mock('http', () => ({ get: jest.fn() }));

const { buildWindowUrl } = require('../../src/main/services/WindowService');

function LocationProbe() {
  const location = useLocation();
  return (
    <output data-testid="location-search">
      {location.search}
    </output>
  );
}

function renderGeneratedHash(windowUrl) {
  window.history.replaceState({}, '', '/');
  window.location.hash = new URL(windowUrl).hash;
  render(
    <HashRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <Routes>
        <Route path="/browse" element={<LocationProbe />} />
      </Routes>
    </HashRouter>
  );
}

describe('window HashRouter bootstrap', () => {
  test('rejects a legacy initialPath launch target', () => {
    expect(() => buildWindowUrl('http://localhost:3000/', '/Photos/旅行 100%'))
      .toThrow('Invalid window launch target');
  });

  test('a cold --folder launch opens its source root without restoring the regular tab session', () => {
    const target = createNavigationTargetV1({ relativePath: '', viewMode: 'browse', initialMediaRelativePath: null });
    const url = new URL(buildWindowUrl('http://localhost:3000/', target));
    expect(getBrowseWindowStartup(url)).toEqual({
      ephemeral: true,
      initialLocation: { kind: 'folder', sourceId: target.sourceId, relativePath: '' }
    });
  });

  test('exposes a generated canonical sourceId through useLocation.search', () => {
    const target = createNavigationTargetV1({
      relativePath: '2026/旅行 100%',
      initialMediaRelativePath: null
    });
    const windowUrl = buildWindowUrl('http://localhost:3000/', target);

    renderGeneratedHash(windowUrl);

    const search = screen.getByTestId('location-search').textContent;
    expect(search).toContain('sourceId=');
    expect(new URLSearchParams(search).get('sourceId')).toBe(target.sourceId);
  });
});
