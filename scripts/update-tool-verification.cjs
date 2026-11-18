'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');

const project = path.resolve(__dirname, '..');
const sha256 = content => crypto.createHash('sha256').update(content).digest('hex');
const unique = values => [...new Set(values)];

async function readJson(file) {
  const content = await fs.readFile(file);
  return { value: JSON.parse(content.toString('utf8')), sha256: sha256(content) };
}

function acceptedRunIds(source, receipt) {
  if (receipt.complete !== true && !String(receipt.status || '').startsWith('passed')) {
    throw new Error(`Source ${source.id} has no successful acceptance result.`);
  }
  if (source.case_id) {
    const study = receipt.cases?.find(item => item.caseId === source.case_id);
    return new Set((study?.adoptedRuns || []).map(item => item.runId));
  }
  return new Set([
    ...(receipt.scenarios || []).flatMap(item => (item.runs || []).map(run => run.runId)),
    ...(receipt.nativeRunId ? [receipt.nativeRunId] : []),
  ]);
}

async function runDirectories(notebooksRoot) {
  const directories = [];
  for (const projectEntry of await fs.readdir(notebooksRoot, { withFileTypes: true })) {
    if (!projectEntry.isDirectory()) continue;
    const projectDirectory = path.join(notebooksRoot, projectEntry.name);
    for (const session of await fs.readdir(projectDirectory, { withFileTypes: true })) {
      if (session.isDirectory()) directories.push(path.join(projectDirectory, session.name, 'data', 'xiantao-runtime', '.sandbox', 'runs'));
    }
  }
  return directories;
}

