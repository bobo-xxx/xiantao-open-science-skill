'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const xlsx = require('xlsx');
const adapterModule = require('../skills/xiantao/scripts/adapter.cjs');

const project = path.resolve(__dirname, '..');
const timestamp = '2026-11-16T04:00:00.000Z';
const cloudTool = 'test_cloud_tool';
const textTool = 'test_text_tool';
const uploadTool = 'test_matrix_tool';

function metadata(tool) {
  let fields = [];
  if (tool === cloudTool) fields = [{ key: 'surv', label: 'Survival cohort', type: 'XTCloud' }];
  if (tool === uploadTool) fields = [{ key: 'main', label: 'Gene-set file', type: 'XTUpload',
    file_require: true, limit_ext: ['gmt', 'txt'], limit_size: 4 }];
  if (tool === 'violin_flat') fields = [{ key: 'main', type: 'XTUpload', file_require: true, limit_ext: ['xlsx'] }];
  if (tool === 'gsea_analysis') fields = [{ key: 'main', type: 'XTUpload', file_require: true, limit_ext: ['csv'] }];
  return {
    module_id: tool, uuid: `${tool}-uuid`, route: `app1.${tool}`, title: tool,
    args_data: fields,
    args_main: [{ key: 'display', form: [{ key: 'title', default_value: 'Original title' },
      { key: 'show', default_value: true }, { key: 'width', default_value: 4 }] }],
    args_specific: tool === cloudTool ? [{ key: 'genes', type: 'XTSearch-select', listen: ['surv'], default_value: '' },
      { key: 'covariates', type: 'XTSearch-arbitrary', listen: ['surv'], default_value: [] }] : [],
    id: { duid: tool === textTool ? '' : `${tool}-duid` }, notice: '',
  };
}

function catalogEntry(id, category, sources, verification = 'not-validated') {
  return { id, title: id.replaceAll('_', ' '), purpose: `Analyze ${category.toLowerCase()} data`,
    category, route: `app1.${id}`, uuid: `${id}-uuid`, integration_status: 'integrated',
    input: { sources, fields: sources.includes('cloud') ? ['surv'] : sources.includes('none') ? [] : ['main'] },
    verification, outputs: ['service-returned-files', 'skill-side-run-record'] };
}

function preparedRun(options) {
  const schema = metadata(options.tool);
  const argsMain = {};
  for (const section of schema.args_main) {
    argsMain[section.key] = {};
    for (const field of section.form) argsMain[section.key][field.key] = { value: field.default_value };
  }
  for (const [section, fields] of Object.entries(options.requested.args_main || {})) {
    for (const [key, value] of Object.entries(fields)) {
      argsMain[section][key] = value && typeof value === 'object' && Object.hasOwn(value, 'value') ? value : { value };
    }
  }
  const argsSpecific = Object.fromEntries(schema.args_specific.map(field => [field.key, field.default_value]));
  Object.assign(argsSpecific, structuredClone(options.requested.args_specific || {}));
  let input = options.input;
  if (input.kind === 'upload') input = { kind: 'upload', uploads: Object.entries(input.files).map(([key, file]) => ({
    key, label: key, upload: { fileName: file.name, fileOss: `https://example.invalid/${key}`, fileSize: file.bytes },
  })) };
  return { agent: 'aipoch-sandbox', moduleId: options.tool, uuid: schema.uuid, route: schema.route,
    duid: schema.id.duid, input, argsMain, argsSpecific, schema: schema.args_main,
    argsSpecificSchema: schema.args_specific, argsDataSchema: schema.args_data,
    overrides: structuredClone(options.requested) };
}

