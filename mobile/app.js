import { parsePairing, newSecret } from './crypto.mjs';
import { RemoteClient, post, uploadImage } from './client.mjs';
import {
  groupThreads,
  recentConversations,
  mergeTimeline,
  answerPayload,
  submittedDraft,
  reasoningLabels,
  permissionLabels,
  settingsOf,
  settingsPatch,
  sameSettings,
  settingsLabel,
} from './workspace.mjs';
import { browserLink, entryRoute } from './browser-handoff.mjs';

const $ = (id) => document.getElementById(id);
const storageKey = 'yituo-remote-devices-v1';
const pendingKey = 'yituo-remote-pending-v1';
const lastKey = 'yituo-remote-last';
const mobile = matchMedia('(max-width:760px)');
const reduced = matchMedia('(prefers-reduced-motion:reduce)');
const scroll = $('timeline'),
  field = $('message');
const drafts = new Map(),
  expanded = new Map(),
  counts = new Map();
let devices = [],
  client,
  selected = '',
  threads = [],
  snapshot,
  projects = [],
  models = [];
let readSerial = 0,
  view = 0,
  listSerial = 0,
  loadingList = false,
  listMode = 'recent',
  recentCount = 20;
let settingsBase,
  settingsBusy = false,
  settingsConflict = false,
  synced = false;
let stopping = false,
  loadingHistory = false,
  noticeTimer,
  pairTimer,
  pairSerial = 0,
  detailSerial = 0;
let lastSelection;
try {
  devices = JSON.parse(localStorage.getItem(storageKey) || '[]').filter(
    (d) =>
      /^[A-Za-z0-9_-]{16,64}$/.test(d.hostId) &&
      /^[A-Za-z0-9_-]{43}$/.test(d.key) &&
      /^[A-Za-z0-9_-]{43}$/.test(d.mobileToken)
  );
} catch {}
try {
  lastSelection = JSON.parse(sessionStorage.getItem(lastKey));
} catch {}

function saveDevices() {
  try {
    localStorage.setItem(storageKey, JSON.stringify(devices));
    return true;
  } catch {
    return false;
  }
}
function remember(thread = '') {
  lastSelection = { host: client.pairing.hostId, thread };
  try {
    sessionStorage.setItem(lastKey, JSON.stringify(lastSelection));
  } catch {}
}
function node(tag, className, text) {
  const result = document.createElement(tag);
  if (className) result.className = className;
  if (text !== undefined) result.textContent = text;
  return result;
}
function button(label, action, className = 'text-button') {
  const el = node('button', className, label);
  el.type = 'button';
  el.onclick = action;
  return el;
}
function notice(text = '', success = false, retry) {
  clearTimeout(noticeTimer);
  $('notice').hidden = !text;
  $('notice').querySelector('span').textContent = text;
  $('notice').classList.toggle('success', success);
  $('notice-action').textContent = retry ? '重试' : '关闭';
  $('notice-action').onclick = () => {
    notice();
    retry?.();
  };
  if (success) noticeTimer = setTimeout(() => notice(), 2200);
}
function loadState(text, retry) {
  const el = node('div', 'empty');
  el.append(node('p', '', text));
  if (retry) el.append(button('重新加载', retry));
  scroll.replaceChildren(el);
  $('jump').hidden = true;
}
function draftKey(id = selected) {
  return client.pairing.hostId + ':' + id;
}
function clearDrafts(host) {
  for (const [key, draft] of drafts)
    if (key.startsWith(host + ':')) {
      draft.controller?.abort();
      drafts.delete(key);
    }
}
function draft() {
  return selected ? drafts.get(draftKey()) : null;
}
function lock() {
  const d = draft();
  const online = !!client?.ready && synced && !!settingsBase;
  const dirty = settingsDirty();
  $('send').disabled =
    !d ||
    !online ||
    d.sending ||
    !!d.pending ||
    settingsBusy ||
    settingsConflict ||
    dirty ||
    (!field.value.trim() && !d.photos.length);
  $('stop').disabled = !online || stopping;
  $('stop').hidden = !snapshot?.thread.activeTurnId;
  $('stop').title = stopping ? '正在停止' : '停止任务';
  $('add-photo').disabled = !d || d.sending || !!d.pending || d.photos.length >= 4;
  $('settings-open').disabled = !settingsBase || !!d?.sending;
  $('setting-fields').disabled = !online || settingsBusy;
  $('settings-close').disabled = settingsBusy;
  $('settings-reload').disabled = settingsBusy || !client?.ready;
  const full =
    settingsDraft().permissionMode === 'full-access' && settingsBase?.permissionMode !== 'full-access';
  $('settings-save').disabled =
    !online || !dirty || settingsBusy || settingsConflict || (full && !$('full-access-confirm').checked);
  $('settings-save').textContent = settingsBusy ? '保存中…' : '保存设置';
  $('refresh-list').disabled = loadingList;
  for (const el of $('approvals').children) {
    el.querySelectorAll('button').forEach((b) => (b.disabled = !online || !!el.busy));
  }
  if (!d) return;
  const status = d.upload
    ? d.upload
    : d.sending
      ? '发送中…'
      : d.pending
        ? '送达待确认，不会自动重发'
        : !client?.ready
          ? '离线，可继续写草稿'
          : !synced
            ? '等待同步对话'
            : settingsConflict
              ? '设置已变化，请重新读取'
              : dirty
                ? '有未保存的设置'
                : d.failure || '';
  $('send-state').hidden = !status;
  $('send-state').querySelector('span').textContent = status;
  const action = $('check-send');
  action.hidden = !(d.upload || d.pending || (!d.sending && (d.failure || dirty || settingsConflict)));
  action.disabled = !!d.checking;
  action.textContent = d.upload
    ? '取消上传'
    : d.pending
      ? d.checking
        ? '核对中'
        : '核对结果'
      : dirty || settingsConflict
        ? '查看设置'
        : '关闭';
  field.placeholder = !client?.ready
    ? '离线，先写草稿'
    : snapshot?.thread.activeTurnId
      ? '补充要求…'
      : '发消息给 Codex';
}

