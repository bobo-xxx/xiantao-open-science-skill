'use strict';

const fs = require('node:fs/promises');
const syncFs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const { classifySchema, filterCatalog, preserveToolMetadata, isNavigationMenu, normalizeCatalog } = require('./catalog.cjs');

const TOOL = 'violin_flat';
const VERSION = '0.1.42';
const SKILL_VERSION = '0.4.0';
const PROFILE = 'aipoch-sandbox';
const API = 'https://agent.helixlife.cn';
const GRAPH_TYPES = new Set(['pdf', 'png', 'svg', 'tiff', 'jpeg', 'eps']);
const LEGACY_TOOLS = new Set(['violin_flat', 'gsea_analysis', 'gsea_plot', 'gsea_customize']);
const CLOUD_OPTION_KEYS = ['data_filter', 'data_process'];
const CREDENTIAL_ENV = 'XIANTAO_AUTH_TOKEN';

function catalogPath(root) {
  const bundled = path.join(root, 'references', 'adapted-tools.json');
  return syncFs.existsSync(bundled) ? bundled : path.join(root, 'skills', 'xiantao', 'references', 'adapted-tools.json');
}

function assertAnalysisMenu(menu) {
  if (isNavigationMenu(menu)) throw new Error('This entry is a navigation category. Choose a specific analysis tool from the catalog.');
}

function toolId(value = TOOL, root) {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(value)) throw new Error('Choose a tool from the adapted tool catalog.');
  if (LEGACY_TOOLS.has(value)) return value;
  const directory = root || resolveRoot();
  const local = path.join(directory, '.sandbox', 'tool-cache', 'catalog.json');
  const catalog = normalizeCatalog(JSON.parse(syncFs.readFileSync(syncFs.existsSync(local) ? local : catalogPath(directory), 'utf8')));
  const entry = catalog.tools.find(tool => tool.id === value) || catalog.navigation.find(menu => menu.id === value);
  if (!entry) throw new Error('Choose a tool from the adapted tool catalog.');
  assertAnalysisMenu(entry);
  return value;
}

function resolveRoot(explicitRoot) {
  if (explicitRoot) return path.resolve(explicitRoot);
  const metadata = path.resolve(__dirname, '..', 'runtime-root.json');
  if (syncFs.existsSync(metadata)) return path.resolve(JSON.parse(syncFs.readFileSync(metadata, 'utf8')).root);
  const developmentRoot = path.resolve(__dirname, '../../..');
  const developmentManifest = path.join(developmentRoot, 'package.json');
  if (syncFs.existsSync(developmentManifest) && JSON.parse(syncFs.readFileSync(developmentManifest, 'utf8')).name === 'xiantao-open-science-sandbox') return developmentRoot;
  let candidate = __dirname;
  while (path.dirname(candidate) !== candidate) {
    if (syncFs.existsSync(path.join(candidate, 'references', 'adapted-tools.json')) &&
        syncFs.existsSync(path.join(candidate, 'vendor', 'xiantao', 'package.json'))) return candidate;
    const manifest = path.join(candidate, 'package.json');
    if (syncFs.existsSync(manifest)) {
      const data = JSON.parse(syncFs.readFileSync(manifest, 'utf8'));
      if (data.name === 'xiantao-open-science-sandbox') return candidate;
    }
    candidate = path.dirname(candidate);
  }
  throw new Error('The sandbox runtime root could not be located.');
}

function xiantaoPackageRoot(root) {
  const bundled = path.join(root, 'vendor', 'xiantao');
  return syncFs.existsSync(path.join(bundled, 'package.json')) ? bundled : path.join(root, 'node_modules', '@helixlife-ai', 'xiantao');
}

async function readSpreadsheet(root, file) {
  const bundled = path.join(root, 'vendor', 'xlsx', 'xlsx.cjs');
  const xlsx = require(syncFs.existsSync(bundled) ? bundled : path.join(root, 'node_modules', 'xlsx'));
  return { xlsx, workbook: xlsx.read(await fs.readFile(file), { type: 'buffer', dense: true }) };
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
  const environment = { ...process.env };
  for (const key of Object.keys(environment)) {
    if (/^(DEBUG_MODE|DEBUGMODE|XIANTAO_|XTZ_BUILD_|OPEN_SCIENCE_|npm_config_)/i.test(key) ||
        /(?:^|_)(?:API_KEY|AUTH_TOKEN)$/i.test(key) ||
        /^(NODE_OPTIONS|NODE_PATH|CODEX_HOME|CODEX_PATH|XT_TOKEN|DEFAULT_AUTH_REQUEST|MODEL_PROVIDER|ELECTRON_RUN_AS_NODE)$/i.test(key)) delete environment[key];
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

function createRemote(root, credentialToken) {
  const hasCredentialProvider = credentialToken !== undefined;
  return async (action, options) => {
    if (hasCredentialProvider && action === 'login') throw new Error('Run the local Xiantao connector setup to authorize this account.');
    if (hasCredentialProvider && !credentialToken) {
      if (action === 'status') return { authorized: false, reason: 'missing_token' };
      throw new Error('The Open-Science connector has no bound Xiantao credential.');
    }
    const cwd = path.join(root, '.sandbox', 'worker');
    await ensureOwnedDirectory(root, '.sandbox/worker');
    await ensureOwnedDirectory(root, '.sandbox/tmp');
    if (!hasCredentialProvider) await ensureOwnedDirectory(root, '.sandbox/xiantao-home/.config/helixlife');
    const env = childEnvironment(root);
    if (hasCredentialProvider) env[CREDENTIAL_ENV] = credentialToken;
    return new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [__filename, hasCredentialProvider ? '--credential-worker' : '--worker'], {
        cwd, env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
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
          reject(new Error(cleanMessage(omitCredential(output ? error.message : errors || `Worker exited ${code}.`, credentialToken))));
        }
      });
      child.stdin.end(JSON.stringify({ root, action, options }));
    });
  };
}

function omitCredential(value, token) {
  return token && typeof value === 'string' ? value.replaceAll(token, '[credential redacted]') : value;
}

