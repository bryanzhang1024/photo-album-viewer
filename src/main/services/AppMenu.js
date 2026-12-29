const { Menu } = require('electron');

/**
 * 应用菜单：把快捷键的定义收在一处，并避免 Electron 默认菜单抢键。
 *
 * 默认菜单里的 Close Window(⌘W)、Reload(⌘R)、Zoom(⌘+/-/0)、Copy(⌘C) 会优先于渲染层，
 * 导致查看器的关标签、刷新、图片缩放、复制文件全部收不到事件。这里显式换成应用自己的菜单，
 * 自定义项统一通过 menu-command 发回聚焦窗口，由渲染层按上下文处理。
 */
function buildAppMenu({ send, toggleFullscreen }) {
  const command = (label, accelerator, name, extra = {}) => ({
    id: name,
    label,
    accelerator,
    click: (item) => {
      // Electron flips checkbox state before invoking click. Only the active page can change it.
      if (extra.type === 'checkbox' && item) item.checked = !item.checked;
      send(name);
    },
    ...extra
  });

  const template = [
    {
      label: 'Photo Album Viewer',
      submenu: [
        { role: 'about', label: '关于 Photo Album Viewer' },
        { type: 'separator' },
        command('设置…', 'CmdOrCtrl+,', 'open-settings'),
        { type: 'separator' },
        { role: 'hide', label: '隐藏 Photo Album Viewer' },
        { role: 'hideOthers', label: '隐藏其他' },
        { role: 'unhide', label: '全部显示' },
        { type: 'separator' },
        { role: 'quit', label: '退出 Photo Album Viewer' }
      ]
    },
    {
      label: '文件',
      submenu: [
        command('新建标签页', 'CmdOrCtrl+T', 'new-tab'),
        command('新建窗口', 'CmdOrCtrl+N', 'new-window'),
        command('打开文件夹…', 'Shift+CmdOrCtrl+O', 'open-folder'),
        { type: 'separator' },
        command('关闭标签页', 'CmdOrCtrl+W', 'close-tab'),
        command('关闭窗口', 'Shift+CmdOrCtrl+W', 'close-window')
      ]
    },
    {
      label: '编辑',
      submenu: [
        { role: 'undo', label: '撤销' },
        { role: 'redo', label: '重做' },
        { type: 'separator' },
        { role: 'cut', label: '剪切' },
        // 自定义复制/粘贴：按上下文操作原图文件，输入框内回退系统文本剪贴板
        command('复制', 'CmdOrCtrl+C', 'copy'),
        command('复制路径', 'Alt+CmdOrCtrl+C', 'copy-path'),
        command('粘贴', 'CmdOrCtrl+V', 'paste'),
        command('将项目移动到这里', 'Alt+CmdOrCtrl+V', 'move-paste'),
        command('全选', 'CmdOrCtrl+A', 'select-all'),
        { type: 'separator' },
        command('查找…', 'CmdOrCtrl+F', 'focus-search')
      ]
    },
    {
      label: '显示',
      submenu: [
        command('网格显示', 'CmdOrCtrl+1', 'view-grid', { type: 'checkbox' }),
        command('列表显示', 'CmdOrCtrl+2', 'view-list', { type: 'checkbox' }),
        { type: 'separator' },
        command('刷新当前文件夹', 'CmdOrCtrl+R', 'refresh'),
        { type: 'separator' },
        command('放大图片', 'CmdOrCtrl+=', 'zoom-in'),
        command('缩小图片', 'CmdOrCtrl+-', 'zoom-out'),
        command('适应窗口', 'CmdOrCtrl+0', 'zoom-reset'),
        { type: 'separator' },
        { id: 'fullscreen', label: '进入全屏', accelerator: 'Control+Command+F', click: toggleFullscreen }
      ]
    },
    {
      label: '前往',
      submenu: [
        command('后退', 'CmdOrCtrl+[', 'back'),
        command('前进', 'CmdOrCtrl+]', 'forward'),
        command('上一级', 'CmdOrCtrl+Up', 'up'),
        { type: 'separator' },
        // Let the renderer handle both shortcuts so repeats and IME events can be ignored.
        command('上一套', undefined, 'previous-set'),
        command('下一套', undefined, 'next-set')
      ]
    },
    {
      label: '窗口',
      submenu: [
        { role: 'minimize', label: '最小化' },
        { role: 'zoom', label: '缩放窗口' },
        { type: 'separator' },
        { role: 'front', label: '前置全部窗口' }
      ]
    },
    {
      role: 'help',
      label: '帮助',
      submenu: [command('键盘快捷键', undefined, 'open-shortcuts')]
    }
  ];

  return Menu.buildFromTemplate(template);
}

