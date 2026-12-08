const { app, BrowserWindow } = require('electron');
const path = require('path');
const isDev = require('electron-is-dev');
const http = require('http');
const { MAC_TRAFFIC_LIGHT_POSITION } = require('../../common/window-chrome');
const {
  validateNavigationTargetV1
} = require('../../common/contracts/navigation-contract-v1');

let mainWindow;
const windows = new Set();
const RETRY_URL = 'https://pav-retry.invalid/';

function buildWindowUrl(startUrl, launchTarget = null) {
  if (launchTarget === null) {
    return startUrl;
  }

  if (typeof launchTarget === 'string') {
    throw new TypeError('Invalid window launch target');
  }

  if (!validateNavigationTargetV1(launchTarget).valid) {
    throw new TypeError('Invalid window launch target');
  }
  const params = new URLSearchParams();
  params.set('sourceId', launchTarget.sourceId);
  params.set('relativePath', launchTarget.relativePath);
  params.set('view', launchTarget.viewMode);
  // An explicit launch target takes priority over the main window's saved tabs.
  params.set('session', 'ephemeral');
  if (launchTarget.initialMediaRelativePath) {
    params.set('image', launchTarget.initialMediaRelativePath);
  }
  return `${startUrl}#/browse?${params.toString()}`;
}

// 检查服务器是否准备好
const waitForServer = (url, callback) => {
  const startTime = Date.now();
  const timeout = 30000; // 30秒超时
  const checkInterval = 100; // 每100毫秒检查一次

  const check = () => {
    const urlObj = new URL(url);
    const req = http.get({
      hostname: urlObj.hostname,
      port: urlObj.port,
      path: urlObj.pathname,
    }, (res) => {
      if (res.statusCode === 200) {
        callback(null);
      } else {
        if (Date.now() - startTime > timeout) {
          callback(new Error('Server timeout'));
        } else {
          setTimeout(check, checkInterval);
        }
      }
    });

    req.on('error', (err) => {
      if (Date.now() - startTime > timeout) {
        callback(new Error('Server timeout'));
      } else {
        setTimeout(check, checkInterval);
      }
    });

    req.end();
  };

  check();
};

