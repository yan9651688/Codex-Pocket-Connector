import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { once } from 'node:events';
import WebSocket from 'ws';
import { createRelay } from '../relay.mjs';
import { CipherChannel, secret, digest } from '../protocol.mjs';
import { BrowserCipher, parsePairing, encode64 } from '../mobile/crypto.mjs';
import { StandaloneAdapter } from '../standalone-adapter.mjs';

test('browser WebCrypto interoperates with the desktop cipher and rejects replay, altered text and another computer', async () => {
  const key = secret(), host = secret().slice(0, 32);
  const browser = await BrowserCipher.create(key, host), desktop = new CipherChannel(key, host, 'desktop');
  const request = { type: 'request', text: '从手机继续原会话 ✨\n'.repeat(9000) };
  const encrypted = await browser.encrypt(request);
  assert.deepEqual(desktop.decrypt(encrypted), request);
  const response = desktop.encrypt({ text: '电脑已执行', id: 12 });
  assert.deepEqual(await browser.decrypt(response), { text: '电脑已执行', id: 12 });
  await assert.rejects(browser.decrypt(response), /过期/);
  const other = await BrowserCipher.create(key, secret().slice(0, 32));
  await assert.rejects(other.decrypt(desktop.encrypt({ value: true })));
  const tampered = desktop.encrypt({ text: 'value' }); tampered.data = 'x' + tampered.data.slice(1);
  await assert.rejects(browser.decrypt(tampered));
});

test('QR parsing accepts only a live scoped pairing and strips arbitrary URL fields', () => {
  const value = { v: 1, hostId: secret().slice(0, 32), key: secret(), pairCode: secret(), expiresAt: Date.now() + 10000, relay: 'https://evil.invalid', name: '<img src=x>' };
  const hash = encode64(new TextEncoder().encode(JSON.stringify(value)));
  assert.equal(parsePairing(hash).relay, undefined);
  assert.equal(parsePairing(hash).name, value.name);
  assert.throws(() => parsePairing(hash, value.expiresAt + 1), /过期/);
});

