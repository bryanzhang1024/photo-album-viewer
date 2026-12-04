/** @jest-environment node */

const fs = require('fs');
const path = require('path');
const os = require('os');

const CHANNELS = require('../../src/common/ipc-channels');
const {
  validateSourceRootsEnvelopeV1
} = require('../../src/common/contracts/navigation-contract-v1');
const { setupMainProcess } = require('../helpers/mainProcessHarness');
const {
  createLoadSourceRootsRequestV1,
  createNavigationTargetV1,
  createSaveSourceRootRequestV1,
  createSourceRootV1
} = require('../helpers/sourceRootFixtures');

function expectValidNavigationEnvelope(result) {
  expect(validateSourceRootsEnvelopeV1(result)).toMatchObject({
    valid: true,
    issues: []
  });
}

function mockMissingApprovedRootsFile() {
  jest.spyOn(fs, 'readFile').mockImplementation((filePath, encoding, callback) => {
    callback(Object.assign(new Error('missing approved roots'), { code: 'ENOENT' }));
  });
}

function mockApprovedRootsWriteAsync() {
  jest.spyOn(fs.promises, 'mkdir').mockResolvedValue(undefined);
  jest.spyOn(fs.promises, 'rename').mockResolvedValue(undefined);
  return jest.spyOn(fs.promises, 'writeFile').mockResolvedValue(undefined);
}

function mockApprovedRootsWrite() {
  return jest.spyOn(fs, 'writeFile').mockImplementation((filePath, data, encoding, callback) => {
    callback(null);
  });
}

