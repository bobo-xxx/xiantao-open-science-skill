'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');

const CONNECTOR = 'xiantao-runtime';
const CHUNK_BYTES = 256 * 1024;
const MAX_UPLOAD_BYTES = 100 * 1024 * 1024;
const RUN_ID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const WORKSPACE_ID = /^[A-Za-z0-9_-]{16,128}$/;
const SHA256 = /^[a-f0-9]{64}$/;
const TERMINAL = new Set(['result_ready', 'complete', 'failed']);
const LONG_ACTIONS = new Set(['prepare', 'submit', 'collect']);
const OPERATION_LIMIT_MS = 10 * 60 * 1000;
const TRANSPORT_INTERRUPTION = new Set(['connector_unavailable', 'connector_runtime_unavailable', 'connector_configuration_changed']);
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const HOST_REASONS = {
  connector_disabled: 'Enable the Xiantao connector in Open-Science Settings, then retry.',
  connector_unavailable: 'Check the Xiantao connector in Open-Science Settings. Run the local Xiantao setup command if it has not been configured.',
  connector_runtime_unavailable: 'The Open-Science connector runtime is unavailable. Reopen Open-Science and retry this run.',
  connector_configuration_changed: 'The connector configuration changed. Retry the same Xiantao action.',
  credential_unavailable: 'Open-Science could not read the connector credential. Unlock its credential store or run the local Xiantao setup command again.',
  credential_required: 'Run the local Xiantao setup command to bind the credential in Open-Science.',
  connector_unauthenticated: 'Run the local Xiantao setup command to authorize the connector.',
  missing_session: 'Open a new Open-Science Session with Notebook support and retry.',
  specialist_unavailable: 'Use an available Open-Science Agent to run the Xiantao connector.',
  specialist_capability_denied: 'Allow the Xiantao connector for this Specialist or switch to an authorized Agent.',
  permission_denied: 'The Xiantao connector call needs approval in Open-Science.',
};

function failure(code, message) {
  return Object.assign(new Error(message), { code });
}

function hostFailure(error) {
  const message = typeof error?.message === 'string' ? error.message : '';
  const category = /connector call rejected: ([a-z_]+)/.exec(message)?.[1] ||
    (/connector "[^"]+" is disabled/i.test(message) ? 'connector_disabled'
      : /permission.{0,30}(?:denied|declined)|approval.{0,30}(?:denied|declined)/i.test(message) ? 'permission_denied'
        : 'connector_unavailable');
  const code = Object.hasOwn(HOST_REASONS, category) ? category : 'connector_unavailable';
  return failure(code, HOST_REASONS[code]);
}

function unwrap(response) {
  let result = response?.structuredContent ?? response;
  const content = Array.isArray(result) ? result : result?.content;
  if (typeof result === 'string') {
    try { result = JSON.parse(result); } catch { result = null; }
  } else if (!Object.hasOwn(result || {}, 'ok') && Array.isArray(content) && content.length === 1 &&
      content[0]?.type === 'text' && typeof content[0].text === 'string') {
    try { result = JSON.parse(content[0].text); } catch { result = null; }
  }
  if (result?.ok === true && Object.hasOwn(result, 'data')) return result.data;
  if (result?.ok === false && /^[a-z][a-z0-9_]{0,63}$/.test(result.code || '') && typeof result.message === 'string') {
    throw failure(result.code, result.message.slice(0, 1000));
  }
  throw failure('invalid_connector_response', 'The Xiantao connector returned an invalid response. Check that the Skill and connector versions match.');
}