async function setup(t) {
  mkdirSync(resolve('.private/tests'), { recursive: true });
  const dir = mkdtempSync(resolve('.private/tests/web-'));
  const file = resolve(dir, 'relay.sqlite'), admin = secret(); let now = Date.now();
  const relay = createRelay({ adminToken: admin, dbPath: file, allowInsecureLocal: true, clock: () => now });
  await new Promise(r => relay.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${relay.server.address().port}`, sockets = [];
  const db = new DatabaseSync(file);
  db.prepare("INSERT INTO accounts(id,username,display_name,password_hash,role,status,reason,created_at,updated_at) VALUES('owner','owner','测试账号','','user','active','fixture',?,?)").run(now, now);
  const hostId = secret().slice(0, 32), desktopToken = secret(), pairCode = secret(), mobileToken = secret();
  async function post(path, body, { token, origin = base } = {}) {
    const r = await fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin, ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });
    return { status: r.status, body: await r.json() };
  }
  await post('/api/hosts', { hostId, desktopToken, pairCode, name: '测试电脑' }, { token: admin });
  db.prepare('INSERT INTO account_hosts VALUES(?,?)').run(hostId, 'owner');
  t.after(async () => { for (const socket of sockets) socket.terminate(); await relay.close(); db.close(); rmSync(dir, { recursive: true, force: true }); });
  const pair = () => post('/api/web/pair', { hostId, pairCode, mobileToken, name: '手机网页' });
  const approve = () => post('/api/pair/decision', { hostId, fingerprint: digest(mobileToken).slice(0, 12), accept: true }, { token: desktopToken });
  const ticket = () => post('/api/web/ticket', { hostId, mobileToken });
  function socket(ticketValue, origin = base) {
    const ws = new WebSocket(base.replace('http:', 'ws:') + '/web-relay', ['yituo-remote', `ticket.${ticketValue}`], { origin }); sockets.push(ws); return ws;
  }
  return { db, base, post, hostId, desktopToken, pairCode, mobileToken, pair, approve, ticket, socket, sockets, advance: amount => { now += amount; } };
}

test('web pairing requires QR possession, same origin and explicit desktop approval; tokens never use URLs', async t => {
  const f = await setup(t);
  assert.equal((await f.ticket()).status, 401);
  assert.equal((await f.post('/api/web/pair', { hostId: f.hostId, mobileToken: f.mobileToken, pairCode: secret() })).status, 401);
  assert.equal((await f.post('/api/web/pair', { hostId: f.hostId, mobileToken: f.mobileToken, pairCode: f.pairCode }, { origin: 'https://foreign.example' })).status, 403);
  assert.equal((await f.pair()).body.state, 'pending');
  assert.equal((await f.ticket()).status, 401);
  assert.equal((await f.approve()).status, 200);
  const value = (await f.ticket()).body.ticket;
  const ws = f.socket(value); await once(ws, 'open');
  assert.equal(ws.protocol, 'yituo-remote'); assert(!ws.url.includes(value));
  const replay = f.socket(value); replay.on('error', () => {});
  const [, response] = await once(replay, 'unexpected-response'); assert.equal(response.statusCode, 401); response.resume(); replay.terminate();
  const grant = f.db.prepare('SELECT * FROM web_device_grants').get();
  assert.equal(grant.mobile_hash, digest(f.mobileToken)); assert(!JSON.stringify(grant).includes(f.mobileToken));
});

test('browser transport routes encrypted frames into the same authenticated desktop connection', async t => {
  const f = await setup(t); await f.pair(); await f.approve();
  const desktop = new WebSocket(f.base.replace('http:', 'ws:') + '/relay', { headers: { Authorization: `Bearer ${f.desktopToken}`, 'X-Pocket-Host': f.hostId, 'X-Pocket-Role': 'desktop' } }); f.sockets.push(desktop); await once(desktop, 'open');
  const key = secret(), browserCipher = await BrowserCipher.create(key, f.hostId), desktopCipher = new CipherChannel(key, f.hostId, 'desktop');
  const mobile = f.socket((await f.ticket()).body.ticket); await once(mobile, 'open');
  const received = new Promise(resolve => desktop.on('message', raw => { const frame = JSON.parse(raw); if (frame.v === 1) resolve(frame); }));
  mobile.send(JSON.stringify(await browserCipher.encrypt({ action: 'message.send', args: { threadId: 'existing-chat', text: '继续原会话' } })));
  assert.equal(desktopCipher.decrypt(await received).args.threadId, 'existing-chat');
});

test('a pending scan cannot revoke the already approved browser', async t => {
  const f = await setup(t); await f.pair(); await f.approve();
  // Simulate a fresh display code without revoking the existing device.
  const replacementCode = secret(), replacementToken = secret();
  f.db.prepare('UPDATE hosts SET pair_hash=?,pair_expires=? WHERE id=?').run(digest(replacementCode), Date.now() + 60000, f.hostId);
  assert.equal((await f.post('/api/web/pair', { hostId: f.hostId, pairCode: replacementCode, mobileToken: replacementToken })).status, 200);
  assert.equal((await f.ticket()).status, 200);
  assert.equal((await f.post('/api/web/ticket', { hostId: f.hostId, mobileToken: replacementToken })).status, 401);
});

test('expired tickets, revoked pairings and changed computer ownership cannot reconnect', async t => {
  const f = await setup(t); await f.pair(); await f.approve();
  const value = (await f.ticket()).body.ticket; f.advance(31000);
  const ws = f.socket(value); ws.on('error', () => {});
  const [, response] = await once(ws, 'unexpected-response'); assert.equal(response.statusCode, 401); response.resume(); ws.terminate();
  f.db.prepare("UPDATE account_hosts SET user_id='someone-else' WHERE host_id=?").run(f.hostId);
  assert.equal((await f.ticket()).status, 403);
  f.db.prepare("UPDATE account_hosts SET user_id='owner' WHERE host_id=?").run(f.hostId);
  assert.equal((await f.ticket()).status, 200);
  await f.post('/api/pair/reset', { hostId: f.hostId, pairCode: secret() }, { token: f.desktopToken });
  assert.equal((await f.ticket()).status, 401);
});

test('mobile pages ship a same-origin CSP and no configuration or account secret', async t => {
  const f = await setup(t);
  for (const path of ['/mobile/', '/mobile/app.js', '/mobile/crypto.mjs', '/mobile/client.mjs', '/mobile/style.css']) {
    const response = await fetch(f.base + path); assert.equal(response.status, 200);
    assert.match(response.headers.get('content-security-policy'), /connect-src 'self'/);
    const body = await response.text(); assert(!body.includes(f.desktopToken)); assert(!body.includes(f.mobileToken));
  }
  assert.equal((await fetch(f.base + '/mobile/private.json')).status, 404);
});

test('remote mode continues the exact unopened desktop chat and never creates another chat', async () => {
  const adapter = new StandaloneAdapter({ desktopOnly: true }); let resumed;
  adapter.workspace.references = async () => []; adapter.desktopOwner = async () => null;
  adapter.resume = async id => { resumed = id; throw new Error('test ends at exact-thread resume'); };
  await assert.rejects(adapter.sendMessageLocked({ threadId: 'existing-chat', text: '测试' }), /exact-thread resume/);
  assert.equal(resumed, 'existing-chat');
  await assert.rejects(adapter.createThread({ text: 'new' }), /电脑 Codex/);
  adapter.close();
});

test('a waiting browser may cancel only its own pending scan, never an approved phone', async t => {
  const f = await setup(t);
  const cancel = (mobileToken = f.mobileToken, options) =>
    f.post('/api/web/pair/cancel', {hostId:f.hostId, mobileToken}, options);
  await f.pair();
  assert.equal((await cancel(secret())).status, 401);
  assert.equal((await cancel(f.mobileToken, {origin:'https://foreign.example'})).status, 403);
  assert.equal((await cancel()).body.cancelled, true);
  assert.equal((await f.approve()).status, 409);
  assert.equal((await f.ticket()).status, 401);
  await f.pair(); await f.approve();
  assert.equal((await cancel()).status, 409);
  f.advance(181000);
  assert.equal((await f.ticket()).status, 200);
});

test('unconfirmed web scans expire even if a browser goes away or repeats its request', async t => {
  const f=await setup(t);
  await f.pair(); f.advance(120000); await f.pair(); f.advance(61000);
  assert.equal((await f.approve()).status,409);
  assert.equal((await f.ticket()).status,401);
  assert.equal(f.db.prepare('SELECT pending_hash FROM hosts WHERE id=?').get(f.hostId).pending_hash,null);
  assert.equal((await f.pair()).status,200);
  f.advance(181000);
  assert.equal((await f.post('/api/web/pair',{hostId:f.hostId,pairCode:f.pairCode,mobileToken:secret()})).status,200);
  assert.equal((await f.approve()).status,409);
});
