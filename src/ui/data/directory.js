import { invoke, CHANNELS } from './ipc';
import { getPortableRelativePath, resolvePortableRelativePath } from '../../common/path-codec';

const COVER_CACHE_TTL_MS = 60_000;
const folderCoverCache = new Map();
const coverRootPrefix = (rootPath) => `${rootPath || ''}\u0000`;

/** 读取一层目录快照（v1 契约）。返回 snapshot，字段见 directory-contract-v1。 */
export async function getDirectoryLevel(source, relativePath = '', options = null) {
  const payload = {
    contractVersion: 1,
    runtimeSource: { sourceId: source.sourceId, rootPath: source.rootPath },
    ref: { sourceId: source.sourceId, relativePath }
  };
  const forceRefresh = Boolean(options?.forceRefresh);
  const response = forceRefresh
    ? await invoke(CHANNELS.GET_DIRECTORY_LEVEL_V1, payload, { forceRefresh: true })
    : await invoke(CHANNELS.GET_DIRECTORY_LEVEL_V1, payload);
  if (!response?.ok) {
    const error = new Error(response?.error?.message || '目录扫描失败');
    error.code = response?.error?.code;
    throw error;
  }
  const snapshot = response.data;
  if (!snapshot || !Array.isArray(snapshot.directMedia) || !Array.isArray(snapshot.children)) {
    throw new Error('目录扫描返回无效数据');
  }
  if (forceRefresh) {
    const prefix = coverRootPrefix(source.rootPath);
    for (const key of folderCoverCache.keys()) {
      if (key.startsWith(prefix)) folderCoverCache.delete(key);
    }
  }
  return snapshot;
}

export function toChildFolderItems(snapshot) {
  return snapshot.children.map((child) => ({
    kind: 'folder',
    key: `folder:${child.ref.relativePath}`,
    name: child.name,
    relativePath: child.ref.relativePath,
    status: child.status,
    imageCount: child.facts?.directMediaCount,
    childCount: child.facts?.childDirectoryCount,
    mtimeMs: Number.isFinite(child.mtimeMs) ? child.mtimeMs : undefined,
    coverSamples: child.approximate?.coverSamples || [],
    coverRevision: snapshot.revision
  }));
}

/** 把快照摊平成卡片列表：子文件夹 + 当前层图片。 */
export function toFolderItems(snapshot) {
  const images = snapshot.directMedia.map((media) => ({
    kind: 'image',
    key: `image:${media.relativePath}`,
    name: media.name,
    relativePath: media.relativePath,
    size: media.size,
    mtimeMs: media.mtimeMs,
    ...(media.ino !== undefined ? { ino: media.ino } : {}),
    ...(media.dev !== undefined ? { dev: media.dev } : {})
  }));
  return [...toChildFolderItems(snapshot), ...images];
}

/** 监听可见窗格的目录；ref 传 null 只释放该次订阅。 */
export async function watchDirectory({ paneId, generation }, ref) {
  const response = await invoke(CHANNELS.WATCH_DIRECTORY_V1, {
    contractVersion: 1,
    paneId,
    generation,
    ref: ref ? { sourceId: ref.sourceId, relativePath: ref.relativePath || '' } : null
  });
  return Boolean(response?.ok);
}

export function invalidateMovedFolderCovers(paths) {
  for (const key of folderCoverCache.keys()) {
    const [root, relative] = key.split('\u0000');
    const folder = resolvePortableRelativePath(root, relative);
    if (paths.some(candidate => getPortableRelativePath(folder, candidate) !== null)) folderCoverCache.delete(key);
  }
}

/** 按根目录和相对路径短期缓存封面；失败也暂存为空，避免反复请求。 */
export async function loadFolderCover(source, relativePath, mtimeMs) {
  const rootPath = source?.rootPath || '';
  const key = `${coverRootPrefix(rootPath)}${relativePath}`;
  const cached = folderCoverCache.get(key);
  if (cached && cached.mtimeMs === mtimeMs) {
    if (cached.expiresAt > Date.now()) return cached.samples;
    if (cached.pending) return cached.pending;
  }

  const entry = { mtimeMs };
  entry.pending = invoke(CHANNELS.GET_FOLDER_COVER_V1, {
    rootPath, relativePath, ...(Number.isFinite(mtimeMs) ? { mtimeMs } : {})
  })
    .catch(() => null)
    .then((response) => {
      entry.samples = Array.isArray(response?.samples) ? response.samples : [];
      entry.expiresAt = Date.now() + COVER_CACHE_TTL_MS;
      entry.pending = null;
      return entry.samples;
    });

  folderCoverCache.set(key, entry);
  return entry.pending;
}
