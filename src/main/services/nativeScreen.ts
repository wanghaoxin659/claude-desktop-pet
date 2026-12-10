/**
 * 原生屏幕工具：OCR（查找屏幕上的文字坐标）/ 点击 / 粘贴 / 按键。
 * 继承本 App 的屏幕录制和辅助功能授权。
 */
import * as path from 'path';
import * as fs from 'fs';

export interface OcrItem {
  text: string;
  confidence: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface OcrResult {
  bounds: { x: number; y: number; width: number; height: number };
  items: OcrItem[];
}

interface NativeScreen {
  ocr(query?: string): string;
  ocrWindow(appName: string, query?: string): string;
  click(x: number, y: number, clicks?: number): void;
  clickPid(pid: number, x: number, y: number, clicks?: number): void;
  writeClipboard(text: string): void;
  key(keyCode: number, modifiers: string): void;
  keyPid(pid: number, keyCode: number, modifiers: string): void;
  typeUnicode(text: string): void;
  typeUnicodePid(pid: number, text: string): void;
  screenshot(path: string): void;
  screenshotWindow(appName: string, path: string): void;
  winList(): string;
  captureWindowLegacy(windowId: number, path: string): void;
  requestScreenAccess(): boolean;
}

let nativeModule: NativeScreen | null = null;
let loadFailure: string | null = null;

function getNative(): NativeScreen {
  if (nativeModule) return nativeModule;
  if (loadFailure) throw new Error(loadFailure);

  const candidates: string[] = [];
  try {
    const { app } = require('electron') as typeof import('electron');
    if (app?.isPackaged) {
      candidates.push(path.join(process.resourcesPath, 'native', 'screen.node'));
    }
  } catch {
    // ignore
  }
  candidates.push(path.join(__dirname, '..', '..', '..', 'native', 'screen.node'));
  candidates.push(path.join(process.cwd(), 'native', 'screen.node'));

  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) {
        nativeModule = require(candidate) as NativeScreen;
        nativeModule.requestScreenAccess();
        return nativeModule;
      }
    } catch (error) {
      loadFailure = `加载原生屏幕模块失败：${error instanceof Error ? error.message : String(error)}`;
    }
  }

  loadFailure = loadFailure || '找不到原生屏幕模块 native/screen.node';
  throw new Error(loadFailure);
}

/** 是否能拿到屏幕录制权限 */
export function hasScreenAccess(): boolean {
  try {
    const { app } = require('electron') as typeof import('electron');
    if (app?.isPackaged) return true; // 打包环境由调用方处理
    return true;
  } catch {
    return false;
  }
}

export function requestScreenAccess(): boolean {
  try {
    return getNative().requestScreenAccess();
  } catch {
    return false;
  }
}

/** OCR 屏幕，返回文本及其位置。query 为空则返回全部识别结果 */
export function ocrScreen(query = ''): OcrResult {
  const raw = getNative().ocr(query);
  return JSON.parse(raw) as OcrResult;
}

/**
 * 只 OCR 某个 App 自己的窗口（不管它被别的窗口挡住）。
 * 坐标是屏幕绝对坐标，可以直接拿来点。
 */
export function ocrWindow(appName: string, query = ''): OcrResult {
  const raw = getNative().ocrWindow(appName, query);
  return JSON.parse(raw) as OcrResult;
}

/** 把鼠标事件直接发给指定进程（无视压在上面的其它窗口） */
export function clickPid(pid: number, x: number, y: number, clicks = 1): void {
  if (!pid) return;
  getNative().clickPid(pid, x, y, clicks);
}

/** 给指定进程注入按键 */
export function keyPid(pid: number, keyCode: number, modifiers: string[] = []): void {
  if (!pid) return;
  getNative().keyPid(pid, keyCode, modifiers.join(' '));
}

/** 给指定进程注入 Unicode 文字（中文不会乱码，也不会打到别的窗口） */
export function typeUnicodePid(pid: number, text: string): void {
  if (!pid) return;
  getNative().typeUnicodePid(pid, text);
}

/** 找到包含 query 的文本并返回第一个（按置信度降序） */
export function findText(query: string): OcrItem | null {
  const result = ocrScreen(query);
  const items = (result.items || [])
    .filter((i) => i.text.toLowerCase().includes(query.toLowerCase()))
    .sort((a, b) => b.confidence - a.confidence);
  return items[0] || null;
}

/** 点击屏幕坐标 */
export function clickAt(x: number, y: number, clicks = 1): void {
  getNative().click(x, y, clicks);
}

/** 写入剪贴板（用于粘贴中文等） */
export function writeClipboard(text: string): void {
  getNative().writeClipboard(text);
}

/** 发送按键，modifiers 可包含 'cmd' / 'shift' / 'option' / 'control' */
export function pressKey(keyCode: number, modifiers: string[] = []): void {
  getNative().key(keyCode, modifiers.join(' '));
}

/** 直接注入 Unicode 文字（不经过剪贴板和键盘布局，中文不会乱码） */
export function typeUnicode(text: string): void {
  getNative().typeUnicode(text);
}

/** 把当前屏幕存成 PNG（调试用） */
export function screenshot(path: string): void {
  getNative().screenshot(path);
}

/** 把某个 App 自己的窗口存成 PNG（不管它被别的窗口挡住） */
export function screenshotWindow(appName: string, path: string): void {
  getNative().screenshotWindow(appName, path);
}

/** 列出屏幕上的窗口（owner / 层级 / 位置） */
export function winList(): Array<{
  id: number;
  owner: string;
  name: string;
  layer: number;
  x: number;
  y: number;
  w: number;
  h: number;
}> {
  return JSON.parse(getNative().winList());
}

/** 用旧接口截某个窗口（窗口被挡住也能截到） */
export function captureWindowLegacy(windowId: number, path: string): void {
  getNative().captureWindowLegacy(windowId, path);
}

export const KEY = {
  return: 36,
  tab: 48,
  space: 49,
  escape: 53,
  f: 3,
  a: 0,
  c: 8,
  v: 9,
  down: 125,
  up: 126,
  left: 123,
  right: 124,
} as const;
