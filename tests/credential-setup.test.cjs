'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

const fakeToken = 'fixture-secret-not-a-real-token';
const rotatedToken = 'fixture-rotated-secret-not-a-real-token';
const fakeUrl = 'https://passport.helixlife.cn/auth?fixture=browser-only';
const setupModule = import('../connector/setup.mjs');

function fakeSettings() {
  const credentials = [];
  const servers = [];
  const calls = [];
  const secrets = new Map();
  const bindings = new Map();
  const view = () => ({ customServers: structuredClone(servers) });
  const options = { discovery: true, loseCreateResponse: false };
  const client = {
    async listConnectors() { return view(); },
    async listCredentials() { return { credentials: structuredClone(credentials) }; },
    async createCredential(request) {
      calls.push('createCredential');
      const { secret, ...info } = request;
      const credential = { ...info, id: `credential-${credentials.length + 1}` };
      credentials.push(credential);
      secrets.set(credential.id, secret);
      if (options.loseCreateResponse) throw new Error('The response disappeared after creation.');
      return { createdCredential: structuredClone(credential) };
    },
    async updateCredential(id, request) { calls.push('updateCredential'); secrets.set(id, request.secret); },
    async addConnector(request) {
      calls.push('addConnector');
      const { envCredentialIds, ...info } = request;
      assert.deepEqual(Object.keys(envCredentialIds), ['XIANTAO_AUTH_TOKEN']);
      assert.ok(secrets.has(envCredentialIds.XIANTAO_AUTH_TOKEN));
      servers.push({ ...info, id: 'connector-1', enabled: false, environmentNames: Object.keys(envCredentialIds) });
      bindings.set('connector-1', envCredentialIds.XIANTAO_AUTH_TOKEN);
      return view();
    },
    async updateConnector(id, request) {
      calls.push('updateConnector');
      const { envCredentialIds, ...info } = request;
      assert.ok(secrets.has(envCredentialIds.XIANTAO_AUTH_TOKEN));
      Object.assign(servers.find(item => item.id === id), info, { environmentNames: Object.keys(envCredentialIds) });
      bindings.set(id, envCredentialIds.XIANTAO_AUTH_TOKEN);
      return view();
    },
    async testConnector() { calls.push('testConnector'); return { success: options.discovery, toolCount: 5 }; },
    async setConnectorEnabled(id, enabled) {
      calls.push('setConnectorEnabled');
      servers.find(item => item.id === id).enabled = enabled;
      return view();
    },
  };
  return { credentials, servers, calls, secrets, bindings, options, client };
}

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'xt-credential-setup-tests-'));
  t.after(async () => {
    assert.equal(path.dirname(root), os.tmpdir());
    assert.match(path.basename(root), /^xt-credential-setup-tests-/);
    await fs.rm(root, { recursive: true, force: true });
  });
  const { setup } = await setupModule;
  const settings = fakeSettings();
  const run = overrides => setup({ configRoot: root, client: settings.client, getToken: async () => fakeToken, ...overrides });
  const metadata = () => fs.readFile(path.join(root, 'xiantao-connector/setup.json'), 'utf8');
  return { ...settings, root, run, metadata };
}

test('first successful browser authorization saves a token reference and repeated setup reuses it', async t => {
  const f = await fixture(t);
  const result = await f.run();
  assert.deepEqual(result, { connector: 'xiantao-runtime', credential: 'authorized', tools: 5 });
  const metadata = await f.metadata();
  assert.equal(JSON.parse(metadata).credentialId, 'credential-1');
  assert.ok(!metadata.includes(fakeToken));
  assert.deepEqual(f.calls, ['createCredential', 'addConnector', 'testConnector', 'setConnectorEnabled']);
  const again = await f.run({ getToken: () => assert.fail('The setup must not ask for a new authorization.') });
  assert.equal(again.credential, 'reused');
  assert.deepEqual(f.calls.slice(4), ['updateConnector', 'testConnector']);
  assert.equal(f.credentials.length, 1);
  assert.equal(f.servers.length, 1);
});

test('setup restores the credential ID even when the existing environment name matches, preserving access settings', async t => {
  const f = await fixture(t);
  await f.run();
  f.bindings.set('connector-1', 'another-credential');
  Object.assign(f.servers[0], { enabled: false, autoAllow: true });
  assert.deepEqual(f.servers[0].environmentNames, ['XIANTAO_AUTH_TOKEN']);
  await f.run({ getToken: () => assert.fail('Repairing a binding must reuse the saved credential.') });
  assert.equal(f.bindings.get('connector-1'), 'credential-1');
  assert.equal(f.servers[0].enabled, false);
  assert.equal(f.servers[0].autoAllow, true);
  assert.deepEqual(f.calls.slice(4), ['updateConnector', 'testConnector']);
});

