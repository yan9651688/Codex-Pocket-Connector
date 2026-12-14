import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdirSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createHash, X509Certificate } from 'node:crypto';
import { chromium } from 'playwright-core';
import { fixture } from '../support/connector-fixture.mjs';
import { startConnector } from '../../connector.mjs';
import { approvalResponse } from '../../approvals.mjs';

const qa = process.env.REMOTE_QA_DIR;
const screenshot = async (page, file) => {
  if (!qa) return;
  mkdirSync(qa, { recursive: true });
  await page.screenshot({ path: resolve(qa, file + '.png'), animations: 'disabled' });
};
async function fits(page, ...selectors) {
  await page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())))
  );
  const clipped = await page.evaluate((list) => {
    const bounds = document.documentElement;
    const outside = list.filter((selector) => {
      const el = document.querySelector(selector);
      const rect = el?.getBoundingClientRect();
      return (
        !rect?.width ||
        rect.top < -1 ||
        rect.left < -1 ||
        rect.right > innerWidth + 1 ||
        rect.bottom > innerHeight + 1
      );
    });
    if (bounds.scrollWidth > innerWidth + 1) outside.push('page');
    return outside;
  }, selectors);
  assert.deepEqual(clipped, []);
}
const phoneSize = { width: 390, height: 844 };
const testImage = readFileSync('design/brand/codex-pocket-logo.png');
const chat = {
  id: 'a',
  title: '梳理产品发布计划',
  cwd: '/Users/test/Projects/yituo',
  projectId: 'p',
  updatedAt: new Date().toISOString(),
  hostId: 'local',
  model: 'gpt-6',
  settings: { model: 'gpt-6', reasoningEffort: 'high', permissionMode: 'auto' },
};
const other = {
  ...chat,
  id: 'b',
  title: '核对安装包版本',
  updatedAt: new Date(Date.now() - 90 * 60 * 1000).toISOString(),
};
const question = {
  method: 'item/tool/requestUserInput',
  id: 1,
  params: {
    questions: [
      {
        id: 'q',
        question: '先改哪一处？',
        options: [
          { label: '首页', description: '调整首页布局' },
          { label: '登录', description: '增加验证码' },
        ],
      },
    ],
  },
};
const rows = [
  { key: 'a', role: 'user', text: '帮我看下发布进度。' },
  { key: 'b', role: 'assistant', text: '还剩两项，先确认一下优先级。' },
];
const longText = '版本说明与测试结果。'.repeat(3000) + '已读到末尾。';
const view = {
  thread: structuredClone(chat),
  messages: rows,
  source: 'desktop-live',
  streamId: 'live',
  revision: 1,
  requests: [question],
};

