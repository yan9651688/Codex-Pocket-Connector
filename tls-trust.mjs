import tls from 'node:tls';
import { createHash, X509Certificate } from 'node:crypto';

export function relayUrl(config, path) {
  if (!path.startsWith('/') || path.startsWith('//')) throw Error('中继路径无效');
  if (config.mode === 'lan') return new URL(path, `https://127.0.0.1:${config.lanPort}`);
  return new URL(`${config.basePath || ''}${path}`, config.relay);
}

// Preserve legacy profile IDs while separating same-origin services.
export function relayIdentity(config) {
  const legacy = `${config.relay}|${config.pin}`;
  return config.basePath || config.tlsTrust ? `${legacy}|${config.basePath || ''}|${config.tlsTrust || 'pinned'}` : legacy;
}

// Public production services use normal CA + hostname verification, so
// certificate renewals do not require every installed client to be updated.
export function pinnedTls(config) {
  if (config.tlsTrust === 'system' && config.mode !== 'lan') return { rejectUnauthorized: true, checkServerIdentity: tls.checkServerIdentity };
  const expected = config.pin || new X509Certificate(config.caCert).fingerprint256.replaceAll(':', '').toLowerCase();
  return {
    ca: [...tls.rootCertificates, config.caCert],
    checkServerIdentity(host, cert) {
      const error = tls.checkServerIdentity(host, cert);
      if (error) return error;
      if (createHash('sha256').update(cert.raw).digest('hex') !== expected) return new Error('连接服务器证书不匹配');
    },
  };
}
