'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { parseContinuationOptions, collectCaseRecovery, buildContinuationPrompt, createStudyRecovery } = require('../scripts/study-recovery.cjs');

const project = path.resolve(__dirname, '..');
const createdAt = Date.parse('2026-11-17T10:19:38.824Z');
const nativeId = 'b01d8aa6-2bfa-4b36-a9ba-06f0093f177f';
const foreignId = 'f0a83d2a-1c7f-4b5b-98bf-d00dfb02064d';
const sdkId = 'cb04ad38-7844-4fbf-8b53-53bc11ba7e91';
const sessionId = '31b7c600-dc7e-4a1a-8d56-18c743549383';
const scope = { caseId: '04-clinical-survival', sessionId, projectId: 'project-one' };

function nativeState(id = nativeId, state = 'result_ready') {
  return { run_id: id, tool: 'cox_analysis', state, created_at: new Date(createdAt).toISOString(),
    input: { name: 'standard.xlsx', sha256: 'original-hash' },
    prepared: { input: { kind: 'upload', uploads: [{ key: 'main', upload: { fileName: 'standard.xlsx', fileOss: 'https://secret.invalid/input?signature=private' } }] },
      argsMain: { threshold: { pvalue: { value: '1' } } }, argsSpecific: {} },
    result: { downloads: [{ fuid: 'existing-cox-fuid', sign: 'private-sign' }] },
    events: [{ type: 'submission_started' }], artifacts: [] };
}

function planActivity(id = nativeId) {
  return { id: 'plan-activity', status: 'completed', createdAt: createdAt - 1000, updatedAt: createdAt + 1000,
    rawInput: { code: "const p = await run('plan', { tool: 'cox_analysis' }); console.log(JSON.stringify(p));" },
    toolContent: [{ type: 'content', content: { type: 'text', text: JSON.stringify({ status: 'completed',
      stdout: `plan2 created\n${JSON.stringify({ run: id, result: { state: 'prepared' } })}\n` }) } }] };
}

async function fixture(t, overrides = {}) {
  const parent = path.join(project, '.sandbox', 'study-recovery-tests');
  await fs.mkdir(parent, { recursive: true });
  const directory = await fs.mkdtemp(path.join(parent, 'case-'));
  assert.ok(directory.startsWith(`${parent}${path.sep}`));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const configRoot = path.join(directory, 'profile');
  const runtimeRoot = path.join(directory, 'runtime');
  const executionRoot = path.join(directory, 'execution');
  const stateFile = path.join(executionRoot, 'state.json');
  const sessionFile = path.join(configRoot, 'sessions', scope.projectId, `${sessionId}.json`);
  const promptFile = path.join(directory, 'followup.txt');
  const state = { projectId: scope.projectId, cases: { [scope.caseId]: { ...scope, runId: sdkId, cwd: directory } } };
  const session = { id: sessionId, projectId: scope.projectId, activities: [planActivity()], messages: [] };
  const calls = [];
  const responses = { sdkStatus: 'cancelled', sessionStatus: 'idle', inflight: [], artifacts: [] };
  const write = async (file, data) => { await fs.mkdir(path.dirname(file), { recursive: true }); await fs.writeFile(file, JSON.stringify(data)); };
  const readState = async () => JSON.parse(await fs.readFile(stateFile, 'utf8'));
  const writeState = data => write(stateFile, data);
  const writeNative = data => write(path.join(runtimeRoot, '.sandbox', 'runs', data.run_id, 'state.json'), data);
  await writeState(state);
  await write(sessionFile, { session });
  await writeNative(nativeState());
  await fs.writeFile(promptFile, 'Continue the clinical study and produce the two PH diagnostic plots.');
  const client = {
    async getRun(id) { calls.push({ action: 'getRun', id }); return { id, status: responses.sdkStatus }; },
    async getSession(id) { calls.push({ action: 'getSession', id }); return { id, projectId: scope.projectId, status: responses.sessionStatus }; },
    async callRpc() { return { promptInFlightSessionIds: responses.inflight }; },
    async listArtifacts(id) { calls.push({ action: 'listArtifacts', id }); return responses.artifacts; },
    async cancelRun(id) { calls.push({ action: 'cancelRun', id }); return { id, sessionId, projectId: scope.projectId, status: 'cancelled' }; },
    async startRun(request, options) {
      calls.push({ action: 'startRun', request: structuredClone(request), options });
      assert.ok((await readState()).cases[scope.caseId].pendingContinuation, 'The frozen intent must be durable before startRun');
      if (overrides.startRun) return overrides.startRun(request, options, responses);
      return { id: randomUUID(), sessionId, projectId: scope.projectId, status: 'running' };
    },
  };
  const makeRecovery = options => createStudyRecovery({ client, configRoot, runtimeRoot, executionRoot, readState, writeState,
    now: () => '2026-11-18T04:00:00.000Z', ...options });
  return { directory, configRoot, runtimeRoot, executionRoot, stateFile, sessionFile, promptFile, session,
    calls, responses, client, readState, writeState, writeNative, write, recovery: makeRecovery(), makeRecovery };
}

