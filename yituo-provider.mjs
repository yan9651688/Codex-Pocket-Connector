import { existsSync, readFileSync, mkdirSync, writeFileSync, renameSync, chmodSync } from 'node:fs';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { writePrivate } from './connector-core.mjs';

export const YITUO_BASE_URL = 'https://www.yituohub.si/v1';
export const YITUO_DEFAULT_MODEL = 'gpt-6.1-sol';

// A dedicated profile keeps API credentials and mobile-created chats separate
// from an existing desktop login. No credentials are sent to the relay.
export class YituoProvider {
  constructor(state, { fetcher = fetch } = {}) {
    this.file = resolve(state, 'yituo-provider.json');
    this.root = resolve(state, 'yituo-codex');
    this.fetcher = fetcher;
    this.busy = false;
  }
  read() { return existsSync(this.file) ? JSON.parse(readFileSync(this.file, 'utf8')) : { mode: 'yituo' }; }
  get home() { const id = this.read().user?.id; return resolve(this.root, Number.isSafeInteger(id) && id > 0 ? `user-${id}` : 'manual'); }
  clear() { writePrivate(this.file, { mode: 'yituo' }); }
  state() {
    const value = this.read();
    return { mode: value.mode, configured: !!value.apiKey, group: value.group || '', model: value.model || '', baseUrl: YITUO_BASE_URL, models: value.models || [], user: value.user || null, workspace: resolve(this.home, 'workspaces') };
  }
  async save({ mode, apiKey, model = YITUO_DEFAULT_MODEL, user, group } = {}) {
    if (this.busy) throw Error('正在验证易拓配置，请稍候');
    if (mode !== 'yituo') throw Error('当前应用仅支持易拓 AI 配置');
    const key = typeof apiKey === 'string' && apiKey.trim() ? apiKey.trim() : this.read().apiKey;
    if (typeof key !== 'string' || !/^[\x21-\x7e]{16,512}$/.test(key)) throw Error('请输入有效的易拓 API Key');
    if (typeof model !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,127}$/.test(model)) throw Error('模型名称无效');
    this.busy = true;
    try {
      let response;
      try { response = await this.fetcher(`${YITUO_BASE_URL}/models`, { headers: { Authorization: `Bearer ${key}` }, redirect: 'error', signal: AbortSignal.timeout(15000) }); }
      catch { throw Error('暂时无法连接易拓接口，请检查网络后重试'); }
      if (!response.ok) throw Error(response.status === 401 || response.status === 403 ? 'API Key 无效或没有访问权限，请检查后重试' : `易拓接口暂不可用（${response.status}），请稍后重试`);
      const body = await response.text();
      if (body.length > 1024 * 1024) throw Error('易拓模型列表异常，请稍后重试');
      let data; try { data = JSON.parse(body); } catch { throw Error('易拓接口未返回有效模型列表'); }
      const models = [...new Set((Array.isArray(data.data) ? data.data : []).map(item => item.id).filter(id => typeof id === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,127}$/.test(id)))];
      if (!models.includes(model)) throw Error('此 Key 未开放所选模型，请使用有 Codex 模型权限的 Key');
      const home = resolve(this.root, Number.isSafeInteger(user?.id) && user.id > 0 ? `user-${user.id}` : 'manual');
      mkdirSync(home, { recursive: true, mode: 0o700 });
      mkdirSync(resolve(home, 'workspaces'), { recursive: true, mode: 0o700 });
      const config = `model = ${JSON.stringify(model)}\nmodel_provider = "yituohub"\napproval_policy = "on-request"\nsandbox_mode = "workspace-write"\n\n[model_providers.yituohub]\nname = "易拓 AI"\nbase_url = "${YITUO_BASE_URL}"\nwire_api = "responses"\nenv_key = "YITUO_API_KEY"\nrequires_openai_auth = false\nsupports_websockets = false\n\n[model_providers.yituohub.http_headers]\nx-openai-actor-authorization = "yituohub"\n`;
      const temporary = resolve(home, `config.${randomUUID()}.tmp`);
      writeFileSync(temporary, config, { mode: 0o600, flag: 'wx' });
      renameSync(temporary, resolve(home, 'config.toml')); chmodSync(resolve(home, 'config.toml'), 0o600);
      writePrivate(this.file, { mode, apiKey: key, model, models, ...(user ? { user } : {}), ...(group ? { group } : {}) });
      return this.state();
    } finally { this.busy = false; }
  }
  options() {
    const value = this.read();
    if (value.mode !== 'yituo') throw Error('请先登录易拓账号');
    if (!value.apiKey) throw Error('请先保存易拓 API 配置');
    // Never inherit another provider's login override into the isolated profile.
    const env = { ...process.env, CODEX_HOME: this.home, YITUO_API_KEY: value.apiKey };
    for (const key of ['OPENAI_API_KEY', 'CODEX_API_KEY', 'CODEX_ACCESS_TOKEN', 'OPENAI_IDENTITY_TOKEN_FILE', 'OPENAI_IDENTITY_TOKEN_AUDIENCE', 'POCKET_CODEX_IPC_PATH', 'CODEX_APP_TOOLS_PIPE_PATH']) delete env[key];
    return { env, codexHome: this.home, cwd: this.home, catalog: false, runtimeCatalog: false, isolated: true, providerGroup: value.group || '', providerModel: value.model, providerModels: [value.model, ...(value.models || []).filter(id => id !== value.model)], projectlessDirectory: resolve(this.home, 'workspaces') };
  }
}
