#!/usr/bin/env node
'use strict'

const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const { createHash, randomUUID } = require('node:crypto')
const { execFile } = require('node:child_process')
const { promisify } = require('node:util')

const execFileAsync = promisify(execFile)
const INSTALLATION_ROOT = 'C:\\Users\\huangbc\\AppData\\Local\\Programs\\open-science'
const ACTIONS = new Set(['init', 'start', 'status', 'stop', 'install-skill', 'doctor', 'model-setup', 'model-login', 'url'])

function sandboxPaths(root = path.resolve(__dirname, '..')) {
  const sandbox = path.join(root, '.sandbox', 'open-science')
  return {
    root,
    sandbox,
    profile: path.join(sandbox, 'profile'),
    installations: path.join(sandbox, 'installations'),
    electronProfile: path.join(sandbox, 'electron-profile'),
    dataRoot: path.join(sandbox, 'profile', 'Open-Science'),
    skillSource: path.join(root, 'skills', 'xiantao'),
    skillTarget: path.join(sandbox, 'profile', 'skills', 'personal', 'xiantao')
  }
}

function installationPaths(root = INSTALLATION_ROOT) {
  return {
    root,
    node: path.join(root, 'resources', 'node-runtime', 'node.exe'),
    cli: path.join(root, 'resources', 'backend', 'cli.mjs'),
    manifest: path.join(root, 'resources', 'backend', 'package.json')
  }
}

async function resolveSandboxInstallation(paths, installation = installationPaths()) {
  let override
  try {
    override = await readJson(path.join(paths.sandbox, 'backend-override.json'))
  } catch (error) {
    if (error.code === 'ENOENT') return installation
    throw error
  }
  const backendRoot = path.resolve(override.backendRoot || '')
  const ownedRoot = path.join(paths.root, '.sandbox')
  if (!isInside(ownedRoot, backendRoot) || !isInside(await fs.realpath(ownedRoot), await fs.realpath(backendRoot))) {
    throw new Error('The compatibility backend must be inside this project’s sandbox.')
  }
  const hashFile = async file => createHash('sha256').update(await fs.readFile(file)).digest('hex')
  const installedEntry = path.join(path.dirname(installation.cli), 'out', 'backend', 'index.cjs')
  if (await hashFile(installedEntry) !== override.installedBackendSha256) return installation
  const patchedEntry = path.join(backendRoot, 'out', 'backend', 'index.cjs')
  if (await hashFile(patchedEntry) !== override.patchedBackendSha256) {
    throw new Error('The compatibility backend differs from its verified patch. Rebuild the sandbox copy.')
  }
  return {
    ...installation,
    cli: path.join(backendRoot, 'cli.mjs'),
    manifest: path.join(backendRoot, 'package.json')
  }
}

