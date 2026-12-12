/**
 * 原生 OSA 执行器：在 Electron 主进程内直接跑 AppleScript / JXA。
 *
 * 为什么不用 /usr/bin/osascript：
 * macOS 会把 osascript 当成独立的 TCC 客户端，宿主 App 有辅助功能权限也没用，
 * 子进程仍会被拒绝。改用进程内执行后，Apple Events / UI Scripting 都归到
 * 「Claude Desktop Pet」自己的授权上。
 */
import * as path from 'path';
import * as fs from 'fs';

interface NativeOsa {
  run(script: string, language?: string): string;
}

let nativeModule: NativeOsa | null = null;
let loadFailure: string | null = null;

function getNative(): NativeOsa {
  if (nativeModule) return nativeModule;
  if (loadFailure) throw new Error(loadFailure);

  const candidates: string[] = [];
  // 外部运行时（部署用）里的原生模块优先，避免用回 asar 里那份旧的
  const runtimeDir = process.env.CLAUDE_PET_RUNTIME_DIR;
  if (runtimeDir) candidates.push(path.join(runtimeDir, 'native', 'osa.node'));
  try {
    const { app } = require('electron') as typeof import('electron');
    if (app?.isPackaged) {
      candidates.push(path.join(process.resourcesPath, 'native', 'osa.node'));
    }
  } catch {
    // 忽略
  }
  candidates.push(path.join(__dirname, '..', '..', '..', 'native', 'osa.node'));
  candidates.push(path.join(process.cwd(), 'native', 'osa.node'));

  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) {
        nativeModule = require(candidate) as NativeOsa;
        return nativeModule;
      }
    } catch (error) {
      loadFailure = `加载原生 AppleScript 模块失败：${error instanceof Error ? error.message : String(error)}`;
    }
  }

  loadFailure = loadFailure || '找不到原生 AppleScript 模块 native/osa.node';
  throw new Error(loadFailure);
}

export function isNativeOsaAvailable(): boolean {
  try {
    getNative();
    return true;
  } catch {
    return false;
  }
}

/** 同步执行 AppleScript（language 默认 AppleScript） */
export function runOsaNative(script: string, language: 'AppleScript' | 'JavaScript' = 'AppleScript'): string {
  const native = getNative();
  return native.run(script, language);
}
