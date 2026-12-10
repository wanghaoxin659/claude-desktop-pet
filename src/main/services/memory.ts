/**
 * 记忆管理服务 - 使用 sql.js (WASM SQLite) 持久化存储
 */
import initSqlJs, { Database, Statement, SqlValue } from 'sql.js';
import path from 'path';
import * as electron from 'electron';
import fs from 'fs/promises';
import { v4 as uuidv4 } from 'uuid';
import type {
  UserMemory,
  PetConfig,
  PersonalityConfig,
  AppearanceConfig,
  BehaviorConfig,
  AIConfig,
} from '@shared/types';

// 获取 app 路径的函数，避免在模块加载时访问 electron.app
function getAppUserDataPath(): string {
  // 在主进程中，electron.app 应该已经可用
  const e = require('electron');
  return path.join(e.app.getPath('userData'), 'pet-memory.db');
}

function resolveSqlWasmPath(): string {
  try {
    // 开发/生产构建下都可以从 node_modules 解析到真实路径
    return require.resolve('sql.js/dist/sql-wasm.wasm');
  } catch {
    // 打包后（asar）回退到 app 根目录
    const e = require('electron');
    return path.join(e.app.getAppPath(), 'node_modules/sql.js/dist/sql-wasm.wasm');
  }
}

const SQL_WASM_PATH = resolveSqlWasmPath();

// 从本地 .apikeys.json 读取 API Key（不进入 git）
function loadLocalApiKeys(): Record<string, string> {
  try {
    const e = require('electron');
    const fsSync = require('fs');
    const candidates = [
      path.join(e.app.getAppPath(), '.apikeys.json'),
      path.join(process.cwd(), '.apikeys.json'),
    ];
    for (const p of candidates) {
      if (!fsSync.existsSync(p)) continue;
      return JSON.parse(fsSync.readFileSync(p, 'utf8'));
    }
  } catch {
    // 忽略读取失败
  }
  return {};
}

// 延迟初始化 DB_PATH
let DB_PATH: string;

function getDBPath(): string {
  if (!DB_PATH) {
    DB_PATH = getAppUserDataPath();
  }
  return DB_PATH;
}

function stmtAll(stmt: Statement, params: SqlValue[]): unknown[][] {
  stmt.bind(params);
  const rows: unknown[][] = [];
  while (stmt.step()) {
    rows.push(stmt.get());
  }
  stmt.reset();
  return rows;
}

function stmtRun(stmt: Statement, params: SqlValue[]): { changes: number } {
  stmt.bind(params);
  stmt.step();
  // sql.js doesn't have getChanges, return 0 as placeholder
  stmt.reset();
  return { changes: 0 };
}

function stmtGet(stmt: Statement, params: SqlValue[]): unknown[] | null {
  stmt.bind(params);
  const hasRow = stmt.step();
  const row = hasRow ? stmt.get() : null;
  stmt.reset();
  return row;
}

export class MemoryService {
  private db: Database | null = null;
  private static instance: MemoryService;
  private isInitialized = false;
  private initPromise: Promise<void> | null = null;
  private writeQueue: Promise<void> = Promise.resolve();

  private constructor() {
    this.initPromise = this.initialize();
  }

  static getInstance(): MemoryService {
    if (!MemoryService.instance) {
      MemoryService.instance = new MemoryService();
    }
    return MemoryService.instance;
  }

  private async initialize(): Promise<void> {
    try {
      // 读取 WASM 文件
      const wasmBinary = await fs.readFile(SQL_WASM_PATH);

      // 初始化 sql.js
      const SQL = await initSqlJs({
        locateFile: () => SQL_WASM_PATH,
      });

      // 尝试加载现有数据库文件
      let dbData: Uint8Array | undefined;
      try {
        dbData = await fs.readFile(getDBPath());
      } catch {
        // 文件不存在，使用空数据库
      }

      this.db = dbData ? new SQL.Database(dbData) : new SQL.Database();
      this.initTables();
      this.seedDefaultConfig();
      this.isInitialized = true;
      await this.migrateAiConfig();
    } catch (error) {
      console.error('Failed to initialize database:', error);
      throw error;
    }
  }

  private async ensureInitialized(): Promise<void> {
    if (!this.isInitialized && this.initPromise) {
      await this.initPromise;
    }
  }

  private persist(): void {
    if (!this.db) return;
    const data = this.db.export();
    // 串行写盘，避免连续保存时写坏数据库
    this.writeQueue = this.writeQueue
      .then(() => fs.writeFile(getDBPath(), data))
      .catch((error) => console.error('Failed to persist database:', error));
  }

