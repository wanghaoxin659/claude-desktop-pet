/**
 * dsh-claude-desktop-pet 宿主半侧。
 *
 * 只做三件事：
 *  1. 找到（必要时下载）一份干净的 Electron —— 插件由 npm/pnpm 安装，文件不带
 *     com.apple.quarantine，所以完全不触发 Gatekeeper，也不需要苹果开发者签名；
 *  2. 用这份 Electron 拉起 runtime/app（桌面宠物本体：透明置顶窗、166 个动作、
 *     右键菜单、AI 对话、原生电脑操作）；
 *  3. 插件卸载 / DSH 退出时把子进程收干净，崩了按指数退避重启。
 *
 * 桌宠和独立软件版共用同一套 dist，但数据目录分开（$DSH_HOME/claude-pet），
 * 并且不读取任何 .apikeys.json —— 用户必须自己在「AI 设置」里填自己的 Key。
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const pkgRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const appDir = join(pkgRoot, 'runtime', 'app');
/** DSH 家目录：和 dsh-pet 共用同一套 ~/.dsh/electron，避免重复下载 */
const dshHome = process.env.DSH_HOME || join(homedir(), '.dsh');
const dataDir = join(dshHome, 'claude-pet');
const electronHome = join(dshHome, 'electron');
/** 默认与 dsh-pet 下载的版本保持一致；可用环境变量覆盖 */
const ELECTRON_VERSION = process.env.DSH_CLAUDE_PET_ELECTRON_VERSION || '45.5.0';

const RESTART_BASE_MS = 1000;
const RESTART_MAX_MS = 30000;
const RESTART_MAX_FAILURES = 10;

/** 各平台 Electron 可执行文件在 $DSH_HOME/electron 下的相对路径 */
function defaultElectronExe() {
  if (process.platform === 'darwin') {
    return join(electronHome, 'Electron.app', 'Contents', 'MacOS', 'Electron');
  }
  if (process.platform === 'win32') return join(electronHome, 'electron.exe');
  return join(electronHome, 'electron');
}

function resolveElectronExe() {
  const override = process.env.DSH_CLAUDE_PET_ELECTRON_PATH || process.env.DSH_PET_ELECTRON_PATH;
  if (override && existsSync(override)) return override;
  const exe = defaultElectronExe();
  return existsSync(exe) ? exe : null;
}

/** 首次安装时下载 Electron（与 dsh-pet 相同的落点，装过它的用户不会再下第二份） */
async function ensureElectron(logger) {
  const existing = resolveElectronExe();
  if (existing) return existing;

  logger.info?.('[dsh-claude-desktop-pet] 未找到 Electron，开始下载（只需一次）…');
  const { downloadArtifact } = await import('@electron/get');
  const { default: extract } = await import('@electron-internal/extract-zip');
  const zipPath = await downloadArtifact({
    version: ELECTRON_VERSION,
    platform: process.platform,
    arch: process.arch,
    artifactName: 'electron',
  });
  mkdirSync(electronHome, { recursive: true });
  await extract(zipPath, electronHome);
  const exe = resolveElectronExe();
  if (!exe) throw new Error('Electron 解压完成但找不到可执行文件');
  logger.info?.(`[dsh-claude-desktop-pet] Electron 就绪：${exe}`);
  return exe;
}

/** 子进程环境：必须删掉 ELECTRON_RUN_AS_NODE，否则 Electron 会以纯 Node 模式启动 */
function helperEnv() {
  const env = {
    ...process.env,
    CLAUDE_PET_PLUGIN: '1',
    CLAUDE_PET_HOST_PID: String(process.pid),
    CLAUDE_PET_USER_DATA: dataDir,
  };
  delete env.ELECTRON_RUN_AS_NODE;
  return env;
}

let child = null;
let disposed = false;
let stopping = false;
let restartTimer = null;
let failures = 0;
let startedAt = 0;
let logger = console;

