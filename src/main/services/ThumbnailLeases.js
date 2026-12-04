const path = require('path');

function createThumbnailLeases(cancelPending) {
  const byPath = new Map();
  const watched = new WeakSet();

  async function run(sender, imagePath, generate) {
    const key = typeof imagePath === 'string' && path.isAbsolute(imagePath) ? path.normalize(imagePath) : null;
    if (!key || sender?.isDestroyed?.()) return null;
    const owner = sender?.id;
    if (owner === undefined) return generate(() => true);

    if (!watched.has(sender)) {
      watched.add(sender);
      const releaseAll = () => {
        cancelOwner(owner, byPath.keys()).catch(() => {});
      };
      sender.once?.('destroyed', releaseAll);
      sender.on?.('render-process-gone', releaseAll);
    }
    let owners = byPath.get(key);
    if (!owners) byPath.set(key, owners = new Map());
    const lease = owners.get(owner) || { count: 0 };
    owners.set(owner, lease);
    lease.count++;
    const isCurrent = () => owners.get(owner) === lease;
    try {
      return await generate(isCurrent);
    } finally {
      if (--lease.count === 0 && isCurrent()) {
        owners.delete(owner);
        if (!owners.size) byPath.delete(key);
      }
    }
  }

  async function cancelOwner(owner, imagePaths) {
    const released = [];
    const paths = new Set(imagePaths);
    for (const key of paths) {
      const owners = byPath.get(key);
      if (!owners?.delete(owner) || owners.size) continue;
      byPath.delete(key);
      released.push(key);
    }
    const result = released.length ? await cancelPending(released) : { cancelled: 0, inFlight: 0 };
    return { ...result, requested: paths.size };
  }

  return { run, cancel: (sender, imagePaths) => cancelOwner(sender?.id, imagePaths) };
}

module.exports = { createThumbnailLeases };