test('failed, cancelled, and timed out renewal preserve the working binding and secret', async t => {
  const f = await fixture(t);
  await f.run();
  const before = await f.metadata();
  const calls = f.calls.slice();
  const failure = ['browser closed', 'authorization timed out', 'aborted'];
  for (const message of failure) {
    await assert.rejects(f.run({ reauthorize: true, getToken: async () => { throw new Error(message); } }), new RegExp(message));
  }
  assert.equal(f.secrets.get('credential-1'), fakeToken);
  assert.equal(await f.metadata(), before);
  assert.deepEqual(f.calls, calls);
});

test('successful renewal changes only the original credential and connector binding', async t => {
  const f = await fixture(t);
  const customData = path.join(f.root, 'custom-data');
  await f.run({ stateDir: customData });
  const refreshed = await f.run({ reauthorize: true, getToken: async () => rotatedToken });
  assert.equal(refreshed.credential, 'authorized');
  assert.equal(f.credentials.length, 1);
  assert.equal(f.servers.length, 1);
  assert.equal(f.secrets.get('credential-1'), rotatedToken);
  assert.equal(f.servers[0].args[2], customData);
  assert.deepEqual(f.calls.slice(4), ['updateCredential', 'updateConnector', 'testConnector']);
  assert.ok(!(await f.metadata()).includes(rotatedToken));
});

test('retries recover a credential whose response disappeared after a successful save', async t => {
  const f = await fixture(t);
  f.options.loseCreateResponse = true;
  await assert.rejects(f.run(), /disappeared/);
  f.options.loseCreateResponse = false;
  const result = await f.run({ getToken: () => assert.fail('The saved credential must be recovered.') });
  assert.equal(result.credential, 'reused');
  assert.equal(f.credentials.length, 1);
  assert.equal(f.servers.length, 1);
  assert.equal(JSON.parse(await f.metadata()).credentialId, f.credentials[0].id);
});

test('an unrelated connector using the reserved name is left unchanged', async t => {
  const f = await fixture(t);
  f.servers.push({ name: 'xiantao-runtime', id: 'foreign-connector', enabled: true });
  await assert.rejects(f.run({ getToken: () => assert.fail('Must not start authorization.') }), /belongs to another setup/);
  assert.deepEqual(f.calls, []);
  await assert.rejects(f.metadata(), { code: 'ENOENT' });
});

test('a failed connector probe leaves its credential available to retry and keeps it disabled', async t => {
  const f = await fixture(t);
  f.options.discovery = false;
  await assert.rejects(f.run(), /could not start the Xiantao connector/);
  assert.equal(f.credentials.length, 1);
  assert.equal(f.servers[0].enabled, false);
  f.options.discovery = true;
  const result = await f.run({ getToken: () => assert.fail('Retrying connector discovery must reuse the token.') });
  assert.equal(result.credential, 'reused');
  assert.equal(f.servers[0].enabled, true);
});

test('native browser flow checks every response and rejects unrelated HTTPS URLs', async () => {
  const { authorize, browserUrl } = await setupModule;
  for (const bad of ['http://agent.helixlife.cn/', 'https://agent.helixlife.cn.attacker.example/', 'https://account:pw@agent.helixlife.cn/', 'https://agent.helixlife.cn:8443/']) {
    assert.throws(() => browserUrl(bad), /outside its accepted HTTPS hosts/);
  }
  let checks = 0;
  let time = 0;
  const opened = [];
  const result = await authorize({ fetchLink: async () => ({ linkUrl: fakeUrl, tokenKey: fakeToken }), launch: async url => opened.push(url),
    verify: async token => { assert.equal(token, fakeToken); return { authorized: ++checks > 1 }; },
    now: () => time, wait: async delay => { time += delay; }, timeoutMs: 100, intervalMs: 10 });
  assert.equal(result, fakeToken);
  assert.deepEqual(opened, [fakeUrl]);
  assert.equal(checks, 2);
});

test('user cancellation and a late response stop browser polling without returning a token', async () => {
  const { authorize } = await setupModule;
  const controller = new AbortController();
  const common = { fetchLink: async () => ({ linkUrl: fakeUrl, tokenKey: fakeToken }), launch: async () => {} };
  await assert.rejects(authorize({ ...common, signal: controller.signal, verify: async () => {
    controller.abort();
    return { authorized: true };
  } }), { name: 'AbortError' });
  let time = 0;
  await assert.rejects(authorize({ ...common, now: () => time, timeoutMs: 10, verify: async () => {
    time = 10;
    return { authorized: true };
  } }), /timed out/);
});
