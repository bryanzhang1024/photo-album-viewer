const fs = require('fs');
const path = require('path');
const CHANNELS = require('../../common/ipc-channels');

function escapePlistString(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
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
        if (!stat.isDirectory() && !(stat.isFile() && localImageExtensions.has(path.extname(targetPath).toLowerCase()))) {
          throw new Error('只支持图片文件和文件夹');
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

  // 一次写入原始文件列表，逐项授权和核验完成前不触碰系统剪贴板。
  ipcMain.handle(CHANNELS.COPY_IMAGES_TO_CLIPBOARD, async (event, inputPaths) => {
    const request = ++clipboardWriteRequest;
    try {
      if (process.platform !== 'darwin') throw new Error('批量复制原始图片文件目前仅支持 macOS');
      if (!Array.isArray(inputPaths) || inputPaths.length === 0) throw new Error('请先选择图片');
      const filePaths = [];
      const seen = new Set();
      for (const input of inputPaths) {
        const filePath = normalizeAbsolutePath(input);
        if (!filePath) throw new Error('图片路径必须是绝对路径');
        if (seen.has(filePath)) continue;
        if (!(await assertApprovedPath(filePath))) throw new Error('访问路径不在已授权照片目录范围内');
        if (!localImageExtensions.has(path.extname(filePath).toLowerCase())) throw new Error('不支持此图片文件类型');
        const stat = await fs.promises.stat(filePath);
        if (!stat.isFile()) throw new Error('目标不是图片文件');
        await fs.promises.access(filePath, fs.constants.R_OK);
        seen.add(filePath);
        filePaths.push(filePath);
      }
      const { clipboard } = require('electron');
      const buffer = Buffer.from(createPlistArray(filePaths), 'utf8');
      if (request !== clipboardWriteRequest) throw new Error('复制已被较新的操作替代');
      clipboard.clear();
      clipboard.writeBuffer('NSFilenamesPboardType', buffer);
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

      const normalizedMode = mode === 'file' ? 'file' : 'image';
      if (request !== clipboardWriteRequest) throw new Error('复制已被较新的操作替代');

      if (normalizedMode === 'file') {
        // 写入文件引用，便于聊天工具保留原始文件名和后缀
        if (process.platform === 'darwin') {
          clipboard.clear();

          // Match macOS file pasteboard data closely so web upload targets treat it as a file.
          const fileReferenceFormats = [
            ['NSFilenamesPboardType', Buffer.from(createPlistArray([filePath]), 'utf8')]
          ];

          for (const [format, buffer] of fileReferenceFormats) {
            try {
              clipboard.writeBuffer(format, buffer);
            } catch (error) {
              console.warn(`写入 ${format} 失败:`, error?.message || error);
            }
          }
        } else {
          clipboard.clear();
          clipboard.writeText(filePath);
        }

        return {
          success: true,
          filePath,
          mode: normalizedMode,
          platform: process.platform,
          formats: clipboard.availableFormats()
        };
      }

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
        mode: normalizedMode,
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

module.exports = { registerClipboardIpc };
