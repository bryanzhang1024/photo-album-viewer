/** @jest-environment node */

const CHANNELS = require('../../src/common/ipc-channels');
const { setupMainProcess } = require('../helpers/mainProcessHarness');
const { sourceFiles, visitSource, resolveSource } = require('../helpers/repoSource');

const IPC_MODULE = 'src/ui/data/ipc.js';
const METHODS = ['invoke', 'send', 'on', 'once', 'removeListener'];

function memberName(node) {
  if (!['MemberExpression', 'OptionalMemberExpression'].includes(node?.type)) return undefined;
  return node.computed
    ? (node.property.type === 'StringLiteral' ? node.property.value : undefined)
    : node.property.name;
}

function isElectronApi(reference) {
  const node = reference.node;
  if (memberName(node) === 'electronAPI' && ['window', 'globalThis'].includes(node.object.name)) return true;
  if (node?.type === 'ConditionalExpression') {
    return ['consequent', 'alternate'].some((branch) => isElectronApi(reference.get(branch)));
  }
  if (node?.type === 'Identifier') {
    const binding = reference.scope.getBinding(node.name);
    return binding?.constant && binding.path.isVariableDeclarator()
      && binding.path.node.start < node.start
      && isElectronApi(binding.path.get('init'));
  }
  return false;
}

function channelValues(reference) {
  const node = reference.node;
  if (node?.type === 'StringLiteral') return [node.value];
  if (node?.type === 'TemplateLiteral' && node.expressions.length === 0) {
    return [node.quasis[0].value.cooked];
  }
  if (node?.object?.name === 'CHANNELS') return [CHANNELS[memberName(node)]];
  if (node?.type === 'ConditionalExpression') {
    return ['consequent', 'alternate'].flatMap((branch) => channelValues(reference.get(branch)));
  }
  const binding = node?.type === 'Identifier' && reference.scope.getBinding(node.name);
  if (binding?.constant && binding.path.isVariableDeclarator() && binding.path.node.start < node.start) {
    return channelValues(binding.path.get('init'));
  }
  return [undefined];
}

function rendererIpcCalls() {
  const files = new Set(sourceFiles('src/ui'));
  const calls = [];
  for (const file of files) {
    visitSource(file, {
      'CallExpression|OptionalCallExpression'(call) {
        const callee = call.get('callee');
        const binding = callee.isIdentifier() ? call.scope.getBinding(callee.node.name) : undefined;
        const method = binding?.path.isImportSpecifier()
          && binding.path.node.imported.name === 'invoke'
          && resolveSource(files, file, binding.path.parent.source.value) === IPC_MODULE
          ? 'invoke'
          : memberName(callee.node);
        if (!METHODS.includes(method)) return;
        if (callee.isMemberExpression() || callee.isOptionalMemberExpression()) {
          if (!isElectronApi(callee.get('object'))) return;
          // The sole generic forwarder is checked at each imported call site instead.
          if (file === IPC_MODULE && method === 'invoke' && call.node.arguments[0]?.name === 'channel') return;
        }

        for (const channel of channelValues(call.get('arguments')[0] ?? {})) {
          calls.push({ method, channel, location: `${file}:${call.node.loc.start.line}` });
        }
      }
    });
  }
  return calls;
}

function loadPreload() {
  jest.resetModules();
  let api;
  const ipcRenderer = Object.fromEntries(METHODS.map((method) => [method, jest.fn()]));
  const exposeInMainWorld = jest.fn((name, bridge) => {
    if (name === 'electronAPI') api = bridge;
  });
  jest.doMock('electron', () => ({ ipcRenderer, contextBridge: { exposeInMainWorld } }));
  require('../../src/main/preload');
  return { api, ipcRenderer };
}

afterEach(() => {
  jest.dontMock('electron');
  jest.dontMock('../../src/common/ipc-channels');
  jest.resetModules();
});

test('preload requires the shared channel module instead of starting with another table', () => {
  jest.doMock('../../src/common/ipc-channels', () => { throw new Error('shared channels unavailable'); });

  expect(loadPreload).toThrow('shared channels unavailable');
});

test('every renderer IPC call reaches the matching preload allowlist', () => {
  const { api, ipcRenderer } = loadPreload();
  const rejected = [];
  const calls = rendererIpcCalls();
  expect(calls.map(({ method }) => method)).toEqual(expect.arrayContaining(['invoke', 'send', 'on']));
  for (const { method, channel, location } of calls) {
    ipcRenderer[method].mockClear();
    try {
      api[method](channel, () => {});
    } catch (error) {
      rejected.push(`${location}: ${error.message}`);
      continue;
    }
    if (typeof channel !== 'string' || ipcRenderer[method].mock.calls[0]?.[0] !== channel) {
      rejected.push(`${location}: unresolved or unforwarded ${method} channel ${channel}`);
    }
  }
  expect(rejected).toEqual([]);
});