function welcome(text, title = '手机远控') {
  $('browser-guide').hidden = $('workspace').hidden = true;
  $('welcome').hidden = false;
  $('welcome-title').textContent = title;
  $('welcome-description').textContent = text;
  $('back-to-devices').hidden = !devices.length;
  $('pair-progress').hidden = $('retry-pair').hidden = true;
  $('pair-code').hidden = $('cancel-pair').hidden = true;
  $('welcome-steps').hidden = $('show-browser-guide').hidden = title !== '手机远控';
}
function endPairing() {
  pairSerial++;
  clearTimeout(pairTimer);
  hash = '';
  pendingPair = null;
  $('browser-link').value = '';
  $('retry-pair').onclick = null;
  $('cancel-pair').onclick = null;
  $('pair-code').textContent = '';
  try {
    sessionStorage.removeItem(pendingKey);
  } catch {}
}
async function pair(hash, resume) {
  const serial = ++pairSerial;
  clearTimeout(pairTimer);
  let cancelling = false;
  const valid = () => serial === pairSerial && !cancelling;
  let values;
  try {
    values = parsePairing(hash);
  } catch {
    endPairing();
    welcome('请在电脑刷新二维码后重新扫码', '二维码无效');
    return;
  }
  const { hostId, pairCode, key } = values;
  const attempt = {
    hash,
    mobileToken: resume?.mobileToken || newSecret(),
    deadline: resume?.deadline || Date.now() + 180000,
    submitted: !!resume && resume.submitted !== false,
  };
  const save = () => {
    try {
      sessionStorage.setItem(pendingKey, JSON.stringify(attempt));
    } catch {}
  };
  welcome(values.name, '正在连接');
  $('back-to-devices').hidden = true;
  $('pair-progress').hidden = false;
  $('pair-status').textContent = '正在请求电脑确认';
  // The desktop receives the first twelve hex digits of the same digest.
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(attempt.mobileToken));
  if (!valid()) return;
  $('pair-code').textContent = String(new DataView(digest).getUint32(0) % 1000000).padStart(6, '0');
  async function cancel(timedOut = false) {
    if (!valid()) return;
    cancelling = true;
    clearTimeout(pairTimer);
    $('cancel-pair').disabled = true;
    $('pair-status').textContent = '正在取消…';
    try {
      if (attempt.submitted) await post('/api/web/pair/cancel', { hostId, mobileToken: attempt.mobileToken });
      endPairing();
      welcome('如需连接，请重新扫码', timedOut ? '等待超时' : '已取消配对');
    } catch {
      // A desktop approval may have arrived while cancellation was in flight.
      cancelling = false;
      if (!valid()) return;
      welcome('请在电脑上核对配对状态', '取消未确认');
      $('retry-pair').hidden = false;
      $('retry-pair').textContent = '核对状态';
      $('retry-pair').onclick = () => pair(hash, { ...attempt, deadline: Date.now() + 30000 });
    }
  }
  $('retry-pair').textContent = '重试连接';
  $('cancel-pair').disabled = false;
  $('cancel-pair').onclick = () => cancel();
  const platform = /iPhone|iPad/i.test(navigator.userAgent)
    ? 'iPhone / iPad 浏览器'
    : /Android/i.test(navigator.userAgent)
      ? '安卓手机浏览器'
      : '网页测试设备';
  const check = async () => {
    if (!valid()) return;
    try {
      if (Date.now() >= attempt.deadline) {
        return cancel(true);
      }
      if (!attempt.submitted) {
        save();
        await post('/api/web/pair', { hostId, pairCode, mobileToken: attempt.mobileToken, name: platform });
        if (!valid()) return;
        attempt.submitted = true;
        save();
      }
      $('welcome-title').textContent = '等待确认';
      $('pair-code').hidden = $('cancel-pair').hidden = false;
      $('pair-status').textContent = '核对数字后，在电脑上允许连接';
      const status = await post('/api/web/pair/status', { hostId, mobileToken: attempt.mobileToken });
      if (!valid()) return;
      if (status.state !== 'approved') {
        pairTimer = setTimeout(check, 1500);
        return;
      }
      endPairing();
      const device = { hostId, name: status.name || values.name, key, mobileToken: attempt.mobileToken };
      clearDrafts(hostId);
      devices = [...devices.filter((d) => d.hostId !== hostId), device];
      const saved = saveDevices();
      connectDevice(hostId, false);
      if (!saved) notice('仅本次连接有效，下次需重新扫码');
    } catch (error) {
      if (!valid()) return;
      if ([400, 401, 403, 409].includes(error.status)) {
        endPairing();
        welcome(error.message, '连接未完成');
        return;
      }
      welcome('请检查网络后重试', '连接中断');
      $('retry-pair').hidden = false;
      $('retry-pair').onclick = () => pair(hash, attempt);
    }
  };
  await check();
}

