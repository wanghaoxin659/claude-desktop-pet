import React, { useState, useEffect, useCallback } from 'react';
import { usePetAPI } from '../hooks/usePetAPI';
import type { PetConfig, AppearanceConfig, AIConfig } from '@shared/types';

interface SettingsPanelProps {
  config: PetConfig | null;
  onUpdate: (updates: Partial<PetConfig>) => Promise<PetConfig | void> | void;
  onClose: () => void;
}

interface ProviderPreset {
  value: AIConfig['provider'];
  label: string;
  baseUrl: string;
  model: string;
  keyPlaceholder?: string;
  /** 官方申请 / 管理 API Key 的页面 */
  keyUrl?: string;
  keyLinkText?: string;
  keyBefore?: string;
  keyAfter?: string;
  note?: string;
}

const PROVIDER_PRESETS: ProviderPreset[] = [
  {
    value: 'nvidia', label: 'NVIDIA NIM', baseUrl: 'https://integrate.api.nvidia.com/v1', model: 'nvidia/nemotron-3.5-super-vl-120b-a12b',
    keyPlaceholder: 'nvapi-...', keyUrl: 'https://build.nvidia.com/', keyLinkText: '去 build.nvidia.com 注册领取',
    keyBefore: 'NVIDIA 官方提供免费 API Key：', keyAfter: '（有免费额度，登录后在页面里点 Get API Key 即可）。',
  },
  {
    value: 'deepseek', label: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat',
    keyPlaceholder: 'sk-...', keyUrl: 'https://platform.deepseek.com/api_keys', keyLinkText: '去 DeepSeek 开放平台申请',
    keyBefore: '在 DeepSeek 开放平台创建 API Key：', keyAfter: '。',
  },
  {
    value: 'qwen', label: '通义千问（阿里云百炼）', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-plus',
    keyPlaceholder: 'sk-...', keyUrl: 'https://bailian.console.aliyun.com/', keyLinkText: '去阿里云百炼控制台获取',
    keyBefore: '在阿里云百炼控制台创建 API Key：', keyAfter: '。',
  },
  {
    value: 'moonshot', label: 'Kimi（月之暗面）', baseUrl: 'https://api.moonshot.cn/v1', model: 'moonshot-v1-8k',
    keyPlaceholder: 'sk-...', keyUrl: 'https://platform.moonshot.cn/console/api-keys', keyLinkText: '去 Moonshot 开放平台申请',
    keyBefore: '在 Moonshot 开放平台创建 API Key：', keyAfter: '。',
  },
  {
    value: 'zhipu', label: '智谱 GLM', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-4-flash',
    keyUrl: 'https://open.bigmodel.cn/usercenter/apikeys', keyLinkText: '去智谱开放平台获取',
    keyBefore: '在智谱开放平台创建 API Key：', keyAfter: '。',
  },
  {
    value: 'doubao', label: '豆包（火山方舟）', baseUrl: 'https://ark.cn-beijing.volces.com/api/v3', model: 'doubao-seed-1-6-250615',
    keyUrl: 'https://console.volcengine.com/ark', keyLinkText: '去火山方舟控制台获取',
    keyBefore: '在火山方舟控制台创建 API Key：', keyAfter: '。',
    note: '需要先在火山方舟控制台开通模型，把模型 ID（如 doubao-seed-1-6-...）或推理接入点 ID（ep-...）填到「模型名称」。',
  },
  {
    value: 'siliconflow', label: '硅基流动 SiliconFlow', baseUrl: 'https://api.siliconflow.cn/v1', model: 'deepseek-ai/DeepSeek-V3',
    keyPlaceholder: 'sk-...', keyUrl: 'https://cloud.siliconflow.cn/account/ak', keyLinkText: '去硅基流动获取',
    keyBefore: '在硅基流动控制台创建 API 密钥：', keyAfter: '。',
  },
  {
    value: 'openai', label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini',
    keyPlaceholder: 'sk-...', keyUrl: 'https://platform.openai.com/api-keys', keyLinkText: '去 OpenAI 平台申请',
    keyBefore: '在 OpenAI 平台创建 API Key：', keyAfter: '。',
  },
  {
    value: 'anthropic', label: 'Anthropic Claude', baseUrl: 'https://api.anthropic.com/v1', model: 'claude-3-5-sonnet-latest',
    keyPlaceholder: 'sk-ant-...', keyUrl: 'https://console.anthropic.com/settings/keys', keyLinkText: '去 Anthropic 控制台申请',
    keyBefore: '在 Anthropic 控制台创建 API Key：', keyAfter: '。',
  },
  {
    value: 'gemini', label: 'Google Gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', model: 'gemini-2.5-flash',
    keyPlaceholder: 'AIza...', keyUrl: 'https://aistudio.google.com/apikey', keyLinkText: '去 Google AI Studio 领取',
    keyBefore: '在 Google AI Studio 创建 API Key：', keyAfter: '。',
  },
  {
    value: 'openrouter', label: 'OpenRouter（聚合多品牌）', baseUrl: 'https://openrouter.ai/api/v1', model: 'openai/gpt-4o-mini',
    keyPlaceholder: 'sk-or-...', keyUrl: 'https://openrouter.ai/keys', keyLinkText: '去 OpenRouter 创建 Key',
    keyBefore: '在 OpenRouter 创建 API Key：', keyAfter: '（可调用多个品牌的模型，模型名如 deepseek/deepseek-chat）。',
  },
  { value: 'custom', label: '自定义（OpenAI 兼容）', baseUrl: '', model: '' },
  { value: 'local', label: '本地 Ollama', baseUrl: 'http://localhost:11434', model: 'llama3.2:3b' },
];

