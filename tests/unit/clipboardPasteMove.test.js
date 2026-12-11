/** @jest-environment node */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  createPlistArray,
  decodeXmlEntities,
  parsePlistStringArray,
  parseFileUrlList,
  readClipboardFilePaths
} = require('../../src/main/services/ClipboardIpc');
const { createImageMoveService } = require('../../src/main/services/ImageMoveService');

const IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp']);

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

describe('剪贴板文件列表解析', () => {
  test('正确解析 NSFilenamesPboardType 的 XML plist（含中文、空格、XML 实体）', () => {
    const rawPaths = [
      '/Users/clover/Desktop/角色 & 套装/01 "正面" <原图>.jpg',
      "/Users/clover/Downloads/O'Brien 照片.png"
    ];
    const plist = createPlistArray(rawPaths);
    expect(decodeXmlEntities('A &amp; B &#x26; &#39;C&#39;')).toBe("A & B & 'C'");
    expect(parsePlistStringArray(plist)).toEqual(rawPaths);

    const clipboard = {
      readBuffer: jest.fn((type) => (type === 'NSFilenamesPboardType' ? Buffer.from(plist, 'utf8') : Buffer.alloc(0))),
      read: jest.fn(() => '')
    };
    expect(readClipboardFilePaths({ clipboard, platform: 'darwin' })).toEqual(rawPaths.map((p) => path.normalize(p)));
  });

  test('NSFilenamesPboardType 为空时回退解析 public.file-url 并忽略 file-id 占位 URL', () => {
    const raw = [
      'file:///.file/id=6571367.12345',
      'file:///Users/clover/Desktop/%E6%B5%8B%E8%AF%95%20%E5%9B%BE%E7%89%87.jpg'
    ].join('\n');
    expect(parseFileUrlList(raw)).toEqual(['/Users/clover/Desktop/测试 图片.jpg']);

    const clipboard = {
      readBuffer: jest.fn(() => Buffer.alloc(0)),
      read: jest.fn((type) => (type === 'public.file-url' ? raw : ''))
    };
    expect(readClipboardFilePaths({ clipboard, platform: 'darwin' })).toEqual(['/Users/clover/Desktop/测试 图片.jpg']);
  });

  test('空剪贴板或纯文本剪贴板返回空数组', () => {
    const clipboard = {
      readBuffer: jest.fn(() => Buffer.alloc(0)),
      read: jest.fn(() => 'just plain text')
    };
    expect(readClipboardFilePaths({ clipboard, platform: 'darwin' })).toEqual([]);
  });
});

