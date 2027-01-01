const { app, nativeImage, utilityProcess } = require('electron');
const path = require('path');
const os = require('os');
const fs = require('fs');
const { promisify } = require('util');
const sharp = require('sharp');
const crypto = require('crypto');

const mkdir = promisify(fs.mkdir);
const unlink = promisify(fs.unlink);
const writeFile = promisify(fs.writeFile);
const rename = promisify(fs.rename);
const openFile = promisify(fs.open);
const readFileHandle = promisify(fs.read);
const closeFile = promisify(fs.close);
let atomicTempSeq = 0;

class ThumbnailEncoderPool {
  constructor() {
    this.child = null;
    this.childReady = false;
    this.disabled = false;
    this.readyPromise = null;
    this.pending = new Map();
    this.nextId = 0;
  }

  canUseWorker() {
    return !this.disabled
      && process.env.PAV_DISABLE_THUMB_WORKER !== '1'
      && typeof utilityProcess?.fork === 'function';
  }

  fallbackEncode(payload) {
    if (!process.versions?.electron && typeof sharp.concurrency === 'function') {
      sharp.concurrency(1);
    }
    return sharp(payload.imagePath, { failOnError: false })
      .autoOrient()
      .resize({ width: payload.width, height: payload.height, fit: 'inside', withoutEnlargement: true })
      [payload.format === 'jpg' ? 'jpeg' : 'webp'](payload.encodeOptions)
      .toFile(payload.tempPath);
  }

  ensureChild() {
    if (this.child) return this.child;
    const poolSize = Math.max(12, Math.min(16, os.cpus().length + 4));
    const child = utilityProcess.fork(path.join(__dirname, 'thumbnailEncoderWorker.js'), [], {
      env: { ...process.env, UV_THREADPOOL_SIZE: String(poolSize) }
    });
    this.childReady = false;
    let resolveReady;
    let rejectReady;
    this.readyPromise = new Promise((resolve, reject) => {
      resolveReady = resolve;
      rejectReady = reject;
    });
    this.readyPromise.catch(() => {});
    const failActiveChild = (error) => {
      if (this.child !== child) return;
      if (!this.childReady) {
        this.disabled = true;
      }
      this.child = null;
      this.childReady = false;
      this.readyPromise = null;
      rejectReady?.(error);
      for (const pending of this.pending.values()) pending.reject(error);
      this.pending.clear();
    };
    child.on('error', (error) => {
      failActiveChild(error);
    });
    child.on('message', (event) => {
      if (this.child !== child) return;
      if (event?.type === 'ready') {
        this.childReady = true;
        resolveReady?.(true);
        return;
      }
      const pending = this.pending.get(event?.id);
      if (!pending) return;
      this.pending.delete(event.id);
      if (event.ok) pending.resolve();
      else {
        const error = new Error(event.error || '缩略图编码失败');
        if (event.code) error.code = event.code;
        pending.reject(error);
      }
    });
    child.on('exit', (code, signal) => {
      const error = new Error(`缩略图编码子进程退出 (${code ?? 'unknown'}${signal ? `, ${signal}` : ''})`);
      failActiveChild(error);
    });
    this.child = child;
    return child;
  }

  async prewarm() {
    if (!this.canUseWorker()) return false;
    try {
      this.ensureChild();
    } catch {
      this.child = null;
      this.childReady = false;
      this.readyPromise = null;
      return false;
    }
    if (!this.readyPromise) return false;
    let timer;
    const timeout = new Promise((resolve) => {
      timer = setTimeout(() => resolve(false), 2000);
      timer.unref?.();
    });
    return Promise.race([this.readyPromise, timeout])
      .then(Boolean, () => false)
      .finally(() => clearTimeout(timer));
  }

  encode(payload) {
    if (!this.canUseWorker()) return this.fallbackEncode(payload);
    let child;
    try {
      child = this.ensureChild();
    } catch (error) {
      this.child = null;
      this.childReady = false;
      this.readyPromise = null;
      return this.fallbackEncode(payload);
    }
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      try {
        child.postMessage({ id, ...payload });
      } catch (error) {
        this.pending.delete(id);
        if (this.child === child) {
          this.child = null;
          this.childReady = false;
          this.readyPromise = null;
        }
        try { child.kill(); } catch {}
        reject(error);
      }
    });
  }

  dispose() {
    const child = this.child;
    this.child = null;
    this.childReady = false;
    this.readyPromise = null;
    if (!child) return;
    const error = new Error('缩略图编码子进程已关闭');
    for (const pending of this.pending.values()) pending.reject(error);
    this.pending.clear();
    try { child.kill(); } catch {}
  }

  shutdown() { this.dispose(); }
}

const thumbnailEncoderPool = new ThumbnailEncoderPool();

// 文件头长度：JPEG/PNG/GIF/BMP/WEBP/TIFF 用前 4 字节即可判定，
// ISO-BMFF 系（HEIC/HEIF/AVIF）需要看到 offset 8 起的 brand，故取 16。
const HEADER_PROBE_BYTES = 16;

/**
 * 判断文件头是否属于已知图片容器。
 *
 * 这是「别把文件图标当缩略图缓存」的真正闸门：扩展名完全不可信，
 * 而 app.getFileIcon 在 Electron 27 的 macOS 上返回 0x0（isEmpty() 仍为
 * false），无法用来比对图标，所以必须自己确认源文件是不是图片。
 */
