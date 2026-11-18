'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { classifySchema, filterCatalog, preserveToolMetadata, isNavigationMenu, normalizeCatalog } = require('../skills/xiantao/scripts/catalog.cjs');
const { menuCandidates, collectToolCatalog } = require('../scripts/refresh-tool-catalog.cjs');

const project = path.resolve(__dirname, '..');

async function cacheDirectory(t) {
  const parent = path.join(project, '.sandbox', 'catalog-tests');
  await fs.mkdir(parent, { recursive: true });
  const directory = await fs.mkdtemp(path.join(parent, 'case-'));
  t.after(async () => {
    if (!directory.startsWith(`${parent}${path.sep}`)) throw new Error('The test cleanup path leaves its workspace.');
    await fs.rm(directory, { recursive: true, force: true });
  });
  return directory;
}

function menu(code, extra = {}) {
  return { code, uuid: `${code}-uuid`, route: `app1.${code}`, title: code, ...extra };
}

function upload(key) {
  return { key, type: 'XTUpload', required: true,
    default_value: { file_name: `${key}.xlsx`, file_oss: `https://example.invalid/${key}.xlsx`, file_size: 10 } };
}

test('catalog discovery includes executable menus carrying a directory marker', () => {
  const candidates = menuCandidates([{ code: 'module_basic', children: [menu('group_plot', { is_directory: true,
    children: [menu('violin_flat')] })] }]);
  assert.deepEqual(candidates.map(item => item.id), ['group_plot', 'violin_flat']);
  assert.equal(candidates[0].category, 'basic');
  assert.equal(candidates[0].directory_marked, true);
});

test('catalog discovery traverses navigation categories without inspecting them as tools', async t => {
  const directory = await cacheDirectory(t);
  const menus = [menu('category_gsea', { route: '/api', is_directory: true,
    children: [menu('gsea_analysis'), menu('group_plot', { is_directory: true })] }),
    menu('category_named_analysis')];
  assert.deepEqual(menuCandidates(menus).map(item => item.id), ['gsea_analysis', 'group_plot', 'category_named_analysis']);
  const inspected = [];
  const catalog = await collectToolCatalog({ menus, cacheDirectory: directory, inspect: async entry => {
    inspected.push(entry.id);
    return { args_data: [upload('main')] };
  } });
  assert.deepEqual(inspected.sort(), ['category_named_analysis', 'group_plot', 'gsea_analysis']);
  assert.deepEqual(catalog.navigation.map(entry => entry.id), ['category_gsea']);
  assert.equal(catalog.snapshot.candidate_count, 3);
  assert.equal(catalog.snapshot.navigation_count, 1);
  assert.equal(catalog.snapshot.menu_entry_count, 4);
  assert.equal(catalog.snapshot.blocked_count, 0);
});

test('navigation recognition works for raw menus and historical flattened identities', () => {
  assert.equal(isNavigationMenu(menu('category_gsea', { route: '/api', is_directory: true })), true);
  assert.equal(isNavigationMenu({ module_id: 'category_gsea', route: '/api' }), true);
  assert.equal(isNavigationMenu({ id: 'category_gsea', route: '/api/', directory_marked: true }), true);
  assert.equal(isNavigationMenu(menu('group_plot', { is_directory: true })), false);
  assert.equal(isNavigationMenu(menu('category_named_analysis')), false);
});

