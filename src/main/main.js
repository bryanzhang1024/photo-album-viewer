const { resolveBrowserImage } = require('./services/ImagePreviewService');
const { app, ipcMain, dialog, shell, session, Menu, BrowserWindow } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { createWindow, getMainWindow, windows } = require('./services/WindowService');
const FileSystemService = require('./services/FileSystemService');
const DirectorySnapshotService = require('./services/DirectorySnapshotService');
const ThumbnailService = require('./services/ThumbnailService');
const FavoritesService = require('./services/FavoritesService');
const { createThumbnailLeases } = require('./services/ThumbnailLeases');
const { readFavoriteCosSetId, sameFileSnapshot } = require('./services/FavoriteIdentity');
const { findUniqueLongestSourceRoot, getPortableRelativePath, resolvePortableRelativePath } = require('../common/path-codec');
const { getFavoriteCosSetId } = require('../common/favorite-locator');
const { createSourceRootService } = require('./services/SourceRootService');
const { createFolderCoverService } = require('./services/FolderCoverService');
const { createPathApprovalService, isFilesystemRootPath } = require('./services/PathApprovalService');
const { RecentComicsService } = require('./services/RecentComicsService');
const { buildAppMenu, updateAppMenu } = require('./services/AppMenu');
const { createDirectoryWatchService, createDirectoryWatchHandler } = require('./services/DirectoryWatchService');
const { CosLibraryService } = require('./services/CosLibraryService');
const { CosExclusionService } = require('./services/CosExclusionService');
const { CosCharacterPreferencesService } = require('./services/CosCharacterPreferencesService');
const { CosPersonPreferencesService } = require('./services/CosPersonPreferencesService');
const { registerCosLibraryIpcHandlers } = require('./services/CosLibraryIpc');
const { registerClipboardIpc, readClipboardFilePaths } = require('./services/ClipboardIpc');
const { createImageMoveService, isCosMoveDirectory } = require('./services/ImageMoveService');
const {
  createFolderLaunchTarget: resolveFolderLaunchTarget
} = require('./services/ComputerRootNavigationService');
const CHANNELS = require(path.join(__dirname, '..', 'common', 'ipc-channels.js'));
const {
  createDirectoryErrorEnvelopeV1,
  createDirectorySuccessEnvelopeV1,
  validateDirectoryEnvelopeV1,
  validateDirectoryLevelRequestV1
} = require('../common/contracts/directory-contract-v1');
const {
  createNavigationErrorEnvelopeV1,
  createNavigationSuccessEnvelopeV1,
  validateLoadSourceRootsRequestV1,
  validateNavigationTargetV1,
  validateSaveSourceRootRequestV1,
  validateSourceRootsEnvelopeV1
} = require('../common/contracts/navigation-contract-v1');

const folderCoverService = createFolderCoverService();
const thumbnailLeases = createThumbnailLeases((paths) => ThumbnailService.cancelPending(paths));
let sourceRevision = 0;
let sourceMutationTail = Promise.resolve();

function mutateSources(operation) {
  const result = sourceMutationTail.then(operation);
  sourceMutationTail = result.catch(() => {});
  return result;
}

async function publishSources(sources) {
  const current = sources ?? await sourceRootService.listSourceRoots();
  const snapshot = { contractVersion: 1, revision: ++sourceRevision, sources: current };
  for (const window of windows) {
    if (!window.isDestroyed() && !window.webContents.isDestroyed()) {
      window.webContents.send(CHANNELS.SOURCE_ROOTS_UPDATED_V1, snapshot);
    }
  }
}

function getDialogWindow(event) {
  const senderWindow = event?.sender && BrowserWindow.fromWebContents?.(event.sender);
  return senderWindow || BrowserWindow.getFocusedWindow?.() || getMainWindow();
}

const sourceRootService = createSourceRootService({
  registryPath: path.join(app.getPath('userData'), 'library-sources-v3.json')
});
const recentComicsService = new RecentComicsService({
  userData: app.getPath('userData'),
  sourceRoots: { resolveNavigationTarget: target => sourceRootService.resolveNavigationTarget(target) },
  onUpdate: snapshot => windows.forEach(window => {
    if (!window.isDestroyed() && !window.webContents.isDestroyed()) window.webContents.send(CHANNELS.RECENT_COMICS_UPDATED, snapshot);
  })
});

ipcMain.handle(CHANNELS.RECENT_COMICS_GET, async (_event, request = {}) => {
  if (!request || typeof request !== 'object' || Array.isArray(request)) throw new Error('请求格式不正确');
  if (request.mode !== undefined && !['recent', 'unread', 'all'].includes(request.mode)) throw new Error('筛选模式不正确');
  for (const key of ['offset', 'limit']) if (request[key] !== undefined && (!Number.isSafeInteger(request[key]) || request[key] < 0)) throw new Error(`${key} 不正确`);
  for (const key of ['bookId', 'contentVersion']) if (request[key] !== undefined && (typeof request[key] !== 'string' || !request[key])) throw new Error(`${key} 不正确`);
  return recentComicsService.query(request);
});
ipcMain.handle(CHANNELS.RECENT_COMICS_SAVE_RANGE, async (_event, request) => request?.ranges
  ? recentComicsService.saveRanges(request.ranges) : recentComicsService.saveRange(request));
ipcMain.handle(CHANNELS.RECENT_COMICS_REMOVE_RANGE, async (_event, request) => recentComicsService.removeRange(request?.rangeId));
ipcMain.handle(CHANNELS.RECENT_COMICS_REFRESH, async () => { await recentComicsService.refresh(); return recentComicsService.query({}); });
ipcMain.handle(CHANNELS.RECENT_COMICS_MARK_VIEWED, async (_event, request) => recentComicsService.markViewed(request));

// 性能设置默认值 - 基于 CPU 核心数优化
const performanceSettings = {
  concurrentTasks: Math.max(2, Math.min(6, os.cpus().length - 1)), // 动态设置并发数：2-6之间，基于CPU核心数
  preloadDistance: 5,
  cacheTimeout: 60, // 分钟
  cacheEnabled: true,
  thumbnailResolution: 600 // 缩略图分辨率基准，长边上限为其 1.5 倍
};

const defaultThumbnailWorkers = typeof ThumbnailService.getDefaultMaxWorkers === 'function'
  ? ThumbnailService.getDefaultMaxWorkers()
  : Math.max(2, Math.min(10, os.cpus().length));
ThumbnailService.setMaxWorkers(defaultThumbnailWorkers);

// Cos 索引预热延迟。
//
// cos-library-catalog-v1.json 实测 105MB，readFile 后还要在主线程做 JSON.parse
// （实测 ~140ms 同步阻塞、堆 +235MB）。原先挂在 did-finish-load 上，正好和用户
// 第一次点击抢占主进程，于是首屏刚出来就卡一下。延后到首屏安静下来再预热，
// 用户在几秒内点进 Cos 图库时索引通常已就绪。
const COS_PREWARM_DELAY_MS = Number(process.env.COS_PREWARM_DELAY_MS || 5000);
let cosPrewarmTimer = null;

function scheduleCosPrewarm() {
  if (cosPrewarmTimer) {
    clearTimeout(cosPrewarmTimer);
  }

  cosPrewarmTimer = setTimeout(() => {
    cosPrewarmTimer = null;
    const startedAt = Date.now();
    cosLibraryService
      .initialize()
      .then(() => {
        console.log(`[Cos] 缓存预热完成，耗时 ${Date.now() - startedAt}ms（首屏后延迟 ${COS_PREWARM_DELAY_MS}ms 启动）`);
      })
      .catch(error => console.warn('[Cos] 缓存预热失败:', error?.message));
  }, COS_PREWARM_DELAY_MS);

  if (typeof cosPrewarmTimer.unref === 'function') {
    cosPrewarmTimer.unref();
  }
}

