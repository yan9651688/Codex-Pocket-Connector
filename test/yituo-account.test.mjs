import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, privateDecrypt, createDecipheriv, constants } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { YituoAccount, encryptedPassword, verifyYituoIdentity, YITUO_ORIGIN } from '../yituo-account.mjs';
import { Accounts } from '../accounts.mjs';
import { secret } from '../protocol.mjs';

test('password encryption interoperates with RSA-OAEP and the long-password hybrid format', () => {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const config = { kid: 'test-key', public_key: publicKey.export({ type: 'spki', format: 'pem' }) };
  for (const password of ['密码 with spaces', '长密码'.repeat(120)]) {
    const encrypted = encryptedPassword(password, config).password_encrypted;
    const decrypt = (data, label) => privateDecrypt({ key: privateKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256', ...(label ? { oaepLabel: Buffer.from(label) } : {}) }, Buffer.from(data, 'base64'));
    let plaintext;
    if (encrypted.startsWith('v2.')) {
      const [, wrapped, nonce, data] = encrypted.split('.'), bytes = Buffer.from(data, 'base64');
      const cipher = createDecipheriv('aes-256-gcm', decrypt(wrapped, 'password-v2'), Buffer.from(nonce, 'base64'));
      cipher.setAAD(Buffer.from('password-v2:test-key')); cipher.setAuthTag(bytes.subarray(-16));
      plaintext = Buffer.concat([cipher.update(bytes.subarray(0, -16)), cipher.final()]);
    } else plaintext = decrypt(encrypted);
    assert.equal(plaintext.toString(), password);
  }
});

test('Yituo login honors 2FA, fetches only the authenticated user configuration, and keeps secrets out of UI state', async t => {
  mkdirSync('.private/tests', { recursive: true });
  const dir = mkdtempSync(resolve('.private/tests/account-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const access = 'test-access-token-not-a-real-credential', apiKey = 'sk-own-user-key-not-real';
  const calls = []; let created = false;
  const client = new YituoAccount(dir, { fetcher: async (url, options) => {
    assert.equal(new URL(url).origin, YITUO_ORIGIN); assert.equal(options.redirect, 'error');
    const path = new URL(url).pathname; calls.push(path);
    let data;
    if (path.endsWith('encryption-key')) data = { enabled: false };
    else if (path.endsWith('/login')) data = { require_verification: true, flow_token: 'own-flow', methods: [{ method: '2fa', available: true }] };
    else if (path.endsWith('/verify')) { assert.equal(JSON.parse(options.body).flow_token, 'own-flow'); data = { access_token: access, access_expires_at: Date.now()/1000+900, session: { sid: 'own-session' } }; }
    else if (path.endsWith('/self')) { assert.equal(options.headers.Authorization, `Bearer ${access}`); data = { id: 42, status: 1, username: 'alice', display_name: 'Alice', role: 100 }; }
    else if (path.endsWith('/groups')) data = { 'own-group': { desc: '我的分组' } };
    else if (path.endsWith('/models')) { assert.equal(new URL(url).searchParams.get('group'), 'own-group'); data = ['own-model']; }
    else if (path.endsWith('/search')) { assert.equal(options.headers.Authorization, `Bearer ${access}`); data = { items: created ? [{ id: 7, name: new URL(url).searchParams.get('keyword'), group: 'own-group', status: 1, expired_time: -1 }] : [] }; }
    else if (path === '/api/token/') { const body = JSON.parse(options.body); assert.equal(body.group, 'own-group'); assert.equal(body.model_limits_enabled, false); assert.match(body.name, /^Yituo-Pocket-/); created = true; }
    else if (path === '/api/token/7/key') data = { key: apiKey };
    else data = {};
    return new Response(JSON.stringify({ success: true, data }), { headers: { 'Set-Cookie': 'new_api_refresh=private-refresh; HttpOnly; Secure' } });
  } });
  assert.deepEqual(await client.login({ username: 'alice', password: 'private-password' }), { requiresVerification: true });
  assert.equal(client.state().loggedIn, false);
  await client.login({ code: '123456' });
  await assert.rejects(client.configuration(), /分组/);
  await assert.rejects(client.configuration({ group: 'another-user-group', model: 'own-model' }), /分组/);
  await assert.rejects(client.configuration({ group: 'own-group', model: 'unavailable' }), /模型/);
  assert.equal(created, false);
  const config = await client.configuration({ group: 'own-group', model: 'own-model' }); assert.equal(config.apiKey, apiKey); assert.equal(config.user.id, 42); assert.equal(config.group, 'own-group');
  await client.configuration({ group: 'own-group', model: 'own-model' });
  assert.equal(calls.filter(path => path === '/api/token/').length, 1);
  assert(!calls.some(path => path.includes('/codex/setup')));
  const publicState = JSON.stringify(client.state());
  for (const value of [access, apiKey, 'private-password', 'private-refresh']) assert(!publicState.includes(value));
  assert(!readFileSync(client.file, 'utf8').includes('private-password'));
  assert.equal(client.state().user.role, undefined);
  await client.logout(); assert.equal(client.state().loggedIn, false);
});

test('identity verification rejects forged, disabled, redirected and malformed responses', async () => {
  const token = 'test-invalid-access-token';
  for (const data of [{ id: 1, status: 2 }, { id: '1', status: 1 }, { id: -1, status: 1 }, null]) {
    await assert.rejects(verifyYituoIdentity(token, { fetcher: async () => new Response(JSON.stringify({ success: true, data })) }));
  }
  await assert.rejects(verifyYituoIdentity(token, { fetcher: async () => { throw Error(token); } }), error => !error.message.includes(token));
});

test('relay exchange isolates identities, never promotes upstream admins, renews only same-device sessions and expires access', async t => {
  const db = new DatabaseSync(':memory:'); t.after(() => db.close()); let now = Date.now();
  const accounts = new Accounts(db, { clock: () => now, verifyIdentity: async token => {
    if (!['alice', 'bob'].includes(token)) throw Object.assign(Error('Rejected'), { status: 401 });
    return { id: token === 'alice' ? 1 : 2, displayName: token, role: 'admin' };
  } });
  const req = token => ({ socket: { remoteAddress: '127.0.0.1' }, headers: token ? { authorization: `Bearer ${token}` } : {} });
  const deviceId = secret(), body = { accessToken: 'alice', client: 'android', deviceId, userId: 'bob', role: 'admin' };
  const first = await accounts.handle(req(), '/api/account/yituo/exchange', body);
  assert.equal(first.user.role, 'user'); assert.equal(first.user.identityProvider, 'yituo');
  await assert.rejects(accounts.handle(req(), '/api/account/yituo/exchange', { ...body, deviceId: secret() }), { status: 409 });
  now += 5 * 60000;
  const renewed = await accounts.handle(req(first.token), '/api/account/yituo/exchange', body);
  assert.equal(renewed.token, first.token); assert(renewed.expiresAt > first.expiresAt);
  const bob = await accounts.handle(req(first.token), '/api/account/yituo/exchange', { ...body, accessToken: 'bob' });
  assert.notEqual(bob.user.id, first.user.id); assert.notEqual(bob.token, first.token);
  assert.throws(() => accounts.session(req(first.token), { admin: true }), { status: 403 });
  now += 11 * 60000;
  assert.throws(() => accounts.session(req(first.token), { active: true }), { status: 401 });
  assert.equal(accounts.state(accounts.row(first.user.id)), 'expired');
  db.prepare("UPDATE accounts SET status='disabled' WHERE id=?").run(first.user.id);
  await assert.rejects(accounts.handle(req(), '/api/account/yituo/exchange', body), { status: 403 });
});