export function SettingsPanel({ config, onUpdate, onClose }: SettingsPanelProps) {
  const { petAPI } = usePetAPI();
  const [activeTab, setActiveTab] = useState<'general' | 'personality' | 'appearance' | 'behavior' | 'ai' | 'memory'>('general');
  const [localConfig, setLocalConfig] = useState<PetConfig | null>(config);
  const [isSaving, setIsSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [memories, setMemories] = useState<Array<{ id: string; type: string; key: string; value: string }>>([]);

  useEffect(() => {
    if (config) setLocalConfig(config);
  }, [config]);

  const loadMemories = useCallback(async () => {
    try {
      const mems = await petAPI.loadMemories({ limit: 50 });
      setMemories(mems.map((m) => ({ id: m.id, type: m.type, key: m.key, value: m.value })));
    } catch (e) {
      console.error('Failed to load memories:', e);
    }
  }, [petAPI]);

  useEffect(() => {
    loadMemories();
  }, [loadMemories]);

  const handleSave = async () => {
    if (!localConfig || isSaving) return;
    setIsSaving(true);
    setSaveError(null);
    try {
      await onUpdate(localConfig);
      setSaved(true);
      // 让「已保存」短暂显示一下再关闭窗口
      window.setTimeout(() => onClose(), 700);
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : String(error));
    } finally {
      setIsSaving(false);
    }
  };

  const updateSection = useCallback(<K extends keyof PetConfig>(section: K, updates: Partial<PetConfig[K]>) => {
    setLocalConfig((prev) => {
      if (!prev) return prev;
      // 顶层字符串字段（如 name）直接赋值
      if (section === 'name' || typeof prev[section] !== 'object' || prev[section] === null) {
        return { ...prev, [section]: updates } as PetConfig;
      }
      return {
        ...prev,
        [section]: { ...(prev[section] as object), ...(updates as object) },
      } as PetConfig;
    });
  }, []);

  const tabs = [
    { id: 'general', label: '通用', icon: <GeneralIcon /> },
    { id: 'personality', label: '人格', icon: <PersonalityIcon /> },
    { id: 'appearance', label: '外观', icon: <AppearanceIcon /> },
    { id: 'behavior', label: '行为', icon: <BehaviorIcon /> },
    { id: 'ai', label: 'AI 设置', icon: <AIIcon /> },
    { id: 'memory', label: '记忆', icon: <MemoryIcon /> },
  ];

  return (
    <div
      className="settings-panel"
      role="dialog"
      aria-label="设置"
      onMouseDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); }}
    >
      <header className="settings-header">
        <h1>设置</h1>
        <button className="close-btn" onClick={onClose} aria-label="关闭">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <line x1="18" y1="6" x2="6" y2="18" />
            <line x1="6" y1="6" x2="18" y2="18" />
          </svg>
        </button>
      </header>

      <nav className="settings-tabs" role="tablist">
        {tabs.map((tab) => (
          <button
            key={tab.id}
            role="tab"
            aria-selected={activeTab === tab.id}
            className={`tab-btn ${activeTab === tab.id ? 'active' : ''}`}
            onClick={() => setActiveTab(tab.id as typeof activeTab)}
          >
            {tab.icon}
            <span>{tab.label}</span>
          </button>
        ))}
      </nav>

      <div className="settings-content">
        {activeTab === 'general' && <GeneralSettings config={localConfig} onChange={updateSection} />}
        {activeTab === 'personality' && <PersonalitySettings config={localConfig} onChange={updateSection} />}
        {activeTab === 'appearance' && <AppearanceSettings config={localConfig} onChange={updateSection} />}
        {activeTab === 'behavior' && <BehaviorSettings config={localConfig} onChange={updateSection} />}
        {activeTab === 'ai' && <AISettings config={localConfig} onChange={updateSection} />}
        {activeTab === 'memory' && <MemorySettings memories={memories} onRefresh={loadMemories} />}
      </div>

      {saveError && <div className="settings-error">保存失败：{saveError}</div>}

      <footer className="settings-footer">
        <button type="button" className="btn-secondary" onClick={onClose}>取消</button>
        <button type="button" className="btn-primary" onClick={handleSave} disabled={isSaving || saved}>
          {saved ? '已保存 ✓' : isSaving ? '保存中…' : '保存设置'}
        </button>
      </footer>
    </div>
  );
}

