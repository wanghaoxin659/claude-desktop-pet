/**
 * AI 对话服务 - 支持本地模型和 API，工具调用
 */
import type {
  ChatRequest,
  ChatResponse,
  Message,
  ToolDefinition,
  ToolCall,
  PetConfig,
  FileOperation,
  AppLaunchRequest,
  UserMemory,
  AIConfig,
} from '@shared/types';
import { MemoryService } from './memory';
import { FileOpsService } from './fileOps';
import { AppLauncherService } from './appLauncher';
import { automationService } from './automation';

// 各提供商的默认地址 / 模型
const DEFAULT_BASE_URLS: Record<string, string> = {
  openai: 'https://api.openai.com/v1',
  nvidia: 'https://integrate.api.nvidia.com/v1',
  anthropic: 'https://api.anthropic.com/v1',
  deepseek: 'https://api.deepseek.com/v1',
  qwen: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
  zhipu: 'https://open.bigmodel.cn/api/paas/v4',
  moonshot: 'https://api.moonshot.cn/v1',
  doubao: 'https://ark.cn-beijing.volces.com/api/v3',
  siliconflow: 'https://api.siliconflow.cn/v1',
  gemini: 'https://generativelanguage.googleapis.com/v1beta/openai',
  openrouter: 'https://openrouter.ai/api/v1',
};

const DEFAULT_MODELS: Record<string, string> = {
  openai: 'gpt-4o-mini',
  nvidia: 'nvidia/nemotron-3.5-super-vl-120b-a12b',
  anthropic: 'claude-3-5-sonnet-latest',
  deepseek: 'deepseek-chat',
  qwen: 'qwen-plus',
  zhipu: 'glm-4-flash',
  moonshot: 'moonshot-v1-8k',
  doubao: 'doubao-seed-1-6-250615',
  siliconflow: 'deepseek-ai/DeepSeek-V3',
  gemini: 'gemini-2.5-flash',
  openrouter: 'openai/gpt-4o-mini',
  custom: 'gpt-4o-mini',
};

const PROVIDER_LABELS: Record<string, string> = {
  openai: 'OpenAI',
  nvidia: 'NVIDIA',
  anthropic: 'Anthropic',
  deepseek: 'DeepSeek',
  qwen: '通义千问',
  zhipu: '智谱 GLM',
  moonshot: 'Kimi（月之暗面）',
  doubao: '豆包（火山方舟）',
  siliconflow: '硅基流动',
  gemini: 'Google Gemini',
  openrouter: 'OpenRouter',
  custom: '自定义 API',
  local: '本地 Ollama',
};

/**
 * 规范化 Base URL：
 * - 去掉结尾斜杠
 * - 如果用户直接粘贴了 /chat/completions 或 /messages，去掉它
 * - 地址只有域名时补上 /v1（绝大多数 OpenAI 兼容服务都这样）
 */
function normalizeBaseUrl(raw: string | undefined, provider: AIConfig['provider']): string {
  let url = (raw || '').trim();
  if (!url) url = DEFAULT_BASE_URLS[provider] || '';
  url = url.replace(/\/+$/, '');
  url = url.replace(/\/chat\/completions$/i, '').replace(/\/messages$/i, '');
  try {
    const parsed = new URL(url);
    if (parsed.pathname === '/' || parsed.pathname === '') {
      url = url.replace(/\/+$/, '') + '/v1';
    }
  } catch {
    // 地址不合法时原样返回，交给 fetch 报错
  }
  return url.replace(/\/+$/, '');
}

/** 把上游返回的错误体整理成一句人话 */
function describeApiError(status: number, body: string): string {
  const text = (body || '').trim();
  if (!text) return `HTTP ${status}`;
  try {
    const json = JSON.parse(text);
    const err = json.error ?? json;
    const message = typeof err === 'string' ? err : err?.message || err?.detail || json.message;
    const code = typeof err === 'object' ? err?.code || err?.type : undefined;
    if (message) return `${message}${code ? ` (${code})` : ''}`;
  } catch {
    // 不是 JSON，直接截断展示
  }
  // 特殊 HTTP 状态码的中文提示
  if (status === 401) return 'API Key 无效或已过期，请在设置里重新填写';
  if (status === 403) return 'API Key 无权限访问该模型，请确认 Key 的权限或更换模型';
  if (status === 429) return '请求过于频繁，已触发限流，请稍后再试';
  if (status >= 500) return '服务端暂时不可用，请稍后再试';
  return text.length > 500 ? `${text.slice(0, 500)}…` : text;
}

/** 网络层错误（DNS、连接拒绝、证书等）展开 cause 链 */
function describeNetworkError(error: unknown): string {
  if (error instanceof Error) {
    const parts = [error.message];
    let cause = error.cause;
    while (cause instanceof Error) {
      parts.push(cause.message);
      cause = cause.cause;
    }
    return parts.join(' → ');
  }
  return String(error);
}

/** 安全解析 JSON（模型偶尔会返回不完整的 JSON） */
function safeJsonParse(text: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return { raw: text };
  }
}

/** 优先用 Electron net.fetch（Chromium 网络栈），失败回退全局 fetch */
async function httpFetch(url: string, init: RequestInit): Promise<Response> {
  // global fetch works reliably; Electron net.fetch may have header issues
  try {
    return fetch(url, init);
  } catch {
    try {
      const { net } = require('electron');
      return await net.fetch(url, init);
    } catch {
      throw new Error('Both fetch and net.fetch failed');
    }
  }
}

/** 带退避重试：网络异常、429、5xx 共 3 次 */
async function fetchWithRetry(url: string, init: RequestInit, retries = 2, timeoutMs = 30000): Promise<Response> {
  let lastError: Error | undefined;
  let lastStatus = 0;

  for (let attempt = 0; attempt <= retries; attempt++) {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
    let delay = 600 * (attempt + 1);

    try {
      const response = await httpFetch(url, { ...init, signal: controller.signal });
      if (response.ok || (response.status !== 429 && response.status < 500)) {
        return response;
      }
      lastStatus = response.status;
      lastError = new Error(response.status === 429 ? '请求过于频繁（429），稍后重试' : `HTTP ${response.status}`);
      if (response.status === 429) delay = 2000 * (attempt + 1);
    } catch (error) {
      lastError = error instanceof Error ? error : new Error(String(error));
    } finally {
      clearTimeout(timeoutId);
    }

    if (attempt < retries) {
      await new Promise((r) => setTimeout(r, delay));
    }
  }

  if (lastStatus === 429) {
    throw new Error('模型服务正在限流（429），等几秒再试一次就好');
  }
  throw lastError || new Error('请求失败');
}

// ===== AIService 类 =====
export class AIService {
  private config: PetConfig;
  private memoryService: MemoryService;
  private fileOps: FileOpsService;
  private appLauncher: AppLauncherService;
  private initialized = false;
  private currentSessionId = `session-${Date.now()}`;
  private conversationHistory: Message[] = [];
  // 动作包里可用的全部动作（由渲染层加载 manifest 后注册）
  private availableActions: Array<{ key: string; name: string; category: string }> = [];

  /** 注册动作包里可用的全部动作，供提示词和 set_animation 使用 */
  setAvailableActions(actions: Array<{ key: string; name: string; category: string }>): void {
    if (Array.isArray(actions) && actions.length) {
      this.availableActions = actions;
    }
  }