function looksLikeImageHeader(buffer) {
  // BMP 只需要 2 字节即可判定，所以这里只挡空/单字节输入；
  // 各分支自身按需检查长度。
  if (!buffer || buffer.length < 2) {
    return false;
  }

  // JPEG / JFIF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return true;
  }
  // PNG
  if (buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) {
    return true;
  }
  // GIF87a / GIF89a
  if (buffer[0] === 0x47 && buffer[1] === 0x49 && buffer[2] === 0x46 && buffer[3] === 0x38) {
    return true;
  }
  // BMP
  if (buffer[0] === 0x42 && buffer[1] === 0x4d) {
    return true;
  }
  // WebP: 'RIFF' + 4 字节长度 + 'WEBP'
  if (
    buffer.length >= 12 &&
    buffer[0] === 0x52 && buffer[1] === 0x49 && buffer[2] === 0x46 && buffer[3] === 0x46 &&
    buffer[8] === 0x57 && buffer[9] === 0x45 && buffer[10] === 0x42 && buffer[11] === 0x50
  ) {
    return true;
  }
  // TIFF（小端 II*\0 与大端 MM\0*）
  if (
    (buffer[0] === 0x49 && buffer[1] === 0x49 && buffer[2] === 0x2a) ||
    (buffer[0] === 0x4d && buffer[1] === 0x4d && buffer[2] === 0x00 && buffer[3] === 0x2a)
  ) {
    return true;
  }
  // ISO-BMFF: 4 字节长度 + 'ftyp' + brand
  if (buffer.length >= 12 &&
    buffer[4] === 0x66 && buffer[5] === 0x74 && buffer[6] === 0x79 && buffer[7] === 0x70) {
    const brand = String.fromCharCode(buffer[8], buffer[9], buffer[10], buffer[11]).toLowerCase();
    if (['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'mif1', 'msf1', 'avif', 'avis'].includes(brand)) {
      return true;
    }
  }

  return false;
}

const FULL_PREVIEW_DIRNAME = 'full-preview';
const CLEANUP_MARKER = '.last-cleanup';
const CLEANUP_INTERVAL_MS = 24 * 60 * 60 * 1000;
const IDLE_CLEANUP_DELAY_MS = 45 * 1000;
const THUMBNAIL_CACHE_DIR = path.join(app.getPath('userData'), 'thumbnail-cache');

// 队列优先级：可见图块先于屏外前瞻，避免前瞻挤占用户正在看的内容
const PRIORITY_VISIBLE = 0;
const PRIORITY_PREFETCH = 1;
const PRIORITY_LEVEL_COUNT = 2;

// 队列等待时间只作观测用途，保留最近若干个样本
const QUEUE_WAIT_SAMPLE_SIZE = 200;

// 单个任务的硬上限。超过就认定底层调用卡死，强制释放并发位。
// 实测 Electron 的原生缩略图 API 可以永久不返回（曾整进程 22 分钟 0% CPU）。
const DEFAULT_TASK_TIMEOUT_MS = 30000;

// 原生缩略图与文件图标 API 的单次调用上限。这两条路实测可能耗时数秒，
// 超时后立刻放弃并回退，不让降级路径拖住整个队列。
const DEFAULT_NATIVE_CALL_TIMEOUT_MS = 3000;

// WebP 编码参数。
//
// effort 是编码耗时的主控项：低 effort 优先保证缩略图冷加载速度，
// 同一 quality 下输出体积差异很小。
// quality 决定量化表、直接影响观感，保持 80 不变。
const DEFAULT_WEBP_OPTIONS = { quality: 80, effort: 1 };
const DEFAULT_JPEG_OPTIONS = { quality: 84, mozjpeg: false, chromaSubsampling: '4:2:0' };

function isJpegSourcePath(imagePath) {
  const extension = typeof imagePath === 'string' ? path.extname(imagePath).toLowerCase() : '';
  return extension === '.jpg' || extension === '.jpeg';
}

function getDefaultMaxWorkers() {
  return Math.max(2, Math.min(10, os.cpus().length));
}

function createDeferred() {
  let resolve;
  const promise = new Promise((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

/**
 * 给可能永不 settle 的 Promise 加超时，超时以 null 结束竞争。
 *
 * 原始任务不会被中断（libvips 与原生 API 都无法中断），它会继续在后台跑完，
 * 但结果被丢弃。Promise.race 已为原始 Promise 挂上处理函数，因此它之后
 * 失败也不会产生 unhandled rejection。
 */
function withTimeout(promise, timeoutMs, onTimeout) {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    return promise;
  }

  let timer = null;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => {
      if (typeof onTimeout === 'function') {
        onTimeout();
      }
      resolve(null);
    }, timeoutMs);
    if (typeof timer.unref === 'function') {
      timer.unref();
    }
  });

  return Promise.race([promise, timeout]).finally(() => {
    if (timer) {
      clearTimeout(timer);
    }
  });
}

/**
 * ThumbnailService - 缩略图生成服务
 *
 * Linus式设计:
 * - 初始化时检查目录，避免重复检查
 * - 并发控制，最多 MAX_WORKERS 个解码任务，由调度器统一派发
 * - 双档优先级队列：可见图块优先于屏外前瞻
 * - 支持取消尚未开始的排队任务
 * - 请求去重，相同请求合并
 * - 自动清理，7天TTL + 2GB限制
 */