const cosMetadataDir = process.env.PAV_COS_METADATA_DIR || '/Volumes/1TB/99-管理/任务/cos-library-data';
const cosLibraryService = new CosLibraryService({
  exclusionService: new CosExclusionService({ metadataDir: cosMetadataDir }),
  // Canonical, explicit write permission; browsing approval never grants whole-set deletion.
  approvedTrashRoots: [process.env.PAV_COS_TRASH_ROOT || '/Volumes/1TB-2/Collection/300-Cos套图库'],
  intakePath: path.join(cosMetadataDir, '首次入库.json'),
  autoIntakePath: path.join(app.getPath('userData'), 'cos-auto-intake-v1.json'),
  characterPreferences: new CosCharacterPreferencesService({
    configPath: path.join(app.getPath('userData'), 'cos-character-preferences-v1.json')
  }),
  personPreferences: new CosPersonPreferencesService({
    configPath: path.join(app.getPath('userData'), 'cos-person-preferences-v1.json'),
    metadataDir: cosMetadataDir
  }),
  configPath: path.join(app.getPath('userData'), 'cos-library-roots-v1.json'),
  cachePath: path.join(app.getPath('userData'), 'cos-library-catalog-v1.json'),
  registerApprovedRoot,
  unregisterApprovedRoot
});
let startupCosRoots = [];
FavoritesService.registerIpcHandlers({
  sourceRootService,
  listAdditionalRoots: () => (cosLibraryService.initialized ? cosLibraryService.roots : startupCosRoots)
    .map((root) => ({ rootPath: root.path })),
  listCosAlbums: (setId) => (cosLibraryService.getSet(setId)?.favoriteTargets || []).map((target) => target.path),
  approveRepairLocation: (selectedPath) => path.resolve(selectedPath) !== '/Volumes'
    && registerApprovedRoot(selectedPath),
  async openFavoriteFolder(item, inspect) {
    const explicitSetId = getFavoriteCosSetId(item) || getFavoriteCosSetId(item.identity);
    if (explicitSetId) {
      await cosLibraryService.initialize();
      return await cosLibraryService.resolveSetAlbumPath(explicitSetId)
        ? { kind: 'cos-set', setId: explicitSetId } : null;
    }

    const cosRoots = cosLibraryService.initialized ? cosLibraryService.roots : startupCosRoots;
    const underCosRoot = (candidate) => cosRoots.some(root => getPortableRelativePath(root.path, candidate) !== null);
    if (underCosRoot(item.path) && !cosLibraryService.initialized) await cosLibraryService.initialize();

    const status = await inspect();
    const absolutePath = status.path;
    if (underCosRoot(absolutePath) && status.reason !== 'identity-conflict' && status.reason !== 'location-conflict') {
      if (!cosLibraryService.initialized) await cosLibraryService.initialize();
      // Use on-disk metadata if the catalog is cold or has not indexed this directory yet.
      const available = status.status === 'available';
      if (available && !await isPathWithinApprovedRoots(absolutePath)) return null;
      const setId = available ? await readFavoriteCosSetId(absolutePath)
        : cosLibraryService.findSetIdByAlbumPath(absolutePath);
      if (setId) {
        return await cosLibraryService.resolveSetAlbumPath(setId) ? { kind: 'cos-set', setId } : null;
      }
    }
    if (status.status !== 'available') return null;

    const match = findUniqueLongestSourceRoot(await sourceRootService.listSourceRoots(), absolutePath);
    if (match.status === 'resolved') {
      const approved = await isPathWithinApprovedRoots(absolutePath);
      return approved ? { kind: 'folder', source: match.source, relativePath: match.relativePath } : null;
    }
    const target = await createFolderLaunchTarget(absolutePath);
    if (!target) return null;
    const source = await sourceRootService.getSourceRoot(target.sourceId);
    return { kind: 'folder', source, relativePath: target.relativePath };
  }
});
registerCosLibraryIpcHandlers({
  ipcMain,
  service: cosLibraryService,
  favorites: FavoritesService,
  dialog,
  shell,
  thumbnailService: ThumbnailService,
  getDialogWindow,
  assertAllowedPath: assertApprovedPath,
  withThumbnailLease: thumbnailLeases.run,
  thumbnailResolution: () => performanceSettings.thumbnailResolution,
  broadcast: (channel, payload) => {
    for (const window of windows) {
      if (!window.isDestroyed() && !window.webContents.isDestroyed()) window.webContents.send(channel, payload);
    }
  }
});

const thumbnailProtocolStats = {
  requestCount: 0,
  hitCount: 0,
  missCount: 0
};

const THUMBNAIL_PROTOCOL_PREFIX = 'thumbnail-protocol://';
const LOCAL_IMAGE_PROTOCOL_PREFIX = 'local-image-protocol://';
const LOCAL_IMAGE_EXTENSIONS = new Set(FileSystemService.SUPPORTED_FORMATS);
const APPROVED_ROOTS_FILE = path.join(app.getPath('userData'), 'approved-roots-v3.json');
// 仅当测试进程显式设置该变量时才注入；生产环境不会有这个变量
function normalizeAbsolutePath(inputPath) {
  if (!inputPath || typeof inputPath !== 'string') {
    return null;
  }
  if (!path.isAbsolute(inputPath)) {
    return null;
  }
  return path.resolve(path.normalize(inputPath));
}

const testApprovedRoots = process.env.PAV_TEST_APPROVED_ROOTS
  ? process.env.PAV_TEST_APPROVED_ROOTS.split(path.delimiter).filter(Boolean)
  : [];
const directoryWatchService = createDirectoryWatchService();
const pathApproval = createPathApprovalService({
  rootsFilePath: APPROVED_ROOTS_FILE,
  extraRoots: testApprovedRoots
});

/** 登记一个允许访问的目录（用户主动选择目录、加载已有来源时调用）。 */
function registerApprovedRoot(candidatePath, options) {
  return pathApproval.register(candidatePath, options);
}

/** 移除一个允许访问的目录（按归属撤销）。 */
function unregisterApprovedRoot(candidatePath, options) {
  return pathApproval.unregister(candidatePath, options);
}

async function loadApprovedRoots() {
  await pathApproval.load();
}

/**
 * 读取/写入前的授权判断：目标必须落在已登记的根目录内（按 realpath 解析后比较）。
 * bootstrapWhenEmpty 只允许用户主动选择目录的入口使用。
 */
async function assertApprovedPath(targetPath, options) {
  return pathApproval.assert(targetPath, options);
}

async function isPathWithinApprovedRoots(targetPath) {
  return pathApproval.isWithin(targetPath);
}

// 单实例锁定 - 允许多窗口
const gotTheLock = app.requestSingleInstanceLock();

async function createFolderLaunchTarget(folderPath) {
  try {
    return await mutateSources(async () => {
      const target = await resolveFolderLaunchTarget(folderPath, { sourceRootService, registerApprovedRoot });
      if (target) await publishSources();
      return target;
    });
  } catch (error) {
    console.warn('[SourceRoot] 创建来源失败:', error?.message || error);
    return null;
  }
}