function createWindow(launchTarget = null, options = {}) {
  const {
    width = 1280,
    height = 800,
    minWidth = 720,
    minHeight = 480,
    hashUrl = null
  } = options;
  // 创建一个新的BrowserWindow实例
  const newWindow = new BrowserWindow({
    width,
    height,
    minWidth,
    minHeight,
    ...(process.platform === 'darwin' ? {
      titleBarStyle: 'hiddenInset',
      trafficLightPosition: MAC_TRAFFIC_LIGHT_POSITION,
      ...(!hashUrl?.startsWith('#/settings') ? { acceptFirstMouse: true } : {})
    } : {}),
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload.js'),
      sandbox: false,
      nodeIntegration: false,
      contextIsolation: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      devTools: isDev,
      nodeIntegrationInWorker: false
    },
    show: false
  });

  // 存储窗口引用
  windows.add(newWindow);

  // 窗口完成加载后再显示
  newWindow.once('ready-to-show', () => {
    console.log('窗口ready-to-show事件触发');
    newWindow.show();
    newWindow.focus();
    console.log('窗口已显示并聚焦');
    
    // 确保窗口在最前 - 跨平台处理
    if (process.platform === 'darwin') {
      app.dock.show();
      app.dock.bounce('informational');
      // macOS 强制激活应用
      setTimeout(() => {
        app.focus({ steal: true });
        newWindow.focus();
        newWindow.moveTop();
      }, 100);
    } else if (process.platform === 'win32') {
      // Windows 特定处理
      newWindow.setAlwaysOnTop(true);
      newWindow.focus();
      setTimeout(() => {
        newWindow.setAlwaysOnTop(false);
      }, 1000);
    } else if (process.platform === 'linux') {
      // Linux 特定处理
      newWindow.maximize();
      newWindow.restore();
      newWindow.focus();
    }
    
    if (isDev) {
      newWindow.webContents.openDevTools({ mode: 'detach' });
    }
  });

  const startUrl = isDev
    ? 'http://localhost:3000/'
    : `file://${path.join(__dirname, '../../../build/index.html')}`;

  const isSecondaryBlankWindow = Boolean(mainWindow) && !hashUrl && !launchTarget;
  const rawFinalUrl = hashUrl
    ? `${startUrl}${hashUrl}`
    : buildWindowUrl(startUrl, launchTarget);
  const finalUrl = isSecondaryBlankWindow
    ? `${rawFinalUrl}${rawFinalUrl.includes('?') ? '&' : (rawFinalUrl.includes('#') ? '?' : '#/?')}session=ephemeral`
    : rawFinalUrl;
  if (launchTarget) {
    console.log('创建窗口的URL:', finalUrl);
  }

  let errorPageUrl;
  const showLoadError = (title, message) => {
    const html = `
      <!doctype html><html lang="zh-CN">
        <meta charset="utf-8"><title>${title}</title>
        <body style="font-family: Arial, sans-serif; padding: 20px; text-align: center;">
          <h1>${title}</h1><p>${message}</p>
          <a href="${RETRY_URL}" style="display: inline-block; padding: 10px 20px; border: 1px solid; border-radius: 4px;">重试</a>
        </body>
      </html>`;
    errorPageUrl = `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
    newWindow.loadURL(errorPageUrl);
  };

  newWindow.webContents.on('will-navigate', (event, url) => {
    if ((event.url ?? url) !== RETRY_URL) return;
    event.preventDefault();
    // Only this window's error page can retry its original launch URL.
    if (errorPageUrl && newWindow.webContents.getURL() === errorPageUrl) newWindow.loadURL(finalUrl);
  });

  newWindow.webContents.on('did-fail-load', (_event, errorCode, errorDescription, url, isMainFrame) => {
    if (!isMainFrame || errorCode === -3 || url === errorPageUrl) return;
    console.error('页面加载失败:', errorCode, errorDescription);
    showLoadError('页面加载失败', `错误代码: ${errorCode}`);
  });

  // 强制显示窗口的保险机制
  const forceShowTimer = setTimeout(() => {
    if (!newWindow.isVisible()) {
      console.log('强制显示窗口');
      newWindow.show();
      newWindow.focus();
    }
  }, 5000); // 5秒后强制显示
  if (typeof forceShowTimer.unref === 'function') {
    forceShowTimer.unref();
  }

  // 监听DOM就绪事件
  newWindow.webContents.on('dom-ready', () => {
    console.log('DOM已就绪');
  });
  newWindow.on('closed', () => {
    clearTimeout(forceShowTimer);
    windows.delete(newWindow);
    if (newWindow === mainWindow) {
      mainWindow = null;
    }
    // 如果这是最后一个窗口，退出应用
    if (windows.size === 0) {
      app.quit();
    }
  });

  // 如果是第一个窗口，设为mainWindow
  if (!mainWindow) {
    mainWindow = newWindow;
  }

  if (isDev) {
    console.log('开发模式: 等待开发服务器启动...');
    waitForServer(startUrl, (error) => {
      if (newWindow.isDestroyed()) return;
      if (error) {
        console.error('等待开发服务器超时:', error);
        showLoadError('开发服务器连接失败', '请检查 webpack 开发服务器是否正常运行');
      } else {
        console.log('开发服务器准备就绪，加载应用...');
        newWindow.loadURL(finalUrl);
      }
    });
  } else {
    newWindow.loadURL(finalUrl);
  }

  return newWindow;
}

function getMainWindow() {
    return mainWindow;
}

module.exports = { buildWindowUrl, createWindow, getMainWindow, windows };