class ThumbnailService {
  constructor() {
    this.cacheDir = THUMBNAIL_CACHE_DIR;
    this.cacheDirReady = false;
    this.cacheDirError = null;
    this.cacheDirSetup = null;
    this.cacheGeneration = 0;
    this.cacheClear = null;
    this.cacheMutations = new Map();
    this.idleCleanupTimer = null;
    this.pendingTasks = new Map(); // key -> task，用于请求去重
    this.pendingByPath = new Map(); // imagePath -> Set<key>，用于按路径取消
    this.repairedCacheUrls = new Map();
    this.repairSequence = 0;
    this.priorityQueues = Array.from({ length: PRIORITY_LEVEL_COUNT }, () => []);
    this.activeWorkers = 0;
    this.MAX_WORKERS = getDefaultMaxWorkers(); // 最大并发解码任务
    this.TASK_TIMEOUT_MS = DEFAULT_TASK_TIMEOUT_MS;
    this.NATIVE_CALL_TIMEOUT_MS = DEFAULT_NATIVE_CALL_TIMEOUT_MS;
    this.WEBP_OPTIONS = { ...DEFAULT_WEBP_OPTIONS };
    this.JPEG_OPTIONS = { ...DEFAULT_JPEG_OPTIONS };
    this.MAX_CACHE_SIZE = 4 * 1024 * 1024 * 1024; // 4GB
    this.CACHE_TTL = 30 * 24 * 60 * 60 * 1000; // 30天
    this.metrics = {
      requestCount: 0,
      cacheHits: {
        total: 0,
        jpg: 0,
        webp: 0,
        png: 0
      },
      cacheMisses: 0,
      dedupHits: 0,
      generatedWithSharp: 0,
      generatedWithSystem: 0,
      generationFailures: 0,
      cancelled: 0,
      timeouts: 0,
      nativeTimeouts: 0,
      nonImageFallbacksSkipped: 0,
      iconChecksUndeterminable: 0,
      queueWaits: []
    };
  }

  /**
   * 动态调整并发worker数量
   */
  setMaxWorkers(count) {
    const numeric = Number(count);
    if (!Number.isFinite(numeric)) {
      return;
    }

    const safeValue = Math.max(1, Math.min(Math.max(8, Math.min(12, os.cpus().length)), Math.floor(numeric)));
    if (safeValue === this.MAX_WORKERS) {
      return;
    }

    this.MAX_WORKERS = safeValue;
    console.log(`[ThumbnailService] 更新并发度: ${this.MAX_WORKERS}`);
    this.pump();
  }

  /**
   * 合并并发初始化；失败后允许下一次请求重试。
   */
  async ensureCacheDir() {
    if (this.cacheDirReady) return true;
    if (!this.cacheDirSetup) {
      this.cacheDirSetup = mkdir(this.cacheDir, { recursive: true }).then(() => {
        this.cacheDirReady = true;
        this.cacheDirError = null;
        // 非阻塞预热编码子进程，与窗口创建并行，不拖慢启动建窗
        void thumbnailEncoderPool.prewarm().catch(() => false);
        return true;
      }, (error) => {
        if (!this.cacheDirError) console.warn('缩略图缓存不可用，原图访问不受影响:', error.message);
        this.cacheDirError = error;
        return false;
      }).finally(() => {
        this.cacheDirSetup = null;
      });
    }
    return this.cacheDirSetup;
  }

  /**
   * 生成缓存文件名
   */
  generateCacheFilename(imagePath, width, height, format = 'webp', sourceMtimeMs, sourceSize) {
    const identity = [
      'inside-v1', imagePath, width, height, Number.isFinite(sourceMtimeMs) ? sourceMtimeMs : null
    ];
    if (Number.isFinite(sourceSize)) identity.push(sourceSize);
    const hash = crypto.createHash('md5').update(JSON.stringify(identity)).digest('hex');
    return path.join(this.cacheDir, `${hash}.${format}`);
  }

  toProtocolUrl(cacheFilename) {
    const revision = this.repairedCacheUrls.get(cacheFilename);
    return `thumbnail-protocol://${path.basename(cacheFilename)}${revision ? `?r=${revision}` : ''}`;
  }