if (!gotTheLock) {
  // 如果没有获得锁，说明已经有实例在运行
  // 在这种情况下，我们让第二个实例退出，但主实例会处理新窗口创建
  app.quit();
} else {
  // 主实例获得锁，监听第二个实例启动
  app.on('second-instance', async (event, commandLine, workingDirectory) => {
    console.log('检测到第二个实例启动，命令行:', commandLine);
    
    // 解析命令行参数中的文件夹路径
    let albumPath = null;
    for (const arg of commandLine) {
      if (arg.startsWith('--folder=')) {
        albumPath = decodeURIComponent(arg.substring(9));
        break;
      } else if (arg === '--folder' && commandLine.indexOf(arg) + 1 < commandLine.length) {
        albumPath = commandLine[commandLine.indexOf(arg) + 1];
        break;
      }
    }
    
    console.log('解析到的文件夹路径:', albumPath);
    const launchTarget = albumPath
      ? await createFolderLaunchTarget(albumPath)
      : null;

    if (albumPath && !launchTarget) {
      dialog.showErrorBox?.('打开来源失败', '无法建立照片来源，请检查目录是否可访问。');
      return;
    }

    // 创建新窗口
    const newWindow = createWindow(launchTarget);
    
    // 激活新窗口
    if (newWindow.isMinimized()) newWindow.restore();
    newWindow.focus();
    
    // 确保窗口在最前 - 跨平台处理
    if (process.platform === 'darwin') {
      app.dock.show();
      app.dock.bounce('informational');
    } else if (process.platform === 'win32') {
      newWindow.setAlwaysOnTop(true);
      setTimeout(() => {
        newWindow.setAlwaysOnTop(false);
      }, 1000);
    } else if (process.platform === 'linux') {
      newWindow.maximize();
      newWindow.restore();
    }
  });
}

// 处理命令行参数
const handleCommandLine = () => {
  const commandLine = process.argv;
  console.log('命令行参数:', commandLine);
  
  let albumPath = null;
  
  // 查找 --folder 参数
  for (let i = 0; i < commandLine.length; i++) {
    const arg = commandLine[i];
    if (arg === '--folder') {
      // 下一个参数是路径
      if (i + 1 < commandLine.length) {
        albumPath = commandLine[i + 1];
        break;
      }
    } else if (arg.startsWith('--folder=')) {
      albumPath = decodeURIComponent(arg.substring(9));
      break;
    }
  }
  
  console.log('解析到的文件夹路径:', albumPath);
  return albumPath;
};

let appMenu;
const windowMenuSnapshots = new WeakMap();

function refreshAppMenu(win = BrowserWindow.getFocusedWindow()) {
  if (!appMenu) return;
  const snapshot = win ? windowMenuSnapshots.get(win) : null;
  updateAppMenu(appMenu, snapshot || {}, {
    hasWindow: Boolean(win),
    fullscreen: win?.isFullScreen() ?? false
  });
}

function toggleFullscreen(win) {
  if (win && !win.isDestroyed()) win.setFullScreen(!win.isFullScreen());
}

ipcMain.handle(CHANNELS.GET_WINDOW_FULLSCREEN, (event) => (
  BrowserWindow.fromWebContents(event.sender)?.isFullScreen() ?? false
));
ipcMain.handle(CHANNELS.TOGGLE_WINDOW_FULLSCREEN, (event) => {
  toggleFullscreen(BrowserWindow.fromWebContents(event.sender));
});
ipcMain.handle(CHANNELS.CONFIRM_DIALOG, async (event, request) => {
  const senderWindow = BrowserWindow.fromWebContents(event.sender);
  if (!senderWindow || senderWindow.isDestroyed() || typeof request?.message !== 'string') return false;
  const { response } = await dialog.showMessageBox(senderWindow, {
    type: 'warning',
    message: request.message,
    detail: typeof request.detail === 'string' ? request.detail : '',
    buttons: ['取消', typeof request.confirmLabel === 'string' ? request.confirmLabel : '确认'],
    defaultId: 0,
    cancelId: 0,
    noLink: true
  });
  return response === 1;
});
ipcMain.handle(CHANNELS.UPDATE_APP_MENU, (event, snapshot) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win || !snapshot || typeof snapshot !== 'object') return;
  windowMenuSnapshots.set(win, snapshot);
  if (win === BrowserWindow.getFocusedWindow()) refreshAppMenu(win);
  if (win === settingsWindow && pendingSettingsShortcuts) sendSettingsShortcuts(win);
});

