'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const test = require('node:test');
const { createClient } = require('../skills/xiantao/scripts/connector-client.cjs');

const CHUNK_BYTES = 256 * 1024;
const RUN = '1eed1570-5e28-4abb-92cd-9b900522fa5c';
const PDF = '01-figure.pdf';
const RECORD = 'record.json';
const sha = buffer => createHash('sha256').update(buffer).digest('hex');
const ok = data => ({ ok: true, data });

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'xiantao-credential-client-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const calls = [];
  const native = [];
  const workspaces = new Set();
  const uploads = new Map();
  const files = new Map();
  const controls = {};
  const adapter = {
    async runAction(action, options) {
      native.push({ action, options });
      if (action === 'doctor') return { root: options.root, xiantao: '0.1.42', credential_home: 'native home' };
      if (action === 'status') return { authorized: true };
      return { run_id: options.run_id, state: 'complete', artifacts: [] };
    },
  };
  const host = {
    async mcp(server, name, args) {
      assert.equal(server, 'xiantao-runtime');
      const call = { name, args };
      calls.push(call);
      const overridden = await controls.override?.(call);
      if (overridden !== undefined) return overridden;
      if (name === 'xiantao_status') return { structuredContent: ok({ authorized: true }) };
      if (name === 'xiantao_open') {
        const workspace_id = randomUUID();
        workspaces.add(workspace_id);
        return { content: [{ type: 'text', text: JSON.stringify(ok({ workspace_id })) }] };
      }
      assert.ok(workspaces.has(args.workspace_id));
      if (name === 'xiantao_upload') {
        if (args.op === 'begin') {
          const upload_id = randomUUID();
          uploads.set(upload_id, { name: args.name, bytes: args.bytes, sha256: args.sha256, chunks: [] });
          return ok({ upload_id });
        }
        if (args.op === 'abort') return ok({ aborted: uploads.delete(args.upload_id) });
        const upload = uploads.get(args.upload_id);
        if (args.op === 'write') {
          const chunk = Buffer.from(args.data, 'base64');
          assert.ok(chunk.length <= CHUNK_BYTES);
          const offset = upload.chunks.reduce((total, part) => total + part.length, 0);
          if (args.offset !== offset) {
            assert.deepEqual(Buffer.concat(upload.chunks).subarray(args.offset, args.offset + chunk.length), chunk);
            return ok({ offset });
          }
          upload.chunks.push(chunk);
          if (controls.loseChunkReceipt) {
            controls.loseChunkReceipt = false;
            throw new Error('The response was interrupted.');
          }
          return ok({ offset: offset + chunk.length });
        }
        assert.equal(args.op, 'finish');
        const data = Buffer.concat(upload.chunks);
        assert.equal(data.length, upload.bytes);
        assert.equal(sha(data), upload.sha256);
        upload.complete = true;
        return ok({ upload_id: args.upload_id, bytes: data.length, sha256: sha(data) });
      }
      if (name === 'xiantao_action') {
        if (args.action === 'collect') return ok({ run_id: RUN, state: 'complete', artifacts: [...files]
          .filter(([name]) => name !== RECORD).map(([name, data]) => ({ name, bytes: data.length, sha256: sha(data) })) });
        return ok({ run_id: RUN, state: 'planned', authorization_mode: 'vault' });
      }
      assert.equal(name, 'xiantao_read');
      const file = files.get(args.name);
      assert.equal(args.run_id, RUN);
      const data = file.subarray(args.offset, args.offset + args.size);
      const offset = args.offset + data.length;
      return ok({ data: data.toString('base64'), offset, bytes: file.length, sha256: sha(file), eof: offset === file.length });
    },
  };
  return { root, host, adapter, control: controls, calls, native, workspaces, uploads, files,
    client: createClient({ root, host, adapter }) };
}

test('check broker authorization and preserve an isolated workspace across bootstrap', async t => {
  const f = await fixture(t);
  assert.deepEqual(await f.client.runAction('status'), { authorized: true, authorization_mode: 'vault' });
  assert.equal(f.workspaces.size, 0);
  await Promise.all([
    f.client.runAction('inspect', { tool: 'violin_flat' }),
    f.client.runAction('cloud', { tool: 'group_plot_immu' }),
  ]);
  assert.equal(f.workspaces.size, 1);
  const workspace = [...f.workspaces][0];
  const recreated = createClient({ root: f.root, host: f.host, adapter: f.adapter });
  await recreated.runAction('inspect', { tool: 'gsea_plot' });
  assert.equal(f.calls.at(-1).args.workspace_id, workspace);
  assert.equal(f.workspaces.size, 1);
  const separate = path.join(f.root, 'separate-session');
  await fs.mkdir(separate);
  await createClient({ root: separate, host: f.host, adapter: f.adapter }).runAction('inspect', { tool: 'gsea_plot' });
  assert.equal(f.workspaces.size, 2);
  assert.notEqual(f.calls.at(-1).args.workspace_id, workspace);
  assert.equal(f.native.length, 0);
});

