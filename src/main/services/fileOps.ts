/**
 * 文件操作服务 - 读取、写入、列出、搜索、监听文件变化
 */
import fs from 'fs/promises';
import path from 'path';
import { glob } from 'glob';
import chokidar from 'chokidar';
import type { FileOperation, FileOperationResult, PetConfig } from '@shared/types';
import { MemoryService } from './memory';

export class FileOpsService {
  private watchers: Map<string, chokidar.FSWatcher> = new Map();
  private memoryService: MemoryService;

  constructor() {
    this.memoryService = MemoryService.getInstance();
  }

  async execute(operation: FileOperation): Promise<FileOperationResult> {
    try {
      let data: unknown;

      switch (operation.type) {
        case 'read':
          data = await this.readFile(operation.path);
          break;
        case 'write':
          data = await this.writeFile(operation.path, operation.content || '');
          break;
        case 'list':
          data = await this.listDirectory(operation.path, operation.recursive);
          break;
        case 'delete':
          data = await this.deletePath(operation.path, operation.recursive);
          break;
        case 'create':
          data = await this.createPath(operation.path, operation.content);
          break;
        case 'move':
          data = await this.movePath(operation.path, operation.destination!);
          break;
        case 'copy':
          data = await this.copyPath(operation.path, operation.destination!);
          break;
        default:
          throw new Error(`Unknown operation type: ${(operation as FileOperation).type}`);
      }

      // 记忆常用文件路径
      await this.rememberFilePath(operation.path);

      return { success: true, data, operation };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : String(error),
        operation,
      };
    }
  }

  private async readFile(filePath: string): Promise<string> {
    const resolved = this.resolvePath(filePath);
    const stat = await fs.stat(resolved);

    if (stat.isDirectory()) {
      throw new Error('Path is a directory, use list operation');
    }

    // 限制文件大小 (10MB)
    if (stat.size > 10 * 1024 * 1024) {
      throw new Error('File too large (>10MB)');
    }

    return fs.readFile(resolved, 'utf-8');
  }

  private async writeFile(filePath: string, content: string): Promise<{ path: string; size: number }> {
    const resolved = this.resolvePath(filePath);
    await fs.mkdir(path.dirname(resolved), { recursive: true });
    await fs.writeFile(resolved, content, 'utf-8');
    const stat = await fs.stat(resolved);
    return { path: resolved, size: stat.size };
  }

  private async listDirectory(dirPath: string, recursive = false): Promise<Array<{ name: string; path: string; isDirectory: boolean; size?: number; modified: number }>> {
    const resolved = this.resolvePath(dirPath);
    const stat = await fs.stat(resolved);

    if (!stat.isDirectory()) {
      throw new Error('Path is not a directory');
    }

    if (recursive) {
      const files = await glob('**/*', { cwd: resolved, nodir: false, dot: false });
      const results = await Promise.all(
        files.map(async (file) => {
          const fullPath = path.join(resolved, file);
          const stat = await fs.stat(fullPath);
          return {
            name: file,
            path: fullPath,
            isDirectory: stat.isDirectory(),
            size: stat.isFile() ? stat.size : undefined,
            modified: stat.mtimeMs,
          };
        })
      );
      return results;
    } else {
      const entries = await fs.readdir(resolved, { withFileTypes: true });
      return Promise.all(
        entries.map(async (entry) => {
          const fullPath = path.join(resolved, entry.name);
          const stat = await fs.stat(fullPath);
          return {
            name: entry.name,
            path: fullPath,
            isDirectory: entry.isDirectory(),
            size: entry.isFile() ? stat.size : undefined,
            modified: stat.mtimeMs,
          };
        })
      );
    }
  }

  private async deletePath(filePath: string, recursive = false): Promise<{ path: string }> {
    const resolved = this.resolvePath(filePath);
    await fs.rm(resolved, { recursive, force: true });
    return { path: resolved };
  }

  private async createPath(filePath: string, content?: string): Promise<{ path: string; isDirectory: boolean }> {
    const resolved = this.resolvePath(filePath);
    const ext = path.extname(resolved);

    if (ext) {
      // 文件
      await fs.mkdir(path.dirname(resolved), { recursive: true });
      await fs.writeFile(resolved, content || '', 'utf-8');
      return { path: resolved, isDirectory: false };
    } else {
      // 目录
      await fs.mkdir(resolved, { recursive: true });
      return { path: resolved, isDirectory: true };
    }
  }

  private async movePath(source: string, destination: string): Promise<{ source: string; destination: string }> {
    const resolvedSource = this.resolvePath(source);
    const resolvedDest = this.resolvePath(destination);
    await fs.mkdir(path.dirname(resolvedDest), { recursive: true });
    await fs.rename(resolvedSource, resolvedDest);
    return { source: resolvedSource, destination: resolvedDest };
  }

  private async copyPath(source: string, destination: string): Promise<{ source: string; destination: string }> {
    const resolvedSource = this.resolvePath(source);
    const resolvedDest = this.resolvePath(destination);
    await fs.mkdir(path.dirname(resolvedDest), { recursive: true });

    const stat = await fs.stat(resolvedSource);
    if (stat.isDirectory()) {
      await this.copyDirRecursive(resolvedSource, resolvedDest);
    } else {
      await fs.copyFile(resolvedSource, resolvedDest);
    }
    return { source: resolvedSource, destination: resolvedDest };
  }

  private async copyDirRecursive(src: string, dest: string): Promise<void> {
    await fs.mkdir(dest, { recursive: true });
    const entries = await fs.readdir(src, { withFileTypes: true });

    for (const entry of entries) {
      const srcPath = path.join(src, entry.name);
      const destPath = path.join(dest, entry.name);

      if (entry.isDirectory()) {
        await this.copyDirRecursive(srcPath, destPath);
      } else {
        await fs.copyFile(srcPath, destPath);
      }
    }
  }

  private resolvePath(filePath: string): string {
    // 支持 ~ 和相对路径
    if (filePath.startsWith('~')) {
      const home = process.env.HOME || process.env.USERPROFILE || '';
      return path.join(home, filePath.slice(1));
    }
    return path.resolve(filePath);
  }

  private async rememberFilePath(filePath: string): Promise<void> {
    const resolved = this.resolvePath(filePath);
    const key = `file:${path.basename(resolved)}`;

    const existing = await this.memoryService.loadMemories({ key, limit: 1 });
    if (existing.length > 0) {
      const mem = existing[0];
      const ctx = (mem.context || {}) as Record<string, unknown>;
      await this.memoryService.updateMemory(mem.id, {
        value: resolved,
        context: { ...ctx, lastUsed: Date.now(), count: ((ctx.count as number) || 0) + 1 },
      });
    } else {
      await this.memoryService.saveMemory({
        type: 'file',
        key,
        value: resolved,
        confidence: 0.8,
        context: { lastUsed: Date.now(), count: 1 },
      });
    }
  }

  // ========== 文件监听 ==========

  watchPath(filePath: string, callback: (event: string, path: string) => void): () => void {
    const resolved = this.resolvePath(filePath);
    const watcher = chokidar.watch(resolved, { persistent: true, ignoreInitial: true });

    watcher.on('all', (event, changedPath) => {
      callback(event, changedPath);
    });

    this.watchers.set(resolved, watcher);

    return () => {
      watcher.close();
      this.watchers.delete(resolved);
    };
  }

  unwatchPath(filePath: string): void {
    const resolved = this.resolvePath(filePath);
    const watcher = this.watchers.get(resolved);
    if (watcher) {
      watcher.close();
      this.watchers.delete(resolved);
    }
  }

  closeAllWatchers(): void {
    for (const watcher of this.watchers.values()) {
      watcher.close();
    }
    this.watchers.clear();
  }

  // ========== 搜索文件 ==========

  async searchFiles(pattern: string, basePath?: string): Promise<string[]> {
    const searchBase = basePath ? this.resolvePath(basePath) : process.env.HOME || process.env.USERPROFILE || '.';
    return glob(pattern, { cwd: searchBase, absolute: true, nodir: true });
  }

  async getFileInfo(filePath: string): Promise<{ exists: boolean; isDirectory: boolean; size?: number; modified?: number; mimeType?: string }> {
    try {
      const resolved = this.resolvePath(filePath);
      const stat = await fs.stat(resolved);
      return {
        exists: true,
        isDirectory: stat.isDirectory(),
        size: stat.isFile() ? stat.size : undefined,
        modified: stat.mtimeMs,
        mimeType: this.getMimeType(resolved),
      };
    } catch {
      return { exists: false, isDirectory: false };
    }
  }

  private getMimeType(filePath: string): string {
    const ext = path.extname(filePath).toLowerCase();
    const mimeTypes: Record<string, string> = {
      '.txt': 'text/plain',
      '.md': 'text/markdown',
      '.js': 'application/javascript',
      '.ts': 'application/typescript',
      '.json': 'application/json',
      '.html': 'text/html',
      '.css': 'text/css',
      '.py': 'text/x-python',
      '.rs': 'text/x-rust',
      '.go': 'text/x-go',
      '.jpg': 'image/jpeg',
      '.jpeg': 'image/jpeg',
      '.png': 'image/png',
      '.gif': 'image/gif',
      '.svg': 'image/svg+xml',
      '.pdf': 'application/pdf',
      '.zip': 'application/zip',
    };
    return mimeTypes[ext] || 'application/octet-stream';
  }
}