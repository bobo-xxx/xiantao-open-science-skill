'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const TERMINAL_RUN_STATES = new Set(['completed', 'failed', 'cancelled']);

function redact(value) {
  if (typeof value === 'string') return value.replace(/https?:\/\/[^\s"<>]+/gi, '[remote URL redacted]')
    .replace(/Bearer\s+\S+/gi, 'Bearer [redacted]');
  if (Array.isArray(value)) return value.map(redact);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key,
    /token|password|secret|authorization|signature|policy/i.test(key) ? '[redacted]' : redact(item)]));
}

function hash(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function parseContinuationOptions(args = []) {
  const recomputeRunIds = [];
  let reason = '';
  for (let index = 0; index < args.length; index += 1) {
    const option = args[index];
    const value = args[index + 1];
    if (option === '--recompute' && UUID.test(value || '')) recomputeRunIds.push(value);
    else if (option === '--reason' && value?.trim() && !reason) reason = value.trim();
    else throw new Error('Use --recompute <native-run-id> with --reason <reason>.');
    index += 1;
  }
  if (Boolean(recomputeRunIds.length) !== Boolean(reason)) throw new Error('Recomputation requires target native run IDs and a reason.');
  return { recomputeRunIds: [...new Set(recomputeRunIds)].sort(), reason };
}

function jsonObjects(text) {
  const objects = [];
  let start = -1;
  let depth = 0;
  let quoted = false;
  let escaped = false;
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (quoted) {
      if (escaped) escaped = false;
      else if (character === '\\') escaped = true;
      else if (character === '"') quoted = false;
    } else if (character === '"' && depth) quoted = true;
    else if (character === '{') {
      if (depth === 0) start = index;
      depth += 1;
    } else if (character === '}' && depth) {
      depth -= 1;
      if (depth === 0) {
        try { objects.push(JSON.parse(text.slice(start, index + 1))); } catch { /* Ignore non-JSON log fragments. */ }
      }
    }
  }
  return objects;
}

function returnedRunIds(value, ids = new Set(), depth = 0) {
  if (depth > 8) return ids;
  if (typeof value === 'string') {
    for (const match of value.matchAll(/(?:^|\s)([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})\s+(?:planned|prepared)\b/gi)) ids.add(match[1]);
    for (const object of jsonObjects(value)) returnedRunIds(object, ids, depth + 1);
  } else if (value && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) {
      if (['run_id', 'run'].includes(key) && typeof item === 'string' && UUID.test(item)) ids.add(item);
      else returnedRunIds(item, ids, depth + 1);
    }
  }
  return ids;
}

function findCaseRunCandidates(session, scope, registeredRunIds = []) {
  if (session && (session.id !== scope.sessionId || session.projectId !== scope.projectId)) {
    throw new Error('The persisted Session does not match this case and project.');
  }
  const candidates = new Map();
  for (const id of registeredRunIds) {
    if (!UUID.test(id)) throw new Error('A registered native run ID is invalid.');
    candidates.set(id, { runId: id, registered: true, activityIds: [], artifactIds: [], intervals: [] });
  }
  const unresolvedPlanActivities = [];
  for (const activity of session?.activities || []) {
    const code = activity.rawInput?.code || '';
    if (activity.status !== 'completed' || !/\b(?:run|__run|runAction)\s*\(\s*['"]plan['"]/.test(code)) continue;
    const ids = returnedRunIds(activity.toolContent);
    if (!ids.size) unresolvedPlanActivities.push(activity.id);
    for (const id of ids) {
      const candidate = candidates.get(id) || { runId: id, registered: false, activityIds: [], artifactIds: [], intervals: [] };
      candidate.activityIds.push(activity.id);
      candidate.intervals.push([activity.createdAt, activity.updatedAt]);
      candidates.set(id, candidate);
    }
  }
  return { candidates: [...candidates.values()], unresolvedPlanActivities };
}

function parameterValues(value) {
  if (Array.isArray(value)) return value.map(parameterValues);
  if (!value || typeof value !== 'object') return value;
  if (Object.hasOwn(value, 'value')) return parameterValues(value.value);
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, parameterValues(item)]));
}

