const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });
const MAX_FRAME = 2 * 1024 * 1024;
export function encode64(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}
export function decode64(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]*$/.test(value) || value.length > MAX_FRAME * 2) throw Error('加密数据无效');
  return Uint8Array.from(atob(value.replaceAll('-', '+').replaceAll('_', '/')), c => c.charCodeAt(0));
}
export const newSecret = () => encode64(crypto.getRandomValues(new Uint8Array(32)));
export function parsePairing(hash, now = Date.now()) {
  const pairing = JSON.parse(decoder.decode(decode64(hash.replace(/^#/, ''))));
  if (pairing.v !== 1 || !/^[A-Za-z0-9_-]{16,64}$/.test(pairing.hostId ?? '') ||
      !/^[A-Za-z0-9_-]{43}$/.test(pairing.key ?? '') || !/^[A-Za-z0-9_-]{43}$/.test(pairing.pairCode ?? '') ||
      !Number.isFinite(pairing.expiresAt) || pairing.expiresAt <= now) throw Error('二维码已过期或无效，请在电脑端刷新后再扫');
  return { v: 1, hostId: pairing.hostId, name: String(pairing.name || '我的电脑').slice(0, 80), key: pairing.key, pairCode: pairing.pairCode, expiresAt: pairing.expiresAt };
}
export class BrowserCipher {
  static async create(key, hostId) {
    if (!/^[A-Za-z0-9_-]{43}$/.test(key) || !/^[A-Za-z0-9_-]{16,64}$/.test(hostId)) throw Error('配对密钥无效');
    const source = await crypto.subtle.importKey('raw', decode64(key), 'HKDF', false, ['deriveKey']);
    const result = new BrowserCipher();
    result.hostId = hostId; result.sid = crypto.randomUUID(); result.seq = 0; result.received = new Map();
    for (const direction of ['mobile-to-desktop', 'desktop-to-mobile']) result[direction] = await crypto.subtle.deriveKey(
      { name: 'HKDF', hash: 'SHA-256', salt: encoder.encode(hostId), info: encoder.encode(`codex-pocket/v1/${direction}`) },
      source, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    return result;
  }
  aad(direction, sid, seq) { return encoder.encode(`codex-pocket/v1|${this.hostId}|${direction}|${sid}|${seq}`); }
  async encrypt(payload) {
    const seq = ++this.seq, iv = crypto.getRandomValues(new Uint8Array(12));
    const plaintext = encoder.encode(JSON.stringify(payload));
    if (plaintext.length > MAX_FRAME - 1040) throw Error('消息过长');
    const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: this.aad('mobile-to-desktop', this.sid, seq) }, this['mobile-to-desktop'], plaintext);
    return { v: 1, sid: this.sid, seq, iv: encode64(iv), data: encode64(new Uint8Array(data)) };
  }
  async decrypt(frame) {
    if (frame?.v !== 1 || typeof frame.sid !== 'string' || frame.sid.length > 64 || !Number.isSafeInteger(frame.seq) || frame.seq < 1 || (this.received.get(frame.sid) ?? 0) >= frame.seq) throw Error('加密消息已过期');
    const iv = decode64(frame.iv), data = decode64(frame.data);
    if (iv.length !== 12 || data.length < 16 || data.length > MAX_FRAME) throw Error('加密消息无效');
    const plaintext = await crypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData: this.aad('desktop-to-mobile', frame.sid, frame.seq) }, this['desktop-to-mobile'], data);
    const value = JSON.parse(decoder.decode(plaintext));
    this.received.set(frame.sid, frame.seq);
    if (this.received.size > 64) this.received.delete(this.received.keys().next().value);
    return value;
  }
}
