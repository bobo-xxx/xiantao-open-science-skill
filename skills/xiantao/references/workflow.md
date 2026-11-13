# Xiantao internal prototype workflow

## Environment and entry points

This prototype runs Node.js through `repl_execute` in AIPOCH Open-Science 1.2.1. The host bridge signatures below come from the installed application's self-awareness documentation and implementation. Use the trial validation records for observed session behavior. `install-skill` writes `runtime-root.json` into the skill root. Its `root` points to the project directory containing the dependencies and source code. The adapter resolves dependencies from that location and uses its own Xiantao configuration and run directories.

Run `doctor` to inspect paths and versions, then `status` to check Xiantao authorization. When authorization is needed, `login` returns a link. Let the user authorize their own Xiantao account, then check `status` again.

Use the project launcher's `model-setup` action to open the sandbox UI. The user selects a framework and model provider, configures their credentials, and completes setup. See `docs/VALIDATION.md` in the project root for observed results. Use actual `doctor` and `status` results for each run.

Call the host's `list_authorized_directories({})` and inspect its `directories`. The project directory containing the program and dependencies needs `ro` access. The project's `.sandbox` directory needs `rw` access. Complete any missing directory authorization through the application UI, then continue. Use the returned directories and `access` values.

Read skill content with `host.skills.read`, write it into the current Session's writable working directory, and load it through CommonJS. Read `runtime-root.json` from the installed skill.

```js
var path = require('node:path');
var fs = require('node:fs');
var adapterSource = await host.skills.read('xiantao', 'scripts/adapter.cjs');
var metadataSource = await host.skills.read('xiantao', 'runtime-root.json');
var runtimeRoot = JSON.parse(metadataSource.content).root;
var localDir = fs.mkdtempSync(path.join(process.cwd(), 'xiantao-skill-'));
var adapterPath = path.join(localDir, 'adapter.cjs');
fs.writeFileSync(adapterPath, adapterSource.content, 'utf8');
var adapter = require(adapterPath);
var run = (action, options = {}) => adapter.runAction(action, { ...options, root: runtimeRoot });
var result = await run('doctor');
console.log(JSON.stringify(result));
```

Use `run(action, options)` for subsequent actions. It supplies `root` from trusted installation metadata on each call. When the project source directory is authorized, its adapter can also be loaded directly with `require`. For a separate process, use `child_process` with the materialized script.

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

Call `await host.artifactPath(versionId)` for the selected Version. Pass its read-only absolute local path as `plan.file`. If attachment resolution fails, report and resolve the actual error before creating a plan. An explicit user-provided local path can be used after checking read authorization.

## Starting an analysis

When the user simply asks to use the Xiantao skill for analysis, organize the remaining steps proactively.

1. Locate the input from the current attachments or an explicit local path. Ask for a file selection when the file is missing or its version is ambiguous. Read the input when the selection is already clear.
2. Ask about the analysis goal when it is unclear, using the file layout as context. The currently adapted module is `violin_flat`, which generates raincloud plots from grouped numeric data. When the user explicitly requests a raincloud plot, proceed to input checks. For other goals, explain the actual adaptation scope and clarify the request.
3. Follow the environment and entry point instructions to check the account, data contents, and current schema. When no parameter strategy is given, offer "Use default parameters", "Edit main parameters", and "Edit detailed parameters". Explain that the task will process the selected file in the Xiantao cloud and deliver the results. Apply explicit values or a chosen default strategy directly. Ask for missing information that affects the result.
4. Expand parameters according to the user's choice. Once the requested changes have been collected, or the user chooses the current settings, show the plan summary and continue under the execution authorization and preview rules. In group editing, provide an action to finish editing with the current settings. Label it "Start analysis with current settings" or "Generate parameter preview" according to the task's intent.

## Action sequence

| Action | options | Check after completion |
| --- | --- | --- |
| `doctor` | `{}` | Dependencies, versions, and configuration directories |
| `login` | `{}` | Actual link for the user to complete authorization |
| `status` | `{}` | Whether the current Xiantao account is authorized |
| `inspect` | `{ "tool": "violin_flat" }` | Current dynamic input and parameter information |
| `plan` | `{ "file": "absolute-local-xlsx-path", "tool": "violin_flat", "args_main": {}, "args_specific": {} }` | `run_id`, `approval_digest`, file summary, planned parameters, and expected outputs |
| `approve` | `{ "run_id": "returned-run-id", "digest": "approval_digest", "stage": "plan" }` | User's execution request and parameter choices are associated with this plan |
| `prepare` | `{ "run_id": "same-run-id" }` | Input uploaded, with `final_parameters`, `submit_digest`, and `requires_confirmation` returned |
| `approve` | `{ "run_id": "same-run-id", "digest": "submit_digest", "stage": "submit" }` | User's confirmation of changed actual parameters is recorded when required |
| `submit` | `{ "run_id": "same-run-id" }` | Prepared parameter snapshot submitted, or an outcome retained for inspection |
| `resume` | `{ "run_id": "same-run-id", "wait": true }` | Existing task tracked, with current remote status and task association returned |
| `collect` | `{ "run_id": "same-run-id" }` | Downloaded figure files and redacted run record |