async function metadata(file) {
  try { return await fs.lstat(file); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

async function ownedDirectory(root, ...segments) {
  let directory = root;
  for (const segment of segments) {
    directory = path.join(directory, segment);
    await fs.mkdir(directory, { mode: 0o700 }).catch(error => {
      if (error.code !== 'EEXIST') throw error;
    });
    const stat = await metadata(directory);
    if (!stat?.isDirectory() || stat.isSymbolicLink()) throw new Error('A Notebook data directory must use regular directories.');
  }
  return directory;
}

function safeName(name) {
  if (typeof name !== 'string' || name.length < 1 || Buffer.byteLength(name) > 255 || /[<>:"/\\|?*\x00-\x1f]|[. ]$/.test(name) ||
      /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(name)) throw new Error('Use a regular filename without a directory.');
  return name;
}

async function readChunks(handle, bytes, consume) {
  const buffer = Buffer.alloc(Math.min(bytes, CHUNK_BYTES));
  let offset = 0;
  while (offset < bytes) {
    const requested = Math.min(buffer.length, bytes - offset);
    const { bytesRead } = await handle.read(buffer, 0, requested, offset);
    if (bytesRead === 0) throw new Error('The file length changed during transfer.');
    await consume(buffer.subarray(0, bytesRead), offset);
    offset += bytesRead;
  }
  const { bytesRead } = await handle.read(Buffer.alloc(1), 0, 1, bytes);
  if (bytesRead) throw new Error('The file length changed during transfer.');
}

async function digestHandle(handle, bytes) {
  const hash = createHash('sha256');
  await readChunks(handle, bytes, chunk => hash.update(chunk));
  return hash.digest('hex');
}

async function safeOutput(file) {
  const stat = await metadata(file);
  if (stat && (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1)) {
    throw new Error('A Notebook result path must use a regular, unlinked file.');
  }
  return stat;
}

function createClient({ host, root, adapter, mode = 'auto', sleep = pause }) {
  if (typeof root !== 'string' || !path.isAbsolute(root) || typeof adapter?.runAction !== 'function') {
    throw new Error('Pass an absolute Notebook runtime directory and the installed Xiantao adapter.');
  }
  root = path.resolve(root);
  if (path.dirname(root) === root || !['auto', 'native'].includes(mode)) {
    throw new Error('Select a dedicated Notebook runtime directory and auto or native authorization mode.');
  }
  const bindingName = path.join(root, '.xiantao-connector.json');
  let opening = null;

  async function tool(name, args) {
    if (typeof host?.mcp !== 'function') throw hostFailure();
    let result;
    try { result = await host.mcp(CONNECTOR, name, args); }
    catch (error) { throw hostFailure(error); }
    return unwrap(result);
  }

  async function vaultStatus() {
    try {
      const status = await tool('xiantao_status', {});
      if (typeof status?.authorized !== 'boolean') throw failure('invalid_connector_response', 'The Xiantao connector did not report authorization status.');
      return { ...status, authorization_mode: 'vault' };
    } catch (error) {
      return { authorized: false, authorization_mode: 'vault', reason: error.code || 'connector_unavailable', message: error.message };
    }
  }

  async function readBinding() {
    if (!await safeOutput(bindingName)) return null;
    let binding;
    try { binding = JSON.parse(await fs.readFile(bindingName, 'utf8')); }
    catch { throw failure('workspace_binding_invalid', 'The current Notebook workspace binding cannot be read. Restore it before continuing its runs.'); }
    if (binding?.schema_version !== 1 || !WORKSPACE_ID.test(binding.workspace_id || '')) {
      throw failure('workspace_binding_invalid', 'The current Notebook workspace binding is invalid. Restore it before continuing its runs.');
    }
    return binding.workspace_id;
  }

  async function openWorkspace() {
    const previous = await readBinding();
    if (previous) return previous;
    const status = await vaultStatus();
    if (!status.authorized) {
      throw failure(status.reason || 'authorization_required', status.message ||
        'Run the local Xiantao setup command to authorize the Open-Science connector, then retry.');
    }
    const created = await tool('xiantao_open', {});
    if (!WORKSPACE_ID.test(created?.workspace_id || '')) throw failure('invalid_connector_response', 'The Xiantao connector did not supply a workspace.');
    try {
      await fs.writeFile(bindingName, JSON.stringify({ schema_version: 1, workspace_id: created.workspace_id }), { flag: 'wx', mode: 0o600 });
      return created.workspace_id;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      return readBinding();
    }
  }

  async function localRun(runId) {
    if (!RUN_ID.test(runId || '')) return false;
    let location = root;
    for (const segment of ['.sandbox', 'runs', runId]) {
      location = path.join(location, segment);
      const stat = await metadata(location);
      if (!stat) return false;
      if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('A local Xiantao run must use regular Notebook directories.');
    }
    return Boolean(await safeOutput(path.join(location, 'state.json')));
  }

  async function native(action, options) {
    const data = await adapter.runAction(action, { ...options, root });
    if (action === 'status') return { ...data, authorization_mode: 'native' };
    if (action === 'collect' && RUN_ID.test(data?.run_id || '')) {
      return { ...data, record_path: path.join(root, '.sandbox', 'runs', data.run_id, 'record.json') };
    }
    return data;
  }

  async function sendInput(workspace, filename) {
    if (typeof filename !== 'string' || !path.isAbsolute(filename)) throw new Error('Select an authorized absolute input path in the Notebook.');
    const name = safeName(path.basename(filename));
    const file = await fs.open(filename, 'r');
    let uploadId;
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.size < 1 || stat.size > MAX_UPLOAD_BYTES) {
        throw new Error('Select a nonempty regular input file no larger than 100 MiB.');
      }
      const sha256 = await digestHandle(file, stat.size);
      const begin = await tool('xiantao_upload', { workspace_id: workspace, op: 'begin', name, bytes: stat.size, sha256 });
      if (!RUN_ID.test(begin?.upload_id || '')) throw failure('invalid_connector_response', 'The connector did not return a valid upload ID.');
      uploadId = begin.upload_id;
      await readChunks(file, stat.size, async (chunk, offset) => {
        const request = { workspace_id: workspace, op: 'write', upload_id: uploadId, offset, data: chunk.toString('base64') };
        const receipt = await tool('xiantao_upload', request).catch(error => {
          if (error.code !== 'connector_unavailable' && error.code !== 'connector_configuration_changed') throw error;
          return tool('xiantao_upload', request);
        });
        if (receipt?.offset !== offset + chunk.length) throw failure('offset_mismatch', 'The connector did not acknowledge the full input chunk.');
      });
      const finish = await tool('xiantao_upload', { workspace_id: workspace, op: 'finish', upload_id: uploadId });
      if (finish?.bytes !== stat.size || finish.sha256 !== sha256 || finish.upload_id !== uploadId) {
        throw failure('checksum_mismatch', 'The connector input receipt does not match the Notebook file.');
      }
      return uploadId;
    } catch (error) {
      if (uploadId) await tool('xiantao_upload', { workspace_id: workspace, op: 'abort', upload_id: uploadId }).catch(() => {});
      throw error;
    } finally { await file.close(); }
  }

  async function planOptions(workspace, options) {
    if (Object.hasOwn(options, 'file') && options.input) throw new Error('Choose either file or input for this plan.');
    if (Object.hasOwn(options, 'file')) return { ...options, file: await sendInput(workspace, options.file) };
    if (options.input?.kind !== 'upload') return options;
    const selected = options.input.files;
    if (!selected || typeof selected !== 'object' || Array.isArray(selected) || !Object.keys(selected).length) {
      throw new Error('Select the required named files for this plan.');
    }
    const staged = [];
    try {
      for (const [key, filename] of Object.entries(selected)) staged.push([key, await sendInput(workspace, filename)]);
    } catch (error) {
      for (const [, upload_id] of staged) await tool('xiantao_upload', { workspace_id: workspace, op: 'abort', upload_id }).catch(() => {});
      throw error;
    }
    return { ...options, input: { ...options.input, files: Object.fromEntries(staged) } };
  }

  async function receive(workspace, runId, directory, name, expected) {
    const output = path.join(directory, safeName(name));
    const previous = await safeOutput(output);
    if (expected && previous?.size === expected.bytes) {
      const file = await fs.open(output, 'r');
      try { if (await digestHandle(file, previous.size) === expected.sha256) return output; }
      finally { await file.close(); }
    }
    const temporary = path.join(directory, `.incoming-${randomUUID()}.part`);
    const file = await fs.open(temporary, 'wx', 0o600);
    let published = false;
    try {
      const hash = createHash('sha256');
      let offset = 0;
      let identity = expected;
      while (true) {
        const reply = await tool('xiantao_read', { workspace_id: workspace, run_id: runId, name, offset, size: CHUNK_BYTES });
        if (!Number.isSafeInteger(reply?.bytes) || reply.bytes < 0 || !SHA256.test(reply.sha256 || '') ||
            typeof reply.data !== 'string' || reply.data.length > Math.ceil(CHUNK_BYTES / 3) * 4) {
          throw failure('invalid_connector_response', 'The connector returned invalid result chunk metadata.');
        }
        identity ||= { bytes: reply.bytes, sha256: reply.sha256 };
        const chunk = Buffer.from(reply.data, 'base64');
        const end = offset + chunk.length;
        if (reply.bytes !== identity.bytes || reply.sha256 !== identity.sha256 || chunk.toString('base64') !== reply.data ||
            chunk.length > CHUNK_BYTES || reply.offset !== end || end > identity.bytes ||
            reply.eof !== (end === identity.bytes) || (!chunk.length && !reply.eof)) {
          throw failure('checksum_mismatch', 'The connector result changed or arrived out of order.');
        }
        if (chunk.length) await file.writeFile(chunk);
        hash.update(chunk);
        if (reply.eof) break;
        offset = end;
      }
      if (hash.digest('hex') !== identity.sha256) throw failure('checksum_mismatch', 'The received result failed SHA-256 verification.');
      await file.close();
      await safeOutput(output);
      await fs.rename(temporary, output);
      published = true;
      return output;
    } finally {
      await file.close();
      if (!published) await fs.unlink(temporary).catch(() => {});
    }
  }

  async function collect(workspace, runId, result) {
    if (result?.run_id !== runId || !RUN_ID.test(runId || '') || !Array.isArray(result.artifacts)) {
      throw failure('invalid_connector_response', 'The connector returned invalid result metadata for the selected run.');
    }
    const directory = await ownedDirectory(root, 'connector-results', runId);
    const seen = new Set(['record.json']);
    const artifacts = [];
    for (const artifact of result.artifacts) {
      const name = safeName(artifact?.name);
      if (seen.has(name.toLowerCase()) || !Number.isSafeInteger(artifact.bytes) || artifact.bytes < 1 || !SHA256.test(artifact.sha256 || '')) {
        throw failure('invalid_connector_response', 'The connector returned duplicate or invalid artifact metadata.');
      }
      seen.add(name.toLowerCase());
      artifacts.push({ ...artifact, path: await receive(workspace, runId, directory, name, artifact) });
    }
    return { ...result, artifacts, record_path: await receive(workspace, runId, directory, 'record.json') };
  }

  async function waitForOperation(workspace, action, options) {
    const operation_id = randomUUID();
    const request = { workspace_id: workspace, action, options: structuredClone(options), operation_id };
    const deadline = Date.now() + OPERATION_LIMIT_MS;
    const nextStep = action === 'submit'
      ? 'Use resume on that run to check whether submission started.'
      : `Check connector status and retry ${action} on that run.`;
    let interruptions = 0;
    while (Date.now() < deadline) {
      let result;
      try { result = await tool('xiantao_action', request); }
      catch (error) {
        if (!TRANSPORT_INTERRUPTION.has(error.code)) throw error;
        if (++interruptions > 2) {
          throw failure(error.code, `The Xiantao ${action} response was interrupted. Keep the same run ID. ${nextStep}`);
        }
        await sleep(Math.min(1500, Math.max(0, deadline - Date.now())));
        continue;
      }
      interruptions = 0;
      if (result?.operation_pending !== true) return result;
      if (result.operation_id !== operation_id) throw failure('invalid_connector_response', 'The Xiantao connector returned a different operation. Keep the same run ID.');
      await sleep(Math.min(1500, Math.max(0, deadline - Date.now())));
    }
    throw failure('connector_operation_timeout', `The Xiantao ${action} operation is still pending. Keep the same run ID. ${nextStep}`);
  }

  async function runAction(action, options = {}) {
    if (!options || typeof options !== 'object' || Array.isArray(options) || Object.hasOwn(options, 'root')) {
      throw new Error('Pass an options object without a runtime root.');
    }
    if (mode === 'native' || await localRun(options.run_id)) return native(action, options);
    if (action === 'doctor') {
      const { credential_home: _nativeHome, ...info } = await native(action, options);
      return { ...info, authorization_mode: 'vault', connector: CONNECTOR };
    }
    if (action === 'status') return vaultStatus();
    if (action === 'login') throw failure('vault_setup_required', 'Run the local Xiantao setup command to authorize the Open-Science connector in the browser.');
    // The bundled catalogue works before connector setup. Use the workspace copy once available.
    if (action === 'catalog' && !options.refresh && !await readBinding()) return native(action, options);
    opening ||= openWorkspace().finally(() => { opening = null; });
    const workspace = await opening;
    const invoke = settings => tool('xiantao_action', { workspace_id: workspace, action, options: settings });
    if (action === 'resume' && options.wait) {
      const timeout = options.timeout_ms ?? 600000;
      if (!Number.isInteger(timeout) || timeout < 1 || timeout > 600000) throw new Error('timeout_ms must be an integer between 1 and 600000.');
      const deadline = Date.now() + timeout;
      const settings = { ...options, wait: false };
      let result = await invoke(settings);
      while (!TERMINAL.has(result.state) && Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, Math.min(5000, Math.max(0, deadline - Date.now()))));
        if (Date.now() >= deadline) break;
        result = await invoke(settings);
      }
      return TERMINAL.has(result.state) ? result : { ...result, wait_timed_out: true };
    }
    const result = LONG_ACTIONS.has(action) ? await waitForOperation(workspace, action, options)
      : await invoke(action === 'plan' ? await planOptions(workspace, options) : options);
    return action === 'collect' ? collect(workspace, options.run_id, result) : result;
  }
  return { runAction };
}

module.exports = { createClient };
