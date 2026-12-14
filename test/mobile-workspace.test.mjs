import test from 'node:test';
import assert from 'node:assert/strict';
import { groupThreads, settingsOf, settingsPatch, sameSettings } from '../mobile/workspace.mjs';

test('desktop project identity and nested directories are preserved without prefix collisions', () => {
  const tree = groupThreads(
    [
      { id: 'root', projectId: 'canonical', cwd: '/work/app', title: '首页' },
      { id: 'nested', projectId: 'legacy', cwd: '/work/app/src/mobile', title: '手机' },
      { id: 'other', cwd: '/work/apple', title: '其他' },
      { id: 'explicit-none', projectId: null, membershipKnown: true, cwd: '/work/app', title: '独立对话' },
    ],
    [{ projectId: 'legacy', canonicalProjectId: 'canonical', label: '易拓 AI', path: '/work/app' }]
  );
  const project = tree.find((x) => x.key === 'project:legacy');
  assert.equal(project.total, 2);
  assert.equal(project.threads[0].id, 'root');
  assert.equal(project.children[0].label, 'src');
  assert.equal(project.children[0].children[0].label, 'mobile');
  assert(tree.some((x) => x.key === 'path:/work/apple'));
  assert(tree.some((x) => x.key === 'path:/work/app'));
});

test('duplicate folder names remain distinct and hidden records never reappear', () => {
  const tree = groupThreads([
    { id: 'a', cwd: '/one/api' },
    { id: 'b', cwd: '/two/api' },
    { id: 'a', cwd: '/copy/api' },
    { id: 'archived', archived: true },
    { id: 'agent', isSubagent: true },
  ]);
  assert.equal(tree.length, 2);
  assert.equal(
    tree.reduce((n, x) => n + x.total, 0),
    2
  );
  assert.notEqual(tree[0].key, tree[1].key);
});

test('project and title searches expose only matching threads; pinned and recent ordering stays stable', () => {
  const rows = [
    { id: 'old', title: '修复登录', cwd: '/a', updatedAt: '2020-01-01' },
    { id: 'new', title: '首页', cwd: '/a', updatedAt: '2026-01-01' },
    { id: 'pin', isPinned: true, cwd: '/a' },
  ];
  assert.deepEqual(
    groupThreads(rows)[0].threads.map((x) => x.id),
    ['pin', 'new', 'old']
  );
  assert.deepEqual(
    groupThreads(rows, [], '登录')[0].threads.map((x) => x.id),
    ['old']
  );
  assert.equal(groupThreads(rows, [{ projectId: 'p', label: '易拓', path: '/a' }], '易拓')[0].total, 3);
});

test('Windows project roots produce nested folders', () => {
  const tree = groupThreads(
    [{ id: 'w', cwd: 'C:\\work\\yituo\\src\\ui' }],
    [{ projectId: 'win', label: '易拓', roots: [{ path: 'C:\\work\\yituo' }] }]
  );
  assert.equal(tree[0].key, 'project:win');
  assert.equal(tree[0].children[0].children[0].label, 'ui');
});

test('desktop rootPaths include secondary project roots', () => {
  const tree = groupThreads(
    [{ id: 'secondary', cwd: '/secondary/ui' }],
    [{ projectId: 'multi', path: '/main', rootPaths: ['/main', '/secondary'] }]
  );
  assert.equal(tree[0].key, 'project:multi');
  assert.equal(tree[0].children[0].label, 'ui');
  assert.equal(settingsOf({}).permissionMode, 'unknown');
});

test('settings preserve unknown permissions and explicit default effort; only user changes are sent', () => {
  const before = settingsOf({
    model: 'custom-model',
    reasoningEffort: 'high',
    settings: { reasoningEffort: null, permissionMode: 'custom' },
  });
  assert.equal(before.reasoningEffort, null);
  assert.equal(before.permissionMode, 'custom');
  assert.deepEqual(settingsPatch(before, { ...before, model: 'other' }), { model: 'other' });
  assert.deepEqual(settingsPatch(before, { ...before, permissionMode: 'full-access' }), {
    permissionMode: 'full-access',
  });
  assert.deepEqual(settingsPatch({ ...before, reasoningEffort: 'high' }, before), { reasoningEffort: null });
  assert(sameSettings(before, { ...before }));
  assert(!sameSettings(before, { ...before, permissionMode: 'auto' }));
});

import { recentConversations, mergeTimeline, answerPayload, submittedDraft } from '../mobile/workspace.mjs';
import { approvalResponse } from '../approvals.mjs';

test('recent conversations preserve project identity and prioritize ongoing work without showing hidden threads', () => {
  const tree = groupThreads(
    [
      { id: 'pinned', cwd: '/app', title: '置顶', isPinned: true },
      { id: 'working', cwd: '/app/src', title: '进行中', status: 'active' },
      { id: 'other', cwd: '/b', title: '其他', updatedAt: '2026-11-04' },
      { id: 'hidden', archived: true },
      { id: 'agent', isSubagent: true },
      { id: 'working' },
    ],
    [{ projectId: 'app', label: '官网', path: '/app' }]
  );
  assert.deepEqual(
    recentConversations(tree).map((v) => [v.thread.id, v.project]),
    [
      ['working', '官网'],
      ['pinned', '官网'],
      ['other', 'b'],
    ]
  );
});

test('mobile option and free-text answers follow the actual desktop response contract', () => {
  const questions = [{ id: 'choice' }, { id: 'note' }];
  const args = answerPayload([
    ['choice', '首页'],
    ['note', '保留原登录入口'],
  ]);
  const result = approvalResponse({ method: 'item/tool/requestUserInput', params: { questions } }, args);
  assert.deepEqual(result, {
    answers: { choice: { answers: ['首页'] }, note: { answers: ['保留原登录入口'] } },
  });
  assert.throws(() => answerPayload([['choice', '   ']]), /回答/);
});

test('a live tail preserves previously requested pages, replaces changed messages and drops removed tail items', () => {
  const previous = {
    thread: { id: 'one' },
    streamId: 'live',
    history: { total: 5, before: 'a', hasEarlier: true },
    messages: ['a', 'b', 'c', 'd'].map((key) => ({ key })),
  };
  const next = {
    thread: { id: 'one' },
    streamId: 'live',
    history: { total: 5, before: 'c', hasEarlier: true },
    messages: [{ key: 'c', text: '新内容' }, { key: 'e' }],
  };
  const merged = mergeTimeline(previous, next);
  assert.deepEqual(
    merged.messages.map((m) => m.key),
    ['a', 'b', 'c', 'e']
  );
  assert.equal(merged.messages[2].text, '新内容');
  assert.equal(merged.history.before, 'a');
  for (const changed of [
    { streamId: 'new' },
    { thread: { id: 'two' } },
    { history: { hasEarlier: false } },
    { messages: [{ key: 'new' }] },
  ]) {
    const data = { ...next, ...changed };
    assert.equal(mergeTimeline(previous, data), data);
  }
});

test('a late receipt clears just the submitted draft, preserving new edits and new images', () => {
  const image = { id: 'original' },
    second = { id: 'later' };
  const draft = { text: '发这段', photos: [image], revision: 1 };
  assert.deepEqual(submittedDraft(draft, draft).photos, []);
  assert.equal(submittedDraft(draft, draft).text, '');
  const edited = { text: '下一条', photos: [image, second], revision: 2 };
  const remaining = submittedDraft(edited, draft);
  assert.equal(remaining.text, '下一条');
  assert.deepEqual(remaining.photos, [second]);
  assert.equal(submittedDraft({ ...edited, text: draft.text }, draft).text, draft.text);
});
