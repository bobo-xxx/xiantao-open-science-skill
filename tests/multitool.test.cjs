'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const xlsx = require('xlsx');
const adapterModule = require('../skills/xiantao/scripts/adapter.cjs');

const project = path.resolve(__dirname, '..');
const timestamp = '2026-11-13T04:00:00.000Z';

function uploadField(key, extensions, name) {
  return {
    type: 'XTUpload', key, label: key, required: true, file_require: true,
    limit_ext: extensions, limit_size: 4,
    default_value: { file_name: name, file_oss: `https://example.invalid/demo/${name}`, file_size: 1 },
  };
}

function metadata(tool, records = []) {
  const argsData = {
    violin_flat: [uploadField('main', ['xlsx'], 'raincloud.xlsx')],
    gsea_analysis: [uploadField('main', ['xlsx', 'csv', 'txt'], 'ranked.xlsx')],
    gsea_customize: [uploadField('gene_set', ['csv', 'txt'], 'genes.csv'), uploadField('data', ['xlsx', 'csv', 'txt'], 'ranked.xlsx')],
    gsea_plot: [{ type: 'XTRecord', key: 'main', label: 'GSEA result', options: records,
      default_value: records[0] || [] }],
    gsea_plot2: [{ type: 'XTRecord', key: 'result', label: 'Analysis result', options: records,
      default_value: records[0] || [] }],
  }[tool];
  const argsMain = tool === 'gsea_plot'
    ? [{ key: 'id_list', form: [{ key: 'ids', required: true, default_value: 'EXAMPLE_PATHWAY' }] }]
    : [{ key: 'method', form: [{ key: 'seed', required: true, default_value: tool === 'gsea_customize' ? '2024' : '2023' }] }];
  return { module_id: tool, title: tool, uuid: `${tool}-uuid`, route: `app3.${tool}`,
    args_main: argsMain, args_specific: [], args_data: argsData, id: { duid: `${tool}-duid` }, notice: '' };
}

function record(recordId, recordName = recordId) {
  return { record_id: recordId, record_name: recordName, module_id: 'gsea_analysis',
    module_name: 'GSEA analysis', time: timestamp, label: recordName };
}

