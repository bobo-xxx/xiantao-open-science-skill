'use strict';

const fs = require('node:fs/promises');
const syncFs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { pathToFileURL } = require('node:url');

const TOOL = 'violin_flat';
const VERSION = '0.1.42';
const SKILL_VERSION = '0.1.0';
const PROFILE = 'aipoch-sandbox';
const API = 'https://agent.helixlife.cn';
const GRAPH_TYPES = new Set(['pdf', 'png', 'svg', 'tiff', 'jpeg', 'eps']);

function resolveRoot(explicitRoot) {
  if (explicitRoot) return path.resolve(explicitRoot);
  const metadata = path.resolve(__dirname, '..', 'runtime-root.json');
  if (syncFs.existsSync(metadata)) return path.resolve(JSON.parse(syncFs.readFileSync(metadata, 'utf8')).root);
  let candidate = __dirname;
  while (path.dirname(candidate) !== candidate) {
    const manifest = path.join(candidate, 'package.json');
    if (syncFs.existsSync(manifest)) {
      const data = JSON.parse(syncFs.readFileSync(manifest, 'utf8'));
      if (data.name === 'xiantao-open-science-sandbox') return candidate;
    }
    candidate = path.dirname(candidate);
  }
  throw new Error('The sandbox runtime root could not be located.');
}

function stable(value) {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(key => [key, stable(value[key])]));
  return value;
}

function digest(value) {
  return crypto.createHash('sha256').update(JSON.stringify(stable(value))).digest('hex');
}

