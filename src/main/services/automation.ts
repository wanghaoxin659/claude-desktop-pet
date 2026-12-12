/**
 * macOS 桌面自动化服务 - 基于 AppleScript + Accessibility API
 * 支持：任意应用的 UI 操作、跨应用工作流
 */
import { execFile, execFileSync, spawn } from 'child_process';
import { promisify } from 'util';
import * as path from 'path';
import { runOsaNative } from './nativeOsa';
import { writeClipboard as nativeWriteClipboard, pressKey as nativePressKey, KEY as NATIVE_KEY } from './nativeScreen';

const execFileAsync = promisify(execFile);

/**
 * 用 pbcopy 把文本写进剪贴板（原生模块不可用时的回退；UTF-8 正确）
 */
async function writeClipboardViaPbcopy(text: string): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const child = spawn('pbcopy', { stdio: ['pipe', 'ignore', 'ignore'] });
    child.on('error', reject);
    child.on('close', (code: number) =>
      code === 0 ? resolve() : reject(new Error(`pbcopy exit code ${code}`))
    );
    child.stdin?.end(text, 'utf8');
  });
}

let cachedOsaPath: string | null = null;

/**
 * macOS 会把 /usr/bin/osascript 当成独立的 TCC 客户端，
 * 即使宿主 App 有辅助功能权限，子进程 osascript 仍会被拒。
 * 复制一份并重签成普通二进制后，它就作为本 App 的子进程继承授权。
 */
export function getOsaPath(): string {
  if (process.platform !== 'darwin') return 'osascript';
  if (cachedOsaPath) return cachedOsaPath;
  try {
    const fs = require('fs') as typeof import('fs');
    const { app } = require('electron') as typeof import('electron');
    const src = '/usr/bin/osascript';
    const dest = path.join(app.getPath('userData'), 'claude-pet-osa');
    if (!fs.existsSync(dest)) {
      fs.copyFileSync(src, dest);
      execFileSync('/usr/bin/codesign', ['-f', '-s', '-', dest], { stdio: 'ignore' });
    }
    cachedOsaPath = dest;
    return dest;
  } catch {
    return 'osascript';
  }
}

/** 缺少辅助功能权限时，顺手打开系统设置页面 */
function openAccessibilitySettings(): void {
  try {
    const { shell } = require('electron');
    shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility');
  } catch {
    /* 忽略 */
  }
}

export interface UIElement {
  role: string;
  title?: string;
  description?: string;
  value?: string;
  position?: { x: number; y: number };
  size?: { width: number; height: number };
  children?: UIElement[];
  enabled?: boolean;
  focused?: boolean;
  selected?: boolean;
}

export interface AutomationAction {
  type: 'click' | 'doubleClick' | 'rightClick' | 'type' | 'keyDown' | 'keyUp' | 'scroll' | 'wait' | 'find' | 'findAll';
  target?: string | {
    role?: string;
    title?: string;
    description?: string;
    value?: string;
    index?: number;
  }; // 元素查找器
  text?: string;
  key?: string;
  modifiers?: string[];
  x?: number;
  y?: number;
  deltaX?: number;
  deltaY?: number;
  duration?: number; // 等待毫秒数
}

export interface AutomationScript {
  name: string;
  description: string;
  actions: AutomationAction[];
}

export class AutomationService {
  private static instance: AutomationService;
  private runningScripts: Map<string, AbortController> = new Map();

  static getInstance(): AutomationService {
    if (!AutomationService.instance) {
      AutomationService.instance = new AutomationService();
    }
    return AutomationService.instance;
  }

  /**
   * 执行 AppleScript 并返回结果
   */
  private async runAppleScript(script: string): Promise<string> {
    try {
      return runOsaNative(script).trim();
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      if (/-1743|not allowed assistive access|not authorized|not permitted/i.test(detail)) {
        openAccessibilitySettings();
        throw new Error(
          '缺少「辅助功能」权限：请在打开的 系统设置 → 隐私与安全性 → 辅助功能 里把「Claude Desktop Pet」打开，然后再说一次'
        );
      }
      throw new Error(`AppleScript 执行失败: ${detail}`);
    }
  }

