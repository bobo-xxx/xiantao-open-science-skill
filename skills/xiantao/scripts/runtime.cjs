'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');

const MANIFEST_PATH = 'references/runtime-files.json';
const RECEIPT_NAME = '.runtime-files.json';
const LOCK_NAME = '.runtime-prepare.lock';
const CATALOG_RESOURCE = 'references/adapted-tools.json';
const CATALOG_CACHE = '.sandbox/tool-cache/catalog.json';

function sha256(content) {
  return crypto.createHash('sha256').update(content).digest('hex');
}

function resourcePath(value) {
  if (value === 'LICENSE') return value;
  if (typeof value !== 'string' || !/^(scripts|references|vendor)\//.test(value) || value.includes('\\') || value.includes('\0') ||
      value.split('/').some(segment => !segment || segment === '.' || segment === '..' || segment.startsWith('.')) ||
      /^[A-Za-z]:/.test(value)) throw new Error('The Skill runtime manifest contains an unsafe resource path.');
  return value;
}

function parseManifest(text) {
  const manifest = JSON.parse(text);
  if (manifest.schema_version !== 1 || !Array.isArray(manifest.files) || manifest.files.length === 0 || manifest.files.length > 16384) {
    throw new Error('The Skill runtime manifest is unsupported.');
  }
  const names = new Set();
  let total = 0;
  for (const file of manifest.files) {
    resourcePath(file.path);
    if (names.has(file.path) || !Number.isSafeInteger(file.bytes) || file.bytes < 0 || file.bytes > 50 * 1024 * 1024 ||
        !/^[a-f0-9]{64}$/.test(file.sha256)) throw new Error('The Skill runtime manifest has invalid resource metadata.');
    names.add(file.path); total += file.bytes;
  }
  if (total > 128 * 1024 * 1024 || !names.has('scripts/adapter.cjs')) throw new Error('The Skill runtime manifest is incomplete or exceeds its size limit.');
  return manifest;
}

async function ensureDirectory(directory) {
  const absolute = path.resolve(directory);
  const parsed = path.parse(absolute);
  let current = parsed.root;
  for (const segment of absolute.slice(parsed.root.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, segment);
    let metadata = await fs.lstat(current).catch(error => { if (error.code !== 'ENOENT') throw error; return null; });
    if (!metadata) { await fs.mkdir(current).catch(error => { if (error.code !== 'EEXIST') throw error; }); metadata = await fs.lstat(current); }
    if (!metadata.isDirectory() || metadata.isSymbolicLink()) throw new Error('The runtime directory must use regular directories.');
  }
  return absolute;
}

async function readRegularFile(file) {
  const metadata = await fs.lstat(file).catch(error => { if (error.code !== 'ENOENT') throw error; return null; });
  if (!metadata) return null;
  if (!metadata.isFile() || metadata.isSymbolicLink() || metadata.nlink > 1) throw new Error('A runtime resource must be a regular, unlinked file.');
  return fs.readFile(file);
}

async function checkParents(root, relative) {
  let current = root;
  for (const segment of relative.split('/').slice(0, -1)) {
    current = path.join(current, segment);
    const metadata = await fs.lstat(current).catch(error => { if (error.code !== 'ENOENT') throw error; return null; });
    if (!metadata) return;
    if (!metadata.isDirectory() || metadata.isSymbolicLink()) throw new Error('A runtime resource path contains a symbolic link or non-directory parent.');
  }
}

async function acquireLock(root) {
  const file = path.join(root, LOCK_NAME);
  const owner = { pid: process.pid, nonce: crypto.randomUUID() };
  const deadline = Date.now() + 10000;
  while (true) {
    try {
      const handle = await fs.open(file, 'wx', 0o600);
      try { await handle.writeFile(JSON.stringify(owner)); }
      finally { await handle.close(); }
      return async () => {
        const current = await readRegularFile(file);
        if (current && JSON.parse(current).nonce === owner.nonce) await fs.unlink(file);
      };
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      const content = await readRegularFile(file);
      if (content?.length) {
        const previous = JSON.parse(content);
        if (!Number.isInteger(previous.pid) || previous.pid < 1) throw new Error('The runtime preparation lock has invalid ownership metadata.');
        try { process.kill(previous.pid, 0); }
        catch (error) { if (error.code === 'ESRCH') { await fs.unlink(file).catch(error => { if (error.code !== 'ENOENT') throw error; }); continue; } }
      }
      if (Date.now() >= deadline) throw new Error('Another runtime preparation is in progress. Retry after it completes.');
      await new Promise(resolve => setTimeout(resolve, 50));
    }
  }
}

