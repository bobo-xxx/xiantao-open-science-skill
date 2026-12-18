import { spawnSync } from 'node:child_process';
import { realpathSync, statSync } from 'node:fs';
import path from 'node:path';

export class RuntimeError extends Error {}

function compatibleNode(executable) {
  const result = spawnSync(executable, ['--version'], {
    windowsHide: true, timeout: 5000, encoding: 'utf8', env: cleanEnvironment(),
  });
  const match = /^v(\d+)\.(\d+)\.\d+$/.exec(result.stdout?.trim() || '');
  return result.status === 0 && match && (+match[1] > 22 || (+match[1] === 22 && +match[2] >= 13));
}

function cleanEnvironment() {
  return Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^NODE_(OPTIONS|PATH)$/i.test(key)));
}

// setup.cmd can run without a system Node. Also protect older direct invocations of setup.mjs.
export function windowsRuntime({ appDir, sdkPath, env = process.env, execPath = process.execPath } = {}) {
  const sdkSuffix = path.join('resources', 'packages', 'open-science', 'index.mjs');
  const nodeSuffix = path.join('resources', 'node-runtime', 'node.exe');
  const lower = value => path.resolve(value).toLowerCase();
  const fromSdk = sdkPath && path.resolve(sdkPath, '../../../..');
  if (sdkPath && lower(path.join(appDir || fromSdk, sdkSuffix)) !== lower(sdkPath)) {
    throw new RuntimeError('Select the SDK in the same Open-Science installation as its bundled Node. Use --app-dir to select the app folder.');
  }
  const runningApp = path.resolve(execPath, '../../..');
  const roots = appDir || fromSdk ? [appDir || fromSdk] : [
    lower(path.join(runningApp, nodeSuffix)) === lower(execPath) && runningApp,
    env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Programs', 'open-science'),
    env.ProgramW6432 && path.join(env.ProgramW6432, 'Open-Science'),
    env.ProgramFiles && path.join(env.ProgramFiles, 'Open-Science'),
  ];
  for (const root of new Set(roots.filter(Boolean))) {
    const node = path.resolve(root, nodeSuffix);
    const sdk = path.resolve(root, sdkSuffix);
    if (!statSync(node, { throwIfNoEntry: false })?.isFile() ||
        !statSync(sdk, { throwIfNoEntry: false })?.isFile() || !compatibleNode(node)) continue;
    return { node, sdkPath: sdk };
  }
  throw new RuntimeError('Open-Science with bundled Node.js 22.13 or later and its SDK is required. Run setup.cmd --app-dir "D:\\Open-Science" with your app folder.');
}

export function runWithBundledNode(runtime, script, args) {
  if (realpathSync.native(process.execPath).toLowerCase() === realpathSync.native(runtime.node).toLowerCase()) return false;
  const child = spawnSync(runtime.node, [script, ...args], {
    stdio: 'inherit', windowsHide: true, env: cleanEnvironment(),
  });
  if (child.error) throw new RuntimeError('Could not launch the Open-Science Node runtime.');
  process.exitCode = child.status ?? 1;
  return true;
}
