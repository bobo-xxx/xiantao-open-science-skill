'use strict';

const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const test = require('node:test');
const { setImmediate } = require('node:timers/promises');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { InMemoryTransport } = require('@modelcontextprotocol/sdk/inMemory.js');
const { createServer } = require('../connector/server.cjs');

const workspace = 'a'.repeat(64);
const runId = randomUUID();
const request = (action, options = { run_id: runId }) =>
  ({ workspace_id: workspace, action, options, operation_id: randomUUID() });
const pending = operation_id => ({ ok: true, data: { operation_pending: true, operation_id } });

async function harness(t, call) {
  const server = createServer({ call });
  const client = new Client({ name: 'xiantao-operations-test', version: '1.0.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  t.after(async () => { await client.close(); await server.close(); });
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  return async args => (await client.callTool(
    { name: 'xiantao_action', arguments: args }, undefined, { timeout: 2_000 },
  )).structuredContent;
}

test('poll a running MCP action and reuse its final receipt after one broker invocation', async t => {
  const work = Promise.withResolvers();
  const calls = [];
  const tool = await harness(t, async (name, args) => {
    calls.push({ name, args });
    return work.promise;
  });
  const args = request('prepare', { run_id: runId, args_main: { group: { value: 1, label: 'test' } } });
  assert.deepEqual(await tool(args), pending(args.operation_id));
  const reordered = { ...args, options: { args_main: { group: { label: 'test', value: 1 } }, run_id: runId } };
  assert.deepEqual(await tool(reordered), pending(args.operation_id));
  assert.deepEqual(calls, [{ name: 'xiantao_action', args: { workspace_id: workspace, action: 'prepare', options: args.options } }]);

  const receipt = { ok: true, data: { run_id: runId, state: 'prepared' } };
  work.resolve(receipt);
  await setImmediate();
  assert.deepEqual(await tool(args), receipt);
  assert.deepEqual(await tool(reordered), receipt);
  assert.equal(calls.length, 1);
});

test('reject different action or options under the same workspace operation ID while another workspace can use it', async t => {
  const work = Promise.withResolvers();
  const calls = [];
  const tool = await harness(t, async (_name, args) => {
    calls.push(args);
    return work.promise;
  });
  const original = request('submit');
  assert.deepEqual(await tool(original), pending(original.operation_id));
  assert.equal((await tool({ ...original, action: 'collect' })).code, 'operation_conflict');
  assert.equal((await tool({ ...original, options: { run_id: randomUUID() } })).code, 'operation_conflict');
  const other = { ...original, workspace_id: 'b'.repeat(64) };
  assert.deepEqual(await tool(other), pending(other.operation_id));
  assert.deepEqual(calls.map(call => call.workspace_id), [original.workspace_id, other.workspace_id]);
  work.resolve({ ok: true, data: { run_id: runId, state: 'submitted' } });
  await setImmediate();
  assert.equal((await tool({ ...original, action: 'collect' })).code, 'operation_conflict');
});

test('poll a broker error without rerunning the failed operation or exposing an unexpected rejection', async t => {
  const rejected = { ok: false, code: 'run_not_found', message: 'The requested run is not available.' };
  let calls = 0;
  const tool = await harness(t, async (_name, args) => {
    calls++;
    if (args.action === 'prepare') throw new Error('Private worker diagnostic');
    return rejected;
  });
  const args = request('collect');
  assert.deepEqual(await tool(args), pending(args.operation_id));
  assert.deepEqual(await tool(args), rejected);
  assert.deepEqual(await tool(args), rejected);

  const unexpected = request('prepare');
  assert.deepEqual(await tool(unexpected), pending(unexpected.operation_id));
  assert.deepEqual(await tool(unexpected), { ok: false, code: 'adapter_error', message: 'The Xiantao connector operation failed.' });
  assert.equal(calls, 2);
});

test('keep synchronous results for existing callers and reject an operation ID on an unsupported action', async t => {
  let calls = 0;
  const result = { ok: true, data: { run_id: runId, state: 'complete' } };
  const tool = await harness(t, async () => { calls++; return result; });
  const { operation_id: _ignored, ...legacy } = request('collect');
  assert.deepEqual(await tool(legacy), result);
  assert.equal((await tool(request('inspect', { tool: 'violin_flat' }))).code, 'invalid_request');
  assert.equal(calls, 1);
});