  /**
   * 生成缩略图 - 带并发控制、优先级和请求去重
   *
   * @param {string} imagePath 原图绝对路径
   * @param {number} width 目标宽度
   * @param {number} height 目标高度
   * @param {number} priority 0（可见，优先）或 >0（屏外前瞻）
   * @param {number} [mtimeMs] 请求侧快照的文件版本，在线时仍以原图 stat 为准。
   * @param {{size?: number, retryUrl?: string}} [options] 快照大小、浏览器无法解码的缓存 URL。
   */
  async generateThumbnail(imagePath, width = 300, height = 300, priority = PRIORITY_VISIBLE, mtimeMs, options) {
    this.metrics.requestCount++;

    const size = Number.isFinite(options?.size) ? options.size : undefined;
    const retryUrl = typeof options?.retryUrl === 'string' ? options.retryUrl : null;
    const key = JSON.stringify([imagePath, width, height, Number.isFinite(mtimeMs) ? mtimeMs : null, size]);
    const existing = this.pendingTasks.get(key);
    if (existing) {
      this.metrics.dedupHits++;
      const result = await existing.deferred.promise;
      if (retryUrl && retryUrl !== existing.retryUrl && result === retryUrl) {
        return this.generateThumbnail(imagePath, width, height, priority, mtimeMs, options);
      }
      return result;
    }

    const task = {
      key,
      imagePath,
      width,
      height,
      mtimeMs,
      size,
      retryUrl,
      generation: this.cacheGeneration,
      priority: this.normalizePriority(priority),
      state: 'checking',
      deferred: createDeferred()
    };

    this.pendingTasks.set(key, task);
    const pathKey = path.normalize(imagePath);
    if (!this.pendingByPath.has(pathKey)) this.pendingByPath.set(pathKey, new Set());
    this.pendingByPath.get(pathKey).add(key);

    this.checkCacheAndQueue(task).catch((error) => {
      console.error(`检查缩略图缓存失败: ${imagePath}`, error);
      this.settleTask(task, null);
    });
    return task.deferred.promise;
  }

  async isFreshCache(imagePath, cacheFile, sourceVersion) {
    const cached = await fs.promises.stat(cacheFile).catch(() => null);
    if (!cached?.isFile() || cached.size <= 0) return false;
    // The cache filename already encodes the source version for versioned requests.
    if (Number.isFinite(sourceVersion)) return true;

    const source = await fs.promises.stat(imagePath).catch(() => null);
    if (source) return source.mtimeMs <= cached.mtimeMs + 1;

    // 离线时仅复用仍可读取的缓存。
    return fs.promises.access(cacheFile, fs.constants.R_OK).then(() => true, () => false);
  }

  async checkCacheAndQueue(task) {
    const { imagePath, width, height, mtimeMs, size, retryUrl, generation } = task;
    if (this.cacheClear) await this.cacheClear.catch(() => {});
    if (task.state !== 'checking') return;
    if (!this.cacheDirReady && !await this.ensureCacheDir()) {
      this.settleTask(task, null);
      return;
    }
    if (task.state !== 'checking') return;

    let sourceVersion;
    let sourceSize = size;
    if (Number.isFinite(mtimeMs) || Number.isFinite(size)) {
      const source = await fs.promises.stat(imagePath).catch(() => null);
      if (task.state !== 'checking') return;
      sourceVersion = source?.mtimeMs ?? mtimeMs;
      if (Number.isFinite(size)) sourceSize = source?.size ?? size;
    }
    const jpegSource = isJpegSourcePath(imagePath);
    task.cacheFilenames = {
      ...(jpegSource ? { jpg: this.generateCacheFilename(imagePath, width, height, 'jpg', sourceVersion, sourceSize) } : {}),
      webp: this.generateCacheFilename(imagePath, width, height, 'webp', sourceVersion, sourceSize),
      png: this.generateCacheFilename(imagePath, width, height, 'png', sourceVersion, sourceSize)
    };
    const failedCache = Object.values(task.cacheFilenames).find(file => retryUrl === this.toProtocolUrl(file));
    if (failedCache) {
      await this.mutateCache(generation, failedCache, async () => {
        // A second window can report the old URL after a replacement was published.
        if (retryUrl !== this.toProtocolUrl(failedCache)) return false;
        await unlink(failedCache).catch(error => {
          if (error.code !== 'ENOENT') throw error;
        });
        this.repairedCacheUrls.set(failedCache, ++this.repairSequence);
        if (this.repairedCacheUrls.size > 4000) {
          this.repairedCacheUrls.delete(this.repairedCacheUrls.keys().next().value);
        }
        return true;
      });
      if (task.state !== 'checking') return;
    }
    const cacheCandidates = jpegSource
      ? [['jpg', task.cacheFilenames.jpg], ['webp', task.cacheFilenames.webp]]
      : [['webp', task.cacheFilenames.webp], ['png', task.cacheFilenames.png]];
    const freshnessResults = await Promise.all(
      cacheCandidates.map(([, cacheFile]) => this.isFreshCache(imagePath, cacheFile, sourceVersion))
    );
    if (task.state !== 'checking') return;
    for (let i = 0; i < cacheCandidates.length; i += 1) {
      if (!freshnessResults[i]) continue;
      const [format, cacheFile] = cacheCandidates[i];
      if (format === 'png') {
        let usable = false;
        try {
          const cachedImage = nativeImage.createFromPath(cacheFile);
          usable = cachedImage && !cachedImage.isEmpty() && !await this.isSystemFileIcon(imagePath, cachedImage);
        } catch (err) {
          console.warn('读取缓存缩略图失败，尝试重新生成:', err?.message || err);
        }
        if (task.state !== 'checking') return;
        if (!usable) {
          await this.mutateCache(generation, cacheFile, () => unlink(cacheFile)).catch((err) => {
            console.warn('删除失效缓存失败:', err?.message || err);
          });
          continue;
        }
      }
      this.metrics.cacheHits.total++;
      this.metrics.cacheHits[format] = (this.metrics.cacheHits[format] || 0) + 1;
      this.settleTask(task, this.toProtocolUrl(cacheFile));
      return;
    }

    if (task.state !== 'checking') return;
    this.metrics.cacheMisses++;
    task.state = 'queued';
    task.enqueuedAt = Date.now();
    this.priorityQueues[task.priority].push(task);
    this.pump();
  }