test('stage a single input without exposing its path and retry at the same offset after a lost receipt', async t => {
  const f = await fixture(t);
  const filename = path.join(f.root, 'selected.xlsx');
  const data = Buffer.alloc(2 * CHUNK_BYTES + 5, 65);
  await fs.writeFile(filename, data);
  f.control.loseChunkReceipt = true;
  const options = { tool: 'violin_flat', file: filename };
  const result = await f.client.runAction('plan', options);
  assert.equal(result.run_id, RUN);
  assert.equal(options.file, filename);
  const calls = f.calls.filter(({ name }) => name === 'xiantao_upload');
  assert.deepEqual(calls.filter(c => c.args.op === 'write').map(c => c.args.offset), [0, 0, CHUNK_BYTES, 2 * CHUNK_BYTES]);
  assert.deepEqual(calls[0].args, { workspace_id: f.calls.at(-1).args.workspace_id,
    op: 'begin', name: 'selected.xlsx', bytes: data.length, sha256: sha(data) });
  const uploadId = f.calls.at(-1).args.options.file;
  assert.ok(f.uploads.get(uploadId).complete);
  assert.equal(JSON.stringify(f.calls).includes(filename), false);
});

test('stage named inputs and pass current cloud or record identities without a local transfer', async t => {
  const f = await fixture(t);
  const files = { sets: path.join(f.root, 'sets.xlsx'), molecules: path.join(f.root, 'molecules.xlsx') };
  await Promise.all(Object.entries(files).map(([key, filename]) => fs.writeFile(filename, key)));
  await f.client.runAction('plan', { tool: 'gsea_customize', input: { kind: 'upload', files } });
  const staged = f.calls.at(-1).args.options.input.files;
  assert.deepEqual(Object.fromEntries(Object.entries(staged).map(([key, id]) => [key, f.uploads.get(id).name])),
    { sets: 'sets.xlsx', molecules: 'molecules.xlsx' });
  for (const input of [{ kind: 'cloud', key: 'main', data_id: 'example' }, { kind: 'record', key: 'main', record_id: 'prior' }]) {
    const uploadCount = f.uploads.size;
    await f.client.runAction('plan', { tool: 'example', input });
    assert.deepEqual(f.calls.at(-1).args.options.input, input);
    assert.equal(f.uploads.size, uploadCount);
  }
});

test('abort a failed transfer before asking the broker to plan', async t => {
  const f = await fixture(t);
  const filename = path.join(f.root, 'selected.xlsx');
  await fs.writeFile(filename, 'fake data');
  f.control.override = ({ args }) => args.op === 'write' ? ok({ offset: 1 }) : undefined;
  await assert.rejects(f.client.runAction('plan', { file: filename }), { code: 'offset_mismatch' });
  assert.equal(f.calls.at(-1).args.op, 'abort');
  assert.equal(f.uploads.size, 0);
  assert.equal(f.calls.some(({ name }) => name === 'xiantao_action'), false);
});

test('verify streamed result chunks and provide Notebook paths for artifact publication', async t => {
  const f = await fixture(t);
  const pdf = Buffer.alloc(CHUNK_BYTES + 37, 22);
  f.files.set(PDF, pdf);
  f.files.set(RECORD, Buffer.from(JSON.stringify({ run_id: RUN, state: 'complete' })));
  const result = await f.client.runAction('collect', { run_id: RUN });
  assert.ok(result.artifacts[0].path.startsWith(path.join(f.root, 'connector-results')));
  assert.deepEqual(await fs.readFile(result.artifacts[0].path), pdf);
  assert.deepEqual(await fs.readFile(result.record_path), f.files.get(RECORD));
  assert.deepEqual(f.calls.filter(c => c.name === 'xiantao_read').map(c => [c.args.name, c.args.offset]), [
    [PDF, 0], [PDF, CHUNK_BYTES], [RECORD, 0],
  ]);
  f.calls.length = 0;
  const repeated = await f.client.runAction('collect', { run_id: RUN });
  assert.deepEqual(repeated, result);
  assert.deepEqual(f.calls.filter(c => c.name === 'xiantao_read').map(c => c.args.name), [RECORD]);
});

test('discard corrupt result chunks while keeping previous verified files on the same run', async t => {
  const f = await fixture(t);
  const second = '02-table.tsv';
  f.files.set(PDF, Buffer.from('%PDF-example'));
  f.files.set(second, Buffer.from('x\ty\n'));
  f.files.set(RECORD, Buffer.from('{}'));
  f.control.override = ({ name, args }) => name === 'xiantao_read' && args.name === second
    ? ok({ data: Buffer.from('bad!').toString('base64'), offset: 4, bytes: 4, sha256: sha(f.files.get(second)), eof: true })
    : undefined;
  await assert.rejects(f.client.runAction('collect', { run_id: RUN }), { code: 'checksum_mismatch' });
  const runDirectory = path.join(f.root, 'connector-results', RUN);
  assert.deepEqual(await fs.readdir(runDirectory), [PDF]);
  f.control.override = null;
  f.calls.length = 0;
  const recovered = await f.client.runAction('collect', { run_id: RUN });
  assert.equal(recovered.run_id, RUN);
  assert.deepEqual(f.calls.filter(c => c.name === 'xiantao_read').map(c => c.args.name), [second, RECORD]);
});

