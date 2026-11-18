'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { importVerification, mergeVerification } = require('../scripts/update-tool-verification.cjs');
const { createAdapter } = require('../skills/xiantao/scripts/adapter.cjs');

const project = path.resolve(__dirname, '..');
const hash = content => crypto.createHash('sha256').update(content).digest('hex');
const runId = '12345678-1234-1234-1234-123456789abc';

async function fixture(t, kind = 'upload', fileCount = 1) {
  const parent = path.join(project, '.sandbox', 'verification-importer-tests');
  await fs.mkdir(parent, { recursive: true });
  const root = await fs.mkdtemp(path.join(parent, 'case-'));
  t.after(async () => {
    if (!root.startsWith(`${parent}${path.sep}`)) throw new Error('The test cleanup path leaves its workspace.');
    await fs.rm(root, { recursive: true, force: true });
  });
  const notebooksRoot = path.join(root, 'notebooks');
  const directory = path.join(notebooksRoot, 'project-id', 'session-id', 'data', 'xiantao-runtime', '.sandbox', 'runs', runId);
  await fs.mkdir(path.join(directory, 'artifacts'), { recursive: true });
  const content = Buffer.from('verified-output');
  const artifact = { name: 'result.pdf', device: 'pdf', bytes: content.length, sha256: hash(content),
    path: 'C:/Users/private-name/work/result.pdf', signed_url: 'https://private.invalid?signature=private-signature' };
  await fs.writeFile(path.join(directory, 'artifacts', artifact.name), content);
  const identity = { module_id: 'example', uuid: '12345678-1234-1234-1234-123456789def', route: 'app1.example' };
  const input = { kind, files: Object.fromEntries(Array.from({ length: fileCount }, (_, i) => [`file${i}`, { path: 'C:/Users/private-name/input.xlsx' }])) };
  const state = { run_id: runId, tool: 'example', state: 'complete', skill_version: '0.3.0', cli_version: '0.1.42', module_version: null,
    input, tool_identity: identity, prepared: { moduleId: 'example', uuid: identity.uuid, route: identity.route },
    artifacts: [artifact], events: [{ type: 'completed', time: '2026-11-18T00:00:00.000Z' }],
    credentials: { token: 'private-token' }, raw_data: ['patient-identifier', 'private-expression-value'] };
  const record = { ...state, remote_task_ids: ['real-remote-task'], artifacts: [{ ...artifact }] };
  await fs.writeFile(path.join(directory, 'state.json'), JSON.stringify(state));
  await fs.writeFile(path.join(directory, 'record.json'), JSON.stringify(record));
  const catalog = { schema_version: 3, tools: [{ id: 'example', uuid: identity.uuid, route: identity.route,
    integration_status: 'integrated', verification: 'not-validated', input: { mode: kind, sources: [] } }] };
  const catalogFile = path.join(root, 'catalog.json');
  const sourcesFile = path.join(root, 'sources.json');
  await fs.writeFile(catalogFile, JSON.stringify(catalog));
  await fs.writeFile(path.join(root, 'acceptance.json'), JSON.stringify({ complete: true, scenarios: [{ runs: [{ runId }] }] }));
  await fs.writeFile(sourcesFile, JSON.stringify({ schema_version: 1,
    sources: [{ id: 'accepted-example', file: 'acceptance.json', run_ids: [runId] }] }));
  return { root, directory, state, record, catalog, catalogFile, sourcesFile, content,
    options: { root, notebooksRoot, catalogFile, sourcesFile } };
}

test('verification import checks files, preserves actual versions and emits only sanitized evidence', async t => {
  const setup = await fixture(t);
  const result = await importVerification(setup.options);
  const entry = result.catalog.tools[0];
  assert.equal(entry.verification, 'remote-validated');
  assert.deepEqual(entry.verified_input_sources, ['local-file']);
  assert.deepEqual(entry.observed_output_formats, ['pdf']);
  assert.equal(result.summary.adopted_artifacts_checked, 1);
  const evidence = entry.verification_evidence[0];
  assert.deepEqual(evidence.versions, { skill: '0.3.0', cli: '0.1.42', module: null });
  assert.equal(evidence.record_sha256, hash(await fs.readFile(path.join(setup.directory, 'record.json'))));
  assert.deepEqual(evidence.artifacts, [{ format: 'pdf', bytes: setup.content.length, sha256: hash(setup.content) }]);
  assert.doesNotMatch(JSON.stringify(evidence), /private|patient|https?:|[A-Za-z]:[\\/]|signed_url|credentials|raw_data/);
  assert.deepEqual(JSON.parse(await fs.readFile(setup.catalogFile)), setup.catalog);
});

test('verification import classifies actual single, named, demo, cloud and record inputs', async t => {
  for (const [kind, count, expected] of [['upload', 2, 'named-local-files'], ['demo', 0, 'demo'], ['cloud', 0, 'cloud'], ['record', 0, 'saved-record']]) {
    await t.test(expected, async subtest => {
      const setup = await fixture(subtest, kind, count);
      const result = await importVerification(setup.options);
      assert.deepEqual(result.catalog.tools[0].verified_input_sources, [expected]);
    });
  }
});

test('verification merging is idempotent and retains earlier observed sources and formats', async t => {
  const setup = await fixture(t);
  const result = await importVerification(setup.options);
  const evidence = result.catalog.tools[0].verification_evidence;
  const previous = structuredClone(setup.catalog);
  previous.tools[0].verified_input_sources = ['demo'];
  previous.tools[0].observed_output_formats = ['xlsx'];
  const once = mergeVerification(previous, evidence);
  assert.deepEqual(mergeVerification(once, evidence), once);
  assert.deepEqual(once.tools[0].verified_input_sources, ['demo', 'local-file']);
  assert.deepEqual(once.tools[0].observed_output_formats, ['xlsx', 'pdf']);
  assert.equal(once.tools[0].verification_evidence.length, 1);
  assert.equal(previous.tools[0].verification, 'not-validated');
});

