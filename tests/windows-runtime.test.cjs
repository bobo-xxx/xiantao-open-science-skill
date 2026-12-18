'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

const windows = { skip: process.platform !== 'win32' };
const source = path.resolve(__dirname, '../connector');

// Keep both the SDK and the user profile local to the fixture. No browser or real account.
const sdk = `
  import path from 'node:path';
  import { fileURLToPath } from 'node:url';
  export async function connectToOpenScience({ configRoot }) {
    const sdk = fileURLToPath(import.meta.url);
    const expected = path.resolve(sdk, '../../../../resources/node-runtime/node.exe');
    if (process.execPath.toLowerCase() !== expected.toLowerCase()) throw Error('different installation');
    let server = { id: 'local', displayName: 'Xiantao Runtime', name: 'xiantao-runtime', enabled: true,
      transport: 'stdio', description: 'Xiantao Skill runtime managed by local setup (00000000-0000-4000-8000-000000000000).',
      args: [path.resolve('connector/server.cjs'), '--state-dir', path.join(configRoot, 'data')],
      command: 'old.exe', hasEnv: true, environmentNames: ['XIANTAO_AUTH_TOKEN'] };
    const list = () => ({ customServers: [structuredClone(server)] });
    return {
      listConnectors: list,
      listCredentials: () => ({ credentials: [{id:'local', kind:'token', consumerNames:[server.displayName]}] }),
      updateConnector: (id, config) => {
        if (config.command.toLowerCase() !== expected.toLowerCase() ||
            config.envCredentialIds.XIANTAO_AUTH_TOKEN !== 'local') throw Error('incorrect registration');
        server = { ...server, ...config };
        console.log(JSON.stringify({ runtime: process.execPath, command: server.command, sdk }));
        return list();
      },
      testConnector: () => ({ success: true, toolCount: 5 }),
    };
  }
`;

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'xt runtime '));
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 2 }));
  const local = path.join(root, 'Local AppData');
  const system = path.join(root, 'Program Files');
  const userApp = path.join(local, 'Programs/open-science');
  const systemApp = path.join(system, 'Open-Science');
  const custom = path.join(root, 'Custom (A & B)', 'Open-Science');
  const profile = path.join(root, 'App profile');
  const bundle = path.join(root, 'Connector bundle');
  const runtime = app => path.join(app, 'resources/node-runtime/node.exe');
  const sdkFile = app => path.join(app, 'resources/packages/open-science/index.mjs');
  function write(dest, data) {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, data);
  }
  function installNode(file) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    try { fs.linkSync(process.execPath, file); }
    catch { fs.copyFileSync(process.execPath, file); }
  }
  const external = path.join(root, 'external node', 'node.exe');
  installNode(external);
  function installApp(app) {
    write(sdkFile(app), sdk);
    installNode(runtime(app));
  }
  write(path.join(profile, 'xiantao-connector/setup.json'), JSON.stringify({
    version: 1, credentialId: 'local', bindingId: '00000000-0000-4000-8000-000000000000', stateDir: path.join(profile, 'data'),
  }));
  write(path.join(bundle, 'setup.cmd'), fs.readFileSync(path.join(source, 'setup.cmd'), 'utf8').replace(/\r?\n/g, '\r\n'));
  for (const file of ['setup.mjs', 'windows-runtime.mjs']) {
    write(path.join(bundle, 'connector', file), fs.readFileSync(path.join(source, file)));
  }
  write(path.join(bundle, 'connector/server.cjs'), '');
  write(path.join(bundle, 'skills/xiantao/scripts/adapter.cjs'), '');
  const env = { SystemRoot: process.env.SystemRoot, SystemDrive: process.env.SystemDrive, ComSpec: process.env.ComSpec,
    PATH: path.join(process.env.SystemRoot, 'System32'), TEMP: root, TMP: root, USERPROFILE: root,
    LOCALAPPDATA: local, ProgramW6432: system, ProgramFiles: system, OPEN_SCIENCE_CONFIG_ROOT: profile };
  function run(args = [], direct = false) {
    const cmd = direct ? external : process.env.ComSpec;
    const argv = direct ? ['connector/setup.mjs', ...args] :
      ['/d', '/c', 'setup.cmd', ...args.map(arg => arg.includes(' ') ? '"' + arg + '"' : arg)];
    const result = spawnSync(cmd, argv, { cwd: bundle, encoding: 'utf8', input: '\n', timeout: 20000, windowsHide: true,
      windowsVerbatimArguments: !direct, env });
    assert.ifError(result.error);
    return result;
  }
  function expectRuntime(result, app) {
    assert.equal(result.status, 0, result.stderr + result.stdout);
    const outputs = result.stdout.split(/\r?\n/).filter(line => line.startsWith('{')).map(line => JSON.parse(line));
    assert.deepEqual(outputs[0], { runtime: runtime(app), command: runtime(app), sdk: sdkFile(app) });
    assert.equal(outputs[1].credential, 'reused');
    assert.equal(outputs[1].tools, 5);
  }
  return { installApp, env, run, expectRuntime, userApp, systemApp, custom, sdkFile, runtime, external };
}

test('double-click setup works without node on PATH and pairs the SDK with the system-wide app', windows, t => {
  const f = fixture(t);
  f.installApp(f.systemApp);
  f.expectRuntime(f.run(), f.systemApp);
});

test('the per-user installation wins over a second installation and external Node', windows, t => {
  const f = fixture(t);
  f.installApp(f.userApp);
  f.installApp(f.systemApp);
  f.env.PATH = path.dirname(f.external) + ';' + f.env.PATH;
  f.expectRuntime(f.run(['--migrate-runtime']), f.userApp);
  f.expectRuntime(f.run(['--migrate-runtime'], true), f.userApp);
  fs.unlinkSync(f.sdkFile(f.userApp));
  f.expectRuntime(f.run(), f.systemApp);
});

test('custom app path with spaces and shell punctuation overrides the default', windows, t => {
  const f = fixture(t);
  f.installApp(f.userApp);
  f.installApp(f.custom);
  f.expectRuntime(f.run(['--app-dir', f.custom]), f.custom);
  f.expectRuntime(f.run(['--migrate-runtime', '--app-dir', f.custom]), f.custom);
  f.expectRuntime(f.run(['--sdk-path', f.sdkFile(f.custom)], true), f.custom);
  const mixed = f.run(['--app-dir', f.custom, '--sdk-path', f.sdkFile(f.userApp)]);
  assert.notEqual(mixed.status, 0);
  assert.match(mixed.stderr, /same Open-Science installation/);
});

test('missing runtime or SDK gives actionable instructions and never falls back to system Node', windows, t => {
  const f = fixture(t);
  f.env.PATH = path.dirname(f.external) + ';' + f.env.PATH;
  for (const result of [f.run(), f.run([], true)]) {
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /--app-dir/);
    assert.doesNotMatch(result.stdout, /"runtime"/);
  }
  f.installApp(f.userApp);
  f.installApp(f.custom);
  fs.unlinkSync(f.runtime(f.custom));
  assert.notEqual(f.run(['--app-dir', f.custom]).status, 0);
});
