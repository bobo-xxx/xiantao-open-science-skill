'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { createRequire } = require('node:module');

const SKILL_NAME = 'xiantao';
const SPECIFICATION = 'https://github.com/aipoch/openscience-skill-marketplace/blob/a1d820df61b3c8a72992916178ae8e3836aabe66/authoring/README.md';
const REQUIRED_RUNTIME_FILES = [
  'LICENSE',
  'scripts/adapter.cjs',
  'scripts/catalog.cjs',
  'scripts/connector-client.cjs',
  'scripts/runtime.cjs',
  'references/adapted-tools.json',
  'vendor/xiantao/package.json',
  'vendor/xlsx/package.json',
  'vendor/xlsx/xlsx.cjs',
  'vendor/xlsx/LICENSE',
];

function sha256(content) {
  return crypto.createHash('sha256').update(content).digest('hex');
}

async function resolveSkillsModule(explicitRoot) {
  const executableDirectory = path.dirname(process.execPath);
  const candidates = explicitRoot ? [path.resolve(explicitRoot)] : [
    path.resolve(executableDirectory, '..', 'backend', 'node_modules', '@aipoch', 'skills'),
    ...(process.env.LOCALAPPDATA ? [path.join(process.env.LOCALAPPDATA, 'Programs', 'open-science', 'resources', 'backend', 'node_modules', '@aipoch', 'skills')] : []),
    ...(process.env.ProgramFiles ? [path.join(process.env.ProgramFiles, 'Open-Science', 'resources', 'backend', 'node_modules', '@aipoch', 'skills')] : []),
  ];
  for (const candidate of candidates) {
    try {
      const manifest = JSON.parse(await fs.readFile(path.join(candidate, 'package.json'), 'utf8'));
      if (manifest.name === '@aipoch/skills') return candidate;
    } catch (error) {
      if (explicitRoot || error.code !== 'ENOENT') throw error;
    }
  }
  throw new Error('Locate the installed Open-Science @aipoch/skills package with --skills-module <directory>.');
}

async function officialTools(explicitRoot) {
  const directory = await resolveSkillsModule(explicitRoot);
  const requireInstalled = createRequire(path.join(directory, 'package.json'));
  const manifest = JSON.parse(await fs.readFile(path.join(directory, 'package.json'), 'utf8'));
  return {
    sources: requireInstalled('@aipoch/skills/sources'),
    documents: requireInstalled('@aipoch/skills/document'),
    zip: requireInstalled('fflate'),
    version: manifest.version,
  };
}

function assertMarketplacePath(relativePath, maxDepth) {
  const archivePath = `${SKILL_NAME}/${relativePath}`;
  const segments = archivePath.split('/');
  if (archivePath.length > 1024 || archivePath !== archivePath.normalize('NFC') || /[\\\x00-\x1f\x7f<>:"|?*]/.test(archivePath) ||
      segments.length - 1 > maxDepth || segments.some(segment => !segment || Buffer.byteLength(segment) > 255 ||
        segment === '.' || segment === '..' || /[. ]$/.test(segment) || /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(segment))) {
    throw new Error(`The Skill file has an unsupported Marketplace path: ${relativePath}`);
  }
  if (relativePath.toLowerCase().endsWith('/skill.md')) throw new Error('A Marketplace package must contain exactly one Skill root.');
}

function verifyRuntimeManifest(files) {
  const byPath = new Map(files.map(file => [file.path, file]));
  const manifestFile = byPath.get('references/runtime-files.json');
  if (!manifestFile) throw new Error('The Skill is missing its prepared runtime resource manifest.');
  const manifest = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(manifestFile.content));
  if (manifest.schema_version !== 1 || !Array.isArray(manifest.files) || !Array.isArray(manifest.dependencies)) {
    throw new Error('The Skill runtime resource manifest has an unsupported format.');
  }
  const listed = new Set();
  for (const resource of manifest.files) {
    const file = byPath.get(resource.path);
    if (!file || listed.has(resource.path) || !Number.isInteger(resource.bytes) || !/^[a-f0-9]{64}$/.test(resource.sha256 || '')) {
      throw new Error('The Skill runtime resource manifest contains a missing, duplicate, or invalid file.');
    }
    const content = file.content;
    if (content.length !== resource.bytes || sha256(content) !== resource.sha256) throw new Error(`The runtime resource changed after preparation: ${resource.path}`);
    new TextDecoder('utf-8', { fatal: true }).decode(content);
    listed.add(resource.path);
  }
  if (REQUIRED_RUNTIME_FILES.some(relativePath => !listed.has(relativePath)) ||
      files.some(file => file.path.startsWith('vendor/') && !listed.has(file.path))) {
    throw new Error('The Skill runtime resource manifest does not cover every required dependency file.');
  }
  if (manifest.dependencies.length !== 2 || new Set(manifest.dependencies.map(item => item.name)).size !== 2) {
    throw new Error('The runtime manifest must identify its two bundled dependencies exactly once.');
  }
  for (const [directory, expectedName] of [['xiantao', '@helixlife-ai/xiantao'], ['xlsx', 'xlsx']]) {
    const metadata = JSON.parse(byPath.get(`vendor/${directory}/package.json`).content.toString('utf8'));
    const dependency = manifest.dependencies.find(item => item.name === expectedName);
    if (!dependency || metadata.name !== expectedName || metadata.version !== dependency.version) throw new Error('The bundled dependency identity differs from the runtime manifest.');
  }
  return { resource_count: listed.size, dependencies: manifest.dependencies, warnings: manifest.warnings || [] };
}