test('手机远控 • 本地真实配对、授权、消息与断线恢复', { timeout: 100000 }, async (t) => {
  const f = await fixture();
  const { config, paths } = await f.enroll('颜总的 Mac mini');
  const db = new DatabaseSync(f.dbPath);
  db.prepare(
    "INSERT INTO accounts(id,username,display_name,password_hash,role,status,reason,created_at,updated_at) VALUES('owner','owner','测试账号','','user','active','fixture',?,?)"
  ).run(Date.now(), Date.now());
  db.prepare('INSERT INTO account_hosts VALUES(?,?)').run(config.hostId, 'owner');
  db.close();
  const { port, adapter } = await f.companion(config, paths);
  const desk = await startConnector({ paths, defaults: f.defaults, port: 0, managerPort: port });
  const pin = createHash('sha256')
    .update(new X509Certificate(f.defaults.caCert).publicKey.export({ type: 'spki', format: 'der' }))
    .digest('base64');
  let browser;
  t.after(async () => {
    await browser?.close();
    await desk.close();
    await f.close();
  });
  browser = await chromium.launch({
    channel: process.env.REMOTE_BROWSER || 'chrome',
    args: ['--ignore-certificate-errors-spki-list=' + pin],
  });
  const computer = await browser.newPage({ viewport: { width: 720, height: 620 }, locale: 'zh-CN' });
  const phoneContext = await browser.newContext({
    viewport: phoneSize,
    isMobile: true,
    hasTouch: true,
    locale: 'zh-CN',
    userAgent:
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1',
  });
  const phone = await phoneContext.newPage();
  const errors = [];
  for (const page of [computer, phone]) {
    page.setDefaultTimeout(8000);
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => {
      if (m.type() === 'error') errors.push(m.text());
    });
  }
  const pairing = async () =>
    (
      await fetch(new URL('/api/pairing', desk.url), { headers: { Authorization: 'Bearer ' + desk.token } })
    ).json();
  const emit = () => {
    view.revision++;
    adapter.emit('event', { type: 'thread.updated', threadId: chat.id, data: structuredClone(view) });
  };
  const sends = [],
    answers = [],
    settings = [];
  let delay,
    stopCount = 0,
    refuse = false;
  adapter.call = async (act, args) => {
    if (act === 'threads.list')
      return {
        threads: [
          view.thread,
          other,
          ...Array.from({ length: 29 }, (_, i) => ({ ...other, id: 'c' + i, title: '工作记录 ' + (i + 1) })),
        ],
      };
    if (act === 'projects.list') return { projects: [{ projectId: 'p', label: '易拓 AI', path: chat.cwd }] };
    if (act === 'models.list') return { models: [{ id: 'gpt-6', reasoningEfforts: ['low', 'high'] }] };
    if (act === 'thread.read')
      return args.threadId === 'a' ? structuredClone(view) : { thread: other, messages: [], requests: [] };
    if (act === 'approval.respond') {
      answers.push(approvalResponse(view.requests[0], args));
      view.requests = [];
      view.revision++;
      return { submitted: true };
    }
    if (act === 'thread.settings.update') {
      settings.push(args);
      view.thread.settings.permissionMode = args.permissionMode;
      view.revision++;
      return { applied: true, verified: true };
    }
    if (act === 'message.send') {
      sends.push({
        text: args.text,
        id: args.threadId,
        photos: args.imagePaths.map((path) => readFileSync(path)),
      });
      if (refuse) throw Object.assign(Error('电脑忙，请稍后重试'), { notSubmitted: true });
      if (delay) await delay.promise;
      return { ok: true };
    }
    if (act === 'turn.stop') {
      stopCount++;
      view.thread.activeTurnId = null;
      view.revision++;
      return { ok: true };
    }
    throw Error('测试中收到意外请求 ' + act);
  };
  const p = (selector) => phone.locator(selector),
    c = (selector) => computer.locator(selector);
  const waitFor = async (selector, expected) =>
    phone.waitForFunction(
      ([s, v]) => document.querySelector(s)?.textContent?.includes(v),
      [selector, expected]
    );
  const waitUntil = async (fn) => phone.waitForFunction(fn);
  const chatButton = (title) => p('#threads .thread-button').filter({ hasText: title });
  const dismiss = async (selector) => p(selector).waitFor({ state: 'hidden' });
  const choose = async (title) => {
    await chatButton(title).click();
    await waitFor('#thread-title', title);
    await p('#sidebar').waitFor({ state: 'hidden' });
    await p('#settings-open:enabled').waitFor();
  };
  const open = async () => {
    await p('#open-drawer').click();
    await p('#sidebar').waitFor();
  };

  await computer.route('**/api/yituo', (r) =>
    r.fulfill({ json: { loggedIn: true, user: { displayName: '测试用户' } } })
  );
  await computer.route('**/api/desktop-profile', (r) =>
    r.fulfill({ json: { model: 'gpt-6', providerName: '易拓 AI' } })
  );
  await computer.goto(desk.url);
  await c('#qr[src]').waitFor();
  await fits(computer, '#qr', '#copy-link', '#renew', '#disconnect');
  const link = await pairing();
  assert.equal(link.mobilePaired, false);
  await phone.goto(link.webLink);
  await c('#approve').waitFor();
  await p('#pair-code').waitFor();
  assert.equal(await p('#pair-code').textContent(), await c('#match-code').textContent());
  assert.equal(new URL(phone.url()).hash, '');
  await p('#cancel-pair').click();
  await waitFor('#welcome-title', '已取消配对');
  await c('#qr[src]').waitFor();
  // The browser can reuse the tab, changing only its URL fragment.
  await phone.goto(link.webLink);
  await c('#approve').waitFor();
  await p('#pair-code').waitFor();
  assert.equal(await p('#pair-code').textContent(), await c('#match-code').textContent());
  await fits(computer, '#approve', '#reject', '#match-code');
  await screenshot(computer, 'desktop');
  await screenshot(phone, 'pair');
  await c('#approve').click();
  await chatButton(chat.title).waitFor();
  await c('#paired').waitFor();
  assert.deepEqual(await pairing(), { mobilePaired: true });
  computer.once('dialog', (d) => d.dismiss());
  await c('#renew').click();
  await c('#renew:enabled').waitFor();
  assert.deepEqual(await pairing(), { mobilePaired: true });
  await screenshot(phone, 'list');
  assert.equal(await p('#threads .thread-button').count(), 20);
  await p('#search').fill('搜索不到的文字');
  await phone.getByText('清空搜索').click();
  await p('#projects').click();
  await p('#search').fill('发布');
  await choose(chat.title);
  await phone.getByRole('radio', { name: /首页/ }).click();
  await screenshot(phone, 'question');
  const composer = (await p('#composer').boundingBox()).height;
  const reader = (await p('#timeline').boundingBox()).height;
  t.diagnostic(`390×844 问答时输入区 ${composer}px，阅读区 ${reader}px`);
  assert(composer <= 120 && reader >= 375);
  await phone.getByText('提交回答').click();
  await dismiss('.approval');
  assert.deepEqual(answers, [{ answers: { q: { answers: ['首页'] } } }]);
  view.requests = [{ ...question, id: 2 }];
  emit();
  await p('.approval input[type=text]').fill('先处理手机版');
  await phone.getByText('提交回答').click();
  await dismiss('.approval');
  assert.equal(answers[1].answers.q.answers[0], '先处理手机版');

  await p('#message').fill('这段是原对话的草稿');
  await open();
  await p('#search').fill('');
  await p('#recent').click();
  await choose(other.title);
  assert.equal(await p('#message').inputValue(), '');
  await p('#message').fill('另一段未发送的文字');
  await open();
  await choose(chat.title);
  assert.equal(await p('#message').inputValue(), '这段是原对话的草稿');

  await p('#settings-open').click();
  await p('#setting-permission').selectOption('full-access');
  assert(await p('#settings-save').isDisabled());
  await p('#settings-close').click();
  await dismiss('#settings');
  assert.equal(settings.length, 0);
  await p('#settings-open').click();
  await p('#setting-permission').selectOption('full-access');
  await p('#full-access-confirm').check();
  await p('#settings-save').click();
  await dismiss('#settings');
  await waitFor('#permission', '完全访问');
  assert.equal(settings.length, 1);
  await p('#settings-open').click();
  await p('#setting-permission').selectOption('read-only');
  view.thread.settings.permissionMode = 'auto';
  emit();
  await waitFor('#settings-status', '电脑设置已变化');
  assert(await p('#settings-save').isDisabled());
  await p('#settings-reload').click();
  await p('#settings-close:enabled').click();
  await dismiss('#settings');
  assert.equal(settings.length, 1);

  const attach = () =>
    p('#photo-input').setInputFiles({ name: '示例图片.png', mimeType: 'image/png', buffer: testImage });
  await attach();
  await p('.photo img[src]').waitFor();
  await p('.photo button').click();
  await dismiss('.photo');
  assert.equal(sends.length, 0);
  assert.deepEqual(readdirSync(resolve(paths.state, 'image-uploads')), []);
  await attach();
  await p('.photo img[src]').waitFor();
  await p('#composer').evaluate((form) => {
    form.requestSubmit();
    document.getElementById('check-send').click();
  });
  await waitFor('#send-state', '已取消');
  assert.equal(sends.length, 0);
  assert.equal(await p('.photo').count(), 1);
  await p('#check-send').click();
  await p('#message').fill('把这个图放在首页');
  await screenshot(phone, 'compose');
  delay = Promise.withResolvers();
  await p('#send').click();
  await waitFor('#send-state', '发送中');
  await p('#composer').evaluate((el) => el.requestSubmit());
  await p('#message').fill('这是下一条');
  delay.resolve();
  delay = null;
  await dismiss('#send-state');
  assert.equal(sends.length, 1);
  assert.equal(sends[0].id, chat.id);
  assert(sends[0].photos[0].equals(testImage));
  assert.equal(await p('#message').inputValue(), '这是下一条');
  await dismiss('.photo');
  refuse = true;
  await p('#send').click();
  await waitFor('#send-state', '电脑忙');
  assert.equal(await p('#message').inputValue(), '这是下一条');
  refuse = false;
  delay = Promise.withResolvers();
  await p('#send').click();
  await waitFor('#send-state', '发送中');
  for (let n = 0; n < 80 && sends.length < 3; n++) await new Promise((r) => setTimeout(r, 25));
  assert.equal(sends.length, 3);
  adapter.ready = false;
  adapter.emit('event', { type: 'desktop.disconnected' });
  await waitFor('#send-state', '送达待确认');
  await p('#message').fill('离线时刚写的内容');
  await screenshot(phone, 'offline');
  adapter.ready = true;
  adapter.emit('event', { type: 'desktop.ready' });
  await waitFor('#reconnect', '已连接');
  await new Promise((r) => setTimeout(r, 150));
  delay.resolve();
  delay = null;
  await dismiss('#send-state');
  assert.equal(sends.length, 3);
  assert.equal(await p('#message').inputValue(), '离线时刚写的内容');
  assert.equal(
    await phone.evaluate(() => JSON.stringify([localStorage, sessionStorage]).includes('离线时刚写的内容')),
    false
  );

  view.thread.activeTurnId = 'test-turn';
  view.thread.settings = {
    ...view.thread.settings,
    model: '很长的模型名-12345678901234567890',
    permissionMode: 'full-access',
  };
  view.messages = [
    ...Array.from({ length: 68 }, (_, i) => ({
      key: 'm' + i,
      role: i % 2 ? 'assistant' : 'user',
      text: '工作记录 ' + (i + 1),
    })),
    { key: 'detail', role: 'tool', title: '执行记录', text: '两项检查通过' },
    { key: 'long', role: 'assistant', text: longText },
    ...rows,
  ];
  emit();
  await p('#stop').waitFor();
  await waitFor('#permission', '完全访问');
  await phone.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
  await phone.setViewportSize({ width: 320, height: 568 });
  await fits(phone, '#message', '#send', '#stop', '#permission', '#add-photo');
  await screenshot(phone, 'narrow');
  await phone.setViewportSize({ width: 390, height: 372 });
  await fits(phone, '#message', '#send', '#stop', '#permission');
  await phone.setViewportSize(phoneSize);
  await p('#stop').click();
  await dismiss('#stop');
  assert.equal(stopCount, 1);
  await p('.more:visible').click();
  await p('#copy-detail:enabled').waitFor();
  assert.equal((await p('#detail-text').textContent()).length, longText.length);
  await p('#close-detail').click();
  await p('.tool summary').click();
  await p('.load-earlier').click();
  await waitUntil(() => document.querySelectorAll('#timeline article').length === 72);
  const timeline = p('#timeline');
  await timeline.evaluate((el) => {
    el.scrollTop = el.scrollHeight * 0.15;
  });
  const position = await timeline.evaluate((el) => el.scrollTop);
  view.messages.push({ key: 'tail', role: 'assistant', text: '手机也能看进度' });
  emit();
  await waitFor('#jump', '有新消息');
  assert.equal(await p('#timeline article').count(), 73);
  assert.equal(await p('.tool details[open]').count(), 1);
  assert(Math.abs((await timeline.evaluate((el) => el.scrollTop)) - position) < 2);
  await p('#jump').click();
  await waitUntil(() => {
    const el = document.querySelector('#timeline');
    return el.scrollHeight - el.scrollTop - el.clientHeight < 3;
  });
  await screenshot(phone, 'dark');
  await phone.setViewportSize({ width: 1024, height: 768 });
  await p('#sidebar').waitFor();
  await fits(phone, '#sidebar', '#message', '#send', '#permission');
  await screenshot(phone, 'tablet');
  await phone.setViewportSize(phoneSize);
  await phone.reload();
  await waitFor('#thread-title', chat.title);
  await p('#settings-open:enabled').waitFor();
  assert.equal(sends.length, 3, '刷新和恢复连接不能重发');
  // A second tab must not cause both clients to repeatedly steal the socket.
  await p('#message').fill('只留在原页面');
  const otherTab = await phoneContext.newPage();
  otherTab.setDefaultTimeout(8000);
  await otherTab.goto(new URL(link.webLink).origin + '/mobile/');
  await otherTab.locator('.thread-button').first().waitFor();
  await waitFor('#reconnect', '切回此页');
  await p('#reconnect').click();
  await waitFor('#reconnect', '已连接');
  await p('#send:enabled').waitFor();
  assert.equal(await p('#message').inputValue(), '只留在原页面');
  await otherTab.close();
  await phone.close();
  await computer.goto(desk.url);
  await c('#paired').waitFor();
  await computer.waitForFunction(() => document.querySelector('#phone-status').textContent === '手机已配对');
  assert.equal(await c('#qr[src]').count(), 0);
  await screenshot(computer, 'paired');
  assert.deepEqual(errors, []);
});