async function fixture(t, overrides = {}) {
  const parent = path.join(project, '.sandbox', 'multitool-tests');
  await fs.mkdir(parent, { recursive: true });
  const root = await fs.mkdtemp(path.join(parent, 'case-'));
  await fs.symlink(path.join(project, 'node_modules'), path.join(root, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
  await fs.symlink(path.join(project, 'skills'), path.join(root, 'skills'), process.platform === 'win32' ? 'junction' : 'dir');
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const ranked = path.join(root, 'ranked.csv');
  const geneSet = path.join(root, 'genes.csv');
  const raincloud = path.join(root, 'raincloud.xlsx');
  await fs.writeFile(ranked, 'gene,score\nTP53,2.5\nEGFR,1.2\nMYC,-0.8\n');
  await fs.writeFile(geneSet, 'PATHWAY_A,PATHWAY_B\nTP53,EGFR\nMYC,TP53\n');
  const workbook = xlsx.utils.book_new();
  xlsx.utils.book_append_sheet(workbook, xlsx.utils.aoa_to_sheet([['group', 'value'], ['A', 1], ['B', 2]]), 'data');
  xlsx.writeFile(workbook, raincloud);
  const calls = [];
  const state = { records: [], uploads: [], verifications: [], history: [] };
  const inspect = tool => metadata(tool, state.records);
  const remote = async (action, options) => {
    calls.push({ action, options: structuredClone(options) });
    if (overrides[action]) return overrides[action](options, state);
    if (action === 'inspect') return inspect(options.tool);
    if (action === 'prepare') {
      const prepare = options.input ? adapterModule.prepareInputsWithCheckpoint : adapterModule.prepareWithCheckpoint;
      return prepare({ root, options,
        getSchema: async () => {
          const schema = inspect(options.tool);
          const fields = schema.args_data.filter(field => field.type === 'XTUpload').map(field => ({
            ...field, required: true, defaultUpload: { fileName: field.default_value.file_name,
              fileOss: field.default_value.file_oss, fileSize: field.default_value.file_size },
          }));
          return { schema, menu: { uuid: schema.uuid, route: schema.route }, fields, field: fields[0] };
        },
        uploadFile: async (file, onStarted) => {
          if (overrides.uploadFile) return overrides.uploadFile(file, onStarted, state);
          await onStarted();
          state.uploads.push(file);
          return { fileName: path.basename(file), fileOss: `https://example.invalid/upload/${path.basename(file)}`, fileSize: 1 };
        },
        verifyUpload: async input => {
          state.verifications.push(input);
          if (overrides.verifyUpload) return overrides.verifyUpload(input, state);
          return { duid: `${options.tool}-verified`, schema: inspect(options.tool).args_main };
        },
      });
    }
    if (action === 'history') return state.history;
    if (action === 'submit') return { asyncSubmission: false, downloads: [
      { device: 'csv', endpoint: 'public.output.download-result', fuid: `${options.prepared.moduleId}-output`, label: 'Enrichment results' },
    ] };
    if (action === 'download') {
      await fs.writeFile(options.output, 'pathway,NES,p.adjust\nPATHWAY_A,1.5,0.02\n');
      return { saved: true, fileName: 'enrichment-results.csv' };
    }
    if (action === 'save_result') {
      state.records.push(record('saved-record-id', options.name));
      return { saved: true };
    }
    throw new Error(`Unexpected remote action ${action}`);
  };
  return { root, ranked, geneSet, raincloud, calls, state,
    adapter: adapterModule.createAdapter({ root, remote, now: () => timestamp }) };
}

async function approvedPlan(setup, options) {
  const tool = options.tool || 'violin_flat';
  await setup.adapter.runAction('inspect', { tool });
  const plan = await setup.adapter.runAction('plan', options);
  await setup.adapter.runAction('approve', { run_id: plan.run_id, digest: plan.approval_digest });
  return plan;
}

async function submittedAnalysis(setup) {
  const plan = await approvedPlan(setup, { tool: 'gsea_analysis', file: setup.ranked });
  const prepared = await setup.adapter.runAction('prepare', { run_id: plan.run_id });
  if (prepared.requires_confirmation) {
    await setup.adapter.runAction('approve', { run_id: plan.run_id, stage: 'submit', digest: prepared.submit_digest });
  }
  await setup.adapter.runAction('submit', { run_id: plan.run_id });
  return plan;
}

test('the default adapter root resolves to the source project containing its credentials', () => {
  assert.equal(adapterModule.resolveRoot(), project);
});

test('catalog includes the four original tools without a remote call', async t => {
  const setup = await fixture(t);
  const result = await setup.adapter.runAction('catalog');
  for (const id of ['gsea_analysis', 'gsea_customize', 'gsea_plot', 'violin_flat']) assert.ok(result.tools.some(tool => tool.id === id));
  assert.ok(result.tools.every(tool => tool.purpose && tool.input && tool.verification));
  assert.equal(setup.calls.length, 0);
});

test('legacy single-file plans retain their v1 structure and approval digest', async t => {
  const setup = await fixture(t);
  const plan = await setup.adapter.runAction('plan', { file: setup.raincloud });
  const stored = JSON.parse(await fs.readFile(path.join(setup.root, '.sandbox', 'runs', plan.run_id, 'state.json')));
  assert.equal(stored.schema_version, 1);
  assert.equal(stored.tool, 'violin_flat');
  assert.equal(stored.input.path, setup.raincloud);
  assert.equal(stored.approval_digest, adapterModule.digest({ tool: stored.tool, input: stored.input,
    requested: stored.requested, planned_parameters: stored.planned_parameters, api: 'https://agent.helixlife.cn' }));
});

test('tool inspection caches parameters separately and rejects unadapted modules', async t => {
  const setup = await fixture(t);
  await setup.adapter.runAction('inspect', { tool: 'gsea_analysis' });
  await setup.adapter.runAction('inspect', { tool: 'gsea_customize' });
  const analysis = await setup.adapter.runAction('plan', { tool: 'gsea_analysis', file: setup.ranked });
  const customized = await setup.adapter.runAction('plan', { tool: 'gsea_customize',
    input: { kind: 'upload', files: { gene_set: setup.geneSet, data: setup.ranked } } });
  assert.equal(analysis.planned_parameters.args_main.method.seed.value, '2023');
  assert.equal(customized.planned_parameters.args_main.method.seed.value, '2024');
  await assert.rejects(setup.adapter.runAction('inspect', { tool: 'missing_xiantao_tool_for_test' }), /adapted|supported/i);
});

test('GSEA local inputs create v2 plans and require approval before preparation', async t => {
  const setup = await fixture(t);
  await setup.adapter.runAction('inspect', { tool: 'gsea_analysis' });
  const plan = await setup.adapter.runAction('plan', { tool: 'gsea_analysis', file: setup.ranked });
  const stored = JSON.parse(await fs.readFile(path.join(setup.root, '.sandbox', 'runs', plan.run_id, 'state.json')));
  assert.equal(stored.schema_version, 2);
  assert.equal(stored.input.kind, 'upload');
  assert.equal(stored.input.files.main.sha256, crypto.createHash('sha256').update(await fs.readFile(setup.ranked)).digest('hex'));
  await assert.rejects(setup.adapter.runAction('prepare', { run_id: plan.run_id }), /Approve/i);
  assert.equal(setup.state.uploads.length, 0);
});

test('customized GSEA enforces named slots and live extension constraints', async t => {
  const setup = await fixture(t);
  await setup.adapter.runAction('inspect', { tool: 'gsea_customize' });
  const request = files => setup.adapter.runAction('plan', { tool: 'gsea_customize', input: { kind: 'upload', files } });
  await assert.rejects(request({ data: setup.ranked }), /gene_set|required|missing/i);
  await assert.rejects(request({ gene_set: setup.geneSet, data: setup.ranked, extra: setup.ranked }), /extra|unknown|slot|field/i);
  const gmt = path.join(setup.root, 'genes.gmt');
  await fs.writeFile(gmt, 'PATHWAY_A\tdescription\tTP53\tMYC\n');
  await assert.rejects(request({ gene_set: gmt, data: setup.ranked }), /extension|format|csv|txt/i);
  assert.equal(setup.state.uploads.length, 0);
});

test('changing either approved file prevents dual-file preparation', async t => {
  const setup = await fixture(t);
  const plan = await approvedPlan(setup, { tool: 'gsea_customize', input: {
    kind: 'upload', files: { gene_set: setup.geneSet, data: setup.ranked },
  } });
  await fs.appendFile(setup.geneSet, 'EGFR,MYC\n');
  await assert.rejects(setup.adapter.runAction('prepare', { run_id: plan.run_id }), /changed|match/i);
  assert.equal(setup.state.uploads.length, 0);
});

test('dual-file recovery reuses the first uploaded object after a known second-file failure', async t => {
  let attempts = 0;
  let failSecond = true;
  const setup = await fixture(t, { uploadFile: async (file, started, state) => {
    attempts += 1;
    if (attempts === 2 && failSecond) throw new Error('Temporary configuration lookup failed');
    await started();
    state.uploads.push(file);
    return { fileName: path.basename(file), fileOss: `https://example.invalid/upload/${path.basename(file)}`, fileSize: 1 };
  } });
  const plan = await approvedPlan(setup, { tool: 'gsea_customize', input: {
    kind: 'upload', files: { gene_set: setup.geneSet, data: setup.ranked },
  } });
  await assert.rejects(setup.adapter.runAction('prepare', { run_id: plan.run_id }), /Temporary/);
  assert.equal(setup.state.uploads.length, 1);
  failSecond = false;
  const prepared = await setup.adapter.runAction('prepare', { run_id: plan.run_id });
  assert.equal(prepared.state, 'prepared');
  assert.equal(setup.state.uploads.length, 2);
  assert.equal(new Set(setup.state.uploads).size, 2);
  assert.equal(attempts, 3);
  assert.equal(setup.state.verifications.length, 1);
  assert.deepEqual(setup.state.verifications[0].uploads.map(upload => upload.key).sort(), ['data', 'gene_set']);
  assert.ok(setup.state.uploads.every(file => path.extname(file) === '.csv'));
});

test('an uncertain second-file upload remains unresolved on preparation retry', async t => {
  let attempts = 0;
  const setup = await fixture(t, { uploadFile: async (file, started, state) => {
    attempts += 1;
    await started();
    if (attempts === 2) throw new Error('Connection lost after upload POST');
    state.uploads.push(file);
    return { fileName: path.basename(file), fileOss: `https://example.invalid/upload/${path.basename(file)}`, fileSize: 1 };
  } });
  const plan = await approvedPlan(setup, { tool: 'gsea_customize', input: {
    kind: 'upload', files: { gene_set: setup.geneSet, data: setup.ranked },
  } });
  await assert.rejects(setup.adapter.runAction('prepare', { run_id: plan.run_id }), /Connection/);
  await assert.rejects(setup.adapter.runAction('prepare', { run_id: plan.run_id }), /unknown|uncertain/i);
  assert.equal(attempts, 2);
  assert.equal(setup.state.uploads.length, 1);
});

test('service examples prepare without uploading a local file', async t => {
  const setup = await fixture(t);
  const plan = await approvedPlan(setup, { tool: 'gsea_analysis', input: { kind: 'demo' } });
  const prepared = await setup.adapter.runAction('prepare', { run_id: plan.run_id });
  assert.equal(prepared.state, 'prepared');
  assert.equal(setup.state.uploads.length, 0);
  const stored = JSON.parse(await fs.readFile(path.join(setup.root, '.sandbox', 'runs', plan.run_id, 'state.json')));
  assert.equal(stored.prepared.input.kind, 'upload');
  assert.equal(stored.prepared.input.uploads[0].key, 'main');
  assert.equal(stored.prepared.input.uploads[0].upload.fileName, 'ranked.xlsx');
});

test('record plotting fixes the selected record and performs no upload', async t => {
  const setup = await fixture(t);
  setup.state.records = [record('selected'), record('other')];
  const plan = await approvedPlan(setup, { tool: 'gsea_plot', input: { kind: 'record', key: 'main', record_id: 'selected' },
    args_main: { id_list: { ids: 'PATHWAY_A' } } });
  setup.state.records.reverse();
  const prepared = await setup.adapter.runAction('prepare', { run_id: plan.run_id });
  assert.equal(prepared.state, 'prepared');
  assert.equal(setup.state.uploads.length, 0);
  assert.equal(setup.state.verifications.length, 0);
  const stored = JSON.parse(await fs.readFile(path.join(setup.root, '.sandbox', 'runs', plan.run_id, 'state.json')));
  assert.equal(stored.prepared.input.kind, 'record');
  assert.equal(stored.prepared.input.record.recordId, 'selected');
  assert.equal(stored.prepared.argsMain.id_list.ids.value, 'PATHWAY_A');
});

test('record selection rejects missing and ambiguous records', async t => {
  const setup = await fixture(t);
  await setup.adapter.runAction('inspect', { tool: 'gsea_plot' });
  await assert.rejects(setup.adapter.runAction('plan', { tool: 'gsea_plot', input: { kind: 'record', key: 'main', record_id: 'missing' } }), /record|saved/i);
  setup.state.records = [record('a'), record('b')];
  await setup.adapter.runAction('inspect', { tool: 'gsea_plot' });
  await assert.rejects(setup.adapter.runAction('plan', { tool: 'gsea_plot', input: { kind: 'record', key: 'main' } }), /choose|select|record/i);
  assert.equal(setup.state.uploads.length, 0);
});

test('record plotting requires explicit pathway IDs instead of the schema example', async t => {
  const setup = await fixture(t);
  setup.state.records = [record('selected')];
  const input = { kind: 'record', key: 'main', record_id: 'selected' };
  for (const argsMain of [{}, { id_list: { ids: '' } }, { id_list: { ids: '   ' } },
    { id_list: { ids: null } }, { id_list: { ids: { value: '' } } }, { id_list: { ids: [] } }]) {
    await assert.rejects(setup.adapter.runAction('plan', {
      tool: 'gsea_plot', input, args_main: argsMain,
    }), /pathway|ids|select/i);
  }
  const plan = await setup.adapter.runAction('plan', {
    tool: 'gsea_plot', input, args_main: { id_list: { ids: 'PATHWAY_A' } },
  });
  assert.equal(plan.planned_parameters.args_main.id_list.ids.value, 'PATHWAY_A');
  assert.equal(setup.state.uploads.length, 0);
});

test('analysis data files are collected with checksums and shareable labels', async t => {
  const setup = await fixture(t);
  const plan = await submittedAnalysis(setup);
  const collected = await setup.adapter.runAction('collect', { run_id: plan.run_id });
  assert.equal(collected.state, 'complete');
  assert.equal(collected.artifacts.length, 1);
  assert.equal(path.extname(collected.artifacts[0].name), '.csv');
  assert.equal(collected.artifacts[0].sha256.length, 64);
  assert.equal(collected.artifacts[0].label, 'Enrichment results');
  assert.match(await fs.readFile(collected.artifacts[0].path, 'utf8'), /PATHWAY_A/);
  const publicRecord = await fs.readFile(path.join(setup.root, '.sandbox', 'runs', plan.run_id, 'record.json'), 'utf8');
  assert.equal(publicRecord.includes('example.invalid'), false);
});

test('data collection resumes a partial delivery without redownloading successful files', async t => {
  const attempts = [];
  let failSecond = true;
  const setup = await fixture(t, {
    submit: async () => ({ asyncSubmission: false, downloads: [
      { device: 'csv', endpoint: 'public.output.download-result', fuid: 'analysis-output', label: 'first' },
      { device: 'txt', endpoint: 'public.output.download-result', fuid: 'analysis-output', label: 'second' },
    ] }),
    download: async options => {
      attempts.push(options.item.selection_index);
      if (options.item.selection_index === 2 && failSecond) throw new Error('Temporary download failure');
      await fs.writeFile(options.output, 'pathway,NES\nPATHWAY_A,1.5\n');
      return { saved: true, fileName: `${options.item.label}.${options.item.device}` };
    },
  });
  const plan = await submittedAnalysis(setup);
  await assert.rejects(setup.adapter.runAction('collect', { run_id: plan.run_id }), /Temporary/);
  failSecond = false;
  const collected = await setup.adapter.runAction('collect', { run_id: plan.run_id });
  assert.equal(collected.state, 'complete');
  assert.equal(collected.artifacts.length, 2);
  assert.deepEqual(attempts, [1, 2, 2]);
});

test('saving an analysis associates the actual saved record and is repeatable without a second save', async t => {
  const setup = await fixture(t);
  const plan = await submittedAnalysis(setup);
  await setup.adapter.runAction('save_result', { run_id: plan.run_id, name: 'Pathway analysis' });
  await setup.adapter.runAction('save_result', { run_id: plan.run_id });
  const saves = setup.calls.filter(call => call.action === 'save_result');
  assert.equal(saves.length, 1);
  assert.equal(saves[0].options.fuid, 'gsea_analysis-output');
  assert.equal(saves[0].options.moduleId, 'gsea_analysis');
  assert.equal(saves[0].options.uuid, 'gsea_analysis-uuid');
  assert.ok(saves[0].options.name.includes(plan.run_id));
  assert.equal(setup.state.records.length, 1);
  await setup.adapter.runAction('inspect', { tool: 'gsea_plot' });
  const plotPlan = await setup.adapter.runAction('plan', { tool: 'gsea_plot',
    input: { kind: 'record', key: 'main', record_id: 'saved-record-id' },
    args_main: { id_list: { ids: 'PATHWAY_A' } },
  });
  const stored = JSON.parse(await fs.readFile(path.join(setup.root, '.sandbox', 'runs', plotPlan.run_id, 'state.json')));
  assert.ok(JSON.stringify(stored.input).includes('saved-record-id'));
  assert.equal(JSON.stringify(stored.input).includes('gsea_analysis-output'), false);
});

test('a lost save response reconciles the new record before another save is attempted', async t => {
  let saves = 0;
  const setup = await fixture(t, { save_result: async (options, state) => {
    saves += 1;
    state.records.push(record('saved-after-lost-response', options.name));
    throw new Error('Connection closed after save request');
  } });
  const plan = await submittedAnalysis(setup);
  await setup.adapter.runAction('save_result', { run_id: plan.run_id }).catch(error => assert.match(error.message, /Connection|save/i));
  await setup.adapter.runAction('save_result', { run_id: plan.run_id });
  assert.equal(saves, 1);
  assert.equal(setup.state.records[0].record_id, 'saved-after-lost-response');
});

test('generic result saving associates the explicit target tool and its named record field', async t => {
  const setup = await fixture(t);
  const analysis = await submittedAnalysis(setup);
  const firstSaveCall = setup.calls.length;
  const saved = await setup.adapter.runAction('save_result', {
    run_id: analysis.run_id, target_tool: 'gsea_plot2', record_key: 'result', name: 'Downstream analysis',
  });
  assert.equal(saved.saved_result.status, 'saved');
  assert.equal(saved.saved_result.fuid, 'gsea_analysis-output');
  assert.equal(saved.saved_result.record.key, 'result');
  assert.equal(saved.saved_result.record.recordId, 'saved-record-id');
  assert.equal(saved.saved_result.record.moduleId, 'gsea_analysis');
  const savingCalls = setup.calls.slice(firstSaveCall);
  assert.deepEqual(savingCalls.filter(call => call.action === 'inspect').map(call => call.options.tool),
    ['gsea_plot2', 'gsea_plot2']);
  const save = savingCalls.find(call => call.action === 'save_result');
  assert.equal(save.options.moduleId, 'gsea_analysis');
  assert.equal(save.options.uuid, 'gsea_analysis-uuid');
  assert.ok(save.options.name.endsWith(analysis.run_id));
  const analysisState = JSON.parse(await fs.readFile(path.join(setup.root, '.sandbox', 'runs', analysis.run_id, 'state.json')));
  assert.equal(analysisState.saved_result.target_tool, 'gsea_plot2');
  assert.equal(analysisState.saved_result.record_key, 'result');

  const plot = await setup.adapter.runAction('plan', { tool: 'gsea_plot2',
    input: { kind: 'record', key: 'result', record_id: saved.saved_result.record.recordId } });
  assert.equal(plot.tool, 'gsea_plot2');
  assert.equal(plot.input.record.key, 'result');
  assert.equal(plot.input.record.recordId, 'saved-record-id');
});

test('a lost generic save response recovers its original target and rejects target changes', async t => {
  let saves = 0;
  let savedName;
  const setup = await fixture(t, { save_result: async options => {
    saves += 1;
    savedName = options.name;
    throw new Error('Connection closed after the generic save request');
  } });
  const analysis = await submittedAnalysis(setup);
  const pending = await setup.adapter.runAction('save_result', {
    run_id: analysis.run_id, target_tool: 'gsea_plot2', record_key: 'result',
  });
  assert.equal(pending.saved_result.status, 'save_unknown');
  assert.equal(pending.saved_result.record, null);
  const callsBeforeRejectedChanges = setup.calls.length;
  for (const change of [{ target_tool: 'gsea_plot' }, { record_key: 'main' }]) {
    await assert.rejects(setup.adapter.runAction('save_result', { run_id: analysis.run_id, ...change }),
      /original target tool and record field/i);
  }
  assert.equal(setup.calls.length, callsBeforeRejectedChanges);

  setup.state.records.push(record('generic-saved-after-lost-response', savedName));
  const recoveryStart = setup.calls.length;
  const recovered = await setup.adapter.runAction('save_result', { run_id: analysis.run_id });
  assert.equal(recovered.saved_result.status, 'saved');
  assert.equal(recovered.saved_result.record.key, 'result');
  assert.equal(recovered.saved_result.record.recordId, 'generic-saved-after-lost-response');
  assert.deepEqual(setup.calls.slice(recoveryStart).filter(call => call.action === 'inspect').map(call => call.options.tool),
    ['gsea_plot2', 'gsea_plot2']);
  await setup.adapter.runAction('save_result', { run_id: analysis.run_id });
  assert.equal(saves, 1);
  assert.equal(setup.calls.filter(call => call.action === 'save_result').length, 1);
});

test('an unresolved save outcome is retained without automatically duplicating the save', async t => {
  let saves = 0;
  const setup = await fixture(t, { save_result: async () => {
    saves += 1;
    throw new Error('Connection closed after save request');
  } });
  const plan = await submittedAnalysis(setup);
  await setup.adapter.runAction('save_result', { run_id: plan.run_id }).catch(error => assert.match(error.message, /Connection|save/i));
  await setup.adapter.runAction('save_result', { run_id: plan.run_id }).catch(error => assert.match(error.message, /unknown|uncertain|save|record/i));
  assert.equal(saves, 1);
  assert.equal(setup.state.records.length, 0);
});

test('graph descriptors retain their format when the resolved filename has no extension', async t => {
  const setup = await fixture(t, {
    submit: async () => ({ asyncSubmission: false, downloads: [
      { device: 'pdf', endpoint: 'public.output.download-result', fuid: 'graph-output', label: 'GSEA enrichment' },
    ] }),
    download: async options => {
      await fs.writeFile(options.output, '%PDF-1.7\nGSEA enrichment fixture\n');
      return { saved: true, fileName: 'signed-download' };
    },
  });
  const plan = await submittedAnalysis(setup);
  const collected = await setup.adapter.runAction('collect', { run_id: plan.run_id });
  assert.equal(collected.artifacts[0].kind, 'figure');
  assert.equal(path.extname(collected.artifacts[0].name), '.pdf');
});

test('a misleading result filename cannot bypass graph magic validation', async t => {
  const setup = await fixture(t, {
    submit: async () => ({ asyncSubmission: false, downloads: [
      { device: 'pdf', endpoint: 'public.output.download-result', fuid: 'graph-output', label: 'GSEA enrichment' },
    ] }),
    download: async options => {
      await fs.writeFile(options.output, 'error,message\n403,Access denied\n');
      return { saved: true, fileName: 'result.csv' };
    },
  });
  const plan = await submittedAnalysis(setup);
  await assert.rejects(setup.adapter.runAction('collect', { run_id: plan.run_id }), /format|artifact/i);
  const stored = JSON.parse(await fs.readFile(path.join(setup.root, '.sandbox', 'runs', plan.run_id, 'state.json')));
  assert.equal(stored.state, 'result_ready');
  assert.equal(stored.artifacts.length, 0);
});

test('a save checkpoint left before its response is reconciled without another save request', async t => {
  const setup = await fixture(t);
  const plan = await submittedAnalysis(setup);
  const stateFile = path.join(setup.root, '.sandbox', 'runs', plan.run_id, 'state.json');
  const stored = JSON.parse(await fs.readFile(stateFile));
  const name = `Interrupted GSEA ${plan.run_id}`;
  stored.saved_result = { status: 'save_started', fuid: 'gsea_analysis-output', name, before_record_ids: [] };
  await fs.writeFile(stateFile, JSON.stringify(stored));
  setup.state.records.push(record('interrupted-save-record', name));
  const recovered = await setup.adapter.runAction('save_result', { run_id: plan.run_id });
  assert.equal(recovered.saved_result.status, 'saved');
  assert.equal(recovered.saved_result.record.recordId, 'interrupted-save-record');
  assert.equal(setup.calls.filter(call => call.action === 'save_result').length, 0);
});

test('completed v2 collection restores a locally damaged artifact', async t => {
  const setup = await fixture(t);
  const plan = await submittedAnalysis(setup);
  const first = await setup.adapter.runAction('collect', { run_id: plan.run_id });
  await fs.writeFile(first.artifacts[0].path, 'damaged local copy');
  const recovered = await setup.adapter.runAction('collect', { run_id: plan.run_id });
  assert.equal(recovered.state, 'complete');
  assert.equal(setup.calls.filter(call => call.action === 'download').length, 2);
  const content = await fs.readFile(recovered.artifacts[0].path);
  assert.equal(crypto.createHash('sha256').update(content).digest('hex'), first.artifacts[0].sha256);
});

test('completed v2 collection permits delivery of another selected result', async t => {
  const setup = await fixture(t, { submit: async () => ({ asyncSubmission: false, downloads: [
    { device: 'csv', endpoint: 'public.output.download-result', fuid: 'analysis-output', label: 'first' },
    { device: 'csv', endpoint: 'public.output.download-result', fuid: 'analysis-output', label: 'second' },
  ] }) });
  const plan = await submittedAnalysis(setup);
  const first = await setup.adapter.runAction('collect', { run_id: plan.run_id, items: [1] });
  assert.equal(first.artifacts.length, 1);
  const second = await setup.adapter.runAction('collect', { run_id: plan.run_id, items: [2] });
  assert.equal(second.artifacts.length, 2);
  assert.deepEqual(second.artifacts.map(artifact => artifact.label), ['first', 'second']);
  await setup.adapter.runAction('collect', { run_id: plan.run_id });
  assert.equal(setup.calls.filter(call => call.action === 'download').length, 2);
});

test('a selected record removed before preparation is not replaced with the current default', async t => {
  const setup = await fixture(t);
  setup.state.records = [record('selected'), record('other')];
  const plan = await approvedPlan(setup, { tool: 'gsea_plot',
    input: { kind: 'record', key: 'main', record_id: 'selected' }, args_main: { id_list: { ids: 'PATHWAY_A' } },
  });
  setup.state.records = [record('other')];
  await assert.rejects(setup.adapter.runAction('prepare', { run_id: plan.run_id }), /record|unavailable/i);
  assert.equal(setup.state.uploads.length, 0);
  assert.equal(setup.calls.filter(call => call.action === 'submit').length, 0);
});

test('saving several returned result identifiers requires explicit selection', async t => {
  const setup = await fixture(t, { submit: async () => ({ asyncSubmission: false, downloads: [
    { device: 'csv', endpoint: 'public.output.download-result', fuid: 'output-a', label: 'first' },
    { device: 'csv', endpoint: 'public.output.download-result', fuid: 'output-b', label: 'second' },
  ] }) });
  const plan = await submittedAnalysis(setup);
  await assert.rejects(setup.adapter.runAction('save_result', { run_id: plan.run_id }), /fuid|identifier/i);
  assert.equal(setup.calls.filter(call => call.action === 'save_result').length, 0);
  await setup.adapter.runAction('save_result', { run_id: plan.run_id, fuid: 'output-b' });
  assert.equal(setup.calls.find(call => call.action === 'save_result').options.fuid, 'output-b');
  await assert.rejects(setup.adapter.runAction('save_result', { run_id: plan.run_id, fuid: 'output-a' }), /original.*fuid/i);
  assert.equal(setup.calls.filter(call => call.action === 'save_result').length, 1);
});

test('an analysis already returned as a selectable record is associated without an extra save', async t => {
  const setup = await fixture(t);
  const plan = await submittedAnalysis(setup);
  setup.state.records.push(record('gsea_analysis-output', ''));
  const saved = await setup.adapter.runAction('save_result', { run_id: plan.run_id });
  assert.equal(saved.saved_result.status, 'saved');
  assert.equal(saved.saved_result.record.recordId, 'gsea_analysis-output');
  assert.equal(saved.saved_result.record.moduleId, 'gsea_analysis');
  assert.equal(setup.calls.filter(call => call.action === 'save_result').length, 0);
});

test('an unknown save response can associate a matching returned analysis record without another save', async t => {
  const setup = await fixture(t);
  const plan = await submittedAnalysis(setup);
  const stateFile = path.join(setup.root, '.sandbox', 'runs', plan.run_id, 'state.json');
  const stored = JSON.parse(await fs.readFile(stateFile));
  stored.saved_result = { status: 'save_unknown', fuid: 'gsea_analysis-output',
    name: `Unconfirmed ${plan.run_id}`, before_record_ids: [] };
  await fs.writeFile(stateFile, JSON.stringify(stored));
  setup.state.records.push(record('gsea_analysis-output', ''));
  const recovered = await setup.adapter.runAction('save_result', { run_id: plan.run_id });
  assert.equal(recovered.saved_result.status, 'saved');
  assert.equal(recovered.saved_result.record.recordId, 'gsea_analysis-output');
  assert.equal(setup.calls.filter(call => call.action === 'save_result').length, 0);
});

test('equal identifiers from a different source module do not establish a saved-result association', async t => {
  const setup = await fixture(t);
  const plan = await submittedAnalysis(setup);
  setup.state.records.push({ ...record('gsea_analysis-output', ''), module_id: 'different_analysis' });
  const saved = await setup.adapter.runAction('save_result', { run_id: plan.run_id });
  assert.equal(saved.saved_result.record.recordId, 'saved-record-id');
  assert.equal(saved.saved_result.record.moduleId, 'gsea_analysis');
  assert.equal(setup.calls.filter(call => call.action === 'save_result').length, 1);
});