test('all three preload allowlists opt in to individual shared channel constants', () => {
  const expected = ['INVOKE_CHANNELS', 'SEND_CHANNELS', 'LISTEN_CHANNELS'];
  const checked = [];
  visitSource('src/main/preload.js', {
    VariableDeclarator({ node }) {
      if (!expected.includes(node.id.name)) return;
      const init = node.init;
      expect(init).toMatchObject({ type: 'NewExpression', callee: { name: 'Set' } });
      expect(init.arguments).toEqual([expect.objectContaining({ type: 'ArrayExpression' })]);
      for (const channel of init.arguments[0].elements) {
        expect(channel).toMatchObject({ type: 'MemberExpression', object: { name: 'CHANNELS' } });
        expect(Object.hasOwn(CHANNELS, memberName(channel))).toBe(true);
      }
      checked.push(node.id.name);
    }
  });
  expect(checked.sort()).toEqual(expected.sort());
});

test('preload only forwards invoke and send channels with a registered main handler', () => {
  const { electron } = setupMainProcess({ useRealFavoritesIpc: true });
  const mainRegistrations = {
    invoke: electron.ipcMain.handle.mock.calls,
    send: electron.ipcMain.on.mock.calls
  };
  const { api, ipcRenderer } = loadPreload();
  const missing = [];
  for (const [method, registrations] of Object.entries(mainRegistrations)) {
    for (const channel of Object.values(CHANNELS)) {
      try {
        api[method](channel);
      } catch (error) {
        if (!/^Blocked IPC (invoke|send|listen) channel:/.test(error.message)) throw error;
      }
    }
    for (const [channel] of ipcRenderer[method].mock.calls) {
      if (!registrations.some(([name, handler]) => name === channel && typeof handler === 'function')) {
        missing.push(`${method}: ${channel}`);
      }
    }
  }
  expect(missing).toEqual([]);
});

test.each(METHODS)('preload %s rejects channels outside the shared contract', (method) => {
  const { api, ipcRenderer } = loadPreload();
  expect(() => api[method]('unknown-channel', () => {})).toThrow(/Blocked IPC/);
  expect(() => api[method](undefined, () => {})).toThrow(/Blocked IPC/);
  expect(ipcRenderer[method]).not.toHaveBeenCalled();
});

test.each(['on', 'once'])('preload %s hands listeners the complete payload but not Electron event', (method) => {
  const { api, ipcRenderer } = loadPreload();
  const listener = jest.fn();
  const off = api[method](CHANNELS.MENU_COMMAND, listener);
  const [channel, wrapped] = ipcRenderer[method].mock.calls[0];
  const payload = { command: 'view-list' };

  wrapped({ sender: { id: 1 } }, payload, 'extra');
  expect(listener).toHaveBeenCalledWith(payload, 'extra');
  if (method === 'on') {
    off();
    expect(ipcRenderer.removeListener).toHaveBeenCalledWith(channel, wrapped);
  }
});

test('preload exposes the runtime platform as bootstrap data', () => {
  const { api } = loadPreload();
  expect(api.platform).toBe(process.platform);
});

test.each([
  ['GET_DIRECTORY_LEVEL_V1', 'get-directory-level-v1'],
  ['COPY_IMAGES_TO_CLIPBOARD', 'copy-images-to-clipboard'],
  ['COPY_PATHS_TO_CLIPBOARD', 'copy-paths-to-clipboard'],
  ['LOAD_SOURCE_ROOTS_V1', 'load-source-roots-v1'],
  ['SAVE_SOURCE_ROOT_V1', 'save-source-root-v1'],
  ['VALIDATE_NAVIGATION_TARGET_V1', 'validate-navigation-target-v1'],
  ['CANCEL_THUMBNAILS', 'cancel-thumbnails'],
  ['COS_GET_SET_ALBUM_PATH', 'cos-get-set-album-path'],
  ['COS_OPEN_IN_PICTUREVIEW', 'cos-open-in-pictureview']
])('keeps the %s invoke channel wire-compatible', (key, channel) => {
  const { api, ipcRenderer } = loadPreload();
  const payload = { contractVersion: 1 };
  expect(CHANNELS[key]).toBe(channel);
  api.invoke(channel, payload);
  expect(ipcRenderer.invoke).toHaveBeenCalledWith(channel, payload);
});
