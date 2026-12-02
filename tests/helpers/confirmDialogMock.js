import CHANNELS from '../../src/common/ipc-channels';

export function mockConfirmDialog() {
  const invoke = window.electronAPI.invoke;
  const implementation = invoke.getMockImplementation?.() || invoke;
  const confirm = jest.fn();
  const withConfirmation = (channel, ...args) => (
    channel === CHANNELS.CONFIRM_DIALOG ? confirm(...args) : implementation(channel, ...args)
  );
  if (invoke.mockImplementation) invoke.mockImplementation(withConfirmation);
  else window.electronAPI.invoke = withConfirmation;
  return confirm;
}
