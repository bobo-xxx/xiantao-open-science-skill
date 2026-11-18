# Xiantao analysis workflow

## Environment and entry points

Run Node.js through the actual `repl_execute` in AIPOCH Open-Science. The host bridge signatures below were verified with version 1.2.1. The installed Skill contains the adapter, Xiantao CLI 0.1.42 libraries, and the standalone xlsx 0.18.5 parser. `scripts/runtime.cjs` reads the text resources listed in `references/runtime-files.json` through `host.skills.read`, verifies their byte counts and SHA-256 values, and materializes them in a dedicated Notebook-managed directory.

At Session creation or resume, call the host's `list_authorized_directories({})` before the first local file operation and inspect its `directories` and `access` values. Reuse the Session's existing access to its Notebook-managed directory. For an explicit input path or an actual directory-access error, resolve the affected directory's read or write authorization through the application UI, then continue the same task.

Read the installed loader through `host.skills.read`, write it into a temporary directory under the current Notebook working directory, and load it through CommonJS. Use the generated `mcp-xiantao-runtime` Skill when available to establish the connector's documented identity and tools. The Xiantao client makes the `host.mcp` calls and keeps the workspace binding under this Notebook runtime.

```js
var path = require('node:path');
var fs = require('node:fs');
var loaderSource = await host.skills.read('xiantao', 'scripts/runtime.cjs');
var loaderDir = fs.mkdtempSync(path.join(process.cwd(), 'xiantao-loader-'));
var loaderPath = path.join(loaderDir, 'runtime.cjs');
fs.writeFileSync(loaderPath, loaderSource.content, 'utf8');
var runtime = require(loaderPath);
var materialized = await runtime.materialize(host.skills, path.join(process.cwd(), 'xiantao-runtime'));
var runtimeRoot = materialized.root;
var adapterPath = materialized.adapter_path;
var adapter = require(adapterPath);
var clientPath = path.join(path.dirname(adapterPath), 'connector-client.cjs');
var xiantao = require(clientPath).createClient({ host, root: runtimeRoot, adapter });
var run = (action, options = {}) => xiantao.runAction(action, options);
console.log(JSON.stringify({ runtime: await run('doctor'), authorization: await run('status') }));
```

Use `run(action, options)` for subsequent actions. An authorized connector opens one isolated Xiantao workspace for this Notebook, so a new Session can reuse the account while keeping its own plans, inputs, and artifacts. Open-Science mediates connector access. Follow its prompts when approval or Specialist access is required.

For connector `prepare`, `submit`, and `collect`, run the Notebook REPL call with `background: true` and retrieve its result using the returned REPL run ID. The client polls the same operation for up to 10 minutes. If submission is interrupted, continue with `resume` and the original Xiantao `run_id`.

Use the following recovery branches.

- If `status` reports a missing, expired, or rejected credential, ask the user to run the separately installed Xiantao Connector's local setup command. It opens Xiantao's own authorization page, then saves the approved credential in Open-Science. Return to this Notebook and recheck `status`. Keep authorization tokens and workspace handles inside the connector setup and client.
- If the connector is absent, disabled, or blocked for the current Agent, report the returned reason. Ask the user to enable or set it up in Open-Science, or choose local authorization explicitly. A connector failure does not change how an existing connector run is recovered.
- To resume an existing local run, use its original Notebook runtime and pass the original `run_id`. The client recognizes that run's local state and routes it to the original adapter, even after the connector is installed. Check its authorization with `run('status', { run_id })`.
- For explicitly chosen local authorization, use `createClient({ host, root: runtimeRoot, adapter, mode: 'native' })`. Local `login` returns Xiantao's browser authorization link. Recheck the local `status` after the user authorizes. For a connector run, continue with the original client and Notebook runtime.

After an installed Skill update, repeat the bootstrap in the same Notebook directory and use the newly loaded client. Materialization refreshes managed resources and invalidates the derived catalog cache when its bundled source changes. Continue with the existing runtime root and run IDs.

The direct adapter CLI is available for local authorization workflows.

