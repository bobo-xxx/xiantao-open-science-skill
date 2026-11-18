'use strict';

const fs = require('node:fs/promises');
const { createReadStream } = require('node:fs');
const path = require('node:path');
const { createHash, randomBytes, randomUUID } = require('node:crypto');
const { materialize } = require('../skills/xiantao/scripts/runtime.cjs');
const adapterModule = require('../skills/xiantao/scripts/adapter.cjs');

const MAX_CHUNK_BYTES = 256 * 1024;
const MAX_FILE_BYTES = 100 * 1024 * 1024;
const MAX_BASE64_LENGTH = Math.ceil(MAX_CHUNK_BYTES / 3) * 4;
const WORKSPACE_ID = /^[a-f0-9]{64}$/;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const SHA256 = /^[a-f0-9]{64}$/;
const HASH = /^[a-f0-9]{64}$/i;
const REPOSITORY_SKILL = path.resolve(__dirname, '..', 'skills', 'xiantao');
const RUN_ACTIONS = Object.freeze({
  doctor: [], status: [],
  catalog: ['query', 'category', 'input_mode', 'integration_status', 'verification', 'offset', 'limit', 'refresh'],
  inspect: ['tool'], cloud: ['tool', 'key', 'page', 'filter', 'data_id'],
  plan: ['tool', 'file', 'input', 'args_main', 'args_specific', 'cloud_options'],
  approve: ['run_id', 'digest', 'stage'],
  prepare: ['run_id', 'args_main', 'args_specific', 'cloud_options'],
  specific_search: ['run_id', 'key', 'query'], submit: ['run_id'],
  resume: ['run_id', 'wait', 'timeout_ms', 'fuid'], collect: ['run_id', 'items'],
  save_result: ['run_id', 'target_tool', 'record_key', 'name', 'fuid', 'record_id'],
});
const RUN_ID_REQUIRED = new Set(['approve', 'prepare', 'specific_search', 'submit', 'resume', 'collect', 'save_result']);
const UPLOAD_FIELDS = Object.freeze({
  begin: ['name', 'bytes', 'sha256'], write: ['upload_id', 'offset', 'data'],
  finish: ['upload_id'], abort: ['upload_id'],
});

class BrokerError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function invalid(message) { return new BrokerError('invalid_request', message); }

function object(value, keys) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid('Expected a JSON object.');
  if (keys && Object.keys(value).some(key => !keys.includes(key))) throw invalid('The request has an unsupported field.');
  return value;
}

function requireIdentifier(value, pattern, label) {
  if (typeof value !== 'string' || !pattern.test(value)) throw invalid(`Invalid ${label}.`);
  return value;
}

function requireInteger(value, min, max, label) {
  if (!Number.isSafeInteger(value) || value < min || value > max) throw invalid(`Invalid ${label}.`);
  return value;
}

