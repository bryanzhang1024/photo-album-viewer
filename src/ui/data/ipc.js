import CHANNELS from '../../common/ipc-channels';

/**
 * 新界面唯一的 IPC 入口。组件不允许直接调用 invoke，必须经过 data/ 里的模块。
 */
export function invoke(channel, ...args) {
  if (!window.electronAPI?.invoke) {
    return Promise.reject(new Error('IPC 不可用：请在 Electron 窗口里打开'));
  }
  return window.electronAPI.invoke(channel, ...args);
}

export function startImageDrag(paths) {
  window.electronAPI?.send?.(CHANNELS.DRAG_IMAGES, paths);
}

export function subscribe(channel, listener) {
  const api = window.electronAPI;
  const off = api?.on?.(channel, listener);
  return typeof off === 'function' ? off : () => api?.removeListener?.(channel, listener);
}

export { CHANNELS };
