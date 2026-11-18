'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { pathToFileURL } = require('node:url');
const { prepareMarketplaceRuntime } = require('../scripts/prepare-marketplace-runtime.cjs');
const { materialize } = require('../skills/xiantao/scripts/runtime.cjs');

const project = path.resolve(__dirname, '..');
const hash = content => crypto.createHash('sha256').update(content).digest('hex');

async function fixture(t) {
  const parent = path.join(project, '.sandbox', 'marketplace-runtime-tests');
  await fs.mkdir(parent, { recursive: true });
  const directory = await fs.mkdtemp(path.join(parent, 'case-'));
  assert.ok(path.resolve(directory).startsWith(`${path.resolve(parent)}${path.sep}`));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const skillDirectory = path.join(directory, 'skill');
  await fs.mkdir(path.join(skillDirectory, 'scripts'), { recursive: true });
  await fs.mkdir(path.join(skillDirectory, 'references'), { recursive: true });
  await fs.copyFile(path.join(project, 'skills', 'xiantao', 'LICENSE'), path.join(skillDirectory, 'LICENSE'));
  await fs.writeFile(path.join(skillDirectory, 'scripts', 'adapter.cjs'), "module.exports = { marker: 'fixture-adapter' };\n");
  await fs.copyFile(path.join(project, 'skills', 'xiantao', 'scripts', 'runtime.cjs'), path.join(skillDirectory, 'scripts', 'runtime.cjs'));
  await fs.copyFile(path.join(project, 'skills', 'xiantao', 'scripts', 'catalog.cjs'), path.join(skillDirectory, 'scripts', 'catalog.cjs'));
  await fs.copyFile(path.join(project, 'skills', 'xiantao', 'scripts', 'connector-client.cjs'), path.join(skillDirectory, 'scripts', 'connector-client.cjs'));
  await fs.writeFile(path.join(skillDirectory, 'references', 'adapted-tools.json'), JSON.stringify({ schema_version: 2, tools: [{ id: 'violin_flat' }] }));
  const build = () => prepareMarketplaceRuntime({ root: project, skillDirectory });
  await build();
  const reads = [];
  const hostSkills = { async read(name, relative) {
    assert.equal(name, 'xiantao');
    reads.push(relative);
    return { name, path: relative, content: await fs.readFile(path.join(skillDirectory, relative), 'utf8') };
  } };
  return { directory, skillDirectory, runtimeDirectory: path.join(directory, 'notebook', 'xiantao-runtime'), hostSkills, reads, build };
}

test('the marketplace builder copies pinned runtime bytes and records text resources', async t => {
  const setup = await fixture(t);
  const result = await setup.build();
  assert.equal(result.cli_library_files, 19);
  const manifest = JSON.parse(await fs.readFile(path.join(setup.skillDirectory, 'references', 'runtime-files.json')));
  assert.equal(manifest.schema_version, 1);
  assert.equal(manifest.dependencies.find(item => item.name === '@helixlife-ai/xiantao').version, '0.1.42');
  assert.equal(manifest.dependencies.find(item => item.name === 'xlsx').version, '0.18.5');
  for (const item of manifest.files) {
    const content = await fs.readFile(path.join(setup.skillDirectory, item.path));
    assert.equal(item.bytes, content.length);
    assert.equal(item.sha256, hash(content));
    assert.equal(item.path.includes('runtime-root.json'), false);
    assert.equal(item.path.includes('node_modules'), false);
    assert.equal(item.path.includes('.sandbox'), false);
    if (item.path.startsWith('vendor/xiantao/dist/lib/')) {
      const original = await fs.readFile(path.join(project, 'node_modules', '@helixlife-ai', 'xiantao', 'dist', 'lib', path.basename(item.path)));
      assert.deepEqual(content, original);
    }
  }
  const xlsx = await fs.readFile(path.join(setup.skillDirectory, 'vendor', 'xlsx', 'xlsx.cjs'));
  assert.deepEqual(xlsx, await fs.readFile(path.join(project, 'node_modules', 'xlsx', 'dist', 'xlsx.full.min.js')));
  assert.match(await fs.readFile(path.join(setup.skillDirectory, 'vendor', 'xlsx', 'LICENSE'), 'utf8'), /Apache License/);
});