// ===== 图标 =====
const GeneralIcon = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
    <circle cx="12" cy="12" r="3" />
    <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z" />
  </svg>
);

const PersonalityIcon = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
    <circle cx="12" cy="12" r="10" />
    <path d="M8 14s1.5 2 4 2 4-2 4-2" />
    <line x1="9" y1="9" x2="9.01" y2="9" />
    <line x1="15" y1="9" x2="15.01" y2="9" />
  </svg>
);

const AppearanceIcon = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
    <circle cx="12" cy="12" r="5" />
    <line x1="12" y1="1" x2="12" y2="2" />
    <line x1="12" y1="22" x2="12" y2="23" />
    <line x1="4.22" y1="4.22" x2="5.64" y2="5.64" />
    <line x1="18.36" y1="18.36" x2="19.78" y2="19.78" />
    <line x1="1" y1="12" x2="2" y2="12" />
    <line x1="22" y1="12" x2="23" y2="12" />
    <line x1="4.22" y1="19.78" x2="5.64" y2="18.36" />
    <line x1="18.36" y1="5.64" x2="19.78" y2="4.22" />
  </svg>
);

const BehaviorIcon = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
    <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9" />
    <path d="M13.73 21a2 2 0 0 1-3.46 0" />
  </svg>
);

const AIIcon = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
    <rect x="2" y="3" width="20" height="14" rx="2" />
    <path d="M8 21h8" />
    <path d="M12 17v4" />
  </svg>
);

const MemoryIcon = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
    <path d="M6 2L3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4z" />
    <line x1="15" y1="2" x2="15" y2="9" />
    <line x1="9" y1="2" x2="9" y2="9" />
  </svg>
);

type SectionChanger = <K extends keyof PetConfig>(section: K, updates: Partial<PetConfig[K]>) => void;

// ===== 通用 =====
function GeneralSettings({ config, onChange }: { config: PetConfig | null; onChange: SectionChanger }) {
  if (!config) return null;

  return (
    <div className="settings-section">
      <h2>通用设置</h2>

      <div className="setting-group">
        <label>
          <span>桌宠名称</span>
          <input type="text" value={config.name} onChange={(e) => onChange('name', e.target.value as any)} />
        </label>
      </div>

      <div className="setting-group">
        <label className="toggle">
          <input type="checkbox" checked={config.behavior.autoSleep} onChange={(e) => onChange('behavior', { autoSleep: e.target.checked })} />
          <span>启用自动睡眠</span>
        </label>
      </div>

      <div className="setting-group">
        <label className="toggle">
          <input type="checkbox" checked={config.ai.useTools} onChange={(e) => onChange('ai', { useTools: e.target.checked })} />
          <span>启用工具调用（文件操作、应用启动等）</span>
        </label>
      </div>

      <div className="setting-group">
        <label className="toggle">
          <input type="checkbox" checked={config.appearance.animations} onChange={(e) => onChange('appearance', { animations: e.target.checked })} />
          <span>启用动画效果</span>
        </label>
      </div>

      <div className="setting-group">
        <label className="toggle">
          <input type="checkbox" checked={config.appearance.particles} onChange={(e) => onChange('appearance', { particles: e.target.checked })} />
          <span>显示粒子效果</span>
        </label>
      </div>
    </div>
  );
}