function drawer(open) {
  const visible = !mobile.matches || !selected || open;
  $('workspace').classList.toggle('choosing', !selected);
  $('sidebar').classList.toggle('open', visible);
  $('sidebar').inert = !visible;
  $('chat').inert = mobile.matches && visible;
  $('open-drawer').setAttribute('aria-expanded', String(visible));
  $('close-drawer').hidden = !selected;
  $('drawer-scrim').hidden = !mobile.matches || !selected || !visible;
  if (!visible && $('sidebar').contains(document.activeElement)) document.activeElement.blur();
  if (visible && mobile.matches && selected) $('close-drawer').focus({ preventScroll: true });
}
function setConnection(text, online = false) {
  for (const id of ['list-connection', 'reconnect']) {
    const control = $(id);
    control.classList.toggle('online', online);
    const retryLabel = text.includes('另一页面') ? '切回此页' : text === '连接中' ? '连接中' : '重连';
    control.querySelector('span').textContent = online ? '已连接' : retryLabel;
    control.title = online ? '刷新对话' : text;
    control.setAttribute('aria-label', online ? '已连接，刷新对话' : text + '，重新连接');
  }
  if (!online) {
    synced = false;
    if (selected) $('thread-meta').textContent = text;
    $('list-status').textContent = text;
    $('list-status').hidden = text === '连接中' || text === '正在重连';
  } else $('list-status').hidden = true;
  lock();
}
function resetView() {
  // A photo transfer can outlast a conversation switch. Only the original,
  // still-visible conversation may proceed from uploading to actual sending.
  if (draft()?.upload) draft().controller.abort();
  view++;
  readSerial++;
  detailSerial++;
  selected = '';
  snapshot = settingsBase = null;
  synced = settingsBusy = settingsConflict = loadingHistory = stopping = false;
  $('settings').close();
  $('detail-dialog').close();
  $('detail-text').textContent = '';
  $('settings-status').textContent = '仅对当前对话的后续任务生效';
  $('settings-status').className = '';
  $('settings-reload').hidden = $('full-access-notice').hidden = true;
  $('full-access-confirm').checked = false;
  $('approvals').replaceChildren();
  $('photos').replaceChildren();
  $('photos').hidden = true;
  $('thread-title').textContent = '选择对话';
  $('thread-meta').textContent = '';
  $('model-name').textContent = '同步中';
  $('permission').textContent = '';
  field.value = '';
  $('composer').hidden = true;
  loadState('选择一条对话继续');
  notice();
}
function removeDevice(text) {
  const host = client.pairing.hostId;
  client.close();
  resetView();
  client = null;
  clearDrafts(host);
  devices = devices.filter((d) => d.hostId !== host);
  saveDevices();
  threads = [];
  projects = [];
  models = [];
  $('threads').replaceChildren();
  lastSelection = null;
  try {
    sessionStorage.removeItem(lastKey);
  } catch {}
  if (devices.length) {
    connectDevice(devices[0].hostId);
    if (text) notice(text);
  } else welcome(text || '用手机相机扫描电脑上的二维码', text ? '需要重新扫码' : '手机远控');
}
function connectDevice(hostId, restore = true) {
  const device = devices.find((d) => d.hostId === hostId);
  if (!device) return;
  endPairing();
  client?.close();
  resetView();
  $('browser-guide').hidden = $('welcome').hidden = true;
  $('workspace').hidden = false;
  $('computer').replaceChildren(...devices.map((d) => new Option(d.name, d.hostId)));
  $('computer').value = hostId;
  $('computer').disabled = devices.length < 2;
  $('search').value = '';
  $('threads').scrollTop = 0;
  threads = [];
  projects = [];
  models = [];
  recentCount = 20;
  loadingList = false;
  listSerial++;
  const current = new RemoteClient(device);
  client = current;
  let restoreId = restore && lastSelection?.host === hostId ? lastSelection.thread : '';
  if (!restoreId) remember();
  drawer(true);
  setConnection('连接中');
  renderThreads();
  current.addEventListener('status', ({ detail }) => {
    if (client !== current) return;
    setConnection(detail.text, detail.ready);
    if (!detail.ready && !threads.length) renderThreads();
  });
  current.addEventListener('expired', () => {
    if (client === current) removeDevice('请在电脑点「更换手机」，再重新扫码');
  });
  current.addEventListener('ready', () => {
    if (client !== current) return;
    if (selected) {
      readThread(selected);
      checkReceipt(draft());
    }
    refreshList(restoreId);
    restoreId = '';
  });
  current.addEventListener('event', ({ detail }) => {
    if (client !== current || !current.ready) return;
    if (detail.type === 'thread.updated' && detail.threadId === selected) applySnapshot(detail.data);
    if (detail.type === 'threads.status') {
      const statuses = new Map((detail.threads || []).map((t) => [t.id || t.threadId, t.status]));
      let changed = false;
      for (const thread of threads) {
        const status = statuses.get(thread.id);
        if (status && status !== thread.status) {
          thread.status = status;
          changed = true;
        }
      }
      if (changed) renderThreads();
    }
  });
  current.connect();
}
async function refreshList(restoreId = '') {
  if (!client?.ready) {
    client?.resume(true);
    return;
  }
  const serial = ++listSerial,
    current = client;
  const valid = () => client === current && serial === listSerial;
  loadingList = true;
  $('list-status').hidden = true;
  lock();
  if (!threads.length) renderThreads();
  // Model metadata and project names can be slow. A usable list takes priority.
  current
    .request('projects.list')
    .then((result) => {
      if (!valid()) return;
      projects = result.projects || [];
      renderThreads();
    })
    .catch(() => {});
  current
    .request('models.list')
    .then((result) => {
      if (!valid()) return;
      models = result.models || [];
      if (settingsBase && !settingsDirty() && !settingsBusy) fillSettings(settingsBase);
    })
    .catch(() => {
      if (valid()) models = [];
    });
  try {
    const result = await current.request('threads.list');
    if (!valid()) return;
    threads = result.threads || [];
    if (!selected && restoreId) {
      const found = threads.find((t) => t.id === restoreId && !t.archived && !t.isSubagent);
      if (found) selectThread(found);
    }
  } catch (e) {
    if (valid()) {
      $('list-status').hidden = false;
      $('list-status').textContent = e.message;
    }
  } finally {
    if (valid()) {
      loadingList = false;
      renderThreads();
      lock();
    }
  }
}
function timeLabel(thread) {
  const time = new Date(thread.recencyAt || thread.updatedAt || '');
  if (Number.isNaN(time.getTime())) return '';
  const today = new Date();
  if (time.toDateString() === today.toDateString())
    return time.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
  today.setDate(today.getDate() - 1);
  if (time.toDateString() === today.toDateString()) return '昨天';
  return time.toLocaleDateString('zh-CN', { month: 'short', day: 'numeric' });
}
function threadRow(thread, project) {
  const el = button(
    '',
    () => selectThread(thread),
    'thread-button' + (selected === thread.id ? ' selected' : '')
  );
  el.title = thread.title || '未命名对话';
  el.setAttribute('aria-current', selected === thread.id ? 'page' : 'false');
  const meta = node('div', 'thread-sub');
  const state = drafts.get(draftKey(thread.id));
  if (state?.pending || state?.sending) meta.append(node('b', 'pending', state.pending ? '待确认' : '发送中'));
  else if (state?.text || state?.photos.length) meta.append(node('b', 'pending', '草稿'));
  if (thread.status === 'active') meta.append(node('b', '', '运行中'));
  else if (thread.isPinned) meta.append(node('b', '', '置顶'));
  if (project) meta.append(node('span', '', project));
  meta.append(node('time', '', timeLabel(thread)));
  el.append(node('strong', '', el.title), meta);
  return el;
}
function renderThreads() {
  const query = $('search').value.trim(),
    container = $('threads');
  const tree = groupThreads(threads, projects, query);
  const top = container.scrollTop;
  function renderBranch(branch, depth = 0) {
    const key = draftKey('folder:' + branch.key);
    const detail = node('details', 'folder');
    detail.open = !!query || (expanded.get(key) ?? (tree.length === 1 && depth === 0));
    const summary = node('summary');
    summary.title = branch.path || branch.label;
    summary.append(node('strong', '', branch.label), node('span', 'folder-count', String(branch.total)));
    detail.append(summary);
    detail.ontoggle = () => {
      if (detail.isConnected && !query) expanded.set(key, detail.open);
    };
    const content = node('div', 'folder-content');
    const count = counts.get(key) || 6;
    for (const thread of branch.threads.slice(0, count)) content.append(threadRow(thread));
    if (branch.threads.length > count)
      content.append(
        button('显示更多', () => {
          counts.set(key, count + 12);
          expanded.set(key, true);
          renderThreads();
        })
      );
    for (const child of branch.children) content.append(renderBranch(child, depth + 1));
    detail.append(content);
    return detail;
  }
  const content = document.createDocumentFragment();
  if (!tree.length) {
    const message = !client?.ready
      ? $('list-status').hidden
        ? $('list-status').textContent
        : ''
      : loadingList
        ? '同步对话中…'
        : query
          ? '没有匹配的对话'
          : !$('list-status').hidden
            ? '暂时无法读取对话'
            : '先在电脑上新建对话';
    const empty = node('div', 'empty');
    empty.append(node('p', '', message));
    if (!loadingList && client?.ready)
      empty.append(
        button(query ? '清空搜索' : '刷新对话', () => {
          if (query) {
            $('search').value = '';
            renderThreads();
          } else refreshList();
        })
      );
    content.append(empty);
  } else if (listMode === 'projects') {
    for (const branch of tree) content.append(renderBranch(branch));
  } else {
    const rows = recentConversations(tree);
    for (const { thread, project } of rows.slice(0, recentCount)) content.append(threadRow(thread, project));
    if (rows.length > recentCount)
      content.append(
        button('显示更多', () => {
          recentCount += 32;
          renderThreads();
        })
      );
  }
  container.replaceChildren(content);
  container.scrollTop = top;
}
function selectThread(thread) {
  drawer(false);
  if (selected === thread.id) {
    if (!synced) readThread(selected);
    return;
  }
  resetView();
  selected = thread.id;
  remember(selected);
  const key = draftKey();
  if (!drafts.has(key)) drafts.set(key, { text: '', photos: [], revision: 0 });
  $('thread-title').textContent = thread.title || '未命名对话';
  $('thread-meta').textContent = '同步中…';
  $('composer').hidden = false;
  field.value = draft().text;
  resizeField();
  renderPhotos();
  renderThreads();
  drawer(false);
  loadState('同步对话中…');
  lock();
  readThread(selected);
  checkReceipt(draft());
}
async function readThread(id) {
  if (!id || !client?.ready) return;
  const serial = ++readSerial,
    current = client;
  try {
    const value = await current.request('thread.read', { threadId: id, hostId: 'local' });
    if (serial !== readSerial || selected !== id || current !== client || !current.ready) return;
    if (value.thread?.id !== id) throw Error('对话已变化，请重新读取');
    applySnapshot(value);
    return snapshot;
  } catch (error) {
    if (serial !== readSerial || selected !== id || current !== client) return;
    const retry = () => readThread(id);
    if (!snapshot) loadState(error.message, retry);
    else notice(error.message, false, retry);
  }
}