```js
var cp = require('node:child_process');
var output = cp.execFileSync(process.execPath, [adapterPath, 'doctor', '--json', JSON.stringify({ root: runtimeRoot })], {
  cwd: runtimeRoot,
  encoding: 'utf8',
  windowsHide: true,
});
console.log(output);
```

CommonJS calls return the result object directly. The CLI returns `{ "ok": true, "data": result }` on success, or `{ "ok": false, "message": "reason" }` with a nonzero exit code on failure.

## Files uploaded to the current Session

Prefer the exact Version ID attached to the current request. To find a file, call `await host.artifacts(options)` inside `repl_execute`. Query by `versionId`, or by `filename` with `exact: true`. Each item in the returned `artifacts` contains `filename`, `latestVersionId`, `sessionId`, and `isUserUpload`. The list covers the current Project. Match the selected upload and version to the user's request. Ask the user to choose when candidates are ambiguous.

Call `await host.artifactPath(versionId)` for each selected Version. Use its read-only absolute local path in the named `input.files` slot described below. The legacy `plan.file` entry remains available for a single file. The client stages selected files on the same device and verifies their SHA-256 before it asks the connector to create the plan. The existing approval step still governs transmission to the Xiantao service. If attachment resolution fails, report and resolve the actual error before creating a plan. An explicit user-provided local path can be used after checking read authorization.

## Starting an analysis

When the user simply asks to use the Xiantao skill for analysis, organize the remaining steps proactively.

1. Establish the analysis goal from the request and any attached data. Ask about the goal when it is unclear. Search `catalog` for suitable tools, then use `inspect` to obtain the selected tool's current input requirements and parameters.
2. Select the input mode from that schema. Resolve attachments or explicit paths for uploads, a dataset for cloud analysis, or an actual saved record for record-based tools. Use a service example for a requested demonstration. Parameter-only tools use `none`. Ask for a choice when an input is missing or ambiguous.
3. Follow the environment and entry point instructions to check the account, data contents, and current schema. When no parameter strategy is given, offer "Use default parameters", "Edit main parameters", and "Edit detailed parameters". Explain the selected input and the Xiantao cloud analysis, then deliver the requested results. Apply explicit values or a chosen default strategy directly. Prepare the selected input before requesting dynamic choices that depend on it. Ask for missing information that affects the result.
4. Expand parameters according to the user's choice. Once the requested changes have been collected, or the user chooses the current settings, show the plan summary and continue under the execution authorization and preview rules. In group editing, provide an action to finish editing with the current settings. Label it "Start analysis with current settings" or "Generate parameter preview" according to the task's intent.

## Tool discovery

The installed `references/adapted-tools.json` is the bundled tool index. Search it for the user's goal and inspect the selected tool online for its current parameters. The catalog records available input modes, integration status, and actual execution verification. Use those fields when describing the selected tool's current state. Display entries with `availability.status: "unavailable"` as unavailable and include their recorded reason. Check current service metadata when reassessing availability.

```js
var matches = await run('catalog', { query: 'km', offset: 0, limit: 20 });
```

`catalog` accepts `query`, `category`, `input_mode`, `integration_status`, `verification`, `offset`, and `limit`. A filtered or paginated request uses a default page size of 20. Use returned catalog values for filters and retrieve further pages when needed. A call without options returns the complete inventory in its original catalog shape.

Choose executable candidates from `tools`. The separate `navigation` array describes category menus and their hierarchy. `snapshot.candidate_count` counts tool candidates, `navigation_count` counts navigation entries, and `menu_entry_count` counts both. Refresh uses the same distinction and recomputes tool status counts. Select a specific analysis within a navigation category before requesting its parameters.

`catalog({ refresh: true })` updates menu discovery for the current account. A subsequent `inspect({ tool })` fetches that selected tool's live schema. The build-time inventory scan performs the complete schema survey. Normal analysis queries the selected tool and relevant input or parameter candidates.

Keep entries with failed inspection or pending adaptation visible with their reported cause. Handle a selected tool's actual authorization, membership, network, or service response using the recovery guidance below. Some menu entries carry a directory marker and also provide executable analysis, so use their parameter interface results and catalog status when selecting a tool.