describe('SourceRoot V1 IPC', () => {
  beforeEach(() => {
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    jest.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    jest.restoreAllMocks();
    jest.resetModules();
  });

  test('instantiates the registry under userData and registers both versioned handlers', () => {
    const { electron, createSourceRootService } = setupMainProcess();

    expect(CHANNELS.LOAD_SOURCE_ROOTS_V1).toBe('load-source-roots-v1');
    expect(CHANNELS.SAVE_SOURCE_ROOT_V1).toBe('save-source-root-v1');
    expect(createSourceRootService).toHaveBeenCalledWith({
      registryPath: path.join('/mock/userData', 'library-sources-v3.json')
    });
    expect(electron.ipcMain._handlers.has(CHANNELS.LOAD_SOURCE_ROOTS_V1)).toBe(true);
    expect(electron.ipcMain._handlers.has(CHANNELS.SAVE_SOURCE_ROOT_V1)).toBe(true);
  });

  test('reorders SourceRoots and returns the new order', async () => {
    const sources = [createSourceRootV1()];
    const id = sources[0].sourceId;
    const reorderSourceRoots = jest.fn().mockResolvedValue({ sources });
    const { electron } = setupMainProcess({ sourceRootService: { reorderSourceRoots } });

    const result = await electron.ipcMain.invoke(CHANNELS.REORDER_SOURCE_ROOTS_V1, {
      contractVersion: 1,
      sourceIds: [id]
    });

    expect(result).toEqual({ contractVersion: 1, ok: true, data: { sources } });
    expect(reorderSourceRoots).toHaveBeenCalledWith([id]);
  });

  test('rejects a malformed reorder request without touching the registry', async () => {
    const reorderSourceRoots = jest.fn();
    const { electron } = setupMainProcess({ sourceRootService: { reorderSourceRoots } });

    const result = await electron.ipcMain.invoke(CHANNELS.REORDER_SOURCE_ROOTS_V1, {
      contractVersion: 1,
      sourceIds: 'not-an-array'
    });

    expect(result.ok).toBe(false);
    expect(reorderSourceRoots).not.toHaveBeenCalled();
  });

  test('loads SourceRoots in a strict success envelope', async () => {
    const sources = [createSourceRootV1()];
    const listSourceRoots = jest.fn().mockResolvedValue(sources);
    const { electron } = setupMainProcess({ sourceRootService: { listSourceRoots } });

    const result = await electron.ipcMain.invoke(
      CHANNELS.LOAD_SOURCE_ROOTS_V1,
      createLoadSourceRootsRequestV1()
    );

    expect(result).toEqual({ contractVersion: 1, ok: true, data: { sources } });
    expectValidNavigationEnvelope(result);
    expect(listSourceRoots).toHaveBeenCalledTimes(1);
  });

  test('saves a SourceRoot and registers its root as approved', async () => {
    const request = createSaveSourceRootRequestV1();
    const saved = { source: createSourceRootV1(), created: true };
    const saveSourceRoot = jest.fn().mockResolvedValue(saved);
    const approvedRootStat = jest.spyOn(fs.promises, 'stat');
    const { electron } = setupMainProcess({ sourceRootService: { saveSourceRoot } });

    const result = await electron.ipcMain.invoke(CHANNELS.SAVE_SOURCE_ROOT_V1, request);

    expect(result).toEqual({ contractVersion: 1, ok: true, data: saved });
    expectValidNavigationEnvelope(result);
    expect(saveSourceRoot).toHaveBeenCalledWith({
      sourceId: request.sourceId,
      rootPath: request.rootPath,
      label: request.label
    });
    expect(approvedRootStat).toHaveBeenCalledWith(request.rootPath);
  });

  test.each([
    [
      'LOAD rejects an unsupported version',
      'load',
      createLoadSourceRootsRequestV1({ contractVersion: 2 }),
      'UNSUPPORTED_CONTRACT_VERSION'
    ],
    [
      'LOAD rejects an extra field',
      'load',
      createLoadSourceRootsRequestV1({ extra: true }),
      'INVALID_REQUEST'
    ],
    [
      'SAVE rejects an unsupported version',
      'save',
      createSaveSourceRootRequestV1({ contractVersion: 2 }),
      'UNSUPPORTED_CONTRACT_VERSION'
    ],
    [
      'SAVE rejects an extra field',
      'save',
      createSaveSourceRootRequestV1({ extra: true }),
      'INVALID_REQUEST'
    ],
    [
      'SAVE rejects a malformed source id',
      'save',
      createSaveSourceRootRequestV1({ sourceId: 'src_not-a-uuid' }),
      'INVALID_REQUEST'
    ]
  ])('%s without calling the service', async (_label, operation, request, expectedCode) => {
    const listSourceRoots = jest.fn();
    const saveSourceRoot = jest.fn();
    const { electron } = setupMainProcess({
      sourceRootService: { listSourceRoots, saveSourceRoot }
    });
    const channel = operation === 'load'
      ? CHANNELS.LOAD_SOURCE_ROOTS_V1
      : CHANNELS.SAVE_SOURCE_ROOT_V1;

    const result = await electron.ipcMain.invoke(channel, request);

    expect(result).toMatchObject({
      contractVersion: 1,
      ok: false,
      error: { code: expectedCode, retryable: false }
    });
    expectValidNavigationEnvelope(result);
    expect(listSourceRoots).not.toHaveBeenCalled();
    expect(saveSourceRoot).not.toHaveBeenCalled();
  });

  test('preserves a known service code without serializing the raw error', async () => {
    const serviceError = Object.assign(
      new Error('Failed to persist the SourceRoot registry atomically'),
      { code: 'SOURCE_ROOT_PERSIST_FAILED', cause: new Error('sensitive disk path') }
    );
    const { electron } = setupMainProcess({
      sourceRootService: { saveSourceRoot: jest.fn().mockRejectedValue(serviceError) }
    });

    const result = await electron.ipcMain.invoke(
      CHANNELS.SAVE_SOURCE_ROOT_V1,
      createSaveSourceRootRequestV1()
    );

    expect(result).toEqual({
      contractVersion: 1,
      ok: false,
      error: {
        code: 'SOURCE_ROOT_PERSIST_FAILED',
        message: 'Failed to persist the SourceRoot registry atomically',
        retryable: true
      }
    });
    expectValidNavigationEnvelope(result);
    expect(result.error).not.toHaveProperty('stack');
    expect(JSON.stringify(result)).not.toContain('sensitive disk path');
  });

  test('sanitizes unknown service failures', async () => {
    const serviceError = Object.assign(new Error('sensitive native detail'), {
      code: 'UNEXPECTED_NATIVE_ERROR'
    });
    const { electron } = setupMainProcess({
      sourceRootService: { listSourceRoots: jest.fn().mockRejectedValue(serviceError) }
    });

    const result = await electron.ipcMain.invoke(
      CHANNELS.LOAD_SOURCE_ROOTS_V1,
      createLoadSourceRootsRequestV1()
    );

    expect(result).toEqual({
      contractVersion: 1,
      ok: false,
      error: {
        code: 'INTERNAL_ERROR',
        message: 'SourceRoot operation failed',
        retryable: false
      }
    });
    expectValidNavigationEnvelope(result);
    expect(JSON.stringify(result)).not.toContain('sensitive native detail');
  });

  test('replaces malformed service data with a strict INVALID_RESPONSE envelope', async () => {
    const { electron } = setupMainProcess({
      sourceRootService: { listSourceRoots: jest.fn().mockResolvedValue([{}]) }
    });

    const result = await electron.ipcMain.invoke(
      CHANNELS.LOAD_SOURCE_ROOTS_V1,
      createLoadSourceRootsRequestV1()
    );

    expect(result).toEqual({
      contractVersion: 1,
      ok: false,
      error: {
        code: 'INVALID_RESPONSE',
        message: 'Invalid SourceRoot response',
        retryable: false
      }
    });
    expectValidNavigationEnvelope(result);
  });

  test('opens a canonical target and immediately focuses the new window', async () => {
    const target = createNavigationTargetV1();
    const resolvedTarget = {
      source: createSourceRootV1(),
      target,
      absolutePath: '/Photos/2026/旅行',
      initialMediaAbsolutePath: '/Photos/2026/旅行/001.jpg'
    };
    const resolveNavigationTarget = jest.fn().mockResolvedValue(resolvedTarget);
    const approvedRootStat = jest.spyOn(fs.promises, 'stat');
    const { electron } = setupMainProcess({
      sourceRootService: { resolveNavigationTarget }
    });
    const WindowService = require('../../src/main/services/WindowService');
    const newWindow = {
      id: 701,
      show: jest.fn(),
      focus: jest.fn()
    };
    WindowService.createWindow.mockReturnValue(newWindow);

    const result = await electron.ipcMain.invoke(CHANNELS.CREATE_NEW_INSTANCE, {
      contractVersion: 1,
      target
    });

    expect(result).toMatchObject({ success: true, windowId: 701 });
    expect(resolveNavigationTarget).toHaveBeenCalledWith(target);
    expect(WindowService.createWindow).toHaveBeenCalledWith(target);
    expect(approvedRootStat).not.toHaveBeenCalled();
    expect(newWindow.show).toHaveBeenCalledTimes(1);
    expect(newWindow.focus).toHaveBeenCalledTimes(1);
    if (process.platform === 'darwin') {
      expect(electron.app.dock.show).toHaveBeenCalledTimes(1);
      expect(electron.app.dock.bounce).toHaveBeenCalledWith('informational');
    }
  });

  test('opens an empty ephemeral window without forcing focus or bouncing the Dock before it is ready', async () => {
    const resolveNavigationTarget = jest.fn();
    const { electron } = setupMainProcess({ sourceRootService: { resolveNavigationTarget } });
    const WindowService = require('../../src/main/services/WindowService');
    const newWindow = { id: 705, show: jest.fn(), focus: jest.fn() };
    WindowService.createWindow.mockReturnValue(newWindow);

    const result = await electron.ipcMain.invoke(CHANNELS.CREATE_NEW_INSTANCE);

    expect(result).toMatchObject({ success: true, windowId: 705 });
    expect(resolveNavigationTarget).not.toHaveBeenCalled();
    expect(WindowService.createWindow).toHaveBeenCalledWith(null, { hashUrl: '#/?session=ephemeral' });
    expect(newWindow.show).not.toHaveBeenCalled();
    expect(newWindow.focus).not.toHaveBeenCalled();
    expect(electron.app.dock.show).not.toHaveBeenCalled();
    expect(electron.app.dock.bounce).not.toHaveBeenCalled();
  });

  test('rejects a legacy absolute string payload', async () => {
    const legacyPath = '/Photos/Legacy Trip';
    const resolveNavigationTarget = jest.fn();
    const { electron } = setupMainProcess({
      sourceRootService: { resolveNavigationTarget }
    });
    const WindowService = require('../../src/main/services/WindowService');
    WindowService.createWindow.mockReturnValue({
      id: 702,
      show: jest.fn(),
      focus: jest.fn()
    });

    const result = await electron.ipcMain.invoke(CHANNELS.CREATE_NEW_INSTANCE, legacyPath);

    expect(result).toEqual({ success: false, error: 'Invalid window launch target' });
    expect(resolveNavigationTarget).not.toHaveBeenCalled();
    expect(WindowService.createWindow).not.toHaveBeenCalled();
  });

  test.each([
    ['wrong wrapper version', { contractVersion: 2, target: createNavigationTargetV1() }],
    ['extra wrapper field', {
      contractVersion: 1,
      target: createNavigationTargetV1(),
      extra: true
    }],
    ['invalid target', {
      contractVersion: 1,
      target: createNavigationTargetV1({ relativePath: '../escape' })
    }]
  ])('rejects a canonical window payload with %s', async (_label, payload) => {
    const resolveNavigationTarget = jest.fn();
    const { electron } = setupMainProcess({
      sourceRootService: { resolveNavigationTarget }
    });
    const WindowService = require('../../src/main/services/WindowService');
    WindowService.createWindow.mockReturnValue({ id: 703, webContents: { once: jest.fn() } });

    const result = await electron.ipcMain.invoke(CHANNELS.CREATE_NEW_INSTANCE, payload);

    expect(result).toEqual({ success: false, error: 'Invalid window launch target' });
    expect(resolveNavigationTarget).not.toHaveBeenCalled();
    expect(WindowService.createWindow).not.toHaveBeenCalled();
  });

  test('startup --folder opens at the approved folder, not the old macOS computer root', async () => {
    const originalArgv = process.argv;
    process.argv = ['electron', '.', '--folder', '/Photos/Startup'];
    mockMissingApprovedRootsFile();
    const approvedRootStat = jest.spyOn(fs.promises, 'stat').mockResolvedValue({
      isDirectory: () => true
    });
    const approvedRootsWrite = mockApprovedRootsWriteAsync();
    const legacySource = createSourceRootV1({ label: '电脑', rootPath: '/' });
    const source = createSourceRootV1({ label: 'Startup', rootPath: '/Photos/Startup' });
    const listSourceRoots = jest.fn().mockResolvedValue([legacySource]);
    const saveSourceRoot = jest.fn().mockResolvedValue({ source });

    try {
      const { startApp } = setupMainProcess({
        sourceRootService: { listSourceRoots, saveSourceRoot }
      });
      const WindowService = require('../../src/main/services/WindowService');
      WindowService.createWindow.mockReturnValue({ id: 703, webContents: { once: jest.fn() } });

      await startApp();

      expect(listSourceRoots).toHaveBeenCalled();
      expect(saveSourceRoot.mock.calls).toEqual([[{
        sourceId: null, rootPath: '/Photos/Startup', label: null
      }]]);
      expect(approvedRootStat).toHaveBeenCalledWith('/Photos/Startup');
      expect(approvedRootStat).not.toHaveBeenCalledWith('/');
      expect(approvedRootsWrite).toHaveBeenCalledWith(
        expect.stringContaining('/mock/userData/approved-roots-v3.json.'),
        expect.stringContaining('/Photos/Startup'),
        'utf8'
      );
      expect(WindowService.createWindow).toHaveBeenCalledWith({
        sourceId: source.sourceId,
        relativePath: '',
        viewMode: 'browse',
        initialMediaRelativePath: null
      });
    } finally {
      process.argv = originalArgv;
    }
  });

  test('startup --folder opens landing instead of a legacy target when registration fails', async () => {
    const originalArgv = process.argv;
    process.argv = ['electron', '.', '--folder=/Photos/Startup-Fallback'];
    mockMissingApprovedRootsFile();
    const saveSourceRoot = jest.fn().mockRejectedValue(new Error('registry unavailable'));
    const registrationError = Object.assign(new Error('registration unavailable'), {
      code: 'EACCES'
    });
    const approvedRootStat = jest.spyOn(fs.promises, 'stat').mockRejectedValue(registrationError);

    try {
      const { startApp } = setupMainProcess({
        sourceRootService: { saveSourceRoot }
      });
      const WindowService = require('../../src/main/services/WindowService');
      WindowService.createWindow.mockReturnValue({ id: 704, webContents: { once: jest.fn() } });

      await startApp();

      expect(approvedRootStat).toHaveBeenCalledWith('/Photos/Startup-Fallback');
      expect(saveSourceRoot).not.toHaveBeenCalled();
      expect(WindowService.createWindow).toHaveBeenCalledWith(null);
    } finally {
      process.argv = originalArgv;
    }
  });

  test('startup --folder rejects an unavailable path even when the computer root exists', async () => {
    const originalArgv = process.argv;
    process.argv = ['electron', '.', '--folder', '/Volumes/Offline/Photos'];
    mockMissingApprovedRootsFile();
    const source = createSourceRootV1({ label: '电脑', rootPath: '/' });
    const approvedRootStat = jest.spyOn(fs.promises, 'stat').mockRejectedValue(
      Object.assign(new Error('offline'), { code: 'ENOENT' })
    );

    try {
      const { startApp } = setupMainProcess({
        sourceRootService: {
          listSourceRoots: jest.fn().mockResolvedValue([source])
        }
      });
      const WindowService = require('../../src/main/services/WindowService');
      WindowService.createWindow.mockReturnValue({ id: 706, webContents: { once: jest.fn() } });

      await startApp();

      expect(approvedRootStat).toHaveBeenCalledWith('/Volumes/Offline/Photos');
      expect(WindowService.createWindow).toHaveBeenCalledWith(null);
    } finally {
      process.argv = originalArgv;
    }
  });

  test('folder picker does not return a directory that cannot be validated', async () => {
    const approvedRootStat = jest.spyOn(fs.promises, 'stat').mockRejectedValue(
      Object.assign(new Error('unavailable'), { code: 'EACCES' })
    );
    const { electron } = setupMainProcess();
    electron.dialog.showOpenDialog.mockResolvedValue({
      canceled: false,
      filePaths: ['/Volumes/Unavailable']
    });

    const result = await electron.ipcMain.invoke(CHANNELS.SELECT_DIRECTORY);

    expect(result).toBeNull();
    expect(approvedRootStat).toHaveBeenCalledWith('/Volumes/Unavailable');
  });

  test('second-instance --folder rejects a path that cannot be validated', async () => {
    const appHandlers = new Map();
    const saveSourceRoot = jest.fn();
    const registrationError = Object.assign(new Error('registration unavailable'), {
      code: 'EACCES'
    });
    const approvedRootStat = jest.spyOn(fs.promises, 'stat').mockRejectedValue(registrationError);
    setupMainProcess({
      sourceRootService: { saveSourceRoot },
      configureElectron(electron) {
        electron.app.on.mockImplementation((event, handler) => {
          appHandlers.set(event, handler);
        });
      }
    });
    const WindowService = require('../../src/main/services/WindowService');
    WindowService.createWindow.mockReturnValue({
      id: 704,
      isMinimized: jest.fn(() => false),
      focus: jest.fn(),
      setAlwaysOnTop: jest.fn(),
      maximize: jest.fn(),
      restore: jest.fn()
    });

    await appHandlers.get('second-instance')({}, [
      'electron',
      '.',
      '--folder',
      '/Photos/CLI'
    ], '/');

    expect(saveSourceRoot).not.toHaveBeenCalled();
    expect(WindowService.createWindow).not.toHaveBeenCalled();
    expect(approvedRootStat).toHaveBeenCalledWith('/Photos/CLI');
  });

  test('second-instance --folder does not open a legacy window when SourceRoot save fails', async () => {
    const appHandlers = new Map();
    const saveSourceRoot = jest.fn().mockRejectedValue(new Error('registry unavailable'));
    const approvedRootStat = jest.spyOn(fs.promises, 'stat').mockResolvedValue({
      isDirectory: () => true
    });
    const approvedRootsWrite = mockApprovedRootsWriteAsync();
    setupMainProcess({
      sourceRootService: { saveSourceRoot },
      configureElectron(electron) {
        electron.app.on.mockImplementation((event, handler) => {
          appHandlers.set(event, handler);
        });
      }
    });
    const WindowService = require('../../src/main/services/WindowService');
    WindowService.createWindow.mockReturnValue({
      id: 705,
      isMinimized: jest.fn(() => false),
      focus: jest.fn(),
      setAlwaysOnTop: jest.fn(),
      maximize: jest.fn(),
      restore: jest.fn()
    });

    await appHandlers.get('second-instance')({}, [
      'electron',
      '.',
      '--folder=/Photos/Fallback'
    ], '/');

    expect(saveSourceRoot).toHaveBeenCalledWith({
      sourceId: null,
      rootPath: '/Photos/Fallback',
      label: null
    });
    expect(approvedRootStat).toHaveBeenCalledWith('/Photos/Fallback');
    expect(approvedRootsWrite).not.toHaveBeenCalled();
    expect(WindowService.createWindow).not.toHaveBeenCalled();
  });
});