async function fixture(t, overrides = {}) {
  const parent = path.join(project, '.sandbox', 'full-catalog-adapter-tests');
  await fs.mkdir(parent, { recursive: true });
  const root = await fs.mkdtemp(path.join(parent, 'case-'));
  assert.ok(root.startsWith(`${parent}${path.sep}`));
  await fs.symlink(path.join(project, 'node_modules'), path.join(root, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const entries = [
    catalogEntry(cloudTool, 'Clinical significance', ['cloud']),
    catalogEntry(textTool, 'Other', ['none']),
    catalogEntry(uploadTool, 'Functional analysis', ['local-file']),
    catalogEntry('violin_flat', 'Basic plotting', ['local-file'], 'remote-validated'),
    catalogEntry('gsea_analysis', 'Functional analysis', ['local-file'], 'remote-validated'),
    catalogEntry('gsea_customize', 'Functional analysis', ['named-local-files'], 'remote-validated'),
    catalogEntry('gsea_plot', 'Functional analysis', ['saved-record'], 'remote-validated'),
  ];
  const referenceDirectory = path.join(root, 'skills', 'xiantao', 'references');
  await fs.mkdir(referenceDirectory, { recursive: true });
  await fs.writeFile(path.join(referenceDirectory, 'adapted-tools.json'), JSON.stringify({ schema_version: 3,
    snapshot: { queried_at: timestamp, cli_version: '0.1.42', candidate_count: entries.length }, tools: entries }));
  const file = path.join(root, 'sets.gmt');
  const ranked = path.join(root, 'ranked.csv');
  const raincloud = path.join(root, 'synthetic.xlsx');
  await fs.writeFile(file, 'PATHWAY_A\tdescription\tTP53\tEGFR\n');
  await fs.writeFile(ranked, 'gene,score\nTP53,2.5\nEGFR,-1.2\n');
  const workbook = xlsx.utils.book_new();
  xlsx.utils.book_append_sheet(workbook, xlsx.utils.aoa_to_sheet([['group', 'value'], ['Control', 1], ['Treatment', 2]]), 'data');
  xlsx.writeFile(workbook, raincloud);
  const calls = [];
  const state = { history: [] };
  const remote = async (action, options) => {
    calls.push({ action, options: structuredClone(options) });
    if (overrides[action]) return overrides[action](options, state);
    if (action === 'inspect') return metadata(options.tool);
    if (action === 'menus') return [...entries, { id: 'test_added_tool', title: 'Added analysis',
      uuid: 'test_added_tool-uuid', route: 'app1.test_added_tool', category: 'Other' }];
    if (action === 'cloud') return { records: [{ data_id: 'cohort-one', label: 'Cohort one', type: 'cloud' },
      { data_id: 'cohort-two', label: 'Cohort two', type: 'cloud' }], currentPage: 1, lastPage: 1, total: 2 };
    if (action === 'select_cloud') {
      const id = options.data_id || options.input?.data_id;
      if (!['cohort-one', 'cohort-two'].includes(id)) throw new Error('Choose an explicit current cloud data_id.');
      return { key: options.key || options.input?.key || 'surv', label: 'Survival cohort',
        record: { data_id: id, label: id === 'cohort-one' ? 'Cohort one' : 'Cohort two', type: 'cloud', sample_number: 99 } };
    }
    if (action === 'prepare') return preparedRun(options);
    if (action === 'update_parameters') {
      const prepared = structuredClone(options.prepared);
      for (const [section, fields] of Object.entries(options.args_main || {})) {
        for (const [key, value] of Object.entries(fields)) {
          prepared.argsMain[section][key] = value && typeof value === 'object' && Object.hasOwn(value, 'value') ? value : { value };
        }
      }
      Object.assign(prepared.argsSpecific, structuredClone(options.args_specific || {}));
      return prepared;
    }
    if (action === 'specific_search') return { choices: [{ index: 0, label: 'TP53', value: 'TP53[ENSG00000141510.17]',
      raw: 'TP53[ENSG00000141510.17]', value_type: 'string' }] };
    if (action === 'history') return state.history;
    if (action === 'submit') return { asyncSubmission: false, body: '<table><tr><td>Completed analysis</td></tr></table>', downloads: [] };
    if (action === 'download') {
      await fs.writeFile(options.output, 'gene,score\nTP53,1.5\n');
      return { saved: true, file_name: 'results.csv' };
    }
    if (action === 'view') return { downloads: [{ device: 'csv', endpoint: 'result.download', fuid: 'completed-result', label: 'Results' }] };
    throw new Error(`Unexpected remote action ${action}`);
  };
  return { root, calls, state, file, ranked, raincloud,
    adapter: adapterModule.createAdapter({ root, remote, now: () => timestamp }) };
}

async function approvedPlan(setup, options) {
  const result = await setup.adapter.runAction('plan', options);
  await setup.adapter.runAction('approve', { run_id: result.run_id, digest: result.approval_digest });
  return result;
}

async function preparePlan(setup, options) {
  const plan = await approvedPlan(setup, options);
  const prepared = await setup.adapter.runAction('prepare', { run_id: plan.run_id });
  if (prepared.requires_confirmation) await setup.adapter.runAction('approve', {
    run_id: plan.run_id, stage: 'submit', digest: prepared.submit_digest,
  });
  return prepared;
}

function navigationEntry(id = 'category_test') {
  return { ...catalogEntry(id, 'Basic plotting', []), route: '/api', directory_marked: true,
    integration_status: 'service-blocked', schema_inspection: { status: 'failed', error: 'Old category parameter query failure' } };
}

async function workerFixture(setup, menus) {
  const packageDirectory = path.join(setup.root, 'vendor', 'xiantao');
  const libraryDirectory = path.join(packageDirectory, 'dist', 'lib');
  await fs.mkdir(libraryDirectory, { recursive: true });
  await fs.writeFile(path.join(packageDirectory, 'package.json'), JSON.stringify({ version: '0.1.42', type: 'module' }));
  const libraries = {
    auth: "export async function getAuthContext() { return { agent: 'fixture', token: 'fixture-only' }; }",
    storage: "export async function resolveXiantaoToolProductUuid() { return 'fixture-product'; }",
    'tool-inputs': 'export function findDefaultXiantaoCloudInput() { return null; }',
    'xiantao-plot': 'export function buildSubmitArgsData() { return {}; }',
    xiantao: `import fs from 'node:fs/promises';
      const menus = ${JSON.stringify(menus)};
      export async function fetchToolMenus() { return menus; }
      export function isRunnableToolMenu(menu) { return Boolean(menu.code && menu.uuid && menu.route && menu.title); }
      export async function resolveToolMenuByCode(auth, product, code) {
        const flatten = nodes => nodes.flatMap(node => [node, ...flatten(node.children || [])]);
        return flatten(menus).find(menu => menu.code === code);
      }
      export async function fetchAllPlotArgs() {
        await fs.writeFile(${JSON.stringify(path.join(setup.root, 'parameter-endpoint-called'))}, 'unexpected');
        throw new Error('Parameter endpoint sentinel');
      }`,
  };
  for (const [name, source] of Object.entries(libraries)) await fs.writeFile(path.join(libraryDirectory, `${name}.js`), source);
  return (action, options = {}) => {
    const result = spawnSync(process.execPath, [path.join(project, 'skills', 'xiantao', 'scripts', 'adapter.cjs'), '--worker'], {
      cwd: setup.root, env: adapterModule.childEnvironment(setup.root), windowsHide: true, encoding: 'utf8', timeout: 10000,
      input: JSON.stringify({ root: setup.root, action, options }),
    });
    if (result.error) throw result.error;
    return JSON.parse(result.stdout);
  };
}

test('a built-in full catalog is searchable and paginated without contacting the service', async t => {
  const setup = await fixture(t);
  const all = await setup.adapter.runAction('catalog');
  assert.equal(all.tools.length, 7);
  const selected = await setup.adapter.runAction('catalog', { query: 'test', limit: 1, offset: 1 });
  assert.equal(selected.total, 3);
  assert.equal(selected.tools.length, 1);
  assert.equal(selected.offset, 1);
  assert.equal(selected.limit, 1);
  assert.equal(setup.calls.length, 0);
});

test('catalog filters keep input, category, integration and verification facts separate', async t => {
  const setup = await fixture(t);
  const cloud = await setup.adapter.runAction('catalog', { input_mode: 'cloud', category: 'Clinical significance',
    integration_status: 'integrated', verification: 'not-validated' });
  assert.deepEqual(cloud.tools.map(item => item.id), [cloudTool]);
  const verified = await setup.adapter.runAction('catalog', { verification: 'remote-validated' });
  assert.equal(verified.total, 4);
});

test('an explicit catalog refresh discovers new tools before live parameter inspection', async t => {
  const setup = await fixture(t);
  const result = await setup.adapter.runAction('catalog', { refresh: true });
  assert.ok(result.tools.some(item => item.id === 'test_added_tool'));
  await setup.adapter.runAction('inspect', { tool: 'test_added_tool' });
  const added = await setup.adapter.runAction('catalog', { query: 'test_added_tool' });
  assert.equal(added.tools.length, 1);
  assert.equal(added.tools[0].integration_status, 'integrated');
  assert.ok(setup.calls.some(call => call.action === 'menus'));
});

test('unknown and path-like tool identifiers are rejected before a remote call', async t => {
  const setup = await fixture(t);
  for (const tool of ['missing_tool', '../test_cloud_tool', 'test_cloud_tool/../../token']) {
    await assert.rejects(setup.adapter.runAction('inspect', { tool }), /tool|supported|catalog|adapted/i);
  }
  assert.equal(setup.calls.length, 0);
});

test('catalog reads normalize navigation from built-in and older cached tool lists', async t => {
  for (const cached of [false, true]) {
    const setup = await fixture(t);
    const file = path.join(setup.root, 'skills', 'xiantao', 'references', 'adapted-tools.json');
    const catalog = JSON.parse(await fs.readFile(file, 'utf8'));
    catalog.tools.push(navigationEntry());
    catalog.snapshot.blocked_count = 12;
    const selected = cached ? path.join(setup.root, '.sandbox', 'tool-cache', 'catalog.json') : file;
    await fs.mkdir(path.dirname(selected), { recursive: true });
    await fs.writeFile(selected, JSON.stringify(catalog));
    const result = await setup.adapter.runAction('catalog');
    assert.equal(result.tools.length, 7);
    assert.deepEqual(result.navigation.map(item => item.id), ['category_test']);
    assert.equal(result.navigation[0].schema_inspection, undefined);
    assert.equal(result.snapshot.navigation_count, 1);
    assert.equal(result.snapshot.menu_entry_count, 8);
    assert.equal(result.snapshot.blocked_count, 0);
    assert.equal(setup.calls.length, 0);
  }
});

test('manual navigation inspection, cloud lookup, and planning stop before parameter requests', async t => {
  const setup = await fixture(t);
  const reference = path.join(setup.root, 'skills', 'xiantao', 'references', 'adapted-tools.json');
  const catalog = JSON.parse(await fs.readFile(reference, 'utf8'));
  const navigation = navigationEntry();
  delete navigation.directory_marked;
  catalog.tools.push(navigation);
  const cached = path.join(setup.root, '.sandbox', 'tool-cache', 'catalog.json');
  await fs.mkdir(path.dirname(cached), { recursive: true });
  await fs.writeFile(cached, JSON.stringify(catalog));
  for (const action of ['inspect', 'cloud', 'plan']) {
    await assert.rejects(setup.adapter.runAction(action, { tool: navigation.id, input: { kind: 'none' } }),
      /navigation category.*specific analysis tool/i);
  }
  assert.equal(setup.calls.length, 0);
});

test('catalog refresh replaces navigation and recalculates statistics while preserving executable directory menus', async t => {
  let menus;
  const setup = await fixture(t, { menus: async () => menus });
  const source = JSON.parse(await fs.readFile(path.join(setup.root, 'skills', 'xiantao', 'references', 'adapted-tools.json')));
  const previous = { ...source, navigation: [navigationEntry('category_removed')],
    snapshot: { ...source.snapshot, blocked_count: 12, navigation_count: 12 } };
  const cache = path.join(setup.root, '.sandbox', 'tool-cache', 'catalog.json');
  await fs.mkdir(path.dirname(cache), { recursive: true });
  await fs.writeFile(cache, JSON.stringify(previous));
  const group = { ...catalogEntry('group_plot', 'Basic plotting', ['local-file']), directory_marked: true };
  menus = [...source.tools, group, { id: 'category_current', title: 'Current category', uuid: 'current-uuid', route: '/api' }];
  const refreshed = await setup.adapter.runAction('catalog', { refresh: true });
  assert.equal(refreshed.tools.length, 8);
  assert.deepEqual(refreshed.navigation.map(item => item.id), ['category_current']);
  assert.equal(refreshed.snapshot.blocked_count, 0);
  assert.equal(refreshed.snapshot.navigation_count, 1);
  assert.equal(refreshed.snapshot.menu_entry_count, 9);
  assert.equal(refreshed.tools.find(item => item.id === 'group_plot').directory_marked, true);
  await setup.adapter.runAction('inspect', { tool: 'group_plot' });
  const persisted = JSON.parse(await fs.readFile(cache, 'utf8'));
  assert.equal(persisted.snapshot.success_count, 1);
  assert.equal(persisted.snapshot.blocked_count, 0);
  menus = [...source.tools, group];
  const removed = await setup.adapter.runAction('catalog', { refresh: true });
  assert.deepEqual(removed.navigation, []);
  assert.equal(removed.snapshot.navigation_count, 0);
  assert.equal(removed.snapshot.menu_entry_count, 8);
});

test('catalog refresh permits a formerly navigational identifier to become a real tool', async t => {
  let menus;
  const setup = await fixture(t, { menus: async () => menus });
  const source = JSON.parse(await fs.readFile(path.join(setup.root, 'skills', 'xiantao', 'references', 'adapted-tools.json')));
  const cache = path.join(setup.root, '.sandbox', 'tool-cache', 'catalog.json');
  await fs.mkdir(path.dirname(cache), { recursive: true });
  await fs.writeFile(cache, JSON.stringify({ ...source, navigation: [navigationEntry()] }));
  menus = [...source.tools, { id: 'category_test', title: 'New analysis', uuid: 'new-uuid', route: 'app1.category_test' }];
  const refreshed = await setup.adapter.runAction('catalog', { refresh: true });
  assert.ok(refreshed.tools.some(item => item.id === 'category_test'));
  assert.deepEqual(refreshed.navigation, []);
  await setup.adapter.runAction('inspect', { tool: 'category_test' });
  assert.equal(setup.calls.filter(call => call.action === 'inspect').length, 1);
});

test('the native worker rejects a currently navigational menu before fetching its parameter schema', async t => {
  const setup = await fixture(t);
  const source = path.join(setup.root, 'skills', 'xiantao', 'references', 'adapted-tools.json');
  const catalog = JSON.parse(await fs.readFile(source, 'utf8'));
  catalog.tools.push(catalogEntry('category_test', 'Basic plotting', ['none']));
  await fs.writeFile(source, JSON.stringify(catalog));
  const worker = await workerFixture(setup, [{ code: 'category_test', title: 'Category', uuid: 'category_test-uuid', route: '/api' }]);
  const result = worker('inspect', { tool: 'category_test' });
  assert.equal(result.ok, false);
  assert.match(result.message, /navigation category.*specific analysis tool/i);
  await assert.rejects(fs.stat(path.join(setup.root, 'parameter-endpoint-called')), /ENOENT/);
});

test('the native menu worker keeps directory metadata and visits executable child tools', async t => {
  const setup = await fixture(t);
  const worker = await workerFixture(setup, [{ code: 'category_test', title: 'Category', uuid: 'category-uuid', route: '/api',
    is_directory: true, children: [{ code: 'group_plot', title: 'Grouped comparison', uuid: 'group-uuid', route: 'app1.group_plot',
      is_directory: true }] }]);
  const result = worker('menus');
  assert.equal(result.ok, true);
  assert.equal(result.data.find(item => item.id === 'category_test').directory_marked, true);
  assert.equal(result.data.find(item => item.id === 'group_plot').directory_marked, true);
  assert.equal(result.data.find(item => item.id === 'group_plot').route, 'app1.group_plot');
});

test('cloud discovery is read-only and the chosen actual dataset is fixed in a v3 plan', async t => {
  const setup = await fixture(t);
  const listing = await setup.adapter.runAction('cloud', { tool: cloudTool, key: 'surv', filter: 'Cohort', page: 1 });
  assert.equal(listing.records.length, 2);
  const plan = await setup.adapter.runAction('plan', { tool: cloudTool,
    input: { kind: 'cloud', key: 'surv', data_id: 'cohort-two' } });
  const state = JSON.parse(await fs.readFile(path.join(setup.root, '.sandbox', 'runs', plan.run_id, 'state.json')));
  assert.equal(state.schema_version, 3);
  assert.equal(state.input.cloud.record.data_id, 'cohort-two');
  assert.equal(plan.input.kind, 'cloud');
  assert.equal(setup.calls.some(call => ['prepare', 'submit', 'download'].includes(call.action)), false);
  await assert.rejects(setup.adapter.runAction('prepare', { run_id: plan.run_id }), /Approve/i);
});

test('a missing or unavailable cloud data_id cannot silently choose a different dataset', async t => {
  const setup = await fixture(t);
  for (const input of [{ kind: 'cloud', key: 'surv' }, { kind: 'cloud', key: 'surv', data_id: 'removed-cohort' }]) {
    await assert.rejects(setup.adapter.runAction('plan', { tool: cloudTool, input }), /cloud|data_id|explicit|select|choose/i);
  }
  assert.equal(setup.calls.some(call => ['prepare', 'submit'].includes(call.action)), false);
});

test('a no-file tool creates and prepares a v3 run with an empty duid', async t => {
  const setup = await fixture(t);
  const prepared = await preparePlan(setup, { tool: textTool, input: { kind: 'none' } });
  assert.equal(prepared.state, 'prepared');
  assert.equal(prepared.input.kind, 'none');
  const state = JSON.parse(await fs.readFile(path.join(setup.root, '.sandbox', 'runs', prepared.run_id, 'state.json')));
  assert.equal(state.schema_version, 3);
  assert.equal(state.prepared.duid, '');
  assert.equal(state.prepared.input.kind, 'none');
  assert.equal(setup.calls.filter(call => call.action === 'prepare').length, 1);
});

test('schema-allowed non-spreadsheet uploads preserve their full file hash', async t => {
  const setup = await fixture(t);
  const plan = await setup.adapter.runAction('plan', { tool: uploadTool,
    input: { kind: 'upload', files: { main: setup.file } } });
  const expected = crypto.createHash('sha256').update(await fs.readFile(setup.file)).digest('hex');
  assert.equal(plan.input.files.main.sha256, expected);
  assert.equal(plan.input.files.main.name, 'sets.gmt');
  assert.equal(setup.calls.some(call => ['prepare', 'submit'].includes(call.action)), false);
});

test('dynamic option searches use the prepared dataset and retain exact service values', async t => {
  const setup = await fixture(t);
  const prepared = await preparePlan(setup, { tool: cloudTool,
    input: { kind: 'cloud', key: 'surv', data_id: 'cohort-one' } });
  const result = await setup.adapter.runAction('specific_search', { run_id: prepared.run_id, key: 'genes', query: 'TP53' });
  assert.equal(result.choices[0].value, 'TP53[ENSG00000141510.17]');
  const call = setup.calls.find(item => item.action === 'specific_search');
  assert.equal(call.options.prepared.input.cloud.record.data_id, 'cohort-one');
  assert.equal(call.options.prepared.moduleId, cloudTool);
  await assert.rejects(setup.adapter.runAction('specific_search', {
    run_id: prepared.run_id, key: 'made_up_field', query: 'TP53',
  }), /field|schema|search|parameter/i);
  assert.equal(setup.calls.filter(item => item.action === 'specific_search').length, 1);
});

test('the same tool keeps dynamic search context isolated between two prepared datasets', async t => {
  const setup = await fixture(t);
  const first = await preparePlan(setup, { tool: cloudTool,
    input: { kind: 'cloud', key: 'surv', data_id: 'cohort-one' } });
  const second = await preparePlan(setup, { tool: cloudTool,
    input: { kind: 'cloud', key: 'surv', data_id: 'cohort-two' } });
  await setup.adapter.runAction('specific_search', { run_id: first.run_id, key: 'genes', query: 'TP53' });
  await setup.adapter.runAction('specific_search', { run_id: second.run_id, key: 'genes', query: 'EGFR' });
  const searches = setup.calls.filter(item => item.action === 'specific_search');
  assert.deepEqual(searches.map(item => item.options.prepared.input.cloud.record.data_id), ['cohort-one', 'cohort-two']);
  assert.deepEqual(searches.map(item => item.options.query), ['TP53', 'EGFR']);
});

test('unsupported input schemas remain visible and cannot fall back to no-file submission', async t => {
  const schemas = [
    [{ key: 'main', type: 'XTUnknownInput' }],
    [{ key: 'surv', type: 'XTCloud' }, { key: 'main', type: 'XTUpload' }],
    [{ key: 'first', type: 'XTRecord' }, { key: 'second', type: 'XTRecord' }],
  ];
  for (const argsData of schemas) {
    const setup = await fixture(t, { inspect: async () => ({ ...metadata(cloudTool), args_data: argsData }) });
    await assert.rejects(setup.adapter.runAction('plan', { tool: cloudTool, input: { kind: 'none' } }),
      /unsupported|mixed|one|input|CLI/i);
    const catalog = await setup.adapter.runAction('catalog', { query: cloudTool });
    assert.equal(catalog.tools[0].integration_status, 'unsupported');
    assert.equal(catalog.tools[0].verification, 'not-validated');
    assert.equal(setup.calls.some(item => ['prepare', 'submit'].includes(item.action)), false);
  }
});

test('a service inspection failure remains in the catalog and can recover on a later inspection', async t => {
  let unavailable = true;
  const setup = await fixture(t, { inspect: async options => {
    if (unavailable) throw new Error('The remote schema service is temporarily unavailable');
    return metadata(options.tool);
  } });
  await assert.rejects(setup.adapter.runAction('inspect', { tool: cloudTool }), /temporarily unavailable/);
  const blocked = await setup.adapter.runAction('catalog', { query: cloudTool });
  assert.equal(blocked.tools[0].integration_status, 'service-blocked');
  assert.equal(blocked.tools[0].verification, 'not-validated');
  unavailable = false;
  await setup.adapter.runAction('inspect', { tool: cloudTool });
  const recovered = await setup.adapter.runAction('catalog', { query: cloudTool });
  assert.equal(recovered.tools[0].integration_status, 'integrated');
  assert.equal(recovered.tools[0].verification, 'not-validated');
});

test('a v3 parameter edit refreshes online values and invalidates the earlier submit approval', async t => {
  const setup = await fixture(t);
  const prepared = await preparePlan(setup, { tool: cloudTool,
    input: { kind: 'cloud', key: 'surv', data_id: 'cohort-one' } });
  const edited = await setup.adapter.runAction('prepare', { run_id: prepared.run_id,
    args_main: { display: { title: '', show: false, width: 0 } },
    args_specific: { genes: 'TP53[ENSG00000141510.17]', covariates: [{ variable: 'Age', attrs: [0, false] }] } });
  assert.equal(edited.requires_confirmation, true);
  assert.equal(edited.final_parameters.args_main.display.title.value, '');
  assert.equal(edited.final_parameters.args_main.display.show.value, false);
  assert.equal(edited.final_parameters.args_main.display.width.value, 0);
  assert.deepEqual(edited.final_parameters.args_specific.covariates, [{ variable: 'Age', attrs: [0, false] }]);
  assert.ok(setup.calls.some(call => call.action === 'update_parameters'));
  await assert.rejects(setup.adapter.runAction('submit', { run_id: prepared.run_id }), /Approve|prepared|parameters/i);
  await setup.adapter.runAction('approve', { run_id: edited.run_id, stage: 'submit', digest: edited.submit_digest });
  assert.equal((await setup.adapter.runAction('submit', { run_id: edited.run_id })).state, 'result_ready');
});

test('refreshing v3 option metadata keeps approval when actual parameter values are unchanged', async t => {
  const setup = await fixture(t, { update_parameters: async options => {
    const prepared = structuredClone(options.prepared);
    prepared.argsMain.display.title.options = ['Original title', 'Another title'];
    return prepared;
  } });
  const prepared = await preparePlan(setup, { tool: textTool, input: { kind: 'none' } });
  const refreshed = await setup.adapter.runAction('prepare', { run_id: prepared.run_id, args_main: {} });
  assert.equal(refreshed.requires_confirmation, false);
  assert.notEqual(refreshed.submit_digest, prepared.submit_digest);
  assert.equal((await setup.adapter.runAction('submit', { run_id: refreshed.run_id })).state, 'result_ready');
});

test('a v3 preparation response cannot switch the approved tool', async t => {
  const setup = await fixture(t, { prepare: async options => ({ ...preparedRun(options), moduleId: 'different_tool' }) });
  const plan = await approvedPlan(setup, { tool: textTool, input: { kind: 'none' } });
  await assert.rejects(setup.adapter.runAction('prepare', { run_id: plan.run_id }), /tool|approved|differ/i);
  assert.equal(setup.calls.some(call => call.action === 'submit'), false);
});

test('a prepared v3 run is reused without a second preparation or dataset selection', async t => {
  const setup = await fixture(t);
  const prepared = await preparePlan(setup, { tool: cloudTool,
    input: { kind: 'cloud', key: 'surv', data_id: 'cohort-one' } });
  const selections = setup.calls.filter(call => call.action === 'select_cloud').length;
  const next = await setup.adapter.runAction('prepare', { run_id: prepared.run_id });
  assert.equal(next.run_id, prepared.run_id);
  assert.equal(next.submit_digest, prepared.submit_digest);
  assert.equal(setup.calls.filter(call => call.action === 'prepare').length, 1);
  assert.equal(setup.calls.filter(call => call.action === 'select_cloud').length, selections);
});

test('body-only service results are delivered with checksums and repeatable collection', async t => {
  const setup = await fixture(t);
  const prepared = await preparePlan(setup, { tool: textTool, input: { kind: 'none' } });
  await setup.adapter.runAction('submit', { run_id: prepared.run_id });
  const collected = await setup.adapter.runAction('collect', { run_id: prepared.run_id });
  assert.equal(collected.state, 'complete');
  assert.equal(collected.artifacts.length, 1);
  const artifact = collected.artifacts[0];
  const bytes = await fs.readFile(artifact.path);
  assert.equal(bytes.toString(), '<table><tr><td>Completed analysis</td></tr></table>');
  assert.equal(artifact.sha256, crypto.createHash('sha256').update(bytes).digest('hex'));
  const repeated = await setup.adapter.runAction('collect', { run_id: prepared.run_id });
  assert.equal(repeated.artifacts.length, 1);
  assert.equal(repeated.artifacts[0].sha256, artifact.sha256);
  assert.equal(setup.calls.some(call => call.action === 'download'), false);
});

test('v3 data collection uses all returned files and resumes an existing asynchronous task', async t => {
  const setup = await fixture(t, { submit: async (options, state) => {
    state.history = [{ fuid: 'completed-result', module_id: options.prepared.moduleId, time: timestamp, status: '计算中' }];
    return { asyncSubmission: true, downloads: [] };
  } });
  const prepared = await preparePlan(setup, { tool: textTool, input: { kind: 'none' } });
  assert.equal((await setup.adapter.runAction('submit', { run_id: prepared.run_id })).state, 'submitted');
  setup.state.history[0].status = '计算完成';
  assert.equal((await setup.adapter.runAction('resume', { run_id: prepared.run_id })).state, 'result_ready');
  const result = await setup.adapter.runAction('collect', { run_id: prepared.run_id });
  assert.equal(result.state, 'complete');
  assert.equal(result.artifacts[0].kind, 'data');
  assert.equal(result.artifacts[0].name.endsWith('.csv'), true);
  assert.equal(setup.calls.filter(call => call.action === 'submit').length, 1);
});

test('legacy file and GSEA entry points preserve their v1 and v2 state shapes', async t => {
  const setup = await fixture(t);
  const legacy = await setup.adapter.runAction('plan', { file: setup.raincloud });
  const gsea = await setup.adapter.runAction('plan', { tool: 'gsea_analysis', file: setup.ranked });
  const readState = async run => JSON.parse(await fs.readFile(path.join(setup.root, '.sandbox', 'runs', run.run_id, 'state.json')));
  assert.equal((await readState(legacy)).schema_version, 1);
  assert.equal((await readState(gsea)).schema_version, 2);
  assert.equal(legacy.input.name, 'synthetic.xlsx');
  assert.equal(gsea.input.kind, 'upload');
});

for (const kind of ['cloud', 'none']) {
  test(`v3 ${kind} preparation checkpoints reuse the refreshed input without an upload`, async t => {
    const setup = await fixture(t);
    const tool = kind === 'cloud' ? cloudTool : textTool;
    const input = kind === 'cloud' ? { kind: 'cloud', cloud: { key: 'surv', label: 'Survival cohort',
      record: { data_id: 'cohort-one', label: 'Cohort one', type: 'cloud' } } } : { kind: 'none' };
    const options = { tool, state_version: 3, run_id: crypto.randomUUID(), input,
      requested: { args_main: {}, args_specific: {} } };
    let schemaCalls = 0;
    let refreshCalls = 0;
    let uploadCalls = 0;
    const prepare = () => adapterModule.prepareInputsWithCheckpoint({
      root: setup.root, options,
      getSchema: async () => {
        schemaCalls += 1;
        const schema = metadata(tool);
        return { schema, menu: { uuid: schema.uuid, route: schema.route } };
      },
      uploadFile: async () => { uploadCalls += 1; throw new Error('Unexpected upload'); },
      verifyUpload: async () => { uploadCalls += 1; throw new Error('Unexpected upload verification'); },
      refreshParameters: async prepared => {
        refreshCalls += 1;
        return { ...prepared, argsSpecific: { ...prepared.argsSpecific, inspected: true } };
      },
    });
    const first = await prepare();
    const repeated = await prepare();
    assert.deepEqual(repeated, first);
    assert.equal(first.input.kind, kind);
    assert.equal(first.argsSpecific.inspected, true);
    if (kind === 'none') assert.equal(first.duid, '');
    else assert.equal(first.input.cloud.record.data_id, 'cohort-one');
    assert.equal(schemaCalls, 1);
    assert.equal(refreshCalls, 1);
    assert.equal(uploadCalls, 0);
    const checkpoint = JSON.parse(await fs.readFile(path.join(setup.root, '.sandbox', 'runs', options.run_id, 'prepare-checkpoint.json')));
    assert.equal(checkpoint.schema_version, 3);
    assert.equal(checkpoint.phase, 'verified');
  });
}

test('v3 preparation requires a current cloud field and reserves none input for no-file schemas', async t => {
  const setup = await fixture(t);
  const cases = [
    { tool: cloudTool, input: { kind: 'cloud', cloud: { key: 'removed_field', label: 'Removed', record: { data_id: 'cohort-one' } } } },
    { tool: cloudTool, input: { kind: 'none' } },
  ];
  for (const item of cases) {
    let refreshCalls = 0;
    await assert.rejects(adapterModule.prepareInputsWithCheckpoint({
      root: setup.root,
      options: { ...item, state_version: 3, run_id: crypto.randomUUID(), requested: { args_main: {}, args_specific: {} } },
      getSchema: async () => ({ schema: metadata(item.tool), menu: { uuid: `${item.tool}-uuid`, route: `app1.${item.tool}` } }),
      uploadFile: async () => { throw new Error('Unexpected upload'); },
      verifyUpload: async () => { throw new Error('Unexpected verification'); },
      refreshParameters: async prepared => { refreshCalls += 1; return prepared; },
    }), /cloud|input|field|selection/i);
    assert.equal(refreshCalls, 0);
  }
});

test('the real parameter refresh helper absorbs cloud schema updates and preserves explicit nested values', async () => {
  const cloud = { key: 'surv', label: 'Survival cohort', record: {
    data_id: 'cohort-one', label: 'Cohort one', type: 'cloud', sample_number: 99,
  } };
  const prepared = preparedRun({ tool: cloudTool, input: { kind: 'cloud', cloud },
    requested: { args_main: {}, args_specific: {} } });
  const original = structuredClone(prepared);
  const normalized = { ...cloud, record: { ...cloud.record, sample_number: 100, data_filter: { value: 'primary' } } };
  const updatedMain = [{ key: 'display', form: [{ key: 'title', default_value: 'Server title' },
    { key: 'show', default_value: true }, { key: 'width', default_value: 8 }, { key: 'caption', default_value: 'Current cohort' }] }];
  const updatedSpecific = [{ key: 'genes', type: 'XTSearch-select', listen: ['surv'], default_value: 'EGFR' },
    { key: 'covariates', type: 'XTSearch-arbitrary', listen: ['surv'], default_value: [] },
    { key: 'available', type: 'XTSwitch', default_value: true }];
  const covariance = [{ variable: 'Age', attrs: [0, false], options: { active: false, minimum: 0 } }];
  const calls = [];
  const result = await adapterModule.refreshPreparedParameters(prepared, {
    args_main: { display: { title: '', show: false, width: 0 } },
    args_specific: { genes: 'TP53[ENSG00000141510.17]', covariates: covariance },
  }, {
    buildArgsData: (duid, input) => ({ duid, info: { [input.cloud.key]: structuredClone(input.cloud.record) } }),
    findCloudInput: fields => {
      const field = fields.find(item => item.type === 'XTCloud');
      return field ? { key: field.key, label: field.label, record: field.default_value } : null;
    },
    updateArgs: async request => {
      calls.push(structuredClone(request));
      return { id: { duid: 'normalized-duid' }, args_main: updatedMain, args_specific: updatedSpecific,
        args_data: [{ key: normalized.key, label: normalized.label, type: 'XTCloud', default_value: normalized.record }] };
    },
  });
  assert.deepEqual(calls.map(item => item.argsKey), ['surv', 'genes', 'covariates']);
  assert.equal(calls[0].argsData.duid, `${cloudTool}-duid`);
  assert.equal(calls[1].argsData.duid, 'normalized-duid');
  assert.equal(calls[1].argsData.info.surv.sample_number, 100);
  assert.equal(calls[1].argsMain.display.caption.value, 'Current cohort');
  assert.deepEqual(calls[2].argsSpecific.covariates, covariance);
  assert.equal(result.duid, 'normalized-duid');
  assert.deepEqual(result.input.cloud, normalized);
  assert.deepEqual(result.schema, updatedMain);
  assert.deepEqual(result.argsSpecificSchema, updatedSpecific);
  assert.equal(result.argsMain.display.title.value, '');
  assert.equal(result.argsMain.display.show.value, false);
  assert.equal(result.argsMain.display.width.value, 0);
  assert.equal(result.argsMain.display.caption.value, 'Current cohort');
  assert.equal(result.argsSpecific.genes, 'TP53[ENSG00000141510.17]');
  assert.equal(result.argsSpecific.available, true);
  assert.deepEqual(result.argsSpecific.covariates, covariance);
  assert.deepEqual(prepared, original);
});

test('the real parameter refresh helper rejects a cloud response that switches the selected field or dataset', async () => {
  const input = { kind: 'cloud', cloud: { key: 'surv', label: 'Survival cohort',
    record: { data_id: 'cohort-one', type: 'cloud' } } };
  const replacements = [
    { key: 'surv', label: 'Survival cohort', record: { data_id: 'cohort-two', type: 'cloud' } },
    { key: 'another_field', label: 'Other cohort', record: { data_id: 'cohort-one', type: 'cloud' } },
  ];
  for (const cloud of replacements) {
    const prepared = preparedRun({ tool: cloudTool, input, requested: { args_main: {}, args_specific: {} } });
    await assert.rejects(adapterModule.refreshPreparedParameters(prepared, {}, {
      buildArgsData: (duid, selected) => ({ duid, info: { [selected.cloud.key]: selected.cloud.record } }),
      findCloudInput: () => cloud,
      updateArgs: async () => ({ args_data: [{ key: cloud.key, type: 'XTCloud', default_value: cloud.record }] }),
    }), /changed|selected|dataset|plan/i);
    assert.equal(prepared.input.cloud.key, 'surv');
    assert.equal(prepared.input.cloud.record.data_id, 'cohort-one');
  }
});

test('the real parameter refresh helper keeps a no-file empty duid without issuing a synthetic update', async () => {
  const prepared = preparedRun({ tool: textTool, input: { kind: 'none' }, requested: { args_main: {}, args_specific: {} } });
  let updates = 0;
  const result = await adapterModule.refreshPreparedParameters(prepared, {}, {
    updateArgs: async () => { updates += 1; throw new Error('No input or parameter key should be updated'); },
    buildArgsData: () => { throw new Error('No input data should be constructed'); },
    findCloudInput: () => { throw new Error('No cloud selection should be read'); },
  });
  assert.equal(updates, 0);
  assert.equal(result.duid, '');
  assert.deepEqual(result.input, { kind: 'none' });
  assert.deepEqual(result.argsMain, prepared.argsMain);
  assert.deepEqual(result.argsSpecific, {});
});

test('an upload without specific parameters preserves its verified duid without a schema update', async () => {
  const prepared = preparedRun({ tool: uploadTool, input: { kind: 'upload', files: {
    main: { name: 'example.gmt', bytes: 23 },
  } }, requested: { args_main: {}, args_specific: {} } });
  prepared.duid = 'verified-upload-duid';
  let updates = 0;
  const result = await adapterModule.refreshPreparedParameters(prepared, {}, {
    buildArgsData: () => { throw new Error('An upload without specific edits needs no parameter payload'); },
    findCloudInput: () => { throw new Error('Uploaded files have no cloud record'); },
    updateArgs: async () => { updates += 1; throw new Error('An upload without specific edits needs no schema update'); },
  });
  assert.equal(updates, 0);
  assert.equal(result.duid, 'verified-upload-duid');
  assert.deepEqual(result.input, prepared.input);
  assert.deepEqual(result.argsMain, prepared.argsMain);
});

test('an upload specific-parameter edit retains its verified duid when the service returns a demo schema id', async () => {
  const prepared = preparedRun({ tool: uploadTool, input: { kind: 'upload', files: {
    main: { name: 'example.gmt', bytes: 23 },
  } }, requested: { args_main: {}, args_specific: {} } });
  prepared.duid = 'verified-upload-duid';
  prepared.argsSpecificSchema = [{ key: 'method', type: 'XTSelect', default_value: 'standard' }];
  prepared.argsSpecific = { method: 'standard' };
  const mainSchema = metadata(uploadTool).args_main;
  mainSchema[0].form.push({ key: 'caption', default_value: 'Service caption' });
  const updates = [];
  const result = await adapterModule.refreshPreparedParameters(prepared, {
    args_main: { display: { title: 'Updated title', width: 8 } },
    args_specific: { method: 'custom' },
  }, {
    buildArgsData: (duid, input) => ({ duid, info: Object.fromEntries(input.uploads.map(item => [item.key, item.upload])) }),
    findCloudInput: () => { throw new Error('Uploaded files have no cloud record'); },
    updateArgs: async request => {
      updates.push(structuredClone(request));
      assert.equal(request.argsData.duid, 'verified-upload-duid');
      assert.equal(request.argsMain.display.title.value, 'Updated title');
      assert.equal(request.argsSpecific.method, 'custom');
      return { id: { duid: 'demo' }, args_main: mainSchema, args_specific: prepared.argsSpecificSchema };
    },
  });
  assert.deepEqual(updates.map(request => request.argsKey), ['method']);
  assert.equal(result.duid, 'verified-upload-duid');
  assert.deepEqual(result.input, prepared.input);
  assert.equal(result.argsMain.display.title.value, 'Updated title');
  assert.equal(result.argsMain.display.width.value, 8);
  assert.equal(result.argsMain.display.caption.value, 'Service caption');
  assert.equal(result.argsSpecific.method, 'custom');
  assert.deepEqual(result.schema, mainSchema);
});

test('a v3 online parameter response cannot switch the prepared tool or its selected input', async t => {
  const mutations = [
    prepared => { prepared.moduleId = 'different_tool'; },
    prepared => { prepared.uuid = 'different-uuid'; },
    prepared => { prepared.route = 'app1.different_route'; },
    prepared => { prepared.input = { kind: 'none' }; },
    prepared => { prepared.input.cloud.key = 'another_field'; },
    prepared => { prepared.input.cloud.record.data_id = 'cohort-two'; },
  ];
  for (const mutate of mutations) {
    const setup = await fixture(t, { update_parameters: async options => {
      const result = structuredClone(options.prepared);
      mutate(result);
      return result;
    } });
    const prepared = await preparePlan(setup, { tool: cloudTool,
      input: { kind: 'cloud', key: 'surv', data_id: 'cohort-one' } });
    const stateFile = path.join(setup.root, '.sandbox', 'runs', prepared.run_id, 'state.json');
    const before = JSON.parse(await fs.readFile(stateFile));
    await assert.rejects(setup.adapter.runAction('prepare', { run_id: prepared.run_id, args_main: {} }),
      /tool|uuid|route|input|dataset|identity|changed|selected|plan/i);
    const after = JSON.parse(await fs.readFile(stateFile));
    assert.deepEqual(after.prepared, before.prepared);
    assert.equal(setup.calls.some(item => item.action === 'submit'), false);
  }
});