// ===== 人格 =====
function PersonalitySettings({ config, onChange }: { config: PetConfig | null; onChange: SectionChanger }) {
  if (!config) return null;
  const { personality } = config;

  return (
    <div className="settings-section">
      <h2>人格设置</h2>
      <p className="section-desc">定义 Claude 的性格特征、说话风格和行为怪癖</p>

      <div className="setting-group">
        <label>
          <span>名字</span>
          <input type="text" value={personality.name} onChange={(e) => onChange('personality', { name: e.target.value })} />
        </label>
      </div>

      <div className="setting-group">
        <label>
          <span>性格特征（用逗号分隔）</span>
          <textarea
            value={personality.traits.join(', ')}
            onChange={(e) => onChange('personality', { traits: splitList(e.target.value) })}
            rows={2}
          />
        </label>
      </div>

      <div className="setting-group">
        <label>
          <span>说话风格</span>
          <textarea value={personality.speakingStyle} onChange={(e) => onChange('personality', { speakingStyle: e.target.value })} rows={2} />
        </label>
      </div>

      <div className="setting-group">
        <label>
          <span>兴趣爱好（用逗号分隔）</span>
          <textarea
            value={personality.interests.join(', ')}
            onChange={(e) => onChange('personality', { interests: splitList(e.target.value) })}
            rows={2}
          />
        </label>
      </div>

      <div className="setting-group">
        <label>
          <span>行为怪癖（用逗号分隔）</span>
          <textarea
            value={personality.quirks.join(', ')}
            onChange={(e) => onChange('personality', { quirks: splitList(e.target.value) })}
            rows={2}
          />
        </label>
      </div>
    </div>
  );
}

// ===== 外观 =====
function AppearanceSettings({ config, onChange }: { config: PetConfig | null; onChange: SectionChanger }) {
  if (!config) return null;

  return (
    <div className="settings-section">
      <h2>外观设置</h2>

      <div className="setting-group">
        <label>
          <span>主题</span>
          <select value={config.appearance.theme} onChange={(e) => onChange('appearance', { theme: e.target.value as AppearanceConfig['theme'] })}>
            <option value="auto">跟随系统</option>
            <option value="dark">深色</option>
            <option value="light">浅色</option>
          </select>
        </label>
      </div>

      <div className="setting-group">
        <label>
          <span>大小</span>
          <select value={config.appearance.size} onChange={(e) => onChange('appearance', { size: e.target.value as AppearanceConfig['size'] })}>
            <option value="small">小 (150px)</option>
            <option value="medium">中 (200px)</option>
            <option value="large">大 (280px)</option>
          </select>
        </label>
      </div>

      <div className="setting-group">
        <label className="toggle">
          <input type="checkbox" checked={config.appearance.animations} onChange={(e) => onChange('appearance', { animations: e.target.checked })} />
          <span>动画效果</span>
        </label>
      </div>

      <div className="setting-group">
        <label className="toggle">
          <input type="checkbox" checked={config.appearance.particles} onChange={(e) => onChange('appearance', { particles: e.target.checked })} />
          <span>粒子效果</span>
        </label>
      </div>
    </div>
  );
}