## Inputs and tool selection

Fetch current metadata with `inspect({ tool })` before planning. Use the current input keys, extensions, size limits, required fields, and parameter choices. Match each selected file to its named slot. The general input forms are upload, service example, saved record, cloud dataset, and parameter-only analysis.

These four previously validated tools provide examples of upload and record layouts. Find other tools through the catalog and use their actual schema requirements.

| Tool | Input | Expected layout or selection |
| --- | --- | --- |
| `violin_flat` | Upload in `main`, or an available service example | Grouped numeric data according to the current schema |
| `gsea_analysis` | Upload in `main`, or an available service example | Two columns containing molecule identifiers and ranking values, such as log fold changes |
| `gsea_customize` | Uploads in `gene_set` and `data`, or an available service example | Gene-set matrix with one named set per column, plus a two-column molecule and ranking list with matching identifiers |
| `gsea_plot` | A saved result in record slot `main` | The exact `record_id` returned by current inspection |

The observed GSEA upload schema accepts XLSX, CSV, or TXT for the ranked list. The custom gene-set matrix accepts CSV or TXT. Inspect the current schema for the run's actual limits and format instructions.

Use one of these plan input forms and add `args_main` or `args_specific` as needed.

```js
await run('plan', {
  tool: 'gsea_analysis',
  input: { kind: 'upload', files: { main: '/absolute/path/ranked-genes.xlsx' } },
});

await run('plan', {
  tool: 'gsea_customize',
  input: {
    kind: 'upload',
    files: {
      gene_set: '/absolute/path/gene-sets.csv',
      data: '/absolute/path/ranked-genes.xlsx',
    },
  },
});

await run('plan', { tool: 'gsea_analysis', input: { kind: 'demo' } });

await run('plan', {
  tool: 'gsea_plot',
  input: { kind: 'record', key: 'main', record_id: selectedRecordId },
  args_main: selectedPlotParameters,
});

await run('plan', {
  tool: selectedCloudToolId,
  input: { kind: 'cloud', key: selectedCloudKey, data_id: selectedDataId },
  cloud_options: { data_filter: 'service raw string', data_process: 'service raw string' },
  args_specific: selectedAnalysisParameters,
});

await run('plan', {
  tool: selectedParameterOnlyToolId,
  input: { kind: 'none' },
  args_main: selectedMainParameters,
  args_specific: selectedAnalysisParameters,
});
```

Use a service example when the user requests a demonstration. A missing user file requires input selection. For record inputs, show the available names, source modules, and times and resolve an ambiguous selection with the user. Keep the selected record identity throughout preparation and execution. Existing single-file calls such as `plan({ file })` continue to select `violin_flat`.

### Cloud datasets

Use `cloud({ tool, key, page, filter })` to retrieve actual dataset candidates. `key` identifies the current cloud input field and `page` is one-based. For a disease restriction, select the exact value from the returned `filter.options` and inspect the resulting records. Supply `key` when the schema has more than one possible field. Use `data_id` to resolve a known dataset through the same query operation. Present the returned dataset identity and relevant biological context before planning.

```js
var datasets = await run('cloud', { tool: 'km_plot_gene', key: 'surv', page: 1 });
```

Choose an actual returned `data_id` and pass it in `plan.input`, along with the matching `key` and any `filter` used to locate it. Resolve several plausible datasets with the user. The plan fixes the selected dataset identity, and preparation obtains its dependent analysis and plotting parameters. Use that prepared run for subsequent searches and edits.

`cloud.filter` searches dataset candidates. Set analysis-level sample filtering and data processing through `cloud_options`, whose optional `data_filter` and `data_process` values are exact service strings. Omitted fields inherit the current values, retaining earlier choices on an existing run. Read their live choices from `parameter_schema.args_data`, show both controls in main and detailed parameter editing, and display the actual value when only one choice is available. Compare `planned_parameters.cloud_options` with `final_parameters.cloud_options` to distinguish requested settings from those adopted by the service.