describe('剪贴板粘贴拷贝（Cmd+V）与移动（Cmd+Option+V）服务', () => {
  let root;
  let folderA;
  let folderB;
  let cosDir;
  let externalDir;
  let service;
  let invalidated;
  let rebound;
  const client = {};

  beforeEach(() => {
    root = makeTempDir('pav-clip-root-');
    folderA = path.join(root, 'A');
    folderB = path.join(root, 'B');
    cosDir = path.join(root, 'CosSet');
    externalDir = makeTempDir('pav-clip-finder-');
    fs.mkdirSync(folderA, { recursive: true });
    fs.mkdirSync(folderB, { recursive: true });
    fs.mkdirSync(cosDir, { recursive: true });
    fs.writeFileSync(path.join(cosDir, 'cosset.json'), '{}');

    invalidated = [];
    rebound = [];
    const rootReal = fs.realpathSync(root);

    service = createImageMoveService({
      getSourceRoot: async (id) => (id === 'src-1' ? { sourceId: 'src-1', rootPath: root, online: true, sourceGeneration: 1 } : null),
      findDirectoryRef: async (dirReal) => {
        const rel = path.relative(rootReal, dirReal);
        if (!rel.startsWith('..') && !path.isAbsolute(rel)) {
          return { sourceId: 'src-1', relativePath: rel === '.' ? '' : rel.split(path.sep).join('/') };
        }
        return null;
      },
      isApproved: async (candidate) => candidate.startsWith(root),
      isManaged: async (real) => real.startsWith(fs.realpathSync(cosDir)),
      isImage: (name) => IMAGE_EXTS.has(path.extname(name).toLowerCase()),
      captureFavorites: async (file) => (path.basename(file) === 'fav.jpg' ? [{ id: 'fav-1', path: file }] : []),
      rebindFavorites: async (favorites, target) => { rebound.push({ favorites, target }); },
      invalidate: (from, to) => { invalidated.push({ from: from?.absolute || null, to: to?.absolute || null }); }
    });
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(externalDir, { recursive: true, force: true });
  });

  test('Cmd+V 跨文件夹拷贝原图、过滤文件夹与非图片，并保持原文件完整', async () => {
    const imgPath = path.join(folderA, '01.jpg');
    const txtPath = path.join(folderA, 'readme.txt');
    const subDir = path.join(folderA, 'subdir');
    fs.writeFileSync(imgPath, 'image-bytes-01');
    fs.writeFileSync(txtPath, 'not an image');
    fs.mkdirSync(subDir);

    const result = await service.transferPaths(client, { sourceId: 'src-1', relativePath: 'B' }, [imgPath, txtPath, subDir], {
      mode: 'copy'
    });

    expect(result.error).toBeUndefined();
    expect(result.mode).toBe('copy');
    expect(result.operation).toBeNull();
    expect(result.moved).toEqual([{ fromName: '01.jpg', toName: '01.jpg' }]);
    expect(result.skipped).toHaveLength(2);
    expect(result.skipped.map((s) => s.code).sort()).toEqual(['DIR_UNSUPPORTED', 'NOT_IMAGE']);
    expect(fs.readFileSync(imgPath, 'utf8')).toBe('image-bytes-01');
    expect(fs.readFileSync(path.join(folderB, '01.jpg'), 'utf8')).toBe('image-bytes-01');
    expect(invalidated).toEqual([{ from: null, to: folderB }]);
  });

  test('Cmd+V 同文件夹原地粘贴自动改名副本，不触发冲突弹窗', async () => {
    const imgPath = path.join(folderA, 'photo.jpg');
    fs.writeFileSync(imgPath, 'original-photo');
    const chooseConflict = jest.fn();

    const first = await service.transferPaths(client, { sourceId: 'src-1', relativePath: 'A' }, [imgPath], {
      mode: 'copy',
      chooseConflict
    });
    const second = await service.transferPaths(client, { sourceId: 'src-1', relativePath: 'A' }, [imgPath], {
      mode: 'copy',
      chooseConflict
    });

    expect(chooseConflict).not.toHaveBeenCalled();
    expect(first.moved).toEqual([{ fromName: 'photo.jpg', toName: 'photo (2).jpg' }]);
    expect(second.moved).toEqual([{ fromName: 'photo.jpg', toName: 'photo (3).jpg' }]);
    expect(fs.readFileSync(path.join(folderA, 'photo (2).jpg'), 'utf8')).toBe('original-photo');
    expect(fs.readFileSync(path.join(folderA, 'photo (3).jpg'), 'utf8')).toBe('original-photo');
  });

  test('Cmd+V 跨文件夹同名冲突支持跳过、保留两份、取消，绝不覆盖原文件', async () => {
    const srcImg = path.join(folderA, 'dup.jpg');
    const existing = path.join(folderB, 'dup.jpg');
    fs.writeFileSync(srcImg, 'from-A');
    fs.writeFileSync(existing, 'existing-B');

    const cancelled = await service.transferPaths(client, { sourceId: 'src-1', relativePath: 'B' }, [srcImg], {
      mode: 'copy',
      chooseConflict: async () => 'cancel'
    });
    expect(cancelled.code).toBe('CANCELLED');
    expect(fs.readFileSync(existing, 'utf8')).toBe('existing-B');

    const skipped = await service.transferPaths(client, { sourceId: 'src-1', relativePath: 'B' }, [srcImg], {
      mode: 'copy',
      chooseConflict: async () => 'skip'
    });
    expect(skipped.moved).toEqual([]);
    expect(skipped.skipped[0].code).toBe('EEXIST');
    expect(fs.readFileSync(existing, 'utf8')).toBe('existing-B');

    const kept = await service.transferPaths(client, { sourceId: 'src-1', relativePath: 'B' }, [srcImg], {
      mode: 'copy',
      chooseConflict: async () => 'keep'
    });
    expect(kept.moved).toEqual([{ fromName: 'dup.jpg', toName: 'dup (2).jpg' }]);
    expect(fs.readFileSync(existing, 'utf8')).toBe('existing-B');
    expect(fs.readFileSync(path.join(folderB, 'dup (2).jpg'), 'utf8')).toBe('from-A');
  });

  test('受 Cos 索引管理的套图：允许 Cmd+V 拷贝出去，禁止 Cmd+Option+V 移出，禁止粘贴进去', async () => {
    const cosImg = path.join(cosDir, 'cos01.jpg');
    const normalImg = path.join(folderA, 'normal.jpg');
    fs.writeFileSync(cosImg, 'cos-bytes');
    fs.writeFileSync(normalImg, 'normal-bytes');

    const copiedOut = await service.transferPaths(client, { sourceId: 'src-1', relativePath: 'B' }, [cosImg], { mode: 'copy' });
    expect(copiedOut.error).toBeUndefined();
    expect(copiedOut.moved).toEqual([{ fromName: 'cos01.jpg', toName: 'cos01.jpg' }]);
    expect(fs.existsSync(cosImg)).toBe(true);

    const movedOut = await service.transferPaths(client, { sourceId: 'src-1', relativePath: 'B' }, [cosImg], { mode: 'move' });
    expect(movedOut.code).toBe('COS_CLIPBOARD');
    expect(movedOut.error).toContain('Cmd+V');
    expect(fs.existsSync(cosImg)).toBe(true);

    const pastedIn = await service.transferPaths(client, { sourceId: 'src-1', relativePath: 'CosSet' }, [normalImg], { mode: 'copy' });
    expect(pastedIn.code).toBe('COS');
  });

  test('Cmd+Option+V 支持从 Finder 外部目录直接移入图库，并支持收藏重绑与多来源撤销', async () => {
    const finderImg = path.join(externalDir, 'from-desktop.png');
    const favImg = path.join(folderA, 'fav.jpg');
    fs.writeFileSync(finderImg, 'finder-bytes');
    fs.writeFileSync(favImg, 'fav-bytes');

    const moved = await service.transferPaths(client, { sourceId: 'src-1', relativePath: 'B' }, [finderImg, favImg], {
      mode: 'move'
    });

    expect(moved.error).toBeUndefined();
    expect(moved.operation).toBeTruthy();
    expect(moved.moved).toEqual([
      { fromName: 'from-desktop.png', toName: 'from-desktop.png' },
      { fromName: 'fav.jpg', toName: 'fav.jpg' }
    ]);
    expect(fs.existsSync(finderImg)).toBe(false);
    expect(fs.existsSync(favImg)).toBe(false);
    expect(fs.readFileSync(path.join(folderB, 'from-desktop.png'), 'utf8')).toBe('finder-bytes');
    expect(fs.readFileSync(path.join(folderB, 'fav.jpg'), 'utf8')).toBe('fav-bytes');
    expect(rebound).toHaveLength(1);
    expect(rebound[0].target.relativePath).toBe('B/fav.jpg');

    const undone = await service.undo(client, moved.operation);
    expect(undone.error).toBeUndefined();
    expect(undone.canUndo).toBe(false);
    expect(fs.readFileSync(finderImg, 'utf8')).toBe('finder-bytes');
    expect(fs.readFileSync(favImg, 'utf8')).toBe('fav-bytes');
    expect(fs.existsSync(path.join(folderB, 'from-desktop.png'))).toBe(false);
    expect(fs.existsSync(path.join(folderB, 'fav.jpg'))).toBe(false);
  });

  test('Cmd+Option+V 同文件夹移动和空剪贴板给出清晰提示', async () => {
    const imgPath = path.join(folderA, 'stay.jpg');
    fs.writeFileSync(imgPath, 'stay-bytes');

    const sameDir = await service.transferPaths(client, { sourceId: 'src-1', relativePath: 'A' }, [imgPath], { mode: 'move' });
    expect(sameDir.code).toBe('SAME_CLIPBOARD');
    expect(sameDir.error).toContain('已在当前文件夹');
    expect(fs.existsSync(imgPath)).toBe(true);

    const emptyCopy = await service.transferPaths(client, { sourceId: 'src-1', relativePath: 'A' }, [], { mode: 'copy' });
    expect(emptyCopy.code).toBe('EMPTY_PASTE');

    const emptyMove = await service.transferPaths(client, { sourceId: 'src-1', relativePath: 'A' }, [], { mode: 'move' });
    expect(emptyMove.code).toBe('EMPTY_MOVE');
  });
});
