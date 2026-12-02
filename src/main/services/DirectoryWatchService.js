const fs = require('fs');

/**
 * 目录监听：一个窗口同一时间只监听一个文件夹（当前浏览的目录）。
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
    const notify = () => {
      try {
        entry.onChange(directoryPath);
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
        // Re-read the directory so the page can show its existing retry state.
        notify();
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

module.exports = { createDirectoryWatchService };
