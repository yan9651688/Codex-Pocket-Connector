const pathOf = (value) =>
  String(value || '')
    .replaceAll('\\', '/')
    .replace(/\/+$/, '');
const basename = (value) => pathOf(value).split('/').filter(Boolean).at(-1) || '未归类';
const beneath = (path, root) => root && (path === root || path.startsWith(root + '/'));
const recent = (thread) => Date.parse(thread.recencyAt || thread.updatedAt || '') || 0;

// Project identity takes precedence over path guesses. Path matching uses full
// segments so /app does not accidentally collect /apple or another worktree.
export function groupThreads(threads, projects = [], query = '') {
  const roots = new Map(),
    needle = query.trim().toLowerCase();
  const catalog = projects.map((p) => ({
    ...p,
    paths: [
      ...new Set(
        [p.path, ...(p.rootPaths || []), ...(p.roots || []).map((r) => (typeof r === 'string' ? r : r.path))]
          .filter(Boolean)
          .map(pathOf)
      ),
    ],
  }));
  const make = (key, label, path) => ({
    key,
    label,
    path,
    threads: [],
    children: new Map(),
    total: 0,
    recent: 0,
  });
  const seen = new Set();
  for (const thread of threads) {
    if (!thread.id || seen.has(thread.id) || thread.archived || thread.isSubagent) continue;
    seen.add(thread.id);
    const path = pathOf(thread.cwd);
    const explicit = thread.projectId != null;
    let project = explicit
      ? catalog.find((p) => [p.projectId, p.canonicalProjectId, p.id].includes(thread.projectId))
      : null;
    if (!project && !explicit && thread.membershipKnown !== true) {
      project = catalog
        .filter((p) => p.paths.some((root) => beneath(path, root)))
        .sort(
          (a, b) =>
            Math.max(...b.paths.filter((r) => beneath(path, r)).map((r) => r.length)) -
            Math.max(...a.paths.filter((r) => beneath(path, r)).map((r) => r.length))
        )[0];
    }
    const rootPath =
      project?.paths.filter((root) => beneath(path, root)).sort((a, b) => b.length - a.length)[0] ||
      project?.paths[0] ||
      path;
    const label = project?.label || project?.name || basename(rootPath);
    if (needle && !`${label} ${path} ${thread.title || ''}`.toLowerCase().includes(needle)) continue;
    const key = project
      ? `project:${project.projectId || project.canonicalProjectId || project.id || rootPath}`
      : explicit
        ? `project:${thread.projectId}`
        : `path:${path}`;
    let root = roots.get(key);
    if (!root) {
      root = make(key, label, rootPath);
      roots.set(key, root);
    }
    let target = root;
    const relative =
      project && beneath(path, rootPath)
        ? path.slice(rootPath.length).replace(/^\//, '')
        : project && path
          ? `其他目录/${basename(path)}`
          : '';
    for (const [index, segment] of relative.split('/').filter(Boolean).entries()) {
      const childKey = `${target.key}/${segment}${relative.startsWith('其他目录/') && index === 1 ? ':' + path : ''}`;
      if (!target.children.has(childKey)) target.children.set(childKey, make(childKey, segment, path));
      target = target.children.get(childKey);
    }
    target.threads.push(thread);
  }
  const finish = (root) => {
    root.threads.sort((a, b) => Number(!!b.isPinned) - Number(!!a.isPinned) || recent(b) - recent(a));
    root.children = [...root.children.values()]
      .map(finish)
      .sort((a, b) => b.recent - a.recent || a.label.localeCompare(b.label));
    root.total = root.threads.length + root.children.reduce((n, child) => n + child.total, 0);
    root.recent = Math.max(0, ...root.threads.map(recent), ...root.children.map((c) => c.recent));
    return root;
  };
  return [...roots.values()].map(finish).sort((a, b) => b.recent - a.recent || a.label.localeCompare(b.label));
}

export const reasoningLabels = {
  '': '跟随模型默认',
  none: '无',
  minimal: '最小',
  low: '低',
  medium: '中',
  high: '高',
  xhigh: '超高',
  max: '最高',
  ultra: 'Ultra',
};
export const permissionLabels = {
  '': '沿用电脑设置',
  unknown: '沿用电脑设置',
  custom: '自定义（电脑设置）',
  'read-only': '只读',
  auto: '自动（工作区）',
  'full-access': '完全访问',
};
export function settingsOf(thread = {}) {
  const value = thread.settings || {};
  return {
    model: value.model || thread.model || '',
    reasoningEffort:
      value.reasoningEffort !== undefined ? value.reasoningEffort : (thread.reasoningEffort ?? null),
    permissionMode: value.permissionMode || 'unknown',
  };
}
export function settingsPatch(before, after) {
  const result = {};
  if (after.model && before.model !== after.model) result.model = after.model;
  if (before.reasoningEffort !== after.reasoningEffort) result.reasoningEffort = after.reasoningEffort;
  if (
    before.permissionMode !== after.permissionMode &&
    ['read-only', 'auto', 'full-access'].includes(after.permissionMode)
  )
    result.permissionMode = after.permissionMode;
  return result;
}
export function sameSettings(a, b) {
  return (
    a?.model === b?.model &&
    a?.reasoningEffort === b?.reasoningEffort &&
    a?.permissionMode === b?.permissionMode
  );
}
export function settingsLabel(value) {
  return [
    value.model || '电脑模型',
    reasoningLabels[value.reasoningEffort || ''] || value.reasoningEffort,
    permissionLabels[value.permissionMode] || value.permissionMode,
  ].join(' · ');
}

export function recentConversations(tree) {
  const rows = [];
  function collect(branch, project) {
    for (const thread of branch.threads) rows.push({ thread, project });
    for (const child of branch.children) collect(child, project);
  }
  for (const root of tree) collect(root, root.label);
  return rows.sort(
    ({ thread: a }, { thread: b }) =>
      Number(b.status === 'active') - Number(a.status === 'active') ||
      Number(!!b.isPinned) - Number(!!a.isPinned) ||
      recent(b) - recent(a)
  );
}

export function answerPayload(fields) {
  if (!fields.length || fields.some(([, text]) => !text.trim())) throw Error('请先填写回答');
  return { response: { answers: Object.fromEntries(fields.map(([id, text]) => [id, { answers: [text] }])) } };
}

// The desktop normally pushes only the last page. Retain a contiguous prefix
// only when its boundary still occurs in the same conversation and stream.
export function mergeTimeline(previous, next) {
  if (
    !previous ||
    !next.history?.hasEarlier ||
    previous.thread.id !== next.thread.id ||
    previous.streamId !== next.streamId ||
    !next.messages?.length
  )
    return next;
  const start = previous.messages.findIndex((m) => m.key === next.messages[0].key);
  if (start <= 0) return next;
  const prefix = previous.messages.slice(0, start);
  const keys = new Set(next.messages.map((m) => m.key));
  if (prefix.some((m) => keys.has(m.key)) || prefix.length + next.messages.length > next.history.total)
    return next;
  return {
    ...next,
    messages: [...prefix, ...next.messages],
    history: { ...next.history, before: prefix[0].key, hasEarlier: previous.history?.hasEarlier ?? true },
  };
}

// Edits made while a send is in flight belong to the next message.
export function submittedDraft(current, sent) {
  return {
    text: current.revision === sent.revision ? '' : current.text,
    photos: current.photos.filter((photo) => !sent.photos.includes(photo)),
    revision: current.revision,
  };
}