function updateAppMenu(menu, snapshot = {}, { hasWindow = true, fullscreen = false } = {}) {
  const { kind, viewer, overlay, viewMode, singleTab } = snapshot;
  const browse = hasWindow && Boolean(kind) && kind !== 'settings' && !viewer && !overlay;
  const apply = (id, values) => {
    const item = menu.getMenuItemById(id);
    if (item) Object.assign(item, values);
  };
  const enable = (id, enabled) => apply(id, { enabled: Boolean(enabled) });

  for (const id of ['new-tab', 'new-window', 'open-folder']) enable(id, browse);
  for (const id of ['close-window', 'close-tab']) enable(id, hasWindow && !snapshot.closeBlocked);
  for (const id of ['zoom-in', 'zoom-out', 'zoom-reset']) enable(id, hasWindow && viewer);
  for (const [id, capability] of Object.entries({
    back: 'back', forward: 'forward', up: 'up', 'focus-search': 'search'
  })) enable(id, browse && snapshot[capability] === true);
  apply('previous-set', { enabled: browse && snapshot.previousSet === true, label: kind === 'folder' ? '上一个文件夹' : '上一套' });
  apply('next-set', { enabled: browse && snapshot.nextSet === true, label: kind === 'folder' ? '下一个文件夹' : '下一套' });
  const supportsViewMode = kind === 'folder' || kind === 'favorites';
  apply('view-grid', {
    label: viewer ? '实际像素 1:1' : '网格显示',
    enabled: Boolean(hasWindow && (viewer || (browse && supportsViewMode && viewMode))),
    checked: !viewer && supportsViewMode && viewMode === 'grid'
  });
  apply('view-list', {
    enabled: Boolean(browse && supportsViewMode && viewMode),
    checked: supportsViewMode && viewMode === 'list'
  });

  let refreshLabel = '刷新';
  if (kind === 'folder') refreshLabel = '刷新当前文件夹';
  else if (kind === 'roots') refreshLabel = '刷新文件夹主页';
  else if (kind === 'cos-set') refreshLabel = '重新读取套图';
  else if (typeof kind === 'string' && kind.startsWith('cos-')) refreshLabel = '刷新图库索引';
  apply('refresh', { enabled: browse && snapshot.refresh === true, label: refreshLabel });
  apply('close-tab', { label: viewer ? '关闭大图' : snapshot.layer === 'dialog' ? '关闭对话框' : snapshot.layer === 'menu' ? '关闭菜单' : snapshot.returnToPinnedHome ? '回到起点' : singleTab || kind === 'settings' ? '关闭当前窗口' : '关闭标签页' });
  enable('copy-path', hasWindow && (browse || viewer) && snapshot.copyPath === true);
  enable('paste', hasWindow && (snapshot.editable === true || kind === 'settings' || (browse && snapshot.paste === true)));
  enable('move-paste', hasWindow && browse && snapshot.paste === true);
  apply('fullscreen', { enabled: hasWindow, label: fullscreen ? '退出全屏' : '进入全屏' });
}

module.exports = { buildAppMenu, updateAppMenu };
