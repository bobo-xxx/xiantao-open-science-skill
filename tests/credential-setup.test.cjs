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
  const options = { discovery: true, loseCreateResponse: false, loseUpdateResponse: false, newServerEnabled: false };
  const client = {
    async listConnectors() { return view(); },
    async listCredentials() {
      return { credentials: credentials.map(credential => ({
        ...credential, consumerNames: servers.filter(server => bindings.get(server.id) === credential.id)
          .map(server => server.displayName),
      })) };
    },
    async createCredential(request) {
      calls.push('createCredential');
      const { secret, ...info } = request;
      const credential = { ...info, id: `credential-${credentials.length + 1}` };
      credentials.push(credential);
      secrets.set(credential.id, secret);
      if (options.loseCreateResponse) throw new Error('The response disappeared after creation.');
      return { createdCredential: structuredClone(credential) };
    },
    async updateCredential(id, request) {
      calls.push('updateCredential');
      if (request.secret !== undefined) secrets.set(id, request.secret);
      if (request.displayName !== undefined) credentials.find(item => item.id === id).displayName = request.displayName;
      return client.listCredentials();
    },
    async addConnector(request) {
      calls.push('addConnector');
      const { envCredentialIds, ...info } = request;
      assert.deepEqual(Object.keys(envCredentialIds), ['XIANTAO_AUTH_TOKEN']);
      assert.ok(secrets.has(envCredentialIds.XIANTAO_AUTH_TOKEN));
      servers.push({ ...info, id: 'connector-1', enabled: options.newServerEnabled, hasEnv: true, environmentNames: Object.keys(envCredentialIds) });
      bindings.set('connector-1', envCredentialIds.XIANTAO_AUTH_TOKEN);
      return view();
    },
    async updateConnector(id, request) {
      calls.push('updateConnector');
      const { envCredentialIds, ...info } = request;
      const target = servers.find(item => item.id === id);
      Object.assign(target, info);
      if (envCredentialIds) {
        assert.ok(secrets.has(envCredentialIds.XIANTAO_AUTH_TOKEN));
        target.environmentNames = Object.keys(envCredentialIds);
        bindings.set(id, envCredentialIds.XIANTAO_AUTH_TOKEN);
      } else bindings.delete(id);
      if (options.loseUpdateResponse) throw new Error('The update response disappeared.');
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
  assert.equal(f.servers[0].displayName, 'Xiantao Academic');
  assert.equal(f.credentials[0].displayName, 'Xiantao Academic');
  assert.equal(f.servers[0].name, 'xiantao-runtime');
  assert.equal(JSON.parse(metadata).connectorId, f.servers[0].id);
  assert.ok(!f.servers[0].description.includes(JSON.parse(metadata).bindingId));
  assert.deepEqual(f.calls, ['createCredential', 'updateCredential', 'addConnector', 'testConnector', 'setConnectorEnabled']);
  const again = await f.run({ getToken: () => assert.fail('The setup must not ask for a new authorization.') });
  assert.equal(again.credential, 'reused');
  assert.deepEqual(f.calls.slice(5), ['testConnector']);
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
  assert.deepEqual(f.calls.slice(5), ['updateConnector', 'testConnector']);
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
  assert.deepEqual(f.calls.slice(5), ['updateCredential', 'testConnector']);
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
  assert.equal(f.credentials[0].displayName, 'Xiantao Academic');
  assert.equal(f.servers.length, 1);
  assert.equal(JSON.parse(await f.metadata()).credentialId, f.credentials[0].id);
});

test('upgrades both legacy labels in place without changing any credential value or routing ID', async t => {
  const f = await fixture(t);
  await f.run();
  const old = JSON.parse(await f.metadata());
  delete old.connectorId;
  await fs.writeFile(path.join(f.root, 'xiantao-connector/setup.json'), JSON.stringify(old));
  f.servers[0].displayName = 'Xiantao Runtime';
  f.servers[0].description = 'Xiantao Skill runtime managed by local setup (' + old.bindingId + ').';
  f.credentials[0].displayName = 'Xiantao authorization (' + old.bindingId + ')';
  const original = structuredClone(f.servers[0]);
  const noLogin = () => assert.fail('Renaming cannot request a new login.');
  f.calls.length = 0;
  assert.equal((await f.run({ getToken: noLogin })).credential, 'reused');
  assert.deepEqual(f.servers, [{ ...original, displayName: 'Xiantao Academic',
    description: 'Connects the Xiantao Skill to Xiantao Academic.' }]);
  assert.equal(f.credentials[0].displayName, 'Xiantao Academic');
  assert.equal(f.secrets.get(old.credentialId), fakeToken);
  assert.equal(f.bindings.get(original.id), old.credentialId);
  assert.deepEqual(JSON.parse(await f.metadata()), { ...old, connectorId: original.id });
  await f.run({ getToken: noLogin });
  assert.deepEqual(f.calls, ['updateCredential', 'updateConnector', 'testConnector', 'testConnector']);
});

test('a pre-existing credential with the same product name is never adopted', async t => {
  const f = await fixture(t);
  f.credentials.push({ id: 'unrelated', displayName: 'Xiantao Academic', kind: 'token' });
  await f.run();
  assert.equal(f.bindings.get('connector-1'), 'credential-2');
  assert.equal(f.credentials[0].displayName, 'Xiantao Academic');
  assert.ok(!f.secrets.has('unrelated'));
});