test('case recovery accepts explicit plan receipts and scoped delivered records while excluding shared-root diagnostic IDs', async () => {
  const deliveredId = randomUUID();
  const session = { id: sessionId, projectId: scope.projectId, activities: [planActivity(),
    { ...planActivity(foreignId), id: 'diagnostic', rawInput: { code: "console.log(fs.readdirSync(runsRoot));" } } ] };
  const reads = [];
  const snapshot = await collectCaseRecovery({ entry: scope, projectId: scope.projectId, runtimeRoot: 'shared-root', session,
    deliveredRecords: [{ id: 'delivered-artifact', record: { run_id: deliveredId, tool: 'cox_analysis' } }],
    readNativeState: async id => { reads.push(id); return nativeState(id); } });
  assert.deepEqual(reads.sort(), [nativeId, deliveredId].sort());
  assert.equal(snapshot.runs.some(run => run.runId === foreignId), false);
  assert.deepEqual(snapshot.runs.find(run => run.runId === deliveredId).sourceArtifactIds, ['delivered-artifact']);
  await assert.rejects(collectCaseRecovery({ entry: scope, projectId: scope.projectId, runtimeRoot: 'root',
    session: { ...session, id: 'another-session' }, readNativeState: async () => nativeState() }), /Session|case|project/i);
});

test('unresolved plan evidence stays unknown and snapshots redact signed URLs and sensitive values', async () => {
  const activity = planActivity();
  activity.toolContent = [{ text: 'The plan response was not retained.' }];
  const state = nativeState();
  state.prepared.argsSpecific = { token: 'private-token', title: 'See https://secret.invalid/output?signature=hidden' };
  const snapshot = await collectCaseRecovery({ entry: { ...scope, nativeRunIds: [nativeId] }, projectId: scope.projectId,
    runtimeRoot: 'root', session: { id: sessionId, projectId: scope.projectId, activities: [activity] }, readNativeState: async () => state });
  assert.deepEqual(snapshot.unresolvedPlanActivities, ['plan-activity']);
  assert.ok(snapshot.issues.length);
  const text = buildContinuationPrompt('Create a downstream plot.', snapshot);
  assert.match(text, /ownership|incomplete/i);
  for (const secret of ['private-token', 'private-sign', 'secret.invalid', 'signature=hidden']) assert.equal(text.includes(secret), false);
});

test('a successful plan activity can associate a labelled plain-text plan ID while checking its native creation interval', async () => {
  const activity = planActivity();
  activity.toolContent = [{ content: { text: JSON.stringify({ status: 'completed',
    stdout: `planPh1 ${nativeId} planned {}\noldPlan ${foreignId} prepared {}` }) } }];
  const recovery = await collectCaseRecovery({ entry: scope, projectId: scope.projectId, runtimeRoot: 'root',
    session: { id: sessionId, projectId: scope.projectId, activities: [activity] },
    readNativeState: async id => ({ ...nativeState(id), created_at: new Date(id === nativeId ? createdAt : createdAt - 60000).toISOString() }) });
  assert.deepEqual(recovery.runs.map(run => run.runId), [nativeId]);
  assert.deepEqual(recovery.unresolvedPlanActivities, []);
  assert.ok(recovery.issues.some(issue => issue.includes(foreignId)));
});

