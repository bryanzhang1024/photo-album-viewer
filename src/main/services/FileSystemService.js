const path = require('path');
const fs = require('fs');
const { promisify } = require('util');

const readdir = promisify(fs.readdir);
const stat = promisify(fs.stat);

const SUPPORTED_FORMATS = ['.jpg', '.jpeg', '.png', '.gif', '.bmp', '.webp', '.jfif', '.tif', '.tiff', '.heic', '.heif', '.avif'];

function compareImageNameNaturalAsc(left, right) {
  const leftName = left?.name || path.basename(left?.path || '');
  const rightName = right?.name || path.basename(right?.path || '');
  return leftName.localeCompare(rightName, undefined, { numeric: true, sensitivity: 'base' });
}

const DEFAULT_ALBUM_PAGE_SIZE = 200;
const albumImageMetadataCache = new Map();

function clearAlbumImageMetadataCache(albumPath) {
  if (albumPath) {
    albumImageMetadataCache.delete(albumPath);
    return;
  }
  albumImageMetadataCache.clear();
}

async function buildAlbumImageMetadata(albumPath) {
  if (albumImageMetadataCache.has(albumPath)) {
    return albumImageMetadataCache.get(albumPath);
  }

  const entries = await readdir(albumPath);
  const images = [];

  for (const entry of entries) {
    const fullPath = path.join(albumPath, entry);
    try {
      const entryStats = await stat(fullPath);

      if (entryStats.isFile() && SUPPORTED_FORMATS.includes(path.extname(entry).toLowerCase())) {
        images.push({
          path: fullPath,
          name: entry,
          size: entryStats.size,
          lastModified: entryStats.mtime
        });
      }
    } catch (err) {
      console.error(`无法访问 ${fullPath}:`, err);
    }
  }

  albumImageMetadataCache.set(albumPath, images);
  return images;
}

function filterAlbumImagesBySearch(images, searchQuery) {
  const normalizedQuery = typeof searchQuery === 'string' ? searchQuery.trim().toLowerCase() : '';
  if (!normalizedQuery) {
    return images;
  }

  return images.filter((image) => (image.name || '').toLowerCase().includes(normalizedQuery));
}

function sortAlbumImages(images, sortBy = 'name', sortDirection = 'asc') {
  const sorted = [...images];
  const directionMultiplier = sortDirection === 'desc' ? -1 : 1;

  sorted.sort((left, right) => {
    let comparison = 0;

    if (sortBy === 'size') {
      comparison = (left.size || 0) - (right.size || 0);
    } else if (sortBy === 'lastModified') {
      comparison = new Date(left.lastModified).getTime() - new Date(right.lastModified).getTime();
    } else {
      comparison = compareImageNameNaturalAsc(left, right);
    }

    return comparison * directionMultiplier;
  });

  return sorted;
}

function normalizeAlbumPageOptions(options = {}) {
  const offset = Math.max(0, Number(options.offset) || 0);
  const limit = Math.max(1, Math.min(1000, Number(options.limit) || DEFAULT_ALBUM_PAGE_SIZE));
  const sortBy = options.sortBy === 'size' || options.sortBy === 'lastModified' ? options.sortBy : 'name';
  const sortDirection = options.sortDirection === 'desc' ? 'desc' : 'asc';
  const searchQuery = typeof options.searchQuery === 'string' ? options.searchQuery : '';
  const locatePath = typeof options.locatePath === 'string' ? options.locatePath : null;
  const forceRefresh = options.forceRefresh === true;

  return {
    offset,
    limit,
    sortBy,
    sortDirection,
    searchQuery,
    locatePath,
    forceRefresh
  };
}

