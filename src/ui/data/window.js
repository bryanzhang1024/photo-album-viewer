import { CHANNELS, invoke } from './ipc';

export function toggleWindowFullscreen() {
  return invoke(CHANNELS.TOGGLE_WINDOW_FULLSCREEN).catch(() => {});
}
