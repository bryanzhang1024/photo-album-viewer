import { isPortableRelativePath, resolvePortableRelativePath } from '../../common/path-codec';
import { CHANNELS, invoke } from './ipc';

/** 相簿图片的绝对路径。 */
export function albumImageAbsolutePath(rootPath, relativePath) {
  return resolvePortableRelativePath(rootPath, relativePath);
}

/** 整图 URL（local-image-protocol）。 */
export function localImageUrl(absolutePath, file, retry = false) {
  const api = window.electronAPI;
  if (!api?.getLocalImageUrl || !absolutePath) return '';
  return api.getLocalImageUrl(absolutePath, mediaContentVersion(file), retry);
}

export function mediaContentVersion(file) {
  const modified = file?.mtimeMs ?? file?.lastModified;
  const mtimeMs = modified instanceof Date ? modified.getTime() : modified;
  const size = file?.size;
  if (!Number.isFinite(mtimeMs) && !Number.isFinite(size)) return '';
  return `${Number.isFinite(mtimeMs) ? mtimeMs : ''}:${Number.isFinite(size) ? size : ''}`;
}

export function loadImageVersion(absolutePath) {
  return invoke(CHANNELS.GET_IMAGE_METADATA, absolutePath, { versionOnly: true }).catch(() => null);
}

/** Snapshot cover paths are relative to the registered source, not to the album. */
export function favoriteFolderEntry(rootPath, { relativePath, name, kind, imageCount, samples = [] }) {
  const previewImages = (samples || [])
    .filter(sample => sample && isPortableRelativePath(sample))
    .slice(0, 4)
    .map(sample => ({ path: albumImageAbsolutePath(rootPath, sample), name: sample.split('/').pop() }));
  return {
    path: albumImageAbsolutePath(rootPath, relativePath), name, kind, imageCount,
    previewImages, previewImagePath: previewImages[0]?.path || ''
  };
}