function contentDigest(files) {
  const hash = crypto.createHash('sha256').update('OpenScience Skill content digest v1\0');
  const length = value => {
    const bytes = Buffer.alloc(8);
    bytes.writeBigUInt64BE(BigInt(value));
    return bytes;
  };
  for (const file of files) {
    const name = Buffer.from(file.path);
    hash.update(length(name.length)).update(name).update(length(file.content.length)).update(file.content);
  }
  return hash.digest('hex');
}

async function packageSkill(options = {}) {
  const root = path.resolve(options.root || path.join(__dirname, '..'));
  const prepareRuntime = options.prepareRuntime || require('./prepare-marketplace-runtime.cjs').prepareMarketplaceRuntime;
  await prepareRuntime({ root });
  const sourceDirectory = path.join(root, 'skills', SKILL_NAME);
  const { sources, documents, zip, version } = await officialTools(options.skillsModuleRoot);
  const rootFiles = await fs.readdir(sourceDirectory);
  if (rootFiles.some(file => sources.isAppOwnedSkillRootFile(file) || file.toLowerCase() === 'runtime-root.json')) {
    throw new Error('The Skill source contains application-owned or developer-machine runtime metadata.');
  }
  const inventory = await sources.inspectSkillPackage(sourceDirectory, { rejectIgnoredPaths: true });
  const raw = await fs.readFile(path.join(sourceDirectory, 'SKILL.md'), 'utf8');
  const document = documents.parseSkillDocumentWithStatus(raw);
  if (!document.frontmatterValid || document.name !== SKILL_NAME || !document.description?.trim() || document.metadata.license !== 'MIT') {
    throw new Error('The Marketplace Skill requires valid name, description, and license: MIT frontmatter.');
  }
  if (!inventory.some(file => file.relativePath === 'LICENSE' && file.size > 0)) throw new Error('The Marketplace Skill must include its actual LICENSE file.');
  const seen = new Set();
  for (const file of inventory) {
    assertMarketplacePath(file.relativePath, sources.SKILL_IMPORT_LIMITS.maxDepth);
    const key = file.relativePath.toLocaleLowerCase('en-US');
    if (seen.has(key)) throw new Error('The Marketplace Skill contains case-colliding file paths.');
    seen.add(key);
  }
  for (const key of seen) {
    const segments = key.split('/');
    for (let end = 1; end < segments.length; end += 1) {
      if (seen.has(segments.slice(0, end).join('/'))) throw new Error('The Marketplace Skill contains a case-insensitive file/directory conflict.');
    }
  }
  const exported = await sources.buildSkillExportArchive({
    id: 'personal-xiantao', name: SKILL_NAME, displayName: 'Xiantao', sourceDir: sourceDirectory,
  });
  const normalized = zip.unzipSync(exported.archiveBytes);
  const names = Object.keys(normalized).sort((left, right) => Buffer.compare(Buffer.from(left), Buffer.from(right)));
  if (names.length !== inventory.length || !names.includes('SKILL.md')) throw new Error('The official Skill export differs from the inspected package.');
  const files = names.map(relativePath => ({ path: relativePath, content: Buffer.from(normalized[relativePath]) }));
  const runtime = verifyRuntimeManifest(files);
  const archiveFiles = Object.fromEntries(files.map(file => [`${SKILL_NAME}/${file.path}`, [file.content, { mtime: new Date(1980, 0, 1) }]]));
  const archive = Buffer.from(zip.zipSync(archiveFiles, { level: 6 }));
  if (archive.length > sources.SKILL_IMPORT_LIMITS.maxSkillArchiveBytes) throw new Error('The Marketplace Skill archive exceeds its compressed size limit.');
  const importable = await sources.isImportableSkillArchive({
    size: archive.length,
    read: async (position, length) => position >= 0 && length >= 0 && position + length <= archive.length ? archive.subarray(position, position + length) : undefined,
  });
  if (!importable) throw new Error('The official Open-Science archive reader rejected the Skill.');
  const report = {
    schema_version: 1,
    skill: { id: SKILL_NAME, license: 'MIT' },
    specification: SPECIFICATION,
    official_validator: { name: '@aipoch/skills', version },
    package: {
      file: 'xiantao.zip', bytes: archive.length, sha256: sha256(archive), content_sha256: contentDigest(files),
      file_count: files.length, uncompressed_bytes: files.reduce((sum, file) => sum + file.content.length, 0),
      files: files.map(file => ({ path: file.path, bytes: file.content.length, sha256: sha256(file.content) })),
    },
    validation: { single_skill_root: true, portable_paths: true, official_export: true, official_archive_reader: true,
      resource_limits: true, runtime_resources_complete: true, license_preserved: documents.parseSkillDocument(Buffer.from(normalized['SKILL.md']).toString('utf8')).metadata.license === 'MIT' },
    runtime,
    submission: { status: 'awaiting-source-metadata', source: { repository: null, commit: null, path: 'skills/xiantao' },
      required: ['source.repository', 'source.commit'],
      license_files: ['SKILL.md', 'LICENSE', 'vendor/xiantao/package.json', 'vendor/xlsx/LICENSE', 'vendor/xiantao/LICENSE']
        .filter(relativePath => names.includes(relativePath)).map(relativePath => `skills/xiantao/${relativePath}`),
      publication_status: 'pending' },
  };
  if (!report.validation.license_preserved) throw new Error('The official export did not preserve the Skill license.');
  const outputDirectory = path.join(root, 'dist');
  await fs.mkdir(outputDirectory, { recursive: true });
  const output = path.join(outputDirectory, 'xiantao.zip');
  const validation = path.join(outputDirectory, 'xiantao-validation.json');
  await fs.writeFile(`${output}.tmp`, archive);
  await fs.writeFile(`${validation}.tmp`, `${JSON.stringify(report, null, 2)}\n`);
  await fs.rename(`${output}.tmp`, output);
  await fs.rename(`${validation}.tmp`, validation);
  return { output, validation, bytes: archive.length, sha256: report.package.sha256, file_count: files.length, report };
}

module.exports = { packageSkill, resolveSkillsModule };

if (require.main === module) {
  const arguments_ = process.argv.slice(2);
  let skillsModuleRoot;
  if (arguments_.length) {
    if (arguments_.length !== 2 || arguments_[0] !== '--skills-module' || !arguments_[1]) {
      console.error('Usage: node scripts/package-skill.cjs [--skills-module <installed-@aipoch/skills-directory>]');
      process.exitCode = 1;
    } else skillsModuleRoot = arguments_[1];
  }
  if (!process.exitCode) packageSkill({ skillsModuleRoot }).then(({ report, ...result }) => console.log(JSON.stringify(result, null, 2)))
    .catch(error => { console.error(error.message); process.exitCode = 1; });
}