  normalizePriority(priority) {
    const numeric = Number(priority);
    if (!Number.isFinite(numeric) || numeric <= 0) {
      return PRIORITY_VISIBLE;
    }
    return PRIORITY_PREFETCH;
  }

  /**
   * 调度器：在有空闲并发位时按优先级派发任务。
   * 取代原先 100ms 轮询的信号量，任务完成即立刻补位。
   */
  pump() {
    while (this.activeWorkers < this.MAX_WORKERS) {
      const task = this.dequeueTask();
      if (!task) {
        return;
      }
      this.activeWorkers++;
      task.state = 'running';
      this.runTask(task);
    }
  }

  dequeueTask() {
    for (let level = 0; level < PRIORITY_LEVEL_COUNT; level += 1) {
      const queue = this.priorityQueues[level];
      while (queue.length > 0) {
        const task = level === PRIORITY_VISIBLE ? queue.pop() : queue.shift();
        if (task.state === 'queued') {
          return task;
        }
      }
    }
    return null;
  }

  async runTask(task) {
    if (task.enqueuedAt) {
      this.recordQueueWait(Date.now() - task.enqueuedAt);
    }

    let result = null;
    try {
      result = await withTimeout(
        this.processThumbnail(task.imagePath, task.width, task.height, task.cacheFilenames, task.generation),
        this.TASK_TIMEOUT_MS,
        () => {
          this.metrics.timeouts++;
          console.warn(
            `[ThumbnailService] 任务超时 ${this.TASK_TIMEOUT_MS}ms，释放并发位: ${task.imagePath}`
          );
        }
      );
    } catch (error) {
      console.error(`生成缩略图失败: ${task.imagePath}`, error);
      result = null;
    } finally {
      this.activeWorkers--;
      this.settleTask(task, result);
      this.pump();
    }
  }

  settleTask(task, result) {
    if (task.state === 'settled') {
      return;
    }
    task.state = 'settled';
    this.releasePending(task);
    task.deferred.resolve(result);
  }

  releasePending(task) {
    if (this.pendingTasks.get(task.key) !== task) return;
    this.pendingTasks.delete(task.key);

    const pathKey = path.normalize(task.imagePath);
    const keysForPath = this.pendingByPath.get(pathKey);
    if (keysForPath) {
      keysForPath.delete(task.key);
      if (keysForPath.size === 0) {
        this.pendingByPath.delete(pathKey);
      }
    }
  }

  removeFromQueues(task) {
    for (let level = 0; level < PRIORITY_LEVEL_COUNT; level += 1) {
      const queue = this.priorityQueues[level];
      const index = queue.indexOf(task);
      if (index !== -1) {
        queue.splice(index, 1);
        return true;
      }
    }
    return false;
  }

  recordQueueWait(durationMs) {
    const waits = this.metrics.queueWaits;
    waits.push(durationMs);
    if (waits.length > QUEUE_WAIT_SAMPLE_SIZE) {
      waits.shift();
    }
  }

  /**
   * 取消正在检查缓存或排队、尚未开始编码的任务。
   *
   * 运行中的任务不打断，一来无法中断 libvips 解码，
   * 二来避免同一路径被重复解码并发写同一个缓存文件。
   *
   * @param {string[]} imagePaths 原图绝对路径
   * @returns {{requested:number, cancelled:number, inFlight:number}}
   */
  cancelPending(imagePaths) {
    if (!Array.isArray(imagePaths) || imagePaths.length === 0) {
      return { requested: 0, cancelled: 0, inFlight: 0 };
    }

    const seen = new Set();
    let cancelled = 0;
    let inFlight = 0;

    for (const imagePath of imagePaths) {
      if (typeof imagePath !== 'string' || seen.has(imagePath)) {
        continue;
      }
      seen.add(imagePath);

      const keysForPath = this.pendingByPath.get(imagePath);
      if (!keysForPath || keysForPath.size === 0) {
        continue;
      }

      for (const key of Array.from(keysForPath)) {
        const task = this.pendingTasks.get(key);
        if (!task) {
          continue;
        }

        if (task.state === 'running') {
          inFlight++;
          continue;
        }

        if (task.state === 'queued') this.removeFromQueues(task);
        this.settleTask(task, null);
        cancelled++;
      }
    }

    this.metrics.cancelled += cancelled;
    return { requested: seen.size, cancelled, inFlight };
  }

  async processThumbnail(imagePath, width, height, cacheFilenames, generation) {
    const primaryFormat = cacheFilenames.jpg ? 'jpg' : 'webp';
    const sharpResult = await this.doGenerate(
      imagePath,
      width,
      height,
      cacheFilenames[primaryFormat],
      generation,
      primaryFormat
    );
    if (sharpResult || generation !== this.cacheGeneration) return sharpResult;

    console.warn(`Sharp生成缩略图失败，尝试系统缩略图: ${imagePath}`);
    const systemResult = await this.trySystemThumbnail(imagePath, width, height, cacheFilenames, generation);
    if (!systemResult) {
      this.metrics.generationFailures++;
    }
    return systemResult;
  }