function safeName(name) {
  if (typeof name !== 'string' || !name || Buffer.byteLength(name) > 255 || name === '.' || name === '..' ||
    /[<>:"/\\|?*\x00-\x1f]|[ .]$|^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(name)) throw invalid('Use an ordinary filename without directory components.');
  return name;
}

function parseChunk(value) {
  if (typeof value !== 'string' || !value || value.length > MAX_BASE64_LENGTH || value.length % 4 !== 0) {
    throw invalid('Provide a non-empty base64 chunk of at most 256 KiB.');
  }
  const content = Buffer.from(value, 'base64');
  if (!content.length || content.length > MAX_CHUNK_BYTES || content.toString('base64') !== value) {
    throw invalid('Provide a canonical base64 chunk of at most 256 KiB.');
  }
  return content;
}

async function metadata(file) {
  return fs.lstat(file).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
}

async function regularDirectory(directory, create = false) {
  if (create) await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  const stat = await metadata(directory);
  if (!stat) return false;
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new BrokerError('unsafe_storage', 'The connector directory must be a regular directory.');
  return true;
}

async function regularFile(file) {
  const stat = await metadata(file);
  if (!stat) return null;
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) throw new BrokerError('unsafe_storage', 'The connector file must be a regular unlinked file.');
  return stat;
}

async function digestFile(file) {
  const sha = createHash('sha256');
  for await (const buffer of createReadStream(file)) sha.update(buffer);
  return sha.digest('hex');
}

async function readChunk(file, size, offset) {
  const handle = await fs.open(file, 'r');
  try {
    const buffer = Buffer.alloc(size);
    let read = 0;
    while (read < size) {
      const { bytesRead } = await handle.read(buffer, read, size - read, offset + read);
      if (!bytesRead) break;
      read += bytesRead;
    }
    return buffer.subarray(0, read);
  } finally { await handle.close(); }
}

async function appendChunk(file, buffer, offset) {
  const handle = await fs.open(file, 'r+');
  try {
    let written = 0;
    while (written < buffer.length) {
      const { bytesWritten } = await handle.write(buffer, written, buffer.length - written, offset + written);
      if (!bytesWritten) throw new BrokerError('storage_error', 'The connector could not write the full upload chunk.');
      written += bytesWritten;
    }
  } finally { await handle.close(); }
}

const uploadCapabilities = new Map();
async function serializeUpload(key, action) {
  const previous = uploadCapabilities.get(key) ?? Promise.resolve();
  let release;
  const tail = new Promise(resolve => { release = resolve; });
  uploadCapabilities.set(key, tail);
  await previous;
  try { return await action(); }
  finally {
    release();
    if (uploadCapabilities.get(key) === tail) uploadCapabilities.delete(key);
  }
}

function createResponseScrubber(token, stateDir) {
  const privateValues = [...new Set([token, token && encodeURIComponent(token), stateDir, stateDir.replaceAll('\\', '/')].filter(Boolean))];
  const unsafeKey = /^(token|token_key|link_url|access_token|auth_token|xiantao_auth_token|authorization|api_key|password|credential_home|direct_url)$/i;
  function scrub(value) {
    if (typeof value === 'string') return privateValues.reduce((text, secret) => text.replaceAll(secret, '[redacted]'), value);
    if (Array.isArray(value)) return value.map(scrub);
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value)
      .filter(([key]) => !unsafeKey.test(key))
      .map(([key, item]) => [scrub(key), key === 'artifacts' && Array.isArray(item)
        ? item.map(({ path: ignored, ...artifact }) => scrub(artifact)) : scrub(item)]));
    return value;
  }
  return scrub;
}