test('publishes versioned registry snapshots to both windows for add, reorder and remove', async () => {
  const source = createSourceRootV1();
  let sources = [];
  const { electron } = setupMainProcess({ sourceRootService: {
    listSourceRoots: async () => sources,
    saveSourceRoot: async () => {
      sources = [source];
      return { source, created: true };
    },
    reorderSourceRoots: async () => ({ sources }),
    removeSourceRoot: async () => {
      sources = [];
      return { source };
    }
  } });
  const { windows } = require('../../src/main/services/WindowService');
  const first = new electron.BrowserWindow();
  const second = new electron.BrowserWindow();
  windows.add(first);
  windows.add(second);
  const approvedRootStat = jest.spyOn(fs.promises, 'stat').mockResolvedValue({ isDirectory: () => true });
  const write = mockApprovedRootsWriteAsync();
  try {
    await electron.ipcMain.invoke(CHANNELS.SAVE_SOURCE_ROOT_V1, createSaveSourceRootRequestV1());
    await electron.ipcMain.invoke(CHANNELS.REORDER_SOURCE_ROOTS_V1, { contractVersion: 1, sourceIds: [source.sourceId] });
    await electron.ipcMain.invoke(CHANNELS.REMOVE_SOURCE_ROOT_V1, { contractVersion: 1, sourceId: source.sourceId });
    const snapshots = [
      { contractVersion: 1, revision: 1, sources: [source] },
      { contractVersion: 1, revision: 2, sources: [source] },
      { contractVersion: 1, revision: 3, sources: [] }
    ].map(payload => ['source-roots-updated-v1', payload]);
    expect(first.webContents.send.mock.calls).toEqual(snapshots);
    expect(second.webContents.send.mock.calls).toEqual(snapshots);
  } finally {
    approvedRootStat.mockRestore();
    write.mockRestore();
    jest.restoreAllMocks();
  }
});