app.whenReady().then(async () => {
  appMenu = buildAppMenu({
    send: (command) => {
      if (command === 'open-settings' || command === 'open-shortcuts') {
        void openSettingsWindow(command === 'open-shortcuts' ? 'shortcuts' : undefined);
        return;
      }
      const focused = BrowserWindow.getFocusedWindow();
      if (!focused || focused.isDestroyed()) return;
      if (command === 'paste') {
        const snapshot = windowMenuSnapshots.get(focused);
        if (!snapshot || snapshot.editable === true || snapshot.kind === 'settings') {
          focused.webContents.paste();
          return;
        }
      }
      focused.webContents.send(CHANNELS.MENU_COMMAND, { command });
    },
    toggleFullscreen: () => toggleFullscreen(BrowserWindow.getFocusedWindow())
  });
  Menu.setApplicationMenu(appMenu);
  refreshAppMenu();
  app.on('browser-window-focus', (_event, win) => refreshAppMenu(win));
  app.on('browser-window-blur', () => refreshAppMenu());
  app.on('browser-window-created', (_event, win) => {
    const publishFullscreen = () => {
      win.webContents.send(CHANNELS.WINDOW_FULLSCREEN_CHANGED, win.isFullScreen());
      if (win === BrowserWindow.getFocusedWindow()) refreshAppMenu(win);
    };
    win.on('enter-full-screen', publishFullscreen);
    win.on('leave-full-screen', publishFullscreen);
    win.once('closed', () => refreshAppMenu());
  });

  // 说明：以前启动时自动创建「电脑」来源（根目录 /），这等于默认授权整盘。
  // 现在改为只在用户主动打开（--folder）或自己添加来源时才建立，
  // 已有来源的机器不受影响。
  await loadApprovedRoots();
  // 把来源注册表里的根补登记到访问白名单，老用户升级后不用重新选目录
  try {
    const existingSources = await sourceRootService.listSourceRoots();
    const activeOwners = new Set();
    const unsafeSources = [];
    for (const source of (Array.isArray(existingSources) ? existingSources : [])) {
      if (!source?.rootPath) continue;
      if (isFilesystemRootPath(source.rootPath)) {
        // 整盘根目录等于默认授权一切，不再作为合法来源
        unsafeSources.push(source);
        continue;
      }
      const owner = `source:${source.sourceId}`;
      if (await registerApprovedRoot(source.rootPath, { owner, directoryOnly: true, restore: true, persist: false })) {
        activeOwners.add(owner);
      }
    }
    for (const source of unsafeSources) {
      try {
        await sourceRootService.removeSourceRoot(source.sourceId);
        console.warn('[Security] 已移除整盘根来源:', source.rootPath);
      } catch (error) {
        console.warn('[Security] 移除整盘根来源失败:', error?.message || error);
      }
    }
    await pathApproval.reconcileOwners('source:', activeOwners);
  } catch (error) {
    console.warn('[Security] 补登记来源目录失败:', error?.message || error);
  }
  // Cos 图库根目录同样要进白名单（它可能不在任何照片来源之下）
  try {
    startupCosRoots = await cosLibraryService.readRootConfig();
    const activeOwners = new Set();
    for (const root of startupCosRoots) {
      const owner = `cos:${root.id}`;
      if (await registerApprovedRoot(root.path, { owner, directoryOnly: true, restore: true, persist: false })) {
        activeOwners.add(owner);
      }
    }
    await pathApproval.reconcileOwners('cos:', activeOwners);
  } catch (error) {
    if (error?.code !== 'ENOENT') {
      console.warn('[Security] 补登记 Cos 图库目录失败:', error?.message || error);
    }
  }
  if (await ThumbnailService.ensureCacheDir()) {
    ThumbnailService.thumbnailService.scheduleIdleCleanup();
  }

  // 注册一个安全的自定义文件协议来提供缩略图
  session.defaultSession.protocol.registerFileProtocol('thumbnail-protocol', (request, callback) => {
    thumbnailProtocolStats.requestCount++;

    const [url] = request.url.split('?');
    const encodedPath = url.startsWith(THUMBNAIL_PROTOCOL_PREFIX)
      ? url.slice(THUMBNAIL_PROTOCOL_PREFIX.length)
      : url;
    let decodedPath = '';
    try {
      decodedPath = decodeURIComponent(encodedPath);
    } catch (error) {
      thumbnailProtocolStats.missCount++;
      callback(-10); // ACCESS_DENIED
      return;
    }

    const cacheRoot = path.resolve(ThumbnailService.THUMBNAIL_CACHE_DIR);
    const resolvedPath = path.resolve(cacheRoot, decodedPath);
    const isInsideCache = resolvedPath === cacheRoot || resolvedPath.startsWith(`${cacheRoot}${path.sep}`);

    if (!isInsideCache) {
      thumbnailProtocolStats.missCount++;
      callback(-10); // ACCESS_DENIED
      return;
    }

    if (fs.existsSync(resolvedPath)) {
      thumbnailProtocolStats.hitCount++;
      callback({ path: path.normalize(resolvedPath) });
    } else {
      thumbnailProtocolStats.missCount++;
      callback(-6); // FILE_NOT_FOUND
    }
  });

  // 注册安全的本地图片协议，用于查看器加载原图（替代 file://）
  session.defaultSession.protocol.registerFileProtocol('local-image-protocol', (request, callback) => {
    const [url, query] = request.url.split('?');
    const encodedPath = url.startsWith(LOCAL_IMAGE_PROTOCOL_PREFIX)
      ? url.slice(LOCAL_IMAGE_PROTOCOL_PREFIX.length)
      : url;
    const retry = new URLSearchParams(query).get('retry') === '1';

    let decodedPath = '';
    try {
      decodedPath = decodeURIComponent(encodedPath);
    } catch (error) {
      callback(-10); // ACCESS_DENIED
      return;
    }

    if (!decodedPath || !path.isAbsolute(decodedPath)) {
      callback(-10); // ACCESS_DENIED
      return;
    }

    const normalizedPath = path.normalize(decodedPath);
    const extension = path.extname(normalizedPath).toLowerCase();
    if (!LOCAL_IMAGE_EXTENSIONS.has(extension)) {
      callback(-10); // ACCESS_DENIED
      return;
    }

    Promise.resolve(isPathWithinApprovedRoots(normalizedPath)).then((allowed) => {
      if (!allowed) {
        callback(-10); // ACCESS_DENIED
        return;
      }
      fs.promises.stat(normalizedPath)
      .then(async (stats) => {
        if (!stats.isFile()) {
          callback(-6); // FILE_NOT_FOUND
          return;
        }
        const previewPath = await resolveBrowserImage(
          normalizedPath,
          path.join(ThumbnailService.THUMBNAIL_CACHE_DIR, ThumbnailService.FULL_PREVIEW_DIRNAME),
          ThumbnailService.thumbnailService,
          { retry }
        );
        callback({ path: previewPath });
      })
      .catch(() => {
        callback(-6); // FILE_NOT_FOUND
      });
    });
  });
  
  // 处理命令行参数，使用指定的文件夹路径
  const initialPath = handleCommandLine();
  console.log('启动时的初始路径:', initialPath);
  const launchTarget = initialPath
    ? await createFolderLaunchTarget(initialPath)
    : null;
  if (initialPath && !launchTarget) {
    dialog.showErrorBox?.('打开来源失败', '无法建立照片来源，应用将打开空白主页。');
  }

  const initialWindow = createWindow(launchTarget);
  initialWindow.webContents.once('did-finish-load', scheduleCosPrewarm);
  
  // 启动收藏数据文件监听
  await FavoritesService.startFavoritesWatcher();
});

// 应用退出时清理资源
app.on('before-quit', () => {
  if (cosPrewarmTimer) {
    clearTimeout(cosPrewarmTimer);
    cosPrewarmTimer = null;
  }
  FavoritesService.stopFavoritesWatcher();
  if (typeof ThumbnailService.shutdown === 'function') {
    ThumbnailService.shutdown();
  }
});

app.on('window-all-closed', () => {
  // macOS 默认是留在 Dock 里，但用户要求「点关闭就彻底退出、不留看不见的后台进程」，
  // 所以所有平台在最后一个窗口关闭后都退出应用。
  app.quit();
});

app.on('activate', () => {
  if (getMainWindow() === null) {
    createWindow();
  }
});


// 处理选择文件夹请求
ipcMain.handle(CHANNELS.SELECT_DIRECTORY, async (event) => {
  try {
    const parent = getDialogWindow(event);
    const options = { properties: ['openDirectory'] };
    const result = await (parent ? dialog.showOpenDialog(parent, options) : dialog.showOpenDialog(options));
    
    if (!result.canceled && result.filePaths.length > 0) {
      const selectedDirectory = result.filePaths[0];
      const registered = await registerApprovedRoot(selectedDirectory, { directoryOnly: true, validateOnly: true });
      return registered ? selectedDirectory : null;
    }
    return null;
  } catch (error) {
    console.error('Error selecting directory:', error);
    return null;
  }
});

// A window may have two live browse panes, each with its own lifetime.
ipcMain.handle(CHANNELS.WATCH_DIRECTORY_V1, createDirectoryWatchHandler({
  service: directoryWatchService,
  getSource: sourceId => sourceRootService.getSourceRoot(sourceId),
  approvePath: assertApprovedPath
}));

function finalizeDirectoryEnvelopeV1(envelope) {
  const validation = validateDirectoryEnvelopeV1(envelope);
  if (validation.valid) {
    return envelope;
  }

  return createDirectoryErrorEnvelopeV1(
    'INVALID_RESPONSE',
    'Invalid directory response',
    {
      retryable: false,
      details: { issues: validation.issues }
    }
  );
}

function finalizeNavigationEnvelopeV1(envelope) {
  const validation = validateSourceRootsEnvelopeV1(envelope);
  if (validation.valid) {
    return envelope;
  }

  return createNavigationErrorEnvelopeV1(
    'INVALID_RESPONSE',
    'Invalid SourceRoot response',
    { retryable: false }
  );
}

function createNavigationRequestErrorEnvelope(validation) {
  const versionIssue = validation.issues.find(
    (issue) => issue.path === '$.contractVersion' && issue.code === 'enum'
  );
  const selectedIssue = versionIssue || validation.issues[0];
  return finalizeNavigationEnvelopeV1(createNavigationErrorEnvelopeV1(
    versionIssue ? 'UNSUPPORTED_CONTRACT_VERSION' : 'INVALID_REQUEST',
    versionIssue ? 'Unsupported contract version' : (selectedIssue?.message || 'Invalid request'),
    { retryable: false }
  ));
}

const SOURCE_ROOT_SERVICE_ERROR_RETRYABILITY = new Map([
  ['SOURCE_ROOT_REGISTRY_READ_FAILED', true],
  ['SOURCE_ROOT_REGISTRY_CORRUPT', false],
  ['SOURCE_ROOT_PERSIST_FAILED', true],
  ['INVALID_SOURCE_ROOT_REQUEST', false],
  ['SOURCE_ROOT_MISSING', false],
  ['SOURCE_ROOT_UNAVAILABLE', true],
  ['SOURCE_ROOT_NOT_DIRECTORY', false],
  ['SOURCE_ROOT_ID_UNAVAILABLE', true],
  ['SOURCE_ROOT_NOT_FOUND', false],
  ['SOURCE_ROOT_CONFLICT', false],
  ['SOURCE_ROOT_GENERATION_EXHAUSTED', false],
  ['SOURCE_ROOT_SERVICE_NOT_INITIALIZED', true]
]);