test('legacy catalog normalization corrects navigation errors while retaining real service failures', () => {
  const legacy = { schema_version: 3, snapshot: { queried_at: 'original-query', candidate_count: 3, blocked_count: 2 }, tools: [
    { id: 'category_gsea', uuid: 'category-uuid', route: '/api', title: 'GSEA category', directory_marked: true,
      integration_status: 'service-blocked', schema_inspection: { status: 'failed', error: 'Category request rejected' } },
    { id: 'group_plot', route: 'app1.group_plot', directory_marked: true, integration_status: 'integrated',
      verification: 'remote-validated', schema_inspection: { status: 'available' }, input: { mode: 'upload' } },
    { id: 'broken_analysis', route: 'app1.broken_analysis', integration_status: 'service-blocked',
      schema_inspection: { status: 'failed', error: 'Real tool failure' }, input: { sources: [] } },
  ] };
  const original = structuredClone(legacy);
  const catalog = normalizeCatalog(legacy);
  assert.deepEqual(legacy, original);
  assert.deepEqual(catalog.tools.map(entry => entry.id), ['group_plot', 'broken_analysis']);
  assert.equal(catalog.tools[0].verification, 'remote-validated');
  assert.equal(catalog.tools[1].schema_inspection.error, 'Real tool failure');
  assert.equal(catalog.navigation[0].id, 'category_gsea');
  assert.equal(catalog.navigation[0].schema_inspection, undefined);
  assert.equal(catalog.navigation[0].integration_status, undefined);
  assert.equal(catalog.snapshot.queried_at, 'original-query');
  assert.equal(catalog.snapshot.candidate_count, 2);
  assert.equal(catalog.snapshot.unique_id_count, 2);
  assert.equal(catalog.snapshot.menu_entry_count, 3);
  assert.equal(catalog.snapshot.navigation_count, 1);
  assert.equal(catalog.snapshot.success_count, 1);
  assert.equal(catalog.snapshot.blocked_count, 1);
  assert.deepEqual(catalog.snapshot.integration_counts, { integrated: 1, 'service-blocked': 1 });
  assert.deepEqual(catalog.snapshot.input_mode_counts, { upload: 1, unavailable: 1 });
});

test('schema classification covers the CLI input families and demo availability', () => {
  const single = classifySchema({ args_data: [upload('main')] });
  assert.equal(single.mode, 'upload');
  assert.deepEqual(single.sources, ['local-file', 'demo']);
  const multiple = classifySchema({ args_data: [upload('gene_set'), upload('data')] });
  assert.deepEqual(multiple.sources, ['named-local-files', 'demo']);
  assert.deepEqual(multiple.fields, ['gene_set', 'data']);
  assert.equal(classifySchema({ args_data: [{ key: 'main', type: 'XTRecord' }] }).mode, 'record');
  assert.equal(classifySchema({ args_data: [{ key: 'surv', type: 'XTCloud' }] }).mode, 'cloud');
  assert.equal(classifySchema({ args_data: [], args_specific: [{ key: 'genes' }] }).mode, 'none');
  assert.deepEqual(classifySchema({ args_data: [{ ...upload('main'), default_value: null }] }).sources, ['local-file']);
});

test('schema classification retains dynamic search dependencies and identifies unsupported combinations', () => {
  const schema = { args_data: [{ key: 'surv', type: 'XTCloud' }],
    args_specific: [{ key: 'genes', type: 'XTSearch-select', listen: ['surv'] }],
    args_main: [{ key: 'main', form: [{ key: 'width', type: 'XTNumber' }] }] };
  const classified = classifySchema(schema);
  assert.deepEqual(classified.dynamic_specific_fields, [{ key: 'genes', type: 'XTSearch-select', listen: ['surv'] }]);
  assert.deepEqual(classified.main_parameter_types, ['XTNumber']);
  assert.equal(classifySchema({ args_data: [upload('main'), { key: 'record', type: 'XTRecord' }] }).mode, 'unsupported');
  assert.equal(classifySchema({ args_data: [{ key: 'a', type: 'XTCloud' }, { key: 'b', type: 'XTCloud' }] }).mode, 'unsupported');
  const unknown = classifySchema({ args_data: [{ key: 'x', type: 'FutureInput' }] });
  assert.equal(unknown.mode, 'unsupported');
  assert.deepEqual(unknown.sources, []);
});

test('catalog filtering preserves the existing unfiltered response and supports search plus paging', () => {
  const catalog = { schema_version: 3, snapshot: { candidate_count: 2 }, tools: [
    { id: 'km_plot_gene', service_title: '基因生存分析', category: 'Clinical analysis', input: { mode: 'cloud', sources: ['cloud'] },
      integration_status: 'integrated', verification: 'not-validated' },
    { id: 'violin_flat', category: 'Basic visualization', input: { mode: 'upload', sources: ['local-file'] },
      integration_status: 'integrated', verification: 'remote-validated' },
  ] };
  assert.equal(filterCatalog(catalog), catalog);
  assert.equal(filterCatalog(catalog, { query: '生存', input_mode: 'cloud' }).tools[0].id, 'km_plot_gene');
  const result = filterCatalog(catalog, { integration_status: 'integrated', offset: 1, limit: 1 });
  assert.equal(result.total, 2);
  assert.equal(result.tools[0].id, 'violin_flat');
  assert.deepEqual(result.snapshot, catalog.snapshot);
  assert.equal(filterCatalog(catalog, { verification: 'remote-validated' }).total, 1);
  assert.throws(() => filterCatalog(catalog, { offset: -1 }), /offset/);
});