test.each([CHANNELS.SELECT_DIRECTORY, CHANNELS.COS_SELECT_ROOT])('attaches %s to its requesting window', async (channel) => {
  const { electron } = setupMainProcess();
  const first = new electron.BrowserWindow();
  const second = new electron.BrowserWindow();
  electron.BrowserWindow.getFocusedWindow.mockReturnValue(first);
  electron.dialog.showOpenDialog.mockResolvedValue({ canceled: true });
  await electron.ipcMain._handlers.get(channel)({ sender: second.webContents });
  expect(electron.dialog.showOpenDialog).toHaveBeenCalledWith(second, expect.any(Object));
});

test('cancelling a thumbnail in one window retains other leases but not idle settings windows', async () => {
  const { electron } = setupMainProcess();
  const thumbs = require('../../src/main/services/ThumbnailService');
  const cancelPending = jest.fn(() => ({ cancelled: 1, inFlight: 0 }));
  thumbs.cancelPending = cancelPending;
  const imagePath = '/photos/cover.jpg';
  const mainWindow = new electron.BrowserWindow();
  const secondary = new electron.BrowserWindow();
  new electron.BrowserWindow(); // Settings never asks for a thumbnail.
  const first = { ...mainWindow.webContents, id: 1 };
  const second = { ...secondary.webContents, id: 2 };
  const generate = electron.ipcMain._handlers.get(CHANNELS.GET_THUMBNAIL);
  const cancel = electron.ipcMain._handlers.get(CHANNELS.CANCEL_THUMBNAILS);
  const firstRequest = generate({ sender: first }, imagePath);
  const secondRequest = generate({ sender: second }, imagePath);
  expect(await cancel({ sender: first }, [imagePath])).toEqual({ requested: 1, cancelled: 0, inFlight: 0 });
  expect(cancelPending).not.toHaveBeenCalled();
  expect(await cancel({ sender: second }, [imagePath])).toEqual({ requested: 1, cancelled: 1, inFlight: 0 });
  expect(cancelPending).toHaveBeenCalledWith([imagePath]);
  await Promise.all([firstRequest, secondRequest]);
});

