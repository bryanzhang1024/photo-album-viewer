/**
 * 快捷键单一事实源：设置页的帮助表与测试从这里取。
 */
export const SHORTCUTS = {
  back: { keys: '⌘[', label: '后退' },
  forward: { keys: '⌘]', label: '前进' },
  up: { keys: '⌘↑', label: '上一级' },
  escapeBack: { keys: 'Esc', label: '搜索框退出编辑；内容区回上一层（顶层清搜索）' },
  search: { keys: '⌘F', label: '搜索' },
  gridView: { keys: '⌘1', label: '网格' },
  listView: { keys: '⌘2', label: '列表' },
  reload: { keys: '⌘R', label: '刷新' },
  settings: { keys: '⌘,', label: '设置' },
  closeTab: { keys: '⌘W', label: '关闭大图、当前标签或窗口' },
  closeWindow: { keys: '⇧⌘W', label: '关闭当前窗口' },
  fullscreen: { keys: '⌃⌘F', label: '切换窗口原生全屏' },
  newTab: { keys: '⌘T', label: '新建标签' },
  newWindow: { keys: '⌘N', label: '新建窗口' },
  prevTab: { keys: 'Q / ⇧⌘[', label: '上个标签' },
  nextTab: { keys: 'E / ⇧⌘]', label: '下个标签' },

  openFolder: { keys: '⇧⌘O', label: '打开文件夹' },

  moveSelection: { keys: '↑ ↓ ← →', label: '移动选中' },
  jumpEnds: { keys: 'Home / End', label: '首尾' },
  openSelected: { keys: 'Enter', label: '打开' },
  preview: { keys: 'Space', label: '预览选中的照片' },
  adjacentSet: { keys: '⌥← / ⌥→、A / D', label: '上一个 / 下一个文件夹（Cos 套内为上一套 / 下一套）' },
  random: { keys: 'R', label: '随机打开照片' },
  copyFiles: { keys: '⌘C', label: '复制原图' },
  copyPath: { keys: '⌥⌘C', label: '复制路径' },
  pasteFiles: { keys: '⌘V', label: '粘贴图片到当前文件夹' },
  movePasteFiles: { keys: '⌥⌘V', label: '移动图片到当前文件夹' },
  favorite: { keys: 'C', label: '收藏（文件夹列表）' },
  reveal: { keys: 'O', label: '在 Finder 显示（文件夹列表）' },
  trash: { keys: 'Del / ⌘⌫', label: '移到废纸篓' },

  viewerClose: { keys: 'Esc / ⌘W / Space', label: '关闭（Esc 先关信息面板；Space 用于舞台）' },
  viewerPrev: { keys: '← / A', label: '上一张' },
  viewerNext: { keys: '→ / D', label: '下一张' },
  viewerZoom: { keys: '⌘= / ⌘- / ⌘0', label: '缩放 / 适应窗口' },
  viewerZoomPlain: { keys: '+ / -', label: '放大 / 缩小' },
  viewerRotate: { keys: 'Q / E', label: '左旋 / 右旋 90°' },
  viewerRandom: { keys: 'R', label: '随机一张' },
  viewerDual: { keys: 'V', label: '双页' },
  viewerFullscreen: { keys: 'F / ⌃⌘F', label: '切换窗口原生全屏' },
  viewerInfo: { keys: 'I', label: '信息面板' },
  viewerToolbar: { keys: 'T', label: '显示/隐藏底栏' },
  viewerFavorite: { keys: 'C', label: '收藏' },
  viewerReveal: { keys: 'O', label: '在 Finder 显示' },
  viewerTrash: { keys: 'Del / ⌘⌫', label: '移到废纸篓' },
  viewerCopy: { keys: '⌘C / ⌥⌘C', label: '复制文件 / 路径' }
};

/** 设置页「快捷键」帮助分组。 */
export const HELP_GROUPS = [
  {
    title: '浏览与标签',
    ids: ['escapeBack', 'back', 'forward', 'up', 'search', 'gridView', 'listView', 'reload', 'newTab', 'newWindow', 'closeTab', 'closeWindow', 'fullscreen', 'openFolder', 'prevTab', 'nextTab', 'settings']
  },
  {
    title: '文件夹与 Cos 套内',
    ids: ['moveSelection', 'jumpEnds', 'openSelected', 'preview', 'adjacentSet', 'random', 'copyFiles', 'copyPath', 'pasteFiles', 'movePasteFiles', 'favorite', 'reveal', 'trash']
  },
  {
    title: '大图查看器',
    ids: ['viewerClose', 'viewerPrev', 'viewerNext', 'viewerZoom', 'viewerZoomPlain', 'viewerRotate', 'viewerRandom', 'viewerDual', 'viewerFullscreen', 'viewerInfo', 'viewerToolbar', 'viewerFavorite', 'viewerReveal', 'viewerTrash', 'viewerCopy']
  }
];

export function helpRowsFor(group) {
  return group.ids.map((id) => SHORTCUTS[id]);
}
