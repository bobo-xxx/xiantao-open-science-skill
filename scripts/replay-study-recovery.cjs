'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { collectCaseRecovery, buildContinuationPrompt } = require('./study-recovery.cjs');

function stateAtCutoff(state, cutoff) {
  const events = (state.events || []).filter(event => Date.parse(event.time) <= cutoff);
  const has = type => events.some(event => event.type === type);
  const current = { ...state, events, artifacts: (state.artifacts || []).slice(0,
    events.filter(event => event.type === 'artifact_collected').length) };
  if (has('completed')) current.state = 'complete';
  else if (has('submission_response_received')) current.state = state.result?.asyncSubmission ? 'submitted' : 'result_ready';
  else if (has('submission_started')) current.state = 'submission_unknown';
  else if (has('prepare_failed')) current.state = 'prepare_failed';
  else if (has('upload_verified')) current.state = 'prepared';
  else if (has('upload_preparation_started')) current.state = 'preparing';
  else current.state = 'planned';
  return current;
}

async function main(args) {
  const options = {};
  for (let index = 0; index < args.length; index += 2) {
    if (!['--state', '--case', '--session', '--runtime', '--prompt', '--cutoff', '--output'].includes(args[index]) || !args[index + 1]) {
      throw new Error('Provide --state, --case, --session, --runtime, --prompt, --cutoff and --output.');
    }
    options[args[index].slice(2)] = args[index + 1];
  }
  for (const key of ['state', 'case', 'session', 'runtime', 'prompt', 'cutoff', 'output']) {
    if (!options[key]) throw new Error(`Missing --${key}.`);
  }
  const cutoff = Date.parse(options.cutoff);
  if (!Number.isFinite(cutoff)) throw new Error('The cutoff must be an ISO timestamp.');
  const controller = JSON.parse(await fs.readFile(options.state, 'utf8'));
  const entry = Object.values(controller.cases).find(item => item.caseId.startsWith(`${options.case}-`));
  if (!entry) throw new Error('The requested case is missing from the controller state.');
  const session = JSON.parse(await fs.readFile(options.session, 'utf8')).session;
  session.activities = session.activities.filter(activity => activity.updatedAt <= cutoff);
  const recovery = await collectCaseRecovery({ entry: { ...entry, nativeRunIds: [] }, projectId: controller.projectId,
    runtimeRoot: options.runtime, session, now: () => new Date(cutoff).toISOString(),
    readNativeState: async id => stateAtCutoff(JSON.parse(await fs.readFile(path.join(options.runtime, '.sandbox', 'runs', id, 'state.json'), 'utf8')), cutoff) });
  const prompt = buildContinuationPrompt(await fs.readFile(options.prompt, 'utf8'), recovery);
  const promptFile = path.join(path.dirname(options.output), `${path.parse(options.output).name}.prompt.txt`);
  const ready = recovery.runs.filter(run => ['result_ready', 'complete'].includes(run.state));
  const report = { mode: 'offline-archived-replay', cutoff: new Date(cutoff).toISOString(),
    recovery, readyRunIds: ready.map(run => run.runId), sdkStartCalls: 0, cloudComputationCalls: 0,
    generatedPromptFile: promptFile,
    explicitReuseInstruction: prompt.includes('including when earlier prompt text asks for a fresh plan'),
    explicitRecomputationRequired: prompt.includes('requires a matching explicit recomputation target') };
  await fs.mkdir(path.dirname(options.output), { recursive: true });
  await fs.writeFile(promptFile, prompt, 'utf8');
  await fs.writeFile(options.output, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  console.log(JSON.stringify({ output: options.output, readyRunIds: report.readyRunIds,
    associatedRunCount: recovery.runs.length, unresolved: recovery.unresolvedPlanActivities.length,
    issues: recovery.issues.length, sdkStartCalls: 0, cloudComputationCalls: 0 }));
}

if (require.main === module) main(process.argv.slice(2)).catch(error => { console.error(error.message); process.exitCode = 1; });

module.exports = { stateAtCutoff, main };
