import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './support/connector-fixture.mjs';
import { validateDefaults, Enrollment, readJson } from '../connector-core.mjs';
import { relayUrl, relayIdentity } from '../tls-trust.mjs';
import { verifyRelay } from '../relay-profiles.mjs';
import { browserLink } from '../mobile/browser-handoff.mjs';
import https from 'node:https';

test('production endpoint preserves namespace and uses strict public TLS', async t => {
  const config = validateDefaults({relay:'https://www.yituohub.si',basePath:'/pocket',tlsTrust:'system'});
  assert.equal(relayUrl(config,'/api/account/me').href,'https://www.yituohub.si/pocket/api/account/me');
  assert.equal(browserLink('https://www.yituohub.si/pocket/mobile/?discard=1'),'https://www.yituohub.si/pocket/mobile/');
  for (const basePath of ['//evil.test','/../api','/pocket/','/pocket?x','/%2e%2e',4]) assert.throws(()=>validateDefaults({...config,basePath}));
  assert.notEqual(relayIdentity(config),relayIdentity({...config,basePath:'/another'}));
  const f=await fixture(); t.after(()=>f.close());
  await assert.rejects(verifyRelay({...f.defaults,tlsTrust:'system'}), /self.signed|certificate/i);
  assert.equal((await verifyRelay(f.defaults)).relay,f.defaults.relay);
});

test('namespaced enrollment sends all requests through the configured prefix', async t => {
  const f=await fixture(); t.after(()=>f.close());
  const seen=[];
  // The injected transport observes the public URL and emulates prefix stripping.
  const defaults={...f.defaults,basePath:'/pocket'};
  const paths=f.paths('production-prefix');
  const enrollment=new Enrollment({paths,defaults,request:(config,path,body,token)=>{
    seen.push(relayUrl(config,path).pathname); return f.call(path,body,token ?? config.desktopToken);
  }});
  await enrollment.prepare({name:'production endpoint test'});
  assert.equal(readJson(paths.config).basePath,'/pocket');
  assert.deepEqual(seen,['/pocket/api/desktop/prepare','/pocket/api/hosts/status']);
});

test('proxy rate limits separate clients only when loopback trust is explicitly enabled', async t => {
  for (const trustedLoopbackProxy of [true, false]) {
    const f = await fixture({trustedLoopbackProxy}); t.after(()=>f.close());
    const agent = new https.Agent({ca:f.defaults.caCert,keepAlive:true}); t.after(()=>agent.destroy());
    const get = ip => new Promise((resolve,reject)=>{
      https.get(f.defaults.relay+'/healthz',{agent,headers:{'X-Real-IP':ip}},res=>{res.resume();res.on('end',()=>resolve(res.statusCode));}).on('error',reject);
    });
    for(let i=0;i<120;i++) assert.equal(await get('192.0.2.10'),200);
    assert.equal(await get('192.0.2.10'),429);
    assert.equal(await get('192.0.2.11'),trustedLoopbackProxy ? 200 : 429);
    assert.equal(await get('192.0.2.12, 203.0.113.1'),trustedLoopbackProxy ? 200 : 429);
  }
});
