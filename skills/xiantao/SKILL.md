---
description: Run Xiantao bioinformatics analyses and visualizations in AIPOCH Open-Science. Find tools in the bundled catalog, obtain current parameters online, guide input and parameter selection, execute with the user's Xiantao account, and deliver results and a run record.
license: MIT
name: xiantao
---

# Xiantao Analysis

Find the requested analysis in the bundled tool catalog and obtain its current input and parameter schema online. Execute through the bundled Xiantao CLI 0.1.42 libraries and deliver results with a run record. A user can begin with "Use the Xiantao skill to analyze this data." Follow [Starting an analysis](references/workflow.md#starting-an-analysis).

## Presentation language

Keep skill instructions in English. Use the user's requested response language, defaulting to their input language. Translate service labels for display and map choices to the schema's exact keys and values. Preserve user-entered text.

## Execution entry point

Use actual `repl_execute` and `host.skills.read` to load `scripts/runtime.cjs`, then materialize the packaged resources into `path.join(process.cwd(), 'xiantao-runtime')`. Load the returned `adapter_path` and pass the returned `root` to every `runAction`. Use the host interfaces and complete code in [Environment and entry points](references/workflow.md#environment-and-entry-points).

Read [references/workflow.md](references/workflow.md) on first use, recovery, or artifact publication. Start with `doctor` and `status`. When login is needed, return the link from `login`, let the user authorize their account, and check `status` again.

## Tool and input selection

Search with `catalog({ query, limit: 20 })` and the available filters. `catalog()` returns the full inventory, including integration and verification status. `catalog({ refresh: true })` refreshes menu discovery for the account. Inspect the selected tool online with `inspect({ tool })`. Follow [Tool discovery](references/workflow.md#tool-discovery).

Follow [Inputs and tool selection](references/workflow.md#inputs-and-tool-selection) for local files, service examples, saved records, cloud datasets, or parameter-only analyses. Use `cloud` to retrieve dataset candidates, then select their actual `data_id`. Locate current-session attachments through Artifact Version information and obtain local paths with `host.artifactPath(versionId)`.

## Planning and authorization

Offer defaults, main parameters, or detailed parameters when the request leaves that choice open. Apply explicit fields directly and clarify an ambiguous editing scope. Follow [Editing parameters](references/workflow.md#editing-parameters).

Create a `plan` for the selected tool and input. Show the input identity, adopted parameters, cloud processing destination, expected outputs, and run record. Apply [Execution authorization and previews](references/workflow.md#execution-authorization-and-previews) to associate the user's request and choices with the plan, then call `approve` with its `run_id` and `approval_digest`.

Continue through `prepare`, `submit`, `resume`, and `collect`. For input-dependent choices, use `specific_search({ run_id, key, query })` on the prepared run. Apply values through `prepare` with `args_main`, `args_specific`, or `cloud_options` for cloud inputs and use its updated parameters and schema. Include cloud data filtering and processing in both main and detailed parameter editing, using current online choices. Preserve complete nested JSON values and arrays.

When `prepare` requires confirmation, show the actual parameter changes and associate the user's existing execution request and explicit parameter choices with the updated snapshot. Resolve differences between requested and actual cloud options under that authorization, asking when a decision remains outside its scope. Track the existing `run_id` with `resume` and `wait: true`, using a background REPL call and its actual result. Preserve uncertain submission state for recovery.

For an analysis followed by a record-based plot, use `save_result` with the target tool and record key, inspect that target's records, and continue with the actual selected `record_id`. Follow [Saving analysis results](references/workflow.md#saving-analysis-results) for the general flow and [Saving and plotting GSEA results](references/workflow.md#saving-and-plotting-gsea-results) for pathway selection.

## Completion criteria

Use the actual results from `collect`, including a service result body when it is the available output. In a real `repl_execute`, obtain the Notebook-managed Session directory with `process.cwd()`, copy result files and the shareable run record there, and verify checksums. Publish through `write_artifact_file` with `source.kind: 'localPath'`, the actual copy path, and the copying REPL's real `producerRunId`. For a chained analysis, deliver each run's requested outputs and record. Report delivered artifacts, tools, adopted parameters, `remote_task_ids`, and any incomplete steps.