Pass `cloud_options` to `plan` or `prepare`. A first `prepare` carrying these options prepares the selected input before applying the requested edits within the same run. Before submission, edit them with `prepare({ run_id, cloud_options })` while retaining the selected dataset and input key. When the service retains a different value, show the requested and actual settings, retry the requested edit through the same run's `prepare`, or adopt the returned setting within the user's authorization. Ask for a choice when the existing request leaves that decision open. An interrupted or unapplied edit is retried with the same `run_id` and requested `cloud_options`.

### Input checks and existing runs

Apply file extension, size, required-slot, and data-layout requirements from the selected tool's current schema. Use a suitable reader for the actual format. The ranked-list and gene-set matrix checks described above apply to the corresponding GSEA tools. Formats with their own structure follow the service's format instructions and preparation response.

New tools use versioned run state for their inputs and dynamic parameters. The four existing tools retain their v2 upload and record flows, and the legacy single-file raincloud entry retains v1 compatibility. Resume a run by its stored `run_id` so the adapter can use the recorded tool, input identity, parameter snapshot, and checkpoint version.

## Action sequence

| Action | options | Check after completion |
| --- | --- | --- |
| `doctor` | `{}` | Dependencies, versions, and configuration directories |
| `login` | `{}` | Browser link for the explicitly selected local authorization mode |
| `status` | `{}` or an existing local `{ run_id }` | Authorization status and mode for the selected workflow |
| `catalog` | `{ "query": "analysis-keyword", "limit": 20 }` | Matching tools, purposes, input modes, integration status, and verification status |
| `inspect` | `{ "tool": "selected-tool-id" }` | Current dynamic input, record candidates, and parameter information |
| `cloud` | `{ "tool": "selected-tool-id", "key": "cloud-field-key", "page": 1 }` | Actual dataset candidates and pagination |
| `plan` | `{ "tool": "selected-tool-id", "input": { "kind": "upload", "files": { "main": "absolute-local-path" } }, "args_main": {}, "args_specific": {} }`, with optional `cloud_options` for cloud inputs | `run_id`, `approval_digest`, input summary, planned parameters, and expected outputs |
| `approve` | `{ "run_id": "returned-run-id", "digest": "approval_digest", "stage": "plan" }` | User's execution request and parameter choices are associated with this plan |
| `prepare` | `{ "run_id": "same-run-id" }`, with optional `args_main`, `args_specific`, or `cloud_options` edits | Selected input prepared, with `final_parameters`, `submit_digest`, and `requires_confirmation` returned |
| `specific_search` | `{ "run_id": "prepared-run-id", "key": "specific-field-key", "query": "search-term" }` | Dynamic choices for the selected input and field |
| `approve` | `{ "run_id": "same-run-id", "digest": "submit_digest", "stage": "submit" }` | User's confirmation of changed actual parameters is recorded when required |
| `submit` | `{ "run_id": "same-run-id" }` | Prepared parameter snapshot submitted, or an outcome retained for inspection |
| `resume` | `{ "run_id": "same-run-id", "wait": true }` | Existing task tracked, with current remote status and task association returned |
| `collect` | `{ "run_id": "same-run-id" }` | Actual figure, data, or result-body files and redacted run record |
| `save_result` | `{ "run_id": "analysis-run-id", "target_tool": "record-plot-tool-id", "record_key": "record-field-key" }` | Saving status and association with the target tool's refreshed record candidates |

Use the fields and valid values returned by the current `inspect` for `args_main` and `args_specific`. Empty objects let the adapter merge the actual schema defaults. Display those values in the plan presented to the user. Check the input against the selected tool's instructions. Uploaded inputs also receive the service's validation during preparation.

An `args_main` field can use a raw value, such as `{ "point": { "width": 0 } }`, or a wrapped value, such as `{ "point": { "width": { "value": 0 } } }`. The adapter merges both into field objects with `value`, preserving the schema's choice metadata. `args_specific` uses raw field values, including full nested objects or arrays when required by the schema. To edit an array entry, read the current array, change that entry, and pass the complete updated array for that field.

### Editing parameters