  /** 导出菜单树，用于找快捷键（AppleScript 版） */
  async dumpMenuTree(appName: string): Promise<string> {
    const safe = appName.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    const script = `
      on dumpItems(m, depth)
        set out to {}
        try
          repeat with it in (menu items of m)
            try
              set end of out to depth & "|" & (name of it)
            on error
              set end of out to depth & "|<unnamed>"
            end try
            try
              set sub to menu 1 of it
              set out to out & my dumpItems(sub, depth + 1)
            end try
          end repeat
        end try
        return out
      end dumpItems

      set output to {}
      tell application "System Events"
        tell process "${safe}"
          set mb to menu bar 1
          repeat with mbi in (menu bar items of mb)
            try
              set end of output to "0|" & (name of mbi)
            on error
              set end of output to "0|<no-name>"
            end try
            try
              set sub to menu 1 of mbi
              set output to output & my dumpItems(sub, 1)
            on error errMsg
              set end of output to "1|menu err: " & errMsg
            end try
          end repeat
        end tell
      end tell
      return output
    `;
    try {
      return runOsaNative(script);
    } catch (error) {
      const e = error as Error;
      return `ERROR: ${e?.message || String(error)}\nSTACK: ${e?.stack || ''}`;
    }
  }

  /**
   * 获取应用的 Accessibility 树（用 JXA，比 AppleScript 递归稳）
   */
  async getAccessibilityTree(appName: string): Promise<UIElement> {
    if (process.platform !== 'darwin') {
      throw new Error('界面元素读取目前只支持 macOS');
    }

    const script = `
      var __PET_APP = ${JSON.stringify(appName)};
      function run() {
        var appName = __PET_APP;
        var se = Application('System Events');
        var proc;
        try {
          proc = se.processes.byName(appName);
          if (!proc.exists()) return JSON.stringify({ error: '应用没有在运行：' + appName });
        } catch (e) {
          return JSON.stringify({ error: '找不到应用：' + appName });
        }
        var out = [];
        var MAX = 400;
        function text(v) {
          try { return v === null || v === undefined ? '' : String(v); } catch (e) { return ''; }
        }
        function walk(el, depth) {
          if (out.length >= MAX) return;
          var item = { depth: depth };
          try { item.role = text(el.role()); } catch (e) { item.role = 'unknown'; }
          // 跳过菜单栏，真正有用的界面在窗口里
          if (item.role === 'AXMenuBar' || item.role === 'AXMenu' || item.role === 'AXMenuBarItem' || item.role === 'AXMenuItem') {
            return;
          }
          try { item.title = text(el.title()); } catch (e) {}
          try { item.description = text(el.description()); } catch (e) {}
          try { item.value = text(el.value()); } catch (e) {}
          try { var p = el.position(); if (p) item.position = { x: p[0], y: p[1] }; } catch (e) {}
          try { var s = el.size(); if (s) item.size = { width: s[0], height: s[1] }; } catch (e) {}
          out.push(item);
          var kids = [];
          try { kids = el.uiElements(); } catch (e) { kids = []; }
          for (var i = 0; i < kids.length; i++) walk(kids[i], depth + 1);
        }
        var windows = [];
        try { windows = proc.windows(); } catch (e) { windows = []; }
        for (var wi = 0; wi < windows.length; wi++) walk(windows[wi], 0);
        return JSON.stringify({ app: appName, count: out.length, elements: out });
      }
    `;

    let stdout: string;
    try {
      stdout = runOsaNative(script, 'JavaScript');
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      if (/not allowed assistive access|not authorized|permission|-1743|-25211/i.test(detail)) {
        openAccessibilitySettings();
        throw new Error(
          '缺少「辅助功能」权限：请在打开的 系统设置 → 隐私与安全性 → 辅助功能 里把「Claude Desktop Pet」打开，然后再说一次'
        );
      }
      throw new Error(`读取界面失败：${detail.slice(0, 200)}`);
    }

    const data = JSON.parse(stdout.trim() || '{}');
    if (data.error === 'permission') {
      openAccessibilitySettings();
      throw new Error(
        '缺少「辅助功能」权限：请在打开的 系统设置 → 隐私与安全性 → 辅助功能 里把「Claude Desktop Pet」打开，然后再说一次'
      );
    }
    if (data.error) {
      throw new Error(data.error);
    }

    const flat: Array<UIElement & { depth: number }> = data.elements || [];
    const root: UIElement = { role: 'root', children: [] };
    const stack: Array<{ node: UIElement; depth: number }> = [{ node: root, depth: -1 }];
    for (const item of flat) {
      while (stack.length > 0 && stack[stack.length - 1].depth >= item.depth) {
        stack.pop();
      }
      const parent = stack[stack.length - 1].node;
      const node: UIElement = {
        role: item.role || 'unknown',
        title: item.title || undefined,
        description: item.description || undefined,
        value: item.value || undefined,
        position: item.position,
        size: item.size,
        children: [],
      };
      if (!parent.children) parent.children = [];
      parent.children.push(node);
      stack.push({ node, depth: item.depth });
    }
    return root;
  }

