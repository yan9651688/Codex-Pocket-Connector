import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, statSync, existsSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { YituoProvider, YITUO_BASE_URL } from '../yituo-provider.mjs';

test('API profile defaults to Yituo, isolates configuration, never returns secrets, and clears credentials on logout', async t => {
  mkdirSync('.private/tests', { recursive: true });
  const directory = mkdtempSync(resolve('.private/tests/provider-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const key = 'sk-yituo-test-not-a-real-secret';
  let calls = 0;
  const provider = new YituoProvider(directory, { fetcher: async (url, options) => {
    calls++;
    assert.equal(url, `${YITUO_BASE_URL}/models`);
    assert.equal(options.headers.Authorization, `Bearer ${key}`);
    assert.equal(options.redirect, 'error');
    return new Response(JSON.stringify({ data: [{ id: 'gpt-6.1-sol' }] }));
  } });
  assert.equal(provider.state().mode, 'yituo');
  assert.throws(() => provider.options(), /配置/);
  const state = await provider.save({ mode: 'yituo', apiKey: key });
  assert.equal(state.model, 'gpt-6.1-sol');
  assert.equal(state.configured, true);
  assert.ok(!JSON.stringify(state).includes(key));
  const config = readFileSync(resolve(provider.home, 'config.toml'), 'utf8');
  assert.ok(!config.includes(key));
  assert.match(config, /requires_openai_auth = false/);
  assert.match(config, /approval_policy = "on-request"/);
  assert.equal(statSync(provider.file).mode & 0o777, 0o600);
  assert.equal(statSync(resolve(provider.home, 'config.toml')).mode & 0o777, 0o600);
  const runtime = provider.options();
  assert.equal(runtime.env.YITUO_API_KEY, key);
  assert.equal(runtime.env.CODEX_HOME, provider.home);
  assert.equal(runtime.isolated, true);
  assert.equal(runtime.runtimeCatalog, false);
  await provider.save({ mode: 'yituo', model: 'gpt-6.1-sol', group: 'gpt-codex', user: { id: 42 } });
  assert.equal(provider.state().group, 'gpt-codex');
  assert.match(provider.home, /user-42$/);
  assert.equal(provider.options().providerGroup, 'gpt-codex');
  assert.equal(calls, 2);
  await assert.rejects(provider.save({ mode: 'existing' }), /仅支持/);
  provider.clear();
  assert.throws(() => provider.options(), /配置/);
  assert.ok(!readFileSync(provider.file, 'utf8').includes(key));
});

test('invalid credentials, unavailable models, redirects and upstream errors never overwrite a saved profile or leak a key', async t => {
  mkdirSync('.private/tests', { recursive: true });
  const directory = mkdtempSync(resolve('.private/tests/provider-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const key = 'sk-test-sensitive-value';
  for (const [fetcher, message] of [
    [async () => new Response(key, { status: 401 }), /Key 无效/],
    [async () => new Response(JSON.stringify({ data: [{ id: 'other-model' }] })), /未开放/],
    [async () => { throw Error(key); }, /无法连接/],
    [async () => new Response('not-json'), /有效模型列表/],
  ]) {
    const provider = new YituoProvider(directory, { fetcher });
    await assert.rejects(provider.save({ mode: 'yituo', apiKey: key }), error => message.test(error.message) && !error.message.includes(key));
    assert.equal(provider.state().mode, 'yituo');
    assert.equal(existsSync(provider.file), false);
  }
});
