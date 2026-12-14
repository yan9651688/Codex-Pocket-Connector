import test from 'node:test';
import assert from 'node:assert/strict';
import {browserLink, entryRoute, isWechat} from '../mobile/browser-handoff.mjs';
import {parsePairing} from '../mobile/crypto.mjs';

const now=1700000000000;
const pairing={v:1,hostId:'computer_123456789',name:'易拓测试电脑',key:'a'.repeat(43),pairCode:'b'.repeat(43),expiresAt:now+600000};
const hash='#'+Buffer.from(JSON.stringify(pairing)).toString('base64url');

test('a new WeChat QR stops before pairing, even if an older browser device or pending pair exists',()=>{
  assert(isWechat('Mozilla/5.0 (iPhone) MicroMessenger/8.0.60'));
  assert.equal(entryRoute({userAgent:'Android MicroMessenger/8.0',hash,pendingPair:{deadline:now+10},hasDevices:true,now}),'guide');
  assert.equal(entryRoute({userAgent:'Safari',hash,now}),'pair');
  assert.equal(entryRoute({userAgent:'MicroMessenger',now}),'guide');
});

test('existing deliberately paired WeChat sessions keep working; expired pending sessions do not resume',()=>{
  assert.equal(entryRoute({userAgent:'MicroMessenger',pendingPair:{deadline:now+1},hasDevices:true,now}),'resume');
  assert.equal(entryRoute({userAgent:'MicroMessenger',pendingPair:{deadline:now-1},hasDevices:true,now}),'connect');
  assert.equal(entryRoute({userAgent:'Chrome',pendingPair:{deadline:now-1},now}),'welcome');
});

test('browser handoff preserves the entire QR secret exclusively in the URL fragment',()=>{
  const link=new URL(browserLink('https://remote.example/mobile/?unrelated=value',hash,now));
  assert.equal(link.origin,'https://remote.example');assert.equal(link.pathname,'/mobile/');assert.equal(link.search,'');
  assert.equal(link.hash,hash);assert.deepEqual(parsePairing(link.hash,now),pairing);
  assert(!`${link.origin}${link.pathname}${link.search}`.includes(pairing.key));
  assert.equal(browserLink('http://127.0.0.1:9876/mobile/',hash,now).includes(hash),true);
});

test('expired and malformed QR codes cannot be copied as usable pairing links',()=>{
  assert.throws(()=>browserLink('https://remote.example',hash,now+600001),/过期/);
  assert.throws(()=>browserLink('https://remote.example','#invalid',now));
  assert.throws(()=>browserLink('http://remote.example',hash,now),/HTTPS/);
  assert.equal(browserLink('https://remote.example/mobile/?unused=1','',now),'https://remote.example/mobile/');
});