function isInside(parent, candidate) {
  const relative = path.relative(path.resolve(parent), path.resolve(candidate))
  return relative === '' || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`))
}

function assertOwnedPath(paths, candidate) {
  if (path.resolve(candidate) === path.resolve(paths.sandbox) || !isInside(paths.sandbox, candidate)) {
    throw new Error('The target must be a child of this project’s Open-Science sandbox.')
  }
}

function isolatedEnvironment(paths, source = process.env) {
  const environment = { ...source }
  for (const key of Object.keys(environment)) {
    if (/^OPEN_SCIENCE_/i.test(key) || /^npm_config_/i.test(key) || /(?:^|_)(?:API_KEY|AUTH_TOKEN)$/i.test(key) || /^(ELECTRON_RUN_AS_NODE|NODE_OPTIONS|NODE_PATH|CODEX_HOME|CODEX_PATH|CODEX_CONFIG|XT_TOKEN|XIANTAO_TOKEN|DEFAULT_AUTH_REQUEST|MODEL_PROVIDER)$/i.test(key)) {
      delete environment[key]
    }
  }
  const home = path.join(paths.profile, 'home')
  Object.assign(environment, {
    OPEN_SCIENCE_CONFIG_ROOT: paths.profile,
    OPEN_SCIENCE_INSTALLATION_STATE_ROOT: paths.installations,
    OPEN_SCIENCE_USER_DATA: paths.electronProfile,
    OPEN_SCIENCE_WEB_PORT: '0',
    HOME: home,
    USERPROFILE: home,
    APPDATA: path.join(home, 'AppData', 'Roaming'),
    LOCALAPPDATA: path.join(home, 'AppData', 'Local'),
    XDG_CONFIG_HOME: path.join(home, '.config'),
    XDG_CACHE_HOME: path.join(home, '.cache'),
    XDG_DATA_HOME: path.join(home, '.local', 'share'),
    XDG_STATE_HOME: path.join(home, '.local', 'state'),
    TEMP: path.join(paths.profile, 'tmp'),
    TMP: path.join(paths.profile, 'tmp'),
    NPM_CONFIG_PREFIX: path.join(paths.profile, 'npm'),
    NPM_CONFIG_CACHE: path.join(paths.profile, 'npm-cache'),
    HTTP_PROXY: 'http://127.0.0.1:7890',
    HTTPS_PROXY: 'http://127.0.0.1:7890',
    ALL_PROXY: 'http://127.0.0.1:7890',
    http_proxy: 'http://127.0.0.1:7890',
    https_proxy: 'http://127.0.0.1:7890',
    all_proxy: 'http://127.0.0.1:7890',
    NO_PROXY: 'localhost,127.0.0.1,::1',
    no_proxy: 'localhost,127.0.0.1,::1',
    NO_COLOR: '1'
  })
  return environment
}

function redactText(value) {
  return String(value)
    .replace(/([?&](?:token|access_token|refresh_token|api_key|key|code)=)[^\s&#"']+/gi, '$1[REDACTED]')
    .replace(/\b(Bearer\s+)[A-Za-z0-9._~+\/-]+/gi, '$1[REDACTED]')
    .replace(/\b((?:XT_TOKEN|API_KEY|OPENAI_API_KEY|ACCESS_TOKEN|REFRESH_TOKEN)\s*[=:]\s*)[^\s,"']+/gi, '$1[REDACTED]')
    .replace(/\bsk-[A-Za-z0-9_-]{12,}/g, '[REDACTED]')
}

function redact(value) {
  if (Array.isArray(value)) return value.map(redact)
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [
      key,
      /token|secret|password|api.?key|authorization|cookie|device.?code|user.?code/i.test(key)
        ? '[REDACTED]'
        : redact(item)
    ]))
  }
  return typeof value === 'string' ? redactText(value) : value
}

async function readJson(file) {
  return JSON.parse(await fs.readFile(file, 'utf8'))
}

async function initialize(paths) {
  const productionProfile = path.join(os.homedir(), '.open-science')
  if (isInside(productionProfile, paths.sandbox) || isInside(paths.sandbox, productionProfile)) {
    throw new Error('The sandbox overlaps the production Open-Science profile.')
  }
  let existingAncestor = paths.sandbox
  while (true) {
    try {
      await fs.lstat(existingAncestor)
      break
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
      existingAncestor = path.dirname(existingAncestor)
    }
  }
  if (!isInside(await fs.realpath(paths.root), await fs.realpath(existingAncestor))) {
    throw new Error('The sandbox root resolves outside this project.')
  }
  for (const directory of [paths.profile, paths.installations, paths.electronProfile, path.join(paths.profile, 'tmp')]) {
    assertOwnedPath(paths, directory)
    await fs.mkdir(directory, { recursive: true })
    const resolved = await fs.realpath(directory)
    if (!isInside(await fs.realpath(paths.sandbox), resolved)) {
      throw new Error('A sandbox directory resolves outside its owned root.')
    }
  }
  return { profile: paths.profile, installations: paths.installations, electronProfile: paths.electronProfile }
}

async function installationInfo(installation) {
  await Promise.all([fs.access(installation.node), fs.access(installation.cli)])
  const manifest = await readJson(installation.manifest)
  const result = await execFileAsync(installation.node, ['--version'], { windowsHide: true })
  return { version: manifest.version, nodeVersion: result.stdout.trim(), nodePath: installation.node, cliPath: installation.cli }
}

async function executeCli(paths, installation, args) {
  try {
    const result = await execFileAsync(installation.node, [installation.cli, ...args, '--profile', paths.profile], {
      cwd: paths.root,
      env: isolatedEnvironment(paths),
      windowsHide: true,
      timeout: 720_000,
      maxBuffer: 16 * 1024 * 1024
    })
    return result.stdout.trim()
  } catch (error) {
    if (['status', 'doctor'].includes(args[0]) && error.stdout) {
      try {
        JSON.parse(error.stdout)
        if (args[0] === 'doctor') process.exitCode = Number.isInteger(error.code) ? error.code : 1
        return error.stdout.trim()
      } catch {
        // Invalid structured output follows the ordinary sanitized error path.
      }
    }
    let message = error.stderr || error.stdout || error.message
    for (const line of String(error.stderr || '').trim().split(/\r?\n/).reverse()) {
      try {
        const structured = JSON.parse(line)
        if (structured.error?.message) {
          message = structured.error.message
          break
        }
      } catch {
        // Node may emit a warning before the CLI's structured error.
      }
    }
    const failure = new Error(redactText(message))
    failure.exitCode = Number.isInteger(error.code) ? error.code : 1
    throw failure
  }
}

async function startSandbox(paths, installation, run = executeCli, wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))) {
  const args = ['start', '--port', '0', '--no-open', '--json']
  try {
    return JSON.parse(await run(paths, installation, args))
  } catch (error) {
    if (!error.message.includes('did not become healthy within')) throw error
  }
  // First-run migrations can exceed the installed CLI's 30-second wait. Observe that accepted startup.
  for (let attempt = 0; attempt < 60; attempt += 1) {
    await wait(2000)
    const state = JSON.parse(await run(paths, installation, ['status', '--json']))
    if (state.running === true) return JSON.parse(await run(paths, installation, args))
  }
  throw new Error('The sandbox service is still unavailable after the extended first-start wait. Inspect this profile’s startup logs.')
}

async function verifyIsolation(paths, state) {
  if (path.resolve(state.configRoot || '') !== path.resolve(paths.profile)) {
    throw new Error('The service reported a different configuration root.')
  }
  if (!Number.isInteger(state.port) || state.port < 1 || state.port > 65535) {
    throw new Error('The service did not report an allocated port.')
  }
  const settings = await readJson(path.join(paths.profile, 'settings.json'))
  const dataRoot = settings.dataRoot || paths.dataRoot
  if (!isInside(paths.sandbox, dataRoot)) throw new Error('The service data root is outside the sandbox.')
  return {
    running: state.running !== false,
    pid: state.pid,
    port: state.port,
    version: state.appVersion,
    profile: paths.profile,
    dataRoot,
    installations: paths.installations,
    electronProfile: paths.electronProfile,
    host: '127.0.0.1',
    productionProfileDifferent: true
  }
}

async function installSkill(paths) {
  await fs.access(path.join(paths.skillSource, 'SKILL.md'))
  await initialize(paths)
  const parent = path.dirname(paths.skillTarget)
  await fs.mkdir(parent, { recursive: true })
  if (!isInside(await fs.realpath(paths.profile), await fs.realpath(parent))) {
    throw new Error('The Skill destination resolves outside the test profile.')
  }
  const staging = `${paths.skillTarget}.staging-${randomUUID()}`
  const backup = `${paths.skillTarget}.backup-${randomUUID()}`
  for (const target of [paths.skillTarget, staging, backup]) assertOwnedPath(paths, target)
  let previousMoved = false
  try {
    await fs.cp(paths.skillSource, staging, {
      recursive: true,
      filter: async (source) => {
        if (path.basename(source) === 'node_modules') return false
        if ((await fs.lstat(source)).isSymbolicLink()) throw new Error('Skill packages must contain regular files and directories.')
        return true
      }
    })
    await fs.writeFile(path.join(staging, 'runtime-root.json'), `${JSON.stringify({ root: paths.root }, null, 2)}\n`, 'utf8')
    try {
      await fs.rename(paths.skillTarget, backup)
      previousMoved = true
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
    await fs.rename(staging, paths.skillTarget)
  } catch (error) {
    if (previousMoved) await fs.rename(backup, paths.skillTarget)
    throw error
  } finally {
    await fs.rm(staging, { recursive: true, force: true })
  }
  if (previousMoved) await fs.rm(backup, { recursive: true, force: true })
  return { installed: true, id: 'personal-xiantao', source: paths.skillSource, target: paths.skillTarget, dependencyRoot: paths.root }
}

async function modelSetup(paths, installation, run = executeCli) {
  return run(paths, installation, ['url'])
}

async function main(argv = process.argv.slice(2)) {
  const action = argv[0]
  if (!ACTIONS.has(action) || argv.length !== 1) {
    throw new Error(`Usage: node scripts/sandbox.cjs <${[...ACTIONS].join('|')}>`)
  }
  const paths = sandboxPaths()
  const installation = await resolveSandboxInstallation(paths)
  const info = await installationInfo(installation)
  let result
  if (action === 'init') {
    result = { ...await initialize(paths), installation: info }
  } else if (action === 'install-skill') {
    result = await installSkill(paths)
  } else if (['model-setup', 'model-login', 'url'].includes(action)) {
    // Model setup uses the sandbox UI. model-login remains an alias for existing callers.
    // These explicit interactive actions may print the authenticated local browser URL.
    process.stdout.write(`${await modelSetup(paths, installation)}\n`)
    return
  } else {
    if (action === 'start') await initialize(paths)
    const output = action === 'start'
      ? await startSandbox(paths, installation)
      : JSON.parse(await executeCli(paths, installation, [action, '--json']))
    result = action === 'start' || (action === 'status' && output.running)
      ? { ...await verifyIsolation(paths, output), installation: info }
      : output
  }
  process.stdout.write(`${JSON.stringify(redact(result), null, 2)}\n`)
}

module.exports = { sandboxPaths, installationPaths, resolveSandboxInstallation, isInside, assertOwnedPath, isolatedEnvironment, redactText, redact, initialize, verifyIsolation, installSkill, startSandbox, modelSetup, main }

if (require.main === module) {
  main().catch((error) => {
    process.stderr.write(`${JSON.stringify({ error: redactText(error.message) })}\n`)
    process.exitCode = error.exitCode || 1
  })
}