function createCredentialRemote(root, token) {
  return createRemote(path.resolve(root), typeof token === 'string' ? token.trim() : '');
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

async function fileSummary(file, field) {
  const absolute = path.resolve(file || '');
  const extension = path.extname(absolute).slice(1).toLowerCase();
  const advertised = field ? field.limit_ext : ['xlsx'];
  const allowed = Array.isArray(advertised) ? advertised : typeof advertised === 'string' ? advertised.split(/[,\s|]+/) : [];
  if (allowed.length && !allowed.some(value => ['*', '*.*', extension].includes(String(value).replace(/^\./, '').toLowerCase()))) {
    throw new Error(`The ${field?.key || 'main'} input accepts ${allowed.join(', ')} files.`);
  }
  const stat = await fs.stat(absolute);
  if (!stat.isFile() || stat.size === 0) throw new Error('The input file is empty or unavailable.');
  if (field?.limit_size && stat.size > Number(field.limit_size) * 1024 * 1024) throw new Error(`The ${field.key} file exceeds its ${field.limit_size} MB limit.`);
  const content = await fs.readFile(absolute);
  return { path: absolute, name: path.basename(absolute), bytes: stat.size, sha256: crypto.createHash('sha256').update(content).digest('hex') };
}

function uploadFields(schema) {
  return (schema.args_data || []).filter(field => field.type === 'XTUpload');
}

function recordOptions(schema, key = 'main') {
  const field = (schema.args_data || []).find(item => item.type === 'XTRecord' && item.key === key);
  if (!field) throw new Error('The tool does not expose the requested record input.');
  let candidates = (Array.isArray(field.options) ? field.options : []).filter(item => item && typeof item.record_id === 'string' && item.record_id.trim());
  if (!candidates.length && field.default_value?.record_id) candidates = [field.default_value];
  return candidates.map(item => ({ key, label: field.label || '', moduleId: item.module_id || '',
    moduleName: item.module_name || '', recordId: item.record_id, recordName: item.record_name || '', time: item.time || '' }));
}

function demoInput(schema) {
  const fields = uploadFields(schema);
  if (!fields.length || fields.some(field => !field.default_value?.file_oss || !field.default_value?.file_name || !Number.isFinite(field.default_value.file_size))) {
    throw new Error('The current tool schema has no complete demo input.');
  }
  return { kind: 'demo', uploads: fields.map(field => ({ key: field.key, label: field.label || '', upload: {
    fileName: field.default_value.file_name, fileOss: field.default_value.file_oss, fileSize: field.default_value.file_size,
  } })) };
}

function publicInput(input) {
  if (!input.kind) return { name: input.name, bytes: input.bytes, sha256: input.sha256 };
  if (input.kind === 'upload') return { kind: 'upload', files: Object.fromEntries(Object.entries(input.files).map(([key, file]) => [key,
    { name: file.name, bytes: file.bytes, sha256: file.sha256 }])) };
  if (input.kind === 'record') return { kind: 'record', record: input.record };
  if (input.kind === 'cloud') return { kind: 'cloud', cloud: input.cloud };
  if (input.kind === 'none') return { kind: 'none' };
  return { kind: 'demo', files: input.uploads.map(item => ({ key: item.key, name: item.upload.fileName })) };
}

function inputValues(input) {
  if (input.kind !== 'cloud') return input;
  return { kind: 'cloud', key: input.cloud.key, data_id: input.cloud.record.data_id,
    data_filter: input.cloud.record.data_filter?.value ?? null, data_process: input.cloud.record.data_process?.value ?? null };
}

function cloudOptionValues(input) {
  if (input.kind !== 'cloud') return {};
  return Object.fromEntries(CLOUD_OPTION_KEYS.filter(key => Object.hasOwn(input.cloud.record[key] || {}, 'value'))
    .map(key => [key, input.cloud.record[key].value]));
}

function cloudOptions(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('cloud_options must be a JSON object.');
  safeJson(value);
  for (const [key, selected] of Object.entries(value)) {
    if (!CLOUD_OPTION_KEYS.includes(key)) throw new Error('cloud_options supports only data_filter and data_process.');
    if (typeof selected !== 'string') throw new Error(`cloud_options.${key} must use an original service string value.`);
  }
  return value;
}

function applyCloudOptions(input, values, validateChoices = true) {
  if (input.kind !== 'cloud') throw new Error('cloud_options requires a cloud input.');
  const next = structuredClone(input);
  for (const [key, value] of Object.entries(cloudOptions(values))) {
    const field = next.cloud.record[key];
    if (!field || !Object.hasOwn(field, 'value')) throw new Error(`The selected cloud record has no ${key} option.`);
    if (validateChoices && value !== field.value && (!Array.isArray(field.options) || !field.options.includes(value))) {
      throw new Error(`cloud_options.${key} must match a current service option: ${JSON.stringify(field.options || [])}.`);
    }
    field.value = value;
  }
  return next;
}

function cloudDataSchema(state) {
  const input = state.prepared?.input || state.input;
  const schema = structuredClone(state.prepared?.argsDataSchema || state.parameter_schema?.args_data || []);
  const field = schema.find(item => item.type === 'XTCloud' && item.key === input.cloud.key);
  if (field) field.default_value = structuredClone(input.cloud.record);
  else schema.push({ key: input.cloud.key, label: input.cloud.label || '', type: 'XTCloud', default_value: structuredClone(input.cloud.record) });
  return schema;
}

async function checkInput(root, input, schema, tool) {
  const fields = uploadFields(schema);
  if (input.kind !== 'upload') return;
  const keys = Object.keys(input.files);
  if (keys.some(key => !fields.some(field => field.key === key)) ||
      fields.some(field => (field.file_require || field.required) && !keys.includes(field.key))) {
    throw new Error('The named files must match the required upload fields in the current schema.');
  }
  for (const [key, file] of Object.entries(input.files)) {
    const current = await fileSummary(file.path, fields.find(field => field.key === key));
    if (current.sha256 !== file.sha256) throw new Error('The input file changed. Create and approve a new plan.');
    if (!LEGACY_TOOLS.has(tool)) continue;
    const { xlsx, workbook } = await readSpreadsheet(root, current.path);
    if (!workbook.SheetNames.length) throw new Error('The input has no worksheets.');
    const rows = xlsx.utils.sheet_to_json(workbook.Sheets[workbook.SheetNames[0]], { header: 1, blankrows: false });
    if (rows.length < 2) throw new Error(`The ${key} input needs a header and data rows.`);
    if (['gsea_analysis', 'gsea_customize'].includes(tool) && key !== 'gene_set') {
      if (rows[0].length !== 2 || rows.slice(1).some(row => row.length !== 2 || row[0] === undefined || row[0] === '' ||
          row[1] === undefined || String(row[1]).trim() === '' || !Number.isFinite(Number(row[1])))) {
        throw new Error('GSEA input requires two columns containing molecule IDs and numeric ranking values.');
      }
    }
    if (tool === 'gsea_customize' && key === 'gene_set' && rows[0].some(value => value === undefined || String(value).trim() === '')) throw new Error('Each gene-set column needs a name.');
  }
}

async function snapshotNamedInput(root, id, key, source) {
  if (!/^[a-zA-Z0-9_-]+$/.test(key)) throw new Error('Unsupported upload field key.');
  const content = await fs.readFile(source.path);
  if (crypto.createHash('sha256').update(content).digest('hex') !== source.sha256) throw new Error('The input file changed before snapshot creation.');
  const directory = await ensureOwnedDirectory(root, `.sandbox/runs/${runIdentifier(id)}/input`);
  const snapshot = path.join(directory, `${key}${path.extname(source.name).toLowerCase()}`);
  try { await fs.writeFile(snapshot, content, { flag: 'wx', mode: 0o600 }); }
  catch (error) { if (error.code !== 'EEXIST') throw error; }
  const stat = await fs.lstat(snapshot);
  if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('The input snapshot must be a regular file.');
  const saved = await fs.readFile(snapshot);
  if (crypto.createHash('sha256').update(saved).digest('hex') !== source.sha256) throw new Error('The input snapshot differs from the approved file.');
  return snapshot;
}

async function prepareInputsWithCheckpoint({ root, options, getSchema, uploadFile, verifyUpload, refreshParameters }) {
  const id = runIdentifier(options.run_id);
  const file = path.join(root, '.sandbox', 'runs', id, 'prepare-checkpoint.json');
  const requestDigest = digest({ tool: options.tool, input: options.input, requested: options.requested });
  const version = options.state_version >= 3 ? 3 : 2;
  let checkpoint = await readJson(file, null);
  if (checkpoint && (checkpoint.schema_version !== version || checkpoint.request_digest !== requestDigest)) throw new Error('The preparation checkpoint does not match the approved request.');
  if (!checkpoint) {
    const metadata = await getSchema();
    await checkInput(root, options.input, metadata.schema, options.tool);
    checkpoint = { schema_version: version, run_id: id, request_digest: requestDigest, phase: 'snapshot_ready', metadata, files: {} };
    if (options.input.kind === 'upload') {
      for (const [key, source] of Object.entries(options.input.files)) {
        const snapshot = await snapshotNamedInput(root, id, key, source);
        checkpoint.files[key] = { phase: 'snapshot_ready', snapshot };
      }
    }
    await writeJson(file, checkpoint);
  }
  await checkInput(root, options.input, checkpoint.metadata.schema, options.tool);
  if (checkpoint.phase === 'verified') return checkpoint.prepared;
  const { schema, menu } = checkpoint.metadata;
  let input;
  let duid = schema.id?.duid || '';
  let finalSchema = schema.args_main;
  if (options.input.kind === 'record') {
    const selected = recordOptions(schema, options.input.record.key).find(record => record.recordId === options.input.record.recordId);
    if (!selected || digest(selected) !== digest(options.input.record)) throw new Error('The selected analysis record changed or is unavailable. Inspect and create a new plan.');
    input = { kind: 'record', record: options.input.record };
  } else if (options.input.kind === 'cloud') {
    const field = (schema.args_data || []).find(item => item.type === 'XTCloud' && item.key === options.input.cloud.key);
    if (!field || !options.input.cloud.record?.data_id) throw new Error('Choose a cloud record from the current input field.');
    input = structuredClone(checkpoint.metadata.cloud_input || options.input);
    duid ||= 'cloud';
  } else if (options.input.kind === 'none') {
    if ((schema.args_data || []).length) throw new Error('This tool requires an input selection.');
    input = { kind: 'none' };
  } else if (options.input.kind === 'demo') {
    if (digest(demoInput(schema)) !== digest(options.input)) throw new Error('The demo input changed. Create a new plan.');
    input = { kind: 'upload', uploads: options.input.uploads };
  } else {
    const uploads = [];
    for (const [key, entry] of Object.entries(checkpoint.files)) {
      if (entry.phase === 'upload_started') throw new Error(`The previous ${key} upload outcome is unknown. Resume the existing preparation.`);
      if (entry.phase === 'snapshot_ready') {
        await snapshotNamedInput(root, id, key, options.input.files[key]);
        entry.upload = await uploadFile(entry.snapshot, async () => {
          entry.phase = 'upload_started'; checkpoint.phase = 'upload_started'; await writeJson(file, checkpoint);
        });
        entry.phase = 'uploaded'; checkpoint.phase = 'uploaded'; await writeJson(file, checkpoint);
      }
      const field = uploadFields(schema).find(item => item.key === key);
      uploads.push({ key, label: field.label || '', upload: entry.upload });
    }
    const verified = await verifyUpload({ argsMain: mergeMainParameters(mainDefaults(schema.args_main), options.requested.args_main),
      moduleId: options.tool, uploads, uuid: menu.uuid });
    duid = verified.duid;
    finalSchema = verified.schema?.length ? verified.schema : schema.args_main;
    input = { kind: 'upload', uploads };
  }
  if (!duid && input.kind !== 'none') throw new Error('The current schema did not provide an input duid.');
  checkpoint.prepared = { agent: PROFILE, moduleId: options.tool, route: menu.route, uuid: menu.uuid, duid,
    argsMain: mergeMainParameters(mainDefaults(finalSchema), options.requested.args_main),
    argsSpecific: merge(specificDefaults(schema.args_specific), options.requested.args_specific), input,
    schema: finalSchema, argsSpecificSchema: schema.args_specific || [] };
  if (version >= 3) {
    checkpoint.prepared.argsDataSchema = schema.args_data || [];
    checkpoint.prepared.overrides = structuredClone(options.requested);
    checkpoint.prepared = await refreshParameters(checkpoint.prepared);
  }
  checkpoint.phase = 'verified';
  await writeJson(file, checkpoint);
  return checkpoint.prepared;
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
  if (state.schema_version >= 2) return digest({ tool: state.tool, input: state.input, prepared: state.prepared, api: API });
  return digest({ tool: state.tool, input_sha256: state.input.sha256, prepared: state.prepared, api: API });
}

function publicRun(state) {
  const isCloud = state.input.kind === 'cloud';
  const planned = state.planned_parameters && isCloud
    ? { ...state.planned_parameters, cloud_options: cloudOptionValues(state.input) } : state.planned_parameters;
  return {
    run_id: state.run_id, state: state.state, tool: state.tool,
    skill_version: state.skill_version || SKILL_VERSION, cli_version: state.cli_version || VERSION,
    module_version: state.module_version ?? null, route: state.prepared?.route || state.route || null,
    prepare_phase: state.prepare_phase || null,
    input: publicInput(state.input),
    planned_parameters: planned,
    final_parameters: state.prepared ? { args_main: state.prepared.argsMain, args_specific: state.prepared.argsSpecific,
      ...(isCloud ? { cloud_options: cloudOptionValues(state.prepared.input) } : {}) } : null,
    ...(state.schema_version >= 3 ? { parameter_schema: state.prepared
      ? { args_main: state.prepared.schema || [], args_specific: state.prepared.argsSpecificSchema || [],
        ...(isCloud ? { args_data: cloudDataSchema(state) } : {}) }
      : { ...state.parameter_schema, ...(isCloud ? { args_data: cloudDataSchema(state) } : {}) } } : {}),
    ...(state.pending_cloud_options ? { pending_cloud_options: structuredClone(state.pending_cloud_options) } : {}),
    ...(state.pending_parameter_update ? { pending_parameter_update: structuredClone(state.pending_parameter_update.request) } : {}),
    approval_digest: state.approval_digest,
    submit_digest: state.prepared ? preparedDigest(state) : null,
    requires_confirmation: Boolean(state.prepared && state.submit_approved_digest !== preparedDigest(state)),
    privacy: state.prepared?.privacy || null,
    history: state.history ? { fuid: state.history.fuid, status: state.history.status, time: state.history.time } : null,
    remote_task_ids: [...new Set([state.history?.fuid, ...(state.result?.downloads || []).map(item => item.fuid)]
      .filter(value => typeof value === 'string' && value.trim()).map(value => value.trim()))],
    artifacts: state.artifacts || [],
    saved_result: state.saved_result ? { status: state.saved_result.status, name: state.saved_result.name,
      fuid: state.saved_result.fuid, record: state.saved_result.record || null, candidates: state.saved_result.candidates || [] } : null,
    message: state.message || null,
  };
}

function recordStatus(record) {
  return String(record?.status || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

function submissionRejected(message) {
  return /^文件丢失(?:-\d+)?$/.test(String(message || '').trim());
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

function safeArtifactName(value) {
  const name = path.win32.basename(String(value || '')).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/[. ]+$/, '').slice(-120);
  return name && !/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(name) ? name : 'result.bin';
}

function validData(buffer, extension) {
  if (!buffer.length || (extension !== 'html' && /^\s*(?:<!doctype\s+html|<html[\s>])/i.test(buffer.subarray(0, 512).toString()))) return false;
  if (['xlsx', 'docx', 'zip'].includes(extension)) return buffer.subarray(0, 2).toString() === 'PK';
  if (['csv', 'tsv', 'txt', 'json'].includes(extension)) return !buffer.includes(0);
  return true;
}

function cleanSearchValue(value) {
  if (typeof value === 'string') return value.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
  if (Array.isArray(value)) return value.map(cleanSearchValue);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, cleanSearchValue(item)]));
  return value;
}