function createBroker({ stateDir, token, createWorkspaceAdapter } = {}) {
  if (typeof stateDir !== 'string' || !stateDir.trim()) throw new Error('Configure a dedicated connector state directory.');
  const root = path.resolve(stateDir);
  if (root === path.parse(root).root) throw new Error('The connector state directory cannot be a filesystem root.');
  const credential = typeof token === 'string' ? token.trim() : '';
  const workspaces = path.join(root, 'workspaces');
  const adapters = new Map();
  const scrub = createResponseScrubber(credential, root);

  async function adapter(runtime) {
    let cached = adapters.get(runtime);
    if (!cached) {
      cached = Promise.resolve().then(async () => {
        if (createWorkspaceAdapter) return createWorkspaceAdapter(runtime, credential);
        await materialize({ read: async (name, file) => {
          if (name !== 'xiantao') throw new Error('Unexpected Skill resource request.');
          const resolved = path.resolve(REPOSITORY_SKILL, file);
          if (!resolved.startsWith(REPOSITORY_SKILL + path.sep)) throw new Error('The Skill resource leaves its package.');
          return { content: await fs.readFile(resolved, 'utf8') };
        } }, runtime);
        return adapterModule.createAdapter({ root: runtime, remote: adapterModule.createCredentialRemote(runtime, credential) });
      });
      adapters.set(runtime, cached);
      // A process may serve many unrelated sessions over time. Their actual state is on disk.
      if (adapters.size > 64) adapters.delete(adapters.keys().next().value);
    }
    try { return await cached; }
    catch (error) { if (adapters.get(runtime) === cached) adapters.delete(runtime); throw error; }
  }

  async function workspace(id) {
    requireIdentifier(id, WORKSPACE_ID, 'workspace identifier');
    const runtime = path.join(workspaces, id);
    if (!(await regularDirectory(root)) || !(await regularDirectory(workspaces)) || !(await regularDirectory(runtime))) {
      throw new BrokerError('workspace_not_found', 'This connector workspace is unavailable. Use the original Notebook workspace or open a new one.');
    }
    return runtime;
  }

  async function loadUpload(runtime, id) {
    requireIdentifier(id, UUID, 'upload identifier');
    const directory = path.join(runtime, 'transfers', id);
    const metaFile = path.join(directory, 'upload.json');
    if (!(await regularDirectory(path.dirname(directory))) || !(await regularDirectory(directory)) || !(await regularFile(metaFile))) {
      throw new BrokerError('upload_not_found', 'The staged upload does not exist in this workspace.');
    }
    const saved = JSON.parse(await fs.readFile(metaFile, 'utf8'));
    const completed = path.join(directory, 'complete');
    return {
      name: safeName(saved.name), bytes: requireInteger(saved.bytes, 1, MAX_FILE_BYTES, 'file size'),
      sha256: requireIdentifier(saved.sha256, SHA256, 'file checksum'),
      metaFile, part: path.join(directory, 'upload.part'), complete: completed,
      file: path.join(completed, safeName(saved.name)),
    };
  }

  async function claimUpload(source) {
    const reservation = path.join(path.dirname(source.metaFile), '.plan-or-abort');
    try { await fs.mkdir(reservation, { mode: 0o700 }); }
    catch (error) {
      if (error.code === 'EEXIST') throw new BrokerError('upload_in_use', 'This upload is reserved or its plan outcome is uncertain. Its files were retained.');
      if (error.code === 'ENOENT') throw new BrokerError('upload_not_found', 'The staged upload does not exist in this workspace.');
      throw error;
    }
    return async () => fs.rmdir(reservation);
  }

  async function completedUpload(source) {
    const stat = (await regularDirectory(source.complete)) ? await regularFile(source.file) : null;
    if (!stat) {
      throw new BrokerError('upload_incomplete', 'Finish staging the upload before creating its analysis plan.');
    }
    if (stat.size !== source.bytes || await digestFile(source.file) !== source.sha256) {
      throw new BrokerError('checksum_mismatch', 'The completed input differs from the staged upload. Send the original file again.');
    }
    return source.file;
  }

  async function isReferencedUpload(runtime, file) {
    const sandbox = path.join(runtime, '.sandbox');
    const runs = path.join(sandbox, 'runs');
    const comparable = value => process.platform === 'win32' ? path.resolve(value).toLowerCase() : path.resolve(value);
    try {
      if (!(await regularDirectory(sandbox)) || !(await regularDirectory(runs))) return false;
      for (const id of (await fs.readdir(runs)).filter(name => UUID.test(name))) {
        const run = await validateRun(runtime, id);
        const state = JSON.parse(await fs.readFile(path.join(run, 'state.json'), 'utf8'));
        if (state.run_id !== id || !state.input || typeof state.input !== 'object') throw new Error('Uncertain run input state.');
        const input = state.input;
        let paths;
        if (input.kind === 'upload') paths = Object.values(object(input.files)).map(item => item?.path);
        else if (input.kind === undefined) paths = [input.path];
        else if (['demo', 'record', 'cloud', 'none'].includes(input.kind)) continue;
        else throw new Error('Unrecognized run input.');
        if (!paths.length || paths.some(file => typeof file !== 'string' || !path.isAbsolute(file))) throw new Error('Uncertain run input path.');
        if (paths.some(value => comparable(value) === comparable(file))) return true;
      }
      return false;
    } catch {
      throw new BrokerError('upload_in_use', 'The connector could not verify all persisted run inputs. The completed upload was retained.');
    }
  }

  async function runPlan(runtime, options) {
    if (options.file !== undefined && options.input !== undefined) throw invalid('Choose either a staged file or a named input.');
    let uploads = [];
    if (options.file !== undefined) uploads = [['file', options.file]];
    if (options.input !== undefined) {
      object(options.input, ['kind', 'files', 'key', 'page', 'filter', 'data_id', 'record_id']);
      if (options.input.kind === 'upload') {
        uploads = Object.entries(object(options.input.files));
        if (uploads.some(([key]) => !/^[a-zA-Z0-9_-]+$/.test(key) || ['constructor', 'prototype', '__proto__'].includes(key))) {
          throw invalid('The named input has an invalid upload field.');
        }
      } else if (options.input.files !== undefined) throw invalid('Only upload inputs accept staged files.');
    }
    const claims = [];
    const paths = new Map();
    try {
      const ids = [...new Set(uploads.map(([, id]) => requireIdentifier(id, UUID, 'upload identifier')))].sort();
      for (const id of ids) {
        const source = await loadUpload(runtime, id);
        claims.push(await claimUpload(source));
        paths.set(id, await completedUpload(source));
      }
      if (options.file !== undefined) options.file = paths.get(options.file);
      if (options.input?.kind === 'upload') options.input.files = Object.fromEntries(uploads.map(([key, id]) => [key, paths.get(id)]));
      return await (await adapter(runtime)).runAction('plan', options);
    } finally {
      // Leave an on-disk reservation if the broker exits before it can confirm the outcome.
      // Otherwise the persisted adapter state is the authority for whether abort can delete it.
      await Promise.all(claims.map(release => release()));
    }
  }

  async function validateRun(runtime, id, shared = false) {
    requireIdentifier(id, UUID, 'run identifier');
    const sandbox = path.join(runtime, '.sandbox');
    const directory = path.join(sandbox, 'runs', id);
    if (!(await regularDirectory(sandbox)) || !(await regularDirectory(path.dirname(directory))) || !(await regularDirectory(directory)) ||
        !(await regularFile(path.join(directory, shared ? 'record.json' : 'state.json')))) {
      throw new BrokerError('run_not_found', 'This run is unavailable in the current connector workspace.');
    }
    return directory;
  }

  async function checkStatus() {
    if (!credential) return { authorized: false, reason: 'missing_token' };
    await regularDirectory(root, true);
    const runtime = path.join(root, 'status');
    await regularDirectory(runtime, true);
    return (await adapter(runtime)).runAction('status', {});
  }

  const handlers = {
    async xiantao_status(args) { object(args, []); return checkStatus(); },
    async xiantao_open(args) {
      object(args, []);
      if (!credential) throw new BrokerError('authentication_required', 'Set up the Xiantao credential in Open-Science first.');
      await regularDirectory(root, true);
      await regularDirectory(workspaces, true);
      const workspace_id = randomBytes(32).toString('hex');
      await fs.mkdir(path.join(workspaces, workspace_id), { mode: 0o700 });
      return { workspace_id };
    },
    async xiantao_action(args) {
      object(args, ['workspace_id', 'action', 'options']);
      const runtime = await workspace(args.workspace_id);
      const action = args.action;
      if (typeof action !== 'string' || !Object.hasOwn(RUN_ACTIONS, action)) throw invalid('Choose an existing Xiantao analysis workflow action.');
      const options = structuredClone(object(args.options ?? {}, RUN_ACTIONS[action]));
      if (action === 'status') return checkStatus();
      if (!credential) throw new BrokerError('authentication_required', 'Set up the Xiantao credential in Open-Science first.');
      if (RUN_ID_REQUIRED.has(action)) await validateRun(runtime, options.run_id);
      if (action === 'plan') return runPlan(runtime, options);
      const result = await (await adapter(runtime)).runAction(action, options);
      if (action === 'doctor') {
        const { root: ignoredRoot, credential_home: ignoredHome, ...status } = result;
        return { ...status, credential_storage: 'open-science' };
      }
      return result;
    },
    async xiantao_upload(args) {
      object(args);
      if (!Object.hasOwn(UPLOAD_FIELDS, args.op)) throw invalid('Choose begin, write, finish, or abort.');
      object(args, ['workspace_id', 'op', ...UPLOAD_FIELDS[args.op]]);
      const runtime = await workspace(args.workspace_id);
      if (args.op === 'begin') {
        const name = safeName(args.name);
        const bytes = requireInteger(args.bytes, 1, MAX_FILE_BYTES, 'file size (maximum 100 MiB)');
        const sha256 = requireIdentifier(typeof args.sha256 === 'string' ? args.sha256.toLowerCase() : args.sha256, SHA256, 'file checksum');
        const upload_id = randomUUID();
        const directory = path.join(runtime, 'transfers', upload_id);
        await regularDirectory(path.dirname(directory), true);
        await fs.mkdir(directory, { mode: 0o700 });
        await fs.writeFile(path.join(directory, 'upload.part'), '', { flag: 'wx', mode: 0o600 });
        await fs.writeFile(path.join(directory, 'upload.json'), JSON.stringify({ name, bytes, sha256 }), { flag: 'wx', mode: 0o600 });
        return { upload_id };
      }
      const id = requireIdentifier(args.upload_id, UUID, 'upload identifier');
      return serializeUpload(path.join(runtime, id), async () => {
        const source = await loadUpload(runtime, id);
        if (args.op === 'abort') {
          const release = await claimUpload(source);
          try {
            if ((await regularDirectory(source.complete)) && await regularFile(source.file)) {
              if (await isReferencedUpload(runtime, source.file)) {
                throw new BrokerError('upload_complete', 'This completed upload is referenced by an existing analysis plan. Its files were retained.');
              }
              await fs.unlink(source.file);
            }
            if (await regularFile(source.part)) await fs.unlink(source.part);
            await fs.unlink(source.metaFile);
            if (await regularDirectory(source.complete)) await fs.rmdir(source.complete);
          } finally { await release(); }
          await fs.rmdir(path.dirname(source.metaFile));
          return { upload_id: id, aborted: true };
        }
        const complete = (await regularDirectory(source.complete)) ? await regularFile(source.file) : null;
        const part = await regularFile(source.part);
        if (args.op === 'finish') {
          const target = complete ? source.file : source.part;
          if ((complete ?? part)?.size !== source.bytes) throw new BrokerError('upload_incomplete', 'Send all declared bytes before finishing the upload.');
          if (await digestFile(target) !== source.sha256) throw new BrokerError('checksum_mismatch', 'The staged upload checksum does not match. Abort it and send the file again.');
          if (!complete) {
            await regularDirectory(source.complete, true);
            await fs.rename(source.part, source.file);
          }
          return { upload_id: id, bytes: source.bytes, sha256: source.sha256 };
        }
        const offset = requireInteger(args.offset, 0, source.bytes, 'chunk offset');
        const buffer = parseChunk(args.data);
        if (offset + buffer.length > source.bytes) throw invalid('The chunk would exceed the declared upload size.');
        if (!part && !complete) throw new BrokerError('upload_not_found', 'The partial staged upload is unavailable.');
        const current = (complete ?? part).size;
        if (offset > current) throw new BrokerError('offset_mismatch', `Retry the upload from byte ${current}.`);
        // A dropped response can cause a repeated write. Only an identical persisted prefix is reusable.
        const persisted = Math.min(current - offset, buffer.length);
        if (persisted && !(await readChunk(complete ? source.file : source.part, persisted, offset)).equals(buffer.subarray(0, persisted))) {
          throw new BrokerError('offset_mismatch', 'The retried chunk differs from the bytes already staged.');
        }
        if (persisted < buffer.length) {
          if (complete) throw new BrokerError('upload_complete', 'The upload is already complete.');
          await appendChunk(source.part, buffer.subarray(persisted), offset + persisted);
        }
        return { offset: offset + buffer.length };
      });
    },
    async xiantao_read(args) {
      object(args, ['workspace_id', 'run_id', 'name', 'offset', 'size']);
      const runtime = await workspace(args.workspace_id);
      const directory = await validateRun(runtime, args.run_id, true);
      const name = safeName(args.name);
      const offset = requireInteger(args.offset, 0, Number.MAX_SAFE_INTEGER, 'chunk offset');
      const size = requireInteger(args.size, 1, MAX_CHUNK_BYTES, 'chunk size');
      const record = JSON.parse(await fs.readFile(path.join(directory, 'record.json'), 'utf8'));
      if (record.run_id !== args.run_id || record.state !== 'complete') throw new BrokerError('artifact_not_found', 'Close collection before reading its completed artifacts.');
      let buffer;
      let bytes;
      let sha256;
      if (name === 'record.json') {
        const shared = Buffer.from(`${JSON.stringify(scrub(record), null, 2)}\n`);
        bytes = shared.length;
        sha256 = createHash('sha256').update(shared).digest('hex');
        buffer = shared.subarray(offset, offset + size);
      } else {
        const artifact = (record.artifacts || []).find(item => item.name === name);
        const artifactsDir = path.join(directory, 'artifacts');
        const file = path.join(artifactsDir, name);
        if (!artifact || !Number.isSafeInteger(artifact.bytes) || !HASH.test(artifact.sha256 || '') ||
            !(await regularDirectory(artifactsDir)) || (await regularFile(file))?.size !== artifact.bytes) {
          throw new BrokerError('artifact_not_found', 'The requested artifact is unavailable in this run.');
        }
        bytes = artifact.bytes;
        sha256 = artifact.sha256.toLowerCase();
        buffer = await readChunk(file, Math.max(0, Math.min(size, bytes - offset)), offset);
      }
      if (offset > bytes) throw new BrokerError('offset_mismatch', 'The read offset exceeds the saved artifact size.');
      if (buffer.length !== Math.min(size, bytes - offset)) throw new BrokerError('storage_error', 'The artifact changed while being read.');
      const next = offset + buffer.length;
      return { data: buffer.toString('base64'), offset: next, bytes, sha256, eof: next === bytes };
    },
  };

  return {
    async call(tool, args = {}) {
      try {
        if (!Object.hasOwn(handlers, tool)) throw invalid('Unknown Xiantao connector tool.');
        const output = await handlers[tool](args);
        // Binary data has already passed the scoped file reader and must stay byte-exact.
        return { ok: true, data: tool === 'xiantao_read' ? output : scrub(output) };
      } catch (error) {
        const code = error instanceof BrokerError ? error.code : 'adapter_error';
        const message = adapterModule.cleanMessage(scrub(error.message || 'The Xiantao connector operation failed.'));
        return { ok: false, code, message };
      }
    },
  };
}

module.exports = { createBroker, MAX_CHUNK_BYTES, MAX_FILE_BYTES, MAX_BASE64_LENGTH };
