/** @jest-environment node */
const { EventEmitter } = require('events');
const CHANNELS = require('../../../src/common/ipc-channels');
const { createDirectoryWatchHandler, createDirectoryWatchService } = require('../../../src/main/services/DirectoryWatchService');

function setup() {
  const watches = [];
  const fsWatch = jest.fn((path, options, change) => {
    const watcher = new EventEmitter();
    watcher.close = jest.fn();
    watches.push({ path, change, watcher });
    return watcher;
  });
  const getSource = jest.fn(async sourceId => ({ rootPath: '/' + sourceId }));
  const handler = createDirectoryWatchHandler({
    service: createDirectoryWatchService({ fsWatch, debounceMs: 10 }),
    getSource,
    approvePath: async () => true
  });
  const sender = new EventEmitter();
  sender.id = 1;
  sender.isDestroyed = jest.fn(() => false);
  sender.send = jest.fn();
  const watch = (paneId, generation, sourceId) => handler({ sender }, {
    contractVersion: 1, paneId, generation, ref: sourceId ? { sourceId, relativePath: '' } : null
  });
  return { watches, sender, getSource, watch };
}

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

test.each(['banana', 'downloads'])('releasing first pane keeps second live on %s', async second => {
  const { watches, sender, watch } = setup();
  await watch('first', 1, 'downloads');
  await watch('second', 2, second);
  await watch('first', 1);
  expect(watches[0].watcher.close).toHaveBeenCalledTimes(1);
  expect(watches[1].watcher.close).not.toHaveBeenCalled();
  watches[0].change();
  watches[1].change();
  jest.runOnlyPendingTimers();
  expect(sender.send.mock.calls).toEqual([[CHANNELS.DIRECTORY_CHANGED_V1, {
    paneId: 'second', generation: 2, sourceId: second, relativePath: ''
  }]]);
  sender.emit('destroyed');
  expect(watches[1].watcher.close).toHaveBeenCalledTimes(1);
});

test('a late path lookup and a stale release cannot overtake the next pane subscription', async () => {
  const { watches, getSource, watch } = setup();
  let finishLookup;
  getSource.mockReturnValueOnce(new Promise(resolve => { finishLookup = resolve; }));
  const slow = watch('first', 1, 'downloads');
  await watch('first', 3, 'banana');
  await watch('first', 1);
  finishLookup({ rootPath: '/downloads' });
  await expect(slow).resolves.toMatchObject({ stale: true });
  expect(watches.map(entry => entry.path)).toEqual(['/banana']);
  expect(watches[0].watcher.close).not.toHaveBeenCalled();
});

test('a disconnected watcher can be re-armed at the same path without touching its peer', async () => {
  const { watches, sender, watch } = setup();
  await watch('first', 1, 'downloads');
  await watch('second', 2, 'banana');
  watches[0].watcher.emit('error', new Error('volume detached'));
  expect(sender.send).toHaveBeenCalledWith(CHANNELS.DIRECTORY_CHANGED_V1,
    { paneId: 'first', generation: 1, sourceId: 'downloads', relativePath: '', disconnected: true });
  await watch('first', 1, 'downloads');
  expect(watches.map(entry => entry.path)).toEqual(['/downloads', '/banana', '/downloads']);
  expect(watches[1].watcher.close).not.toHaveBeenCalled();
});

test('a renderer reload releases both slots but same-document navigation does not', async () => {
  const { watches, sender, watch } = setup();
  await watch('first', 1, 'downloads');
  await watch('second', 2, 'banana');
  sender.emit('did-start-navigation', {}, 'file:///app#section', true, true);
  sender.emit('did-start-navigation', {}, 'file:///frame', false, false);
  expect(watches.every(entry => !entry.watcher.close.mock.calls.length)).toBe(true);
  sender.emit('did-start-navigation', {}, 'file:///app', false, true);
  expect(watches.every(entry => entry.watcher.close.mock.calls.length === 1)).toBe(true);
  await watch('first', 1, 'downloads');
  sender.emit('render-process-gone');
  expect(watches[2].watcher.close).toHaveBeenCalledTimes(1);
});