function createSourceRootServiceErrorEnvelope(error) {
  if (SOURCE_ROOT_SERVICE_ERROR_RETRYABILITY.has(error?.code)
      && typeof error?.message === 'string' && error.message.length > 0) {
    return finalizeNavigationEnvelopeV1(createNavigationErrorEnvelopeV1(
      error.code,
      error.message,
      { retryable: SOURCE_ROOT_SERVICE_ERROR_RETRYABILITY.get(error.code) }
    ));
  }

  return finalizeNavigationEnvelopeV1(createNavigationErrorEnvelopeV1(
    'INTERNAL_ERROR',
    'SourceRoot operation failed',
    { retryable: false }
  ));
}

ipcMain.handle(CHANNELS.LOAD_SOURCE_ROOTS_V1, async (event, request) => {
  const validation = validateLoadSourceRootsRequestV1(request);
  if (!validation.valid) {
    return createNavigationRequestErrorEnvelope(validation);
  }

  try {
    const sources = await sourceRootService.listSourceRoots();
    return finalizeNavigationEnvelopeV1(createNavigationSuccessEnvelopeV1({ sources }));
  } catch (error) {
    return createSourceRootServiceErrorEnvelope(error);
  }
});

ipcMain.handle(CHANNELS.SAVE_SOURCE_ROOT_V1, async (event, request) => {
  const validation = validateSaveSourceRootRequestV1(request);
  if (!validation.valid) {
    return createNavigationRequestErrorEnvelope(validation);
  }

  try {
    const realRequestRoot = await fs.promises.realpath(request.rootPath).catch(() => null);
    if (isFilesystemRootPath(request.rootPath)
      || (realRequestRoot && isFilesystemRootPath(realRequestRoot))) {
      return createSourceRootServiceErrorEnvelope(Object.assign(
        new Error('不支持把整盘根目录加为照片来源，请选择具体文件夹'),
        { code: 'UNSAFE_SOURCE_ROOT' }
      ));
    }
    const result = await mutateSources(async () => {
      const saved = await sourceRootService.saveSourceRoot({
        sourceId: request.sourceId,
        rootPath: request.rootPath,
        label: request.label
      });
      await registerApprovedRoot(saved.source.rootPath, {
        owner: `source:${saved.source.sourceId}`, directoryOnly: true, restore: true
      });
      await publishSources();
      return saved;
    });
    return finalizeNavigationEnvelopeV1(createNavigationSuccessEnvelopeV1(result));
  } catch (error) {
    return createSourceRootServiceErrorEnvelope(error);
  }
});

ipcMain.handle(CHANNELS.REORDER_SOURCE_ROOTS_V1, async (event, request) => {
  if (!request || typeof request !== 'object' || request.contractVersion !== 1
    || !Array.isArray(request.sourceIds)) {
    return createNavigationRequestErrorEnvelope({
      valid: false,
      issues: [{ path: '$.sourceIds', code: 'invalid', message: 'sourceIds is required' }]
    });
  }
  try {
    const result = await mutateSources(async () => {
      const reordered = await sourceRootService.reorderSourceRoots(request.sourceIds);
      await publishSources(reordered.sources);
      return reordered;
    });
    return finalizeNavigationEnvelopeV1(createNavigationSuccessEnvelopeV1({ sources: result.sources }));
  } catch (error) {
    return createSourceRootServiceErrorEnvelope(error);
  }
});

ipcMain.handle(CHANNELS.REMOVE_SOURCE_ROOT_V1, async (event, request) => {
  const sourceId = request && typeof request.sourceId === 'string' ? request.sourceId : null;
  if (sourceId === null) {
    return createNavigationRequestErrorEnvelope({
      valid: false,
      issues: [{ path: '$.sourceId', code: 'type', message: 'sourceId must be a string' }]
    });
  }

  try {
    const result = await mutateSources(async () => {
      const removed = await sourceRootService.removeSourceRoot(sourceId);
      await unregisterApprovedRoot(removed.source.rootPath, { owner: `source:${removed.source.sourceId}` });
      await publishSources();
      return removed;
    });
    // 复用 save 的成功数据契约：{ source, created }。删除没有创建，created 固定 false。
    return finalizeNavigationEnvelopeV1(createNavigationSuccessEnvelopeV1({
      source: result.source,
      created: false
    }));
  } catch (error) {
    return createSourceRootServiceErrorEnvelope(error);
  }
});

ipcMain.handle(CHANNELS.GET_DIRECTORY_LEVEL_V1, async (event, request, options = null) => {
  const validation = validateDirectoryLevelRequestV1(request);
  if (!validation.valid) {
    const versionIssue = validation.issues.find(
      (issue) => issue.path === '$.contractVersion' && issue.code === 'enum'
    );
    const sourceIssue = validation.issues.find(
      (issue) => issue.path === '$.ref.sourceId' && issue.code === 'invariant'
    );
    const selectedIssue = versionIssue || sourceIssue || validation.issues[0];
    const code = versionIssue
      ? 'UNSUPPORTED_CONTRACT_VERSION'
      : (sourceIssue ? 'SOURCE_ID_MISMATCH' : 'INVALID_REQUEST');
    return finalizeDirectoryEnvelopeV1(
      createDirectoryErrorEnvelopeV1(code, selectedIssue?.message || 'Invalid request', {
        retryable: false,
        details: { issues: validation.issues }
      })
    );
  }

  try {
    const source = await sourceRootService.getSourceRoot(request.ref.sourceId);
    if (!source) {
      return finalizeDirectoryEnvelopeV1(
        createDirectoryErrorEnvelopeV1('SOURCE_NOT_FOUND', 'Source root not found', {
          retryable: false
        })
      );
    }
    const authoritativeRequest = {
      contractVersion: request.contractVersion,
      runtimeSource: { sourceId: request.ref.sourceId, rootPath: source.rootPath },
      ref: request.ref
    };
    const locator = DirectorySnapshotService.resolveDirectoryLocatorV1(authoritativeRequest);
    const isAllowed = await assertApprovedPath(locator.absolutePath);
    if (!isAllowed) {
      return finalizeDirectoryEnvelopeV1(
        createDirectoryErrorEnvelopeV1('PATH_NOT_APPROVED', 'Path not approved', {
          retryable: false
        })
      );
    }
    const concurrencyLimit = Math.max(
      1,
      Math.min(8, Number(performanceSettings.concurrentTasks) || 5)
    );
    const forceRefresh = Boolean(options && options.forceRefresh === true);
    if (forceRefresh) {
      folderCoverService.clearCache();
    }
    const snapshot = await DirectorySnapshotService.scanDirectorySnapshot(locator, {
      concurrencyLimit,
      useCache: !forceRefresh
    });
    return finalizeDirectoryEnvelopeV1(createDirectorySuccessEnvelopeV1(snapshot));
  } catch (error) {
    const sourceCode = error?.code;
    if (sourceCode === 'INVALID_RESPONSE') {
      return finalizeDirectoryEnvelopeV1(
        createDirectoryErrorEnvelopeV1(
          'INVALID_RESPONSE',
          'Invalid directory response',
          { retryable: false }
        )
      );
    }
    if (sourceCode === 'ENOENT' || sourceCode === 'ENOTDIR') {
      return finalizeDirectoryEnvelopeV1(
        createDirectoryErrorEnvelopeV1(sourceCode, error.message, { retryable: false })
      );
    }
    if (sourceCode === 'EACCES' || sourceCode === 'EPERM') {
      return finalizeDirectoryEnvelopeV1(
        createDirectoryErrorEnvelopeV1('EACCES', error.message, { retryable: false })
      );
    }
    if (sourceCode === 'EIO' || sourceCode === 'ESTALE' || sourceCode === 'ETIMEDOUT') {
      return finalizeDirectoryEnvelopeV1(
        createDirectoryErrorEnvelopeV1('IO_ERROR', error.message, { retryable: true })
      );
    }
    if (sourceCode === 'PATH_OUTSIDE_SOURCE' || sourceCode === 'INVALID_REQUEST') {
      return finalizeDirectoryEnvelopeV1(
        createDirectoryErrorEnvelopeV1(sourceCode, error.message, { retryable: false })
      );
    }
    return finalizeDirectoryEnvelopeV1(
      createDirectoryErrorEnvelopeV1('INTERNAL_ERROR', 'Directory scan failed', {
        retryable: false
      })
    );
  }
});