async function readResource(hostSkills, relative) {
  const result = await hostSkills.read('xiantao', relative);
  if (!result || typeof result.content !== 'string') throw new Error(`The installed Skill did not return text for ${relative}.`);
  return result.content;
}

async function materialize(hostSkills, directory) {
  if (!hostSkills || typeof hostSkills.read !== 'function') throw new Error('Pass the actual host.skills interface.');
  if (typeof directory !== 'string' || !directory.trim()) throw new Error('Select the Notebook-managed runtime directory.');
  const root = path.resolve(directory);
  if (path.dirname(root) === root) throw new Error('Select a dedicated runtime directory.');
  const manifestText = await readResource(hostSkills, MANIFEST_PATH);
  const manifest = parseManifest(manifestText);
  const resources = await Promise.all(manifest.files.map(async file => {
    const content = Buffer.from(await readResource(hostSkills, file.path), 'utf8');
    if (content.length !== file.bytes || sha256(content) !== file.sha256) throw new Error(`The installed Skill resource does not match its manifest: ${file.path}`);
    return { ...file, content };
  }));
  await ensureDirectory(root);
  const release = await acquireLock(root);
  let staging;
  try {
    const receiptPath = path.join(root, RECEIPT_NAME);
    const receipt = await readRegularFile(receiptPath);
    const previous = receipt ? parseManifest(receipt.toString('utf8')) : { files: [] };
    const oldFiles = new Map(previous.files.map(file => [file.path, file]));
    const newFiles = new Set(resources.map(file => file.path));
    const changes = [];
    for (const resource of resources) {
      await checkParents(root, resource.path);
      const current = await readRegularFile(path.join(root, resource.path));
      const currentHash = current && sha256(current);
      if (currentHash === resource.sha256) continue;
      if (current && currentHash !== oldFiles.get(resource.path)?.sha256) throw new Error(`A runtime resource was modified locally: ${resource.path}`);
      changes.push(resource);
    }
    const removals = [];
    for (const previousFile of previous.files.filter(file => !newFiles.has(file.path))) {
      await checkParents(root, previousFile.path);
      const current = await readRegularFile(path.join(root, previousFile.path));
      if (!current) continue;
      if (sha256(current) !== previousFile.sha256) throw new Error(`A previous runtime resource was modified locally: ${previousFile.path}`);
      removals.push(previousFile.path);
    }
    const oldCatalog = oldFiles.get(CATALOG_RESOURCE);
    const newCatalog = resources.find(resource => resource.path === CATALOG_RESOURCE);
    const invalidateCatalogCache = Boolean(oldCatalog && newCatalog && oldCatalog.sha256 !== newCatalog.sha256);
    const catalogCachePath = path.join(root, CATALOG_CACHE);
    if (invalidateCatalogCache) {
      await checkParents(root, CATALOG_CACHE);
      await readRegularFile(catalogCachePath);
    }
    staging = await fs.mkdtemp(path.join(root, '.runtime-staging-'));
    for (const resource of changes) {
      const staged = path.join(staging, resource.path);
      await ensureDirectory(path.dirname(staged));
      await fs.writeFile(staged, resource.content, { flag: 'wx', mode: 0o600 });
    }
    await fs.writeFile(path.join(staging, 'inventory.json'), manifestText, { flag: 'wx', mode: 0o600 });
    for (const resource of changes) {
      await ensureDirectory(path.dirname(path.join(root, resource.path)));
      await fs.rename(path.join(staging, resource.path), path.join(root, resource.path));
    }
    for (const relative of removals) await fs.unlink(path.join(root, relative));
    if (invalidateCatalogCache) {
      await checkParents(root, CATALOG_CACHE);
      if (await readRegularFile(catalogCachePath) !== null) {
        await fs.unlink(catalogCachePath).catch(error => { if (error.code !== 'ENOENT') throw error; });
      }
    }
    await fs.rename(path.join(staging, 'inventory.json'), receiptPath);
    const changedFiles = [...changes.map(file => file.path), ...removals];
    for (const relative of changedFiles) delete require.cache[path.join(root, relative)];
    return { root, adapter_path: path.join(root, 'scripts', 'adapter.cjs'), manifest_sha256: sha256(Buffer.from(manifestText)),
      file_count: manifest.files.length, changed_files: changedFiles };
  } finally {
    try {
      if (staging) {
        const target = path.resolve(staging);
        if (!target.startsWith(`${root}${path.sep}.runtime-staging-`)) throw new Error('The runtime staging directory leaves its intended root.');
        await fs.rm(target, { recursive: true, force: true });
      }
    } finally { await release(); }
  }
}

module.exports = { materialize };