test('a marketplace runtime loads its copied adapter and libraries after the Skill source moves', async t => {
  const setup = await fixture(t);
  const result = await materialize(setup.hostSkills, setup.runtimeDirectory);
  assert.equal(result.root, setup.runtimeDirectory);
  assert.equal(result.adapter_path, path.join(setup.runtimeDirectory, 'scripts', 'adapter.cjs'));
  assert.equal(result.manifest_sha256.length, 64);
  assert.equal(result.changed_files.length, result.file_count);
  await fs.rename(setup.skillDirectory, `${setup.skillDirectory}-moved`);
  assert.equal(require(result.adapter_path).marker, 'fixture-adapter');
  const library = await import(pathToFileURL(path.join(result.root, 'vendor', 'xiantao', 'dist', 'lib', 'xiantao-plot.js')).href);
  assert.equal(typeof library.submitXiantaoPlot, 'function');
  const xlsx = require(path.join(result.root, 'vendor', 'xlsx', 'xlsx.cjs'));
  const input = await fs.readFile(path.join(project, 'skills', 'xiantao', 'assets', 'synthetic.xlsx'));
  assert.equal(xlsx.version, '0.18.5');
  assert.equal(xlsx.read(input, { type: 'buffer', dense: true }).SheetNames.length, 1);
  assert.ok(setup.reads.every(relative => !path.isAbsolute(relative)));
});

test('the actual adapter uses only materialized resources for doctor, catalog, XLSX planning and its native worker', async t => {
  const setup = await fixture(t);
  for (const relative of ['scripts/adapter.cjs', 'references/adapted-tools.json']) {
    await fs.copyFile(path.join(project, 'skills', 'xiantao', relative), path.join(setup.skillDirectory, relative));
  }
  await setup.build();
  const input = path.join(setup.directory, 'synthetic.xlsx');
  await fs.copyFile(path.join(project, 'skills', 'xiantao', 'assets', 'synthetic.xlsx'), input);
  const installed = await materialize(setup.hostSkills, setup.runtimeDirectory);
  await fs.rename(setup.skillDirectory, `${setup.skillDirectory}-moved`);
  const adapter = require(installed.adapter_path);
  const doctor = await adapter.runAction('doctor');
  assert.equal(doctor.root, setup.runtimeDirectory);
  assert.equal(doctor.xiantao, '0.1.42');
  assert.equal(doctor.version_supported, true);
  const catalog = await adapter.runAction('catalog');
  assert.ok(catalog.tools.length >= 4);
  for (const id of ['violin_flat', 'gsea_analysis', 'gsea_plot', 'gsea_customize']) assert.ok(catalog.tools.some(tool => tool.id === id));
  const planned = await adapter.runAction('plan', { file: input });
  assert.equal(planned.state, 'planned');
  assert.equal(planned.input.sha256, hash(await fs.readFile(input)));
  const status = await adapter.runAction('status');
  assert.deepEqual(status, { authorized: false, reason: 'missing_token' });
  await assert.rejects(fs.stat(path.join(setup.runtimeDirectory, 'node_modules')), /ENOENT/);
  await assert.rejects(fs.stat(path.join(setup.runtimeDirectory, 'runtime-root.json')), /ENOENT/);
});

test('repeated preparation preserves state and reuses unchanged resources', async t => {
  const setup = await fixture(t);
  await materialize(setup.hostSkills, setup.runtimeDirectory);
  const state = path.join(setup.runtimeDirectory, '.sandbox', 'runs', 'existing-run', 'state.json');
  await fs.mkdir(path.dirname(state), { recursive: true });
  const original = JSON.stringify({ state: 'running', run_id: 'existing-run' });
  await fs.writeFile(state, original);
  const result = await materialize(setup.hostSkills, setup.runtimeDirectory);
  assert.deepEqual(result.changed_files, []);
  assert.equal(await fs.readFile(state, 'utf8'), original);
});

