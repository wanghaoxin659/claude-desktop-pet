import React from 'react';
import { createRoot } from 'react-dom/client';
import { SettingsPanel } from './components/SettingsPanel';
import { usePetAPI } from './hooks/usePetAPI';
import type { PetConfig } from '@shared/types';
import './styles/global.css';
import './styles/components.css';

const LOAD_TIMEOUT_MS = 8000;

function SettingsApp() {
  const { petAPI } = usePetAPI();
  const [config, setConfig] = React.useState<PetConfig | null>(null);
  const [isLoading, setIsLoading] = React.useState(true);
  const [loadError, setLoadError] = React.useState<string | null>(null);

  const loadConfig = React.useCallback(async () => {
    setIsLoading(true);
    setLoadError(null);
    try {
      const cfg = await Promise.race([
        petAPI.getConfig(),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('加载超时，请重试')), LOAD_TIMEOUT_MS)
        ),
      ]);
      setConfig(cfg);
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : String(error));
    } finally {
      setIsLoading(false);
    }
  }, [petAPI]);

  React.useEffect(() => {
    loadConfig();
    // 其他窗口改了配置时同步过来
    const unsubscribe = petAPI.onConfigUpdate?.((cfg) => setConfig(cfg));
    return () => unsubscribe?.();
  }, [petAPI, loadConfig]);

  const handleUpdate = React.useCallback(async (updates: Partial<PetConfig>) => {
    // 出错时向上抛，让设置面板显示错误，而不是假装保存成功
    const newConfig = await petAPI.updateConfig(updates);
    setConfig(newConfig);
    return newConfig;
  }, [petAPI]);

  const handleClose = React.useCallback(() => {
    window.close();
  }, []);

  if (isLoading) {
    return (
      <div className="settings-loading">
        <div className="loading-spinner" />
        <p>正在加载设置…</p>
      </div>
    );
  }

  if (loadError) {
    return (
      <div className="settings-loading">
        <p className="settings-load-error">设置加载失败：{loadError}</p>
        <div className="settings-load-actions">
          <button type="button" className="btn-secondary" onClick={handleClose}>关闭</button>
          <button type="button" className="btn-primary" onClick={loadConfig}>重试</button>
        </div>
      </div>
    );
  }

  return (
    <SettingsPanel
      config={config}
      onUpdate={handleUpdate}
      onClose={handleClose}
    />
  );
}

const container = document.getElementById('settings-root');
if (!container) throw new Error('Settings root not found');

createRoot(container).render(
  <React.StrictMode>
    <SettingsApp />
  </React.StrictMode>
);
