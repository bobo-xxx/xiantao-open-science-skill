'use strict'

const assert = require('node:assert/strict')
const test = require('node:test')
const fs = require('node:fs/promises')
const path = require('node:path')
const { sandboxPaths, isolatedEnvironment, redact, initialize, verifyIsolation, installSkill, startSandbox, modelSetup, resolveSandboxInstallation } = require('../scripts/sandbox.cjs')

async function fixture(t) {
  const temporaryRoot = path.resolve(__dirname, '..', '.sandbox', 'open-science', 'profile', 'test-temp')
  await fs.mkdir(temporaryRoot, { recursive: true })
  const root = await fs.mkdtemp(path.join(temporaryRoot, 'sandbox-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  return sandboxPaths(root)
}

test('all mutable application paths are inside the project sandbox', () => {
  const paths = sandboxPaths(path.resolve('sample-project'))
  for (const key of ['profile', 'installations', 'electronProfile', 'dataRoot', 'skillTarget']) {
    assert.ok(paths[key].startsWith(`${paths.sandbox}${path.sep}`))
  }
})

test('child environment removes inherited roots and model credentials', () => {
  const paths = sandboxPaths(path.resolve('sample-project'))
  const source = {
    PATH: 'existing-path',
    OPEN_SCIENCE_CONFIG_ROOT: 'production',
    OPEN_SCIENCE_E2E_STORAGE_ROOT: 'production-e2e',
    OPEN_SCIENCE_INSTALLATION_STATE_ROOT: 'production-installations',
    OPEN_SCIENCE_CREDENTIAL_INVENTORY_PATH: 'production-inventory',
    CODEX_HOME: 'production-codex',
    CODEX_API_KEY: 'private-key',
    OPENAI_API_KEY: 'private-key',
    DEEPSEEK_API_KEY: 'private-key',
    ZHIPUAI_API_KEY: 'private-key',
    ANTHROPIC_AUTH_TOKEN: 'private-token',
    NODE_OPTIONS: '--require external-loader.cjs',
    NPM_CONFIG_CACHE: 'external-npm-cache',
    ELECTRON_RUN_AS_NODE: '1',
    HTTPS_PROXY: 'http://inherited-proxy:1000'
  }
  const environment = isolatedEnvironment(paths, source)
  assert.equal(environment.PATH, source.PATH)
  assert.equal(environment.OPEN_SCIENCE_CONFIG_ROOT, paths.profile)
  assert.equal(environment.OPEN_SCIENCE_INSTALLATION_STATE_ROOT, paths.installations)
  assert.equal(environment.OPEN_SCIENCE_USER_DATA, paths.electronProfile)
  assert.equal(environment.OPEN_SCIENCE_WEB_PORT, '0')
  assert.equal(environment.OPEN_SCIENCE_E2E_STORAGE_ROOT, undefined)
  assert.equal(environment.OPEN_SCIENCE_CREDENTIAL_INVENTORY_PATH, undefined)
  assert.equal(environment.CODEX_HOME, undefined)
  assert.equal(environment.CODEX_API_KEY, undefined)
  assert.equal(environment.OPENAI_API_KEY, undefined)
  assert.equal(environment.DEEPSEEK_API_KEY, undefined)
  assert.equal(environment.ZHIPUAI_API_KEY, undefined)
  assert.equal(environment.ANTHROPIC_AUTH_TOKEN, undefined)
  assert.equal(environment.ELECTRON_RUN_AS_NODE, undefined)
  assert.equal(environment.NODE_OPTIONS, undefined)
  assert.equal(environment.NPM_CONFIG_CACHE, path.join(paths.profile, 'npm-cache'))
  assert.equal(environment.HTTPS_PROXY, 'http://127.0.0.1:7890')
  assert.equal(environment.USERPROFILE, path.join(paths.profile, 'home'))
  assert.equal(source.OPEN_SCIENCE_CONFIG_ROOT, 'production')
})

test('ordinary output redacts nested credentials and authenticated links', () => {
  const output = redact({
    port: 45123,
    token: 'private-token',
    nested: { apiKey: 'private-key', text: 'Bearer abc.def.ghi' },
    url: 'http://127.0.0.1:45123/?token=private-token',
    message: 'XT_TOKEN=private-value'
  })
  assert.equal(output.port, 45123)
  assert.equal(output.token, '[REDACTED]')
  assert.equal(output.nested.apiKey, '[REDACTED]')
  assert.equal(output.nested.text, 'Bearer [REDACTED]')
  assert.equal(output.url, 'http://127.0.0.1:45123/?token=[REDACTED]')
  assert.equal(output.message, 'XT_TOKEN=[REDACTED]')
  assert.ok(!JSON.stringify(output).includes('private-'))
})

test('initialization creates independent state directories', async (t) => {
  const paths = await fixture(t)
  await initialize(paths)
  for (const directory of [paths.profile, paths.installations, paths.electronProfile]) {
    assert.ok((await fs.stat(directory)).isDirectory())
  }
})

test('initialization rejects an existing sandbox link outside the project', async (t) => {
  const paths = await fixture(t)
  const external = path.join(path.dirname(paths.root), `${path.basename(paths.root)}-external`)
  await fs.mkdir(external)
  t.after(() => fs.rm(external, { recursive: true, force: true }))
  await fs.mkdir(path.dirname(paths.sandbox), { recursive: true })
  await fs.symlink(external, paths.sandbox, process.platform === 'win32' ? 'junction' : 'dir')
  await assert.rejects(initialize(paths), /outside this project/)
  assert.deepEqual(await fs.readdir(external), [])
})

test('isolation verification rejects another profile and an external data root', async (t) => {
  const paths = await fixture(t)
  await initialize(paths)
  await fs.writeFile(path.join(paths.profile, 'settings.json'), '{}')
  await assert.rejects(verifyIsolation(paths, { configRoot: 'elsewhere', port: 45123 }), /configuration root/)
  const state = { configRoot: paths.profile, port: 45123, pid: 1234, appVersion: '1.2.1' }
  const result = await verifyIsolation(paths, state)
  assert.equal(result.dataRoot, paths.dataRoot)
  assert.equal(result.port, 45123)
  assert.equal(result.productionProfileDifferent, true)
  await fs.writeFile(path.join(paths.profile, 'settings.json'), JSON.stringify({ dataRoot: path.resolve('outside') }))
  await assert.rejects(verifyIsolation(paths, state), /data root/)
})

test('skill install copies support files and writes the project dependency root', async (t) => {
  const paths = await fixture(t)
  await fs.mkdir(path.join(paths.skillSource, 'scripts'), { recursive: true })
  await fs.mkdir(path.join(paths.skillSource, 'node_modules'), { recursive: true })
  await fs.writeFile(path.join(paths.skillSource, 'SKILL.md'), '---\nname: xiantao\ndescription: Test\n---\n')
  await fs.writeFile(path.join(paths.skillSource, 'scripts', 'adapter.cjs'), 'module.exports = {}\n')
  await fs.writeFile(path.join(paths.skillSource, 'node_modules', 'ignored'), 'ignored')
  const result = await installSkill(paths)
  assert.equal(result.id, 'personal-xiantao')
  assert.equal(await fs.readFile(path.join(paths.skillTarget, 'scripts', 'adapter.cjs'), 'utf8'), 'module.exports = {}\n')
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(paths.skillTarget, 'runtime-root.json'), 'utf8')), { root: paths.root })
  await assert.rejects(fs.access(path.join(paths.skillTarget, 'node_modules')))
  await fs.writeFile(path.join(paths.skillSource, 'scripts', 'adapter.cjs'), 'module.exports = { updated: true }\n')
  await installSkill(paths)
  assert.equal(await fs.readFile(path.join(paths.skillTarget, 'scripts', 'adapter.cjs'), 'utf8'), 'module.exports = { updated: true }\n')
  assert.deepEqual(await fs.readdir(path.dirname(paths.skillTarget)), ['xiantao'])
})

