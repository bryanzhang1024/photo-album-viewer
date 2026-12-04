const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { sourceIdsEqualV1 } = require('../../common/contracts/navigation-contract-v1');
const { collectAlbumPreviewPaths, getFavoriteCosSetId } = require('../../common/favorite-locator');
const {
  findUniqueLongestSourceRoot,
  getPortableRelativePath,
  isPortableRelativePath,
  resolvePortableRelativePath
} = require('../../common/path-codec');
const { IMAGE_EXTENSIONS } = require('./FolderCoverService');

const MAX_SAMPLES = 6;
const MAX_ALBUM_DIRECTORIES = 16;
const MAX_ALBUM_DEPTH = 3;
const MAX_HASH_ATTEMPTS = 36;
const MAX_COS_SET_METADATA_BYTES = 1024 * 1024;

function isLocalPath(location) {
  return typeof location === 'string' && path.isAbsolute(location) && !location.includes('\0');
}

function inferredMountRoot(location) {
  if (!isLocalPath(location)) return null;
  if (process.platform === 'win32') return path.parse(location).root;
  const macVolume = location.match(/^\/Volumes\/[^/]+(?=\/|$)/);
  if (macVolume) return macVolume[0];
  if (process.platform === 'linux') {
    const linuxVolume = location.match(/^\/(?:media|run\/media)\/[^/]+\/[^/]+(?=\/|$)/);
    if (linuxVolume) return linuxVolume[0];
  }
  return null;
}

function knownSourceRoots(sources) {
  return sources.filter((source) => isLocalPath(source?.rootPath));
}

function deepestRoot(location, roots) {
  return roots.filter((rootPath) => getPortableRelativePath(rootPath, location) !== null)
    .sort((left, right) => right.length - left.length)[0];
}

function describeFavoriteLocation(location, sources = []) {
  const roots = knownSourceRoots(sources);
  const registered = roots.filter((source) => typeof source.sourceId === 'string');
  const match = findUniqueLongestSourceRoot(registered, location);
  const rootPath = deepestRoot(location, [...roots.map((root) => root.rootPath), inferredMountRoot(location)]);
  return {
    path: location,
    ...(rootPath ? { rootPath } : {}),
    ...(match.status === 'resolved' ? {
      sourceId: match.source.sourceId,
      relativePath: match.relativePath
    } : {})
  };
}

async function probeFavoritePath(location, type) {
  if (!isLocalPath(location)) return { status: 'missing', reason: 'invalid-location' };

  try {
    const stats = await fs.promises.stat(location);
    const correctType = type === 'file' ? stats.isFile() : stats.isDirectory();
    if (!correctType) return { status: 'missing', reason: 'wrong-type' };
    const mode = fs.constants.R_OK | (type === 'directory' ? fs.constants.X_OK : 0);
    await fs.promises.access(location, mode);
    return { status: 'available', stats };
  } catch (error) {
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') {
      return { status: 'missing', reason: 'not-found' };
    }
    return { status: 'offline', reason: 'unreadable' };
  }
}

function objectEvidence(stats, type) {
  return { type, dev: stats.dev, ino: stats.ino, birthtimeMs: stats.birthtimeMs };
}

function sameObject(identity, stats, type) {
  return identity?.type === type && Number.isSafeInteger(identity.dev)
    && Number.isSafeInteger(identity.ino) && identity.ino > 0
    && Number.isFinite(identity.birthtimeMs) && identity.birthtimeMs > 0
    && identity.dev === stats.dev && identity.ino === stats.ino
    && identity.birthtimeMs === stats.birthtimeMs;
}

function sameFileSnapshot(left, right) {
  return left.dev === right.dev && left.ino === right.ino
    && left.birthtimeMs === right.birthtimeMs && left.size === right.size
    && left.mtimeMs === right.mtimeMs && left.ctimeMs === right.ctimeMs;
}

async function fingerprintFile(location, expectedStats) {
  if (!isLocalPath(location)) return null;
  let file;
  try {
    // Nonblocking open avoids hanging if a file turns into a FIFO between the
    // path probe and open. The handle must still name a regular file.
    file = await fs.promises.open(location, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK);
    const before = await file.stat();
    if (!before.isFile() || (expectedStats && !sameFileSnapshot(before, expectedStats))) return null;
    const hash = crypto.createHash('sha256');
    for await (const chunk of file.createReadStream({ autoClose: false })) hash.update(chunk);
    const after = await fs.promises.stat(location);
    if (!after.isFile() || !sameFileSnapshot(before, after)) return null;
    return { sha256: hash.digest('hex'), size: before.size };
  } catch (_error) {
    return null;
  } finally {
    if (file) await file.close().catch(() => undefined);
  }
}