Use the current request and previously confirmed choices to identify the editing scope. Apply explicit fields or a stated editing scope directly. When the user requests both specific changes and a complete display, apply the changes first and then show the full current value table. For an ambiguous request such as "adjust the parameters" or "I want to change something", ask one question offering "Main parameters" and "Detailed parameters", with custom text available for specific changes.

| User intent | Editing behavior |
| --- | --- |
| Use defaults, restore defaults | Create or update the snapshot with the current schema defaults, show the plan, and continue to execution or preview according to the task intent |
| Keep current settings | Preserve the current snapshot, summarize the adopted values, and continue to execution or preview according to the task intent |
| Main parameters, common settings | Show the selected tool's main analysis or plotting settings, then ask about the requested changes |
| Detailed parameters, advanced settings | List every current schema group and its field count, let the user select a group, then display and edit all fields in that group |
| All parameters, show everything | Display the full current value table directly, then edit the fields or groups the user specifies |
| An explicit item, such as dimensions or box width | Locate the matching schema field, show its current value, and apply the requested change |

Main parameters are a presentation grouping. Choose them from the selected tool's current schema and the user's goal. For raincloud plots, show the plot components, orientation, titles, colors, dimensions, and fonts. For GSEA analysis, show the available species and gene-set choices, ranking-input context, and analysis settings. For custom gene sets, show both file assignments and analysis settings. For record-based plots, show the saved record, result-item selection, and main figure settings. For cloud analyses, include the dataset, data filtering and processing, and the available gene, clinical-variable, grouping, or outcome selections relevant to the request.

Detailed parameters use every current `args_main` group, `args_specific` field, and the cloud options in `args_data`. New-tool v3 plans and prepared runs expose them through `parameter_schema.args_main`, `parameter_schema.args_specific`, and `parameter_schema.args_data`. After preparation or an edit, use the latest returned `parameter_schema` for the next question. Existing v1/v2 flows use their inspected schema. For "show everything", display the full current value table. For field-by-field configuration, continue through the groups until the user finishes editing or all groups have been handled.

Collect choices in batches through the host's `ask_user_question`. Each call supports 1–3 questions. Wait for each batch of answers before continuing. Use `single-select` or `multi-select` for each question, with 2–16 unique, nonempty options. Let the user's editing intent determine the question scope. Apply values already provided by the user directly. Present field labels in the response language, with current values and units. Derive enum choices from the schema and use grouping or pagination for more than 16 choices. Map displayed labels back to the exact original schema keys and values when invoking the adapter. Preserve user-entered titles and labels.

Collect numbers, titles, colors, and other custom values through the UI's custom text input or the conversation. Mark numeric examples as customizable. Parse answers into the schema's actual types and check ranges, units, and formats. Map option labels to actual field values, preserving the meanings of `false`, `0`, and empty strings. Use the UI's built-in custom input, agent-choice, and skip controls. A skipped item retains its existing value. Continue execution within the user's actual authorization.

Merge each round of edits into the current snapshot, retaining earlier choices. Unchanged fields in a new task inherit Xiantao defaults. Fields in an existing plan retain their current values. An explicit request to restore defaults uses the current schema defaults for that scope. After editing, summarize changed fields and groups inheriting default or current values, and offer a full parameter display. Then handle the complete task request under the execution authorization and preview rules below.

### Dynamic choices and dependent parameters

For a field whose type includes `Search`, prepare the selected input and call `specific_search` using that prepared run. The action uses its actual input, current field metadata, and dependency context.

```js
var choices = await run('specific_search', {
  run_id: preparedRunId,
  key: selectedSpecificFieldKey,
  query: requestedSearchText,
});
```

Each returned choice contains `index`, `label`, `raw`, `value`, and `value_type`. Present its label and apply the selected `value` with its actual JSON type. Use the chosen object's complete structure for fields that return variables, attribute selections, or repeated lists. For several plausible gene or variable matches, obtain the user's selection from the returned choices.

When the requested value already appears in the current field's `selected` or `default_value`, retain that exact service value. Search responses can exclude an already selected item.