test('a retry after a lost rename response uses the saved ID and preserves custom labels', async t => {
  const f = await fixture(t);
  const rename = f.client.updateCredential;
  f.client.updateCredential = async (...args) => { await rename(...args); throw new Error('lost rename'); };
  await assert.rejects(f.run(), /lost rename/);
  const noLogin = () => assert.fail('Must use the recorded credential.');
  assert.equal((await f.run({ getToken: noLogin })).credential, 'reused');
  f.servers[0].displayName = 'My connection';
  f.credentials[0].displayName = 'Personal account';
  await f.run({ getToken: noLogin });
  assert.equal(f.servers[0].displayName, 'My connection');
  assert.equal(f.credentials[0].displayName, 'Personal account');
  assert.equal(f.credentials.length, 1);
  f.servers[0].id = 'replacement';
  await assert.rejects(f.run({ getToken: noLogin }), /belongs to another setup/);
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

async function installed(t) {
  const f = await fixture(t);
  await f.run({ node: 'previous-node', server: path.join(f.root, 'original bundle', 'server.cjs') });
  Object.assign(f.servers[0], { hasEnv: true, autoAllow: false });
  f.calls.length = 0;
  return f;
}

const migrate = { migrateRuntime: true, node: 'bundled-node',
  getToken: () => assert.fail('Migration must never start authorization.') };

test('runtime-only migration changes just the command and preserves previous data and access on rerun', async t => {
  const f = await installed(t);
  const original = structuredClone(f.servers[0]);
  const metadata = await f.metadata();
  const update = f.client.updateConnector;
  f.client.updateConnector = (id, request) => {
    assert.deepEqual(request.envCredentialIds, { XIANTAO_AUTH_TOKEN: 'credential-1' });
    assert.ok(!('env' in request));
    return update(id, request);
  };
  const result = await f.run(migrate);
  assert.equal(result.credential, 'reused');
  assert.deepEqual(f.servers, [{ ...original, command: migrate.node }]);
  assert.equal(f.bindings.get(original.id), 'credential-1');
  assert.equal(await f.metadata(), metadata);
  await f.run(migrate);
  assert.deepEqual(f.calls, ['updateConnector', 'testConnector', 'testConnector']);
});

test('migration rejects missing or unbound credentials without modifying the existing connector', async t => {
  const f = await installed(t);
  f.bindings.clear();
  await assert.rejects(f.run(migrate), /existing, bound/);
  f.credentials.length = 0;
  await assert.rejects(f.run(migrate), /existing, bound/);
  assert.deepEqual(f.calls, []);
});

test('matching display names cannot identify the credential consumer during migration', async t => {
  const f = await installed(t);
  f.servers.push({ name: 'another-runtime', displayName: f.servers[0].displayName, id: 'other' });
  await assert.rejects(f.run(migrate), /existing, bound/);
  assert.deepEqual(f.calls, []);
  await f.run({ node: 'new' });
  assert.deepEqual(f.calls, ['updateConnector', 'testConnector']);
  assert.equal(f.bindings.get('connector-1'), 'credential-1');
});

test('successful tool discovery with a lost credential reference triggers rollback and rebinding', async t => {
  const f = await installed(t);
  const original = structuredClone(f.servers);
  const update = f.client.updateConnector;
  f.client.updateConnector = async (id, config) => {
    const result = await update(id, config);
    if (config.command === migrate.node) f.bindings.delete(id);
    return result;
  };
  await assert.rejects(f.run(migrate), /were restored/);
  assert.deepEqual(f.servers, original);
  assert.equal(f.bindings.get('connector-1'), 'credential-1');
  assert.equal(f.calls.filter(call => call === 'updateConnector').length, 2);
});

for (const failure of ['rejected', 'timeout', 'partial tools', 'lost response']) {
  test('restores the previous connector launch and credential after ' + failure, async t => {
    const f = await installed(t);
    const original = structuredClone(f.servers);
    const metadata = await f.metadata();
    f.options.loseUpdateResponse = failure === 'lost response';
    f.client.testConnector = async () => {
      if (failure === 'timeout') throw new Error('timeout');
      return { success: failure !== 'rejected', toolCount: failure === 'partial tools' ? 2 : 5 };
    };
    await assert.rejects(f.run(failure === 'rejected' ? { node: 'changed', server: 'moved.cjs' } : migrate), /were restored/);
    assert.deepEqual(f.servers, original);
    assert.equal(f.secrets.get('credential-1'), fakeToken);
    assert.equal(f.bindings.get('connector-1'), 'credential-1');
    assert.equal(await f.metadata(), metadata);
  });
}

test('a concurrent launch edit is never overwritten during rollback', async t => {
  const f = await installed(t);
  f.client.testConnector = async () => {
    f.servers[0].command = 'external-edit';
    throw new Error('timeout');
  };
  await assert.rejects(f.run(migrate), /Could not confirm the current/);
  assert.equal(f.servers[0].command, 'external-edit');
  assert.deepEqual(f.calls, ['updateConnector']);
});

test('failed discovery disables only a newly created, initially enabled connector', async t => {
  const f = await fixture(t);
  f.options.newServerEnabled = true;
  f.options.discovery = false;
  await assert.rejects(f.run(), /could not start/);
  assert.equal(f.servers[0].enabled, false);
  f.options.discovery = true;
  await f.run();
  assert.equal(f.servers[0].enabled, true);
});

test('a lost add response keeps the initial discovery guard when setup resumes', async t => {
  const f = await fixture(t);
  f.options.newServerEnabled = true;
  const add = f.client.addConnector;
  f.client.addConnector = async request => { await add(request); throw new Error('lost add response'); };
  await assert.rejects(f.run(), /lost add response/);
  f.options.discovery = false;
  await assert.rejects(f.run(), /could not start/);
  assert.equal(f.servers[0].enabled, false);
  assert.equal(f.servers.length, 1);
  f.options.discovery = true;
  assert.equal((await f.run()).credential, 'reused');
  assert.equal(f.servers[0].enabled, true);
});