async function fingerprintContainedFile(directory, relativePath) {
  if (!relativePath || !isPortableRelativePath(relativePath)) return null;
  try {
    const root = await fs.promises.realpath(directory);
    const candidate = resolvePortableRelativePath(root, relativePath);
    const realCandidate = await fs.promises.realpath(candidate);
    if (!getPortableRelativePath(root, realCandidate)) return null;
    const fingerprint = await fingerprintFile(realCandidate);
    return fingerprint && await fs.promises.realpath(candidate) === realCandidate ? fingerprint : null;
  } catch (_error) {
    return null;
  }
}

async function readFavoriteCosSetId(directory) {
  if (!isLocalPath(directory)) return null;
  const filename = path.join(directory, 'cosset.json');
  let file;
  try {
    const before = await fs.promises.lstat(filename);
    if (!before.isFile() || before.size > MAX_COS_SET_METADATA_BYTES) return null;
    file = await fs.promises.open(filename, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK | fs.constants.O_NOFOLLOW);
    const opened = await file.stat();
    if (!opened.isFile() || !sameFileSnapshot(before, opened)) return null;
    const buffer = Buffer.alloc(before.size + 1);
    const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
    if (bytesRead !== before.size || !sameFileSnapshot(before, await fs.promises.lstat(filename))) return null;
    const metadata = JSON.parse(buffer.toString('utf8', 0, bytesRead));
    return metadata?.schema === 'cosset/1' ? getFavoriteCosSetId({ cosSetId: metadata.id }) : null;
  } catch (_error) {
    return null;
  } finally {
    if (file) await file.close().catch(() => undefined);
  }
}

function legacySizeConflicts(item, stats) {
  // Older renderers use zero as the sentinel for an unknown file size.
  return Number.isFinite(item.size) && item.size > 0 && item.size !== stats.size;
}

async function verifyEvidence(item, location, stats, type) {
  const identity = item.identity?.schemaVersion === 1 ? item.identity : null;
  const cosSetId = type === 'directory' && (getFavoriteCosSetId(item) || getFavoriteCosSetId(identity));
  const observedCosSetId = cosSetId ? await readFavoriteCosSetId(location) : null;
  if (observedCosSetId && observedCosSetId !== cosSetId) return 'conflict';
  if (!identity) {
    if (type === 'file' && legacySizeConflicts(item, stats)) return 'conflict';
    return observedCosSetId ? 'content' : 'compatible';
  }
  if (identity.type !== type) return 'conflict';
  const originalObject = sameObject(identity, stats, type);
  const continuous = originalObject || sameObject(identity.location, stats, type);

  if (type === 'file') {
    if (!identity.sha256) return continuous ? 'continuous' : 'conflict';
    if (identity.size !== stats.size) return 'conflict';
    // Coarse timestamps are not sufficient to exclude equal-size overwrites.
    if (originalObject && Number.isFinite(identity.ctimeMs) && !Number.isInteger(identity.ctimeMs)
      && identity.ctimeMs === stats.ctimeMs && identity.mtimeMs === stats.mtimeMs) return 'continuous';
    const fingerprint = await fingerprintFile(location, stats);
    if (!fingerprint) return 'unreadable';
    if (fingerprint.sha256 !== identity.sha256) return 'conflict';
    return continuous ? 'continuous' : 'content';
  }

  if (continuous) return 'continuous';
  if (observedCosSetId) return 'content';
  const samples = Array.isArray(identity.samples) ? identity.samples.slice(0, MAX_SAMPLES) : [];
  if (samples.length > 0) {
    for (const sample of samples) {
      const fingerprint = await fingerprintContainedFile(location, sample?.relativePath);
      if (fingerprint?.sha256 !== sample?.sha256 || fingerprint?.size !== sample?.size) return 'conflict';
    }
    if (samples.length >= 2) return 'content';
  }

  // A remount can assign a new dev. Existing paths on that volume remain
  // usable, but the changed dev cannot verify a move to another location.
  const isLastLocation = getPortableRelativePath(identity.location?.path, location) === '';
  return isLastLocation && identity.dev !== stats.dev ? 'compatible' : 'conflict';
}

async function matchesTrashedFile(item, location, stats) {
  const evidence = await verifyEvidence(item, location, stats, 'file');
  return evidence !== 'conflict' && evidence !== 'unreadable';
}