  /**
   * 读源文件头，确认它确实是一个图片容器。
   *
   * 读不到或不认识的头一律按「不是图片」处理：宁可这张图没有缩略图，
   * 也不要把通用文件图标当成缩略图写进缓存（那种错误一旦落盘会长期存在）。
   */
  async isDecodableImageSource(imagePath) {
    let handle = null;
    try {
      handle = await openFile(imagePath, 'r');
      const buffer = Buffer.alloc(HEADER_PROBE_BYTES);
      const { bytesRead } = await readFileHandle(handle, buffer, 0, HEADER_PROBE_BYTES, 0);
      return looksLikeImageHeader(buffer.subarray(0, bytesRead));
    } catch (error) {
      return false;
    } finally {
      if (handle !== null) {
        try {
          await closeFile(handle);
        } catch (error) {
          // 关闭失败不影响判定结果
        }
      }
    }
  }

  async trySystemThumbnail(imagePath, width, height, cacheFilenames, generation) {
    if (!nativeImage || typeof nativeImage.createThumbnailFromPath !== 'function') {
      return null;
    }

    const platformSupportsNative =
      process.platform === 'darwin' ||
      process.platform === 'win32';

    if (!platformSupportsNative) {
      return null;
    }

    // 闸门：扩展名不可信，先确认文件头是图片。
    // 否则 QuickLook 会返回该类型的通用图标（实测对 .txt 与假 .jpg 都返回了
    // 600x600 的图标位图），而图标比对已不可用，写进缓存就永久错。
    if (!await this.isDecodableImageSource(imagePath)) {
      this.metrics.nonImageFallbacksSkipped++;
      console.warn(`源文件不是可识别的图片格式，跳过系统缩略图回退: ${imagePath}`);
      return null;
    }

    try {
      const image = await withTimeout(
        nativeImage.createThumbnailFromPath(imagePath, { width, height }),
        this.NATIVE_CALL_TIMEOUT_MS,
        () => {
          this.metrics.nativeTimeouts++;
          console.warn(
            `系统缩略图超时 ${this.NATIVE_CALL_TIMEOUT_MS}ms，放弃原生路径: ${imagePath}`
          );
        }
      );

      if (!image || image.isEmpty()) {
        return null;
      }

      if (await this.isSystemFileIcon(imagePath, image)) {
        console.warn(`系统缩略图是文件图标，使用Sharp重新生成: ${imagePath}`);
        return null;
      }

      if (generation !== this.cacheGeneration) return null;
      const buffer = image.toPNG();
      const tempPng = `${cacheFilenames.png}.${process.pid}.${++atomicTempSeq}.tmp`;
      let published = false;
      try {
        await writeFile(tempPng, buffer);
        published = await this.publishCacheFile(tempPng, cacheFilenames.png, generation);
        if (!published) return null;
      } finally {
        if (!published) await unlink(tempPng).catch(() => {});
      }
      this.metrics.generatedWithSystem++;
      return this.toProtocolUrl(cacheFilenames.png);
    } catch (error) {
      console.warn('系统缩略图获取失败，回退到Sharp:', error?.message || error);
      return null;
    }
  }

  /**
   * 尝试判断系统返回的缩略图是否只是默认文件图标。
   *
   * 返回 true 表示「这是通用图标，应拒绝」。注意这个判定在本机（Electron 27 /
   * macOS 26）实际无法工作：app.getFileIcon 返回 0x0 而 isEmpty() 仍为 false，
   * 位图比对无法进行。因此它只是尽力而为的第二道检查，真正的闸门是
   * trySystemThumbnail 开头的文件头检查。
   */
  async isSystemFileIcon(imagePath, thumbnailImage) {
    if (!thumbnailImage || thumbnailImage.isEmpty()) {
      return true;
    }

    if (!app || typeof app.getFileIcon !== 'function') {
      return false;
    }

    if (!app.isReady()) {
      try {
        await withTimeout(app.whenReady(), this.NATIVE_CALL_TIMEOUT_MS, () => {
          this.metrics.nativeTimeouts++;
          console.warn(`等待应用就绪超时 ${this.NATIVE_CALL_TIMEOUT_MS}ms，跳过图标判定`);
        });
      } catch (err) {
        return false;
      }
    }

    try {
      const fileIcon = await withTimeout(
        app.getFileIcon(imagePath, { size: 'large' }),
        this.NATIVE_CALL_TIMEOUT_MS,
        () => {
          this.metrics.nativeTimeouts++;
          console.warn(
            `文件图标超时 ${this.NATIVE_CALL_TIMEOUT_MS}ms，跳过图标判定: ${imagePath}`
          );
        }
      );

      if (!fileIcon || fileIcon.isEmpty()) {
        return false;
      }

      // app.getFileIcon 返回 0x0 而 isEmpty() 仍为 false，无法比对。
      // 明确记为「无法判定」并返回，避免在坏图上做无意义的 resize/位图运算。
      const iconSize = fileIcon.getSize();
      if (!iconSize || !iconSize.width || !iconSize.height) {
        this.metrics.iconChecksUndeterminable++;
        console.warn(`文件图标不可用（0x0），无法比对图标: ${imagePath}`);
        return false;
      }

      const { width, height } = thumbnailImage.getSize();
      if (!width || !height) {
        return false;
      }

      const resizedIcon = fileIcon.resize({ width, height, quality: 'best' });
      const thumbBitmap = thumbnailImage.toBitmap();
      const iconBitmap = resizedIcon.toBitmap();

      if (!thumbBitmap || !iconBitmap || thumbBitmap.length !== iconBitmap.length || thumbBitmap.length === 0) {
        return false;
      }

      const totalPixels = thumbBitmap.length / 4;
      const mismatchThreshold = Math.ceil(totalPixels * 0.2); // 允许20%的像素差异
      let mismatchedPixels = 0;

      for (let i = 0; i < thumbBitmap.length; i += 4) {
        if (
          thumbBitmap[i] !== iconBitmap[i] ||
          thumbBitmap[i + 1] !== iconBitmap[i + 1] ||
          thumbBitmap[i + 2] !== iconBitmap[i + 2] ||
          thumbBitmap[i + 3] !== iconBitmap[i + 3]
        ) {
          mismatchedPixels++;
          if (mismatchedPixels > mismatchThreshold) {
            return false;
          }
        }
      }

      return true;
    } catch (err) {
      console.warn('比对系统文件图标失败，跳过检测:', err?.message || err);
      return false;
    }
  }

