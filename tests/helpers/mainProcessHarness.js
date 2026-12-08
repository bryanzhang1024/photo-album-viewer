const { createElectronMocks } = require('./electronMock');

const createImageStub = () => ({
  isEmpty: jest.fn(() => false),
  toPNG: jest.fn(() => Buffer.from('png-data'))
});

const setupMainProcess = ({
  fileSystemService = {},
  directorySnapshotService = {},
  sourceRootService = {},
  configureElectron,
  useRealFavoritesIpc = false,
  useRealThumbnailService = false
} = {}) => {
  jest.resetModules();

  const electron = createElectronMocks();
  electron.app.requestSingleInstanceLock = jest.fn(() => true);
  let onReady;
  electron.app.whenReady = jest.fn(() => ({ then: (callback) => { onReady = callback; } }));
  electron.dialog = { showOpenDialog: jest.fn() };
  electron.shell = {
    showItemInFolder: jest.fn(),
    trashItem: jest.fn(() => Promise.resolve())
  };
  electron.session = {
    defaultSession: {
      protocol: { registerFileProtocol: jest.fn() }
    }
  };
  electron.clipboard = {
    clear: jest.fn(),
    writeBuffer: jest.fn(),
    writeBookmark: jest.fn(),
    writeText: jest.fn(),
    writeImage: jest.fn(),
    availableFormats: jest.fn(() => []),
    readImage: jest.fn(() => createImageStub())
  };
  electron.nativeImage.createFromPath.mockReturnValue(createImageStub());
  electron.nativeImage.createFromBuffer = jest.fn(() => createImageStub());
  configureElectron?.(electron);

  const resolvedFileSystemService = {
    clearAlbumImageMetadataCache: jest.fn(),
    SUPPORTED_FORMATS: jest.requireActual('../../src/main/services/FileSystemService').SUPPORTED_FORMATS,
    ...fileSystemService
  };
  const resolvedDirectorySnapshotService = {
    resolveDirectoryLocatorV1: jest.fn(),
    scanDirectorySnapshot: jest.fn(),
    ...directorySnapshotService
  };
  const resolvedSourceRootService = {
    initialize: jest.fn(() => Promise.resolve()),
    listSourceRoots: jest.fn(() => Promise.resolve([])),
    getSourceRoot: jest.fn((sourceId) => Promise.resolve({
      schemaVersion: 1,
      sourceId,
      label: 'photos',
      rootPath: '/photos',
      sourceGeneration: 1
    })),
    resolveNavigationTarget: jest.fn((target) => Promise.resolve({
      source: {
        schemaVersion: 1,
        sourceId: target.sourceId,
        label: 'photos',
        rootPath: '/photos',
        sourceGeneration: 1
      },
      target,
      absolutePath: '/photos',
      initialMediaAbsolutePath: null
    })),
    saveSourceRoot: jest.fn(() => Promise.resolve({
      source: {
        schemaVersion: 1,
        sourceId: 'src_11111111-1111-4111-8111-111111111111',
        label: 'photos',
        rootPath: '/photos',
        sourceGeneration: 1
      },
      created: true
    })),
    ...sourceRootService
  };
  const createSourceRootService = jest.fn(() => resolvedSourceRootService);

  jest.doMock('electron', () => electron);
  jest.doMock('electron-is-dev', () => false);
  jest.doMock('../../src/main/services/WindowService', () => ({
    createWindow: jest.fn(),
    getMainWindow: jest.fn(() => null),
    windows: new Set()
  }));
  jest.doMock('../../src/main/services/ThumbnailService', () => {
    if (useRealThumbnailService) return jest.requireActual('../../src/main/services/ThumbnailService');
    return {
      THUMBNAIL_CACHE_DIR: '/tmp/photo-album-viewer-thumbnails',
      FULL_PREVIEW_DIRNAME: 'full-preview',
      setMaxWorkers: jest.fn(),
      ensureCacheDir: jest.fn(() => Promise.resolve(true)),
      generateThumbnail: jest.fn(),
      thumbnailService: {
        getCacheStats: jest.fn(() => Promise.resolve({})),
        getRuntimeStats: jest.fn(() => ({})),
        scheduleIdleCleanup: jest.fn()
      }
    };
  });
  jest.doMock('../../src/main/services/FavoritesService', () => ({
    registerIpcHandlers: useRealFavoritesIpc
      ? jest.requireActual('../../src/main/services/FavoritesService').registerIpcHandlers
      : jest.fn(),
    startFavoritesWatcher: jest.fn(() => Promise.resolve()),
    stopFavoritesWatcher: jest.fn(),
    captureTrashedImageFavorites: jest.fn(() => Promise.resolve([])),
    removeTrashedImages: jest.fn(() => Promise.resolve())
  }));
  jest.doMock('../../src/main/services/FileSystemService', () => resolvedFileSystemService);
  jest.doMock(
    '../../src/main/services/DirectorySnapshotService',
    () => resolvedDirectorySnapshotService
  );
  jest.doMock('../../src/main/services/SourceRootService', () => ({
    createSourceRootService
  }));
  jest.doMock('../../src/main/services/NavigationStateCutover', () => ({
    resetLegacyNavigationFiles: jest.fn(() => Promise.resolve({ removed: [], failed: [] }))
  }));

  const metadataDir = process.env.PAV_COS_METADATA_DIR;
  process.env.PAV_COS_METADATA_DIR = require('path').join(electron.app.getPath('userData'), 'test-cos-metadata');
  try {
    require('../../src/main/main');
  } finally {
    if (metadataDir === undefined) delete process.env.PAV_COS_METADATA_DIR;
    else process.env.PAV_COS_METADATA_DIR = metadataDir;
  }
  return {
    electron,
    startApp: () => onReady(),
    fileSystemService: resolvedFileSystemService,
    directorySnapshotService: resolvedDirectorySnapshotService,
    sourceRootService: resolvedSourceRootService,
    createSourceRootService
  };
};

module.exports = {
  createImageStub,
  setupMainProcess
};
