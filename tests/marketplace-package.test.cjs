'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const syncFs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { createRequire } = require('node:module');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { packageSkill, resolveSkillsModule } = require('../scripts/package-skill.cjs');

const execFileAsync = promisify(execFile);
const project = path.resolve(__dirname, '..');
const candidates = [
  ...(process.env.OPEN_SCIENCE_SKILLS_MODULE_ROOT ? [path.resolve(process.env.OPEN_SCIENCE_SKILLS_MODULE_ROOT)] : []),
  ...(process.env.LOCALAPPDATA ? [path.join(process.env.LOCALAPPDATA, 'Programs', 'open-science', 'resources', 'backend', 'node_modules', '@aipoch', 'skills')] : []),
  path.join(project, '.sandbox', 'reviewer-diagnosis', 'backend', 'node_modules', '@aipoch', 'skills'),
];
const skillsModuleRoot = candidates.find(directory => syncFs.existsSync(path.join(directory, 'package.json')));
const nativeOptions = { skip: skillsModuleRoot ? false : 'Install Open-Science to run its native Skill package integration tests.' };
const requireInstalled = skillsModuleRoot ? createRequire(path.join(skillsModuleRoot, 'package.json')) : null;
const sha256 = content => crypto.createHash('sha256').update(content).digest('hex');

async function fixture(t) {
  const parent = path.join(project, '.sandbox', 'marketplace-package-tests');
  await fs.mkdir(parent, { recursive: true });
  const root = await fs.mkdtemp(path.join(parent, 'case-'));
  assert.ok(root.startsWith(`${parent}${path.sep}`));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const skill = path.join(root, 'skills', 'xiantao');
  const resources = {
    'LICENSE': 'MIT License\n\nCopyright (c) 2026 Xiantao Skill contributors\n',
    'scripts/adapter.cjs': "'use strict';\nmodule.exports = {};\n",
    'scripts/catalog.cjs': "'use strict';\nmodule.exports = {};\n",
    'scripts/connector-client.cjs': "'use strict';\nmodule.exports = {};\n",
    'scripts/runtime.cjs': "'use strict';\nmodule.exports = {};\n",
    'references/adapted-tools.json': '{"tools":[]}\n',
    'vendor/xiantao/package.json': '{"name":"@helixlife-ai/xiantao","version":"0.1.42","type":"module","license":"MIT"}\n',
    'vendor/xiantao/dist/lib/auth.js': 'export const fixture = true;\n',
    'vendor/xlsx/package.json': '{"name":"xlsx","version":"0.18.5","type":"commonjs","license":"Apache-2.0"}\n',
    'vendor/xlsx/xlsx.cjs': 'module.exports = {};\n',
    'vendor/xlsx/LICENSE': 'Apache License\nVersion 2.0\n',
  };
  for (const [relative, content] of Object.entries(resources)) {
    await fs.mkdir(path.dirname(path.join(skill, relative)), { recursive: true });
    await fs.writeFile(path.join(skill, relative), content);
  }
  await fs.writeFile(path.join(skill, 'SKILL.md'), '---\nname: xiantao\ndescription: Analyze data with Xiantao.\nlicense: MIT\n---\n\n# Xiantao\n\nUse the bundled adapter.\n');
  await fs.mkdir(path.join(root, '.sandbox'), { recursive: true });
  await fs.writeFile(path.join(root, '.sandbox', 'token.json'), '{"token":"never-package-real-token"}');
  await fs.writeFile(path.join(root, 'README.md'), 'Development repository document.\n');
  const manifest = {
    schema_version: 1,
    dependencies: [{ name: '@helixlife-ai/xiantao', version: '0.1.42', license: 'MIT' }, { name: 'xlsx', version: '0.18.5', license: 'Apache-2.0' }],
    files: Object.entries(resources).map(([relative, content]) => ({ path: relative, bytes: Buffer.byteLength(content), sha256: sha256(content) })),
    warnings: [],
  };
  const manifestPath = path.join(skill, 'references', 'runtime-files.json');
  await fs.writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  let preparations = 0;
  const options = { root, skillsModuleRoot, prepareRuntime: async () => { preparations += 1; } };
  return { root, skill, manifest, manifestPath, options, preparations: () => preparations };
}

function archiveHeaders(archive) {
  let end = archive.length - 22;
  while (end >= 0 && archive.readUInt32LE(end) !== 0x06054b50) end -= 1;
  assert.ok(end >= 0);
  const count = archive.readUInt16LE(end + 10);
  let pointer = archive.readUInt32LE(end + 16);
  const entries = [];
  for (let index = 0; index < count; index += 1) {
    assert.equal(archive.readUInt32LE(pointer), 0x02014b50);
    const nameLength = archive.readUInt16LE(pointer + 28);
    entries.push({
      name: archive.toString('utf8', pointer + 46, pointer + 46 + nameLength),
      method: archive.readUInt16LE(pointer + 10),
      time: archive.readUInt16LE(pointer + 12),
      date: archive.readUInt16LE(pointer + 14),
    });
    pointer += 46 + nameLength + archive.readUInt16LE(pointer + 30) + archive.readUInt16LE(pointer + 32);
  }
  return entries;
}

