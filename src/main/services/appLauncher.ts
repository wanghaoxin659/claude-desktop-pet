/**
 * 应用启动服务 - 跨平台打开应用程序
 */
import { spawn } from 'child_process';
import path from 'path';
import * as electron from 'electron';
import type { AppLaunchRequest, AppLaunchResult } from '@shared/types';
import { MemoryService } from './memory';
import { runOsaNative } from './nativeOsa';
import {
  ocrScreen,
  ocrWindow,
  clickAt as screenClick,
  clickPid as screenClickPid,
  typeUnicodePid as screenTypeUnicodePid,
  keyPid as screenKeyPid,
  writeClipboard as screenWriteClipboard,
  readClipboard as screenReadClipboard,
  pressKey as screenPressKey,
  winList as screenWinList,
  frontmostApp as screenFrontmostApp,
  typeUnicode as screenTypeUnicodeNative,
  screenshot as captureScreen,
  KEY as SCREEN_KEY,
  OcrItem,
  WindowInfo,
} from './nativeScreen';

const { app, shell } = electron;

let petWindowRef: Electron.BrowserWindow | null = null;

export function setPetWindowRef(window: Electron.BrowserWindow | null): void {
  petWindowRef = window;
}

export class AppLauncherService {
  private memoryService: MemoryService;
  private appCache: Map<string, string[]> = new Map();

  constructor() {
    this.memoryService = MemoryService.getInstance();
    this.buildAppCache();
  }

  private buildAppCache(): void {
    const platform = process.platform;

    if (platform === 'darwin') {
      this.appCache.set('finder', ['open', '-a', 'Finder']);
      this.appCache.set('maps', ['open', '-a', 'Maps']);
      this.appCache.set('map', ['open', '-a', 'Maps']);
      this.appCache.set('地图', ['open', '-a', 'Maps']);
      this.appCache.set('apple maps', ['open', '-a', 'Maps']);
      this.appCache.set('reminders', ['open', '-a', 'Reminders']);
      this.appCache.set('messages', ['open', '-a', 'Messages']);
      this.appCache.set('facetime', ['open', '-a', 'FaceTime']);
      this.appCache.set('news', ['open', '-a', 'News']);
      this.appCache.set('podcasts', ['open', '-a', 'Podcasts']);
      this.appCache.set('books', ['open', '-a', 'Books']);
      this.appCache.set('home', ['open', '-a', 'Home']);
      this.appCache.set('shortcuts', ['open', '-a', 'Shortcuts']);
      this.appCache.set('app store', ['open', '-a', 'App Store']);
      this.appCache.set('activity monitor', ['open', '-a', 'Activity Monitor']);
      this.appCache.set('pages', ['open', '-a', 'Pages']);
      this.appCache.set('numbers', ['open', '-a', 'Numbers']);
      this.appCache.set('keynote', ['open', '-a', 'Keynote']);
      this.appCache.set('safari', ['open', '-a', 'Safari']);
      this.appCache.set('chrome', ['open', '-a', 'Google Chrome']);
      this.appCache.set('vscode', ['open', '-a', 'Visual Studio Code']);
      this.appCache.set('code', ['open', '-a', 'Visual Studio Code']);
      this.appCache.set('terminal', ['open', '-a', 'Terminal']);
      this.appCache.set('iterm', ['open', '-a', 'iTerm']);
      this.appCache.set('notes', ['open', '-a', 'Notes']);
      this.appCache.set('calendar', ['open', '-a', 'Calendar']);
      this.appCache.set('mail', ['open', '-a', 'Mail']);
      this.appCache.set('music', ['open', '-a', 'Music']);
      this.appCache.set('photos', ['open', '-a', 'Photos']);
      this.appCache.set('settings', ['open', '-a', 'System Settings']);
      this.appCache.set('preferences', ['open', '-a', 'System Settings']);
      this.appCache.set('calculator', ['open', '-a', 'Calculator']);
      this.appCache.set('preview', ['open', '-a', 'Preview']);
      this.appCache.set('textedit', ['open', '-a', 'TextEdit']);
      this.appCache.set('xcode', ['open', '-a', 'Xcode']);
      this.appCache.set('docker', ['open', '-a', 'Docker']);
      this.appCache.set('discord', ['open', '-a', 'Discord']);
      this.appCache.set('slack', ['open', '-a', 'Slack']);
      this.appCache.set('wechat', ['open', '-a', 'WeChat']);
      this.appCache.set('qq', ['open', '-a', 'QQ']);
    } else if (process.platform === 'win32') {
      this.appCache.set('explorer', ['explorer']);
      this.appCache.set('chrome', ['cmd', '/c', 'start', 'chrome']);
      this.appCache.set('edge', ['cmd', '/c', 'start', 'msedge']);
      this.appCache.set('vscode', ['code']);
      this.appCache.set('code', ['code']);
      this.appCache.set('notepad', ['notepad']);
      this.appCache.set('cmd', ['cmd']);
      this.appCache.set('powershell', ['powershell']);
      this.appCache.set('terminal', ['wt']);
      this.appCache.set('calculator', ['calc']);
      this.appCache.set('settings', ['start', 'ms-settings:']);
      this.appCache.set('control', ['control']);
      this.appCache.set('taskmgr', ['taskmgr']);
      this.appCache.set('discord', ['cmd', '/c', 'start', '', 'discord']);
      this.appCache.set('slack', ['cmd', '/c', 'start', '', 'slack']);
      this.appCache.set('wechat', ['cmd', '/c', 'start', '', 'wechat']);
      this.appCache.set('qq', ['cmd', '/c', 'start', '', 'qq']);
    } else {
      this.appCache.set('files', ['xdg-open', '.']);
      this.appCache.set('chrome', ['google-chrome']);
      this.appCache.set('firefox', ['firefox']);
      this.appCache.set('vscode', ['code']);
      this.appCache.set('code', ['code']);
      this.appCache.set('terminal', ['gnome-terminal']);
      this.appCache.set('settings', ['gnome-control-center']);
      this.appCache.set('calculator', ['gnome-calculator']);
      this.appCache.set('discord', ['discord']);
      this.appCache.set('slack', ['slack']);
    }
  }

  async launch(request: AppLaunchRequest): Promise<AppLaunchResult> {
    try {
      const command = this.resolveCommand(request.appName);
      const [executable, ...rest] = command;
      const args = [...rest, ...(request.args || [])];

      await this.rememberAppUsage(request.appName);

      if (process.platform === 'darwin' && executable === 'open') {
        return await this.openMacApp(args, request);
      }

      return await this.spawnDetached(
        executable,
        args,
        request,
        process.platform === 'win32' && executable === 'cmd'
      );
    } catch (error) {
      return {
        success: false,
        error: this.friendlyError(error, request.appName),
        request,
      };
    }
  }

  private async openMacApp(args: string[], request: AppLaunchRequest): Promise<AppLaunchResult> {
    return new Promise((resolve) => {
      let settled = false;
      const finish = (result: AppLaunchResult) => {
        if (!settled) {
          settled = true;
          resolve(result);
        }
      };

      let child;
      try {
        child = spawn('open', args, { stdio: ['ignore', 'ignore', 'pipe'] });
      } catch (error) {
        return finish({ success: false, error: this.friendlyError(error, request.appName), request });
      }

      let stderr = '';
      child.stderr?.on('data', (chunk: Buffer) => {
        stderr += chunk.toString();
      });

      child.once('error', (error) => {
        finish({ success: false, error: this.friendlyError(error, request.appName), request });
      });

      child.once('exit', (code) => {
        if (code === 0) {
          finish({ success: true, pid: child.pid, request });
        } else {
          const detail = stderr.trim();
          const notFound = /unable to find|does not exist|not found/i.test(detail);
          finish({
            success: false,
            error: notFound
              ? '没有找到应用。试试说"打开地图 / 打开 Safari / 打开计算器"这类系统应用。'
              : '启动失败' + (detail ? '：' + detail : ''),
            request,
          });
        }
      });
    });
  }

  private async spawnDetached(executable: string, args: string[], request: AppLaunchRequest, useShell = false): Promise<AppLaunchResult> {
    return new Promise((resolve) => {
      let settled = false;
      const finish = (result: AppLaunchResult) => {
        if (!settled) {
          settled = true;
          resolve(result);
        }
      };

      let child;
      try {
        child = spawn(executable, args, { detached: true, stdio: 'ignore', shell: useShell });
      } catch (error) {
        return finish({ success: false, error: this.friendlyError(error, request.appName), request });
      }

      child.once('error', (error) => {
        finish({ success: false, error: this.friendlyError(error, request.appName), request });
      });

      child.once('spawn', () => {
        child.unref();
        finish({ success: true, pid: child.pid, request });
      });
    });
  }

  private friendlyError(error: unknown, appName: string): string {
    const message = error instanceof Error ? error.message : String(error);
    if (/ENOENT/i.test(message)) {
      return '没有找到应用"' + appName + '"。可以试试说"打开地图 / 打开 Safari / 打开计算器"这类系统应用。';
    }
    return '启动"' + appName + '"失败：' + message;
  }

  /** 进程内执行 AppleScript（继承本 App 的辅助功能授权） */
  private async runOsa(script: string): Promise<{ ok: boolean; stdout: string; stderr: string; error: string }> {
    try {
      return { ok: true, stdout: runOsaNative(script).trim(), stderr: '', error: '' };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return { ok: false, stdout: '', stderr: message, error: message };
    }
  }

