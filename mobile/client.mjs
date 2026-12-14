import { BrowserCipher } from './crypto.mjs';
export const remoteUrl = (path) => new URL(path.replace(/^\//, ''), new URL('../', import.meta.url));
const mutates = new Set([
  'message.send',
  'thread.create',
  'turn.stop',
  'approval.respond',
  'thread.settings.update',
]);
export async function post(path, body) {
  const response = await fetch(remoteUrl(path), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15000),
    credentials: 'omit',
    redirect: 'error',
  });
  const data = await response.json().catch(() => null);
  if (!data) throw Object.assign(Error('服务暂时不可用，请稍后重试'), { status: response.status });
  if (!response.ok) throw Object.assign(Error(data.error || '连接失败，请重试'), { status: response.status });
  return data;
}
export class RemoteClient extends EventTarget {
  constructor(pairing) {
    super();
    this.pairing = pairing;
    this.pending = new Map();
    this.closed = false;
    this.ready = false;
    this.retry = 0;
    this.sendQueue = Promise.resolve();
    this.receiveQueue = Promise.resolve();
  }
  emit(type, detail) {
    this.dispatchEvent(new CustomEvent(type, { detail }));
  }
  async connect({ manual = false } = {}) {
    if (this.closed || this.connecting || (this.paused && !manual)) return;
    if ([WebSocket.CONNECTING, WebSocket.CLOSING, WebSocket.OPEN].includes(this.socket?.readyState)) return;
    clearTimeout(this.retryTimer);
    this.paused = false;
    this.connecting = true;
    this.emit('status', { ready: false, text: '连接中' });
    try {
      const { ticket } = await post('/api/web/ticket', {
        hostId: this.pairing.hostId,
        mobileToken: this.pairing.mobileToken,
      });
      if (this.closed) return;
      this.cipher = await BrowserCipher.create(this.pairing.key, this.pairing.hostId);
      if (this.closed) return;
      this.channel = crypto.randomUUID();
      const url = remoteUrl('/web-relay');
      url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
      const socket = new WebSocket(url, ['yituo-remote', `ticket.${ticket}`]);
      this.socket = socket;
      this.receiveQueue = Promise.resolve();
      socket.onmessage = (event) => {
        this.receiveQueue = this.receiveQueue
          .then(() => this.receive(event.data, socket))
          .catch(() => {
            if (this.socket === socket) {
              this.emit('status', { ready: false, text: '连接校验失败，正在重连…' });
              socket.close();
            }
          });
      };
      socket.onopen = () => {
        if (this.socket !== socket || this.closed) return;
        this.send({ type: 'hello', sentAt: Date.now() }).catch(() => socket.close());
        clearInterval(this.heartbeat);
        this.lastSeen = Date.now();
        this.heartbeat = setInterval(() => {
          if (Date.now() - this.lastSeen > 50000) return socket.close();
          this.send({ type: 'ping', id: crypto.randomUUID() }).catch(() => socket.close());
        }, 15000);
      };
      socket.onerror = () => {};
      socket.onclose = (event) => {
        if (this.socket !== socket) return;
        this.ready = false;
        clearInterval(this.heartbeat);
        clearTimeout(this.wakeTimer);
        this.wakeTimer = null;
        this.wakeId = null;
        this.rejectPending();
        if (this.closed) return;
        if ([4001, 4003].includes(event.code)) {
          this.paused = true;
          this.emit('expired', '连接授权已失效，请重新扫码');
          return;
        }
        if (event.code === 4000) {
          this.paused = true;
          this.emit('status', { ready: false, text: '另一页面已连接，点此切回' });
          return;
        }
        this.emit('status', { ready: false, text: '正在重连' });
        this.schedule();
      };
    } catch (error) {
      if (this.closed) return;
      if (error.status === 401 && /授权已失效|已经撤销/.test(error.message)) {
        this.paused = true;
        this.emit('expired', error.message);
      } else if ([401, 403].includes(error.status)) {
        this.paused = true;
        this.emit('status', { ready: false, text: '暂时无法验证，点此重试' });
      } else {
        this.emit('status', { ready: false, text: error.status === 429 ? '连接繁忙，稍后重试' : '正在重连' });
        this.schedule();
      }
    } finally {
      this.connecting = false;
    }
  }
  schedule() {
    clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => this.connect(), Math.min(15000, 1000 * 2 ** this.retry++));
  }
  // A phone may suspend JS without closing the socket. Probe it on return
  // instead of waiting for an entire heartbeat interval or opening a second tab.
  resume(manual = false) {
    if (this.closed || (this.paused && !manual)) return;
    const socket = this.socket;
    if (socket?.readyState !== WebSocket.OPEN) return this.connect({ manual });
    if (this.wakeTimer) return;
    const id = crypto.randomUUID();
    this.wakeId = id;
    this.wakeTimer = setTimeout(() => {
      if (socket === this.socket) socket.close();
    }, 6000);
    this.send({ type: 'ping', id }).catch(() => socket.close());
  }
  send(value) {
    const socket = this.socket,
      cipher = this.cipher,
      channel = this.channel;
    const operation = this.sendQueue
      .catch(() => {})
      .then(async () => {
        if (this.closed || socket !== this.socket || socket?.readyState !== WebSocket.OPEN)
          throw Error('电脑连接已断开');
        const frame = await cipher.encrypt({ ...value, channel });
        if (value.type === 'request' && !this.pending.has(value.id)) return;
        if (socket !== this.socket || socket.readyState !== WebSocket.OPEN) throw Error('电脑连接已断开');
        socket.send(JSON.stringify(frame));
      });
    this.sendQueue = operation;
    return operation;
  }
  async receive(raw, socket) {
    if (socket !== this.socket || this.closed) return;
    const frame = JSON.parse(raw);
    if (frame.type === 'status') {
      this.lastSeen = Date.now();
      if (frame.peerOnline) await this.send({ type: 'hello', sentAt: Date.now() });
      else {
        this.ready = false;
        this.rejectPending();
        this.emit('status', { ready: false, text: '电脑离线' });
      }
      return;
    }
    const value = await this.cipher.decrypt(frame);
    if (this.closed || socket !== this.socket || value.channel !== this.channel) return;
    this.lastSeen = Date.now();
    if (value.type === 'hello' || value.type === 'pong') {
      const woke = value.type === 'pong' && value.id === this.wakeId;
      if (woke) {
        clearTimeout(this.wakeTimer);
        this.wakeTimer = null;
        this.wakeId = null;
      }
      this.retry = 0;
      const wasReady = this.ready;
      this.ready = !!value.desktopReady;
      this.emit('status', {
        ready: this.ready,
        text: this.ready ? '电脑已连接' : value.error || '正在连接桌面 Codex…',
      });
      if (this.ready && (!wasReady || woke)) this.emit('ready', value);
    } else if (value.type === 'response') {
      const pending = this.pending.get(value.id);
      if (!pending) return;
      this.pending.delete(value.id);
      clearTimeout(pending.timer);
      if (value.error)
        pending.reject(
          Object.assign(Error(value.error), { uncertain: !!value.uncertain, command: pending.command })
        );
      else pending.resolve(value.result);
    } else if (value.type === 'event') {
      if (value.event.type === 'desktop.ready' && !this.ready) {
        this.ready = true;
        this.emit('ready', value);
        this.emit('status', { ready: true, text: '电脑已连接' });
      }
      if (value.event.type === 'desktop.disconnected') {
        this.ready = false;
        this.rejectPending();
        this.emit('status', { ready: false, text: 'Codex 重连中' });
      }
      this.emit('event', value.event);
    }
  }
  request(action, args = {}, id = crypto.randomUUID()) {
    if (!this.ready) return Promise.reject(Error('请等待电脑连接完成'));
    if (this.pending.has(id)) return Promise.reject(Error('消息正在发送'));
    const command = { type: 'request', id, action, args, sentAt: Date.now() };
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(command.id);
        reject(
          Object.assign(
            Error(
              mutates.has(action)
                ? '尚未确认执行结果。请刷新对话核对，系统不会重复发送。'
                : '电脑响应超时，请重试'
            ),
            { uncertain: mutates.has(action), command }
          )
        );
      }, 30000);
      this.pending.set(command.id, { resolve, reject, timer, command });
      this.send(command).catch((error) => {
        clearTimeout(timer);
        this.pending.delete(command.id);
        reject(error);
      });
    });
  }
  rejectPending() {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(
        Object.assign(
          Error(
            mutates.has(pending.command.action)
              ? '连接中断，请先核对对话；消息不会自动重发。'
              : '电脑连接已断开'
          ),
          { uncertain: mutates.has(pending.command.action), command: pending.command }
        )
      );
    }
    this.pending.clear();
  }
  close() {
    this.closed = true;
    this.ready = false;
    clearTimeout(this.retryTimer);
    clearInterval(this.heartbeat);
    clearTimeout(this.wakeTimer);
    this.socket?.close();
    this.rejectPending();
  }
}