test('the normal package entry builds a bounded single-Skill archive and validation report', nativeOptions, async t => {
  const setup = await fixture(t);
  const result = await packageSkill(setup.options);
  assert.equal(setup.preparations(), 1);
  assert.equal(path.basename(result.output), 'xiantao.zip');
  assert.equal(path.basename(result.validation), 'xiantao-validation.json');
  const archive = await fs.readFile(result.output);
  const report = JSON.parse(await fs.readFile(result.validation, 'utf8'));
  const entries = requireInstalled('fflate').unzipSync(archive);
  const names = Object.keys(entries);
  assert.ok(names.every(name => name.startsWith('xiantao/') && !name.endsWith('/')));
  assert.ok(names.includes('xiantao/SKILL.md'));
  assert.ok(names.includes('xiantao/LICENSE'));
  assert.ok(names.includes('xiantao/scripts/adapter.cjs'));
  assert.ok(names.includes('xiantao/vendor/xlsx/xlsx.cjs'));
  assert.equal(names.some(name => name.includes('.sandbox') || name.endsWith('/token.json') || name === 'README.md'), false);
  assert.equal(Object.values(entries).some(content => Buffer.from(content).includes('never-package-real-token')), false);
  assert.equal(report.package.sha256, sha256(archive));
  assert.equal(report.package.file_count, names.length);
  assert.equal(report.package.uncompressed_bytes, Object.values(entries).reduce((sum, content) => sum + content.length, 0));
  assert.ok(Object.values(report.validation).every(value => value === true));
  assert.equal(report.runtime.resource_count, setup.manifest.files.length);
  assert.equal(report.submission.status, 'awaiting-source-metadata');
  assert.equal(report.submission.source.repository, null);
  assert.equal(report.submission.source.commit, null);
  assert.deepEqual(report.submission.license_files, [
    'skills/xiantao/SKILL.md', 'skills/xiantao/LICENSE',
    'skills/xiantao/vendor/xiantao/package.json', 'skills/xiantao/vendor/xlsx/LICENSE',
  ]);
});

test('unchanged Skill inputs produce byte-identical sorted archives with fixed ZIP timestamps', nativeOptions, async t => {
  const setup = await fixture(t);
  const first = await packageSkill(setup.options);
  const original = await fs.readFile(first.output);
  const second = await packageSkill(setup.options);
  assert.deepEqual(await fs.readFile(second.output), original);
  const entries = archiveHeaders(original);
  assert.deepEqual(entries.map(entry => entry.name), entries.map(entry => entry.name).sort((left, right) => Buffer.compare(Buffer.from(left), Buffer.from(right))));
  assert.ok(entries.every(entry => entry.time === 0 && entry.date === 33 && [0, 8].includes(entry.method)));
});

test('the official repository previews and installs the archive with its MIT declaration intact', nativeOptions, async t => {
  const setup = await fixture(t);
  const result = await packageSkill(setup.options);
  const { UserSkillRepository } = requireInstalled('@aipoch/skills');
  const repository = new UserSkillRepository(path.join(setup.root, 'clean-open-science-profile'));
  const archive = await fs.readFile(result.output);
  const preview = await repository.previewZip(archive);
  assert.equal(preview.skipped.length, 0);
  assert.equal(preview.previews.length, 1);
  assert.equal(preview.previews[0].name, 'xiantao');
  assert.equal(preview.previews[0].metadata.license, 'MIT');
  const installed = await repository.importFromZip(archive);
  assert.equal(installed.status, 'imported');
  const skills = await repository.list();
  assert.equal(skills.length, 1);
  assert.equal(skills[0].name, 'xiantao');
  assert.equal(skills[0].license, 'MIT');
  const document = await fs.readFile(path.join(skills[0].sourceDir, 'SKILL.md'), 'utf8');
  assert.equal(requireInstalled('@aipoch/skills/document').parseSkillDocument(document).metadata.license, 'MIT');
  const repeated = await repository.importFromZip(archive);
  assert.equal(repeated.status, 'unchanged');
});

