'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');

const CLI_VERSION = '0.1.42';
const XLSX_VERSION = '0.18.5';
const CLI_ENTRIES = ['auth', 'storage', 'config', 'http', 'xiantao', 'xiantao-cloud', 'xiantao-plot', 'plot', 'tool-inputs', 'history', 'download'];

async function readJson(file) {
  return JSON.parse(await fs.readFile(file, 'utf8'));
}

async function collectLibraryFiles(directory) {
  const pending = CLI_ENTRIES.map(name => `${name}.js`);
  const files = new Set();
  while (pending.length) {
    const relative = pending.pop();
    if (files.has(relative)) continue;
    if (relative.startsWith('../') || path.posix.isAbsolute(relative)) throw new Error('A CLI library import leaves its package directory.');
    files.add(relative);
    const source = await fs.readFile(path.join(directory, relative), 'utf8');
    for (const match of source.matchAll(/(?:\bfrom\s*|\bimport\s*\()\s*["']([^"']+)["']/g)) {
      const specifier = match[1];
      if (specifier.startsWith('.')) pending.push(path.posix.normalize(path.posix.join(path.posix.dirname(relative), specifier)));
      else if (!specifier.startsWith('node:')) throw new Error(`The CLI runtime requires an unbundled dependency: ${specifier}`);
    }
  }
  return [...files].sort();
}

async function writeFile(file, content) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, content);
}

async function regularFile(file) {
  const metadata = await fs.lstat(file);
  if (!metadata.isFile() || metadata.isSymbolicLink()) throw new Error(`Expected a regular runtime resource: ${file}`);
  return fs.readFile(file);
}

async function resetGeneratedDirectory(skillDirectory, relative) {
  const allowed = path.resolve(skillDirectory, 'vendor');
  const target = path.resolve(skillDirectory, relative);
  if (!target.startsWith(`${allowed}${path.sep}`)) throw new Error('The generated dependency path leaves the Skill vendor directory.');
  const skillMetadata = await fs.lstat(skillDirectory);
  if (!skillMetadata.isDirectory() || skillMetadata.isSymbolicLink()) throw new Error('The Skill source must be a regular directory.');
  await fs.mkdir(allowed, { recursive: true });
  const vendorMetadata = await fs.lstat(allowed);
  if (!vendorMetadata.isDirectory() || vendorMetadata.isSymbolicLink()) throw new Error('The Skill vendor directory must be a regular directory.');
  const realVendor = await fs.realpath(allowed);
  const metadata = await fs.lstat(target).catch(error => { if (error.code !== 'ENOENT') throw error; return null; });
  if (metadata?.isSymbolicLink()) throw new Error('A generated dependency directory cannot be a symbolic link.');
  if (metadata && !(await fs.realpath(target)).startsWith(`${realVendor}${path.sep}`)) throw new Error('The generated dependency target leaves its intended vendor directory.');
  await fs.rm(target, { recursive: true, force: true });
  await fs.mkdir(target, { recursive: true });
  return target;
}

function packageMetadata(metadata, type) {
  return {
    name: metadata.name,
    version: metadata.version,
    ...(type ? { type } : {}),
    ...(metadata.license ? { license: metadata.license } : {}),
    ...(metadata.author ? { author: metadata.author } : {}),
  };
}