let followingEnd = true;
function nearEnd() {
  return scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 64;
}
function jumpToEnd(smooth = false) {
  followingEnd = true;
  scroll.scrollTo({ top: scroll.scrollHeight, behavior: smooth && !reduced.matches ? 'smooth' : 'instant' });
  $('jump').hidden = true;
}
function updateJump(hasNew = false) {
  followingEnd = nearEnd();
  $('jump').hidden = followingEnd;
  if (hasNew || $('jump').hidden)
    $('jump').querySelector('span').textContent = hasNew ? '有新消息' : '回到最新';
}
$('jump').onclick = () => jumpToEnd(true);
scroll.onscroll = () => updateJump();
// Keep the last reply above the keyboard, notices and attachment previews.
// The old end position is lost by the time a viewport resize event arrives.
new ResizeObserver(() => {
  if (!selected || !snapshot || !scroll.clientHeight) return;
  if (followingEnd) jumpToEnd();
  else updateJump();
}).observe(scroll);
function applySnapshot(value, prepending = false) {
  if (value.thread?.id !== selected) return;
  const previous = snapshot;
  if (
    previous?.streamId === value.streamId &&
    Number.isInteger(previous?.revision) &&
    Number.isInteger(value.revision) &&
    (value.revision < previous.revision ||
      (value.revision === previous.revision && (value.queueRevision ?? 0) < (previous.queueRevision ?? 0)))
  )
    return;
  const follow = !previous || (!prepending && nearEnd());
  const anchor =
    !follow &&
    [...scroll.children].find((el) => el.message && el.offsetTop + el.offsetHeight > scroll.scrollTop);
  const offset = anchor ? anchor.offsetTop - scroll.scrollTop : 0;
  snapshot = mergeTimeline(previous, value);
  synced = true;
  syncSettings(settingsOf(value.thread));
  const running = !!value.thread.activeTurnId;
  const meta = running ? '运行中' : value.thread.lastTurnStatus === 'failed' ? '执行失败' : client.pairing.name;
  $('thread-meta').textContent = value.requests?.length ? '等待确认' : meta;
  const listed = threads.find((t) => t.id === selected);
  if (listed && listed.status !== value.thread.status && value.thread.status) {
    listed.status = value.thread.status;
    renderThreads();
  }
  const entries = new Map();
  for (const item of [...scroll.children]) {
    if (item.message) entries.set(item.message.key, item);
    else if (!item.classList.contains('load-earlier')) item.remove();
  }
  let earlier = scroll.querySelector('.load-earlier');
  if (snapshot.history?.hasEarlier) {
    if (!earlier) {
      earlier = button('加载更早消息', loadHistory, 'text-button load-earlier');
      scroll.prepend(earlier);
    }
    earlier.disabled = loadingHistory;
  } else earlier?.remove();
  let cursor = scroll.querySelector('.load-earlier')?.nextSibling || scroll.firstChild;
  if (cursor?.classList.contains('load-earlier')) cursor = null;
  let changed = false;
  for (const message of snapshot.messages || []) {
    const existing = entries.get(message.key);
    entries.delete(message.key);
    let row = existing;
    if (!row || row.message.role !== message.role) {
      row = renderMessage(message);
      if (existing) {
        if (cursor === existing) cursor = row;
        existing.replaceWith(row);
      }
      changed = true;
    } else {
      const old = row.message;
      if (
        old.text !== message.text ||
        old.title !== message.title ||
        old.command !== message.command ||
        old.textComplete !== message.textComplete ||
        old.attachments?.length !== message.attachments?.length
      ) {
        updateMessage(row, message);
        changed = true;
      }
    }
    row.message = message;
    if (cursor !== row) scroll.insertBefore(row, cursor);
    cursor = row.nextSibling;
  }
  for (const stale of entries.values()) stale.remove();
  if (!scroll.children.length) scroll.append(node('div', 'empty', '发送第一条消息'));
  renderApprovals(value.requests || []);
  lock();
  if (follow) jumpToEnd();
  else {
    if (anchor?.isConnected) scroll.scrollTop = anchor.offsetTop - offset;
    updateJump(changed && !prepending);
  }
}
async function loadHistory() {
  if (loadingHistory || !client.ready || !snapshot?.history?.hasEarlier) return;
  const { before } = snapshot.history,
    token = view;
  const control = scroll.querySelector('.load-earlier');
  loadingHistory = true;
  control.disabled = true;
  control.textContent = '加载中…';
  try {
    const page = await client.request('thread.history', { threadId: selected, before });
    if (view !== token || snapshot.history?.before !== before || page.thread.id !== selected) return;
    const known = new Set(snapshot.messages.map((m) => m.key));
    const prefix = page.messages.filter((m) => !known.has(m.key));
    if (!prefix.length) throw Error('历史有变化，请刷新对话');
    applySnapshot(
      {
        ...snapshot,
        history: { ...page.history, total: snapshot.history.total },
        messages: [...prefix, ...snapshot.messages],
      },
      true
    );
  } catch (error) {
    if (view === token) notice(error.message, false, loadHistory);
  } finally {
    if (view === token) {
      loadingHistory = false;
      control.disabled = false;
      control.textContent = '加载更早消息';
    }
  }
}
async function copyText(text, control, target) {
  const original = control.textContent;
  if (!text || control.disabled) return;
  control.disabled = true;
  try {
    await navigator.clipboard.writeText(text);
    control.textContent = '已复制';
  } catch {
    const range = document.createRange();
    range.selectNodeContents(target);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    control.textContent = '请长按复制';
  } finally {
    setTimeout(() => {
      control.textContent = original;
      control.disabled = false;
    }, 1600);
  }
}
function renderMessage(message) {
  const role = ['user', 'assistant', 'summary'].includes(message.role) ? message.role : 'tool';
  const row = node('article', 'message ' + role);
  if (role === 'assistant') {
    const label = node('div', 'message-label'),
      logo = node('img');
    logo.src = './logo.png';
    logo.alt = '';
    const copy = button('复制', () => copyText(row.message.text, copy, row.querySelector('.message-content')));
    label.append(logo, node('span', '', 'Codex'), copy);
    row.append(label);
  }
  if (role === 'assistant' || role === 'user') {
    row.append(node('div', 'message-content'));
  } else {
    const details = node('details');
    details.append(node('summary'), node('pre'));
    row.append(details);
  }
  row.append(button('查看全文', () => showFull(row.message), 'text-button more'));
  updateMessage(row, message);
  return row;
}
function updateMessage(row, message) {
  const text = row.querySelector('.message-content');
  if (text) {
    const photos = message.attachments?.length ? `[图片 × ${message.attachments.length}]` : '';
    text.textContent = [photos, message.text].filter(Boolean).join('\n');
    const copy = row.querySelector('.message-label button');
    if (copy) copy.hidden = !message.text || message.textComplete === false;
  } else {
    row.querySelector('summary').textContent = message.title || '执行记录';
    row.querySelector('pre').textContent = [message.command, message.text].filter(Boolean).join('\n\n');
  }
  row.querySelector('.more').hidden = message.textComplete !== false;
}
async function showFull(message) {
  const serial = ++detailSerial,
    id = selected,
    current = client;
  const dialog = $('detail-dialog'),
    text = $('detail-text');
  const valid = () => serial === detailSerial && dialog.open;
  text.textContent = '正在读取…';
  $('copy-detail').disabled = true;
  dialog.showModal();
  dialog.scrollTop = 0;
  try {
    let offset = 0,
      done = false;
    while (!done && offset < 4 * 1024 * 1024) {
      const page = await current.request('message.read', {
        threadId: id,
        messageKey: message.key,
        version: message.contentVersion,
        offset,
      });
      if (!valid()) return;
      if (!page.done && !(page.nextOffset > offset)) throw Error('内容已变化，请重新打开');
      if (offset === 0) text.textContent = '';
      text.append(document.createTextNode(page.text));
      offset = page.nextOffset;
      done = page.done;
    }
    if (!done) text.append('\n\n内容较长，请在电脑查看剩余部分。');
    else $('copy-detail').disabled = false;
  } catch (error) {
    if (valid()) text.textContent = error.message;
  }
}
$('close-detail').onclick = () => $('detail-dialog').close();
$('copy-detail').onclick = () => copyText($('detail-text').textContent, $('copy-detail'), $('detail-text'));

