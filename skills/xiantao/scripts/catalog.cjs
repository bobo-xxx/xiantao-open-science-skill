'use strict';

const CATEGORY_TITLES = {
  basic: 'Basic visualization', diff: 'Differential expression', enrich: 'Functional enrichment',
  network: 'Interaction networks', clinical: 'Clinical analysis', other: 'Other analyses',
};

function unique(values) {
  return [...new Set(values.filter(Boolean))];
}

function isNavigationMenu(menu) {
  const id = menu.code || menu.module_id || menu.id;
  const route = typeof menu.route === 'string' ? menu.route.trim().replace(/\/+$/, '') : '';
  return typeof id === 'string' && id.trim().startsWith('category_') && route === '/api';
}

function normalizeCatalog(catalog) {
  const tools = [];
  const navigationById = new Map();
  for (const entry of [...(catalog.navigation || []), ...catalog.tools.filter(isNavigationMenu)]) {
    const id = entry.code || entry.module_id || entry.id;
    navigationById.set(id, {
      id, uuid: entry.uuid, route: entry.route, title: entry.title || entry.service_title,
      service_title: entry.service_title || entry.title, category: entry.category,
      menu_path: entry.menu_path || entry.path || '',
      directory_marked: entry.directory_marked === true || entry.is_directory === true,
    });
  }
  const counts = {};
  const modes = {};
  for (const tool of catalog.tools) {
    if (isNavigationMenu(tool)) continue;
    tools.push(tool);
    navigationById.delete(tool.id);
    const status = tool.integration_status || 'discovered';
    counts[status] = (counts[status] || 0) + 1;
    const mode = tool.input?.mode || 'unavailable';
    modes[mode] = (modes[mode] || 0) + 1;
  }
  const navigation = [...navigationById.values()].sort((left, right) => left.id.localeCompare(right.id, 'en'));
  return {
    ...catalog,
    snapshot: {
      ...catalog.snapshot, candidate_count: tools.length, unique_id_count: new Set(tools.map(tool => tool.id)).size,
      menu_entry_count: tools.length + navigation.length, navigation_count: navigation.length,
      success_count: tools.filter(tool => tool.schema_inspection?.status === 'available').length,
      blocked_count: counts['service-blocked'] || 0, unsupported_count: counts.unsupported || 0,
      integration_counts: counts, input_mode_counts: modes,
    },
    tools, navigation,
  };
}

function preserveToolMetadata(existing, menu) {
  const previous = structuredClone(existing || {});
  const current = { ...previous, id: menu.id, uuid: menu.uuid, route: menu.route };
  const identityChanged = ['id', 'uuid', 'route'].some(key => previous[key] && menu[key] && previous[key] !== menu[key]);
  if (!identityChanged) return current;
  const input = { ...previous.input, sources: [], fields: [] };
  delete input.mode;
  return {
    ...current,
    integration_status: 'discovered',
    verification: 'not-validated',
    verified_input_sources: [],
    observed_output_formats: [],
    verification_evidence: [],
    input,
    schema_summary: {},
    schema_inspection: { status: 'pending' },
    previous_verification: {
      id: previous.id || null,
      uuid: previous.uuid || null,
      route: previous.route || null,
      verification: previous.verification || 'not-validated',
      verified_input_sources: previous.verified_input_sources || [],
      observed_output_formats: previous.observed_output_formats || [],
      ...(previous.verification_evidence ? { verification_evidence: previous.verification_evidence } : {}),
      schema_inspection: previous.schema_inspection || {},
      ...(previous.previous_verification ? { previous: previous.previous_verification } : {}),
    },
  };
}

function classifySchema(schema = {}) {
  const data = Array.isArray(schema.args_data) ? schema.args_data : [];
  const uploadFields = data.filter(field => field?.type === 'XTUpload');
  const recordFields = data.filter(field => field?.type === 'XTRecord');
  const cloudFields = data.filter(field => field?.type === 'XTCloud');
  const inputTypes = unique(data.map(field => field?.type || 'unknown'));
  const reasons = [];
  const knownTypes = new Set(['XTUpload', 'XTRecord', 'XTCloud']);
  for (const type of inputTypes) {
    if (!knownTypes.has(type)) reasons.push(`Unsupported input type: ${type}`);
  }
  if (data.some(field => !field?.key || typeof field.key !== 'string')) reasons.push('Input fields require explicit keys.');
  if (inputTypes.length > 1) reasons.push('The CLI cannot submit mixed input types.');
  if (recordFields.length > 1) reasons.push('The CLI supports one saved-record input per submission.');
  if (cloudFields.length > 1) reasons.push('The CLI supports one cloud input per submission.');
  if (schema.args_data !== undefined && !Array.isArray(schema.args_data)) reasons.push('The input schema must be an array.');
  let mode = 'none';
  let sources = ['none'];
  if (uploadFields.length) {
    mode = 'upload';
    sources = [uploadFields.length === 1 ? 'local-file' : 'named-local-files'];
    if (uploadFields.every(field => field.default_value?.file_name && field.default_value?.file_oss &&
      Number.isFinite(field.default_value?.file_size))) sources.push('demo');
  } else if (recordFields.length) {
    mode = 'record';
    sources = ['saved-record'];
  } else if (cloudFields.length) {
    mode = 'cloud';
    sources = ['cloud'];
  }
  if (reasons.length) {
    mode = 'unsupported';
    sources = [];
  }
  const specificFields = Array.isArray(schema.args_specific) ? schema.args_specific : [];
  const mainFields = (Array.isArray(schema.args_main) ? schema.args_main : []).flatMap(section => section.form || []);
  return {
    mode,
    sources,
    fields: data.map(field => field?.key).filter(Boolean),
    input_types: inputTypes,
    unsupported_reasons: unique(reasons),
    upload_fields: uploadFields,
    record_fields: recordFields,
    cloud_fields: cloudFields,
    dynamic_specific_fields: specificFields.filter(field => /^XTSearch/.test(field.type || '') || field.listen?.length)
      .map(field => ({ key: field.key, type: field.type || '', listen: field.listen || [] })),
    main_parameter_types: unique(mainFields.map(field => field.type)),
    specific_parameter_types: unique(specificFields.map(field => field.type)),
  };
}

function filterCatalog(catalog, options = {}) {
  if (!Object.keys(options).length) return catalog;
  const offset = options.offset ?? 0;
  const limit = options.limit ?? 20;
  if (!Number.isInteger(offset) || offset < 0 || !Number.isInteger(limit) || limit < 1 || limit > 1000) {
    throw new Error('Catalog offset must be nonnegative and limit must be between 1 and 1000.');
  }
  const query = String(options.query || '').toLowerCase().trim();
  const tools = catalog.tools.filter(tool => {
    const searchable = [tool.id, tool.title, tool.service_title, tool.purpose, tool.category, tool.category_title].join(' ').toLowerCase();
    return (!query || searchable.includes(query)) &&
      (!options.category || tool.category === options.category) &&
      (!options.input_mode || tool.input?.mode === options.input_mode || tool.input?.sources?.includes(options.input_mode)) &&
      (!options.integration_status || tool.integration_status === options.integration_status) &&
      (!options.verification || tool.verification === options.verification);
  });
  return { ...catalog, tools: tools.slice(offset, offset + limit), total: tools.length, offset, limit };
}

module.exports = { CATEGORY_TITLES, classifySchema, filterCatalog, preserveToolMetadata, isNavigationMenu, normalizeCatalog };