function inputIdentity(input = {}) {
  if (input.kind === 'cloud') return { kind: input.kind, key: input.cloud.key,
    data_id: input.cloud.record.data_id, data_filter: input.cloud.record.data_filter?.value,
    data_process: input.cloud.record.data_process?.value };
  if (input.kind === 'record') return { kind: input.kind, key: input.record.key, record_id: input.record.recordId };
  if (input.kind === 'upload') return { kind: input.kind, files: input.files
    ? Object.fromEntries(Object.entries(input.files).map(([key, file]) => [key, { name: file.name, sha256: file.sha256 }]))
    : Object.fromEntries((input.uploads || []).map(item => [item.key, { name: item.upload?.fileName }])) };
  return { kind: input.kind || 'upload', name: input.name, sha256: input.sha256 };
}

function nextAction(state) {
  if (['submitting', 'submission_unknown', 'submitted', 'running'].includes(state)) return 'Resume and reconcile this existing run before repeating its analysis step.';
  if (state === 'result_ready') return 'Collect the existing result and any remaining files.';
  if (state === 'complete') return 'Verify and complete delivery of the existing artifacts to this Session.';
  if (state === 'failed') return 'Inspect the recorded terminal error before deciding the next analysis step.';
  return 'Continue this run from its recorded preparation stage and any pending parameter update.';
}

function summarizeNativeRun(state, source) {
  return { runId: state.run_id, tool: state.tool, state: state.state, createdAt: state.created_at,
    sourceActivityIds: [...new Set(source.activityIds)], sourceArtifactIds: [...new Set(source.artifactIds)], registered: source.registered,
    input: inputIdentity(state.input), actualInput: inputIdentity(state.prepared?.input || state.input),
    actualParameters: state.prepared ? { args_main: parameterValues(state.prepared.argsMain), args_specific: state.prepared.argsSpecific } : null,
    remoteTaskIds: [...new Set([state.history?.fuid, ...(state.result?.downloads || []).map(item => item.fuid)].filter(Boolean))],
    submissionCount: (state.events || []).filter(event => event.type === 'submission_started').length,
    artifacts: (state.artifacts || []).map(item => ({ name: item.name, sha256: item.sha256 })),
    pendingParameterUpdate: state.pending_parameter_update?.request || null,
    pendingCloudOptions: state.pending_cloud_options || null,
    savedResultStatus: state.saved_result?.status || null,
    nextAction: nextAction(state.state) };
}

async function collectCaseRecovery({ entry, projectId, runtimeRoot, session, deliveredRecords = [], readNativeState, now = () => new Date().toISOString() }) {
  const scope = { caseId: entry.caseId, sessionId: entry.sessionId, projectId, runtimeRoot };
  const found = findCaseRunCandidates(session, scope, entry.nativeRunIds || []);
  for (const artifact of deliveredRecords) {
    const id = artifact.record.run_id;
    if (!UUID.test(id || '') || typeof artifact.record.tool !== 'string' || !artifact.record.tool) continue;
    const candidate = found.candidates.find(item => item.runId === id);
    if (candidate) {
      candidate.registered = true;
      candidate.artifactIds.push(artifact.id);
    } else found.candidates.push({ runId: id, registered: true, activityIds: [], artifactIds: [artifact.id], intervals: [] });
    const associated = found.candidates.find(item => item.runId === id);
    associated.recordTools = [...(associated.recordTools || []), artifact.record.tool];
  }
  const issues = session ? [] : ['The persisted Session transcript is unavailable. Native task ownership is incomplete.'];
  const runs = [];
  for (const candidate of found.candidates) {
    try {
      const state = await readNativeState(candidate.runId);
      if (state.run_id !== candidate.runId) throw new Error('Native state identity differs from its registered run ID.');
      if (candidate.recordTools?.some(tool => tool !== state.tool)) throw new Error('Delivered run-record tool differs from the native state.');
      const createdAt = Date.parse(state.created_at);
      if (!candidate.registered && !candidate.intervals.some(([start, end]) => Number.isFinite(start) && Number.isFinite(end) && createdAt >= start && createdAt <= end)) {
        issues.push(`Plan receipt ${candidate.runId} could not be associated with its creation activity.`);
        continue;
      }
      runs.push(summarizeNativeRun(state, candidate));
    } catch (error) {
      issues.push(`Native run ${candidate.runId} could not be read or validated (${error.code || error.message}).`);
    }
  }
  if (found.unresolvedPlanActivities.length) issues.push('Some successful plan activities have no recoverable native run identifier.');
  return redact({ observedAt: now(), scope, runs, unresolvedPlanActivities: found.unresolvedPlanActivities, issues });
}

