'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js');
const { createBroker, MAX_CHUNK_BYTES, MAX_FILE_BYTES } = require('../connector/broker.cjs');

const TEST_TOKEN = 'synthetic-credential-for-local-broker-tests';
const hash = value => crypto.createHash('sha256').update(value).digest('hex');

async function directory(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'xiantao-broker-'));
  t.after(async () => {
    assert.ok(path.dirname(root) === path.resolve(os.tmpdir()) && path.basename(root).startsWith('xiantao-broker-'));
    await fs.rm(root, { recursive: true, force: true });
  });
  return root;
}

async function fixture(t, configureStatus = () => ({ authorized: true }), afterPersist) {
  const stateDir = await directory(t);
  const captures = [];
  const output = Buffer.alloc(MAX_CHUNK_BYTES + 73, 73);
  const createWorkspaceAdapter = async (root, token) => ({
    async runAction(action, options) {
      assert.equal(token, TEST_TOKEN);
      captures.push({ root, action, options });
      if (action === 'status') return configureStatus();
      if (action === 'doctor') return { root, credential_home: path.join(root, '.sandbox'), cli_version: '0.1.42' };
      if (action === 'inspect') throw Error(`Upstream error contained ${encodeURIComponent(token)} in ${root}`);
      if (action === 'plan') {
        const run_id = crypto.randomUUID();
        const folder = path.join(root, '.sandbox', 'runs', run_id);
        await fs.mkdir(folder, { recursive: true });
        const input = options.file ? { path: options.file } : options.input?.kind === 'upload'
          ? { kind: 'upload', files: Object.fromEntries(Object.entries(options.input.files).map(([key, file]) => [key, { path: file }])) }
          : options.input;
        await fs.writeFile(path.join(folder, 'state.json'), JSON.stringify({ run_id, state: 'planned', input }));
        if (afterPersist) await afterPersist();
        return { run_id, state: 'planned' };
      }
      if (action === 'collect') {
        const folder = path.join(root, '.sandbox', 'runs', options.run_id);
        const artifactDir = path.join(folder, 'artifacts');
        await fs.mkdir(artifactDir);
        const name = '01-合成结果.tsv';
        const file = path.join(artifactDir, name);
        await fs.writeFile(file, output);
        const result = { run_id: options.run_id, state: 'complete', artifacts: [{ name, path: file, bytes: output.length, sha256: hash(output) }],
          events: [{ secretEcho: token, token_key: token }] };
        await fs.writeFile(path.join(folder, 'record.json'), JSON.stringify(result));
        return result;
      }
      throw Error('Unexpected test action');
    },
  });
  const factory = () => createBroker({ stateDir, token: TEST_TOKEN, createWorkspaceAdapter });
  return { stateDir, captures, output, broker: factory(), factory };
}

async function openWorkspace(broker) {
  const opened = await broker.call('xiantao_open');
  assert.equal(opened.ok, true);
  assert.match(opened.data.workspace_id, /^[0-9a-f]{64}$/);
  return opened.data.workspace_id;
}

async function beginUpload(broker, workspace_id, name, content) {
  const opened = await broker.call('xiantao_upload', { workspace_id, op: 'begin', name, bytes: content.length, sha256: hash(content) });
  assert.equal(opened.ok, true);
  return opened.data.upload_id;
}

function write(broker, workspace_id, upload_id, offset, bytes) {
  return broker.call('xiantao_upload', { workspace_id, upload_id, op: 'write', offset, data: bytes.toString('base64') });
}

test('the host can launch and discover the official stdio MCP server without observing a credential', async t => {
  const stateDir = await directory(t);
  const transport = new StdioClientTransport({ command: process.execPath,
    args: [path.join(__dirname, '..', 'connector', 'server.cjs'), '--state-dir', stateDir],
    env: { XIANTAO_AUTH_TOKEN: '' }, stderr: 'pipe' });
  const client = new Client({ name: 'xiantao-offline-smoke-test', version: '1.0.0' });
  t.after(() => client.close());
  await client.connect(transport);
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map(tool => tool.name).sort(), ['xiantao_action', 'xiantao_open', 'xiantao_read', 'xiantao_status', 'xiantao_upload']);
  const status = await client.callTool({ name: 'xiantao_status', arguments: {} });
  assert.deepEqual(status.structuredContent, { ok: true, data: { authorized: false, reason: 'missing_token' } });
  assert.deepEqual(JSON.parse(status.content[0].text), status.structuredContent);
  const unavailable = await client.callTool({ name: 'xiantao_open', arguments: {} });
  assert.equal(unavailable.structuredContent.code, 'authentication_required');
  assert.deepEqual(await fs.readdir(stateDir), []);
});