test('opening a Cos favorite waits for the lazy index without requiring the old folder to be online', async () => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'pav-cold-favorite-'));
  const favorite = { id: 'album-1', cosSetId: 'set-1', path: path.join(profile, 'old'), name: '改名的套图' };
  fs.writeFileSync(path.join(profile, 'favorites.json'), JSON.stringify({ version: 1, albums: [favorite] }));
  const { electron, sourceRootService } = setupMainProcess({
    useRealFavoritesIpc: true,
    configureElectron(mock) { mock.app.getPath.mockReturnValue(profile); }
  });
  const service = require('../../src/main/services/CosLibraryService').CosLibraryService.prototype;
  let finishInitialization;
  let signalInitializationStarted;
  const initializing = new Promise(resolve => { finishInitialization = resolve; });
  const started = new Promise(resolve => { signalInitializationStarted = resolve; });
  const initialize = jest.spyOn(service, 'initialize').mockImplementation(() => {
    signalInitializationStarted();
    return initializing;
  });
  const resolvePath = jest.spyOn(service, 'resolveSetAlbumPath').mockResolvedValue(path.join(profile, 'renamed'));
  try {
    const request = electron.ipcMain.invoke(CHANNELS.OPEN_FAVORITE_FOLDER, { collection: 'albums', id: favorite.id });
    await Promise.race([started, request]);
    expect(initialize).toHaveBeenCalledTimes(1);
    expect(resolvePath).not.toHaveBeenCalled();
    finishInitialization();
    await expect(request).resolves.toEqual({ kind: 'cos-set', setId: 'set-1' });
    expect(sourceRootService.saveSourceRoot).not.toHaveBeenCalled();
  } finally {
    finishInitialization();
    fs.rmSync(profile, { recursive: true, force: true });
    jest.restoreAllMocks();
  }
});

