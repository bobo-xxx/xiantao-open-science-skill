'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const xlsx = require('xlsx');
const { createAdapter, childEnvironment, inferHistory, cleanMessage, classifyAuthorization, snapshotInput, prepareWithCheckpoint, digest } = require('../skills/xiantao/scripts/adapter.cjs');

const project = path.resolve(__dirname, '..');
const timestamp = '2026-11-12T06:00:00.000Z';
const schema = [{ key: 'columns', form: [{ key: 'group', default_value: 'group' }, { key: 'value', default_value: 'value' }] }];
const defaults = { columns: { group: { value: 'group' }, value: { value: 'value' } } };

async function fixture(t, overrides = {}) {
  const parent = path.join(project, '.sandbox', 'adapter-tests');
  await fs.mkdir(parent, { recursive: true });
  const root = await fs.mkdtemp(path.join(parent, 'case-'));
  await fs.symlink(path.join(project, 'node_modules'), path.join(root, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
  t.after(async () => fs.rm(root, { recursive: true, force: true }));
  const file = path.join(root, 'synthetic.xlsx');
  const workbook = xlsx.utils.book_new();
  xlsx.utils.book_append_sheet(workbook, xlsx.utils.aoa_to_sheet([['group', 'value'], ['A', 1], ['B', 2]]), 'data');
  xlsx.writeFile(workbook, file);
  const calls = [];
  const state = { records: [], status: '计算中' };
  const remote = async (action, options) => {
    calls.push(action);
    if (overrides[action]) return overrides[action](options, state);
    if (action === 'inspect') return { args_main: schema, args_specific: [] };
    if (action === 'prepare') return {
      argsMain: defaults, argsSpecific: {}, moduleId: 'violin_flat', route: 'app1.violin_flat', uuid: 'tool-uuid', duid: 'prepared-duid',
      input: { kind: 'upload', uploads: [{ key: 'main', label: 'data', upload: { fileOssPath: 'private-key', fileOss: 'https://example.invalid/private-key', fileSizeForXiantao: 0.01, fileSize: 10000, fileName: 'synthetic.xlsx' } }] },
    };
    if (action === 'history') return state.records;
    if (action === 'submit') { state.records = [{ fuid: 'new-fuid', module_id: 'violin_flat', time: timestamp, status: state.status }]; return { asyncSubmission: true }; }
    if (action === 'view') return { downloads: [{ device: 'pdf', endpoint: 'download', fuid: 'new-fuid', label: 'figure' }] };
    if (action === 'download') { await fs.writeFile(options.output, '%PDF-1.7\nsynthetic offline fixture\n'); return { saved: true }; }
    throw new Error(`Unexpected remote action ${action}`);
  };
  return { root, file, calls, state, adapter: createAdapter({ root, remote, now: () => timestamp }) };
}

test('a local plan and rejected preparation do not upload', async t => {
  const { adapter, file, calls } = await fixture(t);
  const plan = await adapter.runAction('plan', { file });
  assert.equal(plan.state, 'planned');
  assert.equal(plan.input.sha256.length, 64);
  assert.equal(plan.skill_version, '0.4.0');
  assert.equal(plan.cli_version, '0.1.42');
  assert.equal(plan.module_version, null);
  await assert.rejects(adapter.runAction('prepare', { run_id: plan.run_id }), /Approve/);
  assert.deepEqual(calls, []);
});

test('the file hash binds upload approval', async t => {
  const { adapter, file, calls } = await fixture(t);
  const plan = await adapter.runAction('plan', { file });
  await adapter.runAction('approve', { run_id: plan.run_id, digest: plan.approval_digest });
  await fs.appendFile(file, Buffer.from([0]));
  await assert.rejects(adapter.runAction('prepare', { run_id: plan.run_id }), /file changed/);
  assert.deepEqual(calls, []);
});

test('unknown dynamic parameters require final approval and prepared data is reused', async t => {
  const { adapter, file, calls, root } = await fixture(t);
  const plan = await adapter.runAction('plan', { file });
  await adapter.runAction('approve', { run_id: plan.run_id, digest: plan.approval_digest });
  const prepared = await adapter.runAction('prepare', { run_id: plan.run_id });
  assert.equal(prepared.requires_confirmation, true);
  assert.equal(prepared.route, 'app1.violin_flat');
  await assert.rejects(adapter.runAction('submit', { run_id: plan.run_id }), /actual prepared/);
  await adapter.runAction('approve', { run_id: plan.run_id, stage: 'submit', digest: prepared.submit_digest });
  await adapter.runAction('prepare', { run_id: plan.run_id });
  const submitted = await adapter.runAction('submit', { run_id: plan.run_id });
  assert.equal(submitted.state, 'submitted');
  assert.equal(calls.filter(action => action === 'prepare').length, 1);
  assert.equal(calls.filter(action => action === 'submit').length, 1);
  const stored = JSON.parse(await fs.readFile(path.join(root, '.sandbox', 'runs', plan.run_id, 'state.json')));
  assert.equal(stored.prepared.input.uploads[0].upload.fileOssPath, 'private-key');
  const record = await fs.readFile(path.join(root, '.sandbox', 'runs', plan.run_id, 'record.json'), 'utf8');
  assert.equal(record.includes('private-key'), false);
  assert.equal(record.includes('example.invalid'), false);
});

test('unchanged inspected parameters permit one plan approval', async t => {
  const { adapter, file } = await fixture(t);
  await adapter.runAction('inspect', {});
  const plan = await adapter.runAction('plan', { file });
  await adapter.runAction('approve', { run_id: plan.run_id, digest: plan.approval_digest });
  const prepared = await adapter.runAction('prepare', { run_id: plan.run_id });
  assert.equal(prepared.requires_confirmation, false);
  assert.equal((await adapter.runAction('submit', { run_id: plan.run_id })).state, 'submitted');
});

test('raw main parameter values survive plan, upload verification and submission', async t => {
  const pointSchema = [{ key: 'point', form: [
    { key: 'shape', required: true, default_value: '圆形', options: ['圆形', '菱形'] },
    { key: 'alpha', required: true, default_value: 0.6 },
    { key: 'width', required: true, default_value: 0.4 },
    { key: 'show', required: true, default_value: true },
    { key: 'caption', required: false, default_value: 'default caption' },
    { key: 'fill', required: true, default_value: ['#111111'] },
  ] }];
  const finalSchema = structuredClone(pointSchema);
  finalSchema[0].form[0].options.push('正方形');
  const requested = { point: { shape: '菱形', alpha: 0.35, width: 0, show: false, caption: '', fill: ['#123456', '#abcdef'] } };
  const specific = { genes: ['TP53'], flag: false, limit: 0 };
  let verificationArguments;
  let submittedArguments;
  let uploads = 0;
  const setup = await fixture(t, {
    inspect: async () => ({ args_main: pointSchema, args_specific: [] }),
    prepare: options => prepareWithCheckpoint({ root: setup.root, options,
      getSchema: async () => ({ schema: { args_main: pointSchema, args_specific: [] }, menu: { uuid: 'uuid', route: 'app1.violin_flat' }, field: { key: 'main', label: 'data' } }),
      uploadFile: async (file, started) => { await started(); uploads += 1; return { fileName: path.basename(file), fileOssPath: 'offline-input', fileSize: 10 }; },
      verifyUpload: async input => { verificationArguments = input.argsMain; return { duid: 'duid', schema: finalSchema }; },
    }),
    submit: async options => { submittedArguments = options.prepared; return { asyncSubmission: false, downloads: [] }; },
  });
  await setup.adapter.runAction('inspect', {});
  const plan = await setup.adapter.runAction('plan', { file: setup.file, args_main: requested, args_specific: specific });
  await setup.adapter.runAction('approve', { run_id: plan.run_id, digest: plan.approval_digest });
  const prepared = await setup.adapter.runAction('prepare', { run_id: plan.run_id });
  const submitted = await setup.adapter.runAction('submit', { run_id: plan.run_id });
  assert.equal(submitted.state, 'result_ready');
  for (const parameters of [plan.planned_parameters.args_main, verificationArguments, prepared.final_parameters.args_main, submittedArguments.argsMain]) {
    assert.equal(parameters.point.shape.value, '菱形');
    assert.equal(parameters.point.alpha.value, 0.35);
    assert.equal(parameters.point.width.value, 0);
    assert.equal(parameters.point.show.value, false);
    assert.equal(parameters.point.caption.value, '');
    assert.deepEqual(parameters.point.fill.value, ['#123456', '#abcdef']);
  }
  assert.deepEqual(plan.planned_parameters.args_main.point.shape.options, ['圆形', '菱形']);
  assert.deepEqual(submittedArguments.argsMain.point.shape.options, ['圆形', '菱形', '正方形']);
  assert.deepEqual(submittedArguments.argsSpecific, specific);
  assert.equal(uploads, 1);
  const saved = JSON.parse(await fs.readFile(path.join(setup.root, '.sandbox', 'runs', plan.run_id, 'state.json')));
  assert.deepEqual(saved.requested.args_main, requested);
  assert.equal(saved.approval_digest, plan.approval_digest);
});

test('prepared edits accept raw and wrapped values while retaining field choices', async t => {
  const pointSchema = [{ key: 'point', form: [
    { key: 'shape', required: true, default_value: '圆形', options: ['圆形', '菱形'] },
    { key: 'alpha', required: true, default_value: 0.6 },
    { key: 'width', required: true, default_value: 0.4 },
    { key: 'show', required: true, default_value: true },
    { key: 'caption', default_value: 'caption' },
    { key: 'fill', required: true, default_value: ['#111111'] },
  ] }];
  let submitted;
  const { adapter, file, calls } = await fixture(t, {
    inspect: async () => ({ args_main: pointSchema, args_specific: [] }),
    prepare: async () => ({ schema: pointSchema, argsMain: { point: {
      shape: { value: '圆形', options: ['圆形', '菱形'] }, alpha: { value: 0.6 }, width: { value: 0.4 },
      show: { value: true }, caption: { value: 'caption' }, fill: { value: ['#111111'] },
    } }, argsSpecific: { limit: 0, enabled: false }, input: { kind: 'none' }, uuid: 'uuid', duid: 'duid' }),
    submit: async options => { submitted = options.prepared; return { asyncSubmission: false, downloads: [] }; },
  });
  await adapter.runAction('inspect', {});
  const plan = await adapter.runAction('plan', { file });
  await adapter.runAction('approve', { run_id: plan.run_id, digest: plan.approval_digest });
  await adapter.runAction('prepare', { run_id: plan.run_id });
  const edited = await adapter.runAction('prepare', { run_id: plan.run_id, args_main: { point: {
    shape: { value: '菱形' }, alpha: 0.35, width: { value: 0 }, show: false, caption: '', fill: { value: ['#123456', '#abcdef'] },
  } } });
  assert.equal(edited.requires_confirmation, true);
  await adapter.runAction('approve', { run_id: plan.run_id, stage: 'submit', digest: edited.submit_digest });
  await adapter.runAction('submit', { run_id: plan.run_id });
  assert.deepEqual(submitted.argsMain.point.shape, { value: '菱形', options: ['圆形', '菱形'] });
  assert.equal(submitted.argsMain.point.alpha.value, 0.35);
  assert.equal(submitted.argsMain.point.width.value, 0);
  assert.equal(submitted.argsMain.point.show.value, false);
  assert.equal(submitted.argsMain.point.caption.value, '');
  assert.deepEqual(submitted.argsMain.point.fill.value, ['#123456', '#abcdef']);
  assert.deepEqual(submitted.argsSpecific, { limit: 0, enabled: false });
  assert.equal(calls.filter(action => action === 'prepare').length, 1);
});

test('an existing raw-valued plan prepares without rewriting its request or approval digest', async t => {
  const pointSchema = [{ key: 'point', form: [
    { key: 'shape', required: true, default_value: '圆形', options: ['圆形', '菱形'] },
    { key: 'alpha', required: true, default_value: 0.6 },
    { key: 'width', required: true, default_value: 0.4 },
  ] }];
  const raw = { point: { shape: '菱形', alpha: 0.35, width: 0 } };
  let received;
  const setup = await fixture(t, {
    inspect: async () => ({ args_main: pointSchema, args_specific: [] }),
    prepare: options => prepareWithCheckpoint({ root: setup.root, options,
      getSchema: async () => ({ schema: { args_main: pointSchema, args_specific: [] }, menu: { uuid: 'uuid', route: 'app1.violin_flat' }, field: { key: 'main', label: 'data' } }),
      uploadFile: async (file, started) => { await started(); return { fileName: path.basename(file), fileOssPath: 'offline-input', fileSize: 10 }; },
      verifyUpload: async () => ({ duid: 'duid', schema: pointSchema }),
    }),
    submit: async options => { received = options.prepared; return { asyncSubmission: false, downloads: [] }; },
  });
  await setup.adapter.runAction('inspect', {});
  const plan = await setup.adapter.runAction('plan', { file: setup.file, args_main: raw });
  const stateFile = path.join(setup.root, '.sandbox', 'runs', plan.run_id, 'state.json');
  const legacy = JSON.parse(await fs.readFile(stateFile));
  legacy.planned_parameters.args_main = structuredClone(raw);
  legacy.approval_digest = digest({ tool: legacy.tool, input: legacy.input, requested: legacy.requested,
    planned_parameters: legacy.planned_parameters, api: 'https://agent.helixlife.cn' });
  await fs.writeFile(stateFile, JSON.stringify(legacy));
  await setup.adapter.runAction('approve', { run_id: plan.run_id, digest: legacy.approval_digest });
  const prepared = await setup.adapter.runAction('prepare', { run_id: plan.run_id });
  assert.equal(prepared.requires_confirmation, false);
  await setup.adapter.runAction('submit', { run_id: plan.run_id });
  assert.deepEqual(received.argsMain.point.shape, { value: '菱形', options: ['圆形', '菱形'] });
  assert.equal(received.argsMain.point.width.value, 0);
  const saved = JSON.parse(await fs.readFile(stateFile));
  assert.deepEqual(saved.requested, legacy.requested);
  assert.deepEqual(saved.planned_parameters, legacy.planned_parameters);
  assert.equal(saved.approval_digest, legacy.approval_digest);
});

test('refreshing choice metadata preserves an approval for unchanged actual values', async t => {
  const withChoices = structuredClone(defaults);
  withChoices.columns.group.options = [{ label: 'group', value: 'group' }, { label: 'new-column', value: 'new-column' }];
  const { adapter, file } = await fixture(t, { prepare: async () => ({ argsMain: withChoices, argsSpecific: {}, input: { kind: 'upload', uploads: [] }, uuid: 'uuid', duid: 'duid' }) });
  await adapter.runAction('inspect', {});
  const plan = await adapter.runAction('plan', { file });
  await adapter.runAction('approve', { run_id: plan.run_id, digest: plan.approval_digest });
  const prepared = await adapter.runAction('prepare', { run_id: plan.run_id });
  assert.equal(prepared.requires_confirmation, false);
  assert.ok(prepared.submit_digest);
});

test('schema changes require reapproval despite an earlier plan approval', async t => {
  const changed = { ...defaults, new_section: { format: { value: 'new' } } };
  const { adapter, file } = await fixture(t, { prepare: async () => ({ argsMain: changed, argsSpecific: {}, input: { kind: 'none' }, uuid: 'uuid', duid: 'duid' }) });
  await adapter.runAction('inspect', {});
  const plan = await adapter.runAction('plan', { file });
  await adapter.runAction('approve', { run_id: plan.run_id, digest: plan.approval_digest });
  assert.equal((await adapter.runAction('prepare', { run_id: plan.run_id })).requires_confirmation, true);
});

test('editing prepared parameters reuses the upload and invalidates final approval', async t => {
  const { adapter, file, calls } = await fixture(t);
  await adapter.runAction('inspect', {});
  const plan = await adapter.runAction('plan', { file });
  await adapter.runAction('approve', { run_id: plan.run_id, digest: plan.approval_digest });
  await adapter.runAction('prepare', { run_id: plan.run_id });
  const edited = await adapter.runAction('prepare', { run_id: plan.run_id, args_main: { columns: { group: { value: 'new-group' } } } });
  assert.equal(edited.requires_confirmation, true);
  assert.equal(edited.final_parameters.args_main.columns.group.value, 'new-group');
  assert.equal(calls.filter(action => action === 'prepare').length, 1);
});

test('network uncertainty cannot cause an automatic duplicate submit', async t => {
  const { adapter, file, calls } = await fixture(t, { submit: async () => { throw new Error('network failed https://secret.invalid?token_key=secret'); } });
  await adapter.runAction('inspect', {});
  const plan = await adapter.runAction('plan', { file });
  await adapter.runAction('approve', { run_id: plan.run_id, digest: plan.approval_digest });
  await adapter.runAction('prepare', { run_id: plan.run_id });
  const result = await adapter.runAction('submit', { run_id: plan.run_id });
  assert.equal(result.state, 'submission_unknown');
  assert.equal(result.message.includes('secret.invalid'), false);
  await adapter.runAction('resume', { run_id: plan.run_id });
  await adapter.runAction('submit', { run_id: plan.run_id });
  assert.equal(calls.filter(action => action === 'submit').length, 1);
});

test('pending status is not completion and verified graph collection completes the run', async t => {
  const { adapter, file, state } = await fixture(t);
  await adapter.runAction('inspect', {});
  const plan = await adapter.runAction('plan', { file });
  await adapter.runAction('approve', { run_id: plan.run_id, digest: plan.approval_digest });
  await adapter.runAction('prepare', { run_id: plan.run_id });
  await adapter.runAction('submit', { run_id: plan.run_id });
  state.records[0].status = '未完成';
  assert.equal((await adapter.runAction('resume', { run_id: plan.run_id })).state, 'running');
  await assert.rejects(adapter.runAction('collect', { run_id: plan.run_id }), /not complete/);
  state.records[0].status = '已完成';
  assert.equal((await adapter.runAction('resume', { run_id: plan.run_id })).state, 'result_ready');
  const completed = await adapter.runAction('collect', { run_id: plan.run_id });
  assert.equal(completed.state, 'complete');
  assert.deepEqual(completed.remote_task_ids, ['new-fuid']);
  assert.equal(completed.artifacts[0].sha256.length, 64);
});

test('collection failures persist a sanitized event and retain partial artifacts for recovery', async t => {
  let failSecond = true;
  const attempts = [];
  const { adapter, file, state, root } = await fixture(t, {
    view: async () => ({ downloads: [
      { device: 'pdf', endpoint: 'download', fuid: 'new-fuid', label: 'first' },
      { device: 'pdf', endpoint: 'download', fuid: 'new-fuid', label: 'second' },
    ] }),
    download: async options => {
      attempts.push(options.item.selection_index);
      if (options.item.selection_index === 2 && failSecond) throw new Error('Download failed https://storage.invalid/private.pdf?Signature=private-signature&Expires=9999999999');
      await fs.writeFile(options.output, '%PDF-1.7\noffline collection fixture\n');
      return { saved: true };
    },
  });
  await adapter.runAction('inspect', {});
  const plan = await adapter.runAction('plan', { file });
  await adapter.runAction('approve', { run_id: plan.run_id, digest: plan.approval_digest });
  await adapter.runAction('prepare', { run_id: plan.run_id });
  await adapter.runAction('submit', { run_id: plan.run_id });
  state.records[0].status = '已完成';
  await adapter.runAction('resume', { run_id: plan.run_id });
  await assert.rejects(adapter.runAction('collect', { run_id: plan.run_id }), /Download failed/);
  const runDirectory = path.join(root, '.sandbox', 'runs', plan.run_id);
  const saved = JSON.parse(await fs.readFile(path.join(runDirectory, 'state.json')));
  assert.equal(saved.state, 'result_ready');
  assert.equal(saved.artifacts.length, 1);
  assert.match(saved.message, /redacted/);
  assert.equal(saved.events.at(-1).type, 'collection_failed');
  assert.equal(saved.events.at(-1).message, saved.message);
  const record = await fs.readFile(path.join(runDirectory, 'record.json'), 'utf8');
  assert.equal(record.includes('private-signature'), false);
  assert.equal(record.includes('storage.invalid'), false);
  failSecond = false;
  const recovered = await adapter.runAction('collect', { run_id: plan.run_id });
  assert.equal(recovered.state, 'complete');
  assert.equal(recovered.message, null);
  assert.equal(recovered.artifacts.length, 2);
  assert.deepEqual(attempts, [1, 2, 2]);
});

test('wait resume reaches its deadline without submitting again', async t => {
  const { adapter, file, calls } = await fixture(t);
  await adapter.runAction('inspect', {});
  const plan = await adapter.runAction('plan', { file });
  await adapter.runAction('approve', { run_id: plan.run_id, digest: plan.approval_digest });
  await adapter.runAction('prepare', { run_id: plan.run_id });
  await adapter.runAction('submit', { run_id: plan.run_id });
  const result = await adapter.runAction('resume', { run_id: plan.run_id, wait: true, timeout_ms: 10 });
  assert.equal(result.state, 'running');
  assert.equal(result.wait_timed_out, true);
  assert.equal(calls.filter(action => action === 'submit').length, 1);
});

test('wait resume exits immediately when a result is ready', async t => {
  const { adapter, file, state, calls } = await fixture(t);
  await adapter.runAction('inspect', {});
  const plan = await adapter.runAction('plan', { file });
  await adapter.runAction('approve', { run_id: plan.run_id, digest: plan.approval_digest });
  await adapter.runAction('prepare', { run_id: plan.run_id });
  await adapter.runAction('submit', { run_id: plan.run_id });
  state.records[0].status = '已完成';
  const result = await adapter.runAction('resume', { run_id: plan.run_id, wait: true, timeout_ms: 100 });
  assert.equal(result.state, 'result_ready');
  assert.equal(result.wait_timed_out, undefined);
  assert.equal(calls.filter(action => action === 'submit').length, 1);
});

test('upload snapshots keep the approved hash and an opaque run-specific basename', async t => {
  const { adapter, file, root } = await fixture(t);
  const plan = await adapter.runAction('plan', { file });
  const snapshot = await snapshotInput(root, plan.run_id, file, plan.input.sha256);
  t.after(() => fs.chmod(snapshot.path, 0o600).catch(() => {}));
  assert.equal(snapshot.name, `${plan.run_id}.xlsx`);
  assert.notEqual(snapshot.name, path.basename(file));
  assert.equal(snapshot.sha256, plan.input.sha256);
  await fs.writeFile(file, 'modified after approved snapshot');
  const saved = await fs.readFile(snapshot.path);
  assert.equal(require('node:crypto').createHash('sha256').update(saved).digest('hex'), plan.input.sha256);
  await assert.rejects(snapshotInput(root, plan.run_id, file, plan.input.sha256), /changed/);
});

async function checkpointFixture(t) {
  const basic = await fixture(t);
  const plan = await basic.adapter.runAction('plan', { file: basic.file });
  const options = { run_id: plan.run_id, file: basic.file, sha256: plan.input.sha256, requested: { args_main: {}, args_specific: {} } };
  const counts = { uploads: 0, posts: 0, verifies: 0 };
  const dependencies = {
    root: basic.root, options,
    getSchema: async () => ({ schema: { args_main: schema, args_specific: [] }, menu: { uuid: 'uuid', route: 'app1.violin_flat' }, field: { key: 'main', label: 'data' } }),
    uploadFile: async (file, onStarted) => {
      counts.uploads += 1;
      assert.equal(path.basename(file), `${plan.run_id}.xlsx`);
      const bytes = await fs.readFile(file);
      assert.equal(require('node:crypto').createHash('sha256').update(bytes).digest('hex'), options.sha256);
      await onStarted(); counts.posts += 1;
      return { fileName: path.basename(file), fileOss: 'https://storage.invalid/private', fileOssPath: 'private', fileSize: bytes.length, fileSizeForXiantao: 0.02 };
    },
    verifyUpload: async () => { counts.verifies += 1; return { duid: 'verified-duid', schema }; },
  };
  return { ...basic, plan, options, counts, dependencies, checkpoint: path.join(basic.root, '.sandbox', 'runs', plan.run_id, 'prepare-checkpoint.json') };
}

test('a failed pre-upload preparation can retry using the original approval', async t => {
  let attempts = 0;
  const { adapter, file } = await fixture(t, { prepare: async () => {
    attempts += 1;
    if (attempts === 1) throw new Error('Temporary schema lookup failure');
    return { argsMain: defaults, argsSpecific: {}, input: { kind: 'none' }, duid: 'duid', uuid: 'uuid' };
  } });
  const plan = await adapter.runAction('plan', { file });
  await adapter.runAction('approve', { run_id: plan.run_id, digest: plan.approval_digest });
  await assert.rejects(adapter.runAction('prepare', { run_id: plan.run_id }), /Temporary/);
  const recovered = await adapter.runAction('prepare', { run_id: plan.run_id });
  assert.equal(recovered.state, 'prepared');
  assert.equal(recovered.message, null);
  assert.equal(attempts, 2);
});

test('a legacy failed preparation without checkpoints cannot trigger a blind upload', async t => {
  const { adapter, file, root, calls } = await fixture(t);
  const plan = await adapter.runAction('plan', { file });
  await adapter.runAction('approve', { run_id: plan.run_id, digest: plan.approval_digest });
  const stateFile = path.join(root, '.sandbox', 'runs', plan.run_id, 'state.json');
  const state = JSON.parse(await fs.readFile(stateFile));
  state.state = 'prepare_failed';
  await fs.writeFile(stateFile, JSON.stringify(state));
  await assert.rejects(adapter.runAction('prepare', { run_id: plan.run_id }), /older preparation/);
  assert.deepEqual(calls, []);
});

test('upload-configuration failure before POST retains a reusable snapshot', async t => {
  const { dependencies, counts, checkpoint } = await checkpointFixture(t);
  const actualUpload = dependencies.uploadFile;
  dependencies.uploadFile = async () => { throw new Error('Temporary upload configuration failure'); };
  await assert.rejects(prepareWithCheckpoint(dependencies), /configuration/);
  assert.equal(JSON.parse(await fs.readFile(checkpoint)).phase, 'snapshot_ready');
  dependencies.uploadFile = actualUpload;
  const result = await prepareWithCheckpoint(dependencies);
  assert.equal(result.duid, 'verified-duid');
  assert.equal(counts.posts, 1);
});

test('verification failure after upload reuses the existing object', async t => {
  const { dependencies, counts, checkpoint } = await checkpointFixture(t);
  const actualVerify = dependencies.verifyUpload;
  dependencies.verifyUpload = async () => { throw new Error('Temporary verification failure'); };
  await assert.rejects(prepareWithCheckpoint(dependencies), /verification/);
  assert.equal(JSON.parse(await fs.readFile(checkpoint)).phase, 'uploaded');
  dependencies.verifyUpload = actualVerify;
  const result = await prepareWithCheckpoint(dependencies);
  assert.equal(result.duid, 'verified-duid');
  assert.equal(counts.uploads, 1);
  assert.equal(counts.posts, 1);
});

test('an uncertain upload POST is never retried automatically', async t => {
  const { dependencies, counts, checkpoint } = await checkpointFixture(t);
  dependencies.uploadFile = async (file, onStarted) => {
    counts.uploads += 1;
    await onStarted(); counts.posts += 1;
    throw new Error('Connection closed after POST');
  };
  await assert.rejects(prepareWithCheckpoint(dependencies), /Connection/);
  assert.equal(JSON.parse(await fs.readFile(checkpoint)).phase, 'upload_started');
  await assert.rejects(prepareWithCheckpoint(dependencies), /outcome is unknown/);
  assert.equal(counts.posts, 1);
  assert.equal(counts.uploads, 1);
});

test('a verified checkpoint survives a lost worker response', async t => {
  const { dependencies, counts } = await checkpointFixture(t);
  const prepared = await prepareWithCheckpoint(dependencies);
  dependencies.getSchema = async () => { throw new Error('Should not refetch'); };
  const recovered = await prepareWithCheckpoint(dependencies);
  assert.deepEqual(recovered, prepared);
  assert.equal(counts.posts, 1);
  assert.equal(counts.verifies, 1);
});

test('a changed input cannot reuse an uploaded checkpoint', async t => {
  const { dependencies, counts, file } = await checkpointFixture(t);
  dependencies.verifyUpload = async () => { throw new Error('Temporary verification failure'); };
  await assert.rejects(prepareWithCheckpoint(dependencies), /verification/);
  await fs.appendFile(file, 'changed');
  await assert.rejects(prepareWithCheckpoint(dependencies), /input changed/);
  assert.equal(counts.posts, 1);
});

test('history matching excludes baseline, old and ambiguous records', () => {
  const state = { tool: 'violin_flat', baseline_fuids: ['old'], submitted_at: timestamp };
  const record = fuid => ({ fuid, module_id: 'violin_flat', time: timestamp });
  assert.equal(inferHistory(state, [record('old'), record('new')]).fuid, 'new');
  assert.throws(() => inferHistory(state, [record('a'), record('b')]), /Multiple/);
  assert.equal(inferHistory(state, [record('a'), record('b')], 'b').fuid, 'b');
  assert.equal(inferHistory(state, [{ ...record('new'), time: '2020-01-01T00:00:00Z' }]), null);
});

test('worker environment uses sandbox homes and disables inherited debug/API settings', () => {
  const previous = process.env.DEBUG_MODE;
  process.env.DEBUG_MODE = '1';
  try {
    const env = childEnvironment(project);
    assert.equal(env.DEBUG_MODE, undefined);
    assert.equal(env.USERPROFILE, path.join(project, '.sandbox', 'xiantao-home'));
    assert.equal(env.HOME, env.USERPROFILE);
    assert.equal(env.XIANTAO_BASE_URL, 'https://agent.helixlife.cn');
    assert.equal(cleanMessage('Bearer secret https://x.invalid?token_key=other').includes('secret'), false);
  } finally {
    if (previous === undefined) delete process.env.DEBUG_MODE; else process.env.DEBUG_MODE = previous;
  }
});

test('the native downloader collects an unsigned public graph URL', async t => {
  const http = require('node:http');
  const image = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), Buffer.from('offline fixture')]);
  const requests = [];
  const server = http.createServer((request, response) => {
    requests.push({ method: request.method, url: request.url, authorization: request.headers.authorization });
    response.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': image.length });
    response.end(image);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const url = `http://127.0.0.1:${server.address().port}/public-figure.png`;
  const { adapter, root, file } = await fixture(t, { submit: async () => ({ asyncSubmission: false, downloads: [], file: url }) });
  await adapter.runAction('inspect', {});
  const plan = await adapter.runAction('plan', { file });
  await adapter.runAction('approve', { run_id: plan.run_id, digest: plan.approval_digest });
  await adapter.runAction('prepare', { run_id: plan.run_id });
  await adapter.runAction('submit', { run_id: plan.run_id });
  const tokenDirectory = path.join(root, '.sandbox', 'xiantao-home', '.config', 'helixlife');
  await fs.mkdir(tokenDirectory, { recursive: true });
  await fs.writeFile(path.join(tokenDirectory, 'user-access-token.txt'), 'offline-sandbox-token');
  const collected = await createAdapter({ root }).runAction('collect', { run_id: plan.run_id });
  assert.equal(collected.state, 'complete');
  assert.equal(collected.artifacts[0].bytes, image.length);
  assert.deepEqual(requests, [{ method: 'GET', url: '/public-figure.png', authorization: undefined }]);
});

test('historical input privacy facts remain readable', async t => {
  const historicalPrivacy = { requested_acl: 'private', anonymous_status: 403, owner_verify_succeeded: true };
  const { adapter, file } = await fixture(t, { prepare: async () => ({ argsMain: defaults, argsSpecific: {}, input: { kind: 'upload', uploads: [] }, uuid: 'uuid', duid: 'duid', privacy: historicalPrivacy }) });
  const plan = await adapter.runAction('plan', { file });
  await adapter.runAction('approve', { run_id: plan.run_id, digest: plan.approval_digest });
  const prepared = await adapter.runAction('prepare', { run_id: plan.run_id });
  assert.deepEqual(prepared.privacy, historicalPrivacy);
});

test('synchronous results record distinct real remote task identifiers', async t => {
  const { adapter, file, root } = await fixture(t, { submit: async () => ({ asyncSubmission: false, downloads: [
    { fuid: 'remote-task-a', device: 'pdf', sign: 'secret-sign' },
    { fuid: 'remote-task-a', device: 'tiff' }, { fuid: 'remote-task-b', device: 'xlsx' },
    { device: 'png', sign: 'not-a-task-id' },
  ] }) });
  await adapter.runAction('inspect', {});
  const plan = await adapter.runAction('plan', { file });
  await adapter.runAction('approve', { run_id: plan.run_id, digest: plan.approval_digest });
  await adapter.runAction('prepare', { run_id: plan.run_id });
  const submitted = await adapter.runAction('submit', { run_id: plan.run_id });
  assert.equal(submitted.history, null);
  assert.deepEqual(submitted.remote_task_ids, ['remote-task-a', 'remote-task-b']);
  const record = JSON.parse(await fs.readFile(path.join(root, '.sandbox', 'runs', plan.run_id, 'record.json')));
  assert.deepEqual(record.remote_task_ids, submitted.remote_task_ids);
  assert.equal(JSON.stringify(record).includes('secret-sign'), false);
});

test('authorization checks distinguish an explicit pending state and service refusal', () => {
  assert.deepEqual(classifyAuthorization({ success: true }, 200), { authorized: true, reason: null });
  assert.equal(classifyAuthorization({ success: false, message: '等待浏览器授权确认' }, 200).reason, 'authorization_pending');
  assert.equal(classifyAuthorization({ success: false, message: '授权已过期' }, 401).reason, 'expired_token');
  assert.equal(classifyAuthorization({ success: false, message: '请联系客服', code: 50000 }, 400).reason, 'service_error');
  assert.equal(classifyAuthorization({ success: false, message: '无权限' }, 403).reason, 'rejected');
  assert.equal(classifyAuthorization({}, 200).authorized, false);
});

test('the pinned upload implementation matches the integrity-verified published file', async () => {
  const native = await fs.readFile(path.join(project, 'node_modules', '@helixlife-ai', 'xiantao', 'dist', 'lib', 'plot.js'));
  assert.equal(require('node:crypto').createHash('sha256').update(native).digest('hex'), 'e74b4bf7b1efce0c76b2e6caa480a990943fef0baa828a3aa2288dedfaf8c3dd');
});

test('an explicit missing-file service rejection is terminal and cannot resubmit the same run', async t => {
  const setup = await fixture(t, { submit: async () => { throw new Error('文件丢失-2'); } });
  await setup.adapter.runAction('inspect');
  const plan = await setup.adapter.runAction('plan', { file: setup.file });
  await setup.adapter.runAction('approve', { run_id: plan.run_id, digest: plan.approval_digest });
  await setup.adapter.runAction('prepare', { run_id: plan.run_id });
  const rejected = await setup.adapter.runAction('submit', { run_id: plan.run_id });
  assert.equal(rejected.state, 'failed');
  assert.equal(rejected.message, '文件丢失-2');
  await assert.rejects(setup.adapter.runAction('submit', { run_id: plan.run_id }), /prepared/);
  assert.equal((await setup.adapter.runAction('resume', { run_id: plan.run_id })).state, 'failed');
  assert.equal(setup.calls.filter(action => action === 'submit').length, 1);
});

test('a retained explicit rejection can reconcile an older unknown submission without a remote request', async t => {
  const setup = await fixture(t);
  const plan = await setup.adapter.runAction('plan', { file: setup.file });
  const stateFile = path.join(setup.root, '.sandbox', 'runs', plan.run_id, 'state.json');
  const state = JSON.parse(await fs.readFile(stateFile));
  state.state = 'submission_unknown';
  state.submission_error = '文件丢失-2';
  await fs.writeFile(stateFile, JSON.stringify(state));
  const result = await setup.adapter.runAction('resume', { run_id: plan.run_id });
  assert.equal(result.state, 'failed');
  assert.equal(result.message, state.submission_error);
  assert.deepEqual(setup.calls, []);
  const saved = JSON.parse(await fs.readFile(stateFile));
  assert.equal(saved.events.at(-1).type, 'submission_rejected');
});
