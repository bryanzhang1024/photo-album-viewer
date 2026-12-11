const fs = require('fs');
const path = require('path');
const { fileURLToPath } = require('url');
const CHANNELS = require('../../common/ipc-channels');

function escapePlistString(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function decodeXmlEntities(value) {
  return String(value).replace(/&(#x[0-9a-fA-F]+|#[0-9]+|amp|lt|gt|quot|apos);/g, (match, entity) => {
    if (entity === 'amp') return '&';
    if (entity === 'lt') return '<';
    if (entity === 'gt') return '>';
    if (entity === 'quot') return '"';
    if (entity === 'apos') return '\'';
    if (entity.startsWith('#x') || entity.startsWith('#X')) {
      const codePoint = Number.parseInt(entity.slice(2), 16);
      return Number.isFinite(codePoint) ? String.fromCodePoint(codePoint) : match;
    }
    if (entity.startsWith('#')) {
      const codePoint = Number.parseInt(entity.slice(1), 10);
      return Number.isFinite(codePoint) ? String.fromCodePoint(codePoint) : match;
    }
    return match;
  });
}

function parsePlistStringArray(xml) {
  if (typeof xml !== 'string' || !xml.includes('<string>')) return [];
  const results = [];
  const regex = /<string>([\s\S]*?)<\/string>/g;
  let match;
  while ((match = regex.exec(xml)) !== null) {
    const decoded = decodeXmlEntities(match[1]);
    if (decoded) results.push(decoded);
  }
  return results;
}

function parseFileUrlList(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return [];
  const results = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('file://')) continue;
    // Ignore macOS opaque file-id reference URLs when standard path is unavailable.
    if (trimmed.startsWith('file:///.file/id=')) continue;
    try {
      const filePath = fileURLToPath(trimmed);
      if (filePath) results.push(filePath);
    } catch {
      // Ignore malformed URL entries.
    }
  }
  return results;
}

function readClipboardFilePaths({
  clipboard = require('electron').clipboard,
  platform = process.platform,
  normalizeAbsolutePath = (input) => (typeof input === 'string' && path.isAbsolute(input) ? path.normalize(input) : null)
} = {}) {
  if (!clipboard) return [];
  let candidates = [];
  if (platform === 'darwin') {
    if (typeof clipboard.readBuffer === 'function') {
      try {
        const buffer = clipboard.readBuffer('NSFilenamesPboardType');
        if (buffer && buffer.length > 0) {
          candidates = parsePlistStringArray(buffer.toString('utf8'));
        }
      } catch {
        candidates = [];
      }
    }
    if (!candidates.length && typeof clipboard.read === 'function') {
      try {
        const rawUrl = clipboard.read('public.file-url');
        candidates = parseFileUrlList(rawUrl);
      } catch {
        candidates = [];
      }
    }
  }
  const seen = new Set();
  for (const item of candidates) {
    const normalized = normalizeAbsolutePath(item);
    if (normalized) seen.add(normalized);
  }
  return [...seen];
}

function createPlistArray(values) {
  const items = values
    .map((value) => `\t<string>${escapePlistString(value)}</string>`)
    .join('\n');

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    '<array>',
    items,
    '</array>',
    '</plist>',
    ''
  ].join('\n');
}