test('cancel snapshots retain an already-ready Cox and continuation refreshes it before allowing downstream work', async t => {
  const setup = await fixture(t);
  const cancelled = await setup.recovery.cancelCaseTurn('04');
  assert.equal(cancelled.recovery.runs[0].state, 'result_ready');
  assert.equal(cancelled.recovery.runs[0].submissionCount, 1);
  assert.match(cancelled.recovery.runs[0].nextAction, /Collect/i);
  const complete = nativeState(nativeId, 'complete');
  complete.artifacts = [{ name: 'Cox results.xlsx', sha256: 'result-hash' }];
  await setup.writeNative(complete);
  await setup.recovery.continueCase('04', setup.promptFile);
  const launch = setup.calls.find(call => call.action === 'startRun');
  assert.match(launch.request.prompt, /two PH diagnostic plots/);
  assert.match(launch.request.prompt, /existing-cox-fuid/);
  assert.match(launch.request.prompt, /"state": "complete"/);
  assert.match(launch.request.prompt, /downstream analyses, may use new plans/i);
  assert.match(launch.request.prompt, /including when earlier prompt text asks for a fresh plan/i);
  assert.match(launch.request.prompt, /requires a matching explicit recomputation target/i);
  assert.equal(setup.calls.some(call => ['submit', 'resume', 'collect'].includes(call.action)), false);
});

test('continuation guards reject active SDK turns, waiting Sessions and a prompt owned by the same Session', async t => {
  const setup = await fixture(t);
  setup.responses.sdkStatus = 'running';
  await assert.rejects(setup.recovery.continueCase('04', setup.promptFile), /SDK|active|terminal/i);
  setup.responses.sdkStatus = 'cancelled';
  setup.responses.sessionStatus = 'waiting-permission';
  await assert.rejects(setup.recovery.continueCase('04', setup.promptFile), /Session|active|waiting/i);
  setup.responses.sessionStatus = 'idle';
  setup.responses.inflight = [sessionId];
  await assert.rejects(setup.recovery.continueCase('04', setup.promptFile), /Session|active|prompt/i);
  assert.equal(setup.calls.some(call => call.action === 'startRun'), false);
});

test('a lost continuation response reuses its frozen prompt and key even when the Session and native state advance', async t => {
  let attempts = 0;
  const newSdkId = randomUUID();
  const setup = await fixture(t, { startRun: async () => {
    attempts += 1;
    if (attempts === 1) throw new Error('The start response was lost');
    return { id: newSdkId, sessionId, projectId: scope.projectId, status: 'running' };
  } });
  await assert.rejects(setup.recovery.continueCase('04', setup.promptFile), /response was lost/);
  const pending = (await setup.readState()).cases[scope.caseId].pendingContinuation;
  assert.equal(await fs.readFile(pending.promptFile, 'utf8'), pending.request.prompt);
  setup.responses.sdkStatus = 'running';
  setup.responses.sessionStatus = 'running';
  setup.responses.inflight = [sessionId];
  await setup.writeNative(nativeState(nativeId, 'complete'));
  await setup.recovery.continueCase('04', setup.promptFile);
  const launches = setup.calls.filter(call => call.action === 'startRun');
  assert.deepEqual(launches[1].request, launches[0].request);
  assert.equal(launches[1].options.idempotencyKey, launches[0].options.idempotencyKey);
  const entry = (await setup.readState()).cases[scope.caseId];
  assert.equal(entry.runId, newSdkId);
  assert.deepEqual(entry.previousRuns, [sdkId]);
  assert.equal(entry.pendingContinuation, undefined);
});

test('a pending start cannot be replaced by a different prompt or used to cancel an unconfirmed SDK turn', async t => {
  const setup = await fixture(t, { startRun: async () => { throw new Error('Lost response'); } });
  await assert.rejects(setup.recovery.continueCase('04', setup.promptFile), /Lost response/);
  await fs.writeFile(setup.promptFile, 'A different continuation');
  await assert.rejects(setup.recovery.continueCase('04', setup.promptFile), /pending|original/i);
  await assert.rejects(setup.recovery.cancelCaseTurn('04'), /pending|continuation/i);
  assert.equal(setup.calls.filter(call => call.action === 'startRun').length, 1);
});