function scheduleRestart(code, signal) {
  if (disposed || stopping) return;
  // 用户从托盘点了「退出」：桌宠会写 .intentional-quit，此时不要再自动拉起
  if (existsSync(join(dataDir, '.intentional-quit'))) {
    logger.info?.('[dsh-claude-desktop-pet] 用户主动退出桌宠，本次不再自动重启');
    return;
  }
  if (Date.now() - startedAt > 3 * 60 * 1000) failures = 0;
  failures += 1;
  if (failures > RESTART_MAX_FAILURES) {
    logger.error?.(
      `[dsh-claude-desktop-pet] 桌宠连续崩溃 ${failures} 次（code=${code ?? 'null'} signal=${signal ?? 'null'}），停止重启`,
    );
    return;
  }
  const delay = Math.min(RESTART_BASE_MS * 2 ** (failures - 1), RESTART_MAX_MS);
  logger.warn?.(`[dsh-claude-desktop-pet] 桌宠退出（code=${code ?? 'null'} signal=${signal ?? 'null'}），${delay}ms 后重启`);
  restartTimer = setTimeout(() => {
    restartTimer = null;
    start();
  }, delay);
  restartTimer.unref?.();
}

function start() {
  if (disposed || stopping || child) return;
  ensureElectron(logger)
    .then((exe) => {
      if (disposed || stopping || child) return;
      mkdirSync(dataDir, { recursive: true });
      // 每次插件重新加载都清掉「主动退出」标记，让桌宠能重新出现
      try {
        rmSync(join(dataDir, '.intentional-quit'), { force: true });
      } catch {
        // ignore
      }
      const extraArgs = (process.env.DSH_CLAUDE_PET_ARGS || '').split(/\s+/).filter(Boolean);
      const proc = spawn(exe, [...extraArgs, appDir], {
        cwd: appDir,
        env: helperEnv(),
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });
      child = proc;
      startedAt = Date.now();
      const pipe = (stream, level) => {
        stream?.setEncoding?.('utf8');
        stream?.on('data', (chunk) => {
          for (const line of String(chunk).split('\n')) {
            if (line.trim()) logger[level]?.(`[claude-pet] ${line}`);
          }
        });
        stream?.on('error', () => {});
      };
      pipe(proc.stdout, 'info');
      pipe(proc.stderr, 'warn');
      proc.once('error', (error) => {
        logger.error?.(`[dsh-claude-desktop-pet] 启动失败：${error.message}`);
        if (proc.pid === undefined) {
          if (child === proc) child = null;
          scheduleRestart(null, null);
        }
      });
      proc.once('exit', (code, signal) => {
        if (child === proc) child = null;
        scheduleRestart(code, signal);
      });
      logger.info?.(`[dsh-claude-desktop-pet] 桌宠已启动（pid=${proc.pid}）`);
    })
    .catch((error) => {
      logger.error?.(`[dsh-claude-desktop-pet] 准备 Electron 失败：${error?.message || String(error)}`);
      // 下载失败不无限重试：等下次插件加载再试
    });
}

function stop() {
  disposed = true;
  stopping = true;
  if (restartTimer) {
    clearTimeout(restartTimer);
    restartTimer = null;
  }
  const proc = child;
  child = null;
  if (!proc) return Promise.resolve();
  return new Promise((resolve) => {
    const force = setTimeout(() => {
      try {
        proc.kill('SIGKILL');
      } catch {
        // ignore
      }
      resolve();
    }, 3000);
    force.unref?.();
    proc.once('exit', () => {
      clearTimeout(force);
      resolve();
    });
    try {
      proc.kill('SIGTERM');
    } catch {
      clearTimeout(force);
      resolve();
    }
  });
}

export const name = 'dsh-claude-desktop-pet';

/** 不依赖 DW 的任何服务；桌宠自带 AI（用户自己的 Key） */
export const inject = [];

export function apply(ctx) {
  logger = ctx.logger ?? console;
  ctx.effect(() => {
    start();
    // Cordis 卸载插件时会等待这个清理函数；返回 Promise 才能等到子进程真的退出
    return () => stop();
  });
}

/** 给本地调试脚本用：绕过 Cordis 直接拉起/停止 */
export const __testing = { start, stop, appDir, dataDir };