function possibleLocations(item, sources) {
  const source = sources.find((entry) => sourceIdsEqualV1(entry.sourceId, item.sourceId));
  const locations = [];
  if (source && isPortableRelativePath(item.relativePath)) {
    locations.push({
      path: resolvePortableRelativePath(source.rootPath, item.relativePath),
      sourceRoot: source.rootPath,
      materialized: true
    });
  }
  if (isLocalPath(item.path) && !locations.some((entry) => getPortableRelativePath(entry.path, item.path) === '')) {
    locations.push({ path: item.path, materialized: false });
  }
  return locations;
}

async function inspectLocation(item, location, type, sources) {
  const hints = [
    location.sourceRoot,
    item.identity?.location?.rootPath,
    inferredMountRoot(location.path),
    ...sources.map((source) => source.rootPath)
  ];
  const root = deepestRoot(location.path, hints);
  if (root) {
    const rootState = await probeFavoritePath(root, 'directory');
    if (rootState.status !== 'available') {
      return { ...location, status: 'offline', reason: rootState.reason === 'unreadable' ? 'unreadable' : 'volume-unavailable' };
    }
  }

  const result = await probeFavoritePath(location.path, type);
  if (result.status !== 'available') return { ...location, ...result };
  const evidence = await verifyEvidence(item, location.path, result.stats, type);
  if (evidence === 'unreadable') return { ...location, status: 'offline', reason: 'unreadable' };
  if (evidence === 'conflict') return { ...location, status: 'missing', reason: 'identity-conflict' };
  return { ...location, ...result, evidence };
}

function chooseVerifiedLocation(available, type) {
  if (available.length === 1) return available[0];
  if (available.length < 2) return null;
  const [left, right] = available;
  if (sameObject(objectEvidence(left.stats, type), right.stats, type)) return left;
  const continuous = available.filter((entry) => entry.evidence === 'continuous');
  if (continuous.length === 1) return continuous[0];
  const verified = available.filter((entry) => entry.evidence === 'content');
  return verified.length === 1 ? verified[0] : null;
}

async function inspectFavoriteDetails(collection, item, sources) {
  const type = collection === 'images' ? 'file' : 'directory';
  const roots = knownSourceRoots(sources);
  const locations = possibleLocations(item, roots);
  const checked = [];
  for (const location of locations) checked.push(await inspectLocation(item, location, type, roots));
  const available = checked.filter((entry) => entry.status === 'available');
  const selected = chooseVerifiedLocation(available, type);

  if (selected) {
    const reason = locations.length < 2 ? 'readable'
      : selected.materialized ? 'materialized-location' : 'legacy-location';
    return {
      status: 'available',
      path: selected.path,
      reason,
      stats: selected.stats,
      canBackfill: !selected.materialized || !isLocalPath(item.path)
        || getPortableRelativePath(item.path, selected.path) === ''
        || selected.evidence !== 'compatible'
    };
  }

  const inactive = checked.find((entry) => entry.status === 'offline');
  const problem = checked.find((entry) => entry.reason === 'identity-conflict') || checked[0];
  if (available.length > 1) return { status: 'missing', path: item.path, reason: 'location-conflict' };
  if (inactive) return { status: inactive.status, path: inactive.path, reason: inactive.reason };
  return { status: 'missing', path: problem?.path || item.path, reason: problem?.reason || 'invalid-location' };
}

async function inspectFavorite(collection, item, sources = []) {
  const { status, path: location, reason } = await inspectFavoriteDetails(collection, item, sources);
  return { status, path: location, reason };
}

async function readableEntries(directory) {
  try {
    const entries = await fs.promises.readdir(directory, { withFileTypes: true });
    return entries.filter((entry) => !entry.name.startsWith('.') && isPortableRelativePath(entry.name)
      && (entry.isDirectory() || entry.isFile()))
      .sort((left, right) => left.name.localeCompare(right.name, 'zh-Hans-CN', { numeric: true }));
  } catch (_error) {
    return [];
  }
}

function spread(items, limit) {
  const count = Math.min(items.length, limit);
  return Array.from({ length: count }, (_, index) => (
    items[Math.floor((index + 0.5) * items.length / count)]
  ));
}

function collectCoverPaths(item, location) {
  const covers = Array.isArray(item.previewRelativePaths) ? [...item.previewRelativePaths] : [];
  for (const filename of collectAlbumPreviewPaths(item)) {
    covers.push(getPortableRelativePath(item.path, filename), getPortableRelativePath(location, filename));
  }
  return new Set(covers.filter((relativePath) => relativePath && isPortableRelativePath(relativePath)));
}