ipcMain.handle(CHANNELS.RESOLVE_DROPPED_FOLDERS, async (event, droppedPaths) => {
  const folders = [];
  const rejected = [];
  const candidates = Array.isArray(droppedPaths) ? droppedPaths : [];

  for (const candidatePath of candidates) {
    const normalizedPath = normalizeAbsolutePath(candidatePath);
    if (!normalizedPath) {
      rejected.push(candidatePath);
      continue;
    }

    try {
      const stats = await fs.promises.stat(normalizedPath);
      if (!stats.isDirectory()) {
        rejected.push(normalizedPath);
        continue;
      }

      const registered = await registerApprovedRoot(normalizedPath, { directoryOnly: true, validateOnly: true });
      if (registered) {
        folders.push(normalizedPath);
      } else {
        rejected.push(normalizedPath);
      }
    } catch (error) {
      rejected.push(normalizedPath);
    }
  }

  return { folders, rejected };
});

// 获取单个图片的缩略图
ipcMain.handle(CHANNELS.GET_THUMBNAIL, (event, imagePath, priority = 0, mtimeMs, options) =>
  thumbnailLeases.run(event.sender, imagePath, async (isCurrent) => {
    if (!await assertApprovedPath(imagePath) || !isCurrent()) return null;
    const defaultMaxEdge = Math.round(performanceSettings.thumbnailResolution * 1.5);
    const requested = Number(options?.maxEdge);
    const maxEdge = Number.isInteger(requested) && requested > 0
      ? Math.max(128, Math.min(defaultMaxEdge, requested)) : defaultMaxEdge;
    const normalizedOptions = options && typeof options === 'object'
      ? { ...options, ...(Number.isInteger(requested) && requested > 0 ? { maxEdge } : {}) } : undefined;
    return normalizedOptions === undefined
      ? ThumbnailService.generateThumbnail(imagePath, maxEdge, maxEdge, priority, mtimeMs)
      : ThumbnailService.generateThumbnail(imagePath, maxEdge, maxEdge, priority, mtimeMs, normalizedOptions);
  })
);

// 取消尚未开始的缩略图请求（用户已经划走的图块）
//
// 这是纯减法操作：只从队列里摘掉还没开始的任务，不读取任何文件。
// 因此这里不做 assertApprovedPath 逐路径审批 —— 那会给滚动热路径引入
// 与路径数成正比的串行 IO，且取消行为本身不会扩大任何访问权限。
ipcMain.handle(CHANNELS.CANCEL_THUMBNAILS, async (event, imagePaths) => {
    if (!Array.isArray(imagePaths) || imagePaths.length === 0) {
      return { requested: 0, cancelled: 0, inFlight: 0 };
    }

    const normalizedPaths = [];
    for (const imagePath of imagePaths) {
      const normalized = normalizeAbsolutePath(imagePath);
      if (normalized) {
        normalizedPaths.push(normalized);
      }
    }

    return thumbnailLeases.cancel(event.sender, normalizedPaths);
});



ipcMain.handle(CHANNELS.GET_FOLDER_COVER_V1, async (event, request) => {
  const rootPath = request && typeof request.rootPath === 'string' ? request.rootPath : '';
  const relativePath = request && typeof request.relativePath === 'string' ? request.relativePath : '';
  if (!rootPath) {
    return { success: false, error: '缺少来源根目录', samples: [] };
  }
  try {
    const normalizedRoot = normalizeAbsolutePath(rootPath);
    if (!normalizedRoot) {
      return { success: false, error: '来源根目录不可用', samples: [] };
    }
    // 根目录 / 不当作照片来源：否则任何路径都算「在其之下」
    if (normalizedRoot === path.parse(normalizedRoot).root) {
      return { success: false, error: '根目录不能作为封面来源', samples: [] };
    }

    // 只接受「注册过的照片来源根」，而不是任意位于白名单内的目录：
    // 否则调用方可以拿 /tmp 之类被上层根覆盖的路径来枚举。
    const sources = await sourceRootService.listSourceRoots();
    const realRoot = await fs.promises.realpath(normalizedRoot).catch(() => normalizedRoot);
    const isRegisteredSource = sources.some((source) => {
      const sourceRoot = normalizeAbsolutePath(source?.rootPath);
      return sourceRoot === null ? false : sourceRoot === normalizedRoot || source.rootPath === realRoot;
    });
    if (!isRegisteredSource) {
      return { success: false, error: '不是已注册的照片来源', samples: [] };
    }

    const absolute = resolvePortableRelativePath(normalizedRoot, relativePath);
    const isAllowed = await assertApprovedPath(absolute);
    if (!isAllowed) {
      return { success: false, error: '路径不在已授权目录范围内', samples: [] };
    }
    const mtimeMs = Number.isFinite(request.mtimeMs) ? request.mtimeMs : undefined;
    const result = await folderCoverService.findCover(normalizedRoot, relativePath, mtimeMs);
    return { success: true, samples: result.samples, truncated: result.truncated };
  } catch (error) {
    return { success: false, error: error?.message || '读取封面失败', samples: [] };
  }
});

ipcMain.handle(CHANNELS.LIST_DIRECTORY_FILES_V1, async (event, directoryPath) => {
  const isAllowed = await assertApprovedPath(directoryPath);
  if (!isAllowed) {
    return { success: false, files: [], error: '访问路径不在已授权照片目录范围内' };
  }
  try {
    const files = await FileSystemService.listDirectoryFiles(directoryPath);
    return { success: true, files };
  } catch (error) {
    return { success: false, files: [], error: error?.message || '读取目录文件失败' };
  }
});

// 用系统默认程序打开文件（视频、压缩包等）；只允许已授权根内的路径
ipcMain.handle(CHANNELS.OPEN_PATH_EXTERNAL, async (event, filePath) => {
  const isAllowed = await assertApprovedPath(filePath);
  if (!isAllowed) {
    return { success: false, error: '访问路径不在已授权照片目录范围内' };
  }
  try {
    const errorMessage = await shell.openPath(filePath);
    return errorMessage ? { success: false, error: errorMessage } : { success: true };
  } catch (error) {
    return { success: false, error: error?.message || '打开文件失败' };
  }
});

function broadcastThumbnailCacheInvalidated(reason) {
  for (const window of windows) {
    if (!window.isDestroyed() && !window.webContents.isDestroyed()) {
      window.webContents.send(CHANNELS.THUMBNAIL_CACHE_INVALIDATED, { reason, at: Date.now() });
    }
  }
}