test('the packaging CLI uses its runtime preparation entry before producing the Skill', nativeOptions, async t => {
  const setup = await fixture(t);
  await fs.mkdir(path.join(setup.root, 'scripts'), { recursive: true });
  const script = path.join(setup.root, 'scripts', 'package-skill.cjs');
  await fs.copyFile(path.join(project, 'scripts', 'package-skill.cjs'), script);
  await fs.writeFile(path.join(setup.root, 'scripts', 'prepare-marketplace-runtime.cjs'),
    "const fs = require('node:fs/promises'); const path = require('node:path'); exports.prepareMarketplaceRuntime = async ({ root }) => fs.writeFile(path.join(root, 'runtime-preparation-observed.txt'), 'prepared');\n");
  const result = await execFileAsync(process.execPath, [script, '--skills-module', skillsModuleRoot], { windowsHide: true });
  const output = JSON.parse(result.stdout);
  assert.equal(output.output, path.join(setup.root, 'dist', 'xiantao.zip'));
  assert.equal(await fs.readFile(path.join(setup.root, 'runtime-preparation-observed.txt'), 'utf8'), 'prepared');
  assert.equal((await fs.stat(output.output)).size, output.bytes);
});

test('connector CLI builds repeatable standalone and combined Windows packages from the same files', nativeOptions, async t => {
  const { root, skill } = await fixture(t);
  const scripts = path.join(root, 'scripts');
  await fs.mkdir(scripts);
  for (const item of ['package-connector.cjs', 'package-skill.cjs', 'bundle']) {
    await fs.cp(path.join(project, 'scripts', item), path.join(scripts, item), { recursive: true });
  }
  await fs.writeFile(path.join(scripts, 'prepare-marketplace-runtime.cjs'), 'exports.prepareMarketplaceRuntime = async () => {};');
  await fs.mkdir(path.join(skill, 'assets'));
  await fs.writeFile(path.join(skill, 'assets/synthetic.xlsx'), 'example workbook');
  await fs.mkdir(path.join(root, 'connector'));
  const connectorFiles = ['setup.cmd', 'server.cjs', 'broker.cjs', 'setup.mjs', 'windows-runtime.mjs', 'README.md'];
  for (const file of connectorFiles) await fs.writeFile(path.join(root, 'connector', file), `fixture ${file}\n`);
  await fs.writeFile(path.join(root, 'connector/setup.json'), 'private setup state');
  const packages = {};
  for (const dependency of ['@modelcontextprotocol/sdk', 'zod']) {
    const relative = `node_modules/${dependency}`;
    packages[relative] = { version: '1.0.0' };
    await fs.mkdir(path.join(root, relative), { recursive: true });
    await fs.writeFile(path.join(root, relative, 'package.json'), JSON.stringify(packages[relative]));
  }
  await fs.writeFile(path.join(root, 'package-lock.json'), JSON.stringify({ packages }));
  const run = async () => JSON.parse((await execFileAsync(process.execPath, [
    path.join(scripts, 'package-connector.cjs'), '--skills-module', skillsModuleRoot,
  ], { windowsHide: true })).stdout);
  const result = await run();
  const { unzipSync } = requireInstalled('fflate');
  const archive = await fs.readFile(result.archive);
  const combined = await fs.readFile(result.bundle_archive);
  const connector = unzipSync(archive);
  const release = unzipSync(combined);
  const prefix = path.basename(result.bundle_archive, '.zip') + '/';
  assert.match(prefix, /^xiantao-open-science-v\d+\.\d+\.\d+\/$/);
  assert.equal(result.sha256, sha256(archive));
  assert.equal(result.bundle_sha256, sha256(combined));
  assert.equal(result.files, Object.keys(connector).length);
  assert.equal(Object.keys(release).length, result.files + 3);
  for (const name of connectorFiles) {
    const item = name === 'setup.cmd' ? name : 'connector/' + name;
    assert.equal(Buffer.from(connector['xiantao-connector/' + item]).toString().trim(), `fixture ${name}`);
  }
  assert.ok(connector['xiantao-connector/node_modules/@modelcontextprotocol/sdk/package.json']);
  assert.ok(connector['xiantao-connector/skills/xiantao/SKILL.md']);
  assert.ok(Object.keys(connector).every(name => name.startsWith('xiantao-connector/') && !name.includes('setup.json')));
  for (const [name, bytes] of Object.entries(connector)) assert.deepEqual(release[prefix + name], bytes);
  assert.deepEqual(Buffer.from(release[prefix + 'xiantao.zip']), await fs.readFile(result.skill_archive));
  for (const name of ['README.md', 'README.zh-CN.md']) {
    const readme = Buffer.from(release[prefix + name]).toString();
    assert.match(readme, /xiantao-connector\/setup\.cmd/);
    for (const [, target] of readme.matchAll(/\]\(([^)]+)\)/g)) assert.ok(release[prefix + target], target);
  }
  assert.deepEqual(await run(), result);
  assert.deepEqual(await fs.readFile(result.archive), archive);
  assert.deepEqual(await fs.readFile(result.bundle_archive), combined);
});