Use the fields and valid values returned by the current `inspect` for `args_main` and `args_specific`. Empty objects let the adapter merge the actual schema defaults. Display those values in the plan presented to the user. The current dynamic schema has confirmed a categorical first column and numeric second column. The fixture's `group` and `value` columns match that layout. Actual input validation is still performed after upload.

An `args_main` field can use a raw value, such as `{ "point": { "width": 0 } }`, or a wrapped value, such as `{ "point": { "width": { "value": 0 } } }`. The adapter merges both into field objects with `value`, preserving the schema's choice metadata. `args_specific` uses raw field values.

### Editing parameters

Use the current request and previously confirmed choices to identify the editing scope. Apply explicit fields or a stated editing scope directly. When the user requests both specific changes and a complete display, apply the changes first and then show the full current value table. For an ambiguous request such as "adjust the parameters" or "I want to change something", ask one question offering "Main parameters" and "Detailed parameters", with custom text available for specific changes.

| User intent | Editing behavior |
| --- | --- |
| Use defaults, restore defaults | Create or update the snapshot with the current schema defaults, show the plan, and continue to execution or preview according to the task intent |
| Keep current settings | Preserve the current snapshot, summarize the adopted values, and continue to execution or preview according to the task intent |
| Main parameters, common settings | Show current plot components, orientation, titles, colors, dimensions, and fonts, then ask about the requested changes |
| Detailed parameters, advanced settings | List every current schema group and its field count, let the user select a group, then display and edit all fields in that group |
| All parameters, show everything | Display the full current value table directly, then edit the fields or groups the user specifies |
| An explicit item, such as dimensions or box width | Locate the matching schema field, show its current value, and apply the requested change |

Main parameters are a presentation grouping. Their fields still come from the current tool schema. Common raincloud settings include `box.show`, `errorbar.show`, `line.show`, `theme.is_rev`, `title`, layer colors, `figure`, and `theme.size`. Detailed parameters use the `args_main` groups and `args_specific` returned by `inspect`. They cover available outlines, opacity, point shapes, jitter, box width, error bar types, legends, and axes. For "show everything", display the full current value table. For field-by-field configuration, continue through the groups until the user finishes editing or all groups have been handled.

Collect choices in batches through the host's `ask_user_question`. Each call supports 1–3 questions. Wait for each batch of answers before continuing. Use `single-select` or `multi-select` for each question, with 2–16 unique, nonempty options. Let the user's editing intent determine the question scope. Apply values already provided by the user directly. Present English field labels, current values, and units. Derive enum choices from the schema and use grouping or pagination for more than 16 choices. Map English presentation labels back to the exact original schema keys and values when invoking the adapter. Preserve user-entered titles and labels.

Collect numbers, titles, colors, and other custom values through the UI's custom text input or the conversation. Mark numeric examples as customizable. Parse answers into the schema's actual types and check ranges, units, and formats. Map option labels to actual field values, preserving the meanings of `false`, `0`, and empty strings. Use the UI's built-in custom input, agent-choice, and skip controls. A skipped item retains its existing value. Continue execution within the user's actual authorization.

Merge each round of edits into the current snapshot, retaining earlier choices. Unchanged fields in a new task inherit Xiantao defaults. Fields in an existing plan retain their current values. An explicit request to restore defaults uses the current schema defaults for that scope. After editing, summarize changed fields and groups inheriting default or current values, and offer a full parameter display. Then handle the complete task request under the execution authorization and preview rules below.

### Execution authorization and previews

The initial analysis request, file selection, and subsequent parameter answers together establish the task scope. When the user requests analysis or a plot and the file, goal, and necessary parameters are clear, display the plan summary, call `approve` to record existing execution authorization, and continue through `prepare`, `submit`, `resume`, `collect`, and host delivery. When the user asks the Agent to choose parameters or use defaults, make those choices within that scope and continue.

For requests such as "only show the parameters", "make a plan first", or "wait for my confirmation before executing", complete `inspect` and `plan`, then stop at the requested preview stage and wait for a reply. Interpret individual parameter selections, feasibility discussions, and preview requests in the context of the complete task request.