test('inventory inspection retains blocked candidates and previous real verification evidence', async t => {
  const directory = await cacheDirectory(t);
  const calls = [];
  const catalog = await collectToolCatalog({
    menus: [menu('violin_flat'), menu('broken'), menu('unknown')], cacheDirectory: directory,
    previousCatalog: { tools: [{ id: 'violin_flat', title: 'Raincloud plot', verification: 'remote-validated',
      verified_input_sources: ['local-file'], observed_output_formats: ['pdf'] }] },
    inspect: async entry => {
      calls.push(entry.id);
      if (entry.id === 'broken') throw new Error('Bearer private-token https://private.example.invalid/result');
      return { args_data: entry.id === 'unknown' ? [{ key: 'main', type: 'FutureInput' }] : [upload('main')] };
    },
  });
  assert.equal(catalog.snapshot.candidate_count, 3);
  assert.equal(catalog.snapshot.success_count, 2);
  assert.equal(catalog.snapshot.blocked_count, 1);
  assert.equal(catalog.snapshot.unsupported_count, 1);
  assert.equal(calls.filter(id => id === 'broken').length, 2);
  const raincloud = catalog.tools.find(tool => tool.id === 'violin_flat');
  assert.equal(raincloud.verification, 'remote-validated');
  assert.deepEqual(raincloud.observed_output_formats, ['pdf']);
  const broken = catalog.tools.find(tool => tool.id === 'broken');
  assert.equal(broken.integration_status, 'service-blocked');
  assert.doesNotMatch(broken.schema_inspection.error, /private-token|private\.example/);
  assert.equal(catalog.tools.find(tool => tool.id === 'unknown').integration_status, 'unsupported');
});

test('inventory resumes cached metadata and explicit refresh queries the current schema', async t => {
  const directory = await cacheDirectory(t);
  let count = 0;
  const options = { menus: [menu('group_plot')], cacheDirectory: directory,
    inspect: async () => { count++; return { args_data: [upload('main')] }; } };
  await collectToolCatalog(options);
  await collectToolCatalog(options);
  assert.equal(count, 1);
  await collectToolCatalog({ ...options, refresh: true });
  assert.equal(count, 2);
});

test('same tool identity and legacy metadata preserve real verification without mutating the source', () => {
  const previous = { id: 'group_plot', uuid: 'existing-uuid', route: 'app1.group_plot',
    verification: 'remote-validated', verified_input_sources: ['local-file'], observed_output_formats: ['pdf'],
    verification_evidence: [{ run_id: 'previous-run', versions: { skill: '0.2.0', cli: '0.1.42', module: null } }] };
  const preserved = preserveToolMetadata(previous, { id: previous.id, uuid: previous.uuid, route: previous.route });
  assert.deepEqual(preserved, previous);
  preserved.verified_input_sources.push('demo');
  preserved.verification_evidence[0].versions.skill = 'changed-copy';
  assert.deepEqual(previous.verified_input_sources, ['local-file']);
  assert.equal(previous.verification_evidence[0].versions.skill, '0.2.0');
  const legacy = { id: 'group_plot', verification: 'remote-validated', verified_input_sources: ['local-file'] };
  assert.equal(preserveToolMetadata(legacy, { id: 'group_plot', uuid: 'newly-known-uuid', route: 'app1.group_plot' }).verification,
    'remote-validated');
});

