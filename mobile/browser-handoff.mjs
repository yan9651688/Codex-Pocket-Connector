import { parsePairing } from './crypto.mjs';

export const isWechat = userAgent => /MicroMessenger/i.test(String(userAgent || ''));

// A newly scanned WeChat link must not create a pairing request before the
// user chooses a browser. Existing, explicitly started sessions can resume.
export function entryRoute({ userAgent, hash = '', pendingPair, hasDevices = false, now = Date.now() }) {
  if (hash.length > 1) return isWechat(userAgent) ? 'guide' : 'pair';
  if (pendingPair?.deadline > now) return 'resume';
  if (hasDevices) return 'connect';
  return isWechat(userAgent) ? 'guide' : 'welcome';
}

export function browserLink(pageUrl, hash = '', now = Date.now()) {
  const url = new URL(pageUrl);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) throw Error('请使用 HTTPS 远控地址');
  if (hash.length > 1) parsePairing(hash, now);
  // Only the current origin is used. Pairing secrets stay in the fragment,
  // which is never sent to the web server as a path or query parameter.
  const mobilePath = url.pathname.match(/^(\/(?:[A-Za-z0-9_-]+\/)*mobile)(?:\/|$)/)?.[1] || '/mobile';
  const link = new URL(`${mobilePath}/`, url.origin);
  link.hash = hash;
  return link.href;
}
