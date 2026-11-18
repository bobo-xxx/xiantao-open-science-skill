import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const adapter = require('../skills/xiantao/scripts/adapter.cjs');
const connectorName = 'xiantao-runtime';
const entryPoint = path.join(here, 'server.cjs');
const tokenKey = 'XIANTAO_AUTH_TOKEN';
const profile = 'aipoch-sandbox';
const api = 'https://agent.helixlife.cn';
const authTimeoutMs = 180_000;
const officialBrowserHosts = new Set(['passport.helixlife.cn', 'www.helixlife.cn', 'agent.helixlife.cn', 'www.helixlife.net']);

class SetupError extends Error {}

export function browserUrl(candidate) {
  let url;
  try { url = new URL(candidate); } catch { throw new SetupError('Xiantao returned an invalid browser authorization URL.'); }
  if (url.protocol !== 'https:' || !officialBrowserHosts.has(url.hostname) || url.port || url.username || url.password) {
    throw new SetupError('Xiantao returned a browser URL outside its accepted HTTPS hosts.');
  }
  return url.toString();
}

function openBrowser(url) {
  const platform = process.platform;
  // Keep the URL out of the Windows shell command and process arguments. The browser
  // receives it through the normal system URL handler.
  const executable = { win32: 'powershell.exe', darwin: 'open', linux: 'xdg-open' }[platform];
  if (!executable) throw new SetupError('No browser launcher is available on this platform.');
  const args = platform === 'win32' ? ['-NoProfile', '-NonInteractive', '-Command', '$ErrorActionPreference = "Stop"; Start-Process -FilePath ([Console]::In.ReadToEnd())'] : [url];
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, { windowsHide: true, stdio: [platform === 'win32' ? 'pipe' : 'ignore', 'ignore', 'ignore'] });
    const failed = () => reject(new SetupError('Could not open the Xiantao authorization page in the default browser.'));
    child.on('error', failed);
    child.on('exit', code => code === 0 ? resolve() : failed());
    if (child.stdin) {
      child.stdin.on('error', failed);
      child.stdin.end(url);
    }
  });
}

export async function authorize({ fetchLink, verify, launch = openBrowser, signal, notice = () => {}, now = Date.now, wait = sleep,
  timeoutMs = authTimeoutMs, intervalMs = 1_500 }) {
  const limit = now() + timeoutMs;
  signal?.throwIfAborted();
  const request = await fetchLink();
  if (typeof request.tokenKey !== 'string' || !request.tokenKey.trim()) throw new SetupError('Xiantao did not provide an authorization request.');
  const url = browserUrl(request.linkUrl);
  await launch(url);
  notice('Complete the authorization in your browser. The setup will continue after Xiantao confirms it.');
  while (now() < limit) {
    signal?.throwIfAborted();
    const result = await verify(request.tokenKey);
    signal?.throwIfAborted();
    if (now() >= limit) break;
    if (result.authorized === true) return request.tokenKey;
    if (result.reason === 'expired_token') throw new SetupError('The browser authorization expired. Run setup again to start a fresh request.');
    await wait(Math.min(intervalMs, limit - now()), undefined, { signal });
  }
  throw new SetupError('Xiantao authorization timed out. Existing credentials were retained.');
}

