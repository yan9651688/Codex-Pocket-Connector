import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { checkHost, checkSecret, digest, equalHash, secret } from './protocol.mjs';

const denied = (status, message) => Object.assign(new Error(message), { status });
const assets = new Map([
  ['/mobile/', ['index.html', 'text/html; charset=utf-8']],
  ['/mobile/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/mobile/crypto.mjs', ['crypto.mjs', 'text/javascript; charset=utf-8']],
  ['/mobile/client.mjs', ['client.mjs', 'text/javascript; charset=utf-8']],
  ['/mobile/workspace.mjs', ['workspace.mjs', 'text/javascript; charset=utf-8']],
  ['/mobile/browser-handoff.mjs', ['browser-handoff.mjs', 'text/javascript; charset=utf-8']],
  ['/mobile/style.css', ['style.css', 'text/css; charset=utf-8']],
  ['/mobile/manifest.webmanifest', ['manifest.webmanifest', 'application/manifest+json']],
]);

// A browser grant is scoped to one computer and created only after its owner
// approves the QR request on that computer. It is not an account session.
export class WebRemote {
  constructor({ db, accounts, getHost, notifyPair, notifyCancelled, clock = Date.now, tls = true }) {
    Object.assign(this, { db, accounts, getHost, notifyPair, notifyCancelled, clock, tls });
    this.tickets = new Map();
    db.exec(`CREATE TABLE IF NOT EXISTS web_device_grants (
      host_id TEXT NOT NULL, mobile_hash TEXT NOT NULL, owner_id TEXT NOT NULL,
      expires_at INTEGER NOT NULL, PRIMARY KEY(host_id, mobile_hash)
    )`);
  }
  origin(req) {
    const expected = `${this.tls ? 'https' : 'http'}://${req.headers.host}`;
    if (req.headers.origin !== expected) throw denied(403, '请从当前易拓远控页面操作');
    return expected;
  }
  serve(path, req, res) {
    if (!['GET', 'HEAD'].includes(req.method)) return false;
    if (path === '/mobile') {
      res.writeHead(302, { Location: './mobile/' }).end();
      return true;
    }
    const asset = assets.get(path);
    if (!asset && path !== '/mobile/logo.png') return false;
    const file =
      path === '/mobile/logo.png'
        ? new URL('./design/brand/codex-pocket-logo.png', import.meta.url)
        : new URL(`./mobile/${asset[0]}`, import.meta.url);
    const data = readFileSync(fileURLToPath(file));
    res.setHeader('Content-Type', asset?.[1] ?? 'image/png');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; manifest-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'"
    );
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    res.setHeader('Content-Length', data.length);
    res.end(req.method === 'HEAD' ? undefined : data);
    return true;
  }
  cancelPending(hostId, hash) {
    const { changes } = this.db
      .prepare('UPDATE hosts SET pending_hash=NULL,pending_name=NULL WHERE id=? AND pending_hash=?')
      .run(hostId, hash);
    if (!changes) return;
    this.db.prepare('DELETE FROM web_device_grants WHERE host_id=? AND mobile_hash=?').run(hostId, hash);
    this.notifyCancelled(hostId, hash.slice(0, 12));
  }
  // Pending scans get a short deadline. Only an explicit desktop confirmation
  // inside the relay transaction upgrades one to a reusable browser grant.
  expirePending(host) {
    if (!host?.pending_hash || host.mobile_hash === host.pending_hash) return false;
    const row = this.db
      .prepare('SELECT expires_at FROM web_device_grants WHERE host_id=? AND mobile_hash=?')
      .get(host.id, host.pending_hash);
    if (!row || (row.expires_at > this.clock() && host.pair_expires > this.clock())) return false;
    this.cancelPending(host.id, host.pending_hash);
    return true;
  }
  approvePending(host) {
    this.db
      .prepare('UPDATE web_device_grants SET expires_at=? WHERE host_id=? AND mobile_hash=?')
      .run(this.clock() + 90 * 86400_000, host.id, host.pending_hash);
  }
  grant(hostId, token, { pending = false } = {}) {
    if (!checkHost(hostId) || !checkSecret(token)) throw denied(401, '请重新扫描电脑上的二维码');
    const host = this.getHost(hostId),
      hash = digest(token);
    if (pending && host?.pending_hash === hash && this.expirePending(host))
      throw denied(401, '配对请求已过期，请重新扫码');
    const grant = this.db
      .prepare('SELECT * FROM web_device_grants WHERE host_id=? AND mobile_hash=?')
      .get(hostId, hash);
    const owner = this.accounts.assertHostAllowed(hostId) ?? '';
    if (
      !host ||
      !grant ||
      grant.owner_id !== owner ||
      grant.expires_at <= this.clock() ||
      !equalHash(grant.mobile_hash, hash)
    )
      throw denied(401, '此设备的连接授权已失效，请重新扫码');
    if (equalHash(host.mobile_hash, hash)) return { host, hash, state: 'approved' };
    if (pending && equalHash(host.pending_hash, hash)) return { host, hash, state: 'pending' };
    throw denied(401, '连接未被允许或已经撤销，请重新扫码');
  }
  handle(path, req, body) {
    if (!path.startsWith('/api/web/')) return null;
    const origin = this.origin(req);
    const { hostId, mobileToken } = body;
    if (path === '/api/web/pair') {
      if (!checkHost(hostId) || !checkSecret(body.pairCode) || !checkSecret(mobileToken))
        throw denied(400, '配对信息无效，请重新扫码');
      const host = this.getHost(hostId),
        owner = this.accounts.assertHostAllowed(hostId);
      // Anonymous preparations cannot acquire an account merely by scanning.
      if (!host || !owner) throw denied(403, '请先在电脑登录易拓账号并开启远控');
      if (
        !host.pair_hash ||
        !equalHash(host.pair_hash, digest(body.pairCode)) ||
        host.pair_expires <= this.clock()
      )
        throw denied(401, '二维码已过期，请在电脑上刷新');
      const hash = digest(mobileToken);
      if (host.mobile_hash === hash) throw denied(409, '这部手机已配对');
      if (host.pending_hash && !this.expirePending(host)) {
        if (!equalHash(host.pending_hash, hash)) throw denied(409, '已有设备等待电脑确认');
        this.grant(hostId, mobileToken, { pending: true });
        return { state: 'pending' };
      }
      const name = typeof body.name === 'string' ? body.name.trim().slice(0, 80) : '手机浏览器';
      this.db.exec('BEGIN IMMEDIATE');
      try {
        this.db
          .prepare('DELETE FROM web_device_grants WHERE host_id=? AND mobile_hash NOT IN (?,?)')
          .run(hostId, host.mobile_hash || '', hash);
        this.db
          .prepare('UPDATE hosts SET pending_hash=?,pending_name=? WHERE id=?')
          .run(hash, name || '手机浏览器', hostId);
        this.db
          .prepare('INSERT OR REPLACE INTO web_device_grants VALUES(?,?,?,?)')
          .run(hostId, hash, owner, Math.min(host.pair_expires, this.clock() + 180_000));
        this.db.exec('COMMIT');
      } catch (e) {
        this.db.exec('ROLLBACK');
        throw e;
      }
      this.notifyPair(hostId);
      return { state: 'pending' };
    }
    if (path === '/api/web/pair/cancel') {
      const result = this.grant(hostId, mobileToken, { pending: true });
      if (result.state !== 'pending') throw denied(409, '手机已连接，请在电脑上管理授权');
      this.cancelPending(hostId, result.hash);
      return { cancelled: true };
    }
    if (path === '/api/web/pair/status') {
      const result = this.grant(hostId, mobileToken, { pending: true });
      return { state: result.state, name: result.host.name };
    }
    if (path === '/api/web/ticket') {
      this.grant(hostId, mobileToken);
      for (const [key, value] of this.tickets) if (value.expires <= this.clock()) this.tickets.delete(key);
      if (this.tickets.size >= 4096) throw denied(429, '连接繁忙，请稍后重试');
      const ticket = secret();
      this.tickets.set(digest(ticket), { hostId, mobileToken, origin, expires: this.clock() + 30_000 });
      return { ticket };
    }
    throw denied(404, '页面不存在');
  }
  consume(req) {
    const origin = this.origin(req);
    const protocols = (req.headers['sec-websocket-protocol'] ?? '').split(',').map((s) => s.trim());
    if (protocols.length !== 2 || protocols[0] !== 'yituo-remote' || !protocols[1].startsWith('ticket.'))
      throw denied(401, '连接凭据无效');
    const token = protocols[1].slice(7),
      hash = digest(token);
    const ticket = this.tickets.get(hash);
    this.tickets.delete(hash);
    if (!checkSecret(token) || !ticket || ticket.expires <= this.clock() || ticket.origin !== origin)
      throw denied(401, '连接凭据已过期');
    this.grant(ticket.hostId, ticket.mobileToken);
    return ticket;
  }
}