function settingsDraft() {
  return {
    model: $('setting-model').value,
    reasoningEffort: $('setting-effort').value || null,
    permissionMode: $('setting-permission').value,
  };
}
function settingsDirty() {
  return !!settingsBase && Object.keys(settingsPatch(settingsBase, settingsDraft())).length > 0;
}
function setOptions(select, options, value) {
  select.replaceChildren(
    ...options.map(([id, label, disabled]) => {
      const option = node('option', '', label);
      option.value = id;
      option.disabled = !!disabled;
      return option;
    })
  );
  select.value = value ?? '';
}
function fillEfforts(model, effort) {
  const available = models.find((m) => m.id === model)?.reasoningEfforts || [];
  const options = [['', reasoningLabels['']], ...available.map((id) => [id, reasoningLabels[id] || id])];
  if (effort && !available.includes(effort))
    options.push([effort, `${reasoningLabels[effort] || effort}（当前）`, true]);
  setOptions($('setting-effort'), options, effort);
}
function fillSettings(value) {
  const options = models.map((m) => [m.id, m.id]);
  if (!options.some(([id]) => id === value.model))
    options.unshift([value.model, value.model || '沿用电脑模型', true]);
  setOptions($('setting-model'), options, value.model);
  fillEfforts(value.model, value.reasoningEffort);
  const permissions = [
    ['read-only', permissionLabels['read-only']],
    ['auto', permissionLabels.auto],
    ['full-access', permissionLabels['full-access']],
  ];
  if (!permissions.some(([id]) => id === value.permissionMode))
    permissions.unshift([
      value.permissionMode,
      permissionLabels[value.permissionMode] || permissionLabels.custom,
      true,
    ]);
  setOptions($('setting-permission'), permissions, value.permissionMode);
  $('setting-model').disabled = !models.length;
}