function searchChoice(raw, index) {
  const value = cleanSearchValue(raw);
  const label = typeof value === 'string' ? value : value && ['label', 'variable', 'name', 'value', 'title']
    .map(key => value[key]).find(item => typeof item === 'string' && item.trim());
  return { index, label: label || JSON.stringify(value), raw, value,
    value_type: Array.isArray(value) ? 'array' : value && typeof value === 'object' ? 'object' : typeof value };
}

async function refreshPreparedParameters(prepared, changes, { updateArgs, buildArgsData, findCloudInput }) {
  const next = structuredClone(prepared);
  if (changes.cloud_options !== undefined) next.input = applyCloudOptions(next.input, changes.cloud_options);
  next.overrides = {
    args_main: merge(next.overrides?.args_main, changes.args_main || {}),
    args_specific: merge(next.overrides?.args_specific, changes.args_specific || {}),
  };
  next.argsMain = mergeMainParameters(next.argsMain, changes.args_main || {});
  next.argsSpecific = merge(next.argsSpecific, changes.args_specific || {});
  const inputKeys = next.input.kind === 'cloud' ? [next.input.cloud.key] : [];
  const keys = [...new Set([...inputKeys, ...Object.keys(next.overrides.args_specific)])];
  for (const key of keys) {
    const schema = await updateArgs({ argsData: buildArgsData(next.duid, next.input), argsKey: key,
      argsMain: next.argsMain, argsSpecific: next.argsSpecific, moduleId: next.moduleId, uuid: next.uuid });
    if (schema.id?.duid && next.input.kind === 'cloud') next.duid = schema.id.duid;
    if (Array.isArray(schema.args_main)) {
      next.schema = schema.args_main;
      next.argsMain = mergeMainParameters(mainDefaults(next.schema), next.overrides.args_main);
    }
    if (Array.isArray(schema.args_specific)) {
      next.argsSpecificSchema = schema.args_specific;
      next.argsSpecific = merge(specificDefaults(next.argsSpecificSchema), next.overrides.args_specific);
    }
    if (Array.isArray(schema.args_data)) {
      next.argsDataSchema = schema.args_data;
      if (next.input.kind === 'cloud') {
        const cloud = findCloudInput(schema.args_data);
        if (cloud) {
          if (cloud.key !== next.input.cloud.key || cloud.record.data_id !== next.input.cloud.record.data_id) {
            throw new Error('The parameter response changed the selected cloud dataset. Create a new plan.');
          }
          next.input.cloud = cloud;
        }
      }
    }
  }
  return next;
}