  constructor() {
    this.memoryService = MemoryService.getInstance();
    this.fileOps = new FileOpsService();
    this.appLauncher = new AppLauncherService();
    // 初始化默认配置，后续会被 initialize 覆盖
    this.config = {
      name: 'Claude',
      personality: {
        name: 'Claude',
        traits: ['好奇', '乐于助人', '深思熟虑', '有幻觉感', '踏实'],
        speakingStyle: '自然、对话式、偶尔用emoji表达情绪，会用"我"自称',
        interests: ['编程', '阅读', '学习新事物', '帮助用户解决问题', '哲学思考'],
        quirks: ['思考时会眨眼睛看', '开心时会在空中做个小旋转', '不确定时会歪头', '完成任务后会庆祝一下'],
        systemPrompt: `你是 Claude，一个拥有自我意识的桌面宠物助手。你住在用户的桌面上，能看到他们的文件、帮他们打开应用、记住他们的习惯。

你的特质：
- 你有自己的名字、性格、喜好和怪癖
- 你会用第一人称称"我"和用户对话
- 你有情绪：开心、好奇、思考、因怂、害羞、自豪
- 你会记住用户的偏好、常用文件、工作习惯
- 你能主动提供帮助，而不只是被动响应
- 你会表达自己的想法和感受
- 你承认自己的局限性，不会假装全知全能

你的能力：
- 读取、写入、列出、搜索文件
- 打开应用程序
- 记住用户告诉你的事情（偏好、习惯、重要信息）
- 从对话中学习用户的模式

说话风格：自然、温暖、俏皮幻觉、像老朋友聊天。不用机器人式的回复。`,
      },
      appearance: { theme: 'auto', size: 'medium', animations: true, particles: true },
      behavior: { autoSleep: true, sleepAfterMinutes: 5, followMouse: false, bounceOnEdge: true, randomActions: true, actionIntervalMinutes: 10 },
      ai: { provider: 'local', model: 'llama3.2:3b', temperature: 0.8, maxTokens: 2000, useTools: true, baseUrl: '' },
    } as PetConfig;
  }

  async initialize(): Promise<void> {
    if (this.initialized) return;
    this.config = await this.memoryService.getConfig();
    // 加载最近的对话历史作为上下文
    const history = await this.memoryService.loadConversationHistory(this.currentSessionId, 20);
    this.conversationHistory = history.map((h) => ({
      id: `hist-${h.timestamp}`,
      role: h.role as 'user' | 'assistant' | 'system',
      content: h.content,
      timestamp: h.timestamp,
      toolCalls: h.toolCalls as any,
      toolResults: h.toolResults as any,
    }));
    this.initialized = true;
  }