test('report connector availability and expiration without native authentication fallback', async t => {
  const f = await fixture(t);
  f.control.override = () => { throw new Error('host.mcp error: Connector "Xiantao" is disabled. private details'); };
  const disabled = await f.client.runAction('status');
  assert.equal(disabled.authorized, false);
  assert.equal(disabled.reason, 'connector_disabled');
  assert.equal(disabled.message.includes('private details'), false);
  await assert.rejects(f.client.runAction('inspect', {}), { code: 'connector_disabled' });
  f.control.override = () => ok({ authorized: false, reason: 'expired_token' });
  assert.equal((await f.client.runAction('status')).reason, 'expired_token');
  await assert.rejects(f.client.runAction('inspect', {}), { code: 'expired_token' });
  await assert.rejects(f.client.runAction('login'), { code: 'vault_setup_required' });
  assert.equal(f.workspaces.size, 0);
  assert.equal(f.native.length, 0);
});

test('keep an existing broker workspace through an outage without opening a replacement', async t => {
  const f = await fixture(t);
  await f.client.runAction('inspect', { tool: 'violin_flat' });
  const workspace = [...f.workspaces][0];
  f.control.override = ({ name }) => name === 'xiantao_action'
    ? { ok: false, code: 'workspace_not_found', message: 'Existing workspace unavailable.' }
    : undefined;
  const next = createClient({ root: f.root, host: f.host, adapter: f.adapter });
  await assert.rejects(next.runAction('resume', { run_id: RUN }), { code: 'workspace_not_found' });
  assert.equal(f.calls.at(-1).args.workspace_id, workspace);
  assert.equal(f.workspaces.size, 1);
  assert.equal(f.native.length, 0);
});

test('resume an existing legacy run and keep native auth an explicit choice for new runs', async t => {
  const f = await fixture(t);
  const legacy = path.join(f.root, '.sandbox', 'runs', RUN);
  await fs.mkdir(legacy, { recursive: true });
  await fs.writeFile(path.join(legacy, 'state.json'), '{}');
  assert.equal((await f.client.runAction('status', { run_id: RUN })).authorization_mode, 'native');
  assert.equal((await f.client.runAction('resume', { run_id: RUN })).run_id, RUN);
  assert.equal((await f.client.runAction('collect', { run_id: RUN })).record_path, path.join(legacy, RECORD));
  const native = createClient({ root: f.root, host: f.host, adapter: f.adapter, mode: 'native' });
  assert.equal((await native.runAction('status')).authorization_mode, 'native');
  await native.runAction('login');
  assert.deepEqual(f.native.map(c => c.action), ['status', 'resume', 'collect', 'status', 'login']);
  assert.equal(f.calls.length, 0);
});

test('poll the same broker operation after a lost submit receipt', async t => {
  const f = await fixture(t);
  const client = createClient({ root: f.root, host: f.host, adapter: f.adapter, sleep: async () => {} });
  const requests = [];
  f.control.override = ({ name, args }) => {
    if (name !== 'xiantao_action') return;
    requests.push(structuredClone(args));
    assert.equal(args.action, 'submit');
    if (requests.length === 2) throw new Error('Connection interrupted.');
    if (requests.length < 4) return ok({ operation_pending: true, operation_id: args.operation_id });
    return ok({ run_id: RUN, state: 'running' });
  };
  assert.deepEqual(await client.runAction('submit', { run_id: RUN }), { run_id: RUN, state: 'running' });
  assert.equal(requests.length, 4);
  assert.match(requests[0].operation_id, /^[0-9a-f-]{36}$/);
  for (const request of requests) assert.deepEqual(request, requests[0]);
});

test('a persistently interrupted submission leaves the run available for resume', async t => {
  const f = await fixture(t);
  const client = createClient({ root: f.root, host: f.host, adapter: f.adapter, sleep: async () => {} });
  const requests = [];
  f.control.override = ({ name, args }) => {
    if (name !== 'xiantao_action') return;
    requests.push(structuredClone(args));
    if (requests.length === 1) return ok({ operation_pending: true, operation_id: args.operation_id });
    throw new Error('Connection interrupted.');
  };
  await assert.rejects(client.runAction('submit', { run_id: RUN }), {
    code: 'connector_unavailable', message: /Keep the same run ID.*Use resume/,
  });
  assert.equal(requests.length, 4);
  for (const request of requests) assert.deepEqual(request, requests[0]);
});