  async openFile(filePath: string): Promise<AppLaunchResult> {
    try {
      const resolvedPath = path.resolve(filePath);
      await shell.openPath(resolvedPath);
      return { success: true, request: { appName: 'open-file', args: [filePath] } };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : String(error),
        request: { appName: 'open-file', args: [filePath] },
      };
    }
  }

  async openUrl(url: string): Promise<AppLaunchResult> {
    try {
      await shell.openExternal(url);
      return { success: true, request: { appName: 'open-url', args: [url] } };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : String(error),
        request: { appName: 'open-url', args: [url] },
      };
    }
  }

  /** 中文/别名 -> macOS 应用真实名称 */
  private static readonly APP_ALIASES: Record<string, string> = {
    '计算器': 'Calculator',
    '日历': 'Calendar',
    '备忘录': 'Notes',
    '提醒事项': 'Reminders',
    '地图': 'Maps',
    '邮件': 'Mail',
    '信息': 'Messages',
    '照片': 'Photos',
    '相机': 'Photo Booth',
    '天气': 'Weather',
    '时钟': 'Clock',
    '预览': 'Preview',
    '文本编辑': 'TextEdit',
    '终端': 'Terminal',
    '活动监视器': 'Activity Monitor',
    '系统设置': 'System Settings',
    '系统偏好设置': 'System Settings',
    '访达': 'Finder',
    '音乐': 'Music',
    '播客': 'Podcasts',
    '图书': 'Books',
    '股市': 'Stocks',
    '语音备忘录': 'Voice Memos',
    '家庭': 'Home',
    '快捷指令': 'Shortcuts',
    '启动台': 'Launchpad',
    '相机胶卷': 'Photos',
    '谷歌浏览器': 'Google Chrome',
    '浏览器': 'Safari',
    '苹果音乐': 'Music',
    /** 第三方常用应用别名（使用实际安装的 app 名称） */
    '微信': '微信',
    'QQ': 'QQ',
    '波点音乐': '波点音乐',
    '网易云音乐': '网易云音乐',
    '抖音': '抖音',
    '快手': '快手',
    'B站': 'Bilibili',
    'Bilibili': 'Bilibili',
    'QQ音乐': 'QQ音乐',
    'Spotify': 'Spotify',
  };

  private normalizeAppName(appName: string): string {
    const key = (appName || '').trim();
    return AppLauncherService.APP_ALIASES[key] || AppLauncherService.APP_ALIASES[key.toLowerCase()] || key;
  }

  private resolveCommand(appName: string): string[] {
    const normalized = appName.toLowerCase().trim();

    if (this.appCache.has(normalized)) {
      return this.appCache.get(normalized)!;
    }

    for (const [key, cmd] of this.appCache.entries()) {
      if (key.startsWith(normalized) || normalized.startsWith(key)) {
        return cmd;
      }
    }

    if (process.platform === 'darwin') {
      // 到 /Applications 里找真正的 .app，支持中文名和任意已安装应用
      const resolved = this.normalizeAppName(appName);
      const installed = this.findInstalledApp(resolved);
      return ['open', '-a', installed || resolved];
    }
    if (process.platform === 'win32') {
      return ['cmd', '/c', 'start', '', appName];
    }
    return [normalized];
  }

  private async rememberAppUsage(appName: string): Promise<void> {
    const key = 'app:' + appName.toLowerCase();
    const existing = await this.memoryService.loadMemories({ key, limit: 1 });

    if (existing.length > 0) {
      const mem = existing[0];
      const ctx = (mem.context || {}) as Record<string, unknown>;
      await this.memoryService.updateMemory(mem.id, {
        context: { ...ctx, lastUsed: Date.now(), count: ((ctx.count as number) || 0) + 1 },
      });
    } else {
      await this.memoryService.saveMemory({
        type: 'app',
        key,
        value: appName,
        confidence: 0.8,
        context: { lastUsed: Date.now(), count: 1 },
      });
    }
  }

  getKnownApps(): string[] {
    return Array.from(this.appCache.keys()).sort();
  }

  addCustomApp(name: string, command: string[]): void {
    this.appCache.set(name.toLowerCase(), command);
  }

  // ============ UI Automation Tools ============

  async clickAt(x: number, y: number): Promise<{ success: boolean; error?: string }> {
    try {
      if (process.platform === 'darwin') {
        const clicked = await this.runOsa(
          'tell application "System Events" to click at {' + Math.round(x) + ', ' + Math.round(y) + '}'
        );
        if (!clicked.ok) return { success: false, error: clicked.error };
        return { success: true };
      } else if (process.platform === 'win32') {
        await this.runCommand('powershell', ['-c', 'Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.Cursor]::Position = New-Object System.Drawing.Point(' + Math.round(x) + ',' + Math.round(y) + '); Add-Type -AssemblyName Microsoft.VisualBasic; [Microsoft.VisualBasic.Interaction]::MouseClick("left")']);
        return { success: true };
      } else {
        await this.runCommand('xdotool', ['mousemove', String(Math.round(x)), String(Math.round(y)), 'click', '1']);
        return { success: true };
      }
    } catch (error) {
      return { success: false, error: this.friendlyError(error, 'click@' + x + ',' + y) };
    }
  }

  async typeText(text: string): Promise<{ success: boolean; error?: string }> {
    try {
      if (process.platform === 'darwin') {
        // 前台是桌宠自己的话，粘贴会进桌宠自己的输入框，等于什么都没做
        const guard = this.guardNotSelfTarget('输入文字');
        if (guard) return guard;
        // 通过剪贴板粘贴，中文和长文本都稳定（keystroke 处理中文会丢字）
        await new Promise<void>((resolve, reject) => {
          const { spawn } = require('child_process');
          const child = spawn('pbcopy');
          child.on('error', reject);
          child.on('close', (code: number) => (code === 0 ? resolve() : reject(new Error('pbcopy 失败'))));
          child.stdin?.end(text);
        });
        const result = await this.runOsa('tell application "System Events" to keystroke "v" using command down');
        if (!result.ok) {
          if (/-1743|not allowed assistive access|not authorized/i.test(result.stderr + result.error)) {
            this.openAccessibilitySettings();
            return {
              success: false,
              error: '缺少「辅助功能」权限：请在打开的 系统设置 → 隐私与安全性 → 辅助功能 里，把「Claude Desktop Pet」打开，然后再说一次',
            };
          }
          return { success: false, error: result.stderr || result.error || '输入失败' };
        }
        return { success: true };
      } else if (process.platform === 'win32') {
        await this.runCommand('powershell', ['-c', 'Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.SendKeys]::SendWait("' + text.replace(/"/g, '""') + '")']);
        return { success: true };
      } else {
        await this.runCommand('xdotool', ['type', '--clearmodifiers', text]);
        return { success: true };
      }
    } catch (error) {
      return { success: false, error: this.friendlyError(error, 'typeText') };
    }
  }

  async pressKey(key: string, modifiers: string[] = []): Promise<{ success: boolean; error?: string }> {
    try {
      if (process.platform === 'darwin') {
        // 前台是桌宠自己的话，Cmd+W / Cmd+Q 会把桌宠关掉，先拦住
        const guard = this.guardNotSelfTarget('按键');
        if (guard) return guard;
        // 非 ASCII 的「按键」其实是正文；AppleScript keystroke 打中文必然乱码
        if (/[^\x00-\x7F]/.test(key)) {
          return {
            success: false,
            error: `「${key}」不是按键。要输入这段文字请用 ui_type 或 screen_type。`,
          };
        }
        const modMap: Record<string, string> = {
          ctrl: 'control down',
          control: 'control down',
          cmd: 'command down',
          command: 'command down',
          alt: 'option down',
          option: 'option down',
          shift: 'shift down',
        };
        const mods = modifiers.map((m) => modMap[m.toLowerCase()] || '').filter(Boolean).join(', ');
        const keyCodeMap: Record<string, string> = {
          enter: '36',
          return: '36',
          escape: '53',
          esc: '53',
          tab: '48',
          space: '49',
          delete: '51',
          backspace: '51',
          left: '123',
          right: '124',
          down: '125',
          up: '126',
          home: '115',
          end: '119',
          pageup: '116',
          pagedown: '121',
          f2: '120',
        };
        const lower = key.toLowerCase();
        const suffix = mods ? ` using {${mods}}` : '';
        const script = keyCodeMap[lower]
          ? `tell application "System Events" to key code ${keyCodeMap[lower]}${suffix}`
          : `tell application "System Events" to keystroke "${key.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"${suffix}`;
        const result = await this.runOsa(script);
        if (!result.ok) {
          if (/-1743|not allowed assistive access|not authorized/i.test(result.stderr + result.error)) {
            this.openAccessibilitySettings();
            return {
              success: false,
              error: '缺少「辅助功能」权限：请在打开的 系统设置 → 隐私与安全性 → 辅助功能 里，把「Claude Desktop Pet」打开，然后再说一次',
            };
          }
          return { success: false, error: result.stderr || result.error || '按键失败' };
        }
        return { success: true };
      } else if (process.platform === 'win32') {
        const keyMap: Record<string, string> = { 'enter': '{ENTER}', 'esc': '{ESC}', 'tab': '{TAB}', 'space': ' ', 'delete': '{DEL}', 'left': '{LEFT}', 'right': '{RIGHT}', 'down': '{DOWN}', 'up': '{UP}' };
        const k = keyMap[key.toLowerCase()] || key;
        const mods = modifiers.map(m => ({ 'ctrl': '^', 'alt': '%', 'shift': '+' }[m] || '')).join('');
        await this.runCommand('powershell', ['-c', 'Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.SendKeys]::SendWait("' + mods + k + '")']);
        return { success: true };
      } else {
        const modMap: Record<string, string> = { 'ctrl': 'ctrl', 'alt': 'alt', 'shift': 'shift', 'cmd': 'super' };
        const mods = modifiers.map(m => modMap[m] || '').filter(Boolean).join('+');
        const keyStr = mods ? mods + '+' + key : key;
        await this.runCommand('xdotool', ['key', keyStr]);
        return { success: true };
      }
    } catch (error) {
      return { success: false, error: this.friendlyError(error, 'pressKey:' + key) };
    }
  }

  async scroll(direction: 'up' | 'down' | 'left' | 'right', amount: number = 3): Promise<{ success: boolean; error?: string }> {
    try {
      if (process.platform === 'darwin') {
        const clicks = amount * 3;
        const dir = direction === 'up' ? '-1' : direction === 'down' ? '1' : direction === 'left' ? '-1' : '1';
        const axis = direction === 'left' || direction === 'right' ? 'horizontal' : 'vertical';
        const scrolled = await this.runOsa('tell application "System Events" to repeat ' + clicks + ' times: scroll ' + axis + ' by ' + dir);
        if (!scrolled.ok) return { success: false, error: scrolled.error };
        return { success: true };
      } else if (process.platform === 'win32') {
        const delta = direction === 'up' ? '120' : direction === 'down' ? '-120' : direction === 'left' ? '-120' : '120';
        await this.runCommand('powershell', ['-c', 'Add-Type -AssemblyName System.Windows.Forms; $form = New-Object System.Windows.Forms.Form; $form.MouseWheel($null, New-Object System.Windows.Forms.MouseEventArgs("left",0,0,' + delta + ',0))']);
        return { success: true };
      } else {
        const btn = direction === 'up' ? '4' : direction === 'down' ? '5' : direction === 'left' ? '6' : '7';
        for (let i = 0; i < amount; i++) await this.runCommand('xdotool', ['click', btn]);
        return { success: true };
      }
    } catch (error) {
      return { success: false, error: this.friendlyError(error, 'scroll:' + direction) };
    }
  }

  async getMousePosition(): Promise<{ x: number; y: number }> {
    if (process.platform === 'darwin') {
      const { stdout } = await this.runOsa('tell application "System Events" to get the mouse location');
      const match = stdout.match(/(\d+), (\d+)/);
      if (match) return { x: parseInt(match[1]), y: parseInt(match[2]) };
    }
    return { x: 0, y: 0 };
  }

  async captureScreen(x?: number, y?: number, width?: number, height?: number): Promise<{ success: boolean; data?: string; error?: string }> {
    try {
      if (process.platform === 'darwin') {
        let cmd = 'screencapture -x';
        if (x !== undefined && y !== undefined && width !== undefined && height !== undefined) {
          cmd += ' -R' + Math.round(x) + ',' + Math.round(y) + ',' + Math.round(width) + ',' + Math.round(height);
        }
        const tmpPath = '/tmp/pet_screenshot_' + Date.now() + '.png';
        await this.runCommand('screencapture', ['-x', tmpPath]);
        const fs = require('fs');
        const data = fs.readFileSync(tmpPath);
        fs.unlinkSync(tmpPath);
        return { success: true, data: data.toString('base64') };
      }
      return { success: false, error: 'Screen capture only supported on macOS currently' };
    } catch (error) {
      return { success: false, error: this.friendlyError(error, 'captureScreen') };
    }
  }

  async ocrScreen(x?: number, y?: number, width?: number, height?: number): Promise<{ success: boolean; text?: string; error?: string }> {
    try {
      if (process.platform === 'darwin') {
        const tmpPath = '/tmp/pet_ocr_' + Date.now() + '.png';
        let cmd = 'screencapture -x';
        if (x !== undefined && y !== undefined && width !== undefined && height !== undefined) {
          cmd += ' -R' + Math.round(x) + ',' + Math.round(y) + ',' + Math.round(width) + ',' + Math.round(height);
        }
        await this.runCommand('screencapture', ['-x', '/tmp/pet_ocr_temp.png']);
        const { stdout } = await this.runCommand('tesseract', ['/tmp/pet_ocr_temp.png', 'stdout', '-l', 'chi_sim+eng']);
        return { success: true, text: stdout.trim() };
      }
      return { success: false, error: 'OCR only supported on macOS currently' };
    } catch (error) {
      return { success: false, error: this.friendlyError(error, 'ocrScreen') };
    }
  }

  async findTextOnScreen(text: string): Promise<{ success: boolean; positions?: Array<{x: number, y: number, width: number, height: number}>; error?: string }> {
    try {
      const ocrResult = await this.ocrScreen();
      if (!ocrResult.success || !ocrResult.text) {
        return { success: false, error: 'OCR failed' };
      }
      const lines = ocrResult.text.split('\n');
      const positions = [];
      lines.forEach((line, lineIndex) => {
        if (line.includes(text)) {
          positions.push({ x: 0, y: lineIndex * 20, width: text.length * 10, height: 20 });
        }
      });
      return { success: true, positions };
    } catch (error) {
      return { success: false, error: this.friendlyError(error, 'findTextOnScreen') };
    }
  }

  // ============ 桌宠控制 ============

  async setAnimation(animation: string, duration = 3000): Promise<{ success: boolean; error?: string }> {
    if (petWindowRef && !petWindowRef.isDestroyed()) {
      petWindowRef.webContents.send('pet:set-animation', { animation, duration });
      petWindowRef.webContents.send('pet:on-set-animation', { animation, duration });
      return { success: true };
    }
    return { success: false, error: '桌宠窗口还没准备好' };
  }

  async setMood(mood: string): Promise<{ success: boolean; error?: string }> {
    if (petWindowRef && !petWindowRef.isDestroyed()) {
      petWindowRef.webContents.send('pet:set-mood', mood);
      petWindowRef.webContents.send('pet:on-set-mood', mood);
      return { success: true };
    }
    return { success: false, error: '桌宠窗口还没准备好' };
  }

  // ============ 通用软件控制 ============

  /** 已安装应用缓存：小写名 -> .app 完整路径 */
  private installedAppsCache: Map<string, string> | null = null;

  /** 扫描系统里的 .app，支持任意应用（含中文名） */
  listInstalledApps(): string[] {
    return Array.from(this.scanInstalledApps().keys())
      .map((key) => path.basename(this.installedAppsCache!.get(key)!, '.app'))
      .sort((a, b) => a.localeCompare(b, 'zh-CN'));
  }

  private scanInstalledApps(): Map<string, string> {
    if (this.installedAppsCache) return this.installedAppsCache;
    const fs = require('fs') as typeof import('fs');
    const dirs = [
      '/Applications',
      '/System/Applications',
      '/System/Applications/Utilities',
      path.join(process.env.HOME || '', 'Applications'),
    ];
    const map = new Map<string, string>();
    for (const dir of dirs) {
      let entries: string[] = [];
      try {
        entries = fs.readdirSync(dir);
      } catch {
        continue;
      }
      for (const entry of entries) {
        if (!entry.endsWith('.app')) continue;
        const full = path.join(dir, entry);
        const name = entry.slice(0, -4);
        map.set(name.toLowerCase(), full);
      }
    }
    this.installedAppsCache = map;
    return map;
  }

  /** 模糊匹配已安装应用，返回 .app 完整路径 */
  private findInstalledApp(query: string): string | null {
    const apps = this.scanInstalledApps();
    const q = query.toLowerCase().trim();
    if (!q) return null;
    if (apps.has(q)) return apps.get(q)!;
    for (const [name, full] of apps.entries()) {
      if (name.includes(q) || q.includes(name)) return full;
    }
    // 去掉空格再比一次
    const compact = q.replace(/\s+/g, '');
    for (const [name, full] of apps.entries()) {
      if (name.replace(/\s+/g, '').includes(compact)) return full;
    }
    return null;
  }

  /** 把应用切到前台 */
  async activateApp(appName: string): Promise<{ success: boolean; error?: string }> {
    try {
      if (process.platform === 'darwin') {
        const resolved = this.normalizeAppName(appName);
        const appPath = this.findInstalledApp(resolved);
        const result = await this.tryRun('open', appPath ? ['-a', appPath] : ['-a', resolved]);
        if (!result.ok) {
          return { success: false, error: `没有找到应用「${appName}」` };
        }
        return { success: true };
      }
      if (process.platform === 'win32') {
        await this.tryRun('cmd', ['/c', 'start', '', appName]);
        return { success: true };
      }
      await this.tryRun('wmctrl', ['-a', appName]);
      return { success: true };
    } catch (error) {
      return { success: false, error: this.friendlyError(error, appName) };
    }
  }

  private static readonly SEARCH_SITES: Record<string, string> = {
    douyin: 'https://www.douyin.com/search/{q}',
    bilibili: 'https://search.bilibili.com/all?keyword={q}',
    youtube: 'https://www.youtube.com/results?search_query={q}',
    baidu: 'https://www.baidu.com/s?wd={q}',
    google: 'https://www.google.com/search?q={q}',
    zhihu: 'https://www.zhihu.com/search?type=content&q={q}',
    weibo: 'https://s.weibo.com/weibo?q={q}',
    xiaohongshu: 'https://www.xiaohongshu.com/search_result?keyword={q}',
    taobao: 'https://s.taobao.com/search?q={q}',
    jd: 'https://search.jd.com/Search?keyword={q}',
    github: 'https://github.com/search?q={q}',
    netease_music: 'https://music.163.com/#/search/m/?s={q}',
    qq_music: 'https://y.qq.com/n/ryqq/search?w={q}',
    ikea: 'https://www.ikea.cn/cn/zh/search/?q={q}',
  };

  /** 在指定网站搜索（打开浏览器结果页，最稳） */
  async searchWeb(query: string, site = 'baidu'): Promise<{ success: boolean; site: string; url?: string; error?: string }> {
    const key = (site || 'baidu').toLowerCase().trim();
    const template = AppLauncherService.SEARCH_SITES[key];
    if (!template) {
      return { success: false, site: key, error: `还不支持在「${site}」里搜索，可用：${Object.keys(AppLauncherService.SEARCH_SITES).join('、')}` };
    }
    // 防止双重编码：如果 query 看起来已经是 URL 编码过的（含 %XX），先解码再编码
    let cleanQuery = query;
    if (/%[0-9A-Fa-f]{2}/.test(query)) {
      try {
        cleanQuery = decodeURIComponent(query);
      } catch {
        // 解码失败则用原值
      }
    }
    const url = template.replace('{q}', encodeURIComponent(cleanQuery));
    try {
      await shell.openExternal(url);
      return { success: true, site: key, url };
    } catch (error) {
      return { success: false, site: key, url, error: error instanceof Error ? error.message : String(error) };
    }
  }

  /** 打开音乐并播放/搜索。优先本地资料库，其次打开搜索页 */
  async playMusic(
    songName: string,
    provider: 'apple_music' | 'spotify' | 'netease' | 'qq' = 'apple_music'
  ): Promise<{ success: boolean; mode?: string; url?: string; error?: string }> {
    const song = (songName || '').trim();
    if (!song) return { success: false, error: '歌名不能为空' };
    const escaped = song.replace(/\\/g, '\\\\').replace(/"/g, '\\"');

    try {
      if (provider === 'apple_music' || provider === 'spotify') {
        if (process.platform !== 'darwin') {
          return { success: false, error: 'Apple Music / Spotify 控制目前只支持 macOS' };
        }
        if (provider === 'apple_music') {
          // 1) 本地资料库里有就直接播
          const count = await this.runOsa(
            `tell application "Music" to (count of (every track whose name contains "${escaped}"))`
          );
          if (count.ok && parseInt(count.stdout.trim(), 10) > 0) {
            const play = await this.runOsa(
              `tell application "Music" to play (item 1 of (every track whose name contains "${escaped}"))`
            );
            if (play.ok) return { success: true, mode: 'library' };
          }
          // 2) 打开 Apple Music 搜索页（中国区曲库搜索接口不可靠，交给 App 搜索）
          const url = `music://music.apple.com/cn/search?term=${encodeURIComponent(song)}`;
          await shell.openExternal(url);
          return { success: true, mode: 'search', url };
        }
        const url = `spotify:search:${encodeURIComponent(song)}`;
        await shell.openExternal(url);
        return { success: true, mode: 'search', url };
      }

      if (provider === 'netease') {
        const url = `https://music.163.com/#/search/m/?s=${encodeURIComponent(song)}`;
        await shell.openExternal(url);
        return { success: true, mode: 'search', url };
      }

      const url = `https://y.qq.com/n/ryqq/search?w=${encodeURIComponent(song)}`;
      await shell.openExternal(url);
      return { success: true, mode: 'search', url };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : String(error) };
    }
  }

  /** 当前前台应用名 */
  private frontmostApp(): string {
    try {
      const out = runOsaNative(
        'tell application "System Events" to get name of first application process whose frontmost is true'
      );
      return (out || '').trim();
    } catch {
      return '';
    }
  }

  /** 有些 App 的进程名和显示名不一样（微信.app 的进程叫 WeChat） */
  private static readonly PROCESS_ALIASES: Record<string, string> = {
    '微信': 'WeChat',
    '企业微信': 'WeCom',
    '豆包': 'Doubao',
    '抖音': 'Douyin',
    '哔哩哔哩': 'Bilibili',
  };

  private processAlias(name: string): string | undefined {
    const hit = Object.keys(AppLauncherService.PROCESS_ALIASES).find(
      (k) => k.toLowerCase() === (name || '').toLowerCase()
    );
    return hit ? AppLauncherService.PROCESS_ALIASES[hit] : undefined;
  }

  /** 确保目标应用真的在最前面（我们的宠物窗口/别的窗口可能把焦点抢走了） */
  private async ensureFrontmost(appName: string, displayName: string): Promise<boolean> {
    const norm = (s: string) => (s || '').replace(/\s+/g, '').toLowerCase();
    const expected = new Set(
      [appName, displayName, this.processAlias(appName) || '', this.processAlias(displayName) || '']
        .filter(Boolean)
        .map(norm)
    );
    const same = (a: string): boolean => {
      const n = norm(a);
      if (!n) return false;
      for (const e of expected) {
        if (n === e || n.includes(e) || e.includes(n)) return true;
      }
      return false;
    };
    const targets = Array.from(expected);
    for (let attempt = 0; attempt < 4; attempt++) {
      const current = this.frontmostApp();
      if (same(current)) return true;
      this.debugLog('not-frontmost', { attempt, current, displayName });
      for (const t of targets) {
        try {
          runOsaNative(
            `tell application "System Events" to set frontmost of process "${t.replace(/"/g, '\\"')}" to true`
          );
        } catch {
          // 忽略，下面用 open -a 再试一次
        }
      }
      await this.activateApp(appName);
      await new Promise((r) => setTimeout(r, 900));
    }
    return same(this.frontmostApp());
  }

  /** 确认前台就是目标应用后再点，避免点到别的窗口里（屏保/聊天窗/编辑器） */
  private async clickInApp(
    appName: string,
    displayName: string,
    x: number,
    y: number,
    clicks: number
  ): Promise<boolean> {
    if (!(await this.ensureFrontmost(appName, displayName))) {
      this.debugLog('click-aborted', { reason: 'not-frontmost', current: this.frontmostApp(), x, y });
      return false;
    }
    screenClick(x, y, clicks);
    await new Promise((r) => setTimeout(r, 150));
    this.debugLog('clicked', { x, y, clicks, frontAfter: this.frontmostApp() });
    return true;
  }

  /** 屏幕 OCR 原始结果（失败返回空数组） */
  private screenItems(): OcrItem[] {
    try {
      return ocrScreen('').items || [];
    } catch {
      return [];
    }
  }

  /** 当前屏幕 OCR 结果，失败时能区分「看不到屏幕」和「没找到」 */
  private screenItemsChecked(): { ok: boolean; items: OcrItem[]; width: number; height: number; error?: string } {
    try {
      const result = ocrScreen('');
      return {
        ok: true,
        items: result.items || [],
        width: result.bounds?.width || 0,
        height: result.bounds?.height || 0,
      };
    } catch (error) {
      return { ok: false, items: [], width: 0, height: 0, error: this.describeScreenError(error) };
    }
  }

  /** 找到「搜索框回显」之外的结果行，避免点回自己刚输入的那行字 */
  private pickScreenResult(items: OcrItem[], query: string): OcrItem | null {
    const needle = AppLauncherService.normalizeOcrText(query);
    if (!needle) return null;
    const matches = items
      .filter(
        (i) =>
          i.confidence > 0.25 &&
          AppLauncherService.normalizeOcrText(i.text).includes(needle) &&
          !/^搜索/.test(i.text.trim())
      )
      .sort((a, b) => a.y - b.y);
    if (matches.length === 0) return null;
    if (matches.length === 1) return matches[0];
    const echo = matches[0];
    let below = matches.filter((m) => m.y > echo.y + echo.height + 8);
    if (below.length === 0) below = matches.slice(1);
    // 优先要「就是这首歌」的结果，别一上来选到 (Live)/(伴奏)/(Remix) 之类的变体
    return (
      below.find((m) => AppLauncherService.normalizeOcrText(m.text) === needle) ||
      below.find((m) => AppLauncherService.normalizeOcrText(m.text).startsWith(needle)) ||
      below[0]
    );
  }

  /** 播放诊断日志（写进 main.log，便于定位到底点到了哪里） */
  private summarize(items: OcrItem[]): string[] {
    return items
      .slice(0, 150)
      .map((i) => `${Math.round(i.x)},${Math.round(i.y)} c${i.confidence.toFixed(2)} ${i.text}`);
  }

  private debugLog(tag: string, payload: unknown): void {
    try {
      const fs = require('fs') as typeof import('fs');
      const { app } = require('electron') as typeof import('electron');
      fs.appendFileSync(
        path.join(app.getPath('logs'), 'main.log'),
        `[music-ocr] ${tag} ${JSON.stringify(payload)}\n`
      );
    } catch {
      // 忽略
    }
  }

  /** 屏幕上有没有播放进度（03:20 / 06:19 这种），用来确认真的在放 */
  private screenHasPlaybackProgress(items: OcrItem[]): boolean {
    return items.some((i) => /\d{1,2}:\d{2}\s*\/\s*\d{1,2}:\d{2}/.test(i.text));
  }

  /** 底部播放条上出现了这首歌，也算在播放 */
  private screenShowsSongInPlayer(items: OcrItem[], height: number, song: string): boolean {
    const needle = AppLauncherService.normalizeOcrText(song);
    if (!needle || height <= 0) return false;
    return items.some(
      (i) =>
        i.y > height * 0.72 &&
        i.text.length <= 40 &&
        AppLauncherService.normalizeOcrText(i.text).includes(needle)
    );
  }

  /** 综合判断是否真的在放这首歌 */
  private isPlayingSong(items: OcrItem[], height: number, song: string): boolean {
    return (
      this.screenHasPlaybackProgress(items) || this.screenShowsSongInPlayer(items, height, song)
    );
  }

  /** 在指定音乐应用里搜索并播放（依赖辅助功能） */
  async playMusicInApp(
    appName: string,
    songName: string
  ): Promise<{ success: boolean; mode?: string; app?: string; hint?: string; error?: string }> {
    const song = (songName || '').trim();
    if (!song) return { success: false, error: '歌名不能为空' };
    if (process.platform !== 'darwin') return { success: false, error: '指定音乐应用播放目前只支持 macOS' };

    // 用 Electron 自己的 TCC 查询，结果最准确
    const { systemPreferences } = require('electron') as typeof import('electron');
    if (!systemPreferences.isTrustedAccessibilityClient(false)) {
      this.openAccessibilitySettings();
      return {
        success: false,
        mode: 'app',
        error: '缺少「辅助功能」权限：请在打开的 系统设置 → 隐私与安全性 → 辅助功能 里授权「Claude Desktop Pet」（如果列表里还有 Electron，也一起打开），然后再说一次',
      };
    }

    const activated = await this.activateApp(appName);
    if (!activated.success) return activated;

    const resolvedPath = this.findInstalledApp(this.normalizeAppName(appName));
    const displayName = resolvedPath
      ? path.basename(resolvedPath, '.app')
      : this.normalizeAppName(appName);

    try {
      const automation = require('./automation').automationService;

      // 等应用切到前台
      await new Promise((r) => setTimeout(r, 1500));

      // 1) 优先找搜索框；没有就先点「搜索」入口；再没有就用通用的 Cmd+F
      const findField = async (): Promise<any> => {
        try {
          return (
            (await automation.findElement(displayName, { role: 'AXSearchField' })) ||
            (await automation.findElement(displayName, { role: 'AXTextField' })) ||
            (await automation.findElement(displayName, { role: 'AXComboBox' }))
          );
        } catch {
          return null;
        }
      };

      let field = await findField();

      if (!field) {
        // 很多音乐 App 首页只有一个放大镜/搜索按钮，先把它点开
        try {
          const tree = await automation.getAccessibilityTree(displayName);
          const searchButton = this.findSearchButton(tree);
          if (searchButton?.position) {
            const bx = searchButton.position.x + (searchButton.size?.width || 0) / 2;
            const by = searchButton.position.y + (searchButton.size?.height || 0) / 2;
            await this.clickPointInApp(displayName, bx, by);
            await new Promise((r) => setTimeout(r, 700));
            field = await findField();
          }
        } catch {
          // 忽略
        }
      }

      if (field && field.position) {
        // A) 界面可读：点输入框 → 输入 → 回车 → 点结果
        const cx = field.position.x + (field.size?.width || 0) / 2;
        const cy = field.position.y + (field.size?.height || 0) / 2;
        await this.clickPointInApp(displayName, cx, cy);
        await new Promise((r) => setTimeout(r, 350));
        await this.typeText(song);
        await new Promise((r) => setTimeout(r, 300));
        await this.pressKey('return');
        await new Promise((r) => setTimeout(r, 2000));

        for (let attempt = 0; attempt < 3; attempt++) {
          try {
            const tree = await automation.getAccessibilityTree(displayName);
            const target = this.findNodeByText(tree, song);
            if (target?.position) {
              await this.clickPointInApp(
                displayName,
                target.position.x + (target.size?.width || 0) / 2,
                target.position.y + (target.size?.height || 0) / 2,
                true
              );
              await new Promise((r) => setTimeout(r, 2000));
              let verify = this.screenItems();
              if (!this.screenHasPlaybackProgress(verify)) {
                const playBtn = verify
                  .filter((i) => /^(播放|播放全部|立即播放|play)$/i.test(i.text.trim()))
                  .sort((a, b) => a.y - b.y)[0];
                if (playBtn) {
                  screenClick(
                    Math.round(playBtn.x + playBtn.width / 2),
                    Math.round(playBtn.y + playBtn.height / 2),
                    1
                  );
                  await new Promise((r) => setTimeout(r, 2500));
                  verify = this.screenItems();
                }
              }
              if (this.screenHasPlaybackProgress(verify)) {
                return {
                  success: true,
                  mode: 'app',
                  app: displayName,
                  hint: `已在「${displayName}」播放「${song}」`,
                };
              }
              return {
                success: false,
                mode: 'app',
                app: displayName,
                error: `在「${displayName}」里点了「${song}」，但没确认到开始播放，你手动点一下播放按钮`,
              };
            }
          } catch {
            // 忽略，继续等
          }
          await new Promise((r) => setTimeout(r, 900));
        }
      } else {
        // B) 界面读不到（Flutter/自绘）：用 OCR 找搜索框，确认字真的进去了再回车
        const firstSnap = this.screenItemsChecked();
        if (!firstSnap.ok) {
          return {
            success: false,
            mode: 'app',
            app: displayName,
            error: `看不见屏幕（${firstSnap.error}），没法操作「${displayName}」`,
          };
        }

        // 必须确认目标应用在最前面，否则字会粘到别的窗口里
        if (!(await this.ensureFrontmost(appName, displayName))) {
          return {
            success: false,
            mode: 'app',
            app: displayName,
            error: `没能把「${displayName}」切到前台（当前前台是「${this.frontmostApp() || '未知'}」），没有播放`,
          };
        }

        // 找搜索框（占位文字：搜索音乐 / 搜索歌曲 / 搜索），拿到坐标后反复用它
        const fieldGuess =
          firstSnap.items.find((i) => /搜索音乐|搜索歌曲|搜索/.test(i.text)) || null;
        const clickField = async (): Promise<boolean> => {
          if (fieldGuess) {
            screenClick(
              Math.round(fieldGuess.x + fieldGuess.width / 2),
              Math.round(fieldGuess.y + fieldGuess.height / 2),
              1
            );
            await new Promise((r) => setTimeout(r, 800));
            return true;
          }
          const hit = await this.screenClickText('搜索');
          await new Promise((r) => setTimeout(r, 800));
          return hit.success;
        };

        const openedField = await clickField();
        if (!openedField) {
          await this.screenPressKey('f', ['cmd']);
          await new Promise((r) => setTimeout(r, 900));
        }
        await new Promise((r) => setTimeout(r, 1200));

        // 粘贴歌名，并确认「搜索框里」真的出现了这几个字（否则重试）
        // 注意：不能只判断屏幕上有没有这几个字——搜索历史/热门搜索里常常就有同名的歌，
        // 会造成「以为输进去了、其实没输」的假成功（这是之前一直播不出来的主因）。
        const textInField = (items: OcrItem[], height: number): boolean => {
          const needle = AppLauncherService.normalizeOcrText(song);
          return items.some((i) => {
            if (!AppLauncherService.normalizeOcrText(i.text).includes(needle)) return false;
            if (fieldGuess) {
              return (
                Math.abs(i.y - fieldGuess.y) < 70 &&
                i.x > fieldGuess.x - 260 &&
                i.x < fieldGuess.x + 700
              );
            }
            return height > 0 && i.y < height * 0.3;
          });
        };

        const pasteSong = async (): Promise<boolean> => {
          const front = await this.ensureFrontmost(appName, displayName);
          if (!front) {
            this.debugLog('paste-aborted-not-frontmost', this.frontmostApp());
            return false;
          }
          await this.screenPressKey('a', ['cmd']);
          await new Promise((r) => setTimeout(r, 150));
          const typed = await this.screenType(song);
          await new Promise((r) => setTimeout(r, 700));
          let snap = this.screenItemsChecked();
          let appears = snap.ok && textInField(snap.items, snap.height);
          if (!appears) {
            // 有些自绘界面不接受 Cmd+V，改成直接注入 Unicode
            await this.screenPressKey('a', ['cmd']);
            await new Promise((r) => setTimeout(r, 120));
            await this.screenTypeDirect(song);
            await new Promise((r) => setTimeout(r, 700));
            snap = this.screenItemsChecked();
            appears = snap.ok && textInField(snap.items, snap.height);
          }
          this.debugLog('typed', { typed, appears, front });
          return appears;
        };

        let typedIn = await pasteSong();
        for (let attempt = 0; attempt < 3 && !typedIn; attempt++) {
          this.debugLog('retry-field', attempt);
          await clickField();
          await new Promise((r) => setTimeout(r, 700));
          typedIn = await pasteSong();
        }
        if (!typedIn) {
          const snap = this.screenItems();
          this.debugLog('gave-up', this.summarize(snap));
          return {
            success: false,
            mode: 'app',
            app: displayName,
            error: `没能在「${displayName}」的搜索框里输入「${song}」，没有播放`,
          };
        }

        if (!(await this.ensureFrontmost(appName, displayName))) {
          return {
            success: false,
            mode: 'app',
            app: displayName,
            error: `没能把「${displayName}」切到前台，没有播放`,
          };
        }
        await this.screenPressKey('return');
        await new Promise((r) => setTimeout(r, 2500));

        // 只点回显下方的结果行；点回显等于什么都没做
        const afterSearch = this.screenItemsChecked();
        if (!afterSearch.ok) {
          return {
            success: false,
            mode: 'app',
            app: displayName,
            error: `看不见屏幕（${afterSearch.error}），可能是屏幕锁了或息屏了，没法确认播放`,
          };
        }
        this.debugLog('after-search', this.summarize(afterSearch.items));
        // 波点音乐只有在真的搜索后才会出现「歌曲/歌单/专辑/歌手」这排标签页；
        // 没有就等于搜索没生效（还停在搜索历史页），这时点任何一行都是白点
        if (
          /波点/.test(displayName) &&
          !afterSearch.items.some((i) => /^(歌曲|歌单|专辑|歌手)$/.test(i.text.trim()))
        ) {
          const snap = this.screenItems();
          this.debugLog('search-not-applied', this.summarize(snap));
          try {
            captureScreen('/tmp/pet-music-fail.png');
          } catch {
            // 忽略
          }
          return {
            success: false,
            mode: 'app',
            app: displayName,
            error: `在「${displayName}」里搜索没生效（歌名没进搜索框），没有播放`,
          };
        }
        const hit = this.pickScreenResult(afterSearch.items, song);
        this.debugLog('picked', hit ? { text: hit.text, x: hit.x, y: hit.y, conf: hit.confidence } : null);
        if (!hit) {
          return {
            success: false,
            mode: 'app',
            app: displayName,
            error: `在「${displayName}」里没搜到「${song}」的结果，没有播放`,
          };
        }
        if (!(await this.ensureFrontmost(appName, displayName))) {
          return {
            success: false,
            mode: 'app',
            app: displayName,
            error: `「${displayName}」不在前台，没点结果，没有播放`,
          };
        }
        const rowY = Math.round(hit.y + hit.height / 2);
        // 波点音乐这类自绘界面：点结果行左侧的 ▶ 图标才会直接播放，
        // 光双击歌名只会选中/高亮（09:58 实测：双击后底部还是上一首，没换歌）。
        const playIconX = Math.round(hit.x - 30);

        // 点之前重新看一眼：结果行还在原位才点，避免界面变了点错地方
        const fresh = this.screenItemsChecked();
        const stillThere =
          fresh.ok &&
          fresh.items.some(
            (i) =>
              AppLauncherService.normalizeOcrText(i.text).includes(
                AppLauncherService.normalizeOcrText(song)
              ) &&
              Math.abs(i.y - hit.y) < 24
          );
        if (!stillThere) {
          this.debugLog('row-gone', { hit: { x: hit.x, y: hit.y }, screen: this.summarize(fresh.items) });
          return {
            success: false,
            mode: 'app',
            app: displayName,
            error: `搜索结果里没再看到「${song}」，没有播放`,
          };
        }

        const iconClicked = await this.clickInApp(appName, displayName, playIconX, rowY, 1);
        if (!iconClicked) {
          return {
            success: false,
            mode: 'app',
            app: displayName,
            error: `「${displayName}」不在前台，没点播放，没有播放`,
          };
        }
        await new Promise((r) => setTimeout(r, 2400));

        let snap = this.screenItemsChecked();
        let playing = snap.ok && this.isPlayingSong(snap.items, snap.height, song);
        this.debugLog('after-icon-click', { playing, x: playIconX, y: rowY });
        if (!playing) {
          try {
            captureScreen('/tmp/pet-music-after-icon.png');
          } catch {
            // 忽略
          }
        }

        if (!playing) {
          // 兜底 0：双击歌名（部分界面支持）
          await this.clickInApp(
            appName,
            displayName,
            Math.round(hit.x + hit.width / 2),
            rowY,
            2
          );
          await new Promise((r) => setTimeout(r, 2400));
          snap = this.screenItemsChecked();
          playing = snap.ok && this.isPlayingSong(snap.items, snap.height, song);
          this.debugLog('after-dblclick', { playing });
        }

        if (!playing) {
          // 兜底 1：按空格切换播放（多数音乐 App 支持）
          await this.ensureFrontmost(appName, displayName);
          await this.screenPressKey('space');
          await new Promise((r) => setTimeout(r, 1800));
          snap = this.screenItemsChecked();
          playing = snap.ok && this.isPlayingSong(snap.items, snap.height, song);
          this.debugLog('after-space', { playing });
        }

        if (!playing) {
          // 兜底 2：屏幕上如果有「播放」按钮，点它
          snap = this.screenItemsChecked();
          const playBtn = snap.items
            .filter((i) => /^(播放|播放全部|立即播放|play)$/i.test(i.text.trim()))
            .sort((a, b) => a.y - b.y)[0];
          if (playBtn) {
            screenClick(
              Math.round(playBtn.x + playBtn.width / 2),
              Math.round(playBtn.y + playBtn.height / 2),
              1
            );
            await new Promise((r) => setTimeout(r, 2200));
            snap = this.screenItemsChecked();
            playing = snap.ok && this.isPlayingSong(snap.items, snap.height, song);
            this.debugLog('after-play-button', { playing });
          }
        }

        if (!playing) {
          try {
            captureScreen('/tmp/pet-music-fail.png');
          } catch {
            // 忽略
          }
          return {
            success: false,
            mode: 'app',
            app: displayName,
            error: `在「${displayName}」里找到并点了「${song}」，但没确认到开始播放，你手动点一下播放按钮`,
          };
        }

        this.debugLog('verified-playing', this.summarize(snap.items));

        return {
          success: true,
          mode: 'app',
          app: displayName,
          hint: `已在「${displayName}」播放「${song}」`,
        };
      }

      // 3) 界面可读但没点到结果：如实报错，不盲按
      return {
        success: false,
        mode: 'app',
        app: displayName,
        error: `在「${displayName}」里搜了「${song}」，但没点到结果，没有播放`,
      };
    } catch (error) {
      return { success: false, mode: 'app', app: displayName, error: this.friendlyError(error, 'playMusicInApp') };
    }
  }

  // ============ 屏幕能力：OCR + 像人一样点按/输入 ============

  /** 读取剪贴板里的文字（用来确认「送出去的到底是不是原话」） */
  async readClipboard(): Promise<{ success: boolean; text?: string; error?: string }> {
    try {
      return { success: true, text: screenReadClipboard() };
    } catch (error) {
      return { success: false, error: this.describeScreenError(error) };
    }
  }

  /**
   * 列出当前打开的窗口，以及哪个应用在前台。
   * 只保留普通窗口层（0=标准窗口、3=浮动面板），滤掉菜单栏、控制中心之类的系统 UI。
   */
  async listWindows(): Promise<{
    success: boolean;
    windows?: Array<{
      owner: string;
      title: string;
      pid: number;
      bundleId: string;
      frontmost: boolean;
      x: number;
      y: number;
      width: number;
      height: number;
    }>;
    frontmost?: { name: string; pid: number; bundleId: string };
    error?: string;
  }> {
    try {
      const front = screenFrontmostApp();
      const all = screenWinList() as WindowInfo[];
      const windows = all
        .filter((w) => w.layer === 0 || w.layer === 3)
        .map((w) => ({
          owner: w.owner,
          title: w.name || '',
          pid: w.pid,
          bundleId: w.bundleId,
          frontmost: w.frontmost,
          x: w.x,
          y: w.y,
          width: w.w,
          height: w.h,
        }));
      return {
        success: true,
        windows,
        frontmost: { name: front.name, pid: front.pid, bundleId: front.bundleId },
      };
    } catch (error) {
      return { success: false, error: this.describeScreenError(error) };
    }
  }

  /** 在屏幕上找文字（OCR），返回文字及其坐标 */
  async screenFindText(query = ''): Promise<{ success: boolean; items?: OcrItem[]; error?: string }> {
    try {
      const result = ocrScreen(query);
      return { success: true, items: result.items };
    } catch (error) {
      return { success: false, error: this.describeScreenError(error) };
    }
  }

  /** 找到屏幕上包含 query 的文字并点击它 */
  async screenClickText(query: string, double = false): Promise<{ success: boolean; clicked?: string; x?: number; y?: number; error?: string }> {
    try {
      const result = ocrScreen(query);
      const items = (result.items || [])
        .filter((i) => i.text.toLowerCase().includes(query.toLowerCase()))
        .sort((a, b) => b.confidence - a.confidence);
      const target = items[0];
      if (!target) {
        return { success: false, error: `屏幕上没有找到「${query}」` };
      }
      const cx = Math.round(target.x + target.width / 2);
      const cy = Math.round(target.y + target.height / 2);
      screenClick(cx, cy, double ? 2 : 1);
      return { success: true, clicked: target.text, x: cx, y: cy };
    } catch (error) {
      return { success: false, error: this.describeScreenError(error) };
    }
  }

  /** 往当前键盘焦点处粘贴文字（中文也没问题） */
  async screenType(text: string): Promise<{ success: boolean; error?: string }> {
    try {
      screenWriteClipboard(text);
      screenPressKey(SCREEN_KEY.v, ['cmd']);
      return { success: true };
    } catch (error) {
      return { success: false, error: this.describeScreenError(error) };
    }
  }

  /** 直接把文字注入焦点输入框（绕过剪贴板，Flutter 应用更可靠） */
  async screenTypeDirect(text: string): Promise<{ success: boolean; error?: string }> {
    try {
      screenTypeUnicodeNative(text);
      return { success: true };
    } catch (error) {
      return { success: false, error: this.describeScreenError(error) };
    }
  }

  /** 给当前前台应用发一个按键/快捷键 */
  async screenPressKey(key: string, modifiers: string[] = []): Promise<{ success: boolean; error?: string }> {
    const map: Record<string, number> = {
      return: SCREEN_KEY.return,
      enter: SCREEN_KEY.return,
      tab: SCREEN_KEY.tab,
      space: SCREEN_KEY.space,
      esc: SCREEN_KEY.escape,
      escape: SCREEN_KEY.escape,
      delete: 51,
      f: SCREEN_KEY.f,
      a: SCREEN_KEY.a,
      c: SCREEN_KEY.c,
      v: SCREEN_KEY.v,
      x: 7,
      z: 6,
      k: 40,
      l: 37,
      n: 45,
      o: 31,
      down: SCREEN_KEY.down,
      up: SCREEN_KEY.up,
      left: SCREEN_KEY.left,
      right: SCREEN_KEY.right,
    };
    const code = map[key.toLowerCase()];
    if (code === undefined) {
      return { success: false, error: `还不支持的按键：${key}` };
    }
    // 同理：桌宠自己是前台时，别把 Cmd+W / Cmd+Q 打给自己
    const guard = this.guardNotSelfTarget('按键');
    if (guard) return guard;
    try {
      screenPressKey(code, modifiers);
      return { success: true };
    } catch (error) {
      return { success: false, error: this.describeScreenError(error) };
    }
  }

  /**
   * 当前前台是不是桌宠自己。
   *
   * 桌宠是全屏透明置顶层，它经常是前台应用。而按键是通过 System Events
   * 发给「前台应用」的 —— 一旦桌宠自己在前台，Cmd+W / Cmd+Q 就会打到
   * 桌宠自己身上，表现为「让她做事时她突然消失了」。
   */
  private isPetFrontmost(): boolean {
    try {
      const front = screenFrontmostApp();
      if (front.bundleId === 'com.claude.desktop.pet') return true;
      return /Claude Desktop Pet/i.test(front.name || '');
    } catch {
      return false;
    }
  }

  /** 按键/输入发给别的应用之前，先确认前台不是桌宠自己 */
  private guardNotSelfTarget(action: string): { success: boolean; error?: string } | null {
    if (!this.isPetFrontmost()) return null;
    return {
      success: false,
      error:
        `现在前台是桌宠自己，${action}会打到自己身上（可能让桌宠直接消失）。` +
        '请先让目标应用切到前台（比如 launch_app 或 ui_focus），再操作。',
    };
  }

  private describeScreenError(error: unknown): string {
    const message = error instanceof Error ? error.message : String(error);
    if (/no_screen_capture_permission|screen_capture|ScreenCapture/i.test(message)) {
      this.openScreenCaptureSettings();
      return '缺少「屏幕录制」权限：请在打开的 系统设置 → 隐私与安全性 → 屏幕录制 里把「Claude Desktop Pet」打开，然后再说一次';
    }
    return message;
  }

  private openScreenCaptureSettings(): void {
    try {
      require('electron').shell.openExternal(
        'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture'
      );
    } catch {
      /* 忽略 */
    }
  }

  /** 当前屏幕上的 OCR 结果（失败时返回空数组，不抛异常） */
  private snapshotScreen(): OcrItem[] {
    try {
      return ocrScreen('').items || [];
    } catch {
      return [];
    }
  }

  private static normalizeOcrText(t: string): string {
    return (t || '').toLowerCase().replace(/\s+/g, '');
  }

  /**
   * 在微信搜索结果列表里定位联系人。
   * 搜索框里的「回显文字」置信度最高、位置最靠上，必须排除掉，
   * 只认回显下方的结果行，避免点中输入框。
   * 关键：只在左侧联系人列表区域搜索（x < 400），排除右侧聊天面板。
   */
  private pickWeChatContact(
    items: OcrItem[],
    contact: string,
    field?: { x: number; y: number; width: number; height: number }
  ): OcrItem | null {
    const needle = AppLauncherService.normalizeOcrText(contact);
    if (!needle) return null;
    const inField = (i: OcrItem): boolean => {
      if (!field) return false;
      const cx = i.x + i.width / 2;
      const cy = i.y + i.height / 2;
      return (
        cx >= field.x - 10 &&
        cx <= field.x + field.width + 10 &&
        cy >= field.y - 8 &&
        cy <= field.y + field.height + 8
      );
    };
    // 微信搜索结果只出现在左侧面板（x < 400 左右），右侧聊天记录里的同名文本要排除
    const LEFT_PANEL_MAX_X = 420;
    const matches = items
      .filter(
        (i) =>
          i.confidence > 0.2 &&
          i.x < LEFT_PANEL_MAX_X &&  // 只在左侧联系人列表区域找
          AppLauncherService.normalizeOcrText(i.text).includes(needle) &&
          !inField(i)
      )
      .sort((a, b) => a.y - b.y);
    if (matches.length === 0) return null;
    if (!field) {
      // 不知道搜索框位置时，退回「排除最靠上那条」的保守做法
      return matches.length > 1 ? matches[1] : null;
    }
    return matches[0];
  }

  /** 屏幕上真的能看到微信窗口吗（防止把字打到别的窗口里） */
  private screenLooksLikeWeChat(items: OcrItem[]): boolean {
    return items.some((i) => /Weixin|微信|通讯录/.test(i.text));
  }

  /** 微信主窗口被关掉时，点 Dock 图标把它叫回来 */
  private clickWeChatDockIcon(): boolean {
    const script = `
      (function () {
        var se = Application('System Events');
        var dock = se.processes.byName('Dock');
        var lists = dock.lists();
        for (var i = 0; i < lists.length; i++) {
          var items = lists[i].uiElements();
          for (var j = 0; j < items.length; j++) {
            var it = items[j];
            var all = '';
            try { all += String(it.name()) + ' '; } catch (e) {}
            try { all += String(it.description()) + ' '; } catch (e) {}
            if (/微信|WeChat/i.test(all)) {
              var pos = null, size = null;
              try { pos = it.position(); } catch (e) {}
              try { size = it.size(); } catch (e) {}
              return JSON.stringify({ ok: !!pos, hit: all.trim(), x: pos ? pos[0] : 0, y: pos ? pos[1] : 0, w: size ? size[0] : 0, h: size ? size[1] : 0 });
            }
          }
        }
        return JSON.stringify({ ok: false });
      })();
    `;
    try {
      const out = runOsaNative(script, 'JavaScript');
      const parsed = JSON.parse((out || '').trim() || '{}');
      this.debugLog('wechat-dock-item', parsed);
      if (!parsed.ok || !parsed.w || !parsed.h) return false;
      screenClick(
        Math.round(parsed.x + parsed.w / 2),
        Math.round(parsed.y + parsed.h / 2),
        1
      );
      return true;
    } catch (error) {
      this.debugLog('wechat-dock-click-error', String(error));
      return false;
    }
  }

  /** 只读：微信窗口状态（顺带取消最小化、把窗口提到最前） */
  private weChatWindowState(): { ok: boolean; windows: number } {
    const script = `
      (function () {
        var se = Application('System Events');
        var proc = se.processes.byName('WeChat');
        if (!proc.exists()) return JSON.stringify({ ok: false, windows: 0, reason: 'not-running' });
        var wins = proc.windows();
        var n = wins.length;
        var raised = 0;
        for (var i = 0; i < n; i++) {
          var w = wins[i];
          try {
            var min = w.attributes.byName('AXMinimized');
            if (min.value() === true) min.value = false;
          } catch (e) {}
          try {
            var sz = w.size();
            if (sz && sz[0] > 200 && sz[1] > 200) {
              w.actions.byName('AXRaise').perform();
              raised++;
              break;
            }
          } catch (e) {}
        }
        return JSON.stringify({ ok: raised > 0, windows: n });
      })();
    `;
    try {
      const out = runOsaNative(script, 'JavaScript');
      const parsed = JSON.parse((out || '').trim() || '{}');
      return { ok: !!parsed.ok, windows: Number(parsed.windows) || 0 };
    } catch {
      return { ok: false, windows: 0 };
    }
  }

  /** 微信窗口可能被最小化/关到托盘，先把它拉出来，否则打字会打到别的窗口里 */
  private async ensureWeChatWindow(): Promise<{ ok: boolean; windows: number }> {
    let state = this.weChatWindowState();
    if (state.windows > 0) return state;
    // 主窗口被关掉了：点 Dock 图标叫回来
    this.clickWeChatDockIcon();
    await new Promise((r) => setTimeout(r, 1600));
    state = this.weChatWindowState();
    this.debugLog('wechat-window-after-dock', state);
    return state;
  }

  /** 诊断用：只搜索不发送，走「只认微信窗口」的路径 */
  async probeWeChatContact(contact: string): Promise<{ steps: string[]; picked?: unknown }> {
    const name = (contact || '').trim();
    const steps: string[] = [];
    await this.ensureWeChatWindow();
    const activated = await this.activateApp('微信');
    steps.push(`activate=${JSON.stringify(activated)} front=${this.frontmostApp()}`);
    await new Promise((r) => setTimeout(r, 1500));

    const pid = this.pidOfProcess('WeChat');
    steps.push(`pid=${pid}`);
    if (!pid) return { steps };

    let snap = this.wechatSnapshot();
    steps.push(`window-ocr=${snap.error || 'ok'} items=${JSON.stringify(this.summarize(snap.items))}`);
    if (!snap.items.length) return { steps };

    const searchEntry =
      snap.items.find((i) => /搜索/.test(i.text) && i.confidence > 0.3 && i.x < snap.bounds.x + 360) || null;
    steps.push(`searchEntry=${JSON.stringify(searchEntry)}`);
    if (searchEntry) {
      screenClickPid(pid, Math.round(searchEntry.x + searchEntry.width / 2), Math.round(searchEntry.y + searchEntry.height / 2), 1);
    } else {
      screenKeyPid(pid, SCREEN_KEY.f, ['cmd']);
    }
    await new Promise((r) => setTimeout(r, 900));

    snap = this.wechatSnapshot();
    steps.push(`after-open-search ${JSON.stringify(this.summarize(snap.items))}`);

    screenTypeUnicodePid(pid, name);
    await new Promise((r) => setTimeout(r, 1800));
    snap = this.wechatSnapshot();
    steps.push(`after-typing ${JSON.stringify(this.summarize(snap.items))}`);

    const norm = AppLauncherService.normalizeOcrText(name);
    const hits = snap.items.filter((i) => AppLauncherService.normalizeOcrText(i.text).includes(norm));
    steps.push(`hits=${JSON.stringify(hits.map((i) => `${Math.round(i.x)},${Math.round(i.y)} ${i.text}`))}`);

    if (hits.length) {
      const row = hits[0];
      screenClickPid(pid, Math.round(row.x + row.width / 2), Math.round(row.y + row.height / 2), 1);
      await new Promise((r) => setTimeout(r, 1600));
      snap = this.wechatSnapshot();
      steps.push(`after-click ${JSON.stringify(this.summarize(snap.items))}`);
    }
    try {
      captureScreen('/tmp/pet-wechat-search.png');
    } catch {
      // 忽略
    }
    return { steps };
  }

  /** 某个进程的系统 pid（用于把点击/文字直接发给那个 App） */
  private pidOfProcess(processName: string): number {
    const script = `(function () {
      var se = Application('System Events');
      var p = se.processes.byName(${JSON.stringify(processName)});
      if (!p.exists()) return 0;
      var id = 0;
      try { id = Number(p.unixId()) || 0; } catch (e) {}
      return id;
    })();`;
    try {
      const out = runOsaNative(script, 'JavaScript');
      return parseInt((out || '').trim(), 10) || 0;
    } catch {
      return 0;
    }
  }

  /** 只读微信自己窗口里的内容（不管它上面压着别的窗口） */
  private wechatSnapshot(): { items: OcrItem[]; bounds: { x: number; y: number; width: number; height: number }; error?: string } {
    try {
      const result = ocrWindow('WeChat', '');
      return { items: result.items || [], bounds: result.bounds };
    } catch (error) {
      return {
        items: [],
        bounds: { x: 0, y: 0, width: 0, height: 0 },
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  /** 帮用户在微信里给联系人发消息。找不到人 / 没法确认聊天对象时绝不发送 */
  async sendWeChatMessage(contact: string, message: string): Promise<{ success: boolean; steps?: string[]; error?: string }> {
    if (process.platform !== 'darwin') return { success: false, error: '发消息目前只支持 macOS 微信' };
    const name = (contact || '').trim();
    const text = (message || '').trim();
    if (!name) return { success: false, error: '没说清楚发给谁' };
    if (!text) return { success: false, error: '没说要发什么内容' };
    const steps: string[] = [];
    const norm = AppLauncherService.normalizeOcrText(name);

    await this.ensureWeChatWindow();
    const activated = await this.activateApp('微信');
    if (!activated.success) return { success: false, error: activated.error };
    await new Promise((r) => setTimeout(r, 1500));

    const pid = this.pidOfProcess('WeChat');
    if (!pid) {
      return { success: false, steps, error: '找不到微信进程，消息没有发送' };
    }

    // 1) 只看微信自己的窗口内容（不会被别的窗口挡住）
    let snap = this.wechatSnapshot();
    if (snap.error || snap.items.length === 0) {
      this.debugLog('wechat-window-ocr-failed', snap.error);
      return { success: false, steps, error: `读不到微信窗口的画面（${snap.error || '空'}），消息没有发送` };
    }
    steps.push('打开了微信');

    // 2) 打开搜索框：优先点窗口里的「搜索」，否则用 Command+F
    const searchEntry =
      snap.items.find((i) => /搜索/.test(i.text) && i.confidence > 0.3 && i.x < snap.bounds.x + 360) || null;
    if (searchEntry) {
      screenClickPid(pid, Math.round(searchEntry.x + searchEntry.width / 2), Math.round(searchEntry.y + searchEntry.height / 2), 1);
      steps.push('点了搜索框');
    } else {
      screenKeyPid(pid, SCREEN_KEY.f, ['cmd']);
      steps.push('按了 Command+F');
    }
    await new Promise((r) => setTimeout(r, 800));

    // 记下搜索框位置：用来把「框里的回显」和「框外的结果行」分开
    snap = this.wechatSnapshot();
    const fieldItem =
      snap.items.find((i) => /^搜索$/.test(i.text.trim()) && i.confidence > 0.3 && i.y < snap.bounds.y + 200) || null;
    const field = fieldItem
      ? { x: fieldItem.x, y: fieldItem.y, width: fieldItem.width, height: fieldItem.height }
      : undefined;

    // 3) 输入联系人名
    screenTypeUnicodePid(pid, name);
    await new Promise((r) => setTimeout(r, 1600));
    steps.push(`搜索了「${name}」`);

    snap = this.wechatSnapshot();
    this.debugLog('wechat-after-search', { name, screen: this.summarize(snap.items) });
    const inField = (i: OcrItem): boolean => {
      if (!field) return false;
      const cx = i.x + i.width / 2;
      const cy = i.y + i.height / 2;
      return (
        cx >= field.x - 12 && cx <= field.x + field.width + 12 &&
        cy >= field.y - 8 && cy <= field.y + field.height + 8
      );
    };
    const nameHits = snap.items.filter(
      (i) => i.confidence > 0.2 && AppLauncherService.normalizeOcrText(i.text).includes(norm)
    );
    if (nameHits.length === 0) {
      return { success: false, steps, error: `微信里没搜到「${name}」，消息没有发送` };
    }

    // 4) 点开搜索结果（排除搜索框里的回显）；点不到就用键盘选第一条
    const resultRow = nameHits.find((i) => !inField(i)) || null;
    if (resultRow) {
      screenClickPid(
        pid,
        Math.round(resultRow.x + resultRow.width / 2),
        Math.round(resultRow.y + resultRow.height / 2),
        1
      );
      steps.push(`点开了「${name}」`);
    } else {
      screenKeyPid(pid, SCREEN_KEY.down, []);
      await new Promise((r) => setTimeout(r, 400));
      screenKeyPid(pid, SCREEN_KEY.return, []);
      steps.push('用键盘选了第一条结果');
    }
    await new Promise((r) => setTimeout(r, 1600));

    // 5) 确认聊天标题里就是这个人
    snap = this.wechatSnapshot();
    const headerHits = snap.items.filter(
      (i) =>
        i.confidence > 0.2 &&
        !inField(i) &&
        i.y < snap.bounds.y + 320 &&
        AppLauncherService.normalizeOcrText(i.text).includes(norm)
    );
    this.debugLog('wechat-after-open', {
      headerHits: headerHits.map((i) => `${Math.round(i.x)},${Math.round(i.y)} ${i.text}`),
      screen: this.summarize(snap.items),
    });
    if (headerHits.length === 0) {
      try {
        captureScreen('/tmp/pet-wechat-fail.png');
      } catch {
        // 忽略
      }
      return { success: false, steps, error: `没能打开「${name}」的聊天，消息没有发送` };
    }

    // 6) 输入消息，确认真的进了聊天框再发送
    screenTypeUnicodePid(pid, text);
    await new Promise((r) => setTimeout(r, 700));
    snap = this.wechatSnapshot();
    const textNorm = AppLauncherService.normalizeOcrText(text);
    const typedHits = snap.items.filter((i) => AppLauncherService.normalizeOcrText(i.text).includes(textNorm));
    this.debugLog('wechat-typed', { typed: typedHits.map((i) => `${Math.round(i.x)},${Math.round(i.y)} ${i.text}`) });
    if (typedHits.length === 0) {
      return { success: false, steps, error: '消息没能输入到聊天框里，没有发送' };
    }

    screenKeyPid(pid, SCREEN_KEY.return, []);
    await new Promise((r) => setTimeout(r, 900));

    // 7) 发送后再看一眼：消息应该变成气泡出现在聊天区，而不是还留在输入框
    const after = this.wechatSnapshot();
    const composerTop = after.bounds.y + after.bounds.height * 0.82;
    const bubble = after.items.find(
      (i) => AppLauncherService.normalizeOcrText(i.text).includes(textNorm) && i.y < composerTop
    );
    if (!bubble) {
      return {
        success: false,
        steps,
        error: '不确定有没有发出去：消息似乎还留在输入框里，请你看一眼微信',
      };
    }
    steps.push('发送了消息');
    return { success: true, steps };
  }

  /** 在某个应用的窗口坐标上点击 */
  private async clickPointInApp(appName: string, x: number, y: number, double = false): Promise<boolean> {
    const safe = appName.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    const action = double ? 'double click' : 'click';
    const result = await this.runOsa(
      `tell application "System Events" to tell process "${safe}" to ${action} at {${Math.round(x)}, ${Math.round(y)}}`
    );
    return result.ok;
  }

  /** 在 AX 树里按文字找可点击节点 */
  private findNodeByText(node: any, text: string): any {
    if (!node) return null;
    const label = `${node.title || ''} ${node.value || ''} ${node.description || ''}`;
    const role = node.role || '';
    const clickable = ['AXRow', 'AXCell', 'AXButton', 'AXLink', 'AXListItem', 'AXGroup'].includes(role);
    if (clickable && label.includes(text) && node.position && node.size && node.size.width > 10 && node.size.height > 8) {
      return node;
    }
    for (const child of node.children || []) {
      const found = this.findNodeByText(child, text);
      if (found) return found;
    }
    return null;
  }

  /** 在 AX 树里找「搜索」入口按钮 */
  private findSearchButton(node: any): any {
    if (!node) return null;
    const label = `${node.title || ''} ${node.description || ''} ${node.value || ''}`.toLowerCase();
    const role = node.role || '';
    const clickable = ['AXButton', 'AXLink', 'AXGroup', 'AXImage', 'AXStaticText', 'AXMenuItem', 'AXToolbar'].includes(role);
    if (
      clickable &&
      /搜索|search|magnif|放大镜/.test(label) &&
      node.position &&
      node.size &&
      node.size.width > 8 &&
      node.size.height > 8
    ) {
      return node;
    }
    for (const child of node.children || []) {
      const found = this.findSearchButton(child);
      if (found) return found;
    }
    return null;
  }

  /** 查询辅助功能授权状态。prompt=true 时会让系统弹一次授权提示 */
  async checkAccessibility(prompt = false): Promise<{ trusted: boolean; error?: string }> {
    if (process.platform !== 'darwin') return { trusted: true };
    try {
      const { systemPreferences } = require('electron') as typeof import('electron');
      const trusted = systemPreferences.isTrustedAccessibilityClient(prompt);
      if (!trusted) this.openAccessibilitySettings();
      return { trusted };
    } catch (error) {
      return { trusted: false, error: error instanceof Error ? error.message : String(error) };
    }
  }

  /** 打开系统设置的辅助功能页面，方便一键授权 */
  private openAccessibilitySettings(): void {
    try {
      require('electron').shell.openExternal(
        'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility'
      );
    } catch {
      /* 忽略 */
    }
  }

  /** 万能的 AppleScript 执行入口 */
  async runAppleScript(script: string, timeoutMs = 20000): Promise<{ success: boolean; output?: string; error?: string }> {
    if (process.platform !== 'darwin') {
      return { success: false, error: 'AppleScript 只支持 macOS' };
    }
    const result = await this.runOsa(script);
    if (!result.ok) {
      const message = result.stderr || result.error || '执行失败';
      if (/-1743|not allowed assistive access|not authorized/i.test(message)) {
        this.openAccessibilitySettings();
        return {
          success: false,
          error: '缺少「辅助功能」权限：请在打开的 系统设置 → 隐私与安全性 → 辅助功能 里，把「Claude Desktop Pet」打开，然后再说一次',
        };
      }
      if (/-1728|Can.t get|application isn.t running/i.test(message)) {
        return { success: false, error: '目标应用没有运行或名字不对：' + message };
      }
      return { success: false, error: message };
    }
    return { success: true, output: result.stdout.trim() };
  }

  // ============ 退出应用 ============

  async quitApp(appName: string): Promise<{ success: boolean; error?: string }> {
    const normalized = (appName || '').toLowerCase().trim();
    if (!normalized) return { success: false, error: '应用名不能为空' };

    try {
      if (process.platform === 'darwin') {
        const resolvedName = this.normalizeAppName(appName);
        const bundleId = this.getBundleId(resolvedName.toLowerCase());
        const displayName = this.findInstalledApp(resolvedName)
          ? path.basename(this.findInstalledApp(resolvedName)!, '.app')
          : resolvedName;

        const isRunning = async (): Promise<boolean> => {
          const expr = bundleId
            ? `application id "${bundleId}" is running`
            : `application "${displayName.replace(/"/g, '\\"')}" is running`;
          const r = await this.runOsa(expr);
          return r.ok && r.stdout.trim().toLowerCase() === 'true';
        };

        if (!(await isRunning())) {
          return { success: false, error: `「${displayName}」现在没有在运行` };
        }

        // 先优雅退出
        const quitScript = bundleId
          ? `tell application id "${bundleId}" to quit`
          : `tell application "${displayName.replace(/"/g, '\\"')}" to quit`;
        await this.runOsa(quitScript);
        await new Promise((r) => setTimeout(r, 700));

        // 还在就强制关
        if (await isRunning()) {
          await this.tryRun('killall', [displayName]);
          await new Promise((r) => setTimeout(r, 400));
        }

        if (await isRunning()) {
          return { success: false, error: `「${displayName}」不肯退出，可能被系统保护了` };
        }
        return { success: true };
      }

      if (process.platform === 'win32') {
        const r = await this.tryRun('taskkill', ['/IM', `${appName}.exe`, '/F']);
        return r.ok ? { success: true } : { success: false, error: r.stderr || '关闭失败' };
      }

      const r = await this.tryRun('pkill', ['-f', appName]);
      return r.ok ? { success: true } : { success: false, error: r.stderr || '没有找到该应用' };
    } catch (error) {
      return { success: false, error: this.friendlyError(error, appName) };
    }
  }

  private getBundleId(appName: string): string | null {
    const bundleIds: Record<string, string> = {
      chrome: 'com.google.Chrome',
      safari: 'com.apple.Safari',
      vscode: 'com.microsoft.VSCode',
      code: 'com.microsoft.VSCode',
      terminal: 'com.apple.Terminal',
      iterm: 'com.googlecode.iterm2',
      finder: 'com.apple.finder',
      firefox: 'org.mozilla.firefox',
      edge: 'com.microsoft.edgemac',
      discord: 'com.hnc.Discord',
      slack: 'com.tinyspeck.slackmacgap',
      wechat: 'com.tencent.xinWeChat',
      qq: 'com.tencent.qq',
      music: 'com.apple.Music',
      spotify: 'com.spotify.client',
      photos: 'com.apple.Photos',
      calendar: 'com.apple.iCal',
      mail: 'com.apple.mail',
      notes: 'com.apple.Notes',
      reminders: 'com.apple.reminders',
      facetime: 'com.apple.FaceTime',
      messages: 'com.apple.iChat',
      preview: 'com.apple.Preview',
      textedit: 'com.apple.TextEdit',
      calculator: 'com.apple.calculator',
      'system settings': 'com.apple.systempreferences',
      settings: 'com.apple.systempreferences',
      'activity monitor': 'com.apple.ActivityMonitor',
      xcode: 'com.apple.dt.Xcode',
      docker: 'com.docker.docker',
    };
    return bundleIds[appName.toLowerCase()] || null;
  }

  // ============ 进程工具 ============

  private async tryRun(
    cmd: string,
    args: string[],
    timeoutMs = 15000
  ): Promise<{ ok: boolean; stdout: string; stderr: string; error?: string }> {
    return new Promise((resolve) => {
      const { spawn } = require('child_process');
      let stdout = '';
      let stderr = '';
      let settled = false;
      const finish = (result: { ok: boolean; stdout: string; stderr: string; error?: string }) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(result);
      };
      let child;
      try {
        child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
      } catch (error) {
        return finish({ ok: false, stdout, stderr, error: String(error) });
      }
      const timer = setTimeout(() => {
        try {
          child.kill();
        } catch {
          /* ignore */
        }
        finish({ ok: false, stdout, stderr, error: `命令超时（${timeoutMs}ms）` });
      }, timeoutMs);

      child.stdout?.on('data', (data: Buffer) => {
        stdout += data.toString();
      });
      child.stderr?.on('data', (data: Buffer) => {
        stderr += data.toString();
      });
      child.on('error', (error: Error) => finish({ ok: false, stdout, stderr, error: error.message }));
      child.on('close', (code: number) => {
        finish({ ok: code === 0, stdout, stderr, error: code === 0 ? undefined : stderr || `命令退出码 ${code}` });
      });
    });
  }

  private async runCommand(cmd: string, args: string[]): Promise<{ stdout: string; stderr: string }> {
    const result = await this.tryRun(cmd, args);
    if (!result.ok) {
      throw new Error(result.error || result.stderr || `命令失败：${cmd}`);
    }
    return { stdout: result.stdout, stderr: result.stderr };
  }
}