async function sampleAlbum(item, location) {
  const covers = collectCoverPaths(item, location);
  const queue = [{ relative: '', absolute: location, depth: 0 }];
  const images = [];
  for (let index = 0; index < queue.length; index += 1) {
    const current = queue[index];
    const childDirectories = [];
    for (const entry of await readableEntries(current.absolute)) {
      const relative = current.relative ? `${current.relative}/${entry.name}` : entry.name;
      if (entry.isDirectory() && current.depth < MAX_ALBUM_DEPTH) {
        childDirectories.push({ relative, absolute: path.join(current.absolute, entry.name), depth: current.depth + 1 });
      } else if (entry.isFile() && !covers.has(relative) && isImageName(entry.name)) {
        images.push(relative);
      }
    }
    queue.push(...spread(childDirectories, MAX_ALBUM_DIRECTORIES - queue.length));
  }

  const samples = [];
  const uniqueHashes = new Set();
  const order = new Set([...spread(images, MAX_SAMPLES), ...spread(images, MAX_HASH_ATTEMPTS)]);
  for (const relativePath of [...order].slice(0, MAX_HASH_ATTEMPTS)) {
    const fingerprint = await fingerprintContainedFile(location, relativePath);
    if (fingerprint && !uniqueHashes.has(fingerprint.sha256)) {
      samples.push({ relativePath, ...fingerprint });
      uniqueHashes.add(fingerprint.sha256);
      if (samples.length >= MAX_SAMPLES) break;
    }
  }
  return samples;
}

function isImageName(name) {
  const extension = path.extname(name).toLowerCase();
  return IMAGE_EXTENSIONS.has(extension) || extension === '.jfif';
}

async function sampleChildren(location) {
  const children = [];
  for (const entry of spread(await readableEntries(location), MAX_SAMPLES)) {
    const type = entry.isDirectory() ? 'directory' : 'file';
    const child = await probeFavoritePath(path.join(location, entry.name), type);
    if (child.status !== 'available') continue;
    children.push({ name: entry.name, type, ...(type === 'file' ? { size: child.stats.size } : {}) });
  }
  return children;
}

function imageAlbumLocation(item, imagePath) {
  const relative = getPortableRelativePath(item.albumPath, item.path);
  if (relative) {
    let candidate = imagePath;
    for (const _segment of relative.split('/')) candidate = path.dirname(candidate);
    if (getPortableRelativePath(candidate, imagePath) === relative) return candidate;
  }
  return path.dirname(imagePath);
}

async function captureFavoriteIdentity(collection, item, sources = []) {
  const checked = await inspectFavoriteDetails(collection, item, sources);
  if (checked.status !== 'available' || !checked.canBackfill) return null;
  const { path: location, stats } = checked;
  const type = collection === 'images' ? 'file' : 'directory';
  const cosSetId = getFavoriteCosSetId(item);
  const identity = {
    schemaVersion: 1,
    ...objectEvidence(stats, type),
    location: describeFavoriteLocation(location, sources),
    ...(cosSetId ? { cosSetId } : {})
  };

  if (collection === 'images') {
    if (legacySizeConflicts(item, stats)) return null;
    const fingerprint = await fingerprintFile(location, stats);
    if (!fingerprint) return null;
    const albumPath = imageAlbumLocation(item, location);
    const album = await probeFavoritePath(albumPath, 'directory');
    return {
      ...identity,
      ...fingerprint,
      ctimeMs: stats.ctimeMs,
      mtimeMs: stats.mtimeMs,
      albumLocation: {
        ...describeFavoriteLocation(albumPath, sources),
        ...(album.status === 'available' ? objectEvidence(album.stats, 'directory') : {})
      },
      albumRelativePath: getPortableRelativePath(albumPath, location)
    };
  }

  const sampleField = collection === 'albums'
    ? { samples: await sampleAlbum(item, location) }
    : { children: await sampleChildren(location) };
  const after = await probeFavoritePath(location, 'directory');
  if (after.status !== 'available' || !sameFileSnapshot(stats, after.stats)) return null;
  return { ...identity, ...sampleField };
}

module.exports = {
  captureFavoriteIdentity,
  describeFavoriteLocation,
  fingerprintContainedFile,
  fingerprintFile,
  inspectFavorite,
  matchesTrashedFile,
  probeFavoritePath,
  readFavoriteCosSetId,
  sameFileSnapshot,
  sameObject
};