// ===== 行为 =====
function BehaviorSettings({ config, onChange }: { config: PetConfig | null; onChange: SectionChanger }) {
  if (!config) return null;

  return (
    <div className="settings-section">
      <h2>行为设置</h2>

      <div className="setting-group">
        <label className="toggle">
          <input type="checkbox" checked={config.behavior.autoSleep} onChange={(e) => onChange('behavior', { autoSleep: e.target.checked })} />
          <span>自动睡眠</span>
        </label>
      </div>

      <div className="setting-group">
        <label>
          <span>睡眠等待时间（分钟）</span>
          <input
            type="number" min={1} max={60}
            value={config.behavior.sleepAfterMinutes}
            onChange={(e) => onChange('behavior', { sleepAfterMinutes: clampInt(e.target.value, 1, 60, 5) })}
          />
        </label>
      </div>

      <div className="setting-group">
        <label className="toggle">
          <input type="checkbox" checked={config.behavior.followMouse} onChange={(e) => onChange('behavior', { followMouse: e.target.checked })} />
          <span>跟随鼠标</span>
        </label>
      </div>

      <div className="setting-group">
        <label className="toggle">
          <input type="checkbox" checked={config.behavior.bounceOnEdge} onChange={(e) => onChange('behavior', { bounceOnEdge: e.target.checked })} />
          <span>边缘弹跳</span>
        </label>
      </div>

      <div className="setting-group">
        <label className="toggle">
          <input type="checkbox" checked={config.behavior.randomActions} onChange={(e) => onChange('behavior', { randomActions: e.target.checked })} />
          <span>随机主动行为</span>
        </label>
      </div>

      <div className="setting-group">
        <label>
          <span>随机行为间隔（分钟）</span>
          <input
            type="number" min={1} max={60}
            value={config.behavior.actionIntervalMinutes}
            onChange={(e) => onChange('behavior', { actionIntervalMinutes: clampInt(e.target.value, 1, 60, 10) })}
          />
        </label>
      </div>
    </div>
  );
}

// ===== AI 设置 =====
function AISettings({ config, onChange }: { config: PetConfig | null; onChange: SectionChanger }) {
  const { petAPI } = usePetAPI();
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; reply?: string; error?: string } | null>(null);

  if (!config) return null;
  const ai = config.ai;

  const preset = PROVIDER_PRESETS.find((p) => p.value === ai.provider);

  const handleProviderChange = (provider: AIConfig['provider']) => {
    const nextPreset = PROVIDER_PRESETS.find((p) => p.value === provider);
    // 每个提供商单独记住 Key，切换品牌时不用重新粘贴
    const savedKeys = { ...(ai.providerKeys || {}) };
    if (ai.provider !== 'local' && ai.apiKey) savedKeys[ai.provider] = ai.apiKey;
    const nextKey = provider === 'local' ? '' : (savedKeys[provider] || '');
    if (nextKey) savedKeys[provider] = nextKey;
    onChange('ai', {
      provider,
      baseUrl: nextPreset?.baseUrl || '',
      model: provider === 'custom' ? ai.model : (nextPreset?.model || ''),
      apiKey: nextKey,
      providerKeys: savedKeys,
    });
    setTestResult(null);
  };

  const handleTest = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      const result = await petAPI.testAIConnection(ai);
      setTestResult(result);
    } catch (error) {
      setTestResult({ ok: false, error: error instanceof Error ? error.message : String(error) });
    } finally {
      setTesting(false);
    }
  };

  return (
    <div className="settings-section">
      <h2>AI 设置</h2>
      <p className="section-desc">配置模型提供商和参数，改完可以点「测试连接」确认能用</p>

      <div className="setting-group">
        <label>
          <span>提供商</span>
          <select value={ai.provider} onChange={(e) => handleProviderChange(e.target.value as AIConfig['provider'])}>
            {PROVIDER_PRESETS.map((p) => (
              <option key={p.value} value={p.value}>{p.label}</option>
            ))}
          </select>
        </label>
        {preset?.note && <p className="field-hint">{preset.note}</p>}
      </div>

      <div className="setting-group">
        <label>
          <span>模型名称</span>
          <input
            type="text"
            value={ai.model}
            onChange={(e) => onChange('ai', { model: e.target.value })}
            placeholder={preset?.model ? `如: ${preset.model}` : '如: deepseek-chat / gpt-4o-mini'}
          />
        </label>
      </div>

      {ai.provider !== 'local' && (
        <div className="setting-group">
          <label>
            <span>API Key</span>
            <input
              type="password"
              value={ai.apiKey || ''}
              onChange={(e) => onChange('ai', { apiKey: e.target.value })}
              placeholder={preset?.keyPlaceholder || '输入 API Key'}
            />
          </label>
          {preset?.keyUrl && (
            <p className="field-hint">
              {preset.keyBefore || '在官网创建 API Key：'}
              <button
                type="button"
                className="link-btn"
                onClick={() => petAPI.openExternal(preset.keyUrl!)}
              >
                {preset.keyLinkText || '打开官网申请'}
              </button>
              {preset.keyAfter || '。'}
            </p>
          )}
        </div>
      )}

      <div className="setting-group">
        <label>
          <span>Base URL</span>
          <input
            type="text"
            value={ai.baseUrl || ''}
            onChange={(e) => onChange('ai', { baseUrl: e.target.value })}
            placeholder={
              ai.provider === 'local'
                ? 'http://localhost:11434'
                : ai.provider === 'custom'
                  ? '如: https://api.deepseek.com/v1'
                  : PROVIDER_PRESETS.find((p) => p.value === ai.provider)?.baseUrl || ''
            }
          />
        </label>
        {ai.provider === 'custom' && (
          <p className="field-hint">任何 OpenAI 兼容接口都可以，填到 /v1 为止即可，不用写 /chat/completions。</p>
        )}
      </div>

      <div className="setting-group">
        <button type="button" className="btn-secondary btn-test" onClick={handleTest} disabled={testing}>
          {testing ? '测试中…' : '测试连接'}
        </button>
        {testResult && (
          <div className={`test-result ${testResult.ok ? 'ok' : 'fail'}`}>
            {testResult.ok ? `✓ 连接成功：${testResult.reply || '模型已响应'}` : `✕ ${testResult.error}`}
          </div>
        )}
      </div>

      <div className="setting-group">
        <label>
          <span>Temperature: {ai.temperature.toFixed(1)}</span>
          <input
            type="range" min={0} max={2} step={0.1}
            value={ai.temperature}
            onChange={(e) => onChange('ai', { temperature: parseFloat(e.target.value) })}
          />
        </label>
      </div>

      <div className="setting-group">
        <label>
          <span>Max Tokens: {ai.maxTokens}</span>
          <input
            type="range" min={512} max={8192} step={512}
            value={ai.maxTokens}
            onChange={(e) => onChange('ai', { maxTokens: parseInt(e.target.value, 10) })}
          />
        </label>
      </div>

      <div className="setting-group">
        <label className="toggle">
          <input type="checkbox" checked={ai.useTools} onChange={(e) => onChange('ai', { useTools: e.target.checked })} />
          <span>启用工具调用</span>
        </label>
      </div>

    </div>
  );
}