  /**
   * 实际生成逻辑
   */
  async doGenerate(imagePath, width, height, cacheFilename, generation, format = 'webp') {
    if (generation !== this.cacheGeneration) return null;
    const tempWebp = `${cacheFilename}.${process.pid}.${++atomicTempSeq}.tmp`;
    let published = false;
    try {
      await thumbnailEncoderPool.encode({
        imagePath,
        tempPath: tempWebp,
        width,
        height,
        format,
        encodeOptions: format === 'jpg' ? this.JPEG_OPTIONS : this.WEBP_OPTIONS
      });
      published = await this.publishCacheFile(tempWebp, cacheFilename, generation);
      if (!published) return null;

      this.metrics.generatedWithSharp++;
      return this.toProtocolUrl(cacheFilename);
    } catch (err) {
      console.error(`处理图片失败: ${imagePath}`, err);
      return null;
    } finally {
      if (!published) await unlink(tempWebp).catch(() => {});
    }
  }

  // Serialize publications and deletions of the same file. A clear waits for those
  // operations, never for decoders.
  async mutateCache(generation, file, operation) {
    if (generation !== this.cacheGeneration || this.cacheClear) return false;
    const previous = this.cacheMutations.get(file);
    const mutation = (async () => {
      if (previous) await previous.catch(() => {});
      if (generation !== this.cacheGeneration || this.cacheClear) return false;
      return operation();
    })();
    this.cacheMutations.set(file, mutation);
    try {
      return (await mutation) !== false && generation === this.cacheGeneration;
    } finally {
      if (this.cacheMutations.get(file) === mutation) this.cacheMutations.delete(file);
    }
  }

  publishCacheFile(temporary, target, generation) {
    return this.mutateCache(generation, target, () => rename(temporary, target));
  }

  async clearCache() {
    if (this.cacheClear) return this.cacheClear;

    this.cacheGeneration++;
    for (const task of this.pendingTasks.values()) {
      if (task.state === 'queued') this.removeFromQueues(task);
      this.settleTask(task, null);
    }

    this.cacheClear = (async () => {
      await Promise.allSettled(this.cacheMutations.values());
      let deletedCount = 0;
      let failedCount = 0;
      const recordFailure = (file, error) => {
        if (error?.code === 'ENOENT') return; // Concurrent removal already got rid of this item.
        failedCount++;
        console.error(`删除缓存项目失败: ${file}`, error);
      };
      const clearFiles = async (directory) => {
        const entries = await fs.promises.readdir(directory, { withFileTypes: true });
        for (const entry of entries) {
          if (directory === this.cacheDir && entry.name === CLEANUP_MARKER) continue;
          const file = path.join(directory, entry.name);
          try {
            if (entry.isDirectory()) await clearFiles(file);
            else {
              await unlink(file);
              deletedCount++;
            }
          } catch (error) {
            // If a subtree cannot be read, count its directory as one failed item.
            recordFailure(file, error);
          }
        }
      };

      try {
        if (await this.ensureCacheDir()) await clearFiles(this.cacheDir);
        else recordFailure(this.cacheDir, this.cacheDirError);
      } catch (error) {
        recordFailure(this.cacheDir, error);
      }
      return { deletedCount, failedCount, partial: deletedCount > 0 && failedCount > 0 };
    })();

    try {
      return await this.cacheClear;
    } finally {
      this.cacheClear = null;
    }
  }

  async collectCacheFiles(onPartialError) {
    const files = [];
    let listedDirectory = false;
    let listingError;
    for (const directory of [this.cacheDir, path.join(this.cacheDir, FULL_PREVIEW_DIRNAME)]) {
      let entries;
      try {
        entries = await fs.promises.readdir(directory, { withFileTypes: true });
        listedDirectory = true;
      } catch (error) {
        if (error.code === 'ENOENT') {
          if (!onPartialError || directory !== this.cacheDir || !this.cacheDirError) continue;
          error = this.cacheDirError;
        }
        if (!onPartialError) throw error;
        listingError ??= error;
        continue;
      }
      for (const entry of entries) {
        if (!entry.isFile() || entry.name === CLEANUP_MARKER) continue;
        const temporary = /\.(\d+)(?:\.\d+)?\.tmp(?:\.png)?$/.exec(entry.name);
        if (temporary && Number(temporary[1]) === process.pid) continue;
        const file = path.join(directory, entry.name);
        const stats = await fs.promises.stat(file).catch((error) => {
          if (error.code === 'ENOENT') return null;
          if (onPartialError) {
            onPartialError(error);
            return null;
          }
          throw error;
        });
        if (stats?.isFile()) files.push({ file, stats });
      }
    }
    if (listingError) {
      if (!listedDirectory) throw listingError;
      onPartialError(listingError);
    }
    return files;
  }

