/** @jest-environment node */

jest.mock('electron', () => ({
  Menu: { buildFromTemplate: jest.fn((template) => ({ template })) }
}));

const { buildAppMenu, updateAppMenu } = require('../../src/main/services/AppMenu');

function flatten(template) {
  const items = [];
  for (const menu of template) {
    for (const item of menu.submenu || []) {
      items.push({ menu: menu.label, ...item });
    }
  }
  return items;
}

describe('应用菜单', () => {
  test('有关闭标签/关窗口/新标签/新窗口/网格/列表/刷新/搜索/缩放的加速键', () => {
    const send = jest.fn();
    const menu = buildAppMenu({ send });
    const items = flatten(menu.template);

    const byAccel = Object.fromEntries(items.filter((item) => item.accelerator).map((item) => [item.accelerator, item]));
    expect(byAccel['CmdOrCtrl+W'].label).toBe('关闭标签页');
    expect(byAccel['Shift+CmdOrCtrl+W'].label).toBe('关闭窗口');
    expect(byAccel['CmdOrCtrl+T'].label).toBe('新建标签页');
    expect(byAccel['CmdOrCtrl+N'].label).toBe('新建窗口');
    expect(byAccel['CmdOrCtrl+1'].label).toBe('网格显示');
    expect(byAccel['CmdOrCtrl+2'].label).toBe('列表显示');
    expect(byAccel['CmdOrCtrl+R'].label).toBe('刷新当前文件夹');
    expect(byAccel['CmdOrCtrl+F']).toMatchObject({ menu: '编辑', label: '查找…' });
    expect(byAccel['CmdOrCtrl+['].menu).toBe('前往');
    expect(items.find((item) => item.id === 'open-shortcuts').menu).toBe('帮助');
    expect(byAccel['CmdOrCtrl+='].label).toBe('放大图片');
    expect(byAccel['CmdOrCtrl+-'].label).toBe('缩小图片');
    expect(byAccel['CmdOrCtrl+0'].label).toBe('适应窗口');
  });

  test('不再有系统的关闭窗口/重载/网页缩放项，避免抢键', () => {
    const menu = buildAppMenu({ send: jest.fn() });
    const items = flatten(menu.template);
    const roles = items.map((item) => item.role).filter(Boolean);
    expect(roles).not.toContain('close');
    expect(roles).not.toContain('reload');
    expect(roles).not.toContain('resetZoom');
    expect(roles).not.toContain('zoomIn');
    expect(roles).not.toContain('zoomOut');
    // 编辑菜单的复制改成自定义，才能按上下文复制图片文件
    const copy = items.find((item) => item.accelerator === 'CmdOrCtrl+C');
    expect(copy.role).toBeUndefined();
    expect(copy.label).toBe('复制');
    expect(items[items.indexOf(copy) + 1]).toMatchObject({ label: '复制路径', accelerator: 'Alt+CmdOrCtrl+C' });
    expect(items[items.indexOf(copy) + 2]).toMatchObject({ label: '粘贴', accelerator: 'CmdOrCtrl+V', id: 'paste' });
    expect(items[items.indexOf(copy) + 3]).toMatchObject({ label: '将项目移动到这里', accelerator: 'Alt+CmdOrCtrl+V', id: 'move-paste' });
  });

  test('点击菜单项会发出对应命令', () => {
    const send = jest.fn();
    const menu = buildAppMenu({ send });
    const items = flatten(menu.template);
    items.find((item) => item.accelerator === 'CmdOrCtrl+W').click();
    items.find((item) => item.accelerator === 'CmdOrCtrl+1').click();
    items.find((item) => item.accelerator === 'Alt+CmdOrCtrl+C').click();
    expect(send).toHaveBeenNthCalledWith(1, 'close-tab');
    expect(send).toHaveBeenNthCalledWith(2, 'view-grid');
    expect(send).toHaveBeenNthCalledWith(3, 'copy-path');
  });
});


test('聚焦窗口的能力驱动菜单可用性、勾选及刷新名称', () => {
  const menu = buildAppMenu({ send: jest.fn() });
  const items = menu.template.flatMap(({ submenu }) => submenu);
  menu.getMenuItemById = (id) => items.find((item) => item.id === id);
  const item = menu.getMenuItemById;
  updateAppMenu(menu, { kind: 'cos-set', back: true, previousSet: true, refresh: true, search: true });
  expect(item('refresh')).toMatchObject({ enabled: true, label: '重新读取套图' });
  expect(item('back').enabled).toBe(true);
  expect(item('forward').enabled).toBe(false);
  expect(item('previous-set').enabled).toBe(true);
  expect(item('copy-path').enabled).toBe(false);
  updateAppMenu(menu, { kind: 'folder', viewMode: 'list', copyPath: true, paste: true });
  expect(item('previous-set')).toMatchObject({ label: '上一个文件夹', enabled: false });
  expect(item('next-set')).toMatchObject({ label: '下一个文件夹', enabled: false });
  expect(item('view-list')).toMatchObject({ enabled: true, checked: true });
  expect(item('view-grid').checked).toBe(false);
  expect(item('paste').enabled).toBe(true);
  expect(item('move-paste').enabled).toBe(true);
  updateAppMenu(menu, { kind: 'folder', editable: true, paste: false });
  expect(item('paste').enabled).toBe(true);
  expect(item('move-paste').enabled).toBe(false);
  updateAppMenu(menu, { kind: 'folder', viewer: true, viewMode: 'list', copyPath: true, paste: false });
  expect(item('view-list').enabled).toBe(false);
  expect(item('copy-path').enabled).toBe(true);
  expect(item('paste').enabled).toBe(false);
  expect(item('move-paste').enabled).toBe(false);
  expect(item('close-tab').label).toBe('关闭大图');
  updateAppMenu(menu, { kind: 'cos-set', nextSet: true });
  expect(item('previous-set')).toMatchObject({ label: '上一套', enabled: false });
  expect(item('next-set')).toMatchObject({ label: '下一套', enabled: true });
  expect(item('paste').enabled).toBe(false);
  expect(item('move-paste').enabled).toBe(false);
  updateAppMenu(menu, { kind: 'settings' });
  expect(item('copy-path').enabled).toBe(false);
  expect(item('paste').enabled).toBe(true);
  expect(item('move-paste').enabled).toBe(false);
  expect(item('refresh').enabled).toBe(false);
});
