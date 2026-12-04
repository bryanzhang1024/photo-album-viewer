import { act } from '@testing-library/react';

export const testImageUrl = path => `local-image-protocol://${encodeURIComponent(path)}`;

export function mockOrientationProbes(dimensions = {}) {
  const pending = new Map();
  const prototype = HTMLImageElement.prototype;
  const imageName = image => decodeURIComponent(image.src).split('/').at(-1);
  const previousDecode = Object.getOwnPropertyDescriptor(prototype, 'decode');
  Object.defineProperty(prototype, 'decode', {
    configurable: true,
    value() {
      const name = imageName(this);
      return new Promise(resolve => pending.set(name, resolve));
    }
  });
  const width = jest.spyOn(prototype, 'naturalWidth', 'get').mockImplementation(function () {
    return (dimensions[imageName(this)] || [800, 1200])[0];
  });
  const height = jest.spyOn(prototype, 'naturalHeight', 'get').mockImplementation(function () {
    return (dimensions[imageName(this)] || [800, 1200])[1];
  });
  return {
    complete: (...names) => act(async () => names.forEach(name => {
      pending.get(name)?.();
      pending.delete(name);
    })),
    restore: () => {
      if (previousDecode) Object.defineProperty(prototype, 'decode', previousDecode);
      else delete prototype.decode;
      width.mockRestore();
      height.mockRestore();
    }
  };
}