function syncSettings(value) {
  const full = value.permissionMode === 'full-access';
  $('model-name').textContent = value.model || '电脑模型';
  $('permission').textContent = full
    ? '完全访问'
    : value.permissionMode === 'read-only'
      ? '只读'
      : value.permissionMode === 'auto'
        ? '工作区'
        : '随电脑';
  $('permission').classList.toggle('full', full);
  $('settings-open').setAttribute('aria-label', '会话设置，' + settingsLabel(value));
  if (settingsBusy) return;
  if (settingsConflict || settingsDirty()) {
    if (!sameSettings(value, settingsBase)) settingsWarning('电脑设置已变化，请重新读取');
    return;
  }
  if (!sameSettings(settingsBase, value)) {
    settingsBase = value;
    fillSettings(value);
    settingsChanged();
  }
}
function settingsWarning(message) {
  settingsConflict = true;
  $('settings-status').textContent = message;
  $('settings-status').className = 'warning';
  $('settings-reload').hidden = false;
  lock();
}
function settingsChanged() {
  $('full-access-notice').hidden = !(
    settingsDraft().permissionMode === 'full-access' && settingsBase?.permissionMode !== 'full-access'
  );
  if (!settingsConflict) {
    $('settings-status').textContent = !models.length ? '模型未加载，可重新读取' : '仅对当前对话的后续任务生效';
    $('settings-status').className = '';
    $('settings-reload').hidden = !!models.length;
  }
  lock();
}
$('settings-open').onclick = () => {
  settingsChanged();
  $('settings').showModal();
};
$('settings').oncancel = (event) => {
  if (settingsBusy) event.preventDefault();
};
$('settings-close').onclick = () => $('settings').close();
$('settings').onclose = () => {
  if (!snapshot || settingsBusy) return;
  if (!settingsConflict) {
    settingsBase = settingsOf(snapshot.thread);
    fillSettings(settingsBase);
    $('full-access-confirm').checked = false;
  }
  settingsChanged();
};
$('setting-model').onchange = () => {
  const effort = $('setting-effort').value;
  const supported = models.find((m) => m.id === $('setting-model').value)?.reasoningEfforts || [];
  fillEfforts($('setting-model').value, supported.includes(effort) ? effort : null);
  settingsChanged();
};
$('setting-effort').onchange = settingsChanged;
$('setting-permission').onchange = () => {
  $('full-access-confirm').checked = false;
  settingsChanged();
};
$('full-access-confirm').onchange = lock;
$('settings-reload').onclick = async () => {
  if (settingsBusy || !selected || !client.ready) return;
  const token = view;
  settingsBusy = true;
  lock();
  $('settings-status').textContent = '正在读取…';
  if (!models.length) refreshList();
  const value = await readThread(selected);
  if (token !== view) return;
  settingsBusy = false;
  if (!value) return settingsWarning('未能读取设置，请重试');
  settingsConflict = false;
  settingsBase = settingsOf(value.thread);
  $('full-access-confirm').checked = false;
  fillSettings(settingsBase);
  settingsChanged();
};
$('settings-save').onclick = async () => {
  if ($('settings-save').disabled) return;
  const token = view,
    patch = settingsPatch(settingsBase, settingsDraft());
  settingsBusy = true;
  $('settings-status').textContent = '正在核对设置…';
  lock();
  try {
    const result = await client.request('thread.settings.update', {
      threadId: selected,
      hostId: 'local',
      ...patch,
    });
    if (token !== view) return;
    if (!result.applied || !result.verified) throw Error('未确认生效，请重新读取');
    const latest = await readThread(selected);
    if (token !== view) return;
    if (!latest || Object.entries(patch).some(([key, value]) => settingsOf(latest.thread)[key] !== value))
      throw Error('设置与电脑不一致，请重新读取');
    settingsBase = settingsOf(latest.thread);
    settingsConflict = false;
    fillSettings(settingsBase);
    $('full-access-confirm').checked = false;
    $('settings').close();
    notice('设置已同步', true);
  } catch (error) {
    if (token === view) settingsWarning(error.uncertain ? '保存结果待确认，请重新读取' : error.message);
  } finally {
    if (token === view) {
      settingsBusy = false;
      lock();
    }
  }
};

function questionField(question) {
  const group = node('fieldset'),
    title = question.question || question.header || '请输入回答';
  group.append(node('legend', '', title));
  const options = question.options || [],
    name = crypto.randomUUID();
  const input = node('input');
  input.type = question.isSecret ? 'password' : 'text';
  input.maxLength = 20000;
  input.autocomplete = 'off';
  input.setAttribute('aria-label', title);
  input.placeholder = options.length ? '或填写其他回答' : '请输入回答';
  for (const option of options) {
    const label = node('label', 'choice'),
      radio = node('input'),
      caption = node('span', '', option.label);
    radio.type = 'radio';
    radio.name = name;
    radio.value = option.label;
    if (option.description) caption.append(node('small', '', option.description));
    radio.onchange = () => {
      input.value = '';
    };
    label.append(radio, caption);
    group.append(label);
  }
  input.oninput = () => {
    const radio = group.querySelector('input:checked');
    if (radio) radio.checked = false;
  };
  group.append(input);
  return { group, read: () => [question.id, group.querySelector('input:checked')?.value || input.value] };
}
function approvalCard(request) {
  const card = node('section', 'approval'),
    params = request.params || {},
    actions = node('div', 'actions');
  const token = view,
    id = selected;
  const errorText = node('p');
  errorText.setAttribute('role', 'alert');
  errorText.hidden = true;
  async function respond(payload) {
    if (card.busy || !synced || !client.ready || token !== view || !card.isConnected) return;
    card.busy = true;
    errorText.hidden = true;
    lock();
    try {
      const args = payload();
      await client.request('approval.respond', { threadId: id, requestId: request.id, ...args });
      if (token !== view) return;
      if (card.isConnected) card.replaceChildren(node('span', '', '已提交，等待电脑同步'));
      await readThread(id);
    } catch (error) {
      if (token !== view || !card.isConnected) return;
      card.busy = !!error.uncertain;
      errorText.textContent = error.uncertain ? '尚未确认，请刷新对话核对' : error.message;
      errorText.hidden = false;
      lock();
    }
  }
  if (request.method === 'item/tool/requestUserInput' && params.questions?.length) {
    const fields = params.questions.map(questionField);
    card.append(...fields.map((q) => q.group));
    actions.append(
      button('提交回答', () => respond(() => answerPayload(fields.map((f) => f.read()))), 'primary')
    );
  } else if (
    [
      'item/commandExecution/requestApproval',
      'item/fileChange/requestApproval',
      'item/permissions/requestApproval',
    ].includes(request.method)
  ) {
    card.append(node('strong', '', '需要确认'));
    const explain = params.reason || params.message;
    if (explain) card.append(node('p', '', explain));
    if (params.command) card.append(node('pre', '', params.command));
    if (params.cwd) card.append(node('p', '', params.cwd));
    if (params.permissions) card.append(node('pre', '', JSON.stringify(params.permissions, null, 2)));
    if (!explain && !params.command && !params.permissions) card.append(node('p', '', '请先在电脑核对请求'));
    const offered = params.availableDecisions || ['accept', 'decline'];
    for (const [decision, label] of [
      ['cancel', '取消'],
      ['decline', '拒绝'],
      ['accept', '允许本次'],
    ]) {
      if (!offered.includes(decision)) continue;
      actions.append(
        button(label, () => respond(() => ({ decision })), decision === 'accept' ? 'primary' : 'secondary')
      );
    }
  }
  if (!actions.childElementCount) card.append(node('p', '', '请在电脑处理此请求'));
  card.append(errorText, actions);
  return card;
}
function renderApprovals(requests) {
  // Keep partially answered questions intact when another request arrives.
  const box = $('approvals'),
    existing = new Map([...box.children].map((el) => [el.signature, el]));
  for (const [index, request] of requests.entries()) {
    const key = JSON.stringify([request.id, request.method, request.params]);
    const el = existing.get(key) || approvalCard(request);
    existing.delete(key);
    el.signature = key;
    if (box.children[index] !== el) box.insertBefore(el, box.children[index] || null);
  }
  for (const el of existing.values()) el.remove();
}