Update the same prepared run with `prepare({ run_id, args_main, args_specific, cloud_options })`, supplying the fields being edited. For v3 runs this refreshes dependent parameters online and returns the latest `final_parameters`, `parameter_schema`, and `submit_digest`. Use those returned fields for further edits and the execution summary. Preserve earlier explicit choices that remain valid in the new schema, and resolve missing or changed required selections before submission.

### Execution authorization and previews

The initial analysis request, input selection, and subsequent parameter answers together establish the task scope. When the user requests analysis or a plot and its input, goal, and necessary parameters are clear, display the plan summary, call `approve` to record existing execution authorization, and continue through `prepare`, `submit`, `resume`, `collect`, and host delivery. When the user asks the Agent to choose parameters or use defaults, make those choices within that scope and continue.

For requests such as "only show the parameters", "make a plan first", or "wait for my confirmation before executing", complete `inspect` and `plan`, then stop at the requested preview stage and wait for a reply. Interpret individual parameter selections, feasibility discussions, and preview requests in the context of the complete task request.

Before calling `approve`, display the selected tool, input mode and actual input identity, relevant columns or dataset context, adopted parameters, Xiantao cloud processing destination, expected output types, and skill-side run record. Associate the existing request and choices with this `run_id` and digest. For an analysis-and-plot request, explain the result-saving and downstream plotting steps as part of that task.

When additional execution confirmation is needed, use the host's actual `ask_user_question` with the following structure. Include the actual `run_id`, summary, and association with the displayed plan in the question. If the result is pending, end the current turn and continue after the user responds.

```json
{
  "questions": [{
    "question": "Run the Xiantao analysis using the inputs and parameters shown above?",
    "header": "Execution",
    "kind": "single-select",
    "options": [
      { "label": "Run analysis", "description": "Process the selected inputs with the displayed parameters" },
      { "label": "Adjust plan", "description": "Change the file or parameters, then preview again" }
    ]
  }]
}
```

Reuse execution authorization that covers the current task. When `prepare` returns `requires_confirmation`, display the differences between actual and planned parameters. Associate explicit user parameter choices with the updated snapshot under the existing execution request, and obtain a decision for differences outside that authorization before calling `approve` with the `submit` stage. Use the cloud-option comparison and same-run editing flow above when requested values were not adopted. The adapter also accepts the `upload` stage. The main workflow records execution authorization with the `plan` stage.

After preparation and before submission, the user can request parameter changes. Call `prepare` with the changes in `args_main`, `args_specific`, or `cloud_options` to update the parameter snapshot for the selected input. Show the updated `final_parameters`. Use the new `submit_digest` to record submission authorization based on the existing execution request and current parameter choices.

### Saving analysis results

For an analysis-only request, collect and deliver the returned analysis results. When the request includes a downstream record-based tool, obtain its actual tool identifier and record field from `catalog` and `inspect`, then save and associate the source analysis result.

```js
var saved = await run('save_result', {
  run_id: analysisRunId,
  target_tool: selectedRecordToolId,
  record_key: selectedRecordFieldKey,
});
```

Inspect the returned `saved_result` and the target tool's refreshed record candidates. Use the candidate associated with the original analysis run. When several source `fuid` values are available, pass the chosen actual result `fuid` to `save_result`. When the resulting record selection is ambiguous, show the returned candidates and pass the user's selected `record_id` to associate it.

Keep `target_tool` and `record_key` consistent when reconciling a save attempt. A delayed response is recovered through the original run and its saved candidates. Create the downstream plan with the actual record identifier and retain both run identifiers for delivery. Existing GSEA calls can use `save_result({ run_id })`, whose default target is `gsea_plot` and its `main` record field.

### Saving and plotting GSEA results

For an analysis-only request, collect and deliver the analysis outputs. For a request that includes GSEA plotting, complete the following sequence under the same task authorization.

Read collected spreadsheets with the packaged parser and a file Buffer. The `fs` binding in the entry-point example is `node:fs`, whose synchronous read returns the required Buffer.

```js
var xlsx = require(path.join(runtimeRoot, 'vendor', 'xlsx', 'xlsx.cjs'));
var workbook = xlsx.read(fs.readFileSync(collectedTablePath), { type: 'buffer', dense: true });
var rows = xlsx.utils.sheet_to_json(workbook.Sheets[workbook.SheetNames[0]]);
```