test.each(['source', 'cos'])('removing %s from a shared configured root only releases its own grant', async (first) => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'pav-shared-root-'));
  const photoRoot = fs.mkdtempSync(path.join(profile, 'photos-'));
  const image = path.join(photoRoot, 'example.jpg');
  fs.writeFileSync(image, 'image fixture');
  const source = createSourceRootV1({ rootPath: photoRoot });
  const root = { id: 'existing-cos-id', path: photoRoot };
  fs.writeFileSync(path.join(profile, 'cos-library-roots-v1.json'), JSON.stringify({ roots: [root] }));
  fs.writeFileSync(path.join(profile, 'approved-roots-v3.json'), JSON.stringify({ roots: [photoRoot] }));
  const injectedRoots = process.env.PAV_TEST_APPROVED_ROOTS;
  delete process.env.PAV_TEST_APPROVED_ROOTS;
  const { electron, startApp } = setupMainProcess({
    configureElectron(mock) { mock.app.getPath.mockReturnValue(profile); },
    sourceRootService: {
      listSourceRoots: async () => [source],
      removeSourceRoot: async () => ({ source })
    }
  });
  if (injectedRoots !== undefined) process.env.PAV_TEST_APPROVED_ROOTS = injectedRoots;
  require('../../src/main/services/WindowService').createWindow.mockReturnValue(new electron.BrowserWindow());
  const thumbs = require('../../src/main/services/ThumbnailService');
  thumbs.generateThumbnail.mockResolvedValue('thumb');
  const remove = {
    source: () => electron.ipcMain.invoke(CHANNELS.REMOVE_SOURCE_ROOT_V1, { sourceId: source.sourceId.toUpperCase() }),
    cos: () => electron.ipcMain.invoke(CHANNELS.COS_REMOVE_ROOT, root.id)
  };
  try {
    await startApp();
    expect(await electron.ipcMain.invoke(CHANNELS.GET_THUMBNAIL, image)).toBe('thumb');
    await remove[first]();
    expect(await electron.ipcMain.invoke(CHANNELS.GET_THUMBNAIL, image)).toBe('thumb');
    await remove[first === 'source' ? 'cos' : 'source']();
    expect(await electron.ipcMain.invoke(CHANNELS.GET_THUMBNAIL, image)).toBeNull();
  } finally {
    fs.rmSync(profile, { recursive: true, force: true });
  }
});