async function nativeAuthorization(options) {
  const isolatedHome = await fs.mkdtemp(path.join(os.tmpdir(), 'xiantao-setup-'));
  const changes = Object.fromEntries(Object.keys(process.env)
    .filter(key => /^(DEBUG_MODE|DEBUGMODE|XIANTAO_)/i.test(key)).map(key => [key, undefined]));
  Object.assign(changes, { HOME: isolatedHome, USERPROFILE: isolatedHome, XIANTAO_BASE_URL: api, XIANTAO_LOGIN_URL: `${api}/` });
  const previous = Object.fromEntries(Object.keys(changes).map(key => [key, process.env[key]]));
  const fetch = globalThis.fetch;
  try {
    for (const [key, value] of Object.entries(changes)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    globalThis.fetch = (input, init = {}) => {
      if (new URL(typeof input === 'object' && !(input instanceof URL) ? input.url : input).origin !== api) {
        throw new SetupError('Unexpected Xiantao authorization API origin.');
      }
      return fetch(input, { ...init, redirect: 'error', signal: AbortSignal.any([AbortSignal.timeout(15_000), options.signal].filter(Boolean)) });
    };
    const lib = name => import(pathToFileURL(path.join(here, '../skills/xiantao/vendor/xiantao/dist/lib', `${name}.js`)).href);
    const [{ fetchAuthLink }, config, http] = await Promise.all([lib('auth'), lib('config'), lib('http')]);
    return await authorize({ ...options, fetchLink: () => fetchAuthLink(profile), verify: async token => {
      const endpoint = new URL(await config.resolveCheckTokenEndpoint());
      endpoint.searchParams.set('token_key', token);
      let statusCode = 0;
      const payload = await http.requestJson(endpoint.toString(), { headers: { Authorization: `Bearer ${token}`, platform: 'pc', source: 'PC' } },
        { agent: profile, allowErrorPayload: (_body, response) => { statusCode = response.status; return true; } });
      return adapter.classifyAuthorization(payload, statusCode);
    } });
  } finally {
    globalThis.fetch = fetch;
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    const target = path.resolve(isolatedHome);
    if (path.dirname(target) === path.resolve(os.tmpdir()) && path.basename(target).startsWith('xiantao-setup-')) {
      await fs.rm(target, { recursive: true, force: true });
    }
  }
}

async function writeMetadata(filename, value) {
  const temporary = `${filename}.${randomUUID()}.tmp`;
  await fs.writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
  try { await fs.rename(temporary, filename); }
  finally { await fs.unlink(temporary).catch(() => {}); }
}

async function readMetadata(filename) {
  let value;
  try { value = JSON.parse(await fs.readFile(filename, 'utf8')); }
  catch (error) {
    if (error.code === 'ENOENT') return undefined;
    throw new SetupError('The connector setup record could not be read. Existing bindings were retained.');
  }
  if (value?.version !== 1 || !/^[a-f0-9-]{36}$/.test(value.bindingId || '') ||
      (value.credentialId !== undefined && typeof value.credentialId !== 'string') ||
      (value.initialEnablePending !== undefined && value.initialEnablePending !== true) ||
      (value.stateDir !== undefined && (typeof value.stateDir !== 'string' || !path.isAbsolute(value.stateDir)))) {
    throw new SetupError('The connector setup record is invalid. Existing bindings were retained.');
  }
  return value;
}

async function withLock(directory, operation) {
  const filename = path.join(directory, 'setup.lock');
  let handle;
  try { handle = await fs.open(filename, 'wx', 0o600); }
  catch (error) {
    if (error.code === 'EEXIST') throw new SetupError('Another Xiantao connector setup is active. Close it before retrying.');
    throw error;
  }
  try { return await operation(); }
  finally { await handle.close(); await fs.unlink(filename); }
}

export async function setup({ client, configRoot, stateDir,
  server = entryPoint, node = process.execPath, reauthorize = false, getToken = nativeAuthorization,
  signal, notice = () => {} }) {
  const directory = path.join(configRoot, 'xiantao-connector');
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  return withLock(directory, async () => {
    const filename = path.join(directory, 'setup.json');
    const previous = await readMetadata(filename);
    const metadata = previous || { version: 1, bindingId: randomUUID() };
    const label = `Xiantao authorization (${metadata.bindingId})`;
    const description = `Xiantao Skill runtime managed by local setup (${metadata.bindingId}).`;
    const connections = (await client.listConnectors()).customServers.filter(item => item.name === connectorName);
    if (connections.length > 1 || (connections[0] && (!previous || connections[0].description !== description))) {
      throw new SetupError('A connector named xiantao-runtime already exists and belongs to another setup. No credentials were changed.');
    }
    let connector = connections[0];
    const configuredStateDir = connector?.args?.[1] === '--state-dir' && path.isAbsolute(connector.args[2] || '')
      ? connector.args[2] : undefined;
    const runtimeDirectory = path.resolve(stateDir || metadata.stateDir || configuredStateDir || path.join(directory, 'data'));
    if (stateDir && (metadata.stateDir || configuredStateDir) && runtimeDirectory !== path.resolve(metadata.stateDir || configuredStateDir)) {
      throw new SetupError('This connector already has a different private runtime directory. Reuse it to preserve existing runs.');
    }
    const changedLocation = metadata.stateDir !== runtimeDirectory;
    metadata.stateDir = runtimeDirectory;
    const matches = (await client.listCredentials()).credentials.filter(item =>
      item.kind === 'token' && (metadata.credentialId ? item.id === metadata.credentialId : item.displayName === label));
    if (matches.length > 1) throw new SetupError('Several existing credentials match this setup. No credentials were changed.');
    let credential = matches[0];
    const refreshed = !credential || credential.needsSecret || reauthorize;
    if (refreshed) {
      let secret = await getToken({ signal, notice });
      try {
        signal?.throwIfAborted();
        if (!previous) await writeMetadata(filename, metadata);
        signal?.throwIfAborted();
        if (credential) await client.updateCredential(credential.id, { secret });
        else credential = (await client.createCredential({ displayName: label, kind: 'token', secret })).createdCredential;
      } finally { secret = undefined; }
    }
    if (typeof credential?.id !== 'string' || !credential.id) throw new SetupError('Open-Science did not return the saved credential identifier.');
    if (changedLocation || metadata.credentialId !== credential.id) {
      metadata.credentialId = credential.id;
      await writeMetadata(filename, metadata);
    }
    const args = [server, '--state-dir', runtimeDirectory];
    const config = { transport: 'stdio', command: node, args, description, envCredentialIds: { [tokenKey]: credential.id } };
    if (!connector) {
      if (!metadata.initialEnablePending) {
        metadata.initialEnablePending = true;
        await writeMetadata(filename, metadata);
      }
      const updated = await client.addConnector({ name: connectorName, displayName: 'Xiantao Runtime', ...config });
      connector = updated.customServers.find(item => item.name === connectorName && item.description === description);
    } else {
      // The Settings view reveals environment names, but not the credential bound to each name.
      const updated = await client.updateConnector(connector.id, config);
      connector = updated.customServers.find(item => item.id === connector.id);
    }
    if (!connector?.id) throw new SetupError('Open-Science did not return the registered Xiantao connector.');
    const tested = await client.testConnector(connector.id);
    if (!tested.success) throw new SetupError('The credential was saved, but Open-Science could not start the Xiantao connector. Review the connector in Settings and retry setup.');
    if (metadata.initialEnablePending) {
      if (!connector.enabled) await client.setConnectorEnabled(connector.id, true);
      delete metadata.initialEnablePending;
      await writeMetadata(filename, metadata);
    }
    return { connector: connectorName, credential: refreshed ? 'authorized' : 'reused', tools: tested.toolCount ?? null };
  });
}

function usage() {
  return 'Usage: node connector/setup.mjs [--config-root <Open-Science profile>] [--sdk-path <SDK index.mjs>] [--state-dir <private runtime directory>] [--reauthorize]';
}

function parse(args) {
  const result = {};
  const options = { '--config-root': 'configRoot', '--sdk-path': 'sdkPath', '--state-dir': 'stateDir' };
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    if (flag === '--reauthorize') result.reauthorize = true;
    else if (flag === '--help' || flag === '-h') result.help = true;
    else if (options[flag] && args[i + 1] && !args[i + 1].startsWith('--')) result[options[flag]] = path.resolve(args[++i]);
    else throw new SetupError(usage());
  }
  return result;
}

