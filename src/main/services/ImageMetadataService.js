const sharp = require('sharp');

// sharp returns an EXIF TIFF block, sometimes preceded by the APP1 signature.
// Read only the two directories needed for the info panel, never thumbnails or MakerNotes.
function readBasicExif(buffer) {
  if (!Buffer.isBuffer(buffer)) return {};
  const base = buffer.toString('ascii', 0, 6) === 'Exif\0\0' ? 6 : 0;
  const order = buffer.toString('ascii', base, base + 2);
  if (buffer.length < base + 8 || (order !== 'II' && order !== 'MM')) return {};
  const little = order === 'II';
  const short = offset => little ? buffer.readUInt16LE(offset) : buffer.readUInt16BE(offset);
  const long = offset => little ? buffer.readUInt32LE(offset) : buffer.readUInt32BE(offset);
  if (short(base + 2) !== 42) return {};

  function readDirectory(relativeOffset, tags) {
    const start = base + relativeOffset;
    if (relativeOffset < 8 || start + 2 > buffer.length) return {};
    const count = Math.min(short(start), Math.floor((buffer.length - start - 2) / 12));
    const values = {};
    for (let i = 0; i < count; i += 1) {
      const entry = start + 2 + i * 12;
      const name = tags[short(entry)];
      if (!name) continue;
      const type = short(entry + 2);
      const length = long(entry + 4);
      if (type === 2 && length > 0 && length <= 1024) {
        const text = length <= 4 ? entry + 8 : base + long(entry + 8);
        if (text + length <= buffer.length) {
          const value = buffer.toString('utf8', text, text + length).split('\0')[0].trim();
          if (value) values[name] = value;
        }
      } else if (length === 1) {
        const offset = base + long(entry + 8);
        if (type === 3) values[name] = short(entry + 8);
        if (type === 4) values[name] = long(entry + 8);
        if (type === 5 && offset >= base + 8 && offset + 8 <= buffer.length) {
          const numerator = long(offset);
          const denominator = long(offset + 4);
          if (denominator) values[name] = name === 'exposure' ? [numerator, denominator] : numerator / denominator;
        }
      }
    }
    return values;
  }

  const { camera, exifDirectory } = readDirectory(long(base + 4), {
    0x0110: 'camera', 0x8769: 'exifDirectory'
  });
  const exif = readDirectory(exifDirectory || 0, {
    0x829a: 'exposure', 0x829d: 'aperture', 0x8827: 'iso',
    0x9003: 'capturedAt', 0x920a: 'focalLength', 0xa434: 'lens'
  });
  return { camera, ...exif };
}

async function readImageMetadata(filePath) {
  const { width, height, format, space, orientation, exif } = await sharp(filePath).metadata();
  return { width, height, format, space, orientation, ...readBasicExif(exif) };
}

module.exports = { readImageMetadata };
