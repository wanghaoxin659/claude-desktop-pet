/**
 * 启动引导：优先加载「外部运行时目录」里的主进程代码。
 *
 * 为什么要这么做：
 * 部署时如果直接改 app.asar，就必须重新 codesign。而 macOS 会把重签名过的
 * App 的「屏幕录制 / 辅助功能」授权作废 —— 桌宠会突然变成「看不见屏幕」，
 * 用户还得去系统设置里重新授权，非常容易踩坑。
 *
 * 所以把签名冻住：
 *   - app.asar 只在首次安装 / 迁移时签一次，之后永远不再改；
 *   - 所有代码更新写到 ~/Library/Application Support/claude-desktop-pet/runtime/；
 *   - 外部运行时不存在或加载失败时，自动回退到 asar 内置的那份。
 *
 * 依赖（sql.js / chokidar / zod ...）仍然留在 asar 里，
 * 靠 NODE_PATH 指过去，避免每次部署都拷一份几十 MB 的 node_modules。
 */
import * as path from 'path';
import * as fs from 'fs';

// 诊断/分享测试用：显式指定独立的数据目录，避免污染真实用户数据
if (process.env.CLAUDE_PET_USER_DATA) {
  try {
    const { app } = require('electron') as typeof import('electron');
    app.setPath('userData', process.env.CLAUDE_PET_USER_DATA);
  } catch {
    // 忽略：正常启动不受影响
  }
}

declare const __dirname: string;

/** 外部运行时的根目录（app.getPath('userData')/runtime） */
function resolveRuntimeDir(): string {
  const { app } = require('electron') as typeof import('electron');
  return path.join(app.getPath('userData'), 'runtime');
}

/** 让外部目录里的代码也能 require 到 asar 里的依赖 */
function linkBundledDependencies(): void {
  try {
    const asarModules = path.join(process.resourcesPath, 'app.asar', 'node_modules');
    if (!fs.existsSync(asarModules)) return;
    const current = process.env.NODE_PATH ? process.env.NODE_PATH.split(path.delimiter) : [];
    if (!current.includes(asarModules)) current.unshift(asarModules);
    process.env.NODE_PATH = current.join(path.delimiter);
    // 让新的 NODE_PATH 立刻生效
    const Module = require('module') as { Module?: { _initPaths?: () => void } };
    Module.Module?._initPaths?.();
  } catch {
    // 依赖找不到也不要挡住启动，后面报更具体的错
  }
}

function loadExternalRuntime(): boolean {
  if (process.env.CLAUDE_PET_NO_EXTERNAL === '1') return false;
  try {
    const runtimeDir = resolveRuntimeDir();
    const entry = path.join(runtimeDir, 'dist', 'main', 'main.js');
    if (!fs.existsSync(entry)) return false;

    linkBundledDependencies();
    process.env.CLAUDE_PET_RUNTIME_DIR = runtimeDir;
    require(entry);
    return true;
  } catch (error) {
    console.error('[boot] 外部运行时加载失败，改用内置版本：', error);
    return false;
  }
}

if (!loadExternalRuntime()) {
  require(path.join(__dirname, 'main.js'));
}
