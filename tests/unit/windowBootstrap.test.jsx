import { EventEmitter } from 'events';
import { getBrowseWindowStartup } from '../../src/ui/App';

import {
  createNavigationTargetV1
} from '../helpers/sourceRootFixtures';

jest.mock('electron', () => ({
  app: { quit: jest.fn() },
  BrowserWindow: jest.fn()
}));
jest.mock('electron-is-dev', () => false);
jest.mock('http', () => ({ get: jest.fn() }));

const { BrowserWindow } = require('electron');
const { buildWindowUrl, createWindow } = require('../../src/main/services/WindowService');
const START_URL = 'http://localhost:3000/';

function mockBrowserWindow() {
  const win = Object.assign(new EventEmitter(), {
    loadURL: jest.fn(),
    webContents: new EventEmitter()
  });
  BrowserWindow.mockReturnValueOnce(win);
  return win;
}

describe('window URL bootstrap', () => {
  test('rejects a legacy initialPath launch target', () => {
    expect(() => buildWindowUrl(START_URL, '/Photos/旅行 100%'))
      .toThrow('Invalid window launch target');
  });

  test('does not open a folder from a legacy initialPath in the hash', () => {
    const params = new URLSearchParams({ session: 'ephemeral', initialPath: '/Photos/旅行 100%' });
    const url = new URL(`${START_URL}#/browse?${params}`);

    expect(getBrowseWindowStartup(url)).toEqual({
      ephemeral: true,
      initialLocation: { kind: 'roots' }
    });
  });

  test('a cold --folder launch opens its source root without restoring the regular tab session', () => {
    const target = createNavigationTargetV1({ relativePath: '', viewMode: 'browse', initialMediaRelativePath: null });
    const url = new URL(buildWindowUrl(START_URL, target));
    expect(getBrowseWindowStartup(url)).toEqual({
      ephemeral: true,
      initialLocation: { kind: 'folder', sourceId: target.sourceId, relativePath: '' }
    });
  });

  test('round-trips a folder path containing spaces and a percent sign', () => {
    const target = createNavigationTargetV1({
      relativePath: '2026/旅行 100%',
      initialMediaRelativePath: null
    });
    const url = new URL(buildWindowUrl(START_URL, target));

    expect(getBrowseWindowStartup(url)).toEqual({
      ephemeral: true,
      initialLocation: { kind: 'folder', sourceId: target.sourceId, relativePath: '2026/旅行 100%' }
    });
  });

  test('a blank main window leaves the saved tab session eligible for restore', () => {
    const windowUrl = buildWindowUrl(START_URL);

    expect(windowUrl).toBe(START_URL);
    expect(getBrowseWindowStartup(new URL(windowUrl))).toEqual({
      ephemeral: false,
      initialLocation: { kind: 'roots' }
    });
  });

  test.each([
    ['secondary blank', null, '#/?session=ephemeral', true],
    ['settings', '#/settings', '#/settings', false]
  ])('preserves the %s window route and session', (_name, hashUrl, hash, ephemeral) => {
    const mainWindow = mockBrowserWindow();
    const secondWindow = mockBrowserWindow();
    try {
      createWindow();
      createWindow(null, { hashUrl });

      expect(secondWindow.loadURL).toHaveBeenCalledTimes(1);
      const url = new URL(secondWindow.loadURL.mock.lastCall[0]);
      expect(url.hash).toBe(hash);
      expect(getBrowseWindowStartup(url)).toEqual({
        ephemeral,
        initialLocation: { kind: 'roots' }
      });
    } finally {
      secondWindow.emit('closed');
      mainWindow.emit('closed');
    }
  });
});

test.each([
  ['darwin', null, true],
  ['darwin', '#/settings', undefined],
  ['linux', null, undefined]
])('%s %s: only macOS browse windows accept the first mouse press', (platform, hashUrl, expected) => {
  const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform');
  const win = mockBrowserWindow();
  Object.defineProperty(process, 'platform', { value: platform });
  try {
    createWindow(null, { hashUrl });
    expect(BrowserWindow).toHaveBeenLastCalledWith(expect.any(Object));
    expect(BrowserWindow.mock.lastCall[0].acceptFirstMouse).toBe(expected);
  } finally {
    win.emit('closed');
    Object.defineProperty(process, 'platform', originalPlatform);
  }
});
