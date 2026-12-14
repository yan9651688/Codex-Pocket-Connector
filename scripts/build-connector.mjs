import { PRODUCT_VERSION, BUILD_NUMBER, versionParts } from '../version.mjs';
import { cpSync, existsSync, readFileSync, writeFileSync, mkdirSync, chmodSync, lstatSync, renameSync, symlinkSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { validateDefaults } from '../connector-core.mjs';
import { validateUpdateConfig } from '../updates.mjs';
import { releaseDirectory, releaseName, prunePlatformReleases } from './release-layout.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const arg = (key, fallback) => args.includes(key) ? args[args.indexOf(key) + 1] : fallback;
const out = resolve(arg('--out', releaseDirectory('mac')));
const stage = resolve(root, '.private', `connector-build-${Date.now()}`);
const appName = '易拓 AI.app', app = resolve(stage, 'payload/Applications', appName), resources = resolve(app, 'Contents/Resources'), bundle = resolve(resources, 'connector');
const version = PRODUCT_VERSION;
function run(cmd, argv) { const result = spawnSync(cmd, argv, { encoding: 'utf8' }); if (result.status !== 0) throw new Error(`${cmd}: ${result.stderr || result.error || result.stdout}`); }
try {
  if (process.platform !== 'darwin') throw new Error('电脑安装包需要在 macOS 构建');
  if (process.arch !== 'arm64') throw new Error('当前 Mac 安装包面向 Apple 芯片，请在 arm64 环境构建');
  const defaults = validateDefaults(JSON.parse(readFileSync(arg('--config', resolve(root, 'connector-defaults.json')), 'utf8')));
  mkdirSync(bundle, { recursive: true }); mkdirSync(resolve(app, 'Contents/MacOS'), { recursive: true }); mkdirSync(out, { recursive: true });
  const files = ['tls-trust.mjs', 'yituo-account.mjs', 'yituo-provider.mjs', 'updates.mjs', 'file-links.mjs', 'artifact-web-server.mjs', 'version.mjs', 'pocket-scheduler.mjs', 'extensions-tools.mjs', 'workspace-tools.mjs', 'file-uploads.mjs', 'approvals.mjs', 'image-uploads.mjs', 'relay-profiles.mjs', 'companion.mjs', 'connector.mjs', 'connector-core.mjs', 'connector-runtime.mjs', 'app-server-client.mjs', 'codex-installation.mjs', 'standalone-adapter.mjs', 'desktop-runtime.mjs', 'desktop-owner-bridge.mjs', 'platform.mjs', 'lan.mjs', 'relay.mjs', 'accounts.mjs', 'contacts.mjs', 'contact-defaults.json', 'desktop-adapter.mjs', 'history.mjs', 'protocol.mjs', 'relay-connection.mjs', 'preview-tunnel.mjs', 'manager.html', 'connector.html', 'package.json', 'package-lock.json', 'LICENSE', 'THIRD_PARTY_NOTICES.md'];
  for (const file of files) cpSync(resolve(root, file), resolve(bundle, file));
  for (const file of ['desktop-profile.mjs', 'web-remote.mjs', 'remote-connector.html']) cpSync(resolve(root, file), resolve(bundle, file));
  cpSync(resolve(root, 'mobile'), resolve(bundle, 'mobile'), { recursive: true });
  const runtime = resolve(bundle, 'runtime'); mkdirSync(runtime, { recursive: true });
  cpSync(process.execPath, resolve(runtime, 'node'));
  cpSync(resolve(dirname(process.execPath), '../LICENSE'), resolve(runtime, 'NODE-LICENSE'));
  chmodSync(resolve(runtime, 'node'), 0o755);
  run('/usr/bin/codesign', ['--force', '--sign', '-', resolve(runtime, 'node')]);
  for (const file of ['desktop-service.mjs', 'find-codex-node.sh', 'connect-installed.command']) {
    mkdirSync(resolve(bundle, 'scripts'), { recursive: true }); cpSync(resolve(root, 'scripts', file), resolve(bundle, 'scripts', file)); chmodSync(resolve(bundle, 'scripts', file), 0o755);
  }
  mkdirSync(resolve(bundle, 'design/brand'), { recursive: true });
  cpSync(resolve(root, 'android/app/src/main/res/drawable-nodpi/codex_mark.png'), resolve(bundle, 'design/brand/codex-pocket-logo.png'));
  // Only production dependencies from the lockfile; never copy task private state.
  const lock = JSON.parse(readFileSync(resolve(root, 'package-lock.json'), 'utf8'));
  for (const [path, info] of Object.entries(lock.packages)) {
    if (!path.startsWith('node_modules/') || info.dev) continue;
    cpSync(resolve(root, path), resolve(bundle, path), { recursive: true, filter: source => !source.includes('/.bin/') });
  }
  writeFileSync(resolve(bundle, 'connector-defaults.json'), JSON.stringify(defaults, null, 2));
  // The remote-control UI updates through the website. Never bundle a legacy
  // test update feed implicitly; an update feed must be selected explicitly.
  const updateConfig = arg('--updates-config', null);
  if (updateConfig) {
    const updates = validateUpdateConfig(JSON.parse(readFileSync(updateConfig, 'utf8')));
    writeFileSync(resolve(bundle, 'update-defaults.json'), JSON.stringify(updates, null, 2));
  }
  // A real AppKit event loop is required by LaunchServices. A long-running
  // shell executable can open a browser yet still be reported as unresponsive.
  const nativeSource = resolve(root, 'desktop/mac/Connector.swift');
  run('/usr/bin/xcrun', ['swiftc', nativeSource, '-O', '-target', 'arm64-apple-macos13.5', '-framework', 'Cocoa', '-framework', 'WebKit', '-o', resolve(app, 'Contents/MacOS/Connector')]);
  const plist = `<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>ai.yituo.pocket.connector</string><key>CFBundleName</key><string>易拓 AI</string><key>CFBundleDisplayName</key><string>易拓 AI</string><key>CFBundleExecutable</key><string>Connector</string><key>CFBundlePackageType</key><string>APPL</string><key>CFBundleShortVersionString</key><string>${version.split('.').slice(0,3).join('.')}</string><key>CFBundleVersion</key><string>${BUILD_NUMBER}</string><key>PocketReleaseVersion</key><string>${version}</string><key>CFBundleIconFile</key><string>Pocket.icns</string><key>LSUIElement</key><true/><key>LSMinimumSystemVersion</key><string>13.5</string></dict></plist>`;
  writeFileSync(resolve(app, 'Contents/Info.plist'), plist.replace('<key>LSUIElement</key><true/>','<key>NSHighResolutionCapable</key><true/><key>NSAppTransportSecurity</key><dict><key>NSAllowsLocalNetworking</key><true/></dict>'));
  const iconset = resolve(stage, 'Pocket.iconset'); mkdirSync(iconset);
  for (const size of [16,32,128,256,512]) for (const scale of [1,2]) run('/usr/bin/sips', ['-z', String(size*scale), String(size*scale), resolve(bundle, 'design/brand/codex-pocket-logo.png'), '--out', resolve(iconset, `icon_${size}x${size}${scale===2?'@2x':''}.png`)]);
  run('/usr/bin/iconutil', ['-c','icns',iconset,'-o',resolve(resources,'Pocket.icns')]);
  run('/usr/bin/codesign', ['--force','--sign','-',app]);
  run('/usr/bin/codesign', ['--verify','--strict',app]);
  const imageRoot = resolve(stage, 'disk-image'); mkdirSync(imageRoot);
  run('/usr/bin/ditto', [app, resolve(imageRoot, appName)]);
  symlinkSync('/Applications', resolve(imageRoot, 'Applications'));
  writeFileSync(resolve(imageRoot, '安装说明.txt'), `易拓 AI · 手机远控 ${version}\n\n适用于 Apple 芯片 Mac，macOS 13.5 及以上。\n\n1. 将「易拓 AI」拖入 Applications（应用程序）。\n2. 从应用程序打开易拓 AI，登录易拓账号。\n3. 打开电脑上的 Codex，点击「开启手机远控」。\n4. 手机系统相机扫码，在电脑上确认连接。\n\n首次打开如系统提示无法验证开发者，请确认文件来自易拓官网，按 Apple 的说明操作：\nhttps://support.apple.com/zh-cn/102445\n\n使用期间请保持电脑开机联网、Codex 与易拓 AI 运行。\n`);
  const dmg = resolve(stage, `Yituo-AI-${version}-Mac-arm64.dmg`);
  run('/usr/bin/hdiutil', ['create', '-volname', '易拓 AI', '-srcfolder', imageRoot, '-format', 'UDZO', '-ov', dmg]);
  run('/usr/bin/hdiutil', ['verify', dmg]);
  const dmgSha256 = createHash('sha256').update(readFileSync(dmg)).digest('hex');
  const publishedApp = resolve(out, releaseName('mac', version));
  if (existsSync(publishedApp) && (!lstatSync(publishedApp).isDirectory() || lstatSync(publishedApp).isSymbolicLink())) throw new Error('Unexpected existing app target');
  const temporaryApp = resolve(out, `.building-${Date.now()}.app`);
  run('/usr/bin/ditto', [app, temporaryApp]);
  run('/usr/bin/codesign', ['--verify', '--strict', temporaryApp]);
  if (existsSync(publishedApp)) renameSync(publishedApp, resolve(stage, 'previous.app'));
  renameSync(temporaryApp, publishedApp);
  const retention = prunePlatformReleases('mac', out);
  console.log(JSON.stringify({ version, app: publishedApp, bundle: resolve(publishedApp, 'Contents/Resources/connector'), dmg, dmgSha256, ...retention, signing: 'ad-hoc; not Apple notarized', runtime: `bundled Node (${process.arch}); connects to installed desktop Codex` }));
} catch (error) { console.error(error.message); process.exitCode = 1; }
