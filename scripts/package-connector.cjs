'use strict';

const { createHash } = require('node:crypto');
const fs = require('node:fs/promises');
const { createRequire } = require('node:module');
const path = require('node:path');
const { packageSkill, resolveSkillsModule } = require('./package-skill.cjs');

const bundle = 'xiantao-connector';
const sha256 = content => createHash('sha256').update(content).digest('hex');
const comparePaths = (left, right) => Buffer.compare(Buffer.from(left), Buffer.from(right));

function dependencyDirectory(packages, parent, dependency) {
  let directory = parent;
  for (;;) {
    const candidate = [directory, 'node_modules', dependency].filter(Boolean).join('/');
    if (packages[candidate]) return candidate;
    if (!directory) return undefined;
    const nestedAt = directory.lastIndexOf('/node_modules/');
    directory = nestedAt === -1 ? '' : directory.slice(0, nestedAt);
  }
}

async function addDependencyFiles(root, files) {
  const { packages } = JSON.parse(await fs.readFile(path.join(root, 'package-lock.json'), 'utf8'));
  const visited = new Set();
  async function addDependency(parent, dependency, optional = false) {
    const directory = dependencyDirectory(packages, parent, dependency);
    if (!directory) {
      if (optional) return;
      throw new Error(`Missing pinned connector dependency: ${dependency}`);
    }
    if (visited.has(directory)) return;
    visited.add(directory);
    const locked = packages[directory];
    const local = path.join(root, directory);
    let manifest;
    try { manifest = JSON.parse(await fs.readFile(path.join(local, 'package.json'), 'utf8')); }
    catch (error) {
      if (optional && error.code === 'ENOENT') return;
      throw new Error(`Run npm ci before packaging the connector (${dependency}).`);
    }
    if (manifest.version !== locked.version) throw new Error(`Connector dependency differs from the lockfile: ${dependency}`);

    async function addFiles(prefix) {
      for (const entry of await fs.readdir(path.join(local, prefix), { withFileTypes: true })) {
        if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
        const relative = [prefix, entry.name].filter(Boolean).join('/');
        if (entry.isDirectory()) await addFiles(relative);
        else if (entry.isFile()) files.set(`${directory}/${relative}`, await fs.readFile(path.join(local, relative)));
        else throw new Error(`Unexpected connector dependency file type: ${dependency}`);
      }
    }
    await addFiles('');
    for (const name of Object.keys(locked.dependencies || {})) await addDependency(directory, name);
    for (const name of Object.keys(locked.optionalDependencies || {})) await addDependency(directory, name, true);
    for (const name of Object.keys(locked.peerDependencies || {})) await addDependency(directory, name, Boolean(locked.peerDependenciesMeta?.[name]?.optional));
  }
  await addDependency('', '@modelcontextprotocol/sdk');
  await addDependency('', 'zod');
}

async function packageConnector({ root = path.resolve(__dirname, '..'), skillsModuleRoot } = {}) {
  const directory = await resolveSkillsModule(skillsModuleRoot);
  const { zipSync, unzipSync } = createRequire(path.join(directory, 'package.json'))('fflate');
  const skill = await packageSkill({ root, skillsModuleRoot: directory });
  const packagedSkill = unzipSync(await fs.readFile(skill.output));
  const files = new Map();
  for (const item of ['connector/server.cjs', 'connector/broker.cjs', 'connector/setup.mjs', 'connector/README.md']) {
    files.set(item, await fs.readFile(path.join(root, item)));
  }
  for (const [item, content] of Object.entries(packagedSkill)) files.set(`skills/${item}`, Buffer.from(content));
  await addDependencyFiles(root, files);
  const ordered = [...files.keys()].sort(comparePaths);
  const archive = Buffer.from(zipSync(Object.fromEntries(ordered.map(relative =>
    [`${bundle}/${relative}`, [files.get(relative), { mtime: new Date(1980, 0, 1) }]])), { level: 6 }));
  const destination = path.join(root, 'dist', `${bundle}.zip`);
  await fs.writeFile(`${destination}.tmp`, archive);
  await fs.rename(`${destination}.tmp`, destination);
  return { archive: destination, sha256: sha256(archive), bytes: archive.length, files: ordered.length,
    skill_archive: skill.output, skill_sha256: skill.sha256 };
}

module.exports = { packageConnector };

if (require.main === module) {
  const args = process.argv.slice(2);
  if (args.length && (args.length !== 2 || args[0] !== '--skills-module' || !args[1])) {
    console.error('Usage: node scripts/package-connector.cjs [--skills-module <installed-@aipoch/skills-directory>]');
    process.exitCode = 1;
  } else {
    packageConnector({ skillsModuleRoot: args[1] }).then(result => console.log(JSON.stringify(result, null, 2)))
      .catch(error => { console.error(error.message); process.exitCode = 1; });
  }
}
