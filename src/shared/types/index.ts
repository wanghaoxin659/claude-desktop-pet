// 共享类型定义

export interface PetPosition {
  x: number;
  y: number;
}

export interface PetSize {
  width: number;
  height: number;
}

export type PetMood = 'happy' | 'curious' | 'thinking' | 'sleepy' | 'excited' | 'concerned' | 'neutral' | 'proud';

export type PetAnimationState =
  | 'idle'
  | 'walk'
  | 'sleep'
  | 'think'
  | 'talk'
  | 'celebrate'
  | 'concerned'
  | 'curious'
  | 'drag'
  | 'wave'
  | 'sit'
  | 'shy'
  | 'bow'
  // 新增 16 个动作（完整 27 个）
  | 'dance'
  | 'wake'
  | 'yawn'
  | 'look'
  | 'rubeyes'
  | 'proud'
  | 'sway'
  | 'run'
  | 'wind'
  | 'breath'
  | 'busy'
  | 'tidy'
  | 'laugh'
  | 'angry'
  | 'happy';

export interface PetState {
  position: PetPosition;
  size: PetSize;
  mood: PetMood;
  animation: PetAnimationState;
  isDragging: boolean;
  isAlwaysOnTop: boolean;
  opacity: number;
  scale: number;
}

export interface Message {
  id: string;
  role: 'user' | 'assistant' | 'system' | 'tool';
  content: string;
  timestamp: number;
  toolCalls?: ToolCall[];
  toolResults?: ToolResult[];
  toolCallId?: string;
}

export interface ToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

export interface ToolResult {
  toolCallId: string;
  name: string;
  result: unknown;
  error?: string;
}

export interface UserMemory {
  id: string;
  type: 'preference' | 'habit' | 'fact' | 'file' | 'app';
  key: string;
  value: string;
  confidence: number;
  createdAt: number;
  updatedAt: number;
  accessCount: number;
  lastAccessedAt: number;
  context?: Record<string, unknown>;
}

export interface FileOperation {
  type: 'read' | 'write' | 'list' | 'delete' | 'create' | 'move' | 'copy';
  path: string;
  content?: string;
  destination?: string;
  recursive?: boolean;
}

export interface AppLaunchRequest {
  appName: string;
  args?: string[];
  background?: boolean;
}

export interface SystemInfo {
  platform: 'win32' | 'darwin' | 'linux';
  arch: string;
  homedir: string;
  tmpdir: string;
  cpus: number;
  totalMem: number;
  freeMem: number;
}

export interface PetConfig {
  name: string;
  personality: PersonalityConfig;
  appearance: AppearanceConfig;
  behavior: BehaviorConfig;
  ai: AIConfig;
  /** 是否已经处理过首次使用引导（只提示一次，之后不再弹） */
  firstRunShown?: boolean;
}

export interface PersonalityConfig {
  name: string;
  traits: string[];
  speakingStyle: string;
  interests: string[];
  quirks: string[];
  systemPrompt: string;
}

export interface AppearanceConfig {
  theme: 'light' | 'dark' | 'auto';
  size: 'small' | 'medium' | 'large';
  animations: boolean;
  particles: boolean;
}

export interface BehaviorConfig {
  autoSleep: boolean;
  sleepAfterMinutes: number;
  followMouse: boolean;
  bounceOnEdge: boolean;
  randomActions: boolean;
  actionIntervalMinutes: number;
}

export type AIProvider =
  | 'local'
  | 'openai'
  | 'anthropic'
  | 'nvidia'
  | 'deepseek'
  | 'qwen'
  | 'zhipu'
  | 'moonshot'
  | 'doubao'
  | 'siliconflow'
  | 'gemini'
  | 'openrouter'
  | 'custom';

export interface AIConfig {
  provider: AIProvider;
  model: string;
  apiKey?: string;
  /** 按提供商分别保存的 API Key，切换提供商时自动带回 */
  providerKeys?: Record<string, string>;
  baseUrl?: string;
  temperature: number;
  maxTokens: number;
  useTools: boolean;
}

export interface ChatRequest {
  messages: Message[];
  tools?: ToolDefinition[];
  stream?: boolean;
}

export interface ToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface ChatResponse {
  message: Message;
  usage?: {
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
  };
}

export interface IPCChannels {
  // Main -> Renderer
  'pet:state-update': PetState;
  'pet:message': Message;
  'pet:memory-update': UserMemory[];
  'pet:notification': NotificationData;
  'pet:file-operation-result': FileOperationResult;
  'pet:app-launch-result': AppLaunchResult;
  'pet:system-info': SystemInfo;

  // Renderer -> Main
  'pet:move': PetPosition;
  'pet:resize': PetSize;
  'pet:set-mood': PetMood;
  'pet:set-animation': PetAnimationState;
  'pet:send-message': { message: string; attachments?: string[] };
  'pet:request-file-op': FileOperation;
  'pet:request-app-launch': AppLaunchRequest;
  'pet:save-memory': Omit<UserMemory, 'id' | 'createdAt' | 'updatedAt' | 'accessCount' | 'lastAccessedAt'>;
  'pet:load-memories': { type?: UserMemory['type']; limit?: number };
  'pet:delete-memory': string;
  'pet:get-config': void;
  'pet:update-config': Partial<PetConfig>;
  'pet:toggle-always-on-top': void;
  'pet:minimize': void;
  'pet:close': void;
}

export interface NotificationData {
  id: string;
  title: string;
  body: string;
  type: 'info' | 'success' | 'warning' | 'error';
  actions?: NotificationAction[];
  timeout?: number;
}

export interface NotificationAction {
  label: string;
  action: string;
}

export interface FileOperationResult {
  success: boolean;
  data?: unknown;
  error?: string;
  operation: FileOperation;
}

export interface AppLaunchResult {
  success: boolean;
  pid?: number;
  error?: string;
  request: AppLaunchRequest;
}

export type PetEventType =
  | 'mouse-enter'
  | 'mouse-leave'
  | 'click'
  | 'double-click'
  | 'drag-start'
  | 'drag-end'
  | 'idle'
  | 'wake'
  | 'sleep'
  | 'message-received'
  | 'task-complete'
  | 'error';

export interface PetEvent {
  type: PetEventType;
  timestamp: number;
  data?: Record<string, unknown>;
}