import { createPublicKey, publicEncrypt, constants, randomBytes, createCipheriv, createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { writePrivate } from './connector-core.mjs';

export const YITUO_ORIGIN = 'https://www.yituohub.si';
const failure = (status, message) => Object.assign(new Error(message), { status });

export async function yituoRequest(path, { body, token, cookie, sid, fetcher = fetch } = {}) {
  let response;
  try {
    response = await fetcher(YITUO_ORIGIN + path, {
      method: body === undefined ? 'GET' : 'POST', redirect: 'error', signal: AbortSignal.timeout(15000),
      headers: { 'Content-Type': 'application/json', Origin: YITUO_ORIGIN,
        ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(cookie ? { Cookie: cookie } : {}), ...(sid ? { 'X-Auth-Session': sid } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  } catch { throw failure(503, '暂时无法连接易拓，请检查网络后重试'); }
  const raw = await response.text();
  if (raw.length > 1024 * 1024) throw failure(502, '易拓返回内容异常');
  let result; try { result = JSON.parse(raw); } catch { throw failure(502, '易拓服务暂不可用'); }
  if (!response.ok || result.success !== true) throw failure(response.status === 200 ? 401 : response.status,
    response.status === 429 ? '尝试过于频繁，请稍后重试' : path.includes('login') ? '登录未完成，请检查账号、密码或验证码；启用通行密钥的账号请先在易拓设置中添加验证器' : '易拓登录已失效或暂无权限，请重新登录');
  const cookies = response.headers.getSetCookie?.() || [response.headers.get('set-cookie') || ''];
  const refreshCookie = cookies.map(value => value.match(/(?:^|,\s*)new_api_refresh=([^;\s,]*)/)?.[1]).find(Boolean);
  return { data: result.data, ...(refreshCookie ? { cookie: `new_api_refresh=${refreshCookie}` } : {}) };
}

export async function verifyYituoIdentity(token, { fetcher = fetch } = {}) {
  if (typeof token !== 'string' || token.length < 20 || token.length > 16384 || /[\s\r\n]/.test(token)) throw failure(401, '请先登录易拓账号');
  const { data } = await yituoRequest('/api/user/self', { token, fetcher });
  if (!data || !Number.isSafeInteger(data.id) || data.id <= 0 || data.status !== 1) throw failure(403, '易拓账号不可用');
  return { id: data.id, username: String(data.username || data.id).slice(0, 64), displayName: String(data.display_name || data.username || data.id).slice(0, 60), group: String(data.group || '').slice(0, 64) };
}

export function encryptedPassword(password, data) {
  if (data?.enabled === false) return { password };
  if (!data?.kid || !data.public_key) throw failure(502, '无法获取登录加密配置');
  const publicKey = createPublicKey(data.public_key), plaintext = Buffer.from(password);
  const encrypt = (bytes, label) => publicEncrypt({ key: publicKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256', ...(label ? { oaepLabel: Buffer.from(label) } : {}) }, bytes).toString('base64');
  let ciphertext;
  if (plaintext.length > publicKey.asymmetricKeyDetails.modulusLength / 8 - 66) {
    const key = randomBytes(32), nonce = randomBytes(12), cipher = createCipheriv('aes-256-gcm', key, nonce);
    cipher.setAAD(Buffer.from(`password-v2:${data.kid}`));
    const body = Buffer.concat([cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]);
    ciphertext = ['v2', encrypt(key, 'password-v2'), nonce.toString('base64'), body.toString('base64')].join('.');
  } else ciphertext = encrypt(plaintext);
  return { password_encrypted: ciphertext, encryption_key_id: data.kid };
}

export class YituoAccount {
  constructor(state, { fetcher = fetch } = {}) {
    this.file = resolve(state, 'yituo-account.json'); this.fetcher = fetcher; this.challenge = null;
    this.session = existsSync(this.file) ? JSON.parse(readFileSync(this.file, 'utf8')) : {};
  }
  request(path, options = {}) { return yituoRequest(path, { ...options, fetcher: this.fetcher }); }
  state() { return { loggedIn: !!this.session.access_token, user: this.session.user || null, requiresVerification: !!this.challenge }; }
  async login({ username, password, code } = {}) {
    let response;
    if (code !== undefined) {
      if (!this.challenge || !/^\d{6,8}$/.test(String(code).trim())) throw failure(400, '请输入有效的验证器验证码');
      response = await this.request('/api/user/login/verify', { body: { flow_token: this.challenge, method: '2fa', code: String(code).trim() } });
    } else {
      this.challenge = null;
      if (typeof username !== 'string' || !username.trim() || username.length > 128 || typeof password !== 'string' || !password || password.length > 1024) throw failure(400, '请输入易拓账号和密码');
      const { data } = await this.request('/api/user/login/encryption-key');
      response = await this.request('/api/user/login', { body: { username: username.trim(), ...encryptedPassword(password, data) } });
    }
    const data = response.data;
    if (data?.require_verification) {
      if (!data.methods?.some(method => method.method === '2fa' && method.available)) throw failure(400, '此账号需要通行密钥验证，请在易拓账号设置中添加验证器后登录');
      this.challenge = data.flow_token; return { requiresVerification: true };
    }
    const user = await verifyYituoIdentity(data?.access_token, { fetcher: this.fetcher });
    this.challenge = null; this.session = { access_token: data.access_token, access_expires_at: data.access_expires_at, sid: data.session?.sid, cookie: response.cookie, user };
    writePrivate(this.file, this.session); return this.state();
  }
  async token() {
    if (!this.session.access_token) throw failure(401, '请先登录易拓账号');
    if (this.session.access_expires_at * 1000 < Date.now() + 60000) {
      if (!this.session.cookie) throw failure(401, '登录已过期，请重新登录');
      const result = await this.request('/api/user/auth/refresh', { body: {}, cookie: this.session.cookie, sid: this.session.sid });
      if (!result.data?.access_token) throw failure(401, '登录已过期，请重新登录');
      this.session = { ...this.session, access_token: result.data.access_token, access_expires_at: result.data.access_expires_at, cookie: result.cookie || this.session.cookie };
      writePrivate(this.file, this.session);
    }
    return this.session.access_token;
  }
  async groups() {
    const token = await this.token();
    const { data } = await this.request('/api/user/self/groups', { token });
    if (!data || Array.isArray(data) || typeof data !== 'object') throw failure(502, '无法读取易拓分组');
    return Object.entries(data).filter(([id]) => id.length > 0 && id.length <= 128).map(([id, value]) => ({ id, description: String(value?.desc || '').slice(0, 300) }));
  }
  async models(group) {
    if (typeof group !== 'string' || !(await this.groups()).some(value => value.id === group)) throw failure(400, '请选择你有权限使用的分组');
    const { data } = await this.request(`/api/user/models?group=${encodeURIComponent(group)}`, { token: await this.token() });
    return [...new Set((Array.isArray(data) ? data : []).filter(id => typeof id === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,127}$/.test(id)))];
  }
  async configuration({ group, model } = {}) {
    if (!(await this.models(group)).includes(model)) throw failure(400, '请选择当前分组支持的模型');
    const token = await this.token();
    // Each group has a dedicated app token. Never repurpose the user's existing
    // Codex setup token or change credentials used by another application.
    const name = `Yituo-Pocket-${createHash('sha256').update(group).digest('hex').slice(0, 16)}`;
    const lookup = async () => {
      const { data } = await this.request(`/api/token/search?keyword=${encodeURIComponent(name)}&p=1&page_size=100`, { token });
      return (data?.items || []).find(item => item.name === name && item.group === group);
    };
    let item = await lookup();
    if (!item) {
      await this.request('/api/token/', { token, body: { name, group, expired_time: -1, unlimited_quota: true, model_limits_enabled: false, model_limits: '', allow_ips: '', cross_group_retry: false } });
      item = await lookup();
    }
    if (!Number.isSafeInteger(item?.id) || item.id <= 0) throw failure(502, '无法读取当前分组的应用配置，请重试');
    if (item.status !== 1 || (item.expired_time !== -1 && item.expired_time * 1000 <= Date.now())) throw failure(403, '此分组的应用令牌已停用或到期，请在易拓网站的令牌管理中检查');
    const { data } = await this.request(`/api/token/${item.id}/key`, { token, body: {} });
    if (typeof data?.key !== 'string' || !data.key) throw failure(502, '无法读取应用密钥');
    return { mode: 'yituo', apiKey: data.key.startsWith('sk-') ? data.key : `sk-${data.key}`, group, model, user: this.session.user };
  }
  async logout() {
    const old = this.session; this.session = {}; this.challenge = null; writePrivate(this.file, {});
    if (old.cookie) try { await this.request('/api/user/auth/logout', { body: {}, cookie: old.cookie, sid: old.sid }); } catch {}
    return this.state();
  }
}