`collectedTablePath` is the actual XLSX artifact path returned by `collect`. For asynchronous reads with `node:fs`, use `await fs.promises.readFile(collectedTablePath)` to obtain the Buffer.

1. Complete the analysis and inspect its actual result files. Collect available analysis outputs and read the relevant result table when selecting pathways.
2. Call `save_result({ run_id: analysisRunId })`. The adapter associates an existing record when the current schema explicitly returns its identity for this analysis result. A new save uses a name ending in the local run identifier. An optional `name` supplies a custom prefix. When several result identifiers are available, pass the selected actual analysis identifier as `fuid`. Inspect the returned `saved_result` before continuing.
3. Refresh the saved records with `inspect({ tool: 'gsea_plot' })`. Use the record associated with the analysis run. When candidates remain ambiguous, show their names, source modules, and times and ask the user to select. If a save response was lost, continue reconciling the existing save attempt and its actual candidates.
4. Select pathway IDs from the analysis outputs or the user's explicit choices. Ask for pathway IDs when the available result does not establish the selection. Treat the plot schema's example pathway value as a display default until it has been matched to the selected result.
5. Create a separate `gsea_plot` plan with the exact selected `record_id` in `input` and the pathway IDs in the current schema's matching parameter field. Follow the same parameter editing and execution flow. Retain both run identifiers for delivery.
6. Collect and publish the analysis and plot outputs with their respective records. Describe the selected saved record and pathways in the final summary.

The analysis result's `fuid` identifies the output used by the save operation. The plotting input's `record_id` comes from the refreshed record candidates. Preserve each value in its own role. A run's saved-result status and its artifact-collection status describe separate parts of the workflow, so verify both for the requested task.

`saved_result` contains `status`, `name`, `fuid`, `record`, and `candidates`. A selected `record` has `key`, `label`, `moduleId`, `moduleName`, `recordId`, `recordName`, and `time`. Pass its `recordId` as the plotting plan's `input.record_id`. Resolve several matching candidates by showing them to the user, then call `save_result({ run_id: analysisRunId, record_id: chosenRecordId })` to associate that candidate.

| Saving status | Next action |
| --- | --- |
| `saved` with a selected `record` | Plan the requested plot using that record |
| `saved` with `record` set to `null` | Call `save_result` again to refresh its record association as the saved record becomes available |
| `save_started` or `save_unknown` | Call `save_result` again to reconcile the existing attempt and inspect matching candidates |

Repeated `save_result` calls refresh and reconcile the existing save attempt. Retain the original analysis run while resolving a delayed record or uncertain response.

### Recovery and collection

Check progress with `resume` on the same `run_id`. The main workflow uses `wait: true`, polling every 5 seconds for up to 10 minutes. Run this `repl_execute` with `background: true` and retrieve its result using the actual host-provided run identifier. A timeout returns `wait_timed_out: true` with recoverable state. Continue querying the original task afterward. Omit `wait` for a single status check.

When the submission outcome is unclear, query and match remote history first. If the adapter cannot associate a unique task, report its state and candidates to the user. After user verification, restore the association with `{ "run_id": "original-run-id", "fuid": "verified-remote-id" }`.

Uploads and downloads follow the original behavior of Xiantao CLI 0.1.42. `collect` uses the download links returned by the service. Collect the actual figure and data outputs exposed by the run. Figure formats include PDF, PNG, SVG, TIFF, JPEG, and EPS. Determine analysis-data formats from the actual download descriptors and returned filenames. A result delivered as a service body can be collected as an HTML or text file. Preserve the returned labels and identities in the run record. To select downloads, pass an `items` array using one-based indices from the actual output list. After collection, check file existence, format where identified, and hashes, then deliver the source information from the redacted record.

The client returns actual Notebook-readable result paths in `artifacts[].path`, the shareable run record in `record_path`, and remote task identifiers in `remote_task_ids`. The client verifies the connector's checksums before exposing these paths. Continue existing runs with their original `run_id` so their recorded input identity, parameters, and checkpoints remain associated.