function resizeField() {
  const follow = nearEnd();
  field.style.height = 'auto';
  field.style.height = Math.max(28, field.scrollHeight) + 'px';
  if (follow) jumpToEnd();
}
function renderPhotos() {
  const current = draft(),
    photos = $('photos');
  photos.hidden = !current?.photos.length;
  photos.replaceChildren();
  for (const photo of current?.photos || []) {
    const el = node('div', 'photo'),
      image = node('img');
    image.alt = photo.file.name || '待发送图片';
    if (photo.preview) image.src = photo.preview;
    else {
      const reader = new FileReader();
      reader.onload = () => {
        if (el.isConnected) image.src = photo.preview = reader.result;
      };
      reader.readAsDataURL(photo.file);
    }
    const remove = button('×', () => {
      if (current.sending || current.pending) return;
      current.photos = current.photos.filter((p) => p !== photo);
      renderPhotos();
      lock();
    });
    remove.setAttribute('aria-label', '移除图片 ' + image.alt);
    remove.disabled = current.sending || !!current.pending;
    el.append(image, remove);
    photos.append(el);
  }
}
function addPhotos(files) {
  const d = draft();
  if (!d || d.sending || d.pending) return;
  for (const file of files) {
    if (d.photos.length >= 4) {
      notice('每条消息最多添加 4 张图片');
      break;
    }
    if (!['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(file.type)) {
      notice('请选择 PNG、JPEG、WebP 或 GIF 图片');
      continue;
    }
    if (file.size > 10 * 1024 * 1024 || file.size < 12) {
      notice('请选择不超过 10 MB 的有效图片');
      continue;
    }
    d.photos.push({ file, id: crypto.randomUUID() });
  }
  renderPhotos();
  lock();
}
$('add-photo').onclick = () => $('photo-input').click();
$('photo-input').onchange = (event) => {
  addPhotos(event.target.files);
  event.target.value = '';
};
field.onpaste = (event) => {
  const images = Array.from(event.clipboardData?.files || []).filter((f) => f.type.startsWith('image/'));
  if (images.length) {
    event.preventDefault();
    addPhotos(images);
  }
};
function delivered(d, sent) {
  const remaining = submittedDraft(d, sent);
  Object.assign(d, remaining, { pending: null, failure: '' });
  if (draft() !== d) return;
  if (field.value !== d.text) {
    field.value = d.text;
    resizeField();
  }
  if (settingsBase) readThread(selected);
}
function showDraftUpdate(d) {
  if (draft() === d) {
    renderPhotos();
    lock();
  }
  if (client && !client.closed) renderThreads();
}
async function checkReceipt(d, manual = false, retries = 4) {
  const pending = d.pending;
  if (!pending || d.checking || draft() !== d || !client?.ready) return;
  d.checking = true;
  lock();
  clearTimeout(d.receiptTimer);
  const { id, action, args } = pending.command;
  try {
    const receipt = await client.request('command.status', { id, action, args });
    if (d.pending !== pending) return;
    if (receipt.state === 'done') {
      delivered(d, pending.sent);
      if (draft() === d) notice('已确认送达', true);
    } else if (receipt.state === 'rejected') {
      d.pending = null;
      d.failure = receipt.error || '消息未发送，请重试';
    } else if (receipt.state === 'running') {
      if (manual && draft() === d) notice('电脑仍在处理中');
      if (retries > 0)
        d.receiptTimer = setTimeout(
          () => {
            if (d.pending === pending) checkReceipt(d, false, retries - 1);
          },
          1000 * (5 - retries)
        );
    } else if (manual && draft() === d) {
      if (receipt.state === 'not_found') {
        if (confirm('电脑暂无发送记录。解除等待并保留草稿？')) {
          d.retry = pending.command;
          d.pending = null;
        }
      } else if (confirm('请先核对电脑对话。再次发送可能重复执行，仍要解除等待并保留草稿吗？'))
        d.pending = null;
    }
  } catch {
    if (manual && draft() === d) notice('暂时无法核对，请稍后重试');
  } finally {
    d.checking = false;
    showDraftUpdate(d);
  }
}
$('check-send').onclick = () => {
  const d = draft();
  if (d.upload) {
    d.controller.abort();
    d.upload = '取消中…';
    lock();
  } else if (d.pending) {
    if (!client.ready) client.resume(true);
    else checkReceipt(d, true);
  } else if (settingsDirty() || settingsConflict) $('settings-open').click();
  else {
    d.failure = '';
    lock();
  }
};
$('composer').onsubmit = async (event) => {
  event.preventDefault();
  const d = draft();
  if (
    !d ||
    $('send').disabled ||
    !client.ready ||
    d.sending ||
    d.pending ||
    !synced ||
    settingsDirty() ||
    settingsBusy ||
    settingsConflict
  )
    return;
  const id = selected,
    current = client,
    token = view,
    originalSettings = settingsBase;
  const sent = { text: d.text, revision: d.revision, photos: [...d.photos] };
  const controller = new AbortController();
  d.controller = controller;
  d.sending = true;
  d.failure = '';
  notice();
  lock();
  renderPhotos();
  try {
    const args = {
      threadId: id,
      hostId: 'local',
      text: sent.text.trim(),
      expectedPermissionMode: originalSettings.permissionMode,
    };
    if (sent.photos.length) {
      args.imageUploadIds = [];
      const total = sent.photos.reduce((n, p) => n + p.file.size, 0);
      let uploaded = 0;
      const progress = (offset) => {
        d.upload = `上传中 ${Math.floor(((uploaded + offset) / total) * 100)}%`;
        if (draft() === d) lock();
      };
      progress(0);
      for (const photo of sent.photos) {
        const uploadId = await uploadImage(current, id, photo, controller.signal, progress);
        controller.signal.throwIfAborted();
        args.imageUploadIds.push(uploadId);
        uploaded += photo.file.size;
      }
      d.upload = '';
      if (current !== client || !current.ready || token !== view || !synced)
        throw Error('连接已变化，图片仍在草稿中');
      if (!sameSettings(originalSettings, settingsBase) || settingsConflict)
        throw Error('电脑设置已变化，请核对后再发送');
      lock();
    }
    // Only an explicit tap can retry. Reuse the original ledger identity if the
    // entire request is identical and the computer reported no record.
    const retryId = d.retry && JSON.stringify(d.retry.args) === JSON.stringify(args) ? d.retry.id : undefined;
    d.retry = null;
    await current.request('message.send', args, retryId);
    delivered(d, sent);
  } catch (error) {
    if (error.uncertain && error.command?.action === 'message.send') {
      d.pending = { command: error.command, sent };
      await checkReceipt(d);
    } else {
      d.failure = controller.signal.aborted ? '已取消，草稿已保留' : error.message;
      if (token === view && error.message.includes('电脑权限已变化')) {
        synced = false;
        await readThread(id);
      }
    }
  } finally {
    d.controller = null;
    d.sending = false;
    d.upload = '';
    showDraftUpdate(d);
  }
};
$('stop').onclick = async () => {
  const turnId = snapshot?.thread.activeTurnId,
    token = view;
  if (!turnId || stopping || !synced || !client.ready) return;
  stopping = true;
  lock();
  try {
    await client.request('turn.stop', { threadId: selected, turnId });
    if (token === view) {
      notice('已请求停止', true);
      await readThread(selected);
    }
  } catch (error) {
    if (token === view) notice(error.message);
  } finally {
    if (token === view) {
      stopping = false;
      lock();
    }
  }
};
field.oninput = () => {
  const d = draft();
  if (!d) return;
  d.text = field.value;
  d.revision++;
  d.failure = '';
  resizeField();
  lock();
};
field.onkeydown = (e) => {
  if (!e.isComposing && e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
    e.preventDefault();
    $('composer').requestSubmit();
  }
};
function switchList(mode) {
  listMode = mode;
  recentCount = 20;
  for (const id of ['projects', 'recent']) $(id).setAttribute('aria-pressed', String(mode === id));
  $('threads').scrollTop = 0;
  renderThreads();
}
$('recent').onclick = () => switchList('recent');
$('projects').onclick = () => switchList('projects');
$('search').oninput = () => switchList(listMode);
$('computer').onchange = () => connectDevice($('computer').value);
$('refresh-list').onclick = () => refreshList();
$('reconnect').onclick = $('list-connection').onclick = () => {
  if (client.ready) {
    refreshList();
    if (selected) readThread(selected);
  } else client.resume(true);
};
$('open-drawer').onclick = () => {
  renderThreads();
  drawer(true);
};
$('close-drawer').onclick = $('drawer-scrim').onclick = () => {
  drawer(false);
  $('open-drawer').focus();
};
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !$('drawer-scrim').hidden && !$('search').value) $('close-drawer').click();
});
mobile.addEventListener('change', () => drawer(false));
function fitViewport() {
  const follow = nearEnd();
  const vp = window.visualViewport;
  if (!vp || vp.scale !== 1) return;
  $('workspace').style.setProperty('--viewport', Math.round(vp.height) + 'px');
  if (follow && selected) jumpToEnd();
}
window.visualViewport?.addEventListener('resize', fitViewport);
fitViewport();
$('forget').onclick = () => {
  if (confirm('从此浏览器移除「' + client.pairing.name + '」？草稿会清空，再次连接需扫码。')) removeDevice();
};
$('back-to-devices').onclick = () => {
  if (devices.length) connectDevice(devices[0].hostId);
};
window.addEventListener('online', () => client?.resume());
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) client?.resume();
});
window.addEventListener('pageshow', (event) => {
  if (event.persisted) client?.resume();
});

