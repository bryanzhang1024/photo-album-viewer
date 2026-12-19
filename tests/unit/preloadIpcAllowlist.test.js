/** @jest-environment node */

const CHANNELS = require('../../src/common/ipc-channels');
const { setupMainProcess } = require('../helpers/mainProcessHarness');
const { sourceFiles, visitSource, resolveSource } = require('../helpers/repoSource');

const IPC_MODULE = 'src/ui/data/ipc.js';
const METHODS = ['invoke', 'send', 'on', 'once', 'removeListener'];
const ALLOWLISTS = ['INVOKE_CHANNELS', 'SEND_CHANNELS', 'LISTEN_CHANNELS'];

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
        const ipcImport = binding?.path.isImportSpecifier()
          && resolveSource(files, file, binding.path.parent.source.value) === IPC_MODULE
          ? binding.path.node.imported.name
          : undefined;
        const method = ipcImport === 'invoke' ? 'invoke'
          : ipcImport === 'subscribe' ? 'on'
            : memberName(callee.node);
        if (!METHODS.includes(method)) return;
        if (callee.isMemberExpression() || callee.isOptionalMemberExpression()) {
          if (!isElectronApi(callee.get('object'))) return;
          // Generic forwarders are checked at their imported call sites.
          if (file === IPC_MODULE && call.node.arguments[0]?.name === 'channel') return;
        }

        for (const channel of channelValues(call.get('arguments')[0] ?? {})) {
          calls.push({ method, throughSubscribe: ipcImport === 'subscribe', channel, location: `${file}:${call.node.loc.start.line}` });
        }
      }
    });
  }
  return calls;
}

function isRendererTarget(reference) {
  const node = reference.node;
  if (['webContents', 'sender', 'senderFrame'].includes(memberName(node))) return true;
  const binding = reference.isIdentifier() && reference.scope.getBinding(node.name);
  return binding?.constant && binding.path.isVariableDeclarator()
    && binding.path.node.start < node.start
    && isRendererTarget(binding.path.get('init'));
}

function mainEventCalls() {
  const events = [];
  const cosBroadcasts = [];
  let hasCosBroadcastOutlet = false;

  for (const file of sourceFiles('src/main')) {
    visitSource(file, {
      'CallExpression|OptionalCallExpression'(call) {
        const callee = call.get('callee');
        const channel = call.get('arguments')[0] ?? {};
        const location = `${file}:${call.node.loc.start.line}`;
        const collect = (target) => {
          for (const value of channelValues(channel)) target.push({ channel: value, location });
        };
        // Cos injects a broadcast callback; its callers supply the actual channel.
        if (file === 'src/main/services/CosLibraryIpc.js' && callee.isIdentifier({ name: 'broadcast' })) {
          collect(cosBroadcasts);
          return;
        }
        if (!['send', 'postMessage'].includes(memberName(callee.node))
          || !isRendererTarget(callee.get('object'))) return;

        const forwarder = call.getFunctionParent();
        const option = forwarder?.parentPath;
        if (option?.isObjectProperty() && option.node.key.name === 'broadcast'
          && option.parentPath.parentPath.isCallExpression()
          && option.parentPath.parentPath.node.callee.name === 'registerCosLibraryIpcHandlers'
          && forwarder.node.params[0]?.type === 'Identifier'
          && channel.node?.type === 'Identifier'
          && channel.scope.getBinding(channel.node.name)?.identifier === forwarder.node.params[0]) {
          hasCosBroadcastOutlet = true;
          return;
        }
        collect(events);
      }
    });
  }
  return hasCosBroadcastOutlet ? events.concat(cosBroadcasts) : events;
}

function preloadAllowlists() {
  const allowlists = new Map();
  visitSource('src/main/preload.js', {
    VariableDeclarator({ node }) {
      if (ALLOWLISTS.includes(node.id.name)) allowlists.set(node.id.name, node.init);
    }
  });
  return allowlists;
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
  delete global.window;
  jest.dontMock('electron');
  jest.dontMock('../../src/common/ipc-channels');
  jest.resetModules();
});

test('preload requires the shared channel module instead of starting with another table', () => {
  jest.doMock('../../src/common/ipc-channels', () => { throw new Error('shared channels unavailable'); });

  expect(loadPreload).toThrow('shared channels unavailable');
});

