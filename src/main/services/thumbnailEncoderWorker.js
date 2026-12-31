const sharp = require('sharp');

if (typeof sharp.concurrency === 'function') {
  sharp.concurrency(1);
}

process.parentPort.postMessage({ type: 'ready' });

process.parentPort.on('message', async (event) => {
  const { id, type, imagePath, tempPath, width, height, format, encodeOptions } = event?.data || {};
  if (type === 'ping') {
    process.parentPort.postMessage({ id, ok: true });
    return;
  }
  try {
    const pipeline = sharp(imagePath, { failOnError: false })
      .autoOrient()
      .resize({ width, height, fit: 'inside', withoutEnlargement: true });
    await pipeline[format === 'jpg' ? 'jpeg' : 'webp'](encodeOptions).toFile(tempPath);
    process.parentPort.postMessage({ id, ok: true });
  } catch (err) {
    process.parentPort.postMessage({
      id,
      ok: false,
      error: err?.message || String(err),
      code: err?.code || null
    });
  }
});