  private parseAccessibilityTree(text: string): UIElement {
    const lines = text.trim().split('\n').filter(l => l);
    const root: UIElement = { role: 'root', children: [] };
    const stack: { element: UIElement; depth: number }[] = [{ element: root, depth: -1 }];

    for (const line of lines) {
      const match = line.match(/^(\s*)(.+)$/);
      if (!match) continue;
      const depth = match[1].length / 2;
      const parts = match[2].split('|');
      const [role, title, description, value, enabled, position, size] = parts;

      const element: UIElement = {
        role: role.trim(),
        title: title?.trim() || undefined,
        description: description?.trim() || undefined,
        value: value?.trim() || undefined,
        enabled: enabled?.trim() !== 'false',
      };

      if (position) {
        const posMatch = position.match(/(-?\d+),\s*(-?\d+)/);
        if (posMatch) element.position = { x: parseInt(posMatch[1]), y: parseInt(posMatch[2]) };
      }
      if (size) {
        const sizeMatch = size.match(/(\d+),\s*(\d+)/);
        if (sizeMatch) element.size = { width: parseInt(sizeMatch[1]), height: parseInt(sizeMatch[2]) };
      }

      // 找到父级
      while (stack.length > 0 && stack[stack.length - 1].depth >= depth) {
        stack.pop();
      }
      const parent = stack[stack.length - 1].element;
      if (!parent.children) parent.children = [];
      parent.children.push(element);
      stack.push({ element, depth });
    }

    return root;
  }

  /**
   * 查找元素（支持多种选择器）
   */
  async findElement(appName: string, selector: {
    role?: string;
    title?: string;
    description?: string;
    value?: string;
    index?: number;
  }): Promise<UIElement | null> {
    const tree = await this.getAccessibilityTree(appName);
    const result = this.searchElement(tree, selector);
    return result ? result.element : null;
  }

  private searchElement(element: UIElement, selector: any, currentIndex: number = 0): { element: UIElement; index: number } | null {
    let idx = currentIndex;
    const matches = (el: UIElement) => {
      if (selector.role && el.role !== selector.role) return false;
      if (selector.title && (!el.title || !el.title.includes(selector.title))) return false;
      if (selector.description && (!el.description || !el.description.includes(selector.description))) return false;
      if (selector.value && (!el.value || !el.value.includes(selector.value))) return false;
      return true;
    };

    if (matches(element)) {
      if (selector.index === undefined || selector.index === idx) {
        return { element, index: idx };
      }
      idx++;
    }

    if (element.children) {
      for (const child of element.children) {
        const result = this.searchElement(child, selector, idx);
        if (result) return result;
        idx = result.index;
      }
    }
    return null;
  }

  /**
   * 点击元素
   */
  async clickElement(appName: string, selector: any, options: { double?: boolean; right?: boolean } = {}): Promise<boolean> {
    const found = await this.findElement(appName, selector);
    if (!found || !found.position) return false;

    const { x, y } = found.position;
    const { width, height } = found.size || { width: 0, height: 0 };
    const cx = x + width / 2;
    const cy = y + height / 2;

    const script = `
      tell application "System Events"
        tell process "${this.escapeAppleScriptString(appName)}"
          ${options.right ? 'right click' : options.double ? 'double click' : 'click'} at {${cx}, ${cy}}
        end tell
      end tell
    `;
    await this.runAppleScript(script);
    return true;
  }