async function findRun(directories, runId) {
  const matches = [];
  for (const directory of directories) {
    const run = path.join(directory, runId);
    const exists = await fs.stat(path.join(run, 'state.json')).catch(error => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    if (exists?.isFile()) matches.push(run);
  }
  if (matches.length !== 1) throw new Error(`Run ${runId} requires exactly one local state, found ${matches.length}.`);
  return matches[0];
}

function inputSource(state) {
  if (state.input?.kind === 'record') return 'saved-record';
  if (state.input?.kind === 'cloud') return 'cloud';
  if (state.input?.kind === 'demo') return 'demo';
  if (state.input?.kind === 'upload') {
    const count = Object.keys(state.input.files || {}).length;
    if (count > 0) return count > 1 ? 'named-local-files' : 'local-file';
  }
  throw new Error(`Run ${state.run_id} has no supported recorded input source.`);
}

async function verifiedEvidence(directory, runId, source) {
  const { value: state } = await readJson(path.join(directory, 'state.json'));
  const { value: record, sha256: recordHash } = await readJson(path.join(directory, 'record.json'));
  if (state.run_id !== runId || record.run_id !== runId || state.state !== 'complete' || record.state !== 'complete') {
    throw new Error(`Run ${runId} is not a completed matching state and record.`);
  }
  const prepared = state.prepared || {};
  const identity = { module_id: state.tool, uuid: prepared.uuid, route: prepared.route };
  if (!identity.module_id || !identity.uuid || !identity.route || prepared.moduleId !== state.tool || record.tool !== state.tool) {
    throw new Error(`Run ${runId} has incomplete or inconsistent tool identity.`);
  }
  const recorded = state.tool_identity;
  if (recorded && ((recorded.module_id || recorded.id) !== state.tool || recorded.uuid !== identity.uuid || recorded.route !== identity.route)) {
    throw new Error(`Run ${runId} changed its approved tool identity.`);
  }
  if (!record.remote_task_ids?.length || !state.artifacts?.length) throw new Error(`Run ${runId} has no completed remote result files.`);
  const artifacts = [];
  for (const artifact of state.artifacts) {
    if (typeof artifact.name !== 'string' || /[\\/]/.test(artifact.name) || artifact.name === '.' || artifact.name === '..') {
      throw new Error(`Run ${runId} has an invalid artifact filename.`);
    }
    const file = await fs.readFile(path.join(directory, 'artifacts', artifact.name));
    const checksum = sha256(file);
    const matchingRecord = record.artifacts?.find(item => item.name === artifact.name);
    if (checksum !== artifact.sha256 || file.length !== artifact.bytes || matchingRecord?.sha256 !== checksum || matchingRecord.bytes !== file.length) {
      throw new Error(`Run ${runId} failed an adopted artifact checksum check.`);
    }
    const format = (artifact.device || path.extname(artifact.name).slice(1)).toLowerCase();
    if (!/^[a-z][a-z0-9]*$/.test(format)) throw new Error(`Run ${runId} has an invalid output format.`);
    artifacts.push({ format, bytes: file.length, sha256: checksum });
  }
  const completedAt = state.events?.find(event => event.type === 'completed')?.time;
  if (!completedAt || !Number.isFinite(Date.parse(completedAt)) || !state.skill_version || !state.cli_version) {
    throw new Error(`Run ${runId} lacks its completion time or tested versions.`);
  }
  const versions = { skill: state.skill_version, cli: state.cli_version, module: state.module_version ?? null };
  if (Object.values(versions).some(value => value !== null && (typeof value !== 'string' || !/^[0-9][A-Za-z0-9.+_-]*$/.test(value)))) {
    throw new Error(`Run ${runId} has invalid tested version metadata.`);
  }
  return {
    run_id: runId,
    source: { id: source.id, sha256: source.sha256 },
    completed_at: completedAt,
    tool_identity: identity,
    versions,
    input_source: inputSource(state),
    output_formats: unique(artifacts.map(item => item.format)).sort(),
    record_sha256: recordHash,
    artifacts,
  };
}

function mergeVerification(catalog, evidence) {
  const updated = structuredClone(catalog);
  for (const item of evidence) {
    const identity = item.tool_identity;
    const entry = updated.tools.find(tool => tool.id === identity.module_id);
    if (!entry || entry.integration_status !== 'integrated' || entry.uuid !== identity.uuid || entry.route !== identity.route) {
      throw new Error(`Run ${item.run_id} does not match an integrated catalog tool identity.`);
    }
    const runs = new Map((entry.verification_evidence || []).map(run => [run.run_id, run]));
    runs.set(item.run_id, item);
    entry.verification_evidence = [...runs.values()].sort((left, right) => left.run_id.localeCompare(right.run_id));
    entry.verification = 'remote-validated';
    entry.verified_input_sources = unique([...(entry.verified_input_sources || []), item.input_source]);
    entry.observed_output_formats = unique([...(entry.observed_output_formats || []), ...item.output_formats]);
  }
  return updated;
}

async function importVerification(options = {}) {
  const root = path.resolve(options.root || project);
  const catalogFile = options.catalogFile || path.join(root, 'skills', 'xiantao', 'references', 'adapted-tools.json');
  const sourcesFile = options.sourcesFile || path.join(root, 'scripts', 'verification-sources.json');
  const notebooksRoot = options.notebooksRoot || path.join(root, '.sandbox', 'open-science', 'profile', 'Open-Science', 'notebooks');
  const { value: catalog } = await readJson(catalogFile);
  const { value: manifest } = await readJson(sourcesFile);
  if (manifest.schema_version !== 1 || !Array.isArray(manifest.sources)) throw new Error('Unsupported verification sources manifest.');
  const directories = await runDirectories(notebooksRoot);
  const evidence = [];
  const seen = new Set();
  for (const source of manifest.sources) {
    if (!/^[a-z0-9][a-z0-9-]*$/.test(source.id) || typeof source.file !== 'string' || path.isAbsolute(source.file) || !Array.isArray(source.run_ids)) {
      throw new Error('Verification sources require logical IDs, relative acceptance files and explicit run IDs.');
    }
    const receipt = await readJson(path.resolve(root, source.file));
    const accepted = acceptedRunIds(source, receipt.value);
    for (const runId of source.run_ids) {
      if (!/^[a-f0-9-]{36}$/.test(runId) || seen.has(runId) || !accepted.has(runId)) throw new Error(`Run ${runId} is duplicated or absent from its accepted source.`);
      seen.add(runId);
      const directory = await findRun(directories, runId);
      evidence.push(await verifiedEvidence(directory, runId, { id: source.id, sha256: receipt.sha256 }));
    }
  }
  const updated = mergeVerification(catalog, evidence);
  if (options.write) {
    const temporary = `${catalogFile}.${crypto.randomUUID()}.tmp`;
    await fs.writeFile(temporary, `${JSON.stringify(updated, null, 2)}\n`);
    await fs.rename(temporary, catalogFile);
  }
  return {
    catalog: updated,
    summary: {
      accepted_runs: evidence.length,
      adopted_artifacts_checked: evidence.reduce((count, item) => count + item.artifacts.length, 0),
      verified_modules: updated.tools.filter(tool => tool.verification === 'remote-validated').length,
      modules_with_evidence: updated.tools.filter(tool => tool.verification_evidence?.length).length,
      integrated_modules: updated.tools.filter(tool => tool.integration_status === 'integrated').length,
      remaining_integrated_unvalidated: updated.tools.filter(tool => tool.integration_status === 'integrated' && tool.verification !== 'remote-validated').length,
      written: Boolean(options.write),
    },
  };
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const options = { write: args.includes('--write') };
  for (const [flag, name] of [['--root', 'root'], ['--notebooks-root', 'notebooksRoot'], ['--sources', 'sourcesFile']]) {
    const index = args.indexOf(flag);
    if (index >= 0) {
      if (!args[index + 1] || args[index + 1].startsWith('--')) throw new Error(`${flag} requires a path.`);
      options[name] = path.resolve(args[index + 1]);
    }
  }
  importVerification(options).then(result => process.stdout.write(`${JSON.stringify(result.summary, null, 2)}\n`)).catch(error => {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  });
}

module.exports = { importVerification, mergeVerification };