test('a valid package update replaces resources while preserving existing run state', async t => {
  const setup = await fixture(t);
  const previous = await materialize(setup.hostSkills, setup.runtimeDirectory);
  assert.equal(require(previous.adapter_path).marker, 'fixture-adapter');
  const state = path.join(setup.runtimeDirectory, '.sandbox', 'state.json');
  await fs.mkdir(path.dirname(state), { recursive: true });
  await fs.writeFile(state, 'existing-state');
  const source = path.join(setup.skillDirectory, 'scripts', 'adapter.cjs');
  const updated = "module.exports = { marker: 'updated-adapter' };\n";
  await fs.writeFile(source, updated);
  await setup.build();
  const result = await materialize(setup.hostSkills, setup.runtimeDirectory);
  assert.deepEqual(result.changed_files, ['scripts/adapter.cjs']);
  assert.equal(await fs.readFile(result.adapter_path, 'utf8'), updated);
  assert.equal(require(result.adapter_path).marker, 'updated-adapter');
  assert.equal(await fs.readFile(state, 'utf8'), 'existing-state');
});

test('a resource hash mismatch leaves an existing runtime unchanged', async t => {
  const setup = await fixture(t);
  const installed = await materialize(setup.hostSkills, setup.runtimeDirectory);
  const original = await fs.readFile(installed.adapter_path, 'utf8');
  await fs.appendFile(path.join(setup.skillDirectory, 'scripts', 'adapter.cjs'), '// invalid manifest bytes\n');
  await assert.rejects(materialize(setup.hostSkills, setup.runtimeDirectory), /does not match its manifest/);
  assert.equal(await fs.readFile(installed.adapter_path, 'utf8'), original);
  assert.equal((await fs.readdir(setup.runtimeDirectory)).some(name => name.startsWith('.runtime-staging-')), false);
});

test('local resource edits are preserved and reported before a package update', async t => {
  const setup = await fixture(t);
  const installed = await materialize(setup.hostSkills, setup.runtimeDirectory);
  const local = '// a user modification\n';
  await fs.writeFile(installed.adapter_path, local);
  await assert.rejects(materialize(setup.hostSkills, setup.runtimeDirectory), /modified locally/);
  assert.equal(await fs.readFile(installed.adapter_path, 'utf8'), local);
  assert.equal((await fs.readdir(setup.runtimeDirectory)).includes('.runtime-prepare.lock'), false);
});

test('manifest resources remain inside the dedicated runtime resource directories', async t => {
  const setup = await fixture(t);
  const manifestPath = path.join(setup.skillDirectory, 'references', 'runtime-files.json');
  const original = JSON.parse(await fs.readFile(manifestPath));
  for (const invalid of ['../outside.cjs', '/absolute.cjs', 'scripts/../outside.cjs', 'scripts\\outside.cjs', '.sandbox/state.json', 'vendor/.hidden/file.js']) {
    await fs.writeFile(manifestPath, JSON.stringify({ ...original,
      files: [...original.files, { path: invalid, bytes: 0, sha256: hash('') }] }));
    await assert.rejects(materialize(setup.hostSkills, setup.runtimeDirectory), /unsafe resource path/);
  }
  await assert.rejects(fs.stat(setup.runtimeDirectory), /ENOENT/);
});

test('runtime preparation rejects a resource directory link before writing through it', async t => {
  const setup = await fixture(t);
  const outside = path.join(setup.directory, 'outside');
  await fs.mkdir(outside, { recursive: true });
  await fs.mkdir(setup.runtimeDirectory, { recursive: true });
  await fs.symlink(outside, path.join(setup.runtimeDirectory, 'scripts'), process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(materialize(setup.hostSkills, setup.runtimeDirectory), /symbolic link|non-directory/);
  assert.deepEqual(await fs.readdir(outside), []);
});

test('concurrent preparation returns a complete coherent runtime to each caller', async t => {
  const setup = await fixture(t);
  const results = await Promise.all([
    materialize(setup.hostSkills, setup.runtimeDirectory),
    materialize(setup.hostSkills, setup.runtimeDirectory),
  ]);
  assert.equal(results[0].manifest_sha256, results[1].manifest_sha256);
  assert.equal(results.filter(result => result.changed_files.length === 0).length, 1);
  const receipt = JSON.parse(await fs.readFile(path.join(setup.runtimeDirectory, '.runtime-files.json')));
  for (const file of receipt.files) assert.equal(hash(await fs.readFile(path.join(setup.runtimeDirectory, file.path))), file.sha256);
  assert.equal((await fs.readdir(setup.runtimeDirectory)).includes('.runtime-prepare.lock'), false);
});