### Common interruptions

- A terminal missing-file rejection is recorded as `failed`. Keep that run and its actual rejection, inspect the input, and start a corrected preparation as a new run within the existing execution scope. An uncertain submission continues through its original run's recovery flow.

- When `status.authorized` is false, apply the [authorization and recovery branches](#environment-and-entry-points) using the returned `reason` and `authorization_mode`. For `service_error` or `check_failed`, check the service or connection and query status again. For `authorization_pending` in local mode, wait for the user to complete the existing browser authorization.
- If `inspect` or another action returns an authorization, membership, or network error, retain the actual cause and resolve the corresponding issue. Check authorization and input schema separately.
- If the catalog reports pending adaptation or a service-blocked entry, inspect the selected tool to obtain its current cause. Retain the identified tool and task context while resolving that cause.
- If a cloud dataset is unavailable or several candidates match, retrieve current choices and resolve the actual dataset selection. A changed input requires a new plan. Changes to its dependent parameters before submission use `prepare` on the existing run.
- If a file is unreadable, has the wrong format, or its confirmed SHA-256 changes, resolve the input issue and create a new plan.
- For a multi-file preparation failure, retain the same run so completed uploads can be reused. An upload with an unknown outcome requires resolution of that attempt before proceeding.
- If saved-result candidates are empty, inspect the analysis completion and saving status. If saving is uncertain, reconcile the existing attempt and report any unresolved association.
- If `prepare` or `submit` fails, inspect the current run state. Recover task association through `resume` once remote submission has begun. Use a new plan for input changes before confirmation.
- If `collect` reports that the task is unfinished, continue querying the existing task. If a download or transfer fails, retry `collect` on the same run. Files that already passed verification are available on the next attempt.

## Delivering artifacts to Open-Science

Check host read authorization for the result-file and record directories. In an actual `repl_execute`, obtain the Notebook-managed Session working directory with `process.cwd()`. Use `node:fs` to copy the returned `artifacts[].path` files and `record_path` there and verify the copied hashes. Use distinct destination filenames for different analysis and plotting runs. The host uses this REPL's file operations to verify artifact provenance. Publish these copies and use the actual copying REPL's runId as `producerRunId`. Then call the host's actual `write_artifact_file` with the following argument structure.

```json
{
  "filename": "actual-figure-filename.pdf",
  "mimeType": "application/pdf",
  "source": {
    "kind": "localPath",
    "path": "absolute-path-to-the-figure-copy-in-the-Session-workspace"
  },
  "producerRunId": "actual-runId-of-the-copying-repl_execute"
}
```

Publish the shareable run record in the same way, using its actual filename and MIME type. The record traces the skill-observable input summary, confirmed parameters, remote task, and downloaded artifacts.

## Trial validation

The package includes `assets/synthetic.xlsx`, a raincloud fixture containing two artificial groups and 24 rows. Upload that workbook as a Session attachment and resolve it with `host.artifactPath(versionId)` for a regression. `host.skills.read` exposes UTF-8 text resources, and the runtime manifest covers the executable text resources. Obtain binary workbook input through the attachment path. Check the current fields and final parameters during execution.

For GSEA, use the service's public examples to validate analysis, result saving, exact record selection, plotting, and host delivery. Validate local single-file uploads and the two named uploads for custom gene sets using suitable public examples. Inspect the available pathway IDs before plotting. Capture the actual output types returned by each tool and update verification status from completed execution and delivery.

For the extended catalog, validate representative cloud-data and parameter-only tools, input-dependent searches, nested parameter updates, and actual host delivery. Record each tool's observed execution outcome. Integration status follows its schema and supported invocation path, and actual execution verification follows completed runs and delivered artifacts.

Acceptance covers the client integration through existing interfaces, including correct tool selection, valid input and parameters, task handling, recovery, and usable delivered files. Record the metadata those interfaces actually return.

Use the file selected and authorized for upload by the user. Retrieve artifacts through the links returned by Xiantao. Retain actual state and provenance in the run record. Redact credentials and sensitive link information in the shareable version.
