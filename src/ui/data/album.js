import { resolvePortableRelativePath } from '../../common/path-codec';

/** 相簿图片的绝对路径。 */
export function albumImageAbsolutePath(rootPath, relativePath) {
  return resolvePortableRelativePath(rootPath, relativePath);
}

/** 整图 URL（local-image-protocol）。 */
export function localImageUrl(absolutePath) {
  const api = window.electronAPI;
  if (!api?.getLocalImageUrl || !absolutePath) return '';
  return api.getLocalImageUrl(absolutePath);
}
