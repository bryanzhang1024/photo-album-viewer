import { invoke, CHANNELS } from './ipc';

/** Only an explicit acceptance from the window's native sheet permits the action. */
export async function confirmAction(message, { detail, confirmLabel } = {}) {
  return (await invoke(CHANNELS.CONFIRM_DIALOG, { message, detail, confirmLabel })) === true;
}
