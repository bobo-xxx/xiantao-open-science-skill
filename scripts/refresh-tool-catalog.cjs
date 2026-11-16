'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const { CATEGORY_TITLES, classifySchema, preserveToolMetadata } = require('../skills/xiantao/scripts/catalog.cjs');

const VERSION = '0.1.42';
function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function safeError(error) {
  return String(error?.message || error || 'Schema query failed')
    .replace(/Bearer\s+\S+/gi, 'Bearer [redacted]')
    .replace(/https?:\/\/[^\s"<>]+/gi, '[remote URL redacted]')
    .replace(/((?:token|signature|policy|secret)[_ -]?(?:key)?["']?\s*[:=]\s*)[^\s,}]+/gi, '$1[redacted]')
    .slice(0, 800);
}

async function readJson(file, fallback) {
  try { return JSON.parse(await fs.readFile(file, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return fallback; throw error; }
}

async function writeJson(file, data) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const temporary = `${file}.${crypto.randomUUID()}.tmp`;
  await fs.writeFile(temporary, `${JSON.stringify(data, null, 2)}\n`);
  await fs.rename(temporary, file);
}

function menuCandidates(menus) {
  const candidates = [];
  function visit(items, category = 'other') {
    for (const item of items) {
      const categoryKey = item.code?.replace(/^module_/, '');
      const currentCategory = CATEGORY_TITLES[categoryKey] ? categoryKey : category;
      if (item.code?.trim() && item.uuid?.trim() && item.route?.trim() && item.title?.trim()) {
        candidates.push({ id: item.code.trim(), uuid: item.uuid.trim(), route: item.route.trim(),
          service_title: item.title.trim(), path: item.path || '', category: currentCategory,
          directory_marked: item.is_directory === true });
      }
      visit(item.children || [], currentCategory);
    }
  }
  visit(menus);
  return candidates;
}

function englishTitle(id) {
  const acronyms = new Set(['gsea', 'pca', 'roc', 'km', 'cox', 'go', 'kegg', 'ppi', 'tf', 'dna', 'rna', 'gsva', 'ssgsea']);
  return id.split(/[_-]/).map((word, index) => acronyms.has(word.toLowerCase()) ? word.toUpperCase() :
    index === 0 ? word.charAt(0).toUpperCase() + word.slice(1) : word).join(' ');
}

function summarizeEntry(menu, receipt, existing) {
  existing = preserveToolMetadata(existing, menu);
  const title = existing?.title || englishTitle(menu.id);
  const base = {
    ...(existing || {}), id: menu.id, title, service_title: menu.service_title, category: menu.category,
    category_title: CATEGORY_TITLES[menu.category] || menu.category,
    route: menu.route, uuid: menu.uuid, menu_path: menu.path, directory_marked: menu.directory_marked,
    purpose: existing?.purpose || `Run ${title.toLowerCase()} in ${(CATEGORY_TITLES[menu.category] || menu.category).toLowerCase()}.`,
    outputs: existing?.outputs || ['service-returned-figure-and-data-files', 'skill-side-run-record'],
    verification: existing?.verification || 'not-validated',
  };
  if (!receipt.ok) {
    return { ...base, integration_status: 'service-blocked', input: { sources: [], fields: [],
      schema_source: 'authenticated-dynamic-inspect-and-prepare' },
      schema_inspection: { status: 'failed', queried_at: receipt.queried_at, attempts: receipt.attempts, error: receipt.error } };
  }
  const capability = classifySchema(receipt.schema);
  return {
    ...base,
    integration_status: capability.mode === 'unsupported' ? 'unsupported' : 'integrated',
    input: { ...existing?.input, mode: capability.mode, sources: capability.sources, fields: capability.fields,
      schema_source: 'authenticated-dynamic-inspect-and-prepare' },
    schema_summary: { input_types: capability.input_types, main_parameter_types: capability.main_parameter_types,
      specific_parameter_types: capability.specific_parameter_types, dynamic_specific_fields: capability.dynamic_specific_fields,
      unsupported_reasons: capability.unsupported_reasons,
      upload_fields: capability.upload_fields.map(field => ({ key: field.key, required: field.file_require === true || field.required === true,
        extensions: field.limit_ext || [], max_size_mb: field.limit_size ?? null })),
      main_section_count: (receipt.schema.args_main || []).length, specific_field_count: (receipt.schema.args_specific || []).length },
    schema_inspection: { status: 'available', queried_at: receipt.queried_at, attempts: receipt.attempts,
      sha256: sha256(JSON.stringify(receipt.schema)) },
  };
}

async function collectToolCatalog(options) {
  const { menus, inspect, cacheDirectory, previousCatalog = { tools: [] }, refresh = false,
    concurrency = 2, attempts = 2, now = () => new Date().toISOString(), progress = () => {} } = options;
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 3) throw new Error('Use a catalog concurrency between 1 and 3.');
  if (!Number.isInteger(attempts) || attempts < 1 || attempts > 3) throw new Error('Use between 1 and 3 schema query attempts.');
  const candidates = menuCandidates(menus);
  const known = new Map(previousCatalog.tools.map(tool => [tool.id, tool]));
  const collected = new Array(candidates.length);
  let cursor = 0;
  let completed = 0;
  async function worker() {
    while (cursor < candidates.length) {
      const index = cursor++;
      const menu = candidates[index];
      const file = path.join(cacheDirectory, 'schemas', `${sha256(`${menu.id}\0${menu.uuid}\0${menu.route}`)}.json`);
      const cached = refresh ? null : await readJson(file, null);
      let receipt = cached?.module_id === menu.id && cached.uuid === menu.uuid && cached.route === menu.route && cached.cli_version === VERSION ? cached : null;
      if (!receipt) {
        for (let attempt = 1; attempt <= attempts; attempt++) {
          try {
            const schema = await inspect(menu);
            if (!schema || typeof schema !== 'object' || Array.isArray(schema) ||
              !['args_data', 'args_main', 'args_specific', 'id'].some(key => Object.hasOwn(schema, key))) {
              throw new Error('The service returned no usable parameter schema.');
            }
            receipt = { module_id: menu.id, uuid: menu.uuid, route: menu.route, cli_version: VERSION,
              queried_at: now(), attempts: attempt, ok: true, schema };
            break;
          } catch (error) {
            receipt = { module_id: menu.id, uuid: menu.uuid, route: menu.route, cli_version: VERSION,
              queried_at: now(), attempts: attempt, ok: false, error: safeError(error) };
          }
        }
        await writeJson(file, receipt);
      }
      collected[index] = summarizeEntry(menu, receipt, known.get(menu.id));
      completed++;
      progress({ completed, total: candidates.length, id: menu.id, status: collected[index].integration_status });
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, candidates.length) }, worker));
  const tools = collected.sort((left, right) => left.id.localeCompare(right.id, 'en'));
  const counts = {};
  const modes = {};
  for (const tool of tools) {
    counts[tool.integration_status] = (counts[tool.integration_status] || 0) + 1;
    const mode = tool.input.mode || 'unavailable';
    modes[mode] = (modes[mode] || 0) + 1;
  }
  const catalog = { schema_version: 3, scope: 'open-science-skill',
    snapshot: { queried_at: now(), cli_version: VERSION, candidate_count: candidates.length,
      unique_id_count: new Set(candidates.map(menu => menu.id)).size,
      success_count: tools.filter(tool => tool.schema_inspection.status === 'available').length,
      blocked_count: counts['service-blocked'] || 0, unsupported_count: counts.unsupported || 0,
      integration_counts: counts, input_mode_counts: modes }, tools };
  await writeJson(path.join(cacheDirectory, 'inventory.json'), catalog);
  return catalog;
}

async function refreshToolCatalog(options = {}) {
  const root = path.resolve(options.root || path.join(__dirname, '..'));
  const output = path.resolve(options.output || path.join(root, 'skills', 'xiantao', 'references', 'adapted-tools.json'));
  const cacheDirectory = path.join(root, '.sandbox', 'catalog-inventory');
  const lib = name => import(pathToFileURL(path.join(root, 'node_modules', '@helixlife-ai', 'xiantao', 'dist', 'lib', `${name}.js`)).href);
  const auth = await (await lib('auth')).getAuthContext('aipoch-sandbox');
  const api = await lib('xiantao');
  const constants = await lib('constants');
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (url, init = {}) => originalFetch(url, { ...init, signal: init.signal || AbortSignal.timeout(30000) });
  try {
    const menus = await api.fetchToolMenus(auth, constants.DEFAULT_XIANTAO_TOOL_PRODUCT_UUID);
    await writeJson(path.join(cacheDirectory, 'menus.json'), menus);
    const catalog = await collectToolCatalog({
      menus, inspect: menu => api.fetchAllPlotArgs(auth, { moduleId: menu.id, uuid: menu.uuid }),
      previousCatalog: await readJson(output, { tools: [] }), cacheDirectory, refresh: options.refresh,
      concurrency: options.concurrency ?? 2, attempts: options.attempts ?? 2,
      progress: item => { if (item.completed % 20 === 0 || item.completed === item.total) process.stderr.write(`${item.completed}/${item.total} schemas checked\n`); },
    });
    await writeJson(output, catalog);
    return { output, snapshot: catalog.snapshot };
  } finally { globalThis.fetch = originalFetch; }
}

module.exports = { menuCandidates, summarizeEntry, collectToolCatalog, refreshToolCatalog };

if (require.main === module) {
  const arguments_ = process.argv.slice(2);
  const worker = arguments_.includes('--worker');
  const options = { refresh: arguments_.includes('--refresh') };
  if (arguments_.some(argument => !['--worker', '--refresh'].includes(argument))) {
    process.stderr.write('Usage: node scripts/refresh-tool-catalog.cjs [--refresh]\n');
    process.exitCode = 1;
  } else if (worker) {
    refreshToolCatalog(options).then(result => console.log(JSON.stringify(result, null, 2)))
      .catch(error => { console.error(safeError(error)); process.exitCode = 1; });
  } else {
    const root = path.resolve(__dirname, '..');
    const { childEnvironment } = require('../skills/xiantao/scripts/adapter.cjs');
    const child = spawn(process.execPath, [__filename, '--worker', ...(options.refresh ? ['--refresh'] : [])], {
      cwd: root, env: childEnvironment(root), stdio: 'inherit', windowsHide: true,
    });
    child.on('error', error => { console.error(safeError(error)); process.exitCode = 1; });
    child.on('exit', code => { process.exitCode = code ?? 1; });
  }
}