async function getSdk(explicit) {
  if (explicit) return import(pathToFileURL(explicit).href);
  try { return await import('@aipoch/open-science'); }
  catch (error) { if (error.code !== 'ERR_MODULE_NOT_FOUND') throw error; }
  const candidates = [process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs'), process.env.ProgramFiles,
    '/Applications', path.join(os.homedir(), 'Applications')].filter(Boolean);
  for (const directory of candidates) {
    for (const subpath of ['open-science/resources', 'Open-Science/resources', 'Open-Science.app/Contents/Resources']) {
      const candidate = path.join(directory, subpath, 'packages/open-science/index.mjs');
      try { await fs.access(candidate); } catch { continue; }
      return import(pathToFileURL(candidate).href);
    }
  }
  throw new SetupError('Could not locate the Open-Science SDK. Pass --sdk-path to its installed index.mjs.');
}

async function main() {
  const options = parse(process.argv.slice(2));
  if (options.help) { process.stdout.write(`${usage()}\n`); return; }
  options.configRoot ??= process.env.OPEN_SCIENCE_CONFIG_ROOT || process.env.OPEN_SCIENCE_STORAGE_ROOT || path.join(os.homedir(), '.open-science');
  const { connectToOpenScience } = await getSdk(options.sdkPath);
  const controller = new AbortController();
  const cancel = () => controller.abort();
  process.once('SIGINT', cancel);
  process.once('SIGTERM', cancel);
  try {
    await fs.access(entryPoint).catch(() => { throw new SetupError('The Xiantao connector server is missing. Use the complete connector bundle.'); });
    const client = await connectToOpenScience({ configRoot: options.configRoot, signal: controller.signal });
    const result = await setup({ ...options, client, signal: controller.signal, notice: message => process.stderr.write(`${message}\n`) });
    process.stdout.write(`${JSON.stringify(result)}\n`);
  } finally {
    process.removeListener('SIGINT', cancel);
    process.removeListener('SIGTERM', cancel);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    const message = error instanceof SetupError ? error.message
      : error?.name === 'AbortError' ? 'Xiantao authorization cancelled. Existing credentials were retained.'
      : error?.code === 'daemon_unavailable' ? 'Open-Science is not running on the selected profile. Open the app and retry.'
      : 'Xiantao connector setup failed. Check the Open-Science profile and network, and retry setup.';
    process.stderr.write(`${message}\n`);
    process.exitCode = 1;
  });
}