test('changed runtime resource bytes prevent a package from being emitted', nativeOptions, async t => {
  const setup = await fixture(t);
  await fs.appendFile(path.join(setup.skill, 'scripts', 'adapter.cjs'), '// changed\n');
  await assert.rejects(packageSkill(setup.options), /runtime resource changed/i);
  await assert.rejects(fs.access(path.join(setup.root, 'dist', 'xiantao.zip')));
});

test('every bundled dependency file must appear in the prepared runtime inventory', nativeOptions, async t => {
  const setup = await fixture(t);
  await fs.writeFile(path.join(setup.skill, 'vendor', 'xlsx', 'unlisted.cjs'), 'module.exports = {};\n');
  await assert.rejects(packageSkill(setup.options), /does not cover every required dependency/i);
});

test('the runtime inventory binds the Skill license and each dependency identity', nativeOptions, async t => {
  const setup = await fixture(t);
  await fs.writeFile(setup.manifestPath, JSON.stringify({
    ...setup.manifest, files: setup.manifest.files.filter(file => file.path !== 'LICENSE'),
  }));
  await assert.rejects(packageSkill(setup.options), /does not cover every required dependency/i);
  await fs.writeFile(setup.manifestPath, JSON.stringify({
    ...setup.manifest, dependencies: [setup.manifest.dependencies[0], setup.manifest.dependencies[0]],
  }));
  await assert.rejects(packageSkill(setup.options), /two bundled dependencies exactly once/i);
  await fs.writeFile(setup.manifestPath, JSON.stringify({
    ...setup.manifest, dependencies: setup.manifest.dependencies.map(item => ({ ...item, version: '0.0.0' })),
  }));
  await assert.rejects(packageSkill(setup.options), /bundled dependency identity differs/i);
});

test('application-owned files and legacy machine-root pointers cannot enter a market package', nativeOptions, async t => {
  const setup = await fixture(t);
  for (const name of ['runtime-root.json', '.source.json', '.specialist-package.json']) {
    const file = path.join(setup.skill, name);
    await fs.writeFile(file, '{"root":"developer-machine"}\n');
    await assert.rejects(packageSkill(setup.options), /application-owned|developer-machine/i);
    await fs.unlink(file);
  }
});

test('the official package inspection rejects hidden runtime data and symbolic links', nativeOptions, async t => {
  const setup = await fixture(t);
  const hidden = path.join(setup.skill, '.env');
  await fs.writeFile(hidden, 'XT_TOKEN=never-package-real-token\n');
  await assert.rejects(packageSkill(setup.options), /path.*safely/i);
  await fs.unlink(hidden);
  const external = path.join(setup.root, 'external-resources');
  await fs.mkdir(external);
  await fs.writeFile(path.join(external, 'private.txt'), 'never-package-real-token\n');
  await fs.symlink(external, path.join(setup.skill, 'external'), process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(packageSkill(setup.options), /symbolic link/i);
  await assert.rejects(fs.access(path.join(setup.root, 'dist', 'xiantao.zip')));
});

test('the Marketplace source requires the selected identity and MIT declaration', nativeOptions, async t => {
  const setup = await fixture(t);
  await fs.writeFile(path.join(setup.skill, 'SKILL.md'), '---\nname: xiantao\ndescription: Analyze data.\n---\nInstructions.\n');
  await assert.rejects(packageSkill(setup.options), /license: MIT/i);
  await fs.writeFile(path.join(setup.skill, 'SKILL.md'), '---\nname: other-skill\ndescription: Analyze data.\nlicense: MIT\n---\nInstructions.\n');
  await assert.rejects(packageSkill(setup.options), /valid name/i);
});

test('nested Skill roots and paths deeper than the Marketplace prefix budget are rejected', nativeOptions, async t => {
  const setup = await fixture(t);
  const nested = path.join(setup.skill, 'references', 'SKILL.md');
  await fs.writeFile(nested, '# Nested Skill\n');
  await assert.rejects(packageSkill(setup.options), /exactly one Skill root/i);
  await fs.unlink(nested);
  const directory = path.join(setup.skill, 'references', 'a', 'b', 'c', 'd', 'e', 'f', 'g');
  await fs.mkdir(directory, { recursive: true });
  await fs.writeFile(path.join(directory, 'deep.txt'), 'deep\n');
  await assert.rejects(packageSkill(setup.options), /unsupported Marketplace path|depth/i);
});

test('the package builder exposes the installed standards library through an explicit override', nativeOptions, async () => {
  assert.equal(await resolveSkillsModule(skillsModuleRoot), path.resolve(skillsModuleRoot));
});