test('every renderer IPC call reaches Electron through the matching preload allowlist', async () => {
  const { api, ipcRenderer } = loadPreload();
  global.window = { electronAPI: api };
  const { invoke, subscribe } = require('../../src/ui/data/ipc');
  const payload = { contractVersion: 1 };
  const extra = 'second IPC argument';
  const rejected = [];
  const calls = rendererIpcCalls();
  expect(calls.map(({ method }) => method)).toEqual(expect.arrayContaining(['invoke', 'send', 'on']));
  for (const { method, throughSubscribe, channel, location } of calls) {
    ipcRenderer[method].mockClear();
    try {
      if (method === 'invoke') {
        const sentinel = { ok: true, channel };
        ipcRenderer.invoke.mockResolvedValueOnce(sentinel);
        const result = await invoke(channel, payload, extra);
        expect({ location, result }).toEqual({ location, result: sentinel });
      } else if (throughSubscribe) {
        subscribe(channel, () => {})();
      } else {
        api[method](channel, () => {});
      }
    } catch (error) {
      rejected.push(`${location}: ${error.message}`);
      continue;
    }
    if (method === 'invoke') {
      expect({ location, calls: ipcRenderer.invoke.mock.calls })
        .toEqual({ location, calls: [[channel, payload, extra]] });
    }
    if (typeof channel !== 'string' || ipcRenderer[method].mock.calls[0]?.[0] !== channel) {
      rejected.push(`${location}: unresolved or unforwarded ${method} channel ${channel}`);
    }
  }
  expect(rejected).toEqual([]);
});

test('all three preload allowlists opt in to individual shared channel constants', () => {
  const allowlists = preloadAllowlists();
  expect([...allowlists.keys()].sort()).toEqual([...ALLOWLISTS].sort());
  for (const init of allowlists.values()) {
    expect(init).toMatchObject({ type: 'NewExpression', callee: { name: 'Set' } });
    expect(init.arguments).toEqual([expect.objectContaining({ type: 'ArrayExpression' })]);
    for (const channel of init.arguments[0].elements) {
      expect(channel).toMatchObject({ type: 'MemberExpression', object: { name: 'CHANNELS' } });
      expect(Object.hasOwn(CHANNELS, memberName(channel))).toBe(true);
    }
  }
});

test('main event sends, renderer subscriptions and preload listen channels match', () => {
  const sends = mainEventCalls();
  const subscriptions = rendererIpcCalls().filter(({ method }) => ['on', 'once'].includes(method));
  const listeners = preloadAllowlists().get('LISTEN_CHANNELS').arguments[0].elements
    .map((node) => CHANNELS[memberName(node)]);
  const unresolved = sends.concat(subscriptions)
    .filter(({ channel }) => typeof channel !== 'string')
    .map(({ location }) => location);
  expect(unresolved).toEqual([]);
  const emitted = new Set(sends.map(({ channel }) => channel));
  const subscribed = new Set(subscriptions.map(({ channel }) => channel));
  expect(subscribed).toEqual(emitted);
  expect(new Set(listeners)).toEqual(emitted);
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

test('whole-set trash is an invoke-only preload channel', () => {
  const { api, ipcRenderer } = loadPreload();
  const payload = { setId: 'CS-one', locationId: 'location:one' };
  api.invoke(CHANNELS.COS_TRASH_SET, payload);
  expect(ipcRenderer.invoke).toHaveBeenCalledWith(CHANNELS.COS_TRASH_SET, payload);
  expect(() => api.send(CHANNELS.COS_TRASH_SET, payload)).toThrow(/Blocked IPC/);
  expect(() => api.on(CHANNELS.COS_TRASH_SET, () => {})).toThrow(/Blocked IPC/);
});

test.each([
  ['listWorks', 'cos-list-works'],
  ['listStyles', 'cos-list-styles']
])('%s reaches the matching invoke-only preload channel', async (method, channel) => {
  const { api, ipcRenderer } = loadPreload();
  global.window = { electronAPI: api };
  const cos = require('../../src/ui/data/cos');
  const options = { query: '搜索', limit: 1, offset: 2 };
  const page = { items: [], total: 0, snapshotRevision: 7 };
  ipcRenderer.invoke.mockResolvedValueOnce(page);

  await expect(cos[method](options)).resolves.toEqual(page);
  expect(ipcRenderer.invoke).toHaveBeenCalledWith(channel, options);
  expect(() => api.send(channel, options)).toThrow(/Blocked IPC/);
  expect(() => api.on(channel, () => {})).toThrow(/Blocked IPC/);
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
  ['CREATE_NEW_INSTANCE', 'create-new-instance'],
  ['CANCEL_THUMBNAILS', 'cancel-thumbnails'],
  ['COS_GET_SET_IMAGES', 'cos-get-set-images'],
  ['COS_SHOW_SET_IN_FOLDER', 'cos-show-set-in-folder']
])('keeps the %s invoke channel wire-compatible', (key, channel) => {
  const { api, ipcRenderer } = loadPreload();
  const payload = { contractVersion: 1 };
  expect(CHANNELS[key]).toBe(channel);
  api.invoke(channel, payload);
  expect(ipcRenderer.invoke).toHaveBeenCalledWith(channel, payload);
});