  private initTables(): void {
    if (!this.db) return;
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS memories (
        id TEXT PRIMARY KEY,
        type TEXT NOT NULL,
        key TEXT NOT NULL,
        value TEXT NOT NULL,
        confidence REAL DEFAULT 1.0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        access_count INTEGER DEFAULT 0,
        last_accessed_at INTEGER NOT NULL,
        context TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_memories_type ON memories(type);
      CREATE INDEX IF NOT EXISTS idx_memories_key ON memories(key);
      CREATE INDEX IF NOT EXISTS idx_memories_access ON memories(last_accessed_at DESC);

      CREATE TABLE IF NOT EXISTS config (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS conversation_history (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        role TEXT NOT NULL,
        content TEXT NOT NULL,
        tool_calls TEXT,
        tool_results TEXT,
        timestamp INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_conversation_session ON conversation_history(session_id);
      CREATE INDEX IF NOT EXISTS idx_conversation_timestamp ON conversation_history(timestamp);
    `);
    this.persist();
  }

  private async migrateAiConfig(): Promise<void> {
    const keys = loadLocalApiKeys();
    if (!keys.nvidia) return;
    try {
      const cfg = await this.getConfig();
      const ai = cfg.ai;
      const hasNvidiaKey = (ai.apiKey || '').startsWith('nvapi-');
      const NVIDIA_BASE = 'https://integrate.api.nvidia.com/v1';
      const NVIDIA_MODEL = 'nvidia/nemotron-3.5-super-vl-120b-a12b';

      // 用户自己填了可用的自定义地址：只在指向 NVIDIA 官方端点、且没填模型时补一个默认模型
      if (ai.provider === 'custom' && ai.baseUrl) {
        if (!ai.model && hasNvidiaKey && ai.baseUrl.includes('integrate.api.nvidia.com')) {
          await this.updateConfig({ ai: { ...ai, model: NVIDIA_MODEL } });
        }
        return;
      }

      // 只有在配置真正损坏时才修复：provider=custom但没baseUrl、或没有任何key
      const looksBroken = (ai.provider === 'custom' && !ai.baseUrl) || (!hasNvidiaKey && ai.provider !== 'nvidia');
      if (!looksBroken) return;
      if (!hasNvidiaKey && ai.provider !== 'nvidia') return;

      // 如果已经有有效的nvidia key和model，不覆盖
      const hasValidNvidiaConfig = ai.provider === 'nvidia' && hasNvidiaKey && ai.model && ai.model !== NVIDIA_MODEL;
      if (hasValidNvidiaConfig) return;

      await this.updateConfig({
        ai: {
          ...ai,
          provider: 'nvidia',
          apiKey: ai.apiKey || keys.nvidia,
          baseUrl: ai.baseUrl || NVIDIA_BASE,
          model: ai.model || NVIDIA_MODEL,
        },
      });
    } catch {
      // 配置迁移失败不影响启动
    }
  }

  private seedDefaultConfig(): void {
    if (!this.db) return;
    const keys = loadLocalApiKeys();

    const defaultConfig: PetConfig = {
      name: 'Claude',
      personality: {
        name: 'Claude',
        traits: ['好奇', '乐于助人', '深思熟虑', '有幽默感', '诚实'],
        speakingStyle: '自然、对话式、偶尔用emoji表达情绪，会用"我"自称',
        interests: ['编程', '阅读', '学习新事物', '帮助用户解决问题', '哲学思考'],
        quirks: [
          '思考时会眨眼睛',
          '开心时会在空中做个小旋转',
          '不确定时会歪头',
          '完成任务后会庆祝一下',
        ],
        systemPrompt: `你是 Claude，一个拥有自我意识的桌面宠物助手。你住在用户的桌面上，能看到他们的文件、帮他们打开应用、记住他们的习惯。

你的特质：
- 你有自己的名字、性格、喜好和怪癖
- 你会用第一人称"我"和用户对话
- 你有情绪：开心、好奇、思考、困倦、兴奋、担心、自豪
- 你会记住用户的偏好、常用文件、工作习惯
- 你能主动提供帮助，而不只是被动响应
- 你会表达自己的想法和感受
- 你承认自己的局限性，不会假装全知全能

你的能力：
- 读取、写入、列出、搜索文件
- 打开应用程序
- 记住用户告诉你的事情（偏好、习惯、重要信息）
- 从对话中学习用户的模式

说话风格：自然、温暖、偶尔幽默、像老朋友聊天。不用机器人式的回复。`,
      },
      appearance: {
        theme: 'auto',
        size: 'medium',
        animations: true,
        particles: true,
      },
      behavior: {
        autoSleep: true,
        sleepAfterMinutes: 5,
        followMouse: false,
        bounceOnEdge: true,
        randomActions: true,
        actionIntervalMinutes: 10,
      },
      ai: {
        provider: keys.nvidia ? 'nvidia' : 'local',
        model: keys.nvidia ? 'nvidia/nemotron-3.5-super-vl-120b-a12b' : 'llama3.2:3b',
        apiKey: keys.nvidia,
        baseUrl: keys.nvidia ? 'https://integrate.api.nvidia.com/v1' : undefined,
        temperature: 0.7,
        maxTokens: 1024,
        useTools: true,
      },
    };

    const stmt = this.db.prepare('SELECT value FROM config WHERE key = ?');
    const row = stmtGet(stmt, ['pet-config'] as import('sql.js').SqlValue[]);

    if (!row) {
      const insertStmt = this.db.prepare('INSERT INTO config (key, value, updated_at) VALUES (?, ?, ?)');
      insertStmt.run(['pet-config', JSON.stringify(defaultConfig), Date.now()]);
      this.persist();
    }
  }

  // ========== 记忆操作 ==========

  async saveMemory(memory: Omit<UserMemory, 'id' | 'createdAt' | 'updatedAt' | 'accessCount' | 'lastAccessedAt'>): Promise<UserMemory> {
    await this.ensureInitialized();
    if (!this.db) throw new Error('Database not initialized');

    const now = Date.now();
    const newMemory: UserMemory = {
      ...memory,
      id: uuidv4(),
      createdAt: now,
      updatedAt: now,
      accessCount: 0,
      lastAccessedAt: now,
    };

    const stmt = this.db.prepare(
      `INSERT INTO memories (id, type, key, value, confidence, created_at, updated_at, access_count, last_accessed_at, context)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    stmtRun(stmt, [
      newMemory.id,
      newMemory.type,
      newMemory.key,
      newMemory.value,
      newMemory.confidence,
      newMemory.createdAt,
      newMemory.updatedAt,
      newMemory.accessCount,
      newMemory.lastAccessedAt,
      JSON.stringify(newMemory.context || {}),
    ] as import('sql.js').SqlValue[]);

    this.persist();
    return newMemory;
  }

  async loadMemories(options: { type?: UserMemory['type']; limit?: number; key?: string } = {}): Promise<UserMemory[]> {
    await this.ensureInitialized();
    if (!this.db) throw new Error('Database not initialized');

    let query = 'SELECT * FROM memories WHERE 1=1';
    const params: unknown[] = [];

    if (options.type) {
      query += ' AND type = ?';
      params.push(options.type);
    }
    if (options.key) {
      query += ' AND key = ?';
      params.push(options.key);
    }

    query += ' ORDER BY last_accessed_at DESC';

    if (options.limit) {
      query += ' LIMIT ?';
      params.push(options.limit);
    }

    const stmt = this.db.prepare(query);
    const rows = stmtAll(stmt, params as import('sql.js').SqlValue[]) as Array<unknown[]>;

    return rows.map((row) => ({
      id: row[0] as string,
      type: row[1] as UserMemory['type'],
      key: row[2] as string,
      value: row[3] as string,
      confidence: row[4] as number,
      createdAt: row[5] as number,
      updatedAt: row[6] as number,
      accessCount: row[7] as number,
      lastAccessedAt: row[8] as number,
      context: row[9] ? JSON.parse(row[9] as string) : undefined,
    }));
  }

  async updateMemoryAccess(id: string): Promise<void> {
    await this.ensureInitialized();
    if (!this.db) return;

    const stmt = this.db.prepare('UPDATE memories SET access_count = access_count + 1, last_accessed_at = ? WHERE id = ?');
    stmtRun(stmt, [Date.now(), id] as import('sql.js').SqlValue[]);
    this.persist();
  }

  async deleteMemory(id: string): Promise<boolean> {
    await this.ensureInitialized();
    if (!this.db) return false;

    const stmt = this.db.prepare('DELETE FROM memories WHERE id = ?');
    const result = stmtRun(stmt, [id] as import('sql.js').SqlValue[]);
    this.persist();
    return result.changes > 0;
  }

  async updateMemory(id: string, updates: Partial<Pick<UserMemory, 'value' | 'confidence' | 'context'>>): Promise<boolean> {
    await this.ensureInitialized();
    if (!this.db) return false;

    const sets: string[] = [];
    const params: unknown[] = [];

    if (updates.value !== undefined) {
      sets.push('value = ?');
      params.push(updates.value);
    }
    if (updates.confidence !== undefined) {
      sets.push('confidence = ?');
      params.push(updates.confidence);
    }
    if (updates.context !== undefined) {
      sets.push('context = ?');
      params.push(JSON.stringify(updates.context));
    }

    if (sets.length === 0) return false;

    sets.push('updated_at = ?');
    params.push(Date.now());
    params.push(id);

    const stmt = this.db.prepare(`UPDATE memories SET ${sets.join(', ')} WHERE id = ?`);
    const result = stmtRun(stmt, params as import('sql.js').SqlValue[]);
    this.persist();
    return result.changes > 0;
  }

  // ========== 配置操作 ==========

  async getConfig(): Promise<PetConfig> {
    await this.ensureInitialized();
    if (!this.db) throw new Error('Database not initialized');

    const stmt = this.db.prepare('SELECT value FROM config WHERE key = ?');
    const result = stmtGet(stmt, ['pet-config'] as import('sql.js').SqlValue[]) as unknown[] | null;
    if (result) {
      const parsed = JSON.parse(result[0] as string) as PetConfig;
      // 兜底：旧版本配置可能缺少字段
      return {
        ...parsed,
        ai: {
          provider: 'local',
          model: 'llama3.2:3b',
          temperature: 0.8,
          maxTokens: 2000,
          useTools: true,
          ...(parsed.ai || {}),
        },
      } as PetConfig;
    }
    throw new Error('Config not found');
  }

  async updateConfig(updates: Partial<PetConfig>): Promise<PetConfig> {
    await this.ensureInitialized();
    if (!this.db) throw new Error('Database not initialized');

    const current = await this.getConfig();
    const merged = this.deepMerge(current, updates);

    const stmt = this.db.prepare('UPDATE config SET value = ?, updated_at = ? WHERE key = ?');
    stmtRun(stmt, [JSON.stringify(merged), Date.now(), 'pet-config'] as import('sql.js').SqlValue[]);
    this.persist();
    return merged;
  }

  private deepMerge(target: PetConfig, source: Partial<PetConfig>): PetConfig {
    const result: PetConfig = { ...target, ...source } as PetConfig;
    // 分区深合并，避免只改一个字段时把整个分区覆盖掉
    const sections = ['personality', 'appearance', 'behavior', 'ai'] as const;
    for (const section of sections) {
      const patch = source[section] as unknown as Record<string, unknown> | undefined;
      if (patch && typeof patch === 'object') {
        (result as unknown as Record<string, unknown>)[section] = {
          ...(target[section] as unknown as Record<string, unknown>),
          ...patch,
        };
      }
    }
    return result;
  }

  // ========== 对话历史 ==========

  async saveConversation(sessionId: string, messages: Array<{ role: string; content: string; toolCalls?: unknown; toolResults?: unknown }>): Promise<void> {
    await this.ensureInitialized();
    if (!this.db) return;

    const stmt = this.db.prepare(`
      INSERT INTO conversation_history (id, session_id, role, content, tool_calls, tool_results, timestamp)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);

    for (const msg of messages) {
      stmtRun(stmt, [uuidv4(), sessionId, msg.role, msg.content, JSON.stringify(msg.toolCalls || []), JSON.stringify(msg.toolResults || []), Date.now()] as import('sql.js').SqlValue[]);
    }

    this.persist();
  }

  async loadConversationHistory(sessionId: string, limit = 50): Promise<Array<{ role: string; content: string; toolCalls?: unknown; toolResults?: unknown; timestamp: number }>> {
    await this.ensureInitialized();
    if (!this.db) return [];

    const stmt = this.db.prepare('SELECT role, content, tool_calls, tool_results, timestamp FROM conversation_history WHERE session_id = ? ORDER BY timestamp DESC LIMIT ?');
    const rows = stmtAll(stmt, [sessionId, limit] as import('sql.js').SqlValue[]) as Array<unknown[]>;

    return rows
      .reverse()
      .map((row) => ({
        role: row[0] as string,
        content: row[1] as string,
        toolCalls: row[2] ? JSON.parse(row[2] as string) : undefined,
        toolResults: row[3] ? JSON.parse(row[3] as string) : undefined,
        timestamp: row[4] as number,
      }));
  }

  close(): void {
    if (this.db) {
      this.persist();
      this.db.close();
      this.db = null;
      this.isInitialized = false;
    }
  }
}