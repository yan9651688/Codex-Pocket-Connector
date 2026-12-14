import { PRODUCT_VERSION, BUILD_NUMBER, versionParts } from '../version.mjs';
import { cpSync, readFileSync, writeFileSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { dirname, resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { PNG } from 'pngjs';
import { validateDefaults } from '../connector-core.mjs';
import { windowsResources } from './windows-resources.mjs';
import { validateUpdateConfig } from '../updates.mjs';
import { releaseDirectory, publishReleaseFile } from './release-layout.mjs';
import { ensureWindowsRuntime, WINDOWS_NODE } from './windows-runtime.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const arg = (name, fallback) => argv.includes(name) ? argv[argv.indexOf(name) + 1] : fallback;

function copyText(source, target) {
  // Windows PowerShell 5.1 needs a BOM for non-ASCII scripts and CRLF for cmd.
  let text = readFileSync(source, 'utf8').replace(/^\uFEFF/, '').replace(/\r?\n/g, '\r\n');
  if (source.endsWith('.ps1')) text = `\uFEFF${text}`;
  writeFileSync(target, text);
}

function icon(source, target) {
  const input = PNG.sync.read(readFileSync(source)), output = new PNG({ width: 256, height: 256 });
  for (let y = 0; y < 256; y++) for (let x = 0; x < 256; x++) {
    const offset = (Math.floor(y * input.height / 256) * input.width + Math.floor(x * input.width / 256)) * 4;
    input.data.copy(output.data, (y * 256 + x) * 4, offset, offset + 4);
  }
  const image = PNG.sync.write(output), header = Buffer.alloc(22);
  header.writeUInt16LE(1, 2); header.writeUInt16LE(1, 4); // one PNG-compressed 256px icon
  header.writeUInt16LE(1, 10); header.writeUInt16LE(32, 12); header.writeUInt32LE(image.length, 14); header.writeUInt32LE(22, 18);
  writeFileSync(target, Buffer.concat([header, image]));
}

function run(command, args, cwd) {
  const result = spawnSync(command, args, { cwd, encoding: 'utf8', windowsHide: true });
  if (result.error || result.status !== 0) throw new Error(`Build failed: ${result.error?.message || result.stderr || result.stdout}`);
}

export async function buildWindowsConnector({ out = releaseDirectory('windows'), config = resolve(root, '.private/companion.json'), version = PRODUCT_VERSION } = {}) {
  versionParts(version);
  const defaults = validateDefaults(JSON.parse(readFileSync(config, 'utf8')));
  const nodeRuntime = await ensureWindowsRuntime(resolve(root, '.private/toolchains'));
  const stage = resolve(root, '.private', `windows-connector-build-${Date.now()}`), name = `Yituo-AI-${version}-Windows`, directory = resolve(stage, name), bundle = resolve(directory, 'app');
  mkdirSync(resolve(bundle, 'scripts'), { recursive: true }); mkdirSync(resolve(directory, 'scripts'), { recursive: true }); mkdirSync(out, { recursive: true });
  const files = ['tls-trust.mjs', 'yituo-account.mjs', 'yituo-provider.mjs', 'updates.mjs', 'file-links.mjs', 'artifact-web-server.mjs', 'version.mjs', 'pocket-scheduler.mjs', 'extensions-tools.mjs', 'workspace-tools.mjs', 'file-uploads.mjs', 'approvals.mjs', 'image-uploads.mjs', 'relay-profiles.mjs', 'companion.mjs', 'connector.mjs', 'connector-core.mjs', 'connector-runtime.mjs', 'app-server-client.mjs', 'codex-installation.mjs', 'standalone-adapter.mjs', 'desktop-runtime.mjs', 'desktop-owner-bridge.mjs', 'platform.mjs', 'lan.mjs', 'relay.mjs', 'accounts.mjs', 'contacts.mjs', 'contact-defaults.json', 'desktop-adapter.mjs', 'history.mjs', 'protocol.mjs', 'relay-connection.mjs', 'preview-tunnel.mjs', 'manager.html', 'connector.html', 'package.json', 'package-lock.json', 'LICENSE', 'THIRD_PARTY_NOTICES.md'];
  for (const file of files) cpSync(resolve(root, file), resolve(bundle, file));
  for (const file of ['desktop-profile.mjs', 'web-remote.mjs', 'remote-connector.html']) cpSync(resolve(root, file), resolve(bundle, file));
  cpSync(resolve(root, 'mobile'), resolve(bundle, 'mobile'), { recursive: true });
  mkdirSync(resolve(bundle, 'runtime'), { recursive: true });
  cpSync(resolve(nodeRuntime, 'node.exe'), resolve(bundle, 'runtime/node.exe'));
  cpSync(resolve(nodeRuntime, 'LICENSE'), resolve(bundle, 'runtime/NODE-LICENSE'));
  writeFileSync(resolve(bundle, 'runtime/version.json'), JSON.stringify({ node: WINDOWS_NODE.version, platform: 'win32', arch: 'x64', sha256: WINDOWS_NODE.exeSha256 }, null, 2));
  const manifest = JSON.parse(readFileSync(resolve(bundle, 'package.json'), 'utf8')); manifest.pocketVersion = version; writeFileSync(resolve(bundle, 'package.json'), JSON.stringify(manifest, null, 2));
  for (const file of ['desktop-service.mjs', 'find-codex-node.ps1', 'connect-installed.ps1', 'start-connector.ps1', 'native-window.ps1']) {
    const target = resolve(bundle, 'scripts', file);
    file.endsWith('.ps1') ? copyText(resolve(root, 'scripts', file), target) : cpSync(resolve(root, 'scripts', file), target);
  }
  writeFileSync(resolve(bundle, 'Open-Codex-Pocket.cmd'), '@echo off\r\nstart "" "%SystemRoot%\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -STA -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "%~dp0scripts\\native-window.ps1"\r\n');
  cpSync(resolve(root, 'desktop/windows/webview2'), resolve(bundle, 'native/webview2'), { recursive: true });
  writeFileSync(resolve(directory, 'Open-Codex-Pocket.cmd'), '@echo off\r\ncall "%~dp0app\\Open-Codex-Pocket.cmd"\r\n');
  copyText(resolve(root, 'scripts/install-windows.ps1'), resolve(directory, 'scripts/install-windows.ps1'));
  copyText(resolve(root, 'scripts/install-windows.cmd'), resolve(directory, 'Install-for-this-user.cmd'));
  mkdirSync(resolve(bundle, 'design/brand'), { recursive: true });
  const logo = resolve(root, 'android/app/src/main/res/drawable-nodpi/codex_mark.png');
  cpSync(logo, resolve(bundle, 'design/brand/codex-pocket-logo.png')); icon(logo, resolve(bundle, 'Pocket.ico'));
  const lock = JSON.parse(readFileSync(resolve(root, 'package-lock.json'), 'utf8'));
  for (const [name, metadata] of Object.entries(lock.packages)) {
    if (!name.startsWith('node_modules/') || metadata.dev) continue;
    if (/\.\.|[\\]/.test(name)) throw new Error('Unexpected dependency path');
    cpSync(resolve(root, name), resolve(bundle, name), { recursive: true, filter: source => !source.includes('/.bin/') });
  }
  writeFileSync(resolve(bundle, 'connector-defaults.json'), JSON.stringify(defaults, null, 2));
  // Match the Mac connector. The legacy test feed isn't a release default.
  const updateConfig = arg('--updates-config', null);
  if (updateConfig) {
    const updates = validateUpdateConfig(JSON.parse(readFileSync(updateConfig, 'utf8')));
    writeFileSync(resolve(bundle, 'update-defaults.json'), JSON.stringify(updates, null, 2));
  }
  // ASCII archive paths also extract correctly in older Windows ZIP tools;
  // the documents themselves use Chinese UTF-8 text.
  cpSync(resolve(root, 'docs/WINDOWS_QUICK_START.md'), resolve(bundle, 'Quick-Start.md'));
  const zig=process.env.POCKET_ZIG || resolve(root,`.private/toolchains/zig-${process.arch === 'arm64' ? 'aarch64' : 'x86_64'}-macos-0.14.1/zig`);
  const native=resolve(root,'desktop/windows/Launcher.c'), res=resolve(stage,'portable.res');
  windowsResources({output:res,icon:resolve(bundle,'Pocket.ico'),version});
  const flags=['cc','-target','x86_64-windows-gnu','-municode','-Wl,--subsystem,windows','-Wl,--stack,4194304','-g0','-O2',`-DPOCKET_VERSION=L"${version}"`];
  run(zig,[...flags,native,res,'-lshell32','-luser32','-lgdi32','-o',resolve(directory,'Yituo-AI.exe')],stage);
  // Debug symbols include local compiler paths and are not part of the app.
  rmSync(resolve(directory,'Yituo-AI.pdb'),{force:true});
  cpSync(resolve(directory,'Yituo-AI.exe'),resolve(bundle,'Yituo-AI.exe'));
  // Old CMD entry points delegate to the EXE, so every launch has the same
  // kernel-owned lifetime and releases descendant listeners when it exits.
  for(const target of [directory,bundle]) writeFileSync(resolve(target,'Open-Yituo-AI.cmd'),'@echo off\r\nstart "" "%~dp0Yituo-AI.exe"\r\n');
  for(const target of [directory,bundle]) rmSync(resolve(target,'Open-Codex-Pocket.cmd'),{force:true});
  const inventory = [];
  function walk(parent, prefix = '') { for (const entry of readdirSync(parent, { withFileTypes: true })) {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) walk(join(parent, entry.name), relative);
    else inventory.push({ path: relative, sha256: createHash('sha256').update(readFileSync(join(parent, entry.name))).digest('hex') });
  } }
  walk(bundle);
  writeFileSync(resolve(bundle, 'package-files.json'), JSON.stringify({ version, build: BUILD_NUMBER, platform: 'win32', arch: 'x64', node: WINDOWS_NODE.version, windowsRuntimeVerified: false, files: inventory }, null, 2));
  const escapeNsis = value => value.replaceAll('$', '$$').replaceAll('"', '$\\"');
  const uninstall = inventory.map(file => `Delete "$INSTDIR\\app\\${escapeNsis(file.path.replaceAll('/', '\\'))}"`);
  uninstall.push('Delete "$INSTDIR\\app\\package-files.json"');
  const directories = new Set();
  for (const file of inventory) { let path = dirname(file.path); while (path !== '.') { directories.add(path); path = dirname(path); } }
  for (const path of [...directories].sort((a, b) => b.split('/').length - a.split('/').length)) uninstall.push(`RMDir "$INSTDIR\\app\\${escapeNsis(path.replaceAll('/', '\\'))}"`);
  uninstall.push('RMDir "$INSTDIR\\app"');
  const uninstallFile = resolve(stage, 'uninstall-files.nsh');
  writeFileSync(uninstallFile, uninstall.join('\n') + '\n');
  const installer = resolve(stage, `Yituo-AI-${version}-Windows-Setup.exe`);
  const fileVersion = [...version.split('.').slice(0, 3), BUILD_NUMBER].join('.');
  const installedKb = Math.ceil(inventory.reduce((size, file) => size + readFileSync(resolve(bundle, file.path)).length, 0) / 1024);
  run(process.env.POCKET_MAKENSIS || 'makensis', ['-V2', `-DOUTPUT_FILE=${installer}`, `-DAPP_DIR=${bundle}`, `-DPRODUCT_VERSION=${version}`, `-DFILE_VERSION=${fileVersion}`, `-DINSTALLED_KB=${installedKb}`, `-DUNINSTALL_FILES=${uninstallFile}`, resolve(root, 'desktop/windows/Installer.nsi')], stage);
  if (readFileSync(installer).subarray(0, 2).toString() !== 'MZ') throw Error('安装程序格式无效');
  const published = publishReleaseFile(installer, 'windows', version, out);
  return { version, executable: published.path, kept: published.kept, removed: published.removed, directory, bundle, files: inventory.length, windowsRuntimeVerified: false, signing: 'unsigned NSIS installer', sha256: createHash('sha256').update(readFileSync(installer)).digest('hex') };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { console.log(JSON.stringify(await buildWindowsConnector({ out: resolve(arg('--out', releaseDirectory('windows'))), config: resolve(arg('--config', resolve(root, '.private/companion.json'))), version: arg('--version', PRODUCT_VERSION) }))); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
