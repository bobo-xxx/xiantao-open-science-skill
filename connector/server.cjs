'use strict';

const { createHash } = require('node:crypto');
const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
const { StdioServerTransport } = require('@modelcontextprotocol/sdk/server/stdio.js');
const { z } = require('zod');
const { createBroker, MAX_CHUNK_BYTES, MAX_FILE_BYTES, MAX_BASE64_LENGTH } = require('./broker.cjs');

const connectorName = 'xiantao-runtime';
const workspace = z.string().regex(/^[a-f0-9]{64}$/).describe('Opaque handle returned by xiantao_open for the active Notebook.');
const uuid = z.string().regex(/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/);
const name = z.string().min(1).max(255);
const envelope = z.object({ ok: z.boolean(), data: z.unknown().optional(), code: z.string().optional(), message: z.string().optional() }).strict();
const ASYNC_ACTIONS = new Set(['prepare', 'submit', 'collect']);
const MAX_ACTIVE_OPERATIONS = 32;
const MAX_COMPLETED_OPERATIONS = 128;

function actionFingerprint(request) {
  const json = JSON.stringify([request.action, request.options ?? {}], (_, value) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]]));
  });
  return createHash('sha256').update(json).digest('hex');
}

function createOperations(broker) {
  const active = new Map();
  const completed = new Map();

  return function action({ operation_id: operationId, ...request }) {
    if (operationId === undefined) return broker.call('xiantao_action', request);
    if (!ASYNC_ACTIONS.has(request.action)) {
      return { ok: false, code: 'invalid_request', message: 'operation_id is supported for prepare, submit, and collect.' };
    }

    const key = `${request.workspace_id}:${operationId}`;
    const fingerprint = actionFingerprint(request);
    const pending = { ok: true, data: { operation_pending: true, operation_id: operationId } };
    const existing = active.get(key) ?? completed.get(key);
    if (existing) {
      if (existing.fingerprint !== fingerprint) {
        return { ok: false, code: 'operation_conflict', message: 'Retry an operation with the same action and options.' };
      }
      return existing.result ?? pending;
    }
    if (active.size >= MAX_ACTIVE_OPERATIONS) {
      return { ok: false, code: 'operation_capacity', message: 'The connector has too many active operations. Retry after one completes.' };
    }

    active.set(key, { fingerprint });
    // Keep the work alive when a polling response or its MCP request is cancelled. A new
    // connector process can rerun the same action using the adapter's durable checkpoints.
    void Promise.resolve().then(() => broker.call('xiantao_action', request)).catch(() => ({
      ok: false, code: 'adapter_error', message: 'The Xiantao connector operation failed.',
    })).then(result => {
      active.delete(key);
      completed.set(key, { fingerprint, result });
      if (completed.size > MAX_COMPLETED_OPERATIONS) completed.delete(completed.keys().next().value);
    });
    return pending;
  };
}

function createServer(broker) {
  const server = new McpServer({ name: connectorName, version: '1.0.0' });
  const action = createOperations(broker);
  function register(name, description, inputSchema, annotations) {
    server.registerTool(name, { description, inputSchema, outputSchema: envelope, annotations }, async args => {
      const result = await (name === 'xiantao_action' ? action(args) : broker.call(name, args));
      return { content: [{ type: 'text', text: JSON.stringify(result) }], structuredContent: result };
    });
  }

  register('xiantao_status', 'Check the current Xiantao account authorization using the credential bound in Open-Science.',
    z.object({}).strict(), { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true });
  register('xiantao_open', 'Create an isolated local Xiantao workspace. Store its handle in the current Notebook for later calls.',
    z.object({}).strict(), { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false });
  register('xiantao_action', 'Run a Xiantao Skill action in its existing workspace. For prepare, submit, and collect, pass an operation ID and repeat the same request while it is pending. Use staged upload IDs and retain the normal plan and approval flow.',
    z.object({ workspace_id: workspace, action: z.enum(['doctor', 'status', 'catalog', 'inspect', 'cloud', 'plan', 'approve', 'prepare', 'specific_search', 'submit', 'resume', 'collect', 'save_result']),
      options: z.record(z.unknown()).optional(), operation_id: uuid.optional() }).strict(),
    { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true });
  register('xiantao_upload', 'Stage one local input for a Xiantao Notebook workspace. Begin with size and SHA-256, write base64 chunks, then finish to verify or abort a partial transfer.',
    z.object({ workspace_id: workspace, op: z.enum(['begin', 'write', 'finish', 'abort']), upload_id: uuid.optional(),
      name: name.optional(), bytes: z.number().int().positive().max(MAX_FILE_BYTES).optional(),
      sha256: z.string().regex(/^[a-f0-9]{64}$/i).optional(), offset: z.number().int().nonnegative().optional(),
      data: z.string().min(4).max(MAX_BASE64_LENGTH).optional() }).strict(),
    { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false });
  register('xiantao_read', 'Read a bounded chunk from a collected Xiantao artifact or the shareable record.json in this workspace.',
    z.object({ workspace_id: workspace, run_id: uuid, name, offset: z.number().int().nonnegative(),
      size: z.number().int().positive().max(MAX_CHUNK_BYTES) }).strict(),
    { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false });
  return server;
}

async function main(argv = process.argv.slice(2)) {
  if (argv.length !== 2 || argv[0] !== '--state-dir' || !argv[1]) {
    throw new Error('Use connector/server.cjs --state-dir <private directory>.');
  }
  const token = process.env.XIANTAO_AUTH_TOKEN;
  delete process.env.XIANTAO_AUTH_TOKEN;
  const server = createServer(createBroker({ stateDir: argv[1], token }));
  await server.connect(new StdioServerTransport());
}

if (require.main === module) main().catch(() => {
  process.stderr.write('The Xiantao connector could not start. Check its installed package and state directory.\n');
  process.exitCode = 1;
});

module.exports = { createServer };