test('catalog identity mismatches cannot promote or rewrite a tool', async t => {
  const setup = await fixture(t);
  for (const [key, value] of [['id', 'different'], ['uuid', 'replacement-uuid'], ['route', 'app2.example']]) {
    const catalog = structuredClone(setup.catalog);
    catalog.tools[0][key] = value;
    const before = JSON.stringify(catalog);
    await fs.writeFile(setup.catalogFile, before);
    await assert.rejects(importVerification({ ...setup.options, write: true }), /catalog tool identity/);
    assert.equal(await fs.readFile(setup.catalogFile, 'utf8'), before);
  }
});

test('unfinished, unaccepted and corrupted output runs cannot write verification', async t => {
  const setup = await fixture(t);
  const originalCatalog = await fs.readFile(setup.catalogFile, 'utf8');
  await fs.writeFile(path.join(setup.directory, 'state.json'), JSON.stringify({ ...setup.state, state: 'result_ready' }));
  await assert.rejects(importVerification({ ...setup.options, write: true }), /not a completed/);
  await fs.writeFile(path.join(setup.directory, 'state.json'), JSON.stringify(setup.state));
  await fs.writeFile(path.join(setup.directory, 'artifacts', 'result.pdf'), 'corrupt-output');
  await assert.rejects(importVerification({ ...setup.options, write: true }), /checksum/);
  await fs.writeFile(path.join(setup.directory, 'artifacts', 'result.pdf'), setup.content);
  await fs.writeFile(path.join(setup.directory, 'state.json'), JSON.stringify({ ...setup.state, skill_version: 'https://private.invalid/token' }));
  await assert.rejects(importVerification({ ...setup.options, write: true }), /invalid tested version/);
  await fs.writeFile(path.join(setup.directory, 'state.json'), JSON.stringify(setup.state));
  await fs.writeFile(path.join(setup.root, 'acceptance.json'), JSON.stringify({ complete: true, scenarios: [] }));
  await assert.rejects(importVerification({ ...setup.options, write: true }), /absent from its accepted source/);
  assert.equal(await fs.readFile(setup.catalogFile, 'utf8'), originalCatalog);
});

test('runtime menu refresh and inspection preserve matching evidence and invalidate a replacement', async t => {
  const setup = await fixture(t);
  const imported = await importVerification(setup.options);
  const references = path.join(setup.root, 'references');
  await fs.mkdir(references);
  await fs.writeFile(path.join(references, 'adapted-tools.json'), JSON.stringify(imported.catalog));
  const identity = { uuid: setup.catalog.tools[0].uuid, route: setup.catalog.tools[0].route };
  const adapter = createAdapter({ root: setup.root, remote: async action => {
    if (action === 'menus') return [{ id: 'example', title: 'Example', ...identity }];
    if (action === 'inspect') return { module_id: 'example', ...identity, args_data: [{ type: 'XTUpload', key: 'main' }] };
    throw new Error(`Unexpected remote action ${action}`);
  } });
  const refreshed = await adapter.runAction('catalog', { refresh: true });
  assert.deepEqual(refreshed.tools[0].verification_evidence, imported.catalog.tools[0].verification_evidence);
  await adapter.runAction('inspect', { tool: 'example' });
  const inspected = await adapter.runAction('catalog');
  assert.deepEqual(inspected.tools[0].verification_evidence, imported.catalog.tools[0].verification_evidence);
  identity.uuid = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
  const replaced = await adapter.runAction('catalog', { refresh: true });
  assert.equal(replaced.tools[0].verification, 'not-validated');
  assert.deepEqual(replaced.tools[0].verification_evidence, []);
  assert.deepEqual(replaced.tools[0].previous_verification.verification_evidence, imported.catalog.tools[0].verification_evidence);
});

test('successful import writes a reproducible catalog and repeated imports produce the same bytes', async t => {
  const setup = await fixture(t);
  await importVerification({ ...setup.options, write: true });
  const once = await fs.readFile(setup.catalogFile, 'utf8');
  await importVerification({ ...setup.options, write: true });
  assert.equal(await fs.readFile(setup.catalogFile, 'utf8'), once);
});

test('tracked verification sources and catalog evidence agree without local runtime dependencies', async () => {
  const manifest = JSON.parse(await fs.readFile(path.join(project, 'scripts', 'verification-sources.json')));
  const catalog = JSON.parse(await fs.readFile(path.join(project, 'skills', 'xiantao', 'references', 'adapted-tools.json')));
  const accepted = manifest.sources.flatMap(source => source.run_ids);
  const evidence = catalog.tools.flatMap(tool => tool.verification_evidence || []);
  assert.equal(new Set(accepted).size, accepted.length);
  assert.deepEqual(evidence.map(item => item.run_id).sort(), [...accepted].sort());
  for (const entry of catalog.tools.filter(tool => tool.verification_evidence?.length)) {
    assert.equal(entry.verification, 'remote-validated');
    for (const item of entry.verification_evidence) {
      assert.deepEqual(item.tool_identity, { module_id: entry.id, uuid: entry.uuid, route: entry.route });
      assert.match(item.record_sha256, /^[a-f0-9]{64}$/);
      assert.doesNotMatch(JSON.stringify(item), /https?:|[A-Za-z]:[\\/]|file_oss|signature|Bearer|credential/i);
    }
  }
  for (const source of manifest.sources) assert.equal(path.isAbsolute(source.file), false);
});
