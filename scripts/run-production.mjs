import { readFileSync } from 'node:fs';
import { createRelay } from '../relay.mjs';

// TLS terminates at both the loopback listener and the public reverse proxy.
// This process has its own state; it does not share the site's database.
const relay = createRelay({
  adminToken: process.env.RELAY_ADMIN_TOKEN,
  dbPath: process.env.RELAY_DB,
  cert: readFileSync(process.env.TLS_CERT),
  key: readFileSync(process.env.TLS_KEY),
  trustedLoopbackProxy: true,
});
relay.server.listen(Number(process.env.PORT || 24448), '127.0.0.1', () => {
  console.log('Yituo remote relay ready on loopback');
});
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => relay.close().then(() => process.exit(0)));
}
