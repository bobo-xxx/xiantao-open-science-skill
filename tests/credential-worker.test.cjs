'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { createCredentialRemote, createAdapter } = require('../skills/xiantao/scripts/adapter.cjs');

const TEST_TOKEN = 'worker-test-synthetic-credential';
const EXPIRED_TOKEN = 'worker-test-synthetic-expired';

async function fixture(t) {
  const parent = path.resolve(__dirname, '..', '.sandbox', 'credential-worker-tests');
  await fs.mkdir(parent, { recursive: true });
  const root = await fs.mkdtemp(path.join(parent, 'case-'));
  assert.ok(path.resolve(root).startsWith(`${parent}${path.sep}`));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const vendor = path.join(root, 'vendor', 'xiantao');
  const libs = path.join(vendor, 'dist', 'lib');
  await fs.mkdir(libs, { recursive: true });
  await fs.writeFile(path.join(vendor, 'package.json'), JSON.stringify({ version: '0.1.42', type: 'module' }));
  const sources = {
    'storage.js': `export function loadToken() { throw new Error('Native credential storage was queried'); }`,
    'auth.js': `export function getAuthContext(profile, token) {
      if (!token || process.env.XIANTAO_AUTH_TOKEN) throw new Error('Explicit scoped credential required');
      return { profile, token };
    }`,
    'config.js': `export const resolveCheckTokenEndpoint = () => 'https://credential-worker.test/check';`,
    'http.js': `export function requestJson(url, input, { allowErrorPayload }) {
      const token = new URL(url).searchParams.get('token_key');
      if (!token || input.headers.Authorization !== 'Bearer ' + token) throw new Error('Missing credential');
      const success = token === ${JSON.stringify(TEST_TOKEN)};
      const payload = success ? {success} : {success, message: 'Expired credential ' + token};
      allowErrorPayload(payload, {status: success ? 200 : 403});
      return payload;
    }`,
    'xiantao.js': '',
    'xiantao-plot.js': '',
    'tool-inputs.js': '',
    'history.js': `export function fetchXiantaoHistoryRecords({token}) {
      return {records: [{fuid: 'synthetic-' + token, status: 'complete'}], currentPage:1, lastPage:1};
    }`,
  };
  await Promise.all(Object.entries(sources).map(([file, source]) => fs.writeFile(path.join(libs, file), source)));
  return root;
}

test('connector worker uses the explicit credential and keeps it out of results and native token files', async t => {
  const root = await fixture(t);
  const remote = createCredentialRemote(root, TEST_TOKEN);
  assert.deepEqual(await remote('status', {}), { authorized: true, reason: null });
  const history = await remote('history', {});
  assert.equal(history[0].fuid, 'synthetic-[credential redacted]');
  await assert.rejects(remote('login', {}), /local Xiantao connector setup/);
  await assert.rejects(fs.lstat(path.join(root, '.sandbox', 'xiantao-home', '.config', 'helixlife', 'user-access-token.txt')),
    { code: 'ENOENT' });
  await assert.rejects(createAdapter({ root }).runAction('status'), /Native credential storage was queried/);
});

test('credential status redacts reflected secrets on expiry and fails closed when the binding is empty', async t => {
  const root = await fixture(t);
  const expired = await createCredentialRemote(root, EXPIRED_TOKEN)('status', {});
  assert.equal(expired.reason, 'expired_token');
  assert.ok(!JSON.stringify(expired).includes(EXPIRED_TOKEN));
  const unbound = createCredentialRemote(root);
  assert.deepEqual(await unbound('status', {}), { authorized: false, reason: 'missing_token' });
  await assert.rejects(unbound('history', {}), /no bound Xiantao credential/);
});