function registerClipboardIpc({ ipcMain, assertApprovedPath, normalizeAbsolutePath, localImageExtensions }) {
  let clipboardWriteRequest = 0;
  ipcMain.handle(CHANNELS.COPY_PATHS_TO_CLIPBOARD, async (event, inputPaths) => {
    const request = ++clipboardWriteRequest;
    try {
      if (!Array.isArray(inputPaths) || !inputPaths.length) throw new Error('请先选择图片或文件夹');
      const seen = new Set();
      for (const input of inputPaths) {
        const targetPath = normalizeAbsolutePath(input);
        if (!targetPath) throw new Error('必须提供绝对路径');
        if (seen.has(targetPath)) continue;
        if (!(await assertApprovedPath(targetPath))) throw new Error('访问路径不在已授权照片目录范围内');
        const stat = await fs.promises.stat(targetPath);
        if (!stat.isDirectory() && !stat.isFile()) {
          throw new Error('只支持文件和文件夹');
        }
        seen.add(targetPath);
      }
      const paths = [...seen];
      const { clipboard } = require('electron');
      if (request !== clipboardWriteRequest) throw new Error('复制已被较新的操作替代');
      clipboard.writeText(paths.join('\n'));
      return { success: true, count: paths.length, paths };
    } catch (error) {
      console.error('复制路径失败:', error);
      return { success: false, error: error.code === 'ENOENT' ? '路径不存在' : error.message };
    }
  });

  // Validate the complete batch before touching the pasteboard. File references
  // do not require Electron to be able to decode the source pixels.
  async function writeImageFiles(inputPaths, request, { single = false } = {}) {
    if (process.platform !== 'darwin' && !single) throw new Error('批量复制原始图片文件目前仅支持 macOS');
    if (!Array.isArray(inputPaths) || !inputPaths.length) throw new Error('请先选择图片');
    const seen = new Set();
    for (const input of inputPaths) {
      const filePath = normalizeAbsolutePath(input);
      if (!filePath) throw new Error('图片路径必须是绝对路径');
      if (seen.has(filePath)) continue;
      if (!(await assertApprovedPath(filePath))) throw new Error('访问路径不在已授权照片目录范围内');
      if (!localImageExtensions.has(path.extname(filePath).toLowerCase())) throw new Error('不支持此图片文件类型');
      if (!(await fs.promises.stat(filePath)).isFile()) throw new Error('目标不是图片文件');
      await fs.promises.access(filePath, fs.constants.R_OK);
      seen.add(filePath);
    }
    const filePaths = [...seen];
    if (request !== clipboardWriteRequest) throw new Error('复制已被较新的操作替代');
    const { clipboard } = require('electron');
    clipboard.clear();
    const written = process.platform === 'darwin'
      ? clipboard.writeBuffer('NSFilenamesPboardType', Buffer.from(createPlistArray(filePaths), 'utf8'))
      : clipboard.writeText(filePaths[0]);
    if (written === false) throw new Error('未能写入系统剪贴板');
    return filePaths;
  }

  ipcMain.handle(CHANNELS.COPY_IMAGES_TO_CLIPBOARD, async (event, inputPaths) => {
    const request = ++clipboardWriteRequest;
    try {
      const filePaths = await writeImageFiles(inputPaths, request);
      return { success: true, count: filePaths.length, filePaths };
    } catch (error) {
      console.error('批量复制图片失败:', error);
      return { success: false, error: error.message };
    }
  });

  // 复制图片到剪贴板
  ipcMain.handle(CHANNELS.COPY_IMAGE_TO_CLIPBOARD, async (event, filePath, mode = 'image') => {
    const request = ++clipboardWriteRequest;
    try {
      const { clipboard, nativeImage } = require('electron');
      if (mode === 'file') {
        const [copiedPath] = await writeImageFiles([filePath], request, { single: true });
        return {
          success: true,
          filePath: copiedPath,
          mode,
          platform: process.platform,
          formats: clipboard.availableFormats()
        };
      }

      const isAllowed = await assertApprovedPath(filePath);
      if (!isAllowed) {
        throw new Error('访问路径不在已授权照片目录范围内');
      }

      try {
        await fs.promises.access(filePath, fs.constants.F_OK);
      } catch (error) {
        throw new Error('图片文件不存在');
      }

      // 读取图片文件并创建nativeImage
      const image = nativeImage.createFromPath(filePath);

      if (image.isEmpty()) {
        throw new Error('无法读取图片文件');
      }

      if (request !== clipboardWriteRequest) throw new Error('复制已被较新的操作替代');

      const pngBuffer = image.toPNG();
      const pngImage = nativeImage.createFromBuffer(pngBuffer);

      if (!pngImage || pngImage.isEmpty()) {
        throw new Error('图片转换为 PNG 失败');
      }

      // 仅写入图片数据，优先兼容聊天框粘贴图片
      clipboard.clear();
      clipboard.writeImage(pngImage);

      return {
        success: true,
        filePath,
        mode: 'image',
        platform: process.platform,
        formats: clipboard.availableFormats(),
        hasImage: !clipboard.readImage().isEmpty()
      };
    } catch (error) {
      console.error('复制图片到剪贴板失败:', error);
      return { success: false, error: error.message };
    }
  });
}

module.exports = {
  registerClipboardIpc,
  createPlistArray,
  decodeXmlEntities,
  parsePlistStringArray,
  parseFileUrlList,
  readClipboardFilePaths
};
