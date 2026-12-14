import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

// Pinned official Node distribution; the runtime never comes from a user's
// Codex install or account. Update both hashes when upgrading this version.
export const WINDOWS_NODE = Object.freeze({
  version: '24.22.2',
  archive: 'node-v24.22.2-win-x64.zip',
  archiveSha256: 'ca1bff5d8ead13c9f2ea404a176db46bd430704d5b5113734049fa365e7799e2',
  exeSha256: '1c331340fa6cac5e4294725959070a143fa0507195a78ad77eed7943f719aac9',
});
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

export function verifyWindowsRuntime(directory) {
  const bytes = readFileSync(resolve(directory, 'node.exe'));
  if (hash(bytes) !== WINDOWS_NODE.exeSha256) throw new Error('Windows Node 运行时校验失败');
  const pe = bytes.readUInt32LE(0x3c);
  if (bytes.toString('ascii', 0, 2) !== 'MZ' || bytes.readUInt32LE(pe) !== 0x4550 || bytes.readUInt16LE(pe + 4) !== 0x8664) throw new Error('需要 Windows x64 Node 运行时');
  if (!readFileSync(resolve(directory, 'LICENSE'), 'utf8').includes('Node.js')) throw new Error('Windows Node 许可证缺失');
  return directory;
}

export async function ensureWindowsRuntime(cache) {
  const directory = resolve(cache, `node-v${WINDOWS_NODE.version}-win-x64`);
  if (existsSync(resolve(directory, 'node.exe'))) return verifyWindowsRuntime(directory);
  mkdirSync(cache, { recursive: true });
  const archive = resolve(cache, WINDOWS_NODE.archive);
  let bytes = existsSync(archive) ? readFileSync(archive) : null;
  if (!bytes || hash(bytes) !== WINDOWS_NODE.archiveSha256) {
    const response = await fetch(`https://nodejs.org/dist/v${WINDOWS_NODE.version}/${WINDOWS_NODE.archive}`, { signal: AbortSignal.timeout(180000) });
    if (!response.ok) throw new Error(`下载 Windows Node 失败：${response.status}`);
    bytes = Buffer.from(await response.arrayBuffer());
    if (hash(bytes) !== WINDOWS_NODE.archiveSha256) throw new Error('Windows Node 安装包校验失败');
    writeFileSync(archive, bytes);
  }
  let command = 'unzip', args = ['-q', '-o', archive, '-d', cache];
  if (process.platform === 'win32') {
    const quote = value => `'${value.replaceAll("'", "''")}'`;
    const script = `$ErrorActionPreference='Stop'; Expand-Archive -LiteralPath ${quote(archive)} -DestinationPath ${quote(cache)} -Force`;
    command = 'powershell.exe'; args = ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')];
  }
  const result = spawnSync(command, args, { encoding: 'utf8', windowsHide: true });
  if (result.error || result.status !== 0) throw new Error(`解压 Windows Node 失败：${result.error?.message || result.stderr}`);
  return verifyWindowsRuntime(directory);
}