test.each([true, false])('opens an offline album immediately after reconnect (stored Cos ID: %s)', async (hasSetId) => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'pav-reconnect-favorite-'));
  const disk = path.join(profile, 'disk');
  const album = path.join(disk, 'album');
  const setId = 'set-reconnected';
  const favorite = { id: 'reconnect', path: album, ...(hasSetId && { cosSetId: setId }) };
  fs.writeFileSync(path.join(profile, 'favorites.json'), JSON.stringify({ version: 1, albums: [favorite] }));
  fs.writeFileSync(path.join(profile, 'cos-library-roots-v1.json'), JSON.stringify({
    roots: [{ id: 'cos-disk', path: disk }]
  }));
  const { electron, startApp, sourceRootService } = setupMainProcess({
    useRealFavoritesIpc: true,
    configureElectron(mock) { mock.app.getPath.mockReturnValue(profile); }
  });
  require('../../src/main/services/WindowService').createWindow.mockReturnValue(new electron.BrowserWindow());
  const request = { collection: 'albums', id: favorite.id };
  try {
    await startApp();
    await expect(electron.ipcMain.invoke(CHANNELS.OPEN_FAVORITE_FOLDER, request)).resolves.toBeNull();
    fs.mkdirSync(album, { recursive: true });
    fs.writeFileSync(path.join(album, 'cosset.json'), JSON.stringify({ schema: 'cosset/1', id: setId }));
    fs.writeFileSync(path.join(album, 'first.jpg'), 'fixture');
    await expect(electron.ipcMain.invoke(CHANNELS.OPEN_FAVORITE_FOLDER, request))
      .resolves.toEqual({ kind: 'cos-set', setId });
    expect(sourceRootService.saveSourceRoot).not.toHaveBeenCalled();
  } finally {
    fs.rmSync(profile, { recursive: true, force: true });
  }
});

test('the local image protocol separates query data from an encoded filename', async () => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'pav-image-url-'));
  const image = path.join(profile, 'photo?#.jpg');
  fs.writeFileSync(image, 'fixture');
  const { electron, startApp } = setupMainProcess({
    configureElectron(mock) { mock.app.getPath.mockReturnValue(profile); }
  });
  require('../../src/main/services/WindowService').createWindow.mockReturnValue(new electron.BrowserWindow());
  try {
    await startApp();
    const [, handle] = electron.session.defaultSession.protocol.registerFileProtocol.mock.calls
      .find(([name]) => name === 'local-image-protocol');
    const request = { url: `local-image-protocol://${encodeURIComponent(image)}?v=123%3A456&retry=1` };
    const response = await new Promise(resolve => handle(request, resolve));
    expect(response).toEqual({ path: image });
  } finally {
    fs.rmSync(profile, { recursive: true, force: true });
  }
});