  scheduleIdleCleanup() {
    if (this.idleCleanupTimer) return;
    this.idleCleanupTimer = setTimeout(async () => {
      try {
        await this.runScheduledCleanup();
      } catch (error) {
        console.warn('自动清理缩略图缓存失败:', error);
      } finally {
        this.idleCleanupTimer = null;
      }
    }, IDLE_CLEANUP_DELAY_MS);
    this.idleCleanupTimer.unref?.();
  }

  async runScheduledCleanup() {
    if (this.cacheClear) return;
    const generation = this.cacheGeneration;
    const marker = path.join(this.cacheDir, CLEANUP_MARKER);
    const lastRun = Number(await fs.promises.readFile(marker, 'utf8').catch((error) => {
      if (error.code === 'ENOENT') return NaN;
      throw error;
    }));
    const now = Date.now();
    if (Number.isFinite(lastRun) && now >= lastRun && now - lastRun < CLEANUP_INTERVAL_MS) return;

    const files = await this.collectCacheFiles();
    let size = files.reduce((total, { stats }) => total + stats.size, 0);
    files.sort((a, b) => a.stats.mtimeMs - b.stats.mtimeMs);
    for (const { file, stats } of files) {
      if (generation !== this.cacheGeneration) return;
      if (now - stats.mtimeMs <= this.CACHE_TTL && size <= this.MAX_CACHE_SIZE) break;

      try {
        // Skip an entry replaced by a fresh encode since the scan.
        const removed = await this.mutateCache(generation, file, async () => {
          const current = await fs.promises.stat(file);
          if (current.ino !== stats.ino || current.mtimeMs !== stats.mtimeMs || current.size !== stats.size) return false;
          if (generation !== this.cacheGeneration) return false;
          await unlink(file);
          return true;
        });
        if (removed) size -= stats.size;
      } catch (error) {
        if (error.code === 'ENOENT') size -= stats.size;
        else console.warn(`清理缓存文件失败: ${file}`, error);
      }
    }
    if (generation !== this.cacheGeneration) return;
    if (!await this.ensureCacheDir()) return;
    await this.mutateCache(generation, marker, () => writeFile(marker, String(now)));
  }

  async getCacheStats() {
    try {
      let readError;
      const files = await this.collectCacheFiles((error) => { readError ??= error; });
      const size = files.reduce((total, { stats }) => total + stats.size, 0);
      if (readError) console.warn('缩略图缓存统计不完整:', readError);
      return {
        status: readError ? 'partial' : 'ok',
        count: files.length,
        size,
        maxSize: this.MAX_CACHE_SIZE,
        usage: ((size / this.MAX_CACHE_SIZE) * 100).toFixed(2) + '%'
      };
    } catch (err) {
      console.error('获取缓存统计失败:', err);
      return { status: 'error', error: err.message };
    }
  }

  getRuntimeStats() {
    const hitRate = this.metrics.requestCount > 0
      ? Number(((this.metrics.cacheHits.total / this.metrics.requestCount) * 100).toFixed(2))
      : 0;

    const { queueWaits, ...counters } = this.metrics;
    const sortedWaits = [...queueWaits].sort((a, b) => a - b);
    const percentile = (ratio) => {
      if (sortedWaits.length === 0) {
        return 0;
      }
      const index = Math.min(sortedWaits.length - 1, Math.floor(sortedWaits.length * ratio));
      return sortedWaits[index];
    };

    return {
      ...counters,
      cacheDirectoryDegraded: Boolean(this.cacheDirError),
      hitRate,
      pendingTasks: this.pendingTasks.size,
      activeWorkers: this.activeWorkers,
      maxWorkers: this.MAX_WORKERS,
      queuedVisible: this.priorityQueues[PRIORITY_VISIBLE].length,
      queuedPrefetch: this.priorityQueues[PRIORITY_PREFETCH].length,
      queueWaitP50Ms: percentile(0.5),
      queueWaitP90Ms: percentile(0.9),
      queueWaitSamples: sortedWaits.length
    };
  }
}

// 创建单例
const thumbnailService = new ThumbnailService();

// 兼容旧接口
async function ensureCacheDir() {
  return thumbnailService.ensureCacheDir();
}

async function generateThumbnail(imagePath, width, height, priority, mtimeMs, options) {
  return thumbnailService.generateThumbnail(imagePath, width, height, priority, mtimeMs, options);
}

async function cancelPending(imagePaths) {
  return thumbnailService.cancelPending(imagePaths);
}

module.exports = {
  thumbnailService,
  ensureCacheDir,
  generateThumbnail,
  cancelPending,
  looksLikeImageHeader,
  THUMBNAIL_CACHE_DIR,
  FULL_PREVIEW_DIRNAME,
  setMaxWorkers: (count) => thumbnailService.setMaxWorkers(count),
  getDefaultMaxWorkers,
  shutdown: () => thumbnailEncoderPool.shutdown()
};