function buildContinuationPrompt(prompt, snapshot, recompute = { recomputeRunIds: [], reason: '' }) {
  const ids = new Set(snapshot.runs.map(run => run.runId));
  if (recompute.recomputeRunIds.some(id => !ids.has(id))) throw new Error('Every recomputation target must belong to this case recovery snapshot.');
  return `${prompt.trim()}\n\nCurrent case recovery context\n\n` +
    'Use the following case-scoped native run records to continue the requested work. Resume and reconcile existing submitted runs. An existing result_ready or complete run fulfills its corresponding analysis step. Reuse and deliver that run, including when earlier prompt text asks for a fresh plan. Repeating that completed computation requires a matching explicit recomputation target below. New analysis steps with different requested datasets or methods, and downstream analyses, may use new plans. Resolve any incomplete ownership information through this Session before deciding that an earlier analysis has no result. A compatibility re-export of the same data retains the existing analysis-step recovery path.\n\n' +
    `Explicit recomputation request\n${JSON.stringify(recompute)}\n\n` +
    'The listed recomputation targets may be repeated for the recorded reason. Once a new native run ID is known, report recomputed_runs entries containing source_run_id, new_run_id, and reason in FINAL_RESULTS.json or a final structured response.\n\n' +
    `${JSON.stringify(snapshot, null, 2)}\n`;
}

async function writeJson(file, value) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const temporary = `${file}.${randomUUID()}.tmp`;
  await fs.writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  await fs.rename(temporary, file);
}

function reportedRecomputations(value, links = [], depth = 0) {
  if (depth > 8) return links;
  if (typeof value === 'string') {
    for (const object of jsonObjects(value)) reportedRecomputations(object, links, depth + 1);
  } else if (value && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) {
      if (key === 'recomputed_runs' && Array.isArray(item)) links.push(...item.filter(link =>
        UUID.test(link.source_run_id || '') && UUID.test(link.new_run_id || '') && typeof link.reason === 'string' && link.reason.trim()));
      else reportedRecomputations(item, links, depth + 1);
    }
  }
  return links;
}

async function withRecoveryLock(directory, timeoutMs, operation) {
  await fs.mkdir(directory, { recursive: true });
  const file = path.join(directory, '.study-recovery.lock');
  const owner = { pid: process.pid, id: randomUUID() };
  const deadline = Date.now() + timeoutMs;
  let handle;
  while (!handle) {
    try {
      handle = await fs.open(file, 'wx');
      await handle.writeFile(JSON.stringify(owner));
    } catch (error) {
      if (error.code !== 'EEXIST') {
        if (handle) { await handle.close(); await fs.unlink(file); }
        throw error;
      }
      try {
        const existing = await fs.readFile(file, 'utf8');
        const lock = JSON.parse(existing);
        try { if (Number.isInteger(lock.pid) && lock.pid > 0) process.kill(lock.pid, 0); }
        catch (failure) {
          if (failure.code === 'ESRCH' && await fs.readFile(file, 'utf8') === existing) await fs.unlink(file);
        }
      } catch (failure) { if (!['ENOENT', 'SyntaxError'].includes(failure.code || failure.name)) throw failure; }
      if (Date.now() >= deadline) throw new Error('Another study continuation or cancellation still holds the recovery lock.');
      await new Promise(resolve => setTimeout(resolve, 25));
    }
  }
  try { return await operation(); }
  finally {
    await handle.close();
    const current = await fs.readFile(file, 'utf8').catch(error => { if (error.code !== 'ENOENT') throw error; return ''; });
    if (current && JSON.parse(current).id === owner.id) await fs.unlink(file);
  }
}