test('missing skill does not create an incomplete installation', async (t) => {
  const paths = await fixture(t)
  await assert.rejects(installSkill(paths), { code: 'ENOENT' })
  await assert.rejects(fs.access(paths.skillTarget))
})

test('first-start timeout observes the accepted service before reusing it', async () => {
  const calls = []
  const run = async (_paths, _installation, args) => {
    calls.push(args[0])
    if (calls.length === 1) throw new Error('Open-Science did not become healthy within 30s.')
    if (calls.length === 2) return JSON.stringify({ running: false })
    if (calls.length === 3) return JSON.stringify({ running: true, port: 45123 })
    return JSON.stringify({ result: 'already-running', port: 45123 })
  }
  const result = await startSandbox({}, {}, run, async () => {})
  assert.equal(result.port, 45123)
  assert.deepEqual(calls, ['start', 'status', 'status', 'start'])
})

test('model setup opens the isolated UI without choosing a provider or starting device login', async () => {
  const paths = sandboxPaths(path.resolve('sample-project'))
  const installation = { cli: 'installed-cli' }
  const calls = []
  const run = async (actualPaths, actualInstallation, args) => {
    calls.push({ actualPaths, actualInstallation, args })
    return 'http://127.0.0.1:45123/?token=local-access'
  }
  const result = await modelSetup(paths, installation, run)
  assert.equal(result, 'http://127.0.0.1:45123/?token=local-access')
  assert.deepEqual(calls, [{ actualPaths: paths, actualInstallation: installation, args: ['url'] }])
})