function assertPreparedIdentity(state, prepared) {
  if (prepared.moduleId !== state.tool) throw new Error('The prepared tool differs from the approved tool.');
  if (state.tool_identity && (prepared.uuid !== state.tool_identity.uuid || prepared.route !== state.tool_identity.route)) {
    throw new Error('The prepared tool identity differs from the approved tool.');
  }
  if (state.schema_version >= 3 && prepared.input.kind !== (state.input.kind === 'demo' ? 'upload' : state.input.kind)) {
    throw new Error('The prepared input mode differs from the approved input.');
  }
  if (state.input.kind === 'cloud' && (prepared.input.cloud.key !== state.input.cloud.key ||
      prepared.input.cloud.record.data_id !== state.input.cloud.record.data_id)) throw new Error('The prepared cloud dataset differs from the approved input.');
  if (state.input.kind === 'record' && (prepared.input.record.key !== state.input.record.key ||
      prepared.input.record.recordId !== state.input.record.recordId)) throw new Error('The prepared record differs from the approved input.');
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
      schema_version: state.schema_version, ...publicRun(state),
      created_at: state.created_at, updated_at: state.updated_at,
      events: state.events,
    });
  };
  const event = (state, type, details = {}) => { state.events.push({ time: now(), type, ...details }); };
  const localCatalog = path.join(root, '.sandbox', 'tool-cache', 'catalog.json');
  const loadCatalog = async () => normalizeCatalog((await readJson(localCatalog, null)) || (await readJson(catalogPath(root))));

  async function rememberInspection(tool, metadata, error) {
    if (!syncFs.existsSync(localCatalog) && !syncFs.existsSync(catalogPath(root))) return;
    return withLock(path.join(root, '.sandbox', 'tool-cache', 'catalog.lock'), async () => {
      const catalog = await loadCatalog();
      const index = catalog.tools.findIndex(item => item.id === tool);
      if (index < 0) return;
      const entry = error ? catalog.tools[index] : preserveToolMetadata(catalog.tools[index], { id: tool, uuid: metadata.uuid, route: metadata.route });
      catalog.tools[index] = entry;
      entry.schema_inspection = { status: error ? 'failed' : 'available', queried_at: now(),
        ...(error ? { error: cleanMessage(error.message) } : { sha256: digest(metadata) }) };
      if (error) entry.integration_status = 'service-blocked';
      else {
        const capability = classifySchema(metadata);
        entry.integration_status = capability.mode === 'unsupported' ? 'unsupported' : 'integrated';
        entry.input = { ...entry.input, mode: capability.mode, sources: capability.sources, fields: capability.fields,
          schema_source: 'authenticated-dynamic-inspect-and-prepare' };
        entry.schema_summary = { input_types: capability.input_types,
          main_parameter_types: capability.main_parameter_types, specific_parameter_types: capability.specific_parameter_types,
          dynamic_specific_fields: capability.dynamic_specific_fields, unsupported_reasons: capability.unsupported_reasons };
        entry.route = metadata.route;
        entry.uuid = metadata.uuid;
      }
      await writeJson(localCatalog, normalizeCatalog(catalog));
    });
  }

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

  async function editPreparedParameters(state, options) {
    if (state.state !== 'prepared') throw new Error('Parameters can be edited only before submission.');
    const pending = state.pending_parameter_update;
    const editingCloud = options.cloud_options !== undefined || Boolean(pending);
    const changes = {
      args_main: merge(pending?.request.args_main, safeJson(options.args_main || {})),
      args_specific: merge(pending?.request.args_specific, safeJson(options.args_specific || {})),
    };
    if (editingCloud && state.input.kind !== 'cloud') throw new Error('cloud_options requires a cloud input.');
    const desiredCloud = editingCloud ? { ...pending?.request.cloud_options, ...state.pending_cloud_options,
      ...cloudOptions(options.cloud_options || {}) } : null;
    const wasApproved = pending?.was_submit_approved ?? (state.submit_approved_digest === preparedDigest(state));
    const previous = pending?.before_values_digest || digest({ values: parameterValues({ args_main: state.prepared.argsMain, args_specific: state.prepared.argsSpecific }),
      input: inputValues(state.prepared.input) });
    if (editingCloud) {
      state.pending_parameter_update = { request: { ...changes, cloud_options: desiredCloud },
        before_values_digest: previous, was_submit_approved: wasApproved };
      state.pending_cloud_options = desiredCloud;
      delete state.submit_approved_digest;
      event(state, 'cloud_options_update_started', { requested: desiredCloud });
      await save(state);
    }
    try {
      const candidate = structuredClone(state.prepared);
      if (editingCloud) candidate.input = applyCloudOptions(candidate.input, desiredCloud, false);
      if (state.schema_version >= 3) {
        const prepared = await remote('update_parameters', { prepared: candidate, ...changes,
          ...(editingCloud ? { cloud_options: desiredCloud } : {}) });
        assertPreparedIdentity(state, prepared);
        if (prepared.input.kind === 'upload' && digest(prepared.input) !== digest(state.prepared.input)) throw new Error('The parameter update changed the prepared uploads.');
        state.prepared = prepared;
      } else {
        state.prepared.argsMain = mergeMainParameters(state.prepared.argsMain, changes.args_main);
        state.prepared.argsSpecific = merge(state.prepared.argsSpecific, changes.args_specific);
      }
      delete state.pending_parameter_update;
      if (state.pending_cloud_options) {
        const actual = cloudOptionValues(state.prepared.input);
        const mismatch = Object.entries(state.pending_cloud_options).some(([key, value]) => actual[key] !== value);
        if (mismatch) {
          state.message = `cloud_options were not applied as requested. Requested ${JSON.stringify(state.pending_cloud_options)}; actual ${JSON.stringify(actual)}.`;
          event(state, 'cloud_options_not_applied', { requested: state.pending_cloud_options, actual });
        } else {
          event(state, 'cloud_options_applied', { requested: state.pending_cloud_options, actual });
          delete state.pending_cloud_options;
          state.message = null;
        }
      } else if (editingCloud) state.message = null;
      const current = digest({ values: parameterValues({ args_main: state.prepared.argsMain, args_specific: state.prepared.argsSpecific }),
        input: inputValues(state.prepared.input) });
      if (wasApproved && previous === current && !state.pending_cloud_options) state.submit_approved_digest = preparedDigest(state);
      event(state, 'prepared_parameters_updated');
      await save(state);
      return publicRun(state);
    } catch (error) {
      if (state.pending_cloud_options) {
        state.message = `cloud_options update failed: ${cleanMessage(error.message)} Retry prepare for this run with the pending cloud_options.`;
        event(state, 'cloud_options_update_failed', { requested: state.pending_cloud_options, message: state.message });
        await save(state);
      }
      throw error;
    }
  }

  const actions = {
    async doctor() {
      const manifest = await readJson(path.join(xiantaoPackageRoot(root), 'package.json'));
      return { root, node: process.version, xiantao: manifest.version, expected_version: VERSION,
        version_supported: manifest.version === VERSION, api: API,
        credential_home: path.join(root, '.sandbox', 'xiantao-home') };
    },
    async login() { return remote('login', {}); },
    async status() { return remote('status', {}); },
    async catalog(options = {}) {
      if (options.refresh) {
        const menus = await remote('menus', {});
        await withLock(path.join(root, '.sandbox', 'tool-cache', 'catalog.lock'), async () => {
          const current = await loadCatalog();
          const existing = new Map([...current.navigation, ...current.tools].map(item => [item.id, item]));
          const tools = menus.map(menu => {
            const id = menu.id || menu.module_id || menu.code;
            const previous = existing.get(id);
            const entry = { id, title: id.replace(/_/g, ' '), purpose: 'Inspect the current tool schema to select inputs and parameters.',
              input: { sources: [], fields: [] }, outputs: ['service-returned-files-or-body', 'skill-side-run-record'],
              verification: 'not-validated', integration_status: 'discovered',
              ...(previous ? preserveToolMetadata(previous, { id, uuid: menu.uuid, route: menu.route }) : {}) };
            return { ...entry,
              service_title: menu.title, uuid: menu.uuid, route: menu.route, category: menu.category || '',
              directory_marked: Boolean(menu.directory_marked ?? menu.is_directory ?? entry.directory_marked) };
          });
          await writeJson(localCatalog, normalizeCatalog({ ...current, navigation: [],
            snapshot: { ...current.snapshot, menus_refreshed_at: now() }, tools }));
        });
      }
      return filterCatalog(await loadCatalog(), options);
    },
    async inspect(options = {}) {
      const tool = toolId(options.tool, root);
      try {
        const result = await remote('inspect', { tool });
        await writeJson(path.join(root, '.sandbox', 'tool-cache', `${tool}.json`), result);
        await rememberInspection(tool, result);
        return result;
      } catch (error) {
        await rememberInspection(tool, null, error);
        throw error;
      }
    },
    async cloud(options) {
      const tool = toolId(options.tool, root);
      return remote('cloud', { ...options, tool });
    },
    async specific_search(options) {
      const state = await load(options.run_id);
      if (state.state !== 'prepared') throw new Error('Prepare the selected input before searching parameter choices.');
      const field = state.prepared.argsSpecificSchema?.find(item => item.key === options.key);
      if (!field || !/Search/.test(field.type || '')) throw new Error('Choose a dynamic search field from the current prepared schema.');
      if (typeof options.query !== 'string' || !options.query.trim()) throw new Error('Provide a search query.');
      return remote('specific_search', { prepared: state.prepared, key: options.key, query: options.query });
    },
    async plan(options) {
      const tool = toolId(options.tool, root);
      if (tool !== TOOL || options.input) {
        if (options.file && options.input) throw new Error('Choose either file or input for this plan.');
        const metadata = await actions.inspect({ tool });
        const capability = classifySchema(metadata);
        if (capability.mode === 'unsupported') throw new Error(capability.unsupported_reasons.join(' '));
        const selected = options.input || { kind: 'upload', files: { main: options.file } };
        const expected = selected.kind === 'demo' ? 'upload' : selected.kind;
        if (expected !== capability.mode) throw new Error(`This tool requires ${capability.mode} input according to its current schema.`);
        let input;
        if (selected.kind === 'upload') {
          safeJson(selected.files || {});
          const fields = uploadFields(metadata);
          const files = {};
          for (const [key, file] of Object.entries(selected.files || {})) {
            const field = fields.find(item => item.key === key);
            if (!field) throw new Error('The named files must match the current upload fields.');
            files[key] = await fileSummary(file, field);
          }
          if (!Object.keys(files).length) throw new Error('Select the required input files.');
          input = { kind: 'upload', files };
          await checkInput(root, input, metadata, tool);
        } else if (selected.kind === 'demo') input = demoInput(metadata);
        else if (selected.kind === 'record') {
          const candidates = recordOptions(metadata, selected.key || 'main');
          if (!selected.record_id && candidates.length !== 1) throw new Error('Choose an explicit record_id from the current record candidates.');
          const record = selected.record_id ? candidates.find(item => item.recordId === selected.record_id) : candidates[0];
          if (!record) throw new Error('The selected record_id is unavailable in the current schema.');
          input = { kind: 'record', record };
        } else if (selected.kind === 'cloud') {
          if (!selected.data_id) throw new Error('Choose an explicit data_id from the current cloud candidates.');
          const cloud = await remote('select_cloud', { tool, ...selected });
          input = { kind: 'cloud', cloud };
        } else if (selected.kind === 'none') input = { kind: 'none' };
        else throw new Error('Choose upload, demo, record, cloud, or none input.');
        if (options.cloud_options !== undefined) input = applyCloudOptions(input, options.cloud_options);
        const requested = { args_main: safeJson(options.args_main || {}), args_specific: safeJson(options.args_specific || {}) };
        if (tool === 'gsea_plot' && metadata.args_main?.some(section => section.key === 'id_list' && section.form?.some(field => field.key === 'ids'))) {
          const setting = requested.args_main.id_list?.ids;
          const ids = setting && typeof setting === 'object' && Object.hasOwn(setting, 'value') ? setting.value : setting;
          if (ids === undefined || ids === null || String(ids).trim() === '') throw new Error('Select pathway IDs from the analysis result or the user before planning a GSEA plot.');
        }
        const planned = { args_main: mergeMainParameters(mainDefaults(metadata.args_main), requested.args_main),
          args_specific: merge(specificDefaults(metadata.args_specific), requested.args_specific) };
        const version = LEGACY_TOOLS.has(tool) && !['cloud', 'none'].includes(input.kind) ? 2 : 3;
        const state = { schema_version: version, run_id: crypto.randomUUID(), tool, state: 'planned',
          skill_version: SKILL_VERSION, cli_version: VERSION, module_version: null, route: metadata.route || null,
          created_at: now(), input, requested, planned_parameters: planned, events: [] };
        if (version >= 3) {
          state.tool_identity = { module_id: tool, uuid: metadata.uuid, route: metadata.route };
          state.parameter_schema = { args_main: metadata.args_main || [], args_specific: metadata.args_specific || [],
            ...(input.kind === 'cloud' ? { args_data: metadata.args_data || [] } : {}) };
        }
        state.approval_digest = planDigest(state);
        event(state, 'planned'); await save(state);
        return publicRun(state);
      }
      if (options.cloud_options !== undefined) throw new Error('cloud_options requires a cloud input.');
      const input = await fileSummary(options.file);
      const { workbook } = await readSpreadsheet(root, input.path);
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
        if (state.pending_parameter_update) throw new Error('Retry the pending cloud_options parameter update before approving submission.');
        if (options.digest !== preparedDigest(state)) throw new Error('The submitted digest does not match the prepared data.');
        state.submit_approved_digest = options.digest;
        if (state.pending_cloud_options) {
          event(state, 'cloud_options_actual_values_approved', { requested: state.pending_cloud_options,
            actual: cloudOptionValues(state.prepared.input) });
          delete state.pending_cloud_options;
          state.message = null;
        }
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
      if (options.cloud_options !== undefined) {
        cloudOptions(options.cloud_options);
        if (state.input.kind !== 'cloud') throw new Error('cloud_options requires a cloud input.');
      }
      if (state.prepared) {
        if (options.args_main || options.args_specific || options.cloud_options !== undefined) return editPreparedParameters(state, options);
        return publicRun(state);
      }
      if (!['planned', 'prepare_failed', 'preparing'].includes(state.state) || state.upload_approved_digest !== planDigest(state)) throw new Error('Approve the current plan before uploading.');
      if (state.state !== 'planned' && ![1, 2, 3].includes(state.prepare_checkpoint_version)) throw new Error('This older preparation has no reliable upload checkpoint. Its upload will not be repeated automatically.');
      if (options.cloud_options !== undefined) {
        const requestedCloud = { ...state.pending_cloud_options, ...options.cloud_options };
        applyCloudOptions(state.input, requestedCloud, false);
        state.pending_cloud_options = requestedCloud;
        state.pending_parameter_update = {
          request: {
            args_main: merge(state.pending_parameter_update?.request.args_main, safeJson(options.args_main || {})),
            args_specific: merge(state.pending_parameter_update?.request.args_specific, safeJson(options.args_specific || {})),
            cloud_options: requestedCloud,
          },
          before_values_digest: state.pending_parameter_update?.before_values_digest ||
            digest({ values: parameterValues(state.planned_parameters), input: inputValues(state.input) }),
          was_submit_approved: state.pending_parameter_update?.was_submit_approved || false,
        };
        delete state.submit_approved_digest;
        event(state, 'cloud_options_update_requested', { requested: state.pending_parameter_update.request });
      }
      if (state.schema_version === 1) {
        const current = await fileSummary(state.input.path);
        if (current.sha256 !== state.input.sha256) throw new Error('The input file changed. Create and approve a new plan.');
      }
      state.prepare_checkpoint_version = state.schema_version;
      state.state = 'preparing'; event(state, 'upload_preparation_started'); await save(state);
      try {
        state.prepared = await remote('prepare', { tool: state.tool, run_id: state.run_id,
          ...(state.schema_version >= 2 ? { input: state.input } : { file: state.input.path, sha256: state.input.sha256 }),
          state_version: state.schema_version, tool_identity: state.tool_identity, requested: state.requested });
        if (state.schema_version >= 2) assertPreparedIdentity(state, state.prepared);
        state.state = 'prepared';
        state.prepare_phase = 'verified'; state.message = null;
        const final = { args_main: state.prepared.argsMain, args_specific: state.prepared.argsSpecific };
        const inputUnchanged = state.input.kind !== 'cloud' || digest(inputValues(state.input)) === digest(inputValues(state.prepared.input));
        if (state.approved_planned_submit && state.planned_parameters && inputUnchanged && digest(parameterValues(final)) === digest(parameterValues(state.planned_parameters))) {
          if (state.pending_parameter_update) state.pending_parameter_update.was_submit_approved = true;
          else state.submit_approved_digest = preparedDigest(state);
        }
        event(state, 'upload_verified');
      } catch (error) {
        state.state = 'prepare_failed'; state.message = cleanMessage(error.message); event(state, 'prepare_failed');
        state.prepare_phase = (await readJson(path.join(runs, state.run_id, 'prepare-checkpoint.json'), null))?.phase || null;
        await save(state); throw error;
      }
      await save(state);
      if (options.cloud_options !== undefined) return editPreparedParameters(state, options);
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
          state.submission_error = cleanMessage(error.message);
          state.message = state.submission_error;
          state.state = submissionRejected(error.message) ? 'failed' : 'submission_unknown';
          event(state, state.state === 'failed' ? 'submission_rejected' : 'submission_response_unknown');
        }
        await save(state);
        return publicRun(state);
      });
    },
    async resume(options) {
      const state = await load(options.run_id);
      if (['result_ready', 'complete', 'failed'].includes(state.state)) return publicRun(state);
      if (!['submitting', 'submission_unknown', 'submitted', 'running'].includes(state.state)) throw new Error('This run has no submission to resume.');
      if (state.state === 'submission_unknown' && submissionRejected(state.submission_error)) {
        state.state = 'failed'; state.message = state.submission_error;
        event(state, 'submission_rejected'); await save(state);
        return publicRun(state);
      }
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
    async save_result(options) {
      const state = await load(options.run_id);
      if (!['result_ready', 'complete'].includes(state.state)) throw new Error('Complete the analysis before saving its result.');
      const targetTool = state.saved_result?.target_tool || options.target_tool ||
        (['gsea_analysis', 'gsea_customize'].includes(state.tool) ? 'gsea_plot' : null);
      if (!targetTool) throw new Error('Choose the target_tool that will consume the saved analysis record.');
      const recordKey = state.saved_result?.record_key || options.record_key || 'main';
      if ((options.target_tool && options.target_tool !== targetTool) || (options.record_key && options.record_key !== recordKey)) {
        throw new Error('Continue this save with its original target tool and record field.');
      }
      const schema = await actions.inspect({ tool: targetTool });
      const candidates = recordOptions(schema, recordKey);
      const fuids = [...new Set([...(state.result?.downloads || []).map(item => item.fuid), state.history?.fuid].filter(Boolean))];
      if (state.saved_result && options.fuid && options.fuid !== state.saved_result.fuid) throw new Error('This save attempt is bound to its original analysis result fuid.');
      const sourceFuid = state.saved_result?.fuid || options.fuid || (fuids.length === 1 ? fuids[0] : null);
      if (!sourceFuid || !fuids.includes(sourceFuid)) throw new Error('Choose an analysis result fuid from the actual returned task identifiers.');
      // Some completed analyses already appear in the tool's returned record candidates.
      const existing = candidates.find(record => record.moduleId === state.tool && record.recordId === sourceFuid);
      if (existing) {
        if (options.record_id && options.record_id !== existing.recordId) throw new Error('Choose the record_id associated with this analysis result.');
        state.saved_result = { ...state.saved_result, status: 'saved', fuid: sourceFuid, name: existing.recordName,
          target_tool: targetTool, record_key: recordKey,
          record: existing, candidates: [existing], association: 'returned-record-matches-result',
          before_record_ids: state.saved_result?.before_record_ids || candidates.map(item => item.recordId) };
        state.message = null; event(state, 'existing_result_record_associated'); await save(state);
        return publicRun(state);
      }
      if (!state.saved_result) {
        const fuid = sourceFuid;
        state.saved_result = { status: 'save_started', fuid, target_tool: targetTool, record_key: recordKey,
          name: `${options.name || (targetTool === 'gsea_plot' ? 'Xiantao GSEA' : 'Xiantao analysis')} ${state.run_id}`,
          before_record_ids: candidates.map(item => item.recordId) };
        event(state, 'result_save_started'); await save(state);
        try {
          await remote('save_result', { fuid, moduleId: state.tool, uuid: state.prepared.uuid, name: state.saved_result.name });
          state.saved_result.status = 'saved';
          event(state, 'result_save_response_received');
        } catch (error) {
          state.saved_result.status = 'save_unknown'; state.message = cleanMessage(error.message);
          state.saved_result.error = state.message;
          event(state, 'result_save_response_unknown');
        }
        await save(state);
      }
      const current = recordOptions(await actions.inspect({ tool: targetTool }), recordKey);
      const matches = current.filter(record => record.recordName === state.saved_result.name &&
        (!record.moduleId || record.moduleId === state.tool) && !state.saved_result.before_record_ids.includes(record.recordId));
      state.saved_result.candidates = matches;
      const record = options.record_id ? matches.find(item => item.recordId === options.record_id) : matches.length === 1 ? matches[0] : null;
      if (options.record_id && !record) throw new Error('Choose a record_id from the saved result candidates.');
      if (record) {
        state.saved_result.record = record; state.saved_result.status = 'saved'; state.message = null;
      } else if (state.saved_result.status !== 'saved') state.message = 'The result save outcome is unknown. Refresh the existing save to reconcile its records.';
      await save(state);
      return publicRun(state);
    },
    async collect(options) {
      const state = await load(options.run_id);
      if (state.state === 'complete' && state.schema_version === 1) return publicRun(state);
      if (!['result_ready', 'complete'].includes(state.state)) throw new Error('The remote result is not complete. Resume it first.');
      try {
        const downloads = state.result?.downloads || [];
        let choices = downloads.map((item, index) => ({ ...item, selection_index: index + 1 }));
        if (options.items) {
          if (!Array.isArray(options.items) || options.items.some(index => !Number.isInteger(index) || index < 1 || index > choices.length)) throw new Error('items must contain valid 1-based download indexes.');
          choices = [...new Set(options.items)].map(index => choices[index - 1]);
        } else if (state.schema_version === 1) choices = choices.filter(item => GRAPH_TYPES.has(normalizeDevice(item.device)));
        if (!choices.length && state.result?.file) {
          const pathname = new URL(state.result.file).pathname;
          const device = normalizeDevice(path.extname(pathname).slice(1));
          if (GRAPH_TYPES.has(device) || state.schema_version >= 2) choices = [{ device, direct_url: state.result.file, label: 'result', selection_index: 1 }];
        }
        if (!choices.length && state.schema_version >= 3 && typeof state.result?.body === 'string' && state.result.body.trim()) {
          const device = /<(?:html|div|table|p|span|section|svg)\b/i.test(state.result.body) ? 'html' : 'txt';
          choices = [{ device, body: state.result.body, label: 'Service result', selection_index: 1 }];
        }
        if (!choices.length) throw new Error('No downloadable artifact is available.');
        const directory = path.join(runs, state.run_id, 'artifacts'); await fs.mkdir(directory, { recursive: true });
        state.artifacts ||= [];
        for (const item of choices) {
          const device = normalizeDevice(item.device || '');
          if (state.schema_version === 1 && !GRAPH_TYPES.has(device)) throw new Error('The selected item is not a supported graph format.');
          const prefix = String(item.selection_index).padStart(2, '0');
          const descriptorId = digest(item);
          const existing = state.artifacts.find(artifact => state.schema_version >= 2 ? artifact.descriptor_id === descriptorId : artifact.name === `${prefix}-figure.${device}`);
          if (existing) {
            const saved = await fs.readFile(existing.path).catch(error => { if (error.code !== 'ENOENT') throw error; return null; });
            if (saved && crypto.createHash('sha256').update(saved).digest('hex') === existing.sha256) continue;
            state.artifacts = state.artifacts.filter(artifact => artifact !== existing);
          }
          const temporary = path.join(directory, `${prefix}-download.part`);
          let downloaded;
          if (item.body !== undefined) {
            await fs.writeFile(temporary, item.body, 'utf8');
            downloaded = { file_name: `result.${device}` };
          } else downloaded = await remote('download', { item, moduleId: state.tool, uuid: state.history ? '2d491694-8c8d-11ee-9409-00163e118c99' : state.prepared.uuid, output: temporary });
          const fallback = GRAPH_TYPES.has(device) ? `figure.${device}` : `result.${/^[a-z0-9]{1,10}$/.test(device) ? device : 'bin'}`;
          let filename = safeArtifactName(downloaded.file_name || downloaded.fileName || fallback);
          if (GRAPH_TYPES.has(device) && normalizeDevice(path.extname(filename).slice(1)) !== device) {
            filename = `${path.parse(filename).name || 'figure'}.${device}`;
          } else if (!path.extname(filename) && /^[a-z0-9]{1,10}$/.test(device)) filename += `.${device}`;
          const name = state.schema_version >= 2 ? `${prefix}-${filename}` : `${prefix}-figure.${device}`;
          const extension = normalizeDevice(path.extname(name).slice(1));
          const output = path.join(directory, name);
          const bytes = await fs.readFile(temporary);
          const graph = GRAPH_TYPES.has(extension);
          if (!(graph ? validGraph(bytes, extension) : validData(bytes, extension))) { await fs.unlink(temporary); throw new Error('The downloaded file does not match the expected artifact format.'); }
          await fs.rename(temporary, output);
          state.artifacts.push({ name, path: output, bytes: bytes.length, sha256: crypto.createHash('sha256').update(bytes).digest('hex'),
            ...(state.schema_version >= 2 ? { descriptor_id: descriptorId, kind: graph ? 'figure' : 'data',
              label: item.label, device: item.device, endpoint: item.endpoint, fuid: item.fuid, selection_index: item.selection_index } : {}) });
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

async function remoteWorker({ root, action, options }, credentialToken) {
  if (credentialToken !== undefined && action === 'login') throw new Error('Run the local Xiantao connector setup to authorize this account.');
  if (credentialToken === '') {
    if (action === 'status') return { authorized: false, reason: 'missing_token' };
    throw new Error('The Open-Science connector has no bound Xiantao credential.');
  }
  const packageRoot = xiantaoPackageRoot(root);
  const manifest = await readJson(path.join(packageRoot, 'package.json'));
  if (manifest.version !== VERSION) throw new Error('The adapter requires xiantao 0.1.42.');
  const lib = name => import(pathToFileURL(path.join(packageRoot, 'dist', 'lib', `${name}.js`)).href);
  const authLib = await lib('auth');
  if (action === 'login') {
    const result = await authLib.loginAuth(PROFILE, false);
    return { authorized: false, authorization_pending: true, link_url: result.linkUrl };
  }
  if (action === 'status') {
    const token = credentialToken ?? await (await lib('storage')).loadToken(PROFILE);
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
  const auth = await authLib.getAuthContext(PROFILE, credentialToken);
  const xiantao = await lib('xiantao');
  const plots = await lib('xiantao-plot');
  const getSchema = async () => {
    const tool = toolId(options.tool || options.prepared?.moduleId, root);
    const storage = await lib('storage');
    const menu = await xiantao.resolveToolMenuByCode(auth, await storage.resolveXiantaoToolProductUuid(), tool);
    assertAnalysisMenu(menu);
    if (options.tool_identity && (options.tool_identity.uuid !== menu.uuid || options.tool_identity.route !== menu.route)) {
      throw new Error('The selected tool identity changed. Inspect the current tool and create a new plan.');
    }
    const schema = await xiantao.fetchAllPlotArgs(auth, { moduleId: tool, uuid: menu.uuid });
    return { menu, schema };
  };
  const parameterDependencies = {
    updateArgs: input => xiantao.updatePlotArgs(auth, input),
    buildArgsData: plots.buildSubmitArgsData,
    findCloudInput: (await lib('tool-inputs')).findDefaultXiantaoCloudInput,
  };
  const cloudPage = async (metadata, request) => {
    const fields = (metadata.schema.args_data || []).filter(field => field.type === 'XTCloud');
    const field = request.key ? fields.find(item => item.key === request.key) : fields.length === 1 ? fields[0] : null;
    if (!field) throw new Error('Choose a cloud input field from the current schema.');
    const page = request.page ?? 1;
    if (!Number.isInteger(page) || page < 1) throw new Error('Cloud page must be a positive integer.');
    const cloud = await lib('xiantao-cloud');
    const defaultInput = parameterDependencies.findCloudInput(metadata.schema.args_data || []);
    const result = await cloud.fetchXiantaoCloudData(auth, { argsKey: field.key, currentPage: page,
      filter: request.filter || '', selectedRecord: defaultInput?.key === field.key ? defaultInput.record : undefined,
      moduleId: metadata.menu.code, uuid: metadata.menu.uuid });
    return { ...result, key: field.key, label: field.label || '', tool: metadata.menu.code };
  };
  const selectCloud = async (metadata, request) => {
    if (!request.data_id) throw new Error('Choose an explicit cloud data_id.');
    let page = 1;
    let lastPage = 1;
    do {
      const current = await cloudPage(metadata, { ...request, page });
      const record = current.records.find(item => item.data_id === request.data_id);
      if (record) return { key: current.key, label: current.label,
        record: { ...record, type: typeof record.type === 'string' && record.type.trim() ? record.type : 'cloud' } };
      lastPage = current.lastPage;
      page += 1;
    } while (page <= lastPage);
    throw new Error('The selected cloud data_id is unavailable in the current candidates.');
  };
  if (action === 'menus') {
    const storage = await lib('storage');
    const menus = await xiantao.fetchToolMenus(auth, await storage.resolveXiantaoToolProductUuid());
    const entries = [];
    function visit(nodes, category) {
      for (const menu of nodes) {
        const group = String(menu.code || '').startsWith('module_') ? menu.code.slice(7) : category;
        if (xiantao.isRunnableToolMenu(menu)) entries.push({ id: menu.code, title: menu.title, uuid: menu.uuid,
          route: menu.route, category: group || '', directory_marked: menu.is_directory === true });
        visit(menu.children || [], group);
      }
    }
    visit(menus, '');
    return entries;
  }
  if (action === 'inspect') {
    const { menu, schema } = await getSchema();
    return { module_id: toolId(options.tool, root), uuid: menu.uuid, route: menu.route, title: menu.title,
      args_main: schema.args_main || [], args_specific: schema.args_specific || [], args_data: schema.args_data || [],
      id: schema.id || {}, notice: schema.notice || '' };
  }
  if (action === 'cloud' || action === 'select_cloud') {
    const metadata = await getSchema();
    if (action === 'select_cloud') return selectCloud(metadata, options);
    const page = await cloudPage(metadata, options);
    const records = options.data_id ? [(await selectCloud(metadata, options)).record] : page.records;
    return { ...page, records, choices: records.map((record, index) => ({ index, data_id: record.data_id,
      label: record.label || record.info || record.data_id, record })) };
  }
  if (action === 'update_parameters') {
    let prepared = options.prepared;
    if (options.cloud_options !== undefined) {
      const metadata = await getSchema();
      if (metadata.menu.uuid !== prepared.uuid || metadata.menu.route !== prepared.route) throw new Error('The prepared tool identity changed. Create a new plan.');
      const cloud = await selectCloud(metadata, { key: prepared.input.cloud.key, data_id: prepared.input.cloud.record.data_id });
      prepared = structuredClone(prepared);
      prepared.input = applyCloudOptions({ kind: 'cloud', cloud }, {
        ...cloudOptionValues(options.prepared.input), ...options.cloud_options,
      });
    }
    return refreshPreparedParameters(prepared, { args_main: options.args_main, args_specific: options.args_specific,
      cloud_options: options.cloud_options }, parameterDependencies);
  }
  if (action === 'specific_search') {
    const prepared = options.prepared;
    const field = prepared.argsSpecificSchema.find(item => item.key === options.key);
    const choices = await xiantao.searchPlotSpecificOptions(auth, {
      argsData: plots.buildSubmitArgsData(prepared.duid, prepared.input), argsKey: options.key,
      listen: field.listen || [], moduleId: prepared.moduleId, searchString: options.query,
      selected: prepared.argsSpecific[options.key] ?? field.default_value ?? '', uuid: prepared.uuid,
    });
    return { tool: prepared.moduleId, args_key: options.key, field, total: choices.length,
      choices: choices.map(searchChoice), selected: prepared.argsSpecific[options.key] ?? field.default_value ?? '' };
  }
  if (action === 'prepare') {
    const plot = await lib('plot');
    const prepare = options.input ? prepareInputsWithCheckpoint : prepareWithCheckpoint;
    return prepare({ root, options,
      getSchema: async () => {
        const metadata = await getSchema();
        if (options.state_version >= 3) {
          const capability = classifySchema(metadata.schema);
          if (capability.mode === 'unsupported') throw new Error(capability.unsupported_reasons.join(' '));
          if (options.input?.kind === 'cloud') {
            const selected = await selectCloud(metadata, { key: options.input.cloud.key, data_id: options.input.cloud.record.data_id });
            if (selected.key !== options.input.cloud.key || selected.record.data_id !== options.input.cloud.record.data_id) throw new Error('The selected cloud dataset changed. Create a new plan.');
            metadata.cloud_input = applyCloudOptions({ kind: 'cloud', cloud: selected }, cloudOptionValues(options.input));
          }
        }
        if (options.input) return metadata;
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
      refreshParameters: prepared => refreshPreparedParameters(prepared, {}, parameterDependencies),
    });
  }
  if (action === 'submit') return plots.submitXiantaoPlot(auth, options.prepared);
  if (action === 'save_result') { await plots.saveXiantaoOutput(auth, options); return { saved: true }; }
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
    return { saved: true, file_name: resolved.fileName || path.posix.basename(new URL(resolved.url).pathname) };
  }
  throw new Error('Unknown worker action.');
}

async function runAction(action, options = {}) {
  const root = resolveRoot(options.root);
  const { root: ignored, ...parameters } = options;
  return createAdapter({ root }).runAction(action, parameters);
}

module.exports = { runAction, createAdapter, createCredentialRemote, resolveRoot, childEnvironment, cleanMessage, digest, inferHistory, validGraph, classifyAuthorization, snapshotInput, prepareWithCheckpoint, prepareInputsWithCheckpoint, refreshPreparedParameters };

if (require.main === module) {
  const credentialWorker = process.argv[2] === '--credential-worker';
  const credentialToken = credentialWorker ? process.env[CREDENTIAL_ENV]?.trim() || '' : undefined;
  if (credentialWorker) delete process.env[CREDENTIAL_ENV];
  (async () => {
    if (process.argv[2] === '--worker' || credentialWorker) {
      let input = ''; for await (const chunk of process.stdin) input += chunk;
      return remoteWorker(JSON.parse(input), credentialToken);
    }
    const action = process.argv[2];
    const index = process.argv.indexOf('--json');
    const options = index >= 0 && process.argv[index + 1] ? JSON.parse(process.argv[index + 1]) : {};
    return runAction(action, options);
  })().then(data => console.log(JSON.stringify({ ok: true, data }, (_, value) => omitCredential(value, credentialToken), 2)))
    .catch(error => {
      console.log(JSON.stringify({ ok: false, message: cleanMessage(omitCredential(error.message, credentialToken)) }, null, 2));
      process.exitCode = 1;
    });
}