test('changed menu identity resets current capabilities and retains the earlier verification identity', () => {
  const previous = { id: 'group_plot', uuid: 'old-uuid', route: 'app1.group_plot', integration_status: 'integrated',
    verification: 'remote-validated', verified_input_sources: ['local-file'], observed_output_formats: ['pdf'],
    verification_evidence: [{ run_id: 'previous-run' }],
    input: { mode: 'upload', sources: ['local-file'], fields: ['main'] },
    schema_summary: { input_types: ['XTUpload'] }, schema_inspection: { status: 'available', sha256: 'previous-schema' } };
  for (const identity of [{ uuid: 'new-uuid', route: previous.route }, { uuid: previous.uuid, route: 'app2.group_plot' }]) {
    const result = preserveToolMetadata(previous, { id: previous.id, ...identity });
    assert.equal(result.integration_status, 'discovered');
    assert.equal(result.verification, 'not-validated');
    assert.deepEqual(result.verified_input_sources, []);
    assert.deepEqual(result.observed_output_formats, []);
    assert.deepEqual(result.verification_evidence, []);
    assert.deepEqual(result.input.sources, []);
    assert.deepEqual(result.input.fields, []);
    assert.equal(result.input.mode, undefined);
    assert.deepEqual(result.schema_summary, {});
    assert.deepEqual(result.schema_inspection, { status: 'pending' });
    assert.equal(result.previous_verification.uuid, previous.uuid);
    assert.equal(result.previous_verification.route, previous.route);
    assert.equal(result.previous_verification.verification, 'remote-validated');
    assert.deepEqual(result.previous_verification.observed_output_formats, ['pdf']);
    assert.deepEqual(result.previous_verification.verification_evidence, [{ run_id: 'previous-run' }]);
    const changedAgain = preserveToolMetadata(result, { id: previous.id, uuid: 'another-uuid', route: 'app3.group_plot' });
    assert.equal(changedAgain.previous_verification.previous.verification, 'remote-validated');
  }
  assert.equal(previous.verification, 'remote-validated');
  assert.deepEqual(previous.input.fields, ['main']);
});

test('changing a module ID archives its earlier validation identity', () => {
  const previous = { id: 'original', uuid: 'same-uuid', route: 'app1.original', verification: 'remote-validated',
    verification_evidence: [{ run_id: 'previous-run' }] };
  const result = preserveToolMetadata(previous, { id: 'replacement', uuid: previous.uuid, route: previous.route });
  assert.equal(result.verification, 'not-validated');
  assert.deepEqual(result.verification_evidence, []);
  assert.equal(result.previous_verification.id, 'original');
});

test('inventory refresh retains evidence for the same identity and archives a replaced identity', async t => {
  const directory = await cacheDirectory(t);
  const previous = { id: 'group_plot', uuid: 'group_plot-uuid', route: 'app1.group_plot',
    verification: 'remote-validated', verification_evidence: [{ run_id: 'accepted-run' }] };
  const options = { menus: [menu('group_plot')], cacheDirectory: directory,
    previousCatalog: { tools: [previous] }, inspect: async () => ({ args_data: [upload('main')] }) };
  const unchanged = await collectToolCatalog(options);
  assert.deepEqual(unchanged.tools[0].verification_evidence, previous.verification_evidence);
  const replaced = await collectToolCatalog({ ...options,
    menus: [menu('group_plot', { uuid: 'replacement-uuid' })], previousCatalog: unchanged });
  assert.equal(replaced.tools[0].verification, 'not-validated');
  assert.deepEqual(replaced.tools[0].verification_evidence, []);
  assert.deepEqual(replaced.tools[0].previous_verification.verification_evidence, previous.verification_evidence);
});

test('inventory marks a replacement menu as integrated with its current schema and pending real validation', async t => {
  const directory = await cacheDirectory(t);
  const catalog = await collectToolCatalog({
    menus: [menu('group_plot', { uuid: 'replacement-uuid', route: 'app2.group_plot' })],
    cacheDirectory: directory,
    previousCatalog: { tools: [{ id: 'group_plot', uuid: 'original-uuid', route: 'app1.group_plot',
      verification: 'remote-validated', verified_input_sources: ['local-file'], observed_output_formats: ['pdf'] }] },
    inspect: async () => ({ args_data: [{ key: 'surv', type: 'XTCloud' }] }),
  });
  const replacement = catalog.tools[0];
  assert.equal(replacement.uuid, 'replacement-uuid');
  assert.equal(replacement.route, 'app2.group_plot');
  assert.equal(replacement.integration_status, 'integrated');
  assert.equal(replacement.verification, 'not-validated');
  assert.deepEqual(replacement.input.sources, ['cloud']);
  assert.deepEqual(replacement.input.fields, ['surv']);
  assert.equal(replacement.previous_verification.uuid, 'original-uuid');
});
