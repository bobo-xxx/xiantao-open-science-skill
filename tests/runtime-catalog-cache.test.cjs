'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { materialize } = require('../skills/xiantao/scripts/runtime.cjs');
const project = path.resolve(__dirname, '..');
const hash = value => crypto.createHash('sha256').update(value).digest('hex');
const toolIds = ['violin_flat', 'gsea_analysis', 'gsea_plot', 'gsea_customize', 'group_plot', 'km_plot_gene', 'gsea_plot2'];
const catalog = verified => JSON.stringify({ schema_version: 3, tools: toolIds.map(id => ({ id,
  integration_status: 'integrated', verification: verified ? 'remote-validated' : 'not-validated' })) });

async function fixture(t) {
  const parent = path.join(project, '.sandbox', 'runtime-catalog-cache-tests');
  await fs.mkdir(parent, { recursive: true });
  const prefix = path.join(parent, 'case-');
  const directory = await fs.mkdtemp(prefix);
  const source = path.join(directory, 'source');
  const root = path.join(directory, 'runtime');
  t.after(async () => {
    if (!path.resolve(directory).startsWith(path.resolve(prefix))) throw Error('The cleanup path leaves the temporary test workspace.');
    await fs.rm(directory, { recursive: true, force: true });
  });
  const resources = new Map([
    ['scripts/adapter.cjs', await fs.readFile(path.join(project, 'skills', 'xiantao', 'scripts', 'adapter.cjs'))],
    ['scripts/catalog.cjs', await fs.readFile(path.join(project, 'skills', 'xiantao', 'scripts', 'catalog.cjs'))],
    ['scripts/runtime.cjs', await fs.readFile(path.join(project, 'skills', 'xiantao', 'scripts', 'runtime.cjs'))],
    ['references/adapted-tools.json', Buffer.from(catalog(false))],
  ]);
  async function build() {
    for (const [relative, content] of resources) {
      const file = path.join(source, relative);
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(file, content);
    }
    const manifest = { schema_version: 1, files: [...resources].map(([relative, content]) => ({ path: relative,
      bytes: content.length, sha256: hash(content) })) };
    await fs.writeFile(path.join(source, 'references', 'runtime-files.json'), JSON.stringify(manifest));
  }
  async function writeRuntime(relative, content) {
    const file = path.join(root, relative);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, content);
    return file;
  }
  async function updateCatalog() {
    resources.set('references/adapted-tools.json', Buffer.from(catalog(true)));
    await build();
  }
  await build();
  const host = { async read(name, relative) { assert.equal(name, 'xiantao'); return { content: await fs.readFile(path.join(source, relative), 'utf8') }; } };
  return { directory, source, root, resources, host, build, writeRuntime, updateCatalog,
    cache: path.join(root, '.sandbox', 'tool-cache', 'catalog.json') };
}

test('first preparation and unchanged catalogs retain an existing derived catalog cache', async t => {
  const setup = await fixture(t);
  const cached = '{"tools":[{"id":"cached-view"}]}';
  await setup.writeRuntime('.sandbox/tool-cache/catalog.json', cached);
  await materialize(setup.host, setup.root);
  assert.equal(await fs.readFile(setup.cache, 'utf8'), cached);
  await materialize(setup.host, setup.root);
  assert.equal(await fs.readFile(setup.cache, 'utf8'), cached);
  const adapter = setup.resources.get('scripts/adapter.cjs');
  setup.resources.set('scripts/adapter.cjs', Buffer.concat([adapter, Buffer.from('\n// unrelated update\n')]));
  await setup.build();
  await materialize(setup.host, setup.root);
  assert.equal(await fs.readFile(setup.cache, 'utf8'), cached);
});