let hash = location.hash;
let pendingPair;
try {
  pendingPair = JSON.parse(sessionStorage.getItem(pendingKey) || 'null');
} catch {}
function startCurrentBrowser() {
  $('browser-guide').hidden = true;
  history.replaceState(null, '', location.pathname);
  if (!globalThis.crypto?.subtle) welcome('请用 Safari 或 Chrome 打开安全链接', '浏览器不支持');
  else if (hash.length > 1) pair(hash);
  else if (pendingPair?.deadline > Date.now()) pair(pendingPair.hash, pendingPair);
  else if (devices.length)
    connectDevice(devices.find((d) => d.hostId === lastSelection?.host)?.hostId || devices[0].hostId);
  else welcome('用手机相机扫描电脑上的二维码');
}
function showBrowserGuide() {
  $('welcome').hidden = $('workspace').hidden = true;
  $('browser-guide').hidden = false;
  $('continue-current-browser').disabled = false;
  try {
    const link = browserLink(location.href, hash);
    $('browser-link').value = link;
    $('copy-browser-link').disabled = false;
    if (hash.length <= 1) $('browser-copy-status').textContent = '请用手机相机重扫电脑二维码';
  } catch (error) {
    $('browser-link').value = '';
    $('copy-browser-link').disabled = true;
    $('browser-copy-status').textContent = '请刷新电脑二维码后重新扫码';
    $('continue-current-browser').disabled = true;
  }
}
$('show-browser-guide').onclick = showBrowserGuide;
$('continue-current-browser').onclick = startCurrentBrowser;
$('copy-browser-link').onclick = async () => {
  try {
    await navigator.clipboard.writeText(browserLink(location.href, hash));
    $('browser-copy-status').textContent = '已复制，请粘贴到手机浏览器';
  } catch {
    try {
      browserLink(location.href, hash);
    } catch {
      $('browser-copy-status').textContent = '二维码已过期，请刷新后重扫';
      return;
    }
    $('browser-link').focus();
    $('browser-link').select();
    $('browser-copy-status').textContent = '请长按选中的链接复制';
  }
};
function routeEntry() {
  if (
    entryRoute({ userAgent: navigator.userAgent, hash, pendingPair, hasDevices: devices.length > 0 }) ===
    'guide'
  )
    showBrowserGuide();
  else startCurrentBrowser();
}
window.addEventListener('hashchange', () => {
  // A second scan after cancellation can reuse the original browser tab.
  if (location.hash.length < 2 || !$('workspace').hidden || !$('pair-progress').hidden) return;
  hash = location.hash;
  routeEntry();
});
routeEntry();