  /**
   * 输入文本
   */
  async typeText(appName: string, text: string): Promise<boolean> {
    // System Events 的 keystroke 遇到中文/非 ASCII 会按当前键盘布局转换成乱码
    // （实测「你好世界 abc 稻香」→「啊啊啊啊啊不错a a」）。统一改成「写剪贴板 + Cmd+V」。
    if (process.platform === 'darwin') {
      try {
        nativeWriteClipboard(text);
        nativePressKey(NATIVE_KEY.v, ['cmd']);
        return true;
      } catch (nativeError) {
        // 原生模块不可用：退回 pbcopy + Cmd+V（仍然不用 keystroke 打正文）
        try {
          await writeClipboardViaPbcopy(text);
          await this.runAppleScript(
            'tell application "System Events" to keystroke "v" using command down'
          );
          return true;
        } catch (fallbackError) {
          throw new Error(
            `输入文字失败：${String(nativeError)}；回退方案也失败：${String(fallbackError)}`
          );
        }
      }
    }
    const escaped = text
      .replace(/\\/g, '\\\\')
      .replace(/"/g, '\\"')
      .replace(/\n/g, '\\n')
      .replace(/\t/g, '\\t');
    const script = `
      tell application "System Events"
        keystroke "${escaped}"
      end tell
    `;
    await this.runAppleScript(script);
    return true;
  }

  /**
   * 按键组合
   */
  async keyCombo(appName: string, key: string, modifiers: string[] = []): Promise<boolean> {
    // 非 ASCII 的「按键」其实是正文，AppleScript keystroke 打中文必然乱码
    if (/[^\x00-\x7F]/.test(key)) {
      throw new Error(`「${key}」不是按键。要输入这段文字请用 automate_type 或 screen_type。`);
    }
    const modMap: Record<string, string> = {
      'command': 'command down',
      'cmd': 'command down',
      'option': 'option down',
      'alt': 'option down',
      'shift': 'shift down',
      'control': 'control down',
      'ctrl': 'control down',
    };
    const mods = modifiers.map(m => modMap[m.toLowerCase()] || m).join(', ');
    const script = `
      tell application "System Events"
        tell process "${this.escapeAppleScriptString(appName)}"
          keystroke "${key}" using {${mods}}
        end tell
      end tell
    `;
    await this.runAppleScript(script);
    return true;
  }

  /**
   * 等待元素出现
   */
  async waitForElement(appName: string, selector: any, timeout = 10000, interval = 500): Promise<UIElement | null> {
    const start = Date.now();
    while (Date.now() - start < timeout) {
      const found = await this.findElement(appName, selector);
      if (found) return found;
      await new Promise(r => setTimeout(r, interval));
    }
    return null;
  }

  /**
   * 滚动
   */
  async scroll(appName: string, deltaX: number, deltaY: number): Promise<boolean> {
    const script = `
      tell application "System Events"
        tell process "${this.escapeAppleScriptString(appName)}"
          scroll {${deltaX}, ${deltaY}}
        end tell
      end tell
    `;
    await this.runAppleScript(script);
    return true;
  }

  /**
   * 获取应用所有窗口
   */
  async getWindows(appName: string): Promise<Array<{ title: string; bounds: { x: number; y: number; width: number; height: number } }>> {
    const script = `
      var __PET_APP = ${JSON.stringify(appName)};
      function run() {
        var se = Application('System Events');
        try {
          var proc = se.processes.byName(__PET_APP);
          if (!proc.exists()) return JSON.stringify({ error: '应用没有在运行：' + __PET_APP });
          var list = proc.windows();
          var out = [];
          for (var i = 0; i < list.length; i++) {
            var w = list[i];
            var p = [0, 0], s = [0, 0], t = '';
            try { p = w.position(); } catch (e) {}
            try { s = w.size(); } catch (e) {}
            try { t = String(w.name()); } catch (e) {}
            out.push({ title: t, bounds: { x: p[0], y: p[1], width: s[0], height: s[1] } });
          }
          return JSON.stringify(out);
        } catch (e) {
          return JSON.stringify({ error: String(e) });
        }
      }
    `;
    try {
      const stdout = runOsaNative(script, 'JavaScript');
      const data = JSON.parse(stdout.trim() || '[]');
      if (!Array.isArray(data)) {
        throw new Error(data.error || '读取窗口失败');
      }
      return data;
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      if (/not allowed assistive access|not authorized|permission|-1743|-25211/i.test(detail)) {
        openAccessibilitySettings();
        throw new Error('缺少「辅助功能」权限：请在打开的 系统设置里授权后再说一次');
      }
      throw new Error(`读取窗口失败：${detail.slice(0, 200)}`);
    }
  }

  /**
   * 激活应用（置前）
   */
  async activateApp(appName: string): Promise<boolean> {
    const script = `
      tell application "${this.escapeAppleScriptString(appName)}"
        activate
      end tell
    `;
    await this.runAppleScript(script);
    await new Promise(r => setTimeout(r, 500));
    return true;
  }

  /**
   * 执行自动化脚本（多步骤）
   */
  async runScript(script: AutomationScript, appName: string): Promise<{ success: boolean; results: any[] }> {
    const results = [];
    for (const action of script.actions) {
      try {
        let result: any = null;
        switch (action.type) {
          case 'click':
            result = await this.clickElement(appName, action.target || {}, { double: false, right: false });
            break;
          case 'doubleClick':
            result = await this.clickElement(appName, action.target || {}, { double: true });
            break;
          case 'rightClick':
            result = await this.clickElement(appName, action.target || {}, { right: true });
            break;
          case 'type':
            result = await this.typeText(appName, action.text || '');
            break;
          case 'keyDown':
            result = await this.keyCombo(appName, action.key || '', action.modifiers || []);
            break;
          case 'scroll':
            result = await this.scroll(appName, action.deltaX || 0, action.deltaY || 0);
            break;
          case 'wait':
            await new Promise(r => setTimeout(r, action.duration || 1000));
            result = true;
            break;
          case 'find':
            result = await this.findElement(appName, (typeof action.target === 'object' ? action.target : {}) || {});
            break;
        }
        results.push({ action: action.type, success: true, result });
      } catch (error) {
        results.push({ action: action.type, success: false, error: String(error) });
        if (action.type !== 'wait') break; // 非等待动作失败则停止
      }
    }
    return { success: results.every(r => r.success), results };
  }

  /**
   * 预设脚本：打开音乐并播放
   */
  getMusicPlayScript(songName: string): AutomationScript {
    return {
      name: 'play_music',
      description: `打开音乐软件并播放 "${songName}"`,
      actions: [
        { type: 'wait', duration: 1000 },
        { type: 'find', target: { role: 'AXTextField', description: '搜索' } },
        { type: 'click', target: { role: 'AXTextField', description: '搜索' } },
        { type: 'type', text: songName },
        { type: 'keyDown', key: '\r', modifiers: [] },
        { type: 'wait', duration: 2000 },
        { type: 'find', target: { role: 'AXRow', title: songName } },
        { type: 'doubleClick', target: { role: 'AXRow', title: songName } },
      ],
    };
  }

  /**
   * 预设脚本：抖音搜索主播
   */
  getDouyinSearchScript(streamerName: string): AutomationScript {
    return {
      name: 'douyin_search',
      description: `打开抖音并搜索主播 "${streamerName}"`,
      actions: [
        { type: 'wait', duration: 2000 },
        { type: 'find', target: { role: 'AXTextField', description: '搜索' } },
        { type: 'click', target: { role: 'AXTextField', description: '搜索' } },
        { type: 'type', text: streamerName },
        { type: 'keyDown', key: '\r', modifiers: [] },
        { type: 'wait', duration: 2000 },
      ],
    };
  }

  /**
   * 预设脚本：打开应用并执行操作
   */
  getGenericScript(appName: string, steps: AutomationAction[]): AutomationScript {
    return {
      name: `generic_${appName}`,
      description: `在 ${appName} 中执行自定义操作`,
      actions: steps,
    };
  }

  private escapeAppleScriptString(str: string): string {
    return str.replace(/"/g, '\\"').replace(/\\/g, '\\\\');
  }
}

export const automationService = AutomationService.getInstance();