async function getAlbumImagesPage(albumPath, options = {}, suppliedMetadata = null) {
  try {
    const {
      offset,
      limit,
      sortBy,
      sortDirection,
      searchQuery,
      locatePath,
      forceRefresh
    } = normalizeAlbumPageOptions(options);

    if (forceRefresh) {
      clearAlbumImageMetadataCache(albumPath);
    }

    const metadata = suppliedMetadata || await buildAlbumImageMetadata(albumPath);
    const filtered = filterAlbumImagesBySearch(metadata, searchQuery);
    const sorted = sortAlbumImages(filtered, sortBy, sortDirection);
    const totalCount = sorted.length;

    let pageOffset = offset;
    if (locatePath) {
      const globalIndex = sorted.findIndex((image) => image.path === locatePath);
      if (globalIndex === -1) {
        return {
          success: true,
          albumPath,
          images: [],
          totalCount,
          offset: 0,
          limit,
          hasMore: false,
          globalIndex: -1,
          sortBy,
          sortDirection,
          searchQuery
        };
      }

      pageOffset = Math.floor(globalIndex / limit) * limit;
      const pageImages = sorted.slice(pageOffset, pageOffset + limit);

      return {
        success: true,
        albumPath,
        images: pageImages,
        totalCount,
        offset: pageOffset,
        limit,
        hasMore: pageOffset + pageImages.length < totalCount,
        globalIndex,
        sortBy,
        sortDirection,
        searchQuery
      };
    }

    const pageImages = sorted.slice(pageOffset, pageOffset + limit);

    return {
      success: true,
      albumPath,
      images: pageImages,
      totalCount,
      offset: pageOffset,
      limit,
      hasMore: pageOffset + pageImages.length < totalCount,
      globalIndex: null,
      sortBy,
      sortDirection,
      searchQuery
    };
  } catch (error) {
    console.error('Error getting album images page:', error);
    return {
      success: false,
      albumPath,
      images: [],
      totalCount: 0,
      offset: 0,
      limit: DEFAULT_ALBUM_PAGE_SIZE,
      hasMore: false,
      globalIndex: null,
      error: error.message
    };
  }
}

async function getAlbumImages(albumPath) {
  try {
    return await buildAlbumImageMetadata(albumPath);
  } catch (error) {
    console.error('Error getting album images:', error);
    return [];
  }
}

const FILE_KIND_TABLE = [
  ['video', ['.mp4', '.mkv', '.mov', '.avi', '.webm', '.wmv', '.flv', '.m4v', '.mpg', '.mpeg']],
  ['archive', ['.zip', '.rar', '.7z', '.tar', '.gz', '.bz2', '.xz']],
  ['document', ['.pdf', '.txt', '.md', '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx', '.csv']],
  ['audio', ['.mp3', '.flac', '.wav', '.m4a', '.aac', '.ogg']],
  ['installer', ['.apk', '.dmg', '.pkg', '.exe']],
  ['image', ['.psd', '.pxd', '.raw', '.tif', '.tiff', '.svg']]
];

function classifyOtherFile(extension) {
  for (const [kind, extensions] of FILE_KIND_TABLE) {
    if (extensions.includes(extension)) return kind;
  }
  return 'other';
}

/**
 * 列出当前目录里的非图片文件（不递归）。网格不显示它们，列表用。
 * 返回 [{ name, ext, size, mtimeMs, kind }]，kind 为 video/archive/document/audio/installer/image/other。
 */
async function listDirectoryFiles(directoryPath) {
  const entries = await readdir(directoryPath, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    if (!entry.isFile() || entry.name.startsWith('.')) continue;
    const extension = path.extname(entry.name).toLowerCase();
    if (SUPPORTED_FORMATS.includes(extension)) continue;
    try {
      const info = await stat(path.join(directoryPath, entry.name));
      if (!info.isFile()) continue;
      files.push({
        name: entry.name,
        ext: extension,
        size: info.size,
        mtimeMs: info.mtimeMs,
        kind: classifyOtherFile(extension)
      });
    } catch (_error) {
      // 读不到的条目跳过，不影响其余文件
    }
  }
  files.sort((left, right) => left.name.localeCompare(right.name, 'zh-Hans-CN', { numeric: true }));
  return files;
}

module.exports = {
    getAlbumImages,
    getAlbumImagesPage,
    listDirectoryFiles,
    clearAlbumImageMetadataCache,
    DEFAULT_ALBUM_PAGE_SIZE,
    SUPPORTED_FORMATS
};
