// patch-electron.js - 在主进程代码运行前修补 electron 模块
const Module = require('module');
const originalResolveFilename = Module._resolveFilename;

Module._resolveFilename = function(request, parent, isMain, options) {
  if (request === 'electron') {
    // 返回内置的 electron 模块路径
    // 我们通过返回一个特殊的标记来让后续的 _load 处理
    return 'electron-internal';
  }
  return originalResolveFilename.call(this, request, parent, isMain, options);
};

const originalLoad = Module._load;
Module._load = function(request, parent, isMain) {
  if (request === 'electron-internal' || request === 'electron') {
    // 返回 Electron 内置模块
    const builtinModules = {};
    const moduleNames = [
      'app', 'BrowserWindow', 'ipcMain', 'screen', 'Tray', 'Menu',
      'nativeImage', 'globalShortcut', 'shell', 'dialog', 'clipboard',
      'crashReporter', 'autoUpdater', 'contentTracing', 'desktopCapturer',
      'inAppPurchase', 'ipcRenderer', 'webFrame', 'webviewTag'
    ];

    for (const name of moduleNames) {
      try {
        // 尝试通过 process.electronBinding 获取
        const binding = process.electronBinding(name);
        if (binding) {
          builtinModules[name] = binding;
        }
      } catch (e) {
        // 忽略
      }
    }

    // 如果没有通过 electronBinding 获取到，尝试其他方式
    if (Object.keys(builtinModules).length === 0) {
      // 尝试从 electron 模块缓存中获取
      const electronModule = Module._cache['electron'];
      if (electronModule && electronModule.exports) {
        return electronModule.exports;
      }
    }

    return builtinModules;
  }
  return originalLoad.call(this, request, parent, isMain);
};

console.log('[patch-electron] Electron module patched');