test('a catalog upgrade removes only the derived catalog cache and exposes seven validated tools', async t => {
  const setup = await fixture(t);
  await materialize(setup.host, setup.root);
  await setup.writeRuntime('.sandbox/tool-cache/catalog.json', '{"tools":[]}');
  const retained = [
    ['.sandbox/tool-cache/km_plot_gene.json', 'saved-parameter-schema'],
    ['.sandbox/runs/existing-run/state.json', 'saved-running-task'],
    ['.sandbox/xiantao-home/.config/helixlife/config.json', 'saved-account-store'],
  ];
  for (const [relative, content] of retained) await setup.writeRuntime(relative, content);
  await setup.updateCatalog();
  const updated = await materialize(setup.host, setup.root);
  await assert.rejects(fs.stat(setup.cache), /ENOENT/);
  for (const [relative, content] of retained) assert.equal(await fs.readFile(path.join(setup.root, relative), 'utf8'), content);
  const actualAdapter = require(updated.adapter_path);
  const currentCatalog = await actualAdapter.runAction('catalog', { root: setup.root });
  assert.equal(currentCatalog.tools.filter(tool => tool.verification === 'remote-validated').length, 7);
});

test('a missing derived cache remains a no-op during a catalog upgrade', async t => {
  const setup = await fixture(t);
  await materialize(setup.host, setup.root);
  await setup.updateCatalog();
  await materialize(setup.host, setup.root);
  await assert.rejects(fs.stat(path.join(setup.root, '.sandbox')), /ENOENT/);
});

test('catalog cache parent links are rejected before changing installed resources', async t => {
  for (const relative of ['.sandbox', '.sandbox/tool-cache']) {
    const setup = await fixture(t);
    await materialize(setup.host, setup.root);
    const before = await fs.readFile(path.join(setup.root, 'references', 'adapted-tools.json'));
    const outside = path.join(setup.directory, 'outside');
    await fs.mkdir(outside);
    const link = path.join(setup.root, relative);
    await fs.mkdir(path.dirname(link), { recursive: true });
    await fs.symlink(outside, link, process.platform === 'win32' ? 'junction' : 'dir');
    await setup.updateCatalog();
    await assert.rejects(materialize(setup.host, setup.root), /symbolic link|non-directory/);
    assert.deepEqual(await fs.readFile(path.join(setup.root, 'references', 'adapted-tools.json')), before);
    assert.deepEqual(await fs.readdir(outside), []);
  }
});

test('hard-linked catalog cache files are rejected before replacing resources', async t => {
  const setup = await fixture(t);
  await materialize(setup.host, setup.root);
  const before = await fs.readFile(path.join(setup.root, 'references', 'adapted-tools.json'));
  const outside = path.join(setup.directory, 'outside-catalog.json');
  await fs.writeFile(outside, 'external-catalog-data');
  await fs.mkdir(path.dirname(setup.cache), { recursive: true });
  await fs.link(outside, setup.cache);
  await setup.updateCatalog();
  await assert.rejects(materialize(setup.host, setup.root), /regular, unlinked/);
  assert.deepEqual(await fs.readFile(path.join(setup.root, 'references', 'adapted-tools.json')), before);
  assert.equal(await fs.readFile(outside, 'utf8'), 'external-catalog-data');
});

test('retrying a partially written catalog upgrade still invalidates its stale derived cache', async t => {
  const setup = await fixture(t);
  await materialize(setup.host, setup.root);
  await setup.writeRuntime('.sandbox/tool-cache/catalog.json', '{"tools":[]}');
  await setup.updateCatalog();
  await fs.copyFile(path.join(setup.source, 'references', 'adapted-tools.json'), path.join(setup.root, 'references', 'adapted-tools.json'));
  const updated = await materialize(setup.host, setup.root);
  assert.deepEqual(updated.changed_files, []);
  await assert.rejects(fs.stat(setup.cache), /ENOENT/);
  const receipt = JSON.parse(await fs.readFile(path.join(setup.root, '.runtime-files.json')));
  assert.equal(receipt.files.find(file => file.path === 'references/adapted-tools.json').sha256, hash(Buffer.from(catalog(true))));
});