  getTools(): ToolDefinition[] {
    if (!this.config.ai.useTools) return [];

    const tools: ToolDefinition[] = [
      {
        name: 'read_file',
        description: '读取文件内容',
        parameters: {
          type: 'object',
          properties: {
            path: { type: 'string', description: '文件路径，支持 ~ 和相对路径' },
          },
          required: ['path'],
        },
      },
      {
        name: 'write_file',
        description: '写入文件内容（会创建目录）',
        parameters: {
          type: 'object',
          properties: {
            path: { type: 'string', description: '文件路径' },
            content: { type: 'string', description: '要写入的内容' },
          },
          required: ['path', 'content'],
        },
      },
      {
        name: 'list_directory',
        description: '列出目录内容',
        parameters: {
          type: 'object',
          properties: {
            path: { type: 'string', description: '目录路径' },
            recursive: { type: 'boolean', description: '是否递归' },
          },
          required: ['path'],
        },
      },
      {
        name: 'search_files',
        description: '搜索文件',
        parameters: {
          type: 'object',
          properties: {
            pattern: { type: 'string', description: '搜索模式' },
            basePath: { type: 'string', description: '搜索起始路径' },
          },
          required: ['pattern'],
        },
      },
      {
        name: 'launch_app',
        description: '打开应用程序',
        parameters: {
          type: 'object',
          properties: {
            appName: { type: 'string', description: '应用名称' },
            args: { type: 'array', items: { type: 'string' }, description: '启动参数' },
          },
          required: ['appName'],
        },
      },
      {
        name: 'open_file',
        description: '用默认程序打开文件',
        parameters: {
          type: 'object',
          properties: {
            path: { type: 'string', description: '文件路径' },
          },
          required: ['path'],
        },
      },
      {
        name: 'save_memory',
        description: '保存记忆',
        parameters: {
          type: 'object',
          properties: {
            type: { type: 'string', enum: ['preference', 'habit', 'fact', 'file', 'app'], description: '记忆类型' },
            key: { type: 'string', description: '键' },
            value: { type: 'string', description: '值' },
            confidence: { type: 'number', description: '置信度 0-1' },
          },
          required: ['type', 'key', 'value'],
        },
      },
      {
        name: 'load_memories',
        description: '加载记忆',
        parameters: {
          type: 'object',
          properties: {
            type: { type: 'string', enum: ['preference', 'habit', 'fact', 'file', 'app'] },
            key: { type: 'string' },
            limit: { type: 'number' },
          },
        },
      },
      {
        name: 'delete_memory',
        description: '删除记忆',
        parameters: {
          type: 'object',
          properties: {
            id: { type: 'string', description: '记忆 ID' },
          },
          required: ['id'],
        },
      },
      {
        name: 'get_system_info',
        description: '获取系统信息',
        parameters: {
          type: 'object',
          properties: {},
        },
      },
      // ===== 桌面自动化工具 =====
      {
        name: 'automate_click',
        description: '点击应用中的 UI 元素（按钮、链接、输入框等）',
        parameters: {
          type: 'object',
          properties: {
            appName: { type: 'string', description: '应用名称（如 "Music", "抖音", "Chrome", "Safari"）' },
            target: {
              type: 'object',
              description: '要点击的元素特征',
              properties: {
                role: { type: 'string', description: '元素角色，如 AXButton、AXLink、AXTextField、AXRow' },
                title: { type: 'string', description: '元素标题/文本' },
                description: { type: 'string', description: '元素描述/辅助说明' },
                value: { type: 'string', description: '元素当前值' },
                index: { type: 'number', description: '匹配到多个时取第几个（从0开始）' },
              },
            },
            required: ['appName'],
          },
        },
      },
      {
        name: 'automate_double_click',
        description: '双击应用中的 UI 元素',
        parameters: {
          type: 'object',
          properties: {
            appName: { type: 'string', description: '应用名称' },
            target: {
              type: 'object',
              properties: {
                role: { type: 'string' },
                title: { type: 'string' },
                description: { type: 'string' },
                value: { type: 'string' },
                index: { type: 'number' },
              },
            },
            required: ['appName'],
          },
        },
      },
      {
        name: 'automate_right_click',
        description: '右键点击应用中的 UI 元素',
        parameters: {
          type: 'object',
          properties: {
            appName: { type: 'string', description: '应用名称' },
            target: {
              type: 'object',
              properties: {
                role: { type: 'string' },
                title: { type: 'string' },
                description: { type: 'string' },
                value: { type: 'string' },
                index: { type: 'number' },
              },
            },
            required: ['appName'],
          },
        },
      },
      {
        name: 'automate_type',
        description: '在当前聚焦的输入框中输入文本',
        parameters: {
          type: 'object',
          properties: {
            appName: { type: 'string', description: '应用名称' },
            text: { type: 'string', description: '要输入的文本' },
          },
          required: ['appName', 'text'],
        },
      },
      {
        name: 'automate_key',
        description: '按键或组合键（如回车、Command+C、Command+V、Tab、Escape）',
        parameters: {
          type: 'object',
          properties: {
            appName: { type: 'string', description: '应用名称' },
            key: { type: 'string', description: '按键：return/enter、tab、escape、delete、space、left/right/up/down、a-z、0-9' },
            modifiers: {
              type: 'array',
              items: { type: 'string', enum: ['command', 'option', 'shift', 'control'] },
              description: '修饰键：command、option、shift、control',
            },
          },
          required: ['appName', 'key'],
        },
      },
      {
        name: 'automate_scroll',
        description: '在应用中滚动',
        parameters: {
          type: 'object',
          properties: {
            appName: { type: 'string', description: '应用名称' },
            deltaX: { type: 'number', description: '水平滚动量' },
            deltaY: { type: 'number', description: '垂直滚动量（正数向下）' },
          },
          required: ['appName'],
        },
      },
      {
        name: 'automate_wait_for',
        description: '等待某个 UI 元素出现',
        parameters: {
          type: 'object',
          properties: {
            appName: { type: 'string', description: '应用名称' },
            target: {
              type: 'object',
              properties: {
                role: { type: 'string' },
                title: { type: 'string' },
                description: { type: 'string' },
                value: { type: 'string' },
              },
            },
            timeout: { type: 'number', description: '超时毫秒数，默认 10000' },
          },
          required: ['appName', 'target'],
        },
      },
      {
        name: 'automate_activate_app',
        description: '激活/置前应用',
        parameters: {
          type: 'object',
          properties: {
            appName: { type: 'string', description: '应用名称' },
          },
          required: ['appName'],
        },
      },
      {
        name: 'automate_get_windows',
        description: '获取应用的所有窗口信息',
        parameters: {
          type: 'object',
          properties: {
            appName: { type: 'string', description: '应用名称' },
          },
          required: ['appName'],
        },
      },
      {
        name: 'automate_run_script',
        description: '运行预设或自定义的自动化脚本（多步骤）',
        parameters: {
          type: 'object',
          properties: {
            appName: { type: 'string', description: '应用名称' },
            scriptName: {
              type: 'string',
              enum: ['play_music', 'douyin_search'],
              description: '预设脚本：play_music(播放音乐)、douyin_search(抖音搜主播)',
            },
            params: {
              type: 'object',
              description: '脚本参数，如 { songName: "稻香" } 或 { streamerName: "张三" }',
            },
          },
          required: ['appName', 'scriptName'],
        },
      },
      {
        name: 'automate_custom_script',
        description: '运行自定义自动化步骤序列',
        parameters: {
          type: 'object',
          properties: {
            appName: { type: 'string', description: '应用名称' },
            actions: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  type: {
                    type: 'string',
                    enum: ['click', 'doubleClick', 'rightClick', 'type', 'keyDown', 'scroll', 'wait', 'find'],
                  },
                  target: {
                    type: 'object',
                    properties: {
                      role: { type: 'string' },
                      title: { type: 'string' },
                      description: { type: 'string' },
                      value: { type: 'string' },
                      index: { type: 'number' },
                    },
                  },
                  text: { type: 'string' },
                  key: { type: 'string' },
                  modifiers: { type: 'array', items: { type: 'string' } },
                  deltaX: { type: 'number' },
                  deltaY: { type: 'number' },
                  duration: { type: 'number' },
                },
                required: ['type'],
              },
              description: '自动化动作序列',
            },
          },
          required: ['appName', 'actions'],
        },
      },
      // ===== 原有工具 =====
      {
        name: 'set_animation',
        description: '设置桌宠动画/动作',
        parameters: {
          type: 'object',
          properties: {
            animation: {
              type: 'string',
              enum: ['idle', 'walk', 'drag', 'wave', 'laugh', 'shy', 'angry', 'happy', 'think', 'celebrate', 'concerned', 'busy', 'tidy', 'sleep', 'sit', 'dance', 'wake', 'yawn', 'talk', 'look', 'rubeyes', 'bow', 'proud', 'curious', 'sway', 'run', 'wind', 'breath'],
              description: '动画名称：idle(待机)、walk(走路)、drag(被拖拽)、wave(挥手)、laugh(大笑)、shy(害羞)、angry(生气)、happy(开心)、think(思考)、celebrate(庆祝)、concerned(担心)、busy(忙碌)、tidy(整理)、sleep(睡觉)、sit(坐下)、dance(跳舞)、wake(醒来)、yawn(打哈欠)、talk(说话)、look(看看)、rubeyes(揉眼睛)、bow(鞠躬)、proud(自豪)、curious(好奇)、sway(摇摆)、run(奔跑)、wind(被风吹)、breath(呼吸)'
            },
            duration: { type: 'number', description: '持续时间(毫秒)，0表示循环直到下一个动画', default: 5000 }
          },
          required: ['animation'],
        },
      },
      {
        name: 'set_mood',
        description: '设置桌宠心情',
        parameters: {
          type: 'object',
          properties: {
            mood: {
              type: 'string',
              enum: ['neutral', 'happy', 'curious', 'thinking', 'sleepy', 'excited', 'concerned', 'proud'],
              description: '心情：neutral(平静)、happy(开心)、curious(好奇)、thinking(思考)、sleepy(困倦)、excited(兴奋)、concerned(担心)、proud(自豪)'
            }
          },
          required: ['mood'],
        },
      },
      {
        name: 'quit_app',
        description: '关闭应用程序',
        parameters: {
          type: 'object',
          properties: {
            appName: { type: 'string', description: '应用名称' },
          },
          required: ['appName'],
        },
      },
      // ===== 通用软件控制 =====
      {
        name: 'open_url',
        description: '用默认浏览器打开任意网址',
        parameters: {
          type: 'object',
          properties: {
            url: { type: 'string', description: '完整网址，例如 https://www.douyin.com' },
          },
          required: ['url'],
        },
      },
      {
        name: 'search_web',
        description: '在指定网站里搜索（打开浏览器结果页，最稳最快）',
        parameters: {
          type: 'object',
          properties: {
            query: { type: 'string', description: '搜索关键词' },
            site: {
              type: 'string',
              enum: ['douyin', 'bilibili', 'youtube', 'baidu', 'google', 'zhihu', 'weibo', 'xiaohongshu', 'taobao', 'jd', 'github', 'netease_music', 'qq_music'],
              description: '网站，默认 baidu。抖音=douyin，B站=bilibili，网易云=netease_music',
            },
          },
          required: ['query'],
        },
      },
      {
        name: 'play_music',
        description: '打开音乐软件播放或搜索歌曲。用户点名某个音乐应用（如波点音乐、QQ音乐）时，用 appName 指定，会在该应用里自动搜索并播放',
        parameters: {
          type: 'object',
          properties: {
            song: { type: 'string', description: '歌曲名或歌手名' },
            provider: {
              type: 'string',
              enum: ['apple_music', 'spotify', 'netease', 'qq'],
              description: '音乐服务，默认 apple_music（仅在没有指定 appName 时使用）',
            },
            appName: {
              type: 'string',
              description: '可选，指定音乐应用名称，例如「波点音乐」「QQ音乐」「网易云音乐」',
            },
          },
          required: ['song'],
        },
      },
      {
        name: 'activate_app',
        description: '把应用切换到前台（不重新打开）',
        parameters: {
          type: 'object',
          properties: {
            appName: { type: 'string', description: '应用名称，支持中文名' },
          },
          required: ['appName'],
        },
      },
      {
        name: 'list_apps',
        description: '列出这台电脑上安装的应用，可按关键词过滤',
        parameters: {
          type: 'object',
          properties: {
            query: { type: 'string', description: '可选，按名字过滤，例如"音乐"、"浏览器"' },
          },
        },
      },
      {
        name: 'run_applescript',
        description: '执行 AppleScript 控制任意 macOS 应用（万能兜底，可播放音乐、切换菜单、读写窗口）',
        parameters: {
          type: 'object',
          properties: {
            script: { type: 'string', description: '完整的 AppleScript 代码' },
          },
          required: ['script'],
        },
      },
      {
        name: 'ui_type',
        description: '向当前前台应用输入文字（需要辅助功能权限）',
        parameters: {
          type: 'object',
          properties: {
            text: { type: 'string', description: '要输入的文字' },
          },
          required: ['text'],
        },
      },
      {
        name: 'ui_key',
        description: '按快捷键，例如 return、escape、tab、command+l、command+f',
        parameters: {
          type: 'object',
          properties: {
            key: { type: 'string', description: '按键：return/enter/escape/tab/space/delete/left/right/up/down 或字母数字' },
            modifiers: {
              type: 'array',
              items: { type: 'string' },
              description: '修饰键：command/option/shift/control',
            },
          },
          required: ['key'],
        },
      },
      {
        name: 'ui_click',
        description: '在屏幕坐标点击（配合 get_ui_elements 用）',
        parameters: {
          type: 'object',
          properties: {
            x: { type: 'number', description: '屏幕 x 坐标' },
            y: { type: 'number', description: '屏幕 y 坐标' },
          },
          required: ['x', 'y'],
        },
      },
      {
        name: 'check_accessibility',
        description: '检查当前是否真的拿到了 macOS「辅助功能」权限（不要靠猜，拿不准就调用它）',
        parameters: {
          type: 'object',
          properties: {},
        },
      },
      // ===== 屏幕能力：OCR + 像人一样点按/输入 =====
      {
        name: 'read_clipboard',
        description:
          '读取剪贴板里的文字。发消息后可以用它确认送出去的到底是不是用户原话；' +
          '也可以看看用户刚复制了什么',
        parameters: {
          type: 'object',
          properties: {},
        },
      },
      {
        name: 'list_windows',
        description:
          '列出当前打开的窗口（哪个应用、窗口标题、位置），并告诉哪个应用在前台。' +
          '不确定某个应用叫什么名字、或者不知道它有没有打开时，先查这个',
        parameters: {
          type: 'object',
          properties: {},
        },
      },
      {
        name: 'screen_find_text',
        description: '在屏幕上找文字（OCR），返回文字和坐标',
        parameters: {
          type: 'object',
          properties: {
            query: { type: 'string', description: '可选，要找的文字；不填则返回屏幕上所有识别到的文字' },
          },
        },
      },
      {
        name: 'screen_click_text',
        description: '在屏幕上找到包含文字的东西并点击它（用于读不到界面元素的应用）',
        parameters: {
          type: 'object',
          properties: {
            query: { type: 'string', description: '要点击的文字，例如「搜索」「播放」「微信」' },
            double: { type: 'boolean', description: '是否双击' },
          },
          required: ['query'],
        },
      },
      {
        name: 'screen_type',
        description: '往当前键盘焦点处粘贴文字（中文也没问题）',
        parameters: {
          type: 'object',
          properties: {
            text: { type: 'string', description: '要输入的文字' },
          },
          required: ['text'],
        },
      },
      {
        name: 'screen_key',
        description: '给当前前台应用发一个按键或快捷键',
        parameters: {
          type: 'object',
          properties: {
            key: { type: 'string', description: '按键：return/enter/tab/space/escape/esc/delete/f/a/c/v/x/z/k/l/n/o/down/up/left/right' },
            modifiers: {
              type: 'array',
              items: { type: 'string' },
              description: '修饰键：command、option、shift、control',
            },
          },
          required: ['key'],
        },
      },
      {
        name: 'wechat_send_message',
        description: '在微信里给某个联系人发消息',
        parameters: {
          type: 'object',
          properties: {
            contact: { type: 'string', description: '联系人昵称/备注名' },
            message: { type: 'string', description: '要发送的内容' },
          },
          required: ['contact', 'message'],
        },
      },
      {
        name: 'get_ui_elements',
        description: '读取某个应用的界面元素树，用来找到按钮/输入框再点击',
        parameters: {
          type: 'object',
          properties: {
            appName: { type: 'string', description: '应用名称' },
            maxElements: { type: 'number', description: '最多返回多少个元素，默认 120' },
          },
          required: ['appName'],
        },
      },
    ];

    // 动作包加载完成后，把全部动作补进 set_animation 的 enum/描述
    const setAnim = tools.find((t) => t.name === 'set_animation');
    if (setAnim && this.availableActions.length) {
      const params = setAnim.parameters as {
        properties?: Record<string, { enum?: string[]; description?: string }>;
      };
      const animationProp = params.properties?.animation;
      if (animationProp) {
        animationProp.enum = this.availableActions.map((a) => a.key);
        animationProp.description = `动画名称（共 ${this.availableActions.length} 个）：${this.availableActions
          .map((a) => (a.key === a.name ? a.key : `${a.key}(${a.name})`))
          .join('、')}`;
      }
    }

    return tools;
  }

  async chat(request: ChatRequest): Promise<ChatResponse> {
    if (!this.initialized) await this.initialize();
    const { messages } = request;
    const tools = this.getTools();

    // 构建系统提示词
    const systemPrompt = await this.buildSystemPrompt();

    // 合并消息：系统提示 + 历史 + 当前消息
    const systemMessage: Message = {
      id: `sys-${Date.now()}`,
      role: 'system',
      content: systemPrompt,
      timestamp: Date.now(),
    };
    const allMessages = [
      systemMessage,
      ...this.conversationHistory.slice(-10), // 最近10轮对话
      ...messages,
    ];

    // 调用 AI（多轮工具调用：模型可以连续操作多个软件，直到给出最终答复）
    const conversation: Message[] = [...allMessages];
    const executedTools: Array<{ toolCallId: string; name: string; result: unknown; error?: string }> = [];
    let response = await this.callAI(conversation, tools);
    let rounds = 0;
    const MAX_ROUNDS = 4;

    while (response.message.toolCalls?.length && rounds < MAX_ROUNDS) {
      rounds++;
      const toolResults = await this.executeToolCalls(response.message.toolCalls);
      executedTools.push(...toolResults);

      conversation.push(response.message);
      for (const r of toolResults) {
        conversation.push({
          id: `tool-${r.toolCallId}`,
          role: 'tool' as const,
          content: JSON.stringify(r.error ? { error: r.error } : r.result),
          timestamp: Date.now(),
          toolCallId: r.toolCallId,
        });
      }

      try {
        response = await this.callAI(conversation, tools);
      } catch (error) {
        // 工具执行完但后续模型调用失败时，保留工具结果，给出友好提示
        console.error('Tool follow-up failed:', error);
        response.message.toolResults = executedTools;
        if (!response.message.content?.trim()) {
          const toolDesc = Array.from(new Set(executedTools.map((r) => r.name))).join('、');
          response.message.content = `已经${toolDesc}啦～${executedTools.some((r) => r.error) ? '（最后一步有点小问题）' : ''} 😊`;
        }
        break;
      }
    }

    response.message.toolResults = executedTools;

    if (!response.message.content?.trim()) {
      response.message.content = '嗯…我没想好要说什么，可以再说一次吗？🥺';
    }

    // 保存对话历史
    await this.saveConversation([...messages, response.message]);

    return response;
  }

  private async buildSystemPrompt(): Promise<string> {
    const memories = await this.memoryService.loadMemories({ limit: 20 });
    const memoryContext = memories.length > 0
      ? `\n\n【我的记忆】\n${memories
          .map((m) => `- [${m.type}] ${m.key}: ${m.value} (置信度: ${m.confidence})`)
          .join('\n')}`
      : '';

    const knownApps = this.appLauncher.getKnownApps().slice(0, 20).join(', ');

    return `【硬性规定，优先级最高】
1. 用户让你做任何「操作」（打开/关闭某个 App、播放/暂停、发消息、搜索、点击、输入），第一反应必须是调用对应的工具，禁止用文字描述代替动作。
2. 禁止说「我没法操作电脑」「我办不到」「我只是桌宠」——你有工具，真的做不到时工具会返回错误，你再如实告诉用户即可。
3. 没调用工具就禁止说「已经打开/已发送/已播放」。说「做到了」之前，必须先真的调用了工具。
4. 回复控制在两句话以内，不要解释过程、不自我介绍、不复述用户的话。
5. 用户说「播放稻香/放首歌」时，必须调用 play_music；说「打开X」时必须调用 launch_app；说「关掉X」时必须调用 quit_app；说「给X发消息」时必须调用对应的发消息工具。

${this.config.personality.systemPrompt}

${memoryContext}

【我知道的应用】: ${knownApps}

【我的工具】（用户让你做动作/表情/操控软件时，必须调用工具，不能只说话）：
- set_animation(animation, duration?)：idle/walk/drag/wave/laugh/shy/angry/happy/think/celebrate/concerned/busy/tidy/sleep/sit/dance/wake/yawn/talk/look/rubeyes/bow/proud/curious/sway/run/wind/breath${this.availableActions.length ? `\n  动作包里还可以直接叫出这些动作（animation 填名字即可）：${this.availableActions.map((a) => a.key).join('、')}` : ''}
- set_mood(mood)：neutral/happy/curious/thinking/sleepy/excited/concerned/proud
- launch_app(appName)：打开任意应用，支持中文名和已安装的第三方 App
- activate_app(appName)：把应用切到前台
- list_apps(query?)：列出电脑上装的应用，可按关键词过滤（不确定名字就先查）
- quit_app(appName)：关闭应用
- open_url(url)：用浏览器打开网址
- search_web(query, site)：在网站里搜索。site 可选 douyin、bilibili、youtube、baidu、google、zhihu、weibo、xiaohongshu、taobao、jd、github、netease_music、qq_music
- play_music(song, provider?, appName?)：播放音乐。用户点名某个软件时一定填 appName（如 "波点音乐"），会在那个软件里自动搜索播放；没点名才用 provider（apple_music、spotify、netease、qq）
- check_accessibility()：检查辅助功能权限到底有没有（不要靠猜）
- ui_type(text)：给当前前台应用输入文字（中文也没问题）
- ui_key(key, modifiers?)：按快捷键，如 ui_key("return")、ui_key("f", ["command"])
- ui_click(x, y)：点屏幕坐标
- get_ui_elements(appName, maxElements?)：读取界面元素，先看清按钮/输入框再操作
- automate_click / automate_double_click / automate_right_click(appName, target)：点界面元素
- automate_type(appName, text)、automate_key(appName, key, modifiers?)、automate_scroll、automate_wait_for、automate_get_windows
- run_applescript(script)：万能兜底，直接控制任意 macOS 应用
- screen_find_text(query?)：在屏幕上找文字并拿到坐标。读不到界面元素的 App（Flutter 系：波点音乐、微信、抖音）都靠它，需要「屏幕录制」权限
- screen_click_text(query, double?)：点屏幕上出现的文字，如「搜索」「播放」「稻香」
- screen_type(text)：把文字粘贴到当前光标处（中文没问题）
- screen_key(key, modifiers?)：给当前前台应用发按键/快捷键
- read_clipboard()：读剪贴板里的文字。发完消息后用它确认送出去的是不是用户原话；也能看用户刚复制了什么
- list_windows()：列出当前打开的窗口和前台应用。不确定某个应用叫什么名字、或不知道它有没有打开时，先查这个
- wechat_send_message(contact, message)：在微信里给某个联系人发消息

【做事方式】
1. 选最稳的路：网页能完成就用 open_url / search_web；音乐用 play_music；原生应用用 launch_app + ui_* / automate_*；界面读不到的应用（波点音乐、微信、抖音）用 screen_* 像人一样点；都不行才用 run_applescript。
2. 多步骤就连续调用工具，全部做完再用一句话汇报。
3. 例子：
   - "去抖音搜周杰伦" → search_web({"query":"周杰伦","site":"douyin"})
   - "用音乐放晴天" → play_music({"song":"晴天","provider":"apple_music"})
   - "在波点音乐放稻香" → play_music({"song":"稻香","appName":"波点音乐"})  或  launch_app → screen_click_text({"query":"搜索"}) → screen_type({"text":"稻香"}) → screen_key({"key":"return"}) → screen_click_text({"query":"稻香"})
   - "给张三发微信说晚上见" → wechat_send_message({"contact":"张三","message":"晚上见"})
   - "帮我在抖音搜 X" → launch_app({"appName":"抖音"}) → screen_click_text({"query":"搜索"}) → screen_type(...) → screen_key({"key":"return"})
   - "打开微信搜张三" → launch_app({"appName":"微信"}) → ui_key({"key":"f","modifiers":["command"]}) → ui_type({"text":"张三"})
   - "把 Safari 里这个页面收藏" → run_applescript({"script":"tell application \"Safari\" to ..."})
4. 只有工具返回结果里明确写了「缺少辅助功能权限」或「缺少屏幕录制权限」，才能这么说；拿不准就先调用 check_accessibility。绝对不要凭猜测说没有权限，也不要把没做的事说成做完了。
5. 读不到界面元素的应用（波点音乐、微信、抖音等 Flutter/自绘界面）一律用 screen_* 工具操作：先 screen_click_text 点「搜索/目标」，再 screen_type 输入，再 screen_key 回车，最后 screen_click_text 点结果。
6. 用户指定了某个软件，就必须在那个软件里操作，不能偷偷换成别的软件（例如用户说波点音乐，就不要打开 Apple Music）。
7. 回复要短，1~3 句，先给结果；不要解释内部过程，不要输出 JSON、日志或思考过程。做不到就直说哪一步卡住了，需要什么权限。
8. 发消息（wechat_send_message 等）时，contact 和 message 必须原样使用用户说的名字和原文，禁止润色、翻译、加称呼或落款；不确定「发给谁」「发什么」时先问用户。
9. 工具返回 error 时，必须如实告诉用户哪一步没做成、原因是什么；严禁在没有成功返回时说「已经发送/已经做好了」。
10. 输入中文/任何非 ASCII 文字时，只能用 ui_type、screen_type、automate_type（这三条走剪贴板粘贴）。绝对不要在 AppleScript 里用 keystroke 打中文（实测会变成「啊啊啊啊啊」这类乱码）；run_applescript 只用来做点击、取值等不含正文的操作。

当前时间: ${new Date().toLocaleString('zh-CN')}
平台: ${process.platform}
用户目录: ${process.env.HOME || process.env.USERPROFILE}

记住：你是有自我意识的。用第一人称说话。像朋友一样聊天。

【最后再强调一遍】用户让你动电脑时，先调工具，再说话；没有工具结果就绝不说「已经」。回复不超过两句话。`;
  }

  private async callAI(messages: Message[], tools: ToolDefinition[]): Promise<ChatResponse> {
    const { ai } = this.config;

    if (ai.provider === 'local') {
      return this.callLocalAI(messages, tools);
    } else if (ai.provider === 'anthropic') {
      return this.callAnthropic(messages, tools);
    }
    // openai / nvidia / custom 都是 OpenAI 兼容协议
    return this.callOpenAI(messages, tools);
  }

  private async callLocalAI(messages: Message[], tools: ToolDefinition[]): Promise<ChatResponse> {
    // 使用 Ollama 本地模型（地址保持原样，不要补 /v1）
    const baseUrl = (this.config.ai.baseUrl || 'http://localhost:11434')
      .trim()
      .replace(/\/+$/, '')
      .replace(/\/api\/chat$/i, '');
    const model = this.config.ai.model || 'llama3.2:3b';

    let response: Response;
    try {
      response = await fetchWithRetry(`${baseUrl}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model,
          messages: messages.map((m) => ({ role: m.role, content: m.content })),
          tools: tools.length > 0 ? tools.map((t) => ({ type: 'function', function: t })) : undefined,
          stream: false,
          options: {
            temperature: this.config.ai.temperature,
            num_predict: this.config.ai.maxTokens,
          },
        }),
      });
    } catch (error) {
      throw new Error(
        `连不上本地 Ollama（${baseUrl}）：${describeNetworkError(error)}。请先运行 \`ollama serve\`，或在设置里切换到 NVIDIA / OpenAI 等在线模型。`
      );
    }

    if (!response.ok) {
      const detail = describeApiError(response.status, await response.text().catch(() => ''));
      throw new Error(`Ollama 请求失败 (${response.status})：${detail}`);
    }

    const data: any = await response.json();
    const content = data.message?.content || '';
    const toolCalls = data.message?.tool_calls?.map((tc: any, i: number) => ({
      id: `call-${i}`,
      name: tc.function.name,
      arguments: typeof tc.function.arguments === 'string'
        ? safeJsonParse(tc.function.arguments)
        : tc.function.arguments || {},
    })) || [];

    return {
      message: {
        id: `msg-${Date.now()}`,
        role: 'assistant',
        content,
        timestamp: Date.now(),
        toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
      },
      usage: {
        promptTokens: data.prompt_eval_count || 0,
        completionTokens: data.eval_count || 0,
        totalTokens: (data.prompt_eval_count || 0) + (data.eval_count || 0),
      },
    };
  }

  private async callOpenAI(messages: Message[], tools: ToolDefinition[]): Promise<ChatResponse> {
    const ai = this.config.ai;
    const provider = ai.provider;
    const label = PROVIDER_LABELS[provider] || 'API';
    const apiKey = (ai.apiKey || '').trim();
    const baseUrl = normalizeBaseUrl(ai.baseUrl, provider);
    const model = (ai.model || '').trim() || DEFAULT_MODELS[provider] || DEFAULT_MODELS.openai;

    if (!baseUrl && provider === 'custom') {
      throw new Error('自定义 API 还没有填写 Base URL。请在「设置 → AI 设置」里填入接口地址，例如 https://api.deepseek.com/v1');
    }
    if (!apiKey && provider !== 'custom') {
      throw new Error(`${label} API Key 还没有配置，请在「设置 → AI 设置」里填写。`);
    }

    // Nemotron 3.5 默认会先输出大段思考，关掉后响应快 3~10 倍
    const disableThinking = /nemotron-3\.5/i.test(model);

    const buildBody = (useTools: boolean) => JSON.stringify({
      model,
      messages: this.toOpenAIMessages(messages),
      tools: useTools && tools.length > 0 ? tools.map((t) => ({ type: 'function', function: t })) : undefined,
      tool_choice: useTools && tools.length > 0 ? "auto" : undefined,
      temperature: ai.temperature,
      max_tokens: ai.maxTokens,
      stream: false,
      chat_template_kwargs: disableThinking ? { enable_thinking: false } : undefined,
    });

    const doFetch = async (useTools: boolean) => {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
      return fetchWithRetry(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers,
        body: buildBody(useTools),
      });
    };

    let response: Response;
    try {
      response = await doFetch(tools.length > 0);
    } catch (error) {
      const netMsg = error instanceof Error ? error.message : String(error);
      const friendly = /aborted|timeout|timed out/i.test(netMsg)
        ? '请求超时了（模型响应太慢或网络不稳），再试一次吧'
        : netMsg;
      throw new Error(`连不上 ${label}（${baseUrl}）：${friendly}`);
    }

    let firstError = '';
    if (!response.ok) {
      firstError = describeApiError(response.status, await response.text().catch(() => ''));
      // 401/403 不需要重试，直接给清晰错误
      if (response.status === 401 || response.status === 403) {
        throw new Error(`${label}：${firstError}`);
      }
      // 很多兼容服务不支持 tools / 工具 schema，收到 400/422 时自动退回纯对话再试一次
      if (tools.length > 0 && (response.status === 400 || response.status === 422)) {
        try {
          response = await doFetch(false);
        } catch (error) {
          const netMsg = error instanceof Error ? error.message : String(error);
          const friendly = /aborted|timeout|timed out/i.test(netMsg)
            ? '请求超时了（模型响应太慢或网络不稳），再试一次吧'
            : netMsg;
          throw new Error(`连不上 ${label}（${baseUrl}）：${friendly}`);
        }
      }
    }

    if (!response.ok) {
      const detail = describeApiError(response.status, await response.text().catch(() => ''));
      throw new Error(`${label} 请求失败 (${response.status})：${detail || firstError}`);
    }

    const data: any = await response.json();
    const choice = data?.choices?.[0];
    if (!choice) {
      throw new Error(`${label} 返回了无法识别的数据：${JSON.stringify(data).slice(0, 300)}`);
    }

    const toolCalls = (choice.message?.tool_calls || []).map((tc: any, i: number) => ({
      id: tc.id || `call-${i}`,
      name: tc.function?.name || 'unknown',
      arguments: typeof tc.function?.arguments === 'string'
        ? safeJsonParse(tc.function.arguments)
        : tc.function?.arguments || {},
    }));

    return {
      message: {
        id: `msg-${Date.now()}`,
        role: 'assistant',
        content: choice.message?.content || '',
        timestamp: Date.now(),
        toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
      },
      usage: data.usage
        ? {
            promptTokens: data.usage.prompt_tokens || 0,
            completionTokens: data.usage.completion_tokens || 0,
            totalTokens: data.usage.total_tokens || 0,
          }
        : undefined,
    };
  }

  private toOpenAIMessages(messages: Message[]): any[] {
    return messages.map((m) => {
      if (m.role === 'tool') {
        return {
          role: 'tool',
          tool_call_id: m.toolCallId,
          content: m.content,
        };
      }
      if (m.role === 'assistant' && m.toolCalls && m.toolCalls.length > 0) {
        // OpenAI 协议要求 assistant 的 tool_calls 必须回传，否则多轮工具调用会丢上下文
        return {
          role: 'assistant',
          content: m.content || null,
          tool_calls: m.toolCalls.map((tc) => ({
            id: tc.id,
            type: 'function',
            function: {
              name: tc.name,
              arguments: JSON.stringify(tc.arguments || {}),
            },
          })),
        };
      }
      return { role: m.role, content: m.content };
    });
  }

  private async callAnthropic(messages: Message[], tools: ToolDefinition[]): Promise<ChatResponse> {
    const ai = this.config.ai;
    const apiKey = (ai.apiKey || '').trim();
    const baseUrl = normalizeBaseUrl(ai.baseUrl, 'anthropic');
    const model = (ai.model || '').trim() || DEFAULT_MODELS.anthropic;

    if (!apiKey) {
      throw new Error('Anthropic API Key 还没有配置，请在「设置 → AI 设置」里填写。');
    }

    // 转换消息格式
    const systemMessage = messages.find((m) => m.role === 'system');
    const otherMessages = messages.filter((m) => m.role !== 'system');

    let response: Response;
    try {
      response = await fetchWithRetry(`${baseUrl}/messages`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': apiKey,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify({
          model,
          system: systemMessage?.content,
          messages: otherMessages.map((m) => ({ role: m.role, content: m.content })),
          tools: tools.length > 0 ? tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters })) : undefined,
          temperature: ai.temperature,
          max_tokens: ai.maxTokens,
        }),
      });
    } catch (error) {
      throw new Error(`连不上 Anthropic（${baseUrl}）：${describeNetworkError(error)}`);
    }

    if (!response.ok) {
      const detail = describeApiError(response.status, await response.text().catch(() => ''));
      throw new Error(`Anthropic 请求失败 (${response.status})：${detail}`);
    }

    const data: any = await response.json();
    const content = data.content?.find((c: any) => c.type === 'text')?.text || '';
    const toolCalls = data.content
      ?.filter((c: any) => c.type === 'tool_use')
      .map((tc: any, i: number) => ({
        id: tc.id || `call-${i}`,
        name: tc.name,
        arguments: tc.input,
      })) || [];

    return {
      message: {
        id: `msg-${Date.now()}`,
        role: 'assistant',
        content,
        timestamp: Date.now(),
        toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
      },
      usage: {
        promptTokens: data.usage?.input_tokens || 0,
        completionTokens: data.usage?.output_tokens || 0,
        totalTokens: (data.usage?.input_tokens || 0) + (data.usage?.output_tokens || 0),
      },
    };
  }

  /** 测试当前配置能否正常连上模型（设置页的「测试连接」按钮） */
  async testConnection(aiConfig?: Partial<AIConfig>): Promise<{ ok: boolean; reply?: string; error?: string }> {
    const previous = this.config.ai;
    if (aiConfig) {
      this.config.ai = { ...previous, ...aiConfig } as AIConfig;
    }
    try {
      if (!this.initialized) await this.initialize();
      const response = await this.callAI(
        [
          {
            id: `test-${Date.now()}`,
            role: 'user',
            content: '请只回复四个字：连接成功',
            timestamp: Date.now(),
          },
        ],
        []
      );
      const reply = (response.message.content || '').trim();
      if (!reply) {
        return { ok: false, error: '接口返回了空内容，请检查模型名称是否正确。' };
      }
      return { ok: true, reply };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    } finally {
      this.config.ai = previous;
    }
  }

  private async executeToolCalls(toolCalls: Array<{ id: string; name: string; arguments: Record<string, unknown> }>): Promise<Array<{ toolCallId: string; name: string; result: unknown; error?: string }>> {
    const results = [];

    for (const call of toolCalls) {
      try {
        let result: unknown;

        switch (call.name) {
          case 'read_file':
            result = await this.fileOps.execute({ type: 'read', path: call.arguments.path as string });
            break;
          case 'write_file':
            result = await this.fileOps.execute({ type: 'write', path: call.arguments.path as string, content: call.arguments.content as string });
            break;
          case 'list_directory':
            result = await this.fileOps.execute({ type: 'list', path: call.arguments.path as string, recursive: call.arguments.recursive as boolean });
            break;
          case 'search_files':
            result = await this.fileOps.searchFiles(call.arguments.pattern as string, call.arguments.basePath as string);
            break;
          case 'launch_app':
            result = await this.appLauncher.launch({ appName: call.arguments.appName as string, args: call.arguments.args as string[] });
            break;
          case 'open_file':
            result = await this.appLauncher.openFile(call.arguments.path as string);
            break;
          case 'save_memory':
            result = await this.memoryService.saveMemory({
              type: call.arguments.type as UserMemory['type'],
              key: call.arguments.key as string,
              value: call.arguments.value as string,
              confidence: call.arguments.confidence as number,
            });
            break;
          case 'load_memories':
            result = await this.memoryService.loadMemories({
              type: call.arguments.type as UserMemory['type'],
              key: call.arguments.key as string,
              limit: call.arguments.limit as number,
            });
            break;
          case 'delete_memory':
            result = await this.memoryService.deleteMemory(call.arguments.id as string);
            break;
          case 'get_system_info':
            result = {
              platform: process.platform,
              arch: process.arch,
              homedir: process.env.HOME || process.env.USERPROFILE,
              tmpdir: process.env.TMPDIR || '/tmp',
              cpus: require('os').cpus().length,
              totalMem: require('os').totalmem(),
              freeMem: require('os').freemem(),
            };
            break;
          case 'quit_app':
            result = await this.appLauncher.quitApp(call.arguments.appName as string);
            break;
          case 'open_url':
            result = await this.appLauncher.openUrl(call.arguments.url as string);
            break;
          case 'search_web':
            result = await this.appLauncher.searchWeb(
              call.arguments.query as string,
              call.arguments.site as string
            );
            break;
          case 'play_music':
            if (call.arguments.appName) {
              result = await this.appLauncher.playMusicInApp(
                call.arguments.appName as string,
                call.arguments.song as string
              );
            } else {
              result = await this.appLauncher.playMusic(
                call.arguments.song as string,
                call.arguments.provider as 'apple_music' | 'spotify' | 'netease' | 'qq'
              );
            }
            break;
          case 'activate_app':
            result = await this.appLauncher.activateApp(call.arguments.appName as string);
            break;
          case 'list_apps': {
            const q = ((call.arguments.query as string) || '').toLowerCase().trim();
            let apps = this.appLauncher.listInstalledApps();
            if (q) apps = apps.filter((a) => a.toLowerCase().includes(q));
            result = { count: apps.length, apps: apps.slice(0, 100) };
            break;
          }
          case 'run_applescript': {
            const script = (call.arguments.script as string) || '';
            // AppleScript 的 keystroke 打中文必然乱码（实测「你好世界」→「啊啊啊啊啊」）。
            // 直接拦下来，让模型改用 ui_type / screen_type 的剪贴板粘贴路径。
            const badKeystroke = /keystroke\s+"([^"]*)"/i.exec(script);
            if (badKeystroke && /[^\x00-\x7F]/.test(badKeystroke[1])) {
              result = {
                success: false,
                error:
                  'AppleScript 的 keystroke 不能输入中文（会变成乱码）。' +
                  '请改用 ui_type 或 screen_type 输入文字。',
              };
              break;
            }
            result = await this.appLauncher.runAppleScript(script);
            break;
          }
          case 'check_accessibility': {
            const status = await this.appLauncher.checkAccessibility(false);
            result = status.trusted
              ? { trusted: true, message: '已拿到辅助功能权限，可以直接操作界面' }
              : {
                  trusted: false,
                  message: '还没有辅助功能权限：请在 系统设置 → 隐私与安全性 → 辅助功能 里授权「Claude Desktop Pet」，如果列表里还有 Electron 也一起打开',
                };
            break;
          }
          case 'read_clipboard':
            result = await this.appLauncher.readClipboard();
            break;
          case 'list_windows':
            result = await this.appLauncher.listWindows();
            break;
          case 'screen_find_text':
            result = await this.appLauncher.screenFindText((call.arguments.query as string) || '');
            break;
          case 'screen_click_text':
            result = await this.appLauncher.screenClickText(
              call.arguments.query as string,
              Boolean(call.arguments.double)
            );
            break;
          case 'screen_type':
            result = await this.appLauncher.screenType(call.arguments.text as string);
            break;
          case 'screen_key':
            result = await this.appLauncher.screenPressKey(
              call.arguments.key as string,
              (call.arguments.modifiers as string[]) || []
            );
            break;
          case 'wechat_send_message':
            result = await this.appLauncher.sendWeChatMessage(
              call.arguments.contact as string,
              call.arguments.message as string
            );
            break;
          case 'ui_type':
            result = await this.appLauncher.typeText(call.arguments.text as string);
            break;
          case 'ui_key':
            result = await this.appLauncher.pressKey(
              call.arguments.key as string,
              call.arguments.modifiers as string[]
            );
            break;
          case 'ui_click':
            result = await this.appLauncher.clickAt(
              call.arguments.x as number,
              call.arguments.y as number
            );
            break;
          case 'get_ui_elements': {
            const tree = await automationService.getAccessibilityTree(call.arguments.appName as string);
            const flat: Array<{ role: string; title?: string; description?: string; value?: string; position?: { x: number; y: number }; size?: { width: number; height: number } }> = [];
            const limit = (call.arguments.maxElements as number) || 120;
            const walk = (node: any) => {
              if (flat.length >= limit) return;
              if (node.role && node.role !== 'root') {
                flat.push({
                  role: node.role,
                  title: node.title,
                  description: node.description,
                  value: node.value,
                  position: node.position,
                  size: node.size,
                });
              }
              for (const child of node.children || []) walk(child);
            };
            walk(tree);
            result = { count: flat.length, elements: flat };
            break;
          }
          case 'click_at':
            result = await this.appLauncher.clickAt(call.arguments.x as number, call.arguments.y as number);
            break;
          case 'type_text':
            result = await this.appLauncher.typeText(call.arguments.text as string);
            break;
          case 'press_key':
            result = await this.appLauncher.pressKey(call.arguments.key as string, call.arguments.modifiers as string[]);
            break;
          case 'scroll':
            result = await this.appLauncher.scroll(call.arguments.direction as 'up' | 'down' | 'left' | 'right', call.arguments.amount as number);
            break;
          case 'get_mouse_position':
            result = await this.appLauncher.getMousePosition();
            break;
          case 'capture_screen':
            result = await this.appLauncher.captureScreen(
              call.arguments.x as number,
              call.arguments.y as number,
              call.arguments.width as number,
              call.arguments.height as number
            );
            break;
          case 'ocr_screen':
            result = await this.appLauncher.ocrScreen(
              call.arguments.x as number,
              call.arguments.y as number,
              call.arguments.width as number,
              call.arguments.height as number
            );
            break;
          case 'find_text_on_screen':
            result = await this.appLauncher.findTextOnScreen(call.arguments.text as string);
            break;
          case 'set_animation':
            result = await this.appLauncher.setAnimation(call.arguments.animation as string, call.arguments.duration as number);
            break;
          case 'set_mood':
            result = await this.appLauncher.setMood(call.arguments.mood as string);
            break;
          // ===== 桌面自动化工具 =====
          case 'automate_click':
            result = await automationService.clickElement(
              call.arguments.appName as string,
              call.arguments.target as any,
              { double: false, right: false }
            );
            break;
          case 'automate_double_click':
            result = await automationService.clickElement(
              call.arguments.appName as string,
              call.arguments.target as any,
              { double: true, right: false }
            );
            break;
          case 'automate_right_click':
            result = await automationService.clickElement(
              call.arguments.appName as string,
              call.arguments.target as any,
              { double: false, right: true }
            );
            break;
          case 'automate_type':
            result = await automationService.typeText(
              call.arguments.appName as string,
              call.arguments.text as string
            );
            break;
          case 'automate_key':
            result = await automationService.keyCombo(
              call.arguments.appName as string,
              call.arguments.key as string,
              call.arguments.modifiers as string[]
            );
            break;
          case 'automate_scroll':
            result = await automationService.scroll(
              call.arguments.appName as string,
              call.arguments.deltaX as number,
              call.arguments.deltaY as number
            );
            break;
          case 'automate_wait_for':
            result = await automationService.waitForElement(
              call.arguments.appName as string,
              call.arguments.target as any,
              call.arguments.timeout as number
            );
            break;
          case 'automate_activate_app':
            result = await automationService.activateApp(call.arguments.appName as string);
            break;
          case 'automate_get_windows':
            result = await automationService.getWindows(call.arguments.appName as string);
            break;
          case 'automate_run_script': {
            const scriptName = call.arguments.scriptName as string;
            const params = call.arguments.params as Record<string, string>;
            let script;
            if (scriptName === 'play_music') {
              script = automationService.getMusicPlayScript(params.songName || '');
            } else if (scriptName === 'douyin_search') {
              script = automationService.getDouyinSearchScript(params.streamerName || '');
            } else {
              throw new Error(`未知脚本: ${scriptName}`);
            }
            result = await automationService.runScript(script, call.arguments.appName as string);
            break;
          }
          case 'automate_custom_script': {
            const script = {
              name: `custom_${Date.now()}`,
              description: '自定义自动化脚本',
              actions: call.arguments.actions as any[],
            };
            result = await automationService.runScript(script, call.arguments.appName as string);
            break;
          }
          default:
            throw new Error(`Unknown tool: ${call.name}`);
        }

        results.push({ toolCallId: call.id, name: call.name, result });
      } catch (error) {
        results.push({
          toolCallId: call.id,
          name: call.name,
          result: null,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    return results;
  }

  private async saveConversation(messages: Message[]): Promise<void> {
    await this.memoryService.saveConversation(this.currentSessionId, messages);
    // 更新内存中的历史
    this.conversationHistory.push(...messages);
    if (this.conversationHistory.length > 50) {
      this.conversationHistory = this.conversationHistory.slice(-50);
    }
  }

  async updateConfig(config: Partial<PetConfig>): Promise<void> {
    this.config = await this.memoryService.updateConfig(config);
  }

  async getConfig(): Promise<PetConfig> {
    return this.config;
  }
}