ipcMain.handle(CHANNELS.GET_CACHE_STATS, async () => {
  try {
    const diskStats = await ThumbnailService.thumbnailService.getCacheStats();
    const runtimeStats = ThumbnailService.thumbnailService.getRuntimeStats();
    const protocolHitRate = thumbnailProtocolStats.requestCount > 0
      ? Number(((thumbnailProtocolStats.hitCount / thumbnailProtocolStats.requestCount) * 100).toFixed(2))
      : 0;

    return {
      success: true,
      timestamp: Date.now(),
      performanceSettings,
      protocol: {
        ...thumbnailProtocolStats,
        hitRate: protocolHitRate
      },
      thumbnailService: {
        // Disk read failures do not invalidate the runtime counters.
        disk: diskStats,
        runtime: runtimeStats
      }
    };
  } catch (error) {
    console.error('获取缓存统计失败:', error);
    return { success: false, error: error.message };
  }
});

 

// 清空缩略图缓存（含 full-preview 派生预览文件）
ipcMain.handle(CHANNELS.CLEAR_THUMBNAIL_CACHE, async () => {
  try {
    const result = await ThumbnailService.thumbnailService.clearCache();
    const success = result.failedCount === 0;
    if (success || result.partial) broadcastThumbnailCacheInvalidated('cleared');
    return { ...result, success };
  } catch (error) {
    console.error('清空缩略图缓存失败:', error);
    return { success: false, deletedCount: 0, failedCount: 1, partial: false, error: error.message };
  }
});

// 在文件管理器中显示图片
ipcMain.handle(CHANNELS.SHOW_IN_FOLDER, async (event, filePath) => {
  try {
    const isAllowed = await assertApprovedPath(filePath);
    if (!isAllowed) {
      return { success: false, error: '访问路径不在已授权照片目录范围内' };
    }
    shell.showItemInFolder(filePath);
    return { success: true };
  } catch (error) {
    console.error('在文件管理器中显示文件失败:', error);
    return { success: false, error: error.message };
  }
});

ipcMain.handle(CHANNELS.GET_IMAGE_METADATA, async (event, filePath, options) => {
  try {
    const target = normalizeAbsolutePath(filePath);
    if (!target || !LOCAL_IMAGE_EXTENSIONS.has(path.extname(target).toLowerCase())
      || !(await assertApprovedPath(target))) return { success: false };
    if (options?.versionOnly === true) {
      const stats = await fs.promises.stat(target);
      return stats.isFile() ? { mtimeMs: stats.mtimeMs, size: stats.size } : null;
    }
    const { readImageMetadata } = require('./services/ImageMetadataService');
    return { success: true, metadata: await readImageMetadata(target) };
  } catch {
    // Not all formats Electron renders have a metadata decoder in sharp.
    return { success: false };
  }
});

// 将图片移到系统废纸篓
function trashImageConflict() {
  return {
    success: false,
    skipped: true,
    conflict: 'file-changed',
    error: '图片已变化，未移到废纸篓；请刷新后重试'
  };
}

ipcMain.handle(CHANNELS.TRASH_IMAGE, async (_event, target) => {
  try {
    const expected = target && typeof target === 'object' ? target : null;
    const normalizedPath = normalizeAbsolutePath(expected ? expected.path : target);
    if (!normalizedPath) {
      return { success: false, error: '无效的图片路径' };
    }
    const { size, mtimeMs } = expected || {};
    if (expected && ((size === undefined && mtimeMs === undefined)
      || (size !== undefined && (!Number.isFinite(size) || size < 0))
      || (mtimeMs !== undefined && !Number.isFinite(mtimeMs)))) {
      return { success: false, error: '无效的图片版本，请刷新后重试' };
    }

    const isAllowed = await assertApprovedPath(normalizedPath);
    if (!isAllowed) {
      return { success: false, error: '访问路径不在已授权照片目录范围内' };
    }

    const stats = await fs.promises.stat(normalizedPath).catch(() => {
      throw new Error('图片文件不存在');
    });

    if (!stats.isFile()) {
      return expected ? trashImageConflict() : { success: false, error: '目标不是图片文件' };
    }
    if ((size !== undefined && size !== stats.size) || (mtimeMs !== undefined && mtimeMs !== stats.mtimeMs)) {
      return trashImageConflict();
    }

    const extension = path.extname(normalizedPath).toLowerCase();
    if (!LOCAL_IMAGE_EXTENSIONS.has(extension)) {
      return { success: false, error: '不支持删除此文件类型' };
    }

    const capturedFavorites = await FavoritesService.captureTrashedImageFavorites(normalizedPath, stats).catch((error) => {
      console.error('读取待删除图片的收藏身份失败:', error);
      return [];
    });
    const latestStats = await fs.promises.stat(normalizedPath).catch(() => null);
    if (!latestStats?.isFile() || !sameFileSnapshot(stats, latestStats)) {
      return trashImageConflict();
    }
    await shell.trashItem(normalizedPath);
    await FavoritesService.removeTrashedImages(capturedFavorites).catch((error) => {
      // The photo is already in the trash; don't report the move itself as failed.
      console.error('清理已删除图片的收藏失败:', error);
    });
    FileSystemService.clearAlbumImageMetadataCache(path.dirname(normalizedPath));
    cosLibraryService.invalidateMediaPath(normalizedPath);
    return { success: true, filePath: normalizedPath };
  } catch (error) {
    console.error('移动图片到废纸篓失败:', error);
    return { success: false, error: error.message };
  }
});

registerClipboardIpc({
  ipcMain,
  assertApprovedPath,
  normalizeAbsolutePath,
  localImageExtensions: LOCAL_IMAGE_EXTENSIONS
});

ipcMain.handle(CHANNELS.PASTE_TEXT, (event) => {
  if (!event.sender.isDestroyed()) event.sender.paste();
  return true;
});

const imageMoves = createImageMoveService({
  getSourceRoot: id => sourceRootService.getSourceRoot(id),
  async findDirectoryRef(dirReal, dirAbsolute) {
    const sources = await sourceRootService.listSourceRoots();
    for (const candidate of [dirAbsolute, dirReal]) {
      if (!candidate) continue;
      const match = findUniqueLongestSourceRoot(sources, candidate);
      if (match.status === 'resolved') {
        return { sourceId: match.source.sourceId, relativePath: match.relativePath };
      }
    }
    return null;
  },
  isApproved: assertApprovedPath,
  isImage: name => LOCAL_IMAGE_EXTENSIONS.has(path.extname(name).toLowerCase()),
  async isManaged(real, absolute) {
    const roots = cosLibraryService.initialized ? cosLibraryService.roots : startupCosRoots;
    // If the registry is still cold, consult the index only for directories
    // inside a Cos root. Marker checks also cover newly registered albums.
    if (!cosLibraryService.initialized) {
      for (const root of roots) {
        const canonical = await fs.promises.realpath(root.path).catch(() => null);
        if (getPortableRelativePath(root.path, absolute) !== null
          || (canonical && getPortableRelativePath(canonical, real) !== null)) {
          await cosLibraryService.initialize();
          break;
        }
      }
    }
    if (await isCosMoveDirectory(real, {
      findIndexedSet: dir => cosLibraryService.findSetIdByAlbumPath(dir)
    })) return true;
    if (real !== absolute && await isCosMoveDirectory(absolute, {
      findIndexedSet: dir => cosLibraryService.findSetIdByAlbumPath(dir)
    })) return true;
    // The set index stores configured paths, not necessarily canonical volume paths.
    for (const root of cosLibraryService.initialized ? cosLibraryService.roots : []) {
      const canonical = await fs.promises.realpath(root.path).catch(() => null);
      const relative = canonical && getPortableRelativePath(canonical, real);
      if (relative !== null && await isCosMoveDirectory(path.resolve(root.path, relative), {
        findIndexedSet: dir => cosLibraryService.findSetIdByAlbumPath(dir)
      })) return true;
    }
    return false;
  },
  captureFavorites: (file, stats) => FavoritesService.captureTrashedImageFavorites(file, stats, { includeAliases: true }),
  rebindFavorites: FavoritesService.rebindMovedImages,
  invalidate(from, to) {
    const paths = new Set([from?.absolute, from?.real, to?.absolute, to?.real].filter(Boolean));
    for (const directory of paths) {
      DirectorySnapshotService.invalidateDirectory(directory);
      folderCoverService.invalidateDirectory(directory);
      FileSystemService.clearAlbumImageMetadataCache(directory);
    }
  }
});