test('a partial upload survives broker restart, validates retries and stays isolated from a second workspace', async t => {
  const setup = await fixture(t);
  const alpha = await openWorkspace(setup.broker);
  const beta = await openWorkspace(setup.broker);
  assert.notEqual(alpha, beta);
  const content = Buffer.alloc(MAX_CHUNK_BYTES + 113, 42);
  const upload_id = await beginUpload(setup.broker, alpha, '合成数据.xlsx', content);
  assert.deepEqual(await write(setup.broker, alpha, upload_id, 0, content.subarray(0, MAX_CHUNK_BYTES)), { ok: true, data: { offset: MAX_CHUNK_BYTES } });
  const restarted = setup.factory();
  assert.equal((await restarted.call('xiantao_upload', { workspace_id: beta, upload_id, op: 'finish' })).code, 'upload_not_found');
  assert.equal((await restarted.call('xiantao_upload', { workspace_id: alpha, upload_id, op: 'finish' })).code, 'upload_incomplete');
  assert.equal((await write(restarted, alpha, upload_id, 0, Buffer.from('wrong bytes'))).code, 'offset_mismatch');
  assert.equal((await write(restarted, alpha, upload_id, MAX_CHUNK_BYTES + 1, content.subarray(-12))).code, 'offset_mismatch');
  assert.deepEqual(await write(restarted, alpha, upload_id, 0, content.subarray(0, MAX_CHUNK_BYTES)), { ok: true, data: { offset: MAX_CHUNK_BYTES } });
  assert.equal((await write(restarted, alpha, upload_id, MAX_CHUNK_BYTES, content.subarray(MAX_CHUNK_BYTES))).data.offset, content.length);
  assert.deepEqual(await restarted.call('xiantao_upload', { workspace_id: alpha, upload_id, op: 'finish' }),
    { ok: true, data: { upload_id, bytes: content.length, sha256: hash(content) } });
  assert.equal((await restarted.call('xiantao_upload', { workspace_id: alpha, upload_id, op: 'finish' })).ok, true);
  assert.equal((await restarted.call('xiantao_action', { workspace_id: beta, action: 'plan', options: { file: upload_id } })).code, 'upload_not_found');
  const planned = await restarted.call('xiantao_action', { workspace_id: alpha, action: 'plan', options: { input: { kind: 'upload', files: { main: upload_id } } } });
  assert.equal(planned.ok, true);
  assert.equal((await restarted.call('xiantao_upload', { workspace_id: alpha, upload_id, op: 'abort' })).code, 'upload_complete');
  const forwarded = setup.captures.at(-1).options.input.files.main;
  assert.equal(path.basename(forwarded), '合成数据.xlsx');
  assert.deepEqual(await fs.readFile(forwarded), content);
  assert.ok(forwarded.startsWith(path.join(setup.stateDir, 'workspaces', alpha) + path.sep));
  await fs.writeFile(forwarded, Buffer.alloc(content.length));
  assert.equal((await restarted.call('xiantao_action', { workspace_id: alpha, action: 'plan', options: { file: upload_id } })).code, 'checksum_mismatch');
});

test('abort removes an unused completed input but preserves a pending plan and a plan whose response was lost', async t => {
  let persisted;
  const wroteState = new Promise(resolve => { persisted = resolve; });
  let release;
  const finishRequest = new Promise(resolve => { release = resolve; });
  const setup = await fixture(t, undefined, async () => {
    persisted();
    await finishRequest;
    throw new Error('The adapter response was lost after saving the plan.');
  });
  const workspace_id = await openWorkspace(setup.broker);
  const bytes = Buffer.from('upload contents');
  async function stage(name) {
    const upload_id = await beginUpload(setup.broker, workspace_id, name, bytes);
    assert.equal((await write(setup.broker, workspace_id, upload_id, 0, bytes)).ok, true);
    assert.equal((await setup.broker.call('xiantao_upload', { workspace_id, upload_id, op: 'finish' })).ok, true);
    return upload_id;
  }
  const abort = (broker, upload_id) => broker.call('xiantao_upload', { workspace_id, upload_id, op: 'abort' });
  const abandoned = await stage('unused.xlsx');
  assert.deepEqual(await abort(setup.broker, abandoned), { ok: true, data: { upload_id: abandoned, aborted: true } });
  assert.equal((await abort(setup.broker, abandoned)).code, 'upload_not_found');

  const bound = await stage('retained.xlsx');
  const plan = setup.broker.call('xiantao_action', { workspace_id, action: 'plan', options: { file: bound } });
  await wroteState;
  const reconnected = setup.factory();
  try { assert.equal((await abort(reconnected, bound)).code, 'upload_in_use'); }
  finally { release(); }
  assert.equal((await plan).code, 'adapter_error');
  assert.equal((await abort(reconnected, bound)).code, 'upload_complete');
  assert.deepEqual(await fs.readFile(setup.captures.at(-1).options.file), bytes);
});

