const fs = require('fs');
const CHANNELS = require('../../common/ipc-channels');
const { resolvePortableRelativePath } = require('../../common/path-codec');

/**
 * 目录监听：按订阅键管理文件夹监听。
 * 文件增删改名后合并成一次回调，避免连续事件让界面反复重扫。
 */
function createDirectoryWatchService({
  fsWatch = fs.watch,
  debounceMs = 400,
  logger = console
} = {}) {
  const watchers = new Map();

  function closeEntry(key, expectedEntry = null) {
    const entry = watchers.get(key);
    if (!entry) return;
    if (expectedEntry && entry !== expectedEntry) return;
    watchers.delete(key);
    if (entry.timer) clearTimeout(entry.timer);
    try {
      entry.watcher.close();
    } catch (_error) {
      // 已经关闭时忽略
    }
  }

  function close(key) {
    closeEntry(key, null);
  }

  function watch(key, directoryPath, onChange) {
    const previous = watchers.get(key);
    if (previous?.directoryPath === directoryPath) {
      previous.onChange = onChange;
      return true;
    }
    close(key);
    const entry = { directoryPath, onChange, watcher: null, timer: null };
    const notify = (disconnected = false) => {
      try {
        if (disconnected) entry.onChange(directoryPath, { disconnected: true });
        else entry.onChange(directoryPath);
      } catch (error) {
        logger.warn('[Watch] 刷新回调失败:', error?.message || error);
      }
    };
    try {
      const watcher = fsWatch(directoryPath, { persistent: false }, () => {
        if (watchers.get(key) !== entry) return;
        if (entry.timer) clearTimeout(entry.timer);
        entry.timer = setTimeout(() => {
          if (watchers.get(key) !== entry) return;
          entry.timer = null;
          notify();
        }, debounceMs);
      });
      entry.watcher = watcher;
      watchers.set(key, entry);
      const disconnected = () => {
        if (watchers.get(key) !== entry) return;
        closeEntry(key, entry);
        // Re-read the directory so the pane can recover when the volume returns.
        notify(true);
      };
      watcher.on?.('error', disconnected);
      watcher.on?.('close', disconnected);
      return true;
    } catch (error) {
      logger.warn('[Watch] 无法监听目录:', directoryPath, error?.message || error);
      return false;
    }
  }

  function closeAll() {
    for (const key of Array.from(watchers.keys())) close(key);
  }

  return { watch, close, closeAll };
}

/**
 * Each sender owns at most two subscriptions. An async path lookup commits only
 * if its request still belongs to that slot, and release checks the visit token.
 */
function createDirectoryWatchHandler({ service, getSource, approvePath }) {
  const senders = new WeakMap();
  return async (event, request) => {
    const sender = event.sender;
    const { contractVersion, paneId, generation, ref } = request || {};
    if (contractVersion !== 1 || !['first', 'second'].includes(paneId)
      || !Number.isSafeInteger(generation) || generation < 1) {
      return { ok: false, error: '无效的目录监听请求' };
    }
    if (sender.isDestroyed()) return { ok: true, watching: false, stale: true };
    const key = `wc:${sender.id}:${paneId}`;
    let slots = senders.get(sender);
    if (!slots && ref) {
      slots = new Map();
      senders.set(sender, slots);
      const releaseAll = () => {
        for (const slot of slots.keys()) service.close(slot);
        slots.clear();
      };
      sender.on('did-start-navigation', (_event, _url, isInPlace, isMainFrame) => {
        if (isMainFrame && !isInPlace) releaseAll();
      });
      sender.on('render-process-gone', releaseAll);
      sender.once('destroyed', () => {
        releaseAll();
        senders.delete(sender);
      });
    }
    const previous = slots?.get(key);
    if (!ref) {
      if (previous?.generation === generation) {
        slots.delete(key);
        service.close(key);
      }
      return { ok: true, watching: false };
    }
    if (previous && previous.generation !== generation) service.close(key);
    const visit = { generation };
    slots.set(key, visit);
    const isCurrent = () => !sender.isDestroyed() && slots.get(key) === visit;
    try {
      const source = await getSource(ref.sourceId);
      if (!isCurrent()) return { ok: true, watching: false, stale: true };
      if (!source) {
        service.close(key);
        return { ok: false, error: '来源不存在' };
      }
      const absolutePath = resolvePortableRelativePath(source.rootPath, ref.relativePath);
      const allowed = await approvePath(absolutePath);
      if (!isCurrent()) return { ok: true, watching: false, stale: true };
      if (!allowed) {
        service.close(key);
        return { ok: false, error: '路径不在已授权目录范围内' };
      }
      const changedRef = { sourceId: ref.sourceId, relativePath: ref.relativePath, paneId, generation };
      const started = service.watch(key, absolutePath, (_path, status) => {
        // A same-visit recheck can be pending while the already-authorized
        // watcher is still live. It still owns events until release/replacement.
        if (!sender.isDestroyed() && slots.get(key)?.generation === generation) {
          sender.send(CHANNELS.DIRECTORY_CHANGED_V1, { ...changedRef, ...status });
        }
      });
      return { ok: started, watching: started };
    } catch (error) {
      if (isCurrent()) service.close(key);
      return { ok: false, error: error?.message || '监听目录失败' };
    }
  };
}

module.exports = { createDirectoryWatchService, createDirectoryWatchHandler };
