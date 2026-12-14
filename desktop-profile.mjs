import { AppServerClient } from './app-server-client.mjs';

// Read the installed Codex profile. Never copy its API key, account tokens,
// or arbitrary config values into the connector UI or the phone response.
export async function desktopProfile(options = {}) {
  const client = new AppServerClient(options);
  try {
    await client.connect();
    const { config } = await client.request('config/read', { includeLayers: false });
    const id = config?.model_provider || 'openai';
    const provider = config?.model_providers?.[id];
    let yituo = false;
    try { yituo = ['www.yituohub.si', 'yituohub.si', 'api.yituohub.si'].includes(new URL(provider?.base_url).hostname); } catch {}
    return { available: true, model: config?.model || '', providerName: provider?.name || '电脑现有配置', yituo, mode: 'existing-desktop' };
  } finally { client.close(); }
}