test('a verified compatibility backend runs from its sandbox copy', async t => {
  const paths = await fixture(t)
  await initialize(paths)
  const original = path.join(paths.root, 'installed')
  const copied = path.join(paths.root, '.sandbox', 'backend')
  for (const directory of [original, copied]) {
    await fs.mkdir(path.join(directory, 'out', 'backend'), { recursive: true })
  }
  const installedEntry = path.join(original, 'out', 'backend', 'index.cjs')
  const copiedEntry = path.join(copied, 'out', 'backend', 'index.cjs')
  await fs.writeFile(installedEntry, 'original backend')
  await fs.writeFile(copiedEntry, 'compatibility backend')
  const hash = value => require('node:crypto').createHash('sha256').update(value).digest('hex')
  await fs.writeFile(path.join(paths.sandbox, 'backend-override.json'), JSON.stringify({
    backendRoot: copied,
    installedBackendSha256: hash('original backend'),
    patchedBackendSha256: hash('compatibility backend')
  }))
  const installed = { node: 'installed-node', cli: path.join(original, 'cli.mjs'), manifest: path.join(original, 'package.json') }
  const resolved = await resolveSandboxInstallation(paths, installed)
  assert.equal(resolved.node, installed.node)
  assert.equal(resolved.cli, path.join(copied, 'cli.mjs'))
  assert.equal(resolved.manifest, path.join(copied, 'package.json'))
  await fs.writeFile(copiedEntry, 'unexpected edit')
  await assert.rejects(resolveSandboxInstallation(paths, installed), /differs from its verified patch/)
  await fs.writeFile(installedEntry, 'updated installed backend')
  assert.deepEqual(await resolveSandboxInstallation(paths, installed), installed)
})

test('an ordinary sandbox uses the installed backend', async t => {
  const paths = await fixture(t)
  const installed = { cli: 'installed-cli' }
  assert.equal(await resolveSandboxInstallation(paths, installed), installed)
})

test('a compatibility backend outside the sandbox is rejected', async t => {
  const paths = await fixture(t)
  await initialize(paths)
  await fs.writeFile(path.join(paths.sandbox, 'backend-override.json'), JSON.stringify({ backendRoot: paths.root }))
  await assert.rejects(resolveSandboxInstallation(paths, {}), /inside this project/)
})