test('explicit recomputation requires a known case target and reason while recording only reported new native links', async t => {
  assert.throws(() => parseContinuationOptions(['--recompute', nativeId]), /reason|target/i);
  assert.throws(() => parseContinuationOptions(['--reason', 'Repeat']), /reason|target/i);
  const setup = await fixture(t);
  const options = parseContinuationOptions(['--recompute', nativeId, '--reason', 'Confirm the corrected input']);
  await assert.rejects(setup.recovery.continueCase('04', setup.promptFile,
    { recomputeRunIds: [foreignId], reason: 'Wrong case' }), /target|case/i);
  await setup.recovery.continueCase('04', setup.promptFile, options);
  let entry = (await setup.readState()).cases[scope.caseId];
  assert.deepEqual(entry.recomputationRequests[0].recomputeRunIds, [nativeId]);
  assert.equal(entry.recomputationRequests[0].reason, options.reason);
  const newNativeId = randomUUID();
  await setup.writeNative(nativeState(newNativeId, 'complete'));
  setup.session.activities.push(planActivity(newNativeId));
  setup.session.messages.push({ role: 'agent', content: JSON.stringify({ recomputed_runs: [
    { source_run_id: nativeId, new_run_id: newNativeId, reason: options.reason },
    { source_run_id: foreignId, new_run_id: newNativeId, reason: 'Unrequested link' },
  ] }) });
  await setup.write(setup.sessionFile, { session: setup.session });
  await setup.recovery.cancelCaseTurn('04');
  entry = (await setup.readState()).cases[scope.caseId];
  assert.deepEqual(entry.recomputations, [{ source_run_id: nativeId, new_run_id: newNativeId, reason: options.reason }]);
});

test('the current Session delivered run records are used and unreadable records remain incomplete evidence', async t => {
  const setup = await fixture(t);
  setup.session.activities = [];
  await setup.write(setup.sessionFile, { session: setup.session });
  const recordPath = path.join(setup.directory, 'record.json');
  await setup.write(recordPath, { run_id: nativeId, tool: 'cox_analysis' });
  setup.responses.artifacts = [
    { id: 'record-artifact', name: 'xiantao-run-record-cox.json', path: recordPath, sessionId },
    { id: 'second-record-artifact', name: 'final_run_record_cox.json', path: recordPath, sessionId },
    { id: 'missing-artifact', name: 'run-record_missing.json', path: `${recordPath}-missing`, sessionId },
    { id: 'foreign-record', name: 'run-record_foreign.json', path: recordPath, sessionId: 'another-session' },
  ];
  const result = await setup.recovery.cancelCaseTurn('04');
  assert.deepEqual(result.recovery.runs[0].sourceArtifactIds, ['record-artifact', 'second-record-artifact']);
  assert.ok(result.recovery.issues.some(issue => issue.includes('missing.json')));
});

test('the bounded recovery lock serializes different continuation prompts and preserves one lost-start intent', async t => {
  let release;
  const waiting = new Promise(resolve => { release = resolve; });
  let entered;
  const started = new Promise(resolve => { entered = resolve; });
  const setup = await fixture(t, { startRun: async () => { entered(); await waiting; throw new Error('Lost response'); } });
  const first = setup.recovery.continueCase('04', setup.promptFile);
  await started;
  const otherPrompt = path.join(setup.directory, 'other.txt');
  await fs.writeFile(otherPrompt, 'Another prompt');
  await assert.rejects(setup.makeRecovery({ lockTimeoutMs: 50 }).continueCase('04', otherPrompt), /lock|another/i);
  release();
  await assert.rejects(first, /Lost response/);
  await assert.rejects(setup.recovery.continueCase('04', otherPrompt), /pending|original/i);
  assert.equal(setup.calls.filter(call => call.action === 'startRun').length, 1);
});
