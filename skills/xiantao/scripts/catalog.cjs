'use strict';

const CATEGORY_TITLES = {
  basic: 'Basic visualization', diff: 'Differential expression', enrich: 'Functional enrichment',
  network: 'Interaction networks', clinical: 'Clinical analysis', other: 'Other analyses',
};

function unique(values) {
  return [...new Set(values.filter(Boolean))];
}

function preserveToolMetadata(existing, menu) {
  const previous = structuredClone(existing || {});
  const current = { ...previous, id: menu.id, uuid: menu.uuid, route: menu.route };
  const identityChanged = ['uuid', 'route'].some(key => previous[key] && menu[key] && previous[key] !== menu[key]);
  if (!identityChanged) return current;
  const input = { ...previous.input, sources: [], fields: [] };
  delete input.mode;
  return {
    ...current,
    integration_status: 'discovered',
    verification: 'not-validated',
    verified_input_sources: [],
    observed_output_formats: [],
    input,
    schema_summary: {},
    schema_inspection: { status: 'pending' },
    previous_verification: {
      uuid: previous.uuid || null,
      route: previous.route || null,
      verification: previous.verification || 'not-validated',
      verified_input_sources: previous.verified_input_sources || [],
      observed_output_formats: previous.observed_output_formats || [],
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

module.exports = { CATEGORY_TITLES, classifySchema, filterCatalog, preserveToolMetadata };