test('staging rejects arbitrary paths, oversized and altered files, and can abort a partial transfer', async t => {
  const { broker } = await fixture(t);
  const workspace_id = await openWorkspace(broker);
  const name = 'example.tsv';
  const content = Buffer.from('abc');
  const sha256 = hash(content);
  for (const unsafe of ['../escape.csv', 'C:\\outside.xlsx', 'a\\b.csv', 'aux.txt', 'result.']) {
    assert.equal((await broker.call('xiantao_upload', { workspace_id, op: 'begin', name: unsafe, bytes: 3, sha256 })).code, 'invalid_request');
  }
  assert.equal((await broker.call('xiantao_upload', { workspace_id, op: 'begin', name, bytes: MAX_FILE_BYTES + 1, sha256 })).code, 'invalid_request');
  assert.equal((await broker.call('xiantao_action', { workspace_id, action: 'plan', options: { file: 'C:\\input.xlsx' } })).code, 'invalid_request');
  assert.equal((await broker.call('xiantao_action', { workspace_id, action: 'download', options: { output: 'C:\\outside' } })).code, 'invalid_request');
  assert.equal((await broker.call('xiantao_action', { workspace_id, action: 'plan', options: { root: 'C:\\outside' } })).code, 'invalid_request');
  const upload_id = await beginUpload(broker, workspace_id, name, content);
  assert.equal((await broker.call('xiantao_upload', { workspace_id, upload_id, op: 'write', data: 'YQ==\n', offset: 0 })).code, 'invalid_request');
  assert.equal((await write(broker, workspace_id, upload_id, 0, Buffer.from('bad'))).ok, true);
  assert.equal((await broker.call('xiantao_upload', { workspace_id, upload_id, op: 'finish' })).code, 'checksum_mismatch');
  assert.equal((await broker.call('xiantao_upload', { workspace_id, upload_id, op: 'abort' })).data.aborted, true);
  assert.equal((await broker.call('xiantao_action', { workspace_id, action: 'plan', options: { file: upload_id } })).code, 'upload_not_found');
});

test('only owned collected outputs can be read and record bytes are sanitized and verifiable', async t => {
  const { broker, output, stateDir } = await fixture(t, () => ({ authorized: false, reason: 'expired_token' }));
  assert.deepEqual(await broker.call('xiantao_status'), { ok: true, data: { authorized: false, reason: 'expired_token' } });
  const workspace_id = await openWorkspace(broker);
  const other = await openWorkspace(broker);
  const planned = await broker.call('xiantao_action', { workspace_id, action: 'plan', options: { input: { kind: 'demo' } } });
  const run_id = planned.data.run_id;
  assert.equal((await broker.call('xiantao_action', { workspace_id: other, action: 'collect', options: { run_id } })).code, 'run_not_found');
  const result = await broker.call('xiantao_action', { workspace_id, action: 'collect', options: { run_id } });
  assert.equal(result.ok, true);
  assert.equal(JSON.stringify(result).includes(TEST_TOKEN) || JSON.stringify(result).includes(stateDir), false);
  const [{ name }] = result.data.artifacts;
  assert.equal(Object.prototype.hasOwnProperty.call(result.data.artifacts[0], 'path'), false);
  const read = (name, offset, size, override = {}) => broker.call('xiantao_read', { workspace_id, run_id, name, offset, size, ...override });
  assert.equal((await read(name, 0, MAX_CHUNK_BYTES, { workspace_id: other })).code, 'run_not_found');
  assert.equal((await read('../record.json', 0, 1)).code, 'invalid_request');
  assert.equal((await read(name, 0, MAX_CHUNK_BYTES + 1)).code, 'invalid_request');
  assert.equal((await read('state.json', 0, MAX_CHUNK_BYTES)).code, 'artifact_not_found');
  const first = (await read(name, 0, MAX_CHUNK_BYTES)).data;
  const last = (await read(name, first.offset, MAX_CHUNK_BYTES)).data;
  assert.equal(first.eof, false);
  assert.equal(last.eof, true);
  assert.equal(last.bytes, output.length);
  assert.equal(last.sha256, hash(output));
  assert.deepEqual(Buffer.concat([Buffer.from(first.data, 'base64'), Buffer.from(last.data, 'base64')]), output);
  assert.equal((await read(name, output.length + 1, 1)).code, 'offset_mismatch');
  const shared = (await read('record.json', 0, MAX_CHUNK_BYTES)).data;
  const bytes = Buffer.from(shared.data, 'base64');
  assert.equal(hash(bytes), shared.sha256);
  assert.equal(JSON.parse(bytes).run_id, run_id);
  assert.equal(bytes.includes(TEST_TOKEN) || bytes.includes('token_key') || bytes.includes('"path"'), false);
  const error = await broker.call('xiantao_action', { workspace_id, action: 'inspect', options: { tool: 'violin_flat' } });
  assert.equal(error.code, 'adapter_error');
  assert.equal(error.message.includes(TEST_TOKEN) || error.message.includes(stateDir), false);
});