// Upload only on explicit send. Reusing a draft's upload ID lets the desktop
// verify the prefix after an interrupted transfer without resending a message.
export async function uploadImage(client, threadId, photo, signal, progress) {
  const { file, id: uploadId } = photo;
  const bytes = new Uint8Array(await file.arrayBuffer());
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  const sha256 = Array.from(hash, (b) => b.toString(16).padStart(2, '0')).join('');
  signal.throwIfAborted();
  const start = await client.request('image.upload.start', {
    uploadId,
    threadId,
    size: bytes.length,
    mime: file.type,
    sha256,
  });
  if (start.done) return uploadId;
  try {
    let offset = start.nextOffset;
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > bytes.length)
      throw Error('图片进度异常，请重新选择');
    while (offset < bytes.length) {
      signal.throwIfAborted();
      const end = Math.min(offset + 192 * 1024, bytes.length);
      let binary = '';
      for (let i = offset; i < end; i += 8192)
        binary += String.fromCharCode(...bytes.subarray(i, Math.min(i + 8192, end)));
      const part = await client.request('image.upload.chunk', { uploadId, offset, data: btoa(binary) });
      if (part.nextOffset !== end) throw Error('图片传输中断，请重试');
      offset = end;
      progress(offset);
    }
    signal.throwIfAborted();
    await client.request('image.upload.finish', { uploadId });
    return uploadId;
  } catch (error) {
    if (signal.aborted && client.ready)
      await client.request('image.upload.cancel', { uploadId }).catch(() => {});
    throw error;
  }
}