async function prepareMarketplaceRuntime(options = {}) {
  const root = path.resolve(options.root || path.join(__dirname, '..'));
  const skillDirectory = path.resolve(options.skillDirectory || path.join(root, 'skills', 'xiantao'));
  const declared = await readJson(path.join(root, 'package.json'));
  const cliDirectory = path.join(root, 'node_modules', '@helixlife-ai', 'xiantao');
  const xlsxDirectory = path.join(root, 'node_modules', 'xlsx');
  const [cli, xlsx] = await Promise.all([
    readJson(path.join(cliDirectory, 'package.json')),
    readJson(path.join(xlsxDirectory, 'package.json')),
  ]);
  if (declared.dependencies?.['@helixlife-ai/xiantao'] !== CLI_VERSION || cli.version !== CLI_VERSION ||
      declared.dependencies?.xlsx !== XLSX_VERSION || xlsx.version !== XLSX_VERSION) {
    throw new Error('Prepare the locked Xiantao 0.1.42 and xlsx 0.18.5 dependencies before building the Skill.');
  }
  const libraryDirectory = path.join(cliDirectory, 'dist', 'lib');
  const libraries = await collectLibraryFiles(libraryDirectory);
  const sourceResources = await Promise.all(libraries.map(async relative => ({ relative, content: await regularFile(path.join(libraryDirectory, relative)) })));
  const [xlsxSource, xlsxLicense] = await Promise.all([
    regularFile(path.join(xlsxDirectory, 'dist', 'xlsx.full.min.js')),
    regularFile(path.join(xlsxDirectory, 'LICENSE')),
  ]);
  const cliTarget = await resetGeneratedDirectory(skillDirectory, 'vendor/xiantao');
  const xlsxTarget = await resetGeneratedDirectory(skillDirectory, 'vendor/xlsx');
  const files = ['LICENSE', 'scripts/adapter.cjs', 'scripts/catalog.cjs', 'scripts/connector-client.cjs', 'scripts/runtime.cjs', 'references/adapted-tools.json'];
  for (const resource of sourceResources) {
    const relative = `vendor/xiantao/dist/lib/${resource.relative}`;
    await writeFile(path.join(skillDirectory, relative), resource.content);
    files.push(relative);
  }
  await writeFile(path.join(cliTarget, 'package.json'), `${JSON.stringify(packageMetadata(cli, 'module'), null, 2)}\n`);
  await writeFile(path.join(xlsxTarget, 'package.json'), `${JSON.stringify(packageMetadata(xlsx, 'commonjs'), null, 2)}\n`);
  await writeFile(path.join(xlsxTarget, 'xlsx.cjs'), xlsxSource);
  await writeFile(path.join(xlsxTarget, 'LICENSE'), xlsxLicense);
  files.push('vendor/xiantao/package.json', 'vendor/xlsx/package.json', 'vendor/xlsx/xlsx.cjs', 'vendor/xlsx/LICENSE');
  const cliLicensePath = path.join(cliDirectory, 'LICENSE');
  const cliLicense = await fs.lstat(cliLicensePath).catch(error => { if (error.code !== 'ENOENT') throw error; return null; });
  const warnings = [];
  if (cliLicense) {
    await writeFile(path.join(cliTarget, 'LICENSE'), await regularFile(cliLicensePath));
    files.push('vendor/xiantao/LICENSE');
  } else warnings.push(`The installed ${cli.name}@${cli.version} package declares ${cli.license || 'an unspecified license'} and contains no LICENSE file.`);
  const inventory = await Promise.all(files.sort().map(async relative => {
    const content = await regularFile(path.join(skillDirectory, relative));
    new TextDecoder('utf-8', { fatal: true }).decode(content);
    return { path: relative, bytes: content.length, sha256: crypto.createHash('sha256').update(content).digest('hex') };
  }));
  const manifest = { schema_version: 1, dependencies: [packageMetadata(cli), packageMetadata(xlsx)], files: inventory, warnings };
  await writeFile(path.join(skillDirectory, 'references', 'runtime-files.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  return { skill_directory: skillDirectory, cli_library_files: libraries.length, file_count: inventory.length,
    total_bytes: inventory.reduce((sum, file) => sum + file.bytes, 0), warnings };
}

module.exports = { prepareMarketplaceRuntime };

if (require.main === module) {
  prepareMarketplaceRuntime().then(result => console.log(JSON.stringify(result, null, 2)))
    .catch(error => { console.error(error.message); process.exitCode = 1; });
}