Before calling `approve`, display the local filename and summary, Xiantao `violin_flat`, the known grouping and numeric columns, statistical and plotting parameters, the Xiantao cloud upload destination, expected figure files, and the skill-side run record. Associate the existing request and choices with this `run_id` and digest.

When additional execution confirmation is needed, use the host's actual `ask_user_question` with the following structure. Include the actual `run_id`, summary, and association with the displayed plan in the question. If the result is pending, end the current turn and continue after the user responds.

```json
{
  "questions": [{
    "question": "Upload this file to Xiantao and generate the raincloud plot using the plan shown above?",
    "header": "Execution",
    "kind": "single-select",
    "options": [
      { "label": "Run analysis", "description": "Upload this file and execute with the displayed parameters" },
      { "label": "Adjust plan", "description": "Change the file or parameters, then preview again" }
    ]
  }]
}
```

Reuse execution authorization that covers the current task. When `prepare` returns `requires_confirmation`, display the differences between actual and planned parameters, wait for user confirmation, then call `approve` with the `submit` stage. The adapter also accepts the `upload` stage. The main workflow records execution authorization with the `plan` stage.

After preparation and before submission, the user can request parameter changes. Call `prepare` with the changes in `args_main` or `args_specific` to update the parameter snapshot for the uploaded input. Show the updated `final_parameters`. Use the new `submit_digest` to record submission authorization based on the existing execution request and current parameter choices.

### Recovery and collection

Check progress with `resume` on the same `run_id`. The main workflow uses `wait: true`, polling every 5 seconds for up to 10 minutes. Run this `repl_execute` with `background: true` and retrieve its result using the actual host-provided run identifier. A timeout returns `wait_timed_out: true` with recoverable state. Continue querying the original task afterward. Omit `wait` for a single status check.

When the submission outcome is unclear, query and match remote history first. If the adapter cannot associate a unique task, report its state and candidates to the user. After user verification, restore the association with `{ "run_id": "original-run-id", "fuid": "verified-remote-id" }`.

Uploads and downloads follow the original behavior of Xiantao CLI 0.1.42. `collect` uses the download links returned by the service. By default, download all supported figure files for the run. Supported formats include PDF, PNG, SVG, TIFF, JPEG, and EPS. To select files, pass an `items` array using one-based indices from the actual output list. After downloading, check file existence, format, and hashes, then deliver the source information from the redacted record. Describe access behavior according to the run record.

Actual figure paths are in `artifacts[].path`. Remote task identifiers are in `remote_task_ids`. The redacted record is stored under `doctor.root` at `.sandbox/runs/<run_id>/record.json`. Internal `state.json` supports recovery. Use `record.json` for shared delivery.

### Common interruptions

- When `status.authorized` is false, handle the actual `reason`. `missing_token`, `expired_token`, or `rejected` requires user authorization. `authorization_pending` means an existing authorization flow is awaiting completion. For `service_error` or `check_failed`, investigate the actual service or check failure, then query status again.
- If `inspect` or another action returns an authorization, membership, or network error, retain the actual cause and resolve the corresponding issue. Check authorization and input schema separately.
- If a file is unreadable, has the wrong format, or its confirmed SHA-256 changes, resolve the input issue and create a new plan.
- If `prepare` or `submit` fails, inspect the current run state. Recover task association through `resume` once remote submission has begun. Use a new plan for input changes before confirmation.
- If `collect` reports that the task is unfinished, continue querying the existing task. On download failure, preserve downloaded artifacts and inspect the failed items.

## Delivering artifacts to Open-Science

Check host read authorization for the figure and record directories. In an actual `repl_execute`, use `node:fs` to copy downloaded figures and `record.json` into the current Session working directory and verify the copied hashes. The host uses this REPL's file operations to verify artifact provenance. Publish these copies and use the actual copying REPL's runId as `producerRunId`. Then call the host's actual `write_artifact_file` with the following argument structure.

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

Use `assets/synthetic.xlsx` first to validate authorization, input checks after upload, submission, recovery, figure downloads, and host delivery. The observations are artificial. The workbook contains two groups and 24 rows, and its column layout has passed dynamic schema inspection. Check the current fields and final parameters during actual execution.

Acceptance covers the client integration through existing interfaces, including correct tool selection, valid input and parameters, task handling, recovery, and usable delivered files. Record the metadata those interfaces actually return.

Use the file selected and authorized for upload by the user. Retrieve artifacts through the links returned by Xiantao. Retain actual state and provenance in the run record. Redact credentials and sensitive link information in the shareable version.