function cleanMessage(value) {
  return String(value || 'Operation failed')
    .replace(/Bearer\s+\S+/gi, 'Bearer [redacted]')
    .replace(/https?:\/\/[^\s"<>]+/gi, '[remote URL redacted]')
    .replace(/((?:token|signature|policy|secret)[_ -]?(?:key)?["']?\s*[:=]\s*)[^\s,}]+/gi, '$1[redacted]')
    .slice(0, 1800);
}

function assertOptions(options) {
  for (const key of ['token', 'api', 'api_base', 'base_url', 'profile', 'home', 'userprofile']) {
    if (Object.hasOwn(options, key)) throw new Error(`The adapter manages ${key} inside its sandbox.`);
  }
}

function safeJson(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Parameters must be a JSON object.');
  for (const [key, item] of Object.entries(value)) {
    if (['__proto__', 'prototype', 'constructor'].includes(key)) throw new Error('Unsupported parameter key.');
    if (item && typeof item === 'object') {
      if (Array.isArray(item)) {
        const checkArray = entries => entries.forEach(entry => {
          if (Array.isArray(entry)) checkArray(entry);
          else if (entry && typeof entry === 'object') safeJson(entry);
        });
        checkArray(item);
      }
      else safeJson(item);
    }
  }
  return value;
}

function merge(left, right) {
  const result = structuredClone(left || {});
  for (const [key, value] of Object.entries(right || {})) {
    result[key] = value && typeof value === 'object' && !Array.isArray(value)
      ? merge(result[key], value) : structuredClone(value);
  }
  return result;
}

function mergeMainParameters(defaults, overrides) {
  const normalized = {};
  for (const [section, fields] of Object.entries(overrides || {})) {
    normalized[section] = {};
    for (const [field, setting] of Object.entries(fields)) {
      const wrapped = setting !== null && typeof setting === 'object' && !Array.isArray(setting) &&
        (Object.hasOwn(setting, 'value') || Object.hasOwn(setting, 'options'));
      normalized[section][field] = wrapped ? setting : { value: setting };
    }
  }
  return merge(defaults, normalized);
}

function mainDefaults(schema) {
  return Object.fromEntries((schema || []).map(section => [section.key,
    Object.fromEntries((section.form || []).map(field => [field.key, {
      value: field.default_value ?? '', ...(field.options ? { options: field.options } : {}),
    }]))]));
}

function specificDefaults(schema) {
  return Object.fromEntries((schema || []).map(field => [field.key, field.default_value ?? '']));
}

function parameterValues(parameters) {
  return {
    args_main: Object.fromEntries(Object.entries(parameters.args_main || {}).map(([section, fields]) => [section,
      Object.fromEntries(Object.entries(fields).map(([field, settings]) => [field,
        settings && typeof settings === 'object' && Object.hasOwn(settings, 'value') ? settings.value : settings]))])),
    args_specific: parameters.args_specific || {},
  };
}

function childEnvironment(root) {
  const launcher = path.join(root, 'scripts', 'sandbox.cjs');
  const runtime = syncFs.existsSync(launcher) ? require(launcher) : null;
  const environment = runtime ? runtime.isolatedEnvironment(runtime.sandboxPaths(root)) : { ...process.env };
  for (const key of Object.keys(environment)) {
    if (/^(DEBUG_MODE|DEBUGMODE|XIANTAO_|XTZ_BUILD_|OPEN_SCIENCE_|npm_config_)/i.test(key) ||
        /^(NODE_OPTIONS|NODE_PATH|CODEX_HOME|CODEX_PATH|CODEX_API_KEY|OPENAI_API_KEY|ANTHROPIC_API_KEY|ANTHROPIC_AUTH_TOKEN|XT_TOKEN|DEFAULT_AUTH_REQUEST|MODEL_PROVIDER)$/i.test(key)) delete environment[key];
  }
  const home = path.join(root, '.sandbox', 'xiantao-home');
  return {
    ...environment, USERPROFILE: home, HOME: home,
    APPDATA: path.join(home, 'AppData', 'Roaming'), LOCALAPPDATA: path.join(home, 'AppData', 'Local'),
    TEMP: path.join(root, '.sandbox', 'tmp'), TMP: path.join(root, '.sandbox', 'tmp'),
    XDG_CONFIG_HOME: path.join(home, '.config'), XDG_CACHE_HOME: path.join(home, '.cache'),
    XDG_DATA_HOME: path.join(home, '.local', 'share'), XDG_STATE_HOME: path.join(home, '.local', 'state'),
    NPM_CONFIG_CACHE: path.join(root, '.sandbox', 'npm-cache'), NPM_CONFIG_PREFIX: path.join(root, '.sandbox', 'npm'),
    XIANTAO_BASE_URL: API, XIANTAO_LOGIN_URL: `${API}/`, AGENT_NAME: PROFILE,
  };
}

async function ensureOwnedDirectory(root, relative) {
  let current = path.resolve(root);
  for (const part of relative.split(/[\\/]/)) {
    if (!part || part === '..') throw new Error('Invalid sandbox directory.');
    current = path.join(current, part);
    let stat;
    try { stat = await fs.lstat(current); }
    catch (error) { if (error.code !== 'ENOENT') throw error; await fs.mkdir(current); stat = await fs.lstat(current); }
    if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error('Sandbox state directories must be regular owned directories.');
  }
  return current;
}

function createRemote(root) {
  return async (action, options) => {
    const cwd = path.join(root, '.sandbox', 'worker');
    await ensureOwnedDirectory(root, '.sandbox/worker');
    await ensureOwnedDirectory(root, '.sandbox/tmp');
    await ensureOwnedDirectory(root, '.sandbox/xiantao-home/.config/helixlife');
    return new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [__filename, '--worker'], {
        cwd, env: childEnvironment(root), stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
      });
      let output = '';
      let errors = '';
      const timeout = setTimeout(() => child.kill(), 600000);
      child.stdout.on('data', data => { output += data.toString(); });
      child.stderr.on('data', data => { errors += data.toString(); });
      child.on('error', reject);
      child.on('close', code => {
        clearTimeout(timeout);
        try {
          const result = JSON.parse(output.trim());
          if (!result.ok) throw new Error(result.message || 'Remote action failed.');
          resolve(result.data);
        } catch (error) {
          reject(new Error(cleanMessage(output ? error.message : errors || `Worker exited ${code}.`)));
        }
      });
      child.stdin.end(JSON.stringify({ root, action, options }));
    });
  };
}

async function writeJson(file, value) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const temporary = `${file}.${crypto.randomUUID()}.tmp`;
  await fs.writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  await fs.rename(temporary, file);
}

async function readJson(file, fallback) {
  try { return JSON.parse(await fs.readFile(file, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT' && arguments.length > 1) return fallback; throw error; }
}

function runIdentifier(value) {
  if (!/^[a-f0-9-]{36}$/.test(value || '')) throw new Error('A valid run_id is required.');
  return value;
}

async function fileSummary(file) {
  const absolute = path.resolve(file || '');
  if (path.extname(absolute).toLowerCase() !== '.xlsx') throw new Error('The first module accepts a local .xlsx file.');
  const stat = await fs.stat(absolute);
  if (!stat.isFile() || stat.size === 0) throw new Error('The input file is empty or unavailable.');
  const content = await fs.readFile(absolute);
  return { path: absolute, name: path.basename(absolute), bytes: stat.size, sha256: crypto.createHash('sha256').update(content).digest('hex') };
}

async function snapshotInput(root, runId, source, approvedSha256) {
  const id = runIdentifier(runId);
  const content = await fs.readFile(source);
  if (crypto.createHash('sha256').update(content).digest('hex') !== approvedSha256) throw new Error('The approved input changed before snapshot creation.');
  const directory = await ensureOwnedDirectory(root, `.sandbox/runs/${id}/input`);
  const snapshot = path.join(directory, `${id}.xlsx`);
  try { await fs.writeFile(snapshot, content, { flag: 'wx', mode: 0o600 }); }
  catch (error) {
    if (error.code !== 'EEXIST') throw error;
    const stat = await fs.lstat(snapshot);
    if (stat.isSymbolicLink() || !stat.isFile()) throw new Error('The existing input snapshot is not a regular file.');
  }
  const saved = await fileSummary(snapshot);
  if (saved.sha256 !== approvedSha256) throw new Error('The input snapshot does not match the approved file.');
  await fs.chmod(snapshot, 0o400);
  return saved;
}

async function prepareWithCheckpoint({ root, options, getSchema, uploadFile, verifyUpload }) {
  const id = runIdentifier(options.run_id);
  const file = path.join(root, '.sandbox', 'runs', id, 'prepare-checkpoint.json');
  const current = await fileSummary(options.file);
  if (current.sha256 !== options.sha256) throw new Error('The approved input changed before preparation recovery.');
  let checkpoint = await readJson(file, null);
  const requestDigest = digest(options.requested);
  if (checkpoint && (checkpoint.run_id !== id || checkpoint.input_sha256 !== options.sha256 || checkpoint.request_digest !== requestDigest)) {
    throw new Error('The preparation checkpoint does not match the approved request.');
  }
  if (checkpoint?.phase === 'verified') return checkpoint.prepared;
  if (checkpoint?.phase === 'upload_started') throw new Error('The previous upload outcome is unknown. It will not be repeated automatically.');
  if (checkpoint && !['snapshot_ready', 'uploaded'].includes(checkpoint.phase)) throw new Error('The preparation checkpoint has an unsupported phase.');
  if (!checkpoint) {
    const metadata = await getSchema();
    const snapshot = await snapshotInput(root, id, options.file, options.sha256);
    checkpoint = { schema_version: 1, run_id: id, input_sha256: options.sha256, request_digest: requestDigest,
      phase: 'snapshot_ready', snapshot, metadata };
    await writeJson(file, checkpoint);
  }
  if (checkpoint.phase === 'snapshot_ready') {
    const snapshot = await snapshotInput(root, id, options.file, options.sha256);
    const upload = await uploadFile(snapshot.path, async () => {
      checkpoint.phase = 'upload_started';
      await writeJson(file, checkpoint);
    });
    checkpoint.uploads = [{ key: checkpoint.metadata.field.key, label: checkpoint.metadata.field.label, upload }];
    checkpoint.phase = 'uploaded';
    await writeJson(file, checkpoint);
  }
  const { schema, menu } = checkpoint.metadata;
  const initialMain = mergeMainParameters(mainDefaults(schema.args_main), options.requested.args_main);
  const verified = await verifyUpload({ argsMain: initialMain, moduleId: TOOL, uploads: checkpoint.uploads, uuid: menu.uuid });
  const finalSchema = verified.schema?.length ? verified.schema : schema.args_main;
  checkpoint.prepared = {
    agent: PROFILE, moduleId: TOOL, route: menu.route, uuid: menu.uuid, duid: verified.duid,
    argsMain: mergeMainParameters(mainDefaults(finalSchema), options.requested.args_main),
    argsSpecific: merge(specificDefaults(schema.args_specific), options.requested.args_specific),
    input: { kind: 'upload', uploads: checkpoint.uploads }, schema: finalSchema, argsSpecificSchema: schema.args_specific || [],
  };
  checkpoint.phase = 'verified';
  await writeJson(file, checkpoint);
  return checkpoint.prepared;
}

function planDigest(state) {
  return digest({ tool: state.tool, input: state.input, requested: state.requested, planned_parameters: state.planned_parameters, api: API });
}

function preparedDigest(state) {
  return digest({ tool: state.tool, input_sha256: state.input.sha256, prepared: state.prepared, api: API });
}

function publicRun(state) {
  return {
    run_id: state.run_id, state: state.state, tool: state.tool,
    skill_version: state.skill_version || SKILL_VERSION, cli_version: state.cli_version || VERSION,
    module_version: state.module_version ?? null, route: state.prepared?.route || state.route || null,
    prepare_phase: state.prepare_phase || null,
    input: { name: state.input.name, bytes: state.input.bytes, sha256: state.input.sha256 },
    planned_parameters: state.planned_parameters,
    final_parameters: state.prepared ? { args_main: state.prepared.argsMain, args_specific: state.prepared.argsSpecific } : null,
    approval_digest: state.approval_digest,
    submit_digest: state.prepared ? preparedDigest(state) : null,
    requires_confirmation: Boolean(state.prepared && state.submit_approved_digest !== preparedDigest(state)),
    privacy: state.prepared?.privacy || null,
    history: state.history ? { fuid: state.history.fuid, status: state.history.status, time: state.history.time } : null,
    remote_task_ids: [...new Set([state.history?.fuid, ...(state.result?.downloads || []).map(item => item.fuid)]
      .filter(value => typeof value === 'string' && value.trim()).map(value => value.trim()))],
    artifacts: state.artifacts || [],
    message: state.message || null,
  };
}

function recordStatus(record) {
  return String(record?.status || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

function inferHistory(state, records, explicitFuid) {
  const before = new Set(state.baseline_fuids || []);
  const newRecords = records.filter(record => record.fuid && record.module_id === state.tool && !before.has(record.fuid));
  if (explicitFuid) {
    const selected = newRecords.find(record => record.fuid === explicitFuid);
    if (!selected) throw new Error('The selected fuid is not a new history record for this tool.');
    return selected;
  }
  const started = Date.parse(state.submitted_at);
  const candidates = newRecords.filter(record => {
    const time = Date.parse(String(record.time || '').replace(' ', 'T'));
    return Number.isFinite(time) && Number.isFinite(started) && time >= started - 120000 && time <= started + 120000;
  });
  if (candidates.length > 1) throw new Error('Multiple new history records match. Choose an explicit fuid. Submission will not be repeated.');
  return candidates[0] || null;
}

async function withLock(file, operation) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  let lock;
  try { lock = await fs.open(file, 'wx'); }
  catch (error) {
    if (error.code !== 'EEXIST') throw error;
    const owner = await readJson(file, null).catch(() => null);
    let alive = true;
    if (owner?.pid) {
      try { process.kill(owner.pid, 0); } catch (signalError) { alive = signalError.code !== 'ESRCH'; }
    }
    if (alive) throw new Error('Another operation holds the sandbox lock.');
    await fs.unlink(file);
    lock = await fs.open(file, 'wx');
  }
  try { await lock.writeFile(JSON.stringify({ pid: process.pid, created_at: new Date().toISOString() })); return await operation(); }
  finally { await lock.close(); await fs.unlink(file); }
}

function normalizeDevice(value) {
  const device = String(value || '').toLowerCase();
  return device === 'tif' ? 'tiff' : device === 'jpg' ? 'jpeg' : device;
}

function classifyAuthorization(payload, statusCode) {
  if (payload.success === true && statusCode >= 200 && statusCode < 300) return { authorized: true, reason: null };
  const message = String(payload.message || '');
  let reason = 'service_error';
  if (/过期|失效|expired/i.test(message)) reason = 'expired_token';
  else if (/等待.*授权|授权.*等待|待.*确认|未.*确认|未绑定|pending/i.test(message)) reason = 'authorization_pending';
  else if (statusCode === 403 || String(payload.code || '').startsWith('403')) reason = 'rejected';
  return { authorized: false, reason, code: payload.code ?? null, message: cleanMessage(message) };
}

function assertRequiredParameters(prepared) {
  const empty = value => value === undefined || value === null || value === '' || (Array.isArray(value) && value.length === 0);
  for (const section of prepared.schema || []) {
    for (const field of section.form || []) {
      if (field.required && empty(prepared.argsMain?.[section.key]?.[field.key]?.value)) throw new Error(`A required prepared parameter has no value (${section.key}.${field.key}).`);
    }
  }
  for (const field of prepared.argsSpecificSchema || []) {
    if (field.required && empty(prepared.argsSpecific?.[field.key])) throw new Error(`A required prepared parameter has no value (${field.key}).`);
  }
}

function validGraph(buffer, device) {
  if (!buffer.length) return false;
  if (device === 'pdf') return buffer.subarray(0, 5).toString() === '%PDF-';
  if (device === 'png') return buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  if (device === 'jpeg') return buffer[0] === 255 && buffer[1] === 216;
  if (device === 'tiff') return ['49492a00', '4d4d002a'].includes(buffer.subarray(0, 4).toString('hex'));
  if (device === 'svg') return /<svg[\s>]/i.test(buffer.toString('utf8').slice(0, 8192));
  if (device === 'eps') return buffer.subarray(0, 4).toString() === '%!PS';
  return false;
}

function createAdapter({ root, remote = createRemote(root), now = () => new Date().toISOString() }) {
  root = path.resolve(root);
  const runs = path.join(root, '.sandbox', 'runs');
  const statePath = id => path.join(runs, runIdentifier(id), 'state.json');
  const load = id => readJson(statePath(id));
  const save = async state => {
    state.updated_at = now();
    await writeJson(statePath(state.run_id), state);
    await writeJson(path.join(runs, state.run_id, 'record.json'), {
      schema_version: 1, ...publicRun(state),
      created_at: state.created_at, updated_at: state.updated_at,
      events: state.events,
    });
  };
  const event = (state, type) => { state.events.push({ time: now(), type }); };

  async function history() { return remote('history', {}); }

  async function refresh(state, options = {}) {
    const records = await history();
    let selected;
    if (state.history?.fuid) selected = records.find(record => record.fuid === state.history.fuid);
    else selected = inferHistory(state, records, options.fuid);
    if (!selected) {
      state.message = 'The submission has no uniquely identified history record yet. Resume can check again.';
      await save(state);
      return publicRun(state);
    }
    state.history = { ...selected, status: recordStatus(selected) };
    if (['失败', '异常', '取消', '终止'].some(word => state.history.status.includes(word))) state.state = 'failed';
    else if (!['未完成', '进行', '等待', '排队', '提交', '处理中', '运行中'].some(word => state.history.status.includes(word)) && state.history.status.includes('完成')) {
      state.result = await remote('view', { fuid: state.history.fuid });
      state.state = 'result_ready';
    } else state.state = 'running';
    state.message = null;
    event(state, 'history_checked');
    await save(state);
    return publicRun(state);
  }

  const actions = {
    async doctor() {
      const manifest = await readJson(path.join(root, 'node_modules', '@helixlife-ai', 'xiantao', 'package.json'));
      return { root, node: process.version, xiantao: manifest.version, expected_version: VERSION,
        version_supported: manifest.version === VERSION, api: API,
        credential_home: path.join(root, '.sandbox', 'xiantao-home') };
    },
    async login() { return remote('login', {}); },
    async status() { return remote('status', {}); },
    async inspect() {
      const result = await remote('inspect', { tool: TOOL });
      await writeJson(path.join(root, '.sandbox', 'tool-cache', `${TOOL}.json`), result);
      return result;
    },
    async plan(options) {
      if (options.tool && options.tool !== TOOL) throw new Error('The first prototype supports violin_flat.');
      const input = await fileSummary(options.file);
      const xlsx = require(path.join(root, 'node_modules', 'xlsx'));
      const workbook = xlsx.readFile(input.path, { dense: true });
      if (!workbook.SheetNames.length) throw new Error('The workbook has no worksheets.');
      const requested = { args_main: safeJson(options.args_main || {}), args_specific: safeJson(options.args_specific || {}) };
      const cached = await readJson(path.join(root, '.sandbox', 'tool-cache', `${TOOL}.json`), null);
      const planned = cached ? {
        args_main: mergeMainParameters(mainDefaults(cached.args_main), requested.args_main),
        args_specific: merge(specificDefaults(cached.args_specific), requested.args_specific),
      } : null;
      const state = { schema_version: 1, run_id: crypto.randomUUID(), tool: TOOL, state: 'planned',
        skill_version: SKILL_VERSION, cli_version: VERSION, module_version: null, route: cached?.route || null,
        created_at: now(), input, requested, planned_parameters: planned, events: [] };
      state.approval_digest = planDigest(state);
      event(state, 'planned');
      await save(state);
      return publicRun(state);
    },
    async approve(options) {
      const state = await load(options.run_id);
      const stage = options.stage || 'plan';
      if (stage === 'submit') {
        if (!state.prepared || state.state !== 'prepared') throw new Error('Prepare the data before final parameter approval.');
        if (options.digest !== preparedDigest(state)) throw new Error('The submitted digest does not match the prepared data.');
        state.submit_approved_digest = options.digest;
      } else if (stage === 'plan' || stage === 'upload') {
        if (state.state !== 'planned') throw new Error('Upload approval applies to a new plan.');
        if (options.digest !== state.approval_digest) throw new Error('The submitted digest does not match the plan.');
        state.upload_approved_digest = options.digest;
        state.approved_planned_submit = stage === 'plan';
      } else throw new Error('Unknown approval stage.');
      event(state, `${stage}_approved`);
      await save(state);
      return publicRun(state);
    },
    async prepare(options) {
      const state = await load(options.run_id);
      if (state.prepared) {
        if (options.args_main || options.args_specific) {
          if (state.state !== 'prepared') throw new Error('Parameters can be edited only before submission.');
          state.prepared.argsMain = mergeMainParameters(state.prepared.argsMain, safeJson(options.args_main || {}));
          state.prepared.argsSpecific = merge(state.prepared.argsSpecific, safeJson(options.args_specific || {}));
          event(state, 'prepared_parameters_updated');
          await save(state);
        }
        return publicRun(state);
      }
      if (!['planned', 'prepare_failed', 'preparing'].includes(state.state) || state.upload_approved_digest !== planDigest(state)) throw new Error('Approve the current plan before uploading.');
      if (state.state !== 'planned' && state.prepare_checkpoint_version !== 1) throw new Error('This older preparation has no reliable upload checkpoint. Its upload will not be repeated automatically.');
      const current = await fileSummary(state.input.path);
      if (current.sha256 !== state.input.sha256) throw new Error('The input file changed. Create and approve a new plan.');
      state.prepare_checkpoint_version = 1;
      state.state = 'preparing'; event(state, 'upload_preparation_started'); await save(state);
      try {
        state.prepared = await remote('prepare', { tool: TOOL, run_id: state.run_id, file: state.input.path, sha256: state.input.sha256, requested: state.requested });
        state.state = 'prepared';
        state.prepare_phase = 'verified'; state.message = null;
        const final = { args_main: state.prepared.argsMain, args_specific: state.prepared.argsSpecific };
        if (state.approved_planned_submit && state.planned_parameters && digest(parameterValues(final)) === digest(parameterValues(state.planned_parameters))) {
          state.submit_approved_digest = preparedDigest(state);
        }
        event(state, 'upload_verified');
      } catch (error) {
        state.state = 'prepare_failed'; state.message = cleanMessage(error.message); event(state, 'prepare_failed');
        state.prepare_phase = (await readJson(path.join(runs, state.run_id, 'prepare-checkpoint.json'), null))?.phase || null;
        await save(state); throw error;
      }
      await save(state);
      return publicRun(state);
    },
    async submit(options) {
      const state = await load(options.run_id);
      if (['submitting', 'submission_unknown', 'submitted', 'running', 'result_ready', 'complete'].includes(state.state)) return publicRun(state);
      if (state.state !== 'prepared' || state.submit_approved_digest !== preparedDigest(state)) throw new Error('Approve the actual prepared parameters before submission.');
      assertRequiredParameters(state.prepared);
      return withLock(path.join(root, '.sandbox', 'submission.lock'), async () => {
        for (const entry of await fs.readdir(runs)) {
          if (entry === state.run_id) continue;
          const other = await readJson(path.join(runs, entry, 'state.json'), null);
          if (other && ['submitting', 'submission_unknown', 'submitted', 'running'].includes(other.state)) throw new Error('Another sandbox submission is unresolved. Resume it before a new submit.');
        }
        const before = await history();
        state.baseline_fuids = before.map(record => record.fuid).filter(Boolean);
        state.submitted_at = now(); state.state = 'submitting'; event(state, 'submission_started'); await save(state);
        try {
          const result = await remote('submit', { prepared: state.prepared });
          if (result.asyncSubmission) state.state = 'submitted';
          else { state.result = result; state.state = 'result_ready'; }
          event(state, 'submission_response_received');
        } catch (error) {
          state.state = 'submission_unknown'; state.message = cleanMessage(error.message); event(state, 'submission_response_unknown');
        }
        await save(state);
        return publicRun(state);
      });
    },
    async resume(options) {
      const state = await load(options.run_id);
      if (['result_ready', 'complete', 'failed'].includes(state.state)) return publicRun(state);
      if (!['submitting', 'submission_unknown', 'submitted', 'running'].includes(state.state)) throw new Error('This run has no submission to resume.');
      const timeout = options.timeout_ms ?? 600000;
      if (options.wait && (!Number.isInteger(timeout) || timeout < 1 || timeout > 600000)) throw new Error('timeout_ms must be an integer between 1 and 600000.');
      const deadline = Date.now() + timeout;
      let result = await refresh(state, options);
      if (!options.wait) return result;
      while (!['result_ready', 'complete', 'failed'].includes(result.state) && Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, Math.min(5000, Math.max(0, deadline - Date.now()))));
        if (Date.now() >= deadline) break;
        result = await refresh(state, options);
      }
      if (!['result_ready', 'complete', 'failed'].includes(result.state)) {
        event(state, 'wait_deadline_reached'); await save(state);
        return { ...publicRun(state), wait_timed_out: true };
      }
      return result;
    },
    async collect(options) {
      const state = await load(options.run_id);
      if (state.state === 'complete') return publicRun(state);
      if (state.state !== 'result_ready') throw new Error('The remote result is not complete. Resume it first.');
      try {
        const downloads = state.result?.downloads || [];
        let choices = downloads.map((item, index) => ({ ...item, selection_index: index + 1 }));
        if (options.items) {
          if (!Array.isArray(options.items) || options.items.some(index => !Number.isInteger(index) || index < 1 || index > choices.length)) throw new Error('items must contain valid 1-based download indexes.');
          choices = [...new Set(options.items)].map(index => choices[index - 1]);
        } else choices = choices.filter(item => GRAPH_TYPES.has(normalizeDevice(item.device)));
        if (!choices.length && state.result?.file) {
          const pathname = new URL(state.result.file).pathname;
          const device = normalizeDevice(path.extname(pathname).slice(1));
          if (GRAPH_TYPES.has(device)) choices = [{ device, direct_url: state.result.file, label: 'figure', selection_index: 1 }];
        }
        if (!choices.length) throw new Error('No supported graph artifact is available.');
        const directory = path.join(runs, state.run_id, 'artifacts'); await fs.mkdir(directory, { recursive: true });
        state.artifacts ||= [];
        for (const item of choices) {
          const device = normalizeDevice(item.device);
          if (!GRAPH_TYPES.has(device)) throw new Error('The selected item is not a supported graph format.');
          const name = `${String(item.selection_index).padStart(2, '0')}-figure.${device}`;
          const output = path.join(directory, name);
          if (state.artifacts.some(artifact => artifact.name === name)) continue;
          const temporary = `${output}.part`;
          await remote('download', { item, moduleId: state.tool, uuid: state.history ? '2d491694-8c8d-11ee-9409-00163e118c99' : state.prepared.uuid, output: temporary });
          const bytes = await fs.readFile(temporary);
          if (!validGraph(bytes, device)) { await fs.unlink(temporary); throw new Error('The downloaded file does not match the expected graph format.'); }
          await fs.rename(temporary, output);
          state.artifacts.push({ name, path: output, bytes: bytes.length, sha256: crypto.createHash('sha256').update(bytes).digest('hex') });
          event(state, 'artifact_collected'); await save(state);
        }
        state.state = 'complete'; state.message = null; event(state, 'completed'); await save(state);
        return publicRun(state);
      } catch (error) {
        state.state = 'result_ready';
        state.message = cleanMessage(error.message);
        state.events.push({ time: now(), type: 'collection_failed', message: state.message });
        await save(state);
        throw error;
      }
    },
  };

  return {
    async runAction(action, options = {}) {
      assertOptions(options);
      if (!Object.hasOwn(actions, action)) throw new Error('Unknown adapter action.');
      if (options.run_id) return withLock(path.join(runs, runIdentifier(options.run_id), '.lock'), () => actions[action](options));
      return actions[action](options);
    },
  };
}

async function remoteWorker({ root, action, options }) {
  const packageRoot = path.join(root, 'node_modules', '@helixlife-ai', 'xiantao');
  const manifest = await readJson(path.join(packageRoot, 'package.json'));
  if (manifest.version !== VERSION) throw new Error('The adapter requires xiantao 0.1.42.');
  const lib = name => import(pathToFileURL(path.join(packageRoot, 'dist', 'lib', `${name}.js`)).href);
  const authLib = await lib('auth');
  if (action === 'login') {
    const result = await authLib.loginAuth(PROFILE, false);
    return { authorized: false, authorization_pending: true, link_url: result.linkUrl };
  }
  if (action === 'status') {
    const storage = await lib('storage');
    const token = await storage.loadToken(PROFILE);
    if (!token) return { authorized: false, reason: 'missing_token' };
    const config = await lib('config');
    const http = await lib('http');
    const endpoint = new URL(await config.resolveCheckTokenEndpoint());
    endpoint.searchParams.set('token_key', token);
    let statusCode = 0;
    try {
      const payload = await http.requestJson(endpoint.toString(), { headers: { Authorization: `Bearer ${token}`, platform: 'pc', source: 'PC' } },
        { agent: PROFILE, allowErrorPayload: (body, response) => { statusCode = response.status; return true; } });
      return classifyAuthorization(payload, statusCode);
    } catch (error) { return { authorized: false, reason: 'check_failed', message: cleanMessage(error.message) }; }
  }
  const auth = await authLib.getAuthContext(PROFILE);
  const xiantao = await lib('xiantao');
  const plots = await lib('xiantao-plot');
  const getSchema = async () => {
    const storage = await lib('storage');
    const menu = await xiantao.resolveToolMenuByCode(auth, await storage.resolveXiantaoToolProductUuid(), TOOL);
    const schema = await xiantao.fetchAllPlotArgs(auth, { moduleId: TOOL, uuid: menu.uuid });
    return { menu, schema };
  };
  if (action === 'inspect') {
    const { menu, schema } = await getSchema();
    return { module_id: TOOL, uuid: menu.uuid, route: menu.route, title: menu.title,
      args_main: schema.args_main || [], args_specific: schema.args_specific || [], args_data: schema.args_data || [], notice: schema.notice || '' };
  }
  if (action === 'prepare') {
    const plot = await lib('plot');
    return prepareWithCheckpoint({ root, options,
      getSchema: async () => {
        const metadata = await getSchema();
        const inputs = await lib('tool-inputs');
        const fields = inputs.listXiantaoUploadFields(metadata.schema.args_data || []);
        if (fields.length !== 1) throw new Error('The current violin tool does not expose exactly one upload field.');
        return { ...metadata, field: fields[0] };
      },
      uploadFile: async (file, onUploadStarted) => {
        const originalFetch = globalThis.fetch;
        globalThis.fetch = async (input, init) => {
          if (String(init?.method || 'GET').toUpperCase() === 'POST' && init?.body instanceof FormData && init.body.has('file')) await onUploadStarted();
          return originalFetch(input, init);
        };
        try { return await plot.uploadFile(auth, file); }
        finally { globalThis.fetch = originalFetch; }
      },
      verifyUpload: input => plots.verifyXiantaoPlotUpload(auth, input),
    });
  }
  if (action === 'submit') return plots.submitXiantaoPlot(auth, options.prepared);
  const history = await lib('history');
  if (action === 'history') {
    const records = []; let page = 1; let last = 1;
    do { const result = await history.fetchXiantaoHistoryRecords(auth, { currentPage: page }); records.push(...result.records); last = result.lastPage; page += 1; } while (page <= last);
    return records.map(record => ({ fuid: record.fuid?.trim(), module_id: record.module_id?.trim(), status: recordStatus(record), time: record.time || '' }));
  }
  if (action === 'view') return history.fetchXiantaoHistoryDownloadButtons(auth, { fuid: options.fuid });
  if (action === 'download') {
    const output = path.resolve(options.output);
    const allowed = path.join(root, '.sandbox', 'runs') + path.sep;
    if (!output.startsWith(allowed)) throw new Error('The download path leaves the sandbox runs directory.');
    const resolved = options.item.direct_url ? { url: options.item.direct_url }
      : await plots.resolveXiantaoDownload(auth, { item: options.item, moduleId: options.moduleId, uuid: options.uuid });
    const download = await lib('download'); await download.downloadToPath(resolved.url, output);
    return { saved: true };
  }
  throw new Error('Unknown worker action.');
}

async function runAction(action, options = {}) {
  const root = resolveRoot(options.root);
  const { root: ignored, ...parameters } = options;
  return createAdapter({ root }).runAction(action, parameters);
}

module.exports = { runAction, createAdapter, resolveRoot, childEnvironment, cleanMessage, digest, inferHistory, validGraph, classifyAuthorization, snapshotInput, prepareWithCheckpoint };

if (require.main === module) {
  (async () => {
    if (process.argv[2] === '--worker') {
      let input = ''; for await (const chunk of process.stdin) input += chunk;
      return remoteWorker(JSON.parse(input));
    }
    const action = process.argv[2];
    const index = process.argv.indexOf('--json');
    const options = index >= 0 && process.argv[index + 1] ? JSON.parse(process.argv[index + 1]) : {};
    return runAction(action, options);
  })().then(data => console.log(JSON.stringify({ ok: true, data }, null, 2)))
    .catch(error => { console.log(JSON.stringify({ ok: false, message: cleanMessage(error.message) }, null, 2)); process.exitCode = 1; });
}