function createStudyRecovery({ client, configRoot, runtimeRoot, executionRoot, readState, writeState, now = () => new Date().toISOString(), lockTimeoutMs = 5000 }) {
  function caseEntry(state, number) {
    const entry = Object.values(state.cases).find(item => item.caseId.startsWith(`${number}-`));
    if (!entry || !/^[a-z0-9-]+$/.test(entry.caseId)) throw new Error('This case has not been started.');
    return entry;
  }

  async function snapshot(state, entry) {
    let session;
    try { session = JSON.parse(await fs.readFile(path.join(configRoot, 'sessions', state.projectId, `${entry.sessionId}.json`), 'utf8')).session; }
    catch (error) { if (!['ENOENT', 'SyntaxError'].includes(error.code || error.name)) throw error; }
    const deliveredRecords = [];
    const reports = [];
    const issues = [];
    try {
      for (const artifact of await client.listArtifacts(entry.sessionId)) {
        if (artifact.sessionId && artifact.sessionId !== entry.sessionId) continue;
        const runRecord = /(?:^|[-_])run[-_]record(?=[-_.]).*\.json$/i.test(artifact.name || '');
        if (!runRecord && artifact.name !== 'FINAL_RESULTS.json') continue;
        try {
          const record = JSON.parse(await fs.readFile(artifact.path, 'utf8'));
          if (runRecord && UUID.test(record.run_id || '') && typeof record.tool === 'string' && record.tool) deliveredRecords.push({ id: artifact.id, record });
          else if (runRecord) issues.push(`Delivered record ${artifact.name} has no valid native run identity.`);
          else reports.push(record);
        } catch { issues.push(`Delivered record ${artifact.name} could not be read. Its ownership evidence is incomplete.`); }
      }
    } catch { issues.push('The current Session Artifact list could not be read. Delivered-record evidence is incomplete.'); }
    const recovery = await collectCaseRecovery({ entry, projectId: state.projectId, runtimeRoot, session, deliveredRecords, now,
      readNativeState: async id => JSON.parse(await fs.readFile(path.join(runtimeRoot, '.sandbox', 'runs', id, 'state.json'), 'utf8')) });
    const allowed = new Set((entry.recomputationRequests || []).flatMap(item => item.recomputeRunIds));
    const known = new Set(recovery.runs.map(item => item.runId));
    const links = [...(entry.recomputations || []), ...reportedRecomputations(reports),
      ...reportedRecomputations((session?.messages || []).filter(message => message.role === 'agent').map(message => message.content))];
    recovery.reportedRecomputations = [...new Map(links.filter(link => allowed.has(link.source_run_id) &&
      known.has(link.source_run_id) && known.has(link.new_run_id)).map(link => [`${link.source_run_id}:${link.new_run_id}`, redact(link)])).values()];
    recovery.issues.push(...issues);
    return recovery;
  }

  async function ensureIdle(state, entry) {
    const previous = await client.getRun(entry.runId);
    if (!TERMINAL_RUN_STATES.has(previous.status)) throw new Error('The current SDK turn is still active or its terminal state is unknown.');
    const session = await client.getSession(entry.sessionId);
    if (session.id !== entry.sessionId || session.projectId !== state.projectId) throw new Error('The Session does not match this case and project.');
    if (session.archivedAt || !['idle', 'error'].includes(session.status)) throw new Error('The current Session is active or waiting for an existing interaction.');
    const runtime = await client.callRpc('acp:get-state', []);
    if (runtime.promptInFlightSessionIds?.includes(entry.sessionId) ||
        (runtime.promptInFlight && runtime.sessionId === entry.sessionId)) throw new Error('The current Session still has an active prompt.');
  }

  async function finishContinuation(number, pending, run) {
    if (!run.id || run.sessionId !== pending.request.sessionId || run.projectId !== pending.request.project) throw new Error('The continuation response belongs to a different Session or project.');
    const state = await readState();
    const entry = caseEntry(state, number);
    if (entry.pendingContinuation?.idempotencyKey !== pending.idempotencyKey) throw new Error('The pending continuation changed while its response was being reconciled.');
    entry.previousRuns = [...new Set([...(entry.previousRuns || []), pending.sourceRunId])];
    entry.runId = run.id;
    entry.status = run.status;
    entry.lastContinuation = { sourceRunId: pending.sourceRunId, runId: run.id, idempotencyKey: pending.idempotencyKey,
      promptFile: pending.promptFile, recoveryFile: pending.recoveryFile, recompute: pending.recompute };
    if (pending.recompute.recomputeRunIds.length) entry.recomputationRequests = [...(entry.recomputationRequests || []),
      { sdkRunId: run.id, ...pending.recompute }];
    delete entry.pendingContinuation;
    await writeState(state);
    return run;
  }

  const actions = {
    async continueCase(number, promptFile, recompute = { recomputeRunIds: [], reason: '' }) {
      const state = await readState();
      const entry = caseEntry(state, number);
      const prompt = await fs.readFile(promptFile, 'utf8');
      const sourceRunId = entry.pendingContinuation?.sourceRunId || entry.runId;
      const requestHash = hash({ sourceRunId, prompt, recompute });
      let pending = entry.pendingContinuation;
      if (pending) {
        if (pending.request.project !== state.projectId || pending.request.sessionId !== entry.sessionId) throw new Error('The frozen continuation does not match the current case scope.');
        if (pending.requestHash !== requestHash) throw new Error('A continuation response is pending. Retry its original prompt and recomputation options first.');
      } else {
        await ensureIdle(state, entry);
        const recovery = await snapshot(state, entry);
        const fullPrompt = buildContinuationPrompt(prompt, recovery, recompute);
        const prefix = `${entry.caseId}-continuation-${requestHash}`;
        const frozenPromptFile = path.join(executionRoot, `${prefix}.txt`);
        const recoveryFile = path.join(executionRoot, `${prefix}.json`);
        await fs.mkdir(executionRoot, { recursive: true });
        await fs.writeFile(frozenPromptFile, fullPrompt, 'utf8');
        await writeJson(recoveryFile, recovery);
        pending = { sourceRunId, requestHash, idempotencyKey: `xiantao-study-followup-${entry.caseId}-${requestHash}`,
          promptFile: frozenPromptFile, recoveryFile, recompute, createdAt: now(),
          request: { project: state.projectId, sessionId: entry.sessionId, cwd: entry.cwd,
            prompt: fullPrompt, skillIds: ['imported-xiantao'] } };
        entry.nativeRunIds = [...new Set([...(entry.nativeRunIds || []), ...recovery.runs.map(run => run.runId)])];
        entry.recomputations = recovery.reportedRecomputations;
        entry.pendingContinuation = pending;
        await writeState(state);
      }
      const run = await client.startRun(pending.request, { idempotencyKey: pending.idempotencyKey });
      return finishContinuation(number, pending, run);
    },
    async cancelCaseTurn(number) {
      const state = await readState();
      const entry = caseEntry(state, number);
      if (entry.pendingContinuation) throw new Error('Resolve the pending continuation response before choosing the SDK turn to cancel.');
      const run = await client.cancelRun(entry.runId);
      if (!TERMINAL_RUN_STATES.has(run.status)) throw new Error('The SDK cancellation has not reached a terminal state.');
      entry.status = run.status;
      await writeState(state);
      const recovery = await snapshot(state, entry);
      const recoveryFile = path.join(executionRoot, `${entry.caseId}-cancel-recovery.json`);
      await writeJson(recoveryFile, recovery);
      const current = await readState();
      const currentEntry = caseEntry(current, number);
      currentEntry.nativeRunIds = [...new Set([...(currentEntry.nativeRunIds || []), ...recovery.runs.map(item => item.runId)])];
      currentEntry.recomputations = recovery.reportedRecomputations;
      currentEntry.lastCancellation = { runId: run.id, observedAt: recovery.observedAt, recoveryFile };
      await writeState(current);
      return { run, recovery, recoveryFile };
    },
  };
  return {
    continueCase: (...args) => withRecoveryLock(executionRoot, lockTimeoutMs, () => actions.continueCase(...args)),
    cancelCaseTurn: (...args) => withRecoveryLock(executionRoot, lockTimeoutMs, () => actions.cancelCaseTurn(...args)),
  };
}

module.exports = { parseContinuationOptions, findCaseRunCandidates, summarizeNativeRun,
  collectCaseRecovery, buildContinuationPrompt, createStudyRecovery };