// ===== 记忆 =====
function MemorySettings({ memories, onRefresh }: { memories: Array<{ id: string; type: string; key: string; value: string }>; onRefresh: () => void }) {
  const [filterType, setFilterType] = useState<string>('all');
  const [search, setSearch] = useState('');

  const filtered = memories.filter((m) => {
    if (filterType !== 'all' && m.type !== filterType) return false;
    if (search && !m.key.toLowerCase().includes(search.toLowerCase()) && !m.value.toLowerCase().includes(search.toLowerCase())) return false;
    return true;
  });

  const types = ['all', 'preference', 'habit', 'fact', 'file', 'app'];

  return (
    <div className="settings-section">
      <div className="section-header">
        <h2>记忆管理</h2>
        <button type="button" className="btn-secondary" onClick={onRefresh}>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <polyline points="23 4 23 10 17 10" />
            <path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10" />
          </svg>
          刷新
        </button>
      </div>

      <div className="memory-filters">
        {types.map((t) => (
          <button key={t} type="button" className={`filter-btn ${filterType === t ? 'active' : ''}`} onClick={() => setFilterType(t)}>
            {t === 'all' ? '全部' : t}
          </button>
        ))}
      </div>

      <div className="memory-search">
        <input type="text" placeholder="搜索记忆..." value={search} onChange={(e) => setSearch(e.target.value)} />
      </div>

      {filtered.length === 0 ? (
        <div className="empty-state">暂无记忆</div>
      ) : (
        <div className="memory-list">
          {filtered.map((m) => (
            <div key={m.id} className="memory-item">
              <span className="memory-type">{m.type}</span>
              <div className="memory-content">
                <span className="memory-key">{m.key}</span>
                <span className="memory-value">{m.value}</span>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ===== 小工具 =====
function splitList(value: string): string[] {
  return value.split(/[,，]/).map((s) => s.trim()).filter(Boolean);
}

function clampInt(value: string, min: number, max: number, fallback: number): number {
  const n = parseInt(value, 10);
  if (Number.isNaN(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}