ipcMain.handle(CHANNELS.MOVE_IMAGES, async (event, request) => {
  const sender = event.sender;
  const { action, directory, images, ticket, plan, operation } = request || {};
  if (action === 'begin') return imageMoves.begin(sender, directory, images);
  if (action === 'preview') return imageMoves.preview(sender, ticket, directory);
  if (action === 'retry-favorites') return imageMoves.retryFavorites(sender, operation);
  if (!['commit', 'undo', 'paste', 'move-paste'].includes(action)) return { error: '无效的移动请求' };
  const window = BrowserWindow.fromWebContents(sender);
  if (!window || window.isDestroyed()) return { error: '窗口已关闭，未移动图片' };
  const options = {
    async confirmCross(from, to) {
      if (window.isDestroyed()) return false;
      const { response } = await dialog.showMessageBox(window, {
        type: 'warning', message: '跨磁盘移动原图？',
        detail: `来源：${from.absolute}\n目标：${to.absolute}\n副本校验成功后才会移除原图。`,
        buttons: ['取消', '移动'], defaultId: 0, cancelId: 0, noLink: true
      });
      return response === 1;
    },
    async chooseConflict(names, to, { mode } = {}) {
      if (window.isDestroyed()) return 'cancel';
      const cancelLabel = mode === 'copy' ? '取消粘贴' : '取消移动';
      const { response } = await dialog.showMessageBox(window, {
        type: 'warning', message: `${names.length} 张图片与目标同名`,
        detail: `${to.absolute}\n不会覆盖已有文件。`,
        buttons: ['跳过同名', '保留两份（自动改名）', cancelLabel],
        defaultId: 0, cancelId: 2, noLink: true
      });
      return ['skip', 'keep', 'cancel'][response];
    }
  };
  let result;
  if (action === 'undo') {
    result = await imageMoves.undo(sender, operation, options);
  } else if (action === 'paste' || action === 'move-paste') {
    const inputPaths = readClipboardFilePaths({ normalizeAbsolutePath });
    result = await imageMoves.transferPaths(sender, directory, inputPaths, {
      ...options,
      mode: action === 'move-paste' ? 'move' : 'copy'
    });
  } else {
    result = await imageMoves.commit(sender, ticket, plan, options);
  }
  if (result.moved?.length) {
    const { mode, from, froms, to, tos, moved } = result;
    for (const target of windows) {
      if (!target.isDestroyed() && !target.webContents.isDestroyed()) {
        target.webContents.send(CHANNELS.IMAGES_MOVED, { mode, from, froms, to, tos, moved });
      }
    }
  }
  return result;
});

// Native file drag exposes original files to the receiving app.
ipcMain.on(CHANNELS.DRAG_IMAGES, async (event, inputPaths) => {
  try {
    if (process.platform !== 'darwin' || !Array.isArray(inputPaths) || !inputPaths.length) return;
    const files = [...new Set(inputPaths.map(normalizeAbsolutePath))];
    for (const file of files) {
      if (!file || !LOCAL_IMAGE_EXTENSIONS.has(path.extname(file).toLowerCase())
        || !(await assertApprovedPath(file)) || !(await fs.promises.stat(file)).isFile()) return;
    }
    const icon = await app.getFileIcon(files[0], { size: 'normal' });
    if (!event.sender.isDestroyed() && !icon.isEmpty()) event.sender.startDrag({ files, icon });
  } catch (error) {
    console.warn('无法开始原图拖放:', error.message);
  }
});

function invalidWindowLaunchTarget() {
  return new TypeError('Invalid window launch target');
}

function parseWindowLaunchTarget(payload) {
  if (payload == null) return null;

  if (typeof payload !== 'object' || Array.isArray(payload)) {
    throw invalidWindowLaunchTarget();
  }

  let prototype;
  let keys;
  try {
    prototype = Object.getPrototypeOf(payload);
    keys = Reflect.ownKeys(payload);
  } catch (_error) {
    throw invalidWindowLaunchTarget();
  }
  if ((prototype !== Object.prototype && prototype !== null)
      || keys.length !== 2
      || !keys.includes('contractVersion')
      || !keys.includes('target')) {
    throw invalidWindowLaunchTarget();
  }
  for (const key of keys) {
    const descriptor = Object.getOwnPropertyDescriptor(payload, key);
    if (!descriptor || !descriptor.enumerable || !Object.prototype.hasOwnProperty.call(descriptor, 'value')) {
      throw invalidWindowLaunchTarget();
    }
  }
  if (payload.contractVersion !== 1 || !validateNavigationTargetV1(payload.target).valid) {
    throw invalidWindowLaunchTarget();
  }
  return payload.target;
}

async function resolveWindowLaunchTarget(payload) {
  const launchTarget = parseWindowLaunchTarget(payload);
  if (!launchTarget) return null;

  const resolved = await sourceRootService.resolveNavigationTarget(launchTarget);
  const isAllowed = await assertApprovedPath(resolved.absolutePath);
  if (!isAllowed) {
    throw new Error('访问路径不在已授权照片目录范围内');
  }
  return launchTarget;
}

let settingsWindow = null;
let pendingSettingsShortcuts = false;

function sendSettingsShortcuts(win) {
  pendingSettingsShortcuts = false;
  win.webContents.send(CHANNELS.MENU_COMMAND, { command: 'show-shortcuts' });
}

async function openSettingsWindow(tab) {
  try {
    if (settingsWindow && !settingsWindow.isDestroyed()) {
      if (settingsWindow.isMinimized()) settingsWindow.restore();
      settingsWindow.focus();
      if (tab === 'shortcuts') {
        if (windowMenuSnapshots.has(settingsWindow)) sendSettingsShortcuts(settingsWindow);
        else pendingSettingsShortcuts = true;
      }
      return { success: true, windowId: settingsWindow.id };
    }

    settingsWindow = createWindow(null, {
      width: 760,
      height: 560,
      minWidth: 720,
      minHeight: 480,
      hashUrl: tab === 'shortcuts' ? '#/settings?tab=shortcuts' : '#/settings'
    });
    settingsWindow.once('closed', () => {
      settingsWindow = null;
      pendingSettingsShortcuts = false;
    });
    return { success: true, windowId: settingsWindow.id };
  } catch (error) {
    console.error('打开设置窗口失败:', error);
    return { success: false, error: error.message };
  }
}

ipcMain.handle(CHANNELS.OPEN_SETTINGS_WINDOW, (_event, tab) => openSettingsWindow(tab));

ipcMain.handle(CHANNELS.CREATE_NEW_INSTANCE, async (_event, payload) => {
  try {
    const launchTarget = await resolveWindowLaunchTarget(payload);
    const newWindow = launchTarget
      ? createWindow(launchTarget)
      : createWindow(null, { hashUrl: '#/?session=ephemeral' });

    // A targeted launch takes focus immediately. A blank window waits for ready-to-show.
    if (launchTarget) {
      newWindow.show();
      newWindow.focus();
      if (process.platform === 'darwin') {
        app.dock.show();
        app.dock.bounce('informational');
      }
    }

    return { success: true, message: '已创建新窗口', windowId: newWindow.id };
  } catch (error) {
    console.error('创建新窗口失败:', error);
    return { success: false, error: error.message };
  }